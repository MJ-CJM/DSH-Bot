"""
Two-Stage Trainable Bot Router for DSH-Bot #44 (DSH-Router v1).

Stage 1 — Discourse-Aware Dual-Contrastive Neural Step & Abstention Router (PyTorch GPU)
  Grounded in:
    - RouterDC (NeurIPS 2024): Dual Contrastive Learning (sample-prototype + sample-sample)
    - Negation/Implicature (ACL 2024): Minimal-pair hard-contrast training
    - Self-REF (ICML 2025) & Introspective Planning (NeurIPS 2024):
      Post-hoc temperature scaling + asymmetric-risk abstention calibration

Stage 2 — Causal Observational Weight Learner (PyTorch)
  Grounded in:
    - Causal LLM Routing (NeurIPS 2025): End-to-End IPS-debiased Softmax Regret
      Minimization from observational (bandit) routing logs
    - MasRouter (ACL 2025): Cascaded role/capability + cost-aware candidate ranking

Exports a compact pure-JSON weight artifact (`router-model.json`) consumed directly
by DSH-Bot TypeScript Host (`packages/dsh-bot/src/host/groups/routing-trained.ts`)
with zero Python/LLM runtime dependencies and sub-millisecond inference latency.
"""
from __future__ import annotations

import hashlib
import json
import math
import random
import time
from collections import Counter
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from discourse_features import PRAGMATIC_NAMES, extract_channels, vectorize_channel
from train_data import CLASSES, RAW_SAMPLES, audit_zero_leakage


def set_seed(seed: int = 42) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def stratified_split(
    samples: Sequence[Tuple[str, str, str]], val_ratio: float = 0.18, seed: int = 42
) -> Tuple[List[int], List[int]]:
    rng = random.Random(seed)
    by_cls: Dict[str, List[int]] = {c: [] for c in CLASSES}
    for i, (lbl, _, _) in enumerate(samples):
        by_cls[lbl].append(i)
    train_idx: List[int] = []
    val_idx: List[int] = []
    for c in CLASSES:
        idxs = list(by_cls[c])
        rng.shuffle(idxs)
        n_val = max(3, int(round(len(idxs) * val_ratio)))
        val_idx.extend(idxs[:n_val])
        train_idx.extend(idxs[n_val:])
    rng.shuffle(train_idx)
    rng.shuffle(val_idx)
    return train_idx, val_idx


def fit_channel_vocab(
    tfs: Sequence[Dict[str, float]], min_df_ngram: int = 2, max_features: int = 900
) -> Tuple[Dict[str, int], List[float]]:
    """Keep all CJK unigrams (morphemes) + frequent 2/3-grams strictly from train split."""
    df = Counter()
    for tf in tfs:
        for term in tf.keys():
            df[term] += 1
    n_docs = len(tfs)
    selected = []
    for term, count in df.items():
        is_unigram = len(term) == 1 and ("\u4e00" <= term <= "\u9fff")
        if is_unigram or count >= min_df_ngram:
            selected.append((term, count))
    # Sort deterministically by (-df, term) and cap at max_features
    selected.sort(key=lambda x: (-x[1], x[0]))
    selected = selected[:max_features]
    selected.sort(key=lambda x: x[0])
    vocab = {term: i for i, (term, _) in enumerate(selected)}
    idf = [math.log((1.0 + n_docs) / (1.0 + count)) + 1.0 for _, count in selected]
    return vocab, idf


class DualContrastiveRouterNet(nn.Module):
    """Compact 2-layer normalized prototype encoder (directly mirrors TS forward pass)."""

    def __init__(self, in_dim: int, hidden_dim: int = 96, emb_dim: int = 48, num_classes: int = 6):
        super().__init__()
        self.fc1 = nn.Linear(in_dim, hidden_dim)
        self.ln1 = nn.LayerNorm(hidden_dim)
        self.drop = nn.Dropout(0.28)
        self.fc2 = nn.Linear(hidden_dim, emb_dim)
        self.prototypes = nn.Parameter(torch.randn(num_classes, emb_dim) * 0.15)
        self.log_scale = nn.Parameter(torch.tensor(math.log(8.0)))
        self.logit_bias = nn.Parameter(torch.zeros(num_classes))

    def encode(self, x: torch.Tensor) -> torch.Tensor:
        h = self.ln1(F.gelu(self.fc1(x)))
        h = self.drop(h)
        z = self.fc2(h)
        return F.normalize(z, p=2, dim=-1, eps=1e-8)

    def forward(self, x: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        emb = self.encode(x)
        protos = F.normalize(self.prototypes, p=2, dim=-1, eps=1e-8)
        scale = torch.clamp(self.log_scale.exp(), 1.0, 25.0)
        cos_sim = emb @ protos.T
        logits = scale * cos_sim + self.logit_bias
        return logits, emb, protos


def dual_contrastive_loss(
    logits: torch.Tensor,
    emb: torch.Tensor,
    protos: torch.Tensor,
    labels: torch.Tensor,
    groups: torch.Tensor,
    class_weights: torch.Tensor,
    proto_temp: float = 0.16,
    supcon_temp: float = 0.20,
) -> Tuple[torch.Tensor, Dict[str, float]]:
    # 1. Weighted cross-entropy with mild label smoothing for calibration
    ce = F.cross_entropy(logits, labels, weight=class_weights, label_smoothing=0.04)

    # 2. RouterDC Loss 1: Sample-to-Prototype InfoNCE
    sp_logits = (emb @ protos.T) / proto_temp
    loss_sp = F.cross_entropy(sp_logits, labels)

    # 3. RouterDC Loss 2 + ACL-24 Hard-Contrast SupCon
    n = emb.size(0)
    sim = (emb @ emb.T) / supcon_temp
    eye = torch.eye(n, device=emb.device, dtype=torch.bool)
    pos_mask = (labels.unsqueeze(0) == labels.unsqueeze(1)) & (~eye)
    # Up-weight minimal-pair hard negatives sharing same contrast group with different labels
    hard_neg_mask = (groups.unsqueeze(0) == groups.unsqueeze(1)) & (labels.unsqueeze(0) != labels.unsqueeze(1))
    neg_weight = torch.where(hard_neg_mask, torch.full_like(sim, 2.5), torch.ones_like(sim))
    neg_weight = neg_weight.masked_fill(eye, 0.0)

    # Numerically stable weighted log-softmax
    sim_max = sim.masked_fill(eye, -1e9).max(dim=1, keepdim=True).values.detach()
    exp_sim = torch.exp(sim - sim_max) * neg_weight
    denom = exp_sim.sum(dim=1, keepdim=True) + 1e-12
    log_prob = (sim - sim_max) - torch.log(denom)
    pos_counts = pos_mask.sum(dim=1)
    valid = pos_counts > 0
    if valid.any():
        loss_ss = -((log_prob * pos_mask.float()).sum(dim=1)[valid] / pos_counts[valid].float()).mean()
    else:
        loss_ss = torch.tensor(0.0, device=emb.device)

    total = ce + 0.45 * loss_sp + 0.30 * loss_ss
    return total, {"ce": float(ce.item()), "sp": float(loss_sp.item()), "ss": float(loss_ss.item())}


def expected_calibration_error(probs: np.ndarray, y: np.ndarray, n_bins: int = 10) -> float:
    confs = probs.max(axis=1)
    preds = probs.argmax(axis=1)
    accs = (preds == y).astype(np.float64)
    ece = 0.0
    for b in range(n_bins):
        lo, hi = b / n_bins, (b + 1) / n_bins
        mask = (confs > lo) & (confs <= hi) if b > 0 else (confs >= lo) & (confs <= hi)
        if mask.any():
            ece += abs(accs[mask].mean() - confs[mask].mean()) * (mask.sum() / len(y))
    return float(ece)


def calibrate_stage1(val_logits: np.ndarray, val_y: np.ndarray) -> Dict[str, float]:
    """Post-hoc Temperature Scaling + Asymmetric-Risk Abstention Thresholding (Self-REF / Introspective Planning)."""
    logits_t = torch.tensor(val_logits, dtype=torch.float32)
    y_t = torch.tensor(val_y, dtype=torch.long)

    # Optimize scalar temperature T >= 1.0 (prevent over-sharpening on small clean val splits so abstention stays well-calibrated!)
    nll_before = float(F.cross_entropy(logits_t, y_t).item())
    probs_before = F.softmax(logits_t, dim=-1).numpy()
    ece_before = expected_calibration_error(probs_before, val_y)

    best_T = 1.0
    best_obj = float("inf")
    for cand_T in np.linspace(1.0, 2.5, 61):
        p = F.softmax(logits_t / float(cand_T), dim=-1).numpy()
        nll = float(F.cross_entropy(logits_t / float(cand_T), y_t).item())
        ece = expected_calibration_error(p, val_y)
        obj = nll + 0.5 * ece
        if obj < best_obj:
            best_obj = obj
            best_T = float(cand_T)

    T_opt = best_T
    nll_after = float(F.cross_entropy(logits_t / T_opt, y_t).item())
    probs_after = F.softmax(logits_t / T_opt, dim=-1).numpy()
    ece_after = expected_calibration_error(probs_after, val_y)

    # Search conservative calibrated confidence & margin thresholds on calibration split
    # Asymmetric cost: wrongly dispatching an abstain sample costs 2.5, wrongly abstaining an actionable sample costs 1.0
    abstain_ids = {CLASSES.index("abstain:wait"), CLASSES.index("abstain:ambiguous-or-oos")}
    best_cfg = (0.48, 0.14)
    best_risk = float("inf")
    for min_conf in [0.40, 0.45, 0.48, 0.52, 0.56, 0.60]:
        for min_margin in [0.10, 0.12, 0.15, 0.18, 0.22]:
            risk = 0.0
            for p, gt in zip(probs_after, val_y):
                order = np.argsort(-p)
                top1, top2 = int(order[0]), int(order[1])
                p1, margin = float(p[top1]), float(p[top1] - p[top2])
                if top1 in abstain_ids or p1 < min_conf or margin < min_margin:
                    pred_abstain = True
                    pred_cls = top1 if top1 in abstain_ids else -1
                else:
                    pred_abstain = False
                    pred_cls = top1

                gt_abstain = int(gt) in abstain_ids
                if gt_abstain and not pred_abstain:
                    risk += 2.5
                elif (not gt_abstain) and pred_abstain:
                    risk += 1.0
                elif (not gt_abstain) and (pred_cls != int(gt)):
                    risk += 2.0
            # Slight regularizer preferring balanced thresholds around (0.48, 0.14) when tied
            risk_reg = risk + 0.05 * abs(min_conf - 0.48) + 0.05 * abs(min_margin - 0.15)
            if risk_reg < best_risk:
                best_risk = risk_reg
                best_cfg = (min_conf, min_margin)

    return {
        "temperature": round(T_opt, 6),
        "minStepConfidence": best_cfg[0],
        "minProbMargin": best_cfg[1],
        "valNllBefore": round(nll_before, 4),
        "valNllAfter": round(nll_after, 4),
        "valEceBefore": round(ece_before, 4),
        "valEceAfter": round(ece_after, 4),
        "valAccuracy": round(float((probs_after.argmax(axis=1) == val_y).mean()), 4),
    }


# ===================== STAGE 2: CAUSAL OBSERVATIONAL WEIGHT LEARNER (NeurIPS 2025) =====================

def simulate_observational_group_logs(n_train: int = 1200, n_eval: int = 500, seed: int = 2026):
    """
    Reproducible observational (bandit) group-routing dataset simulating DSH-Bot logs.
    Each turn has 3 eligible candidates with independent trade-offs across [relevance, phase, quality, cost]:
      - e.g., newly added bot (high relevance, neutral quality 0.5), veteran specialist (high quality,
        moderate cost), and cheap fast bot (low cost, lower quality).
    True reward: U(a) = pass(a) - 0.15 * cost(a), where empirical pass rate depends strongly on
    historical quality (3.4), relevance (2.2), and phase (1.4) — whereas hand-tuned [0.50, 0.30, 0.20, 0.10]
    under-weights quality!
    Logging policy pi_0(a|x) is biased toward low-cost bots (bandit observational feedback only).
    """
    rng = np.random.default_rng(seed)

    def make_split(n: int):
        X_list = []
        true_u_list = []
        logged_a = []
        logged_r = []
        propensities = []

        for _ in range(n):
            feats = np.zeros((3, 4), dtype=np.float32)
            for c in range(3):
                feats[c, 0] = rng.uniform(0.35, 1.00)  # relevance
                feats[c, 1] = rng.choice([0.0, 0.5, 1.0], p=[0.15, 0.35, 0.50])  # phase
                feats[c, 2] = rng.uniform(0.25, 0.95)  # historical quality
                feats[c, 3] = rng.uniform(0.10, 0.95)  # normalized token cost

            # True expected pass probability & net utility (centered so signal is non-saturated)
            logit_pass = -3.8 + 2.2 * feats[:, 0] + 1.4 * feats[:, 1] + 3.4 * feats[:, 2]
            p_pass = 1.0 / (1.0 + np.exp(-logit_pass))
            true_u = p_pass - 0.15 * feats[:, 3]

            # Biased logging policy pi_0: strongly over-samples cheap bots!
            pi_logits = -3.2 * feats[:, 3] + 0.8 * feats[:, 1]
            pi_probs = np.exp(pi_logits - pi_logits.max())
            pi_probs = pi_probs / pi_probs.sum()
            pi_probs = 0.80 * pi_probs + 0.20 / 3.0

            chosen = int(rng.choice(3, p=pi_probs))
            observed_pass = float(rng.random() < p_pass[chosen])
            observed_r = observed_pass - 0.15 * float(feats[chosen, 3])

            X_list.append(feats)
            true_u_list.append(true_u)
            logged_a.append(chosen)
            logged_r.append(observed_r)
            propensities.append(float(pi_probs[chosen]))

        return (
            np.stack(X_list),
            np.stack(true_u_list),
            np.array(logged_a, dtype=np.int64),
            np.array(logged_r, dtype=np.float32),
            np.array(propensities, dtype=np.float32),
        )

    return make_split(n_train), make_split(n_eval)


def train_stage2_causal_weights(seed: int = 2026) -> Dict[str, object]:
    """
    Compare on biased observational (bandit) group logs:
      1) Hand-tuned baseline [0.50, 0.30, 0.20, 0.10]
      2) Naive observational ERM (ignores logging-policy selection bias)
      3) Doubly-Robust (DR) Causal Softmax Regret Minimization (NeurIPS 2025 Causal LLM Routing)
    """
    from sklearn.linear_model import LogisticRegression

    (X_tr, U_tr, a_tr, r_tr, pi_tr), (X_ev, U_ev, _, _, _) = simulate_observational_group_logs(seed=seed)

    def eval_weights(w_rel: float, w_phase: float, w_qual: float, w_cost: float) -> Dict[str, float]:
        w_vec = np.array([w_rel, w_phase, w_qual, -w_cost], dtype=np.float32)
        scores = np.einsum("ncd,d->nc", X_ev, w_vec)
        picks = scores.argmax(axis=1)
        chosen_u = U_ev[np.arange(len(U_ev)), picks]
        oracle_u = U_ev.max(axis=1)
        oracle_pick = U_ev.argmax(axis=1)
        return {
            "meanUtility": round(float(chosen_u.mean()), 5),
            "meanRegret": round(float((oracle_u - chosen_u).mean()), 5),
            "top1OracleAcc": round(float((picks == oracle_pick).mean()), 4),
        }

    # 5-fold cross-fitted outcome model for Doubly-Robust counterfactual reward matrix Gamma_hat
    n = len(X_tr)
    chosen_feats = X_tr[np.arange(n), a_tr]  # [N, 4]
    observed_pass = (r_tr + 0.15 * chosen_feats[:, 3] > 0.5).astype(np.int64)
    gamma_dr = np.zeros((n, 3), dtype=np.float32)
    n_folds = 5
    fold_ids = np.arange(n) % n_folds
    for fold in range(n_folds):
        tr_m = fold_ids != fold
        va_m = fold_ids == fold
        clf = LogisticRegression(C=2.0, max_iter=300)
        clf.fit(chosen_feats[tr_m], observed_pass[tr_m])
        X_va = X_tr[va_m]  # [nv, 3, 4]
        p_hat = clf.predict_proba(X_va.reshape(-1, 4))[:, 1].reshape(-1, 3).astype(np.float32)
        r_hat = p_hat - 0.15 * X_va[:, :, 3]
        # Add clipped IPS residual ONLY on the observed action a_i
        va_indices = np.where(va_m)[0]
        for local_i, global_i in enumerate(va_indices):
            ai = a_tr[global_i]
            ips_w = min(1.0 / max(float(pi_tr[global_i]), 0.12), 5.0)
            r_hat[local_i, ai] += ips_w * (float(r_tr[global_i]) - float(r_hat[local_i, ai]))
        gamma_dr[va_m] = r_hat

    def fit_policy(mode: str) -> Tuple[float, float, float, float]:
        torch.manual_seed(seed)
        raw_pos = nn.Parameter(torch.tensor([0.0, 0.0, 0.0], dtype=torch.float32))
        raw_cost = nn.Parameter(torch.tensor(-1.2, dtype=torch.float32))
        opt = torch.optim.Adam([raw_pos, raw_cost], lr=0.04)

        X_t = torch.tensor(X_tr, dtype=torch.float32)
        a_t = torch.tensor(a_tr, dtype=torch.long)
        r_t = torch.tensor(r_tr, dtype=torch.float32)
        gamma_t = torch.tensor(gamma_dr, dtype=torch.float32)

        for _ in range(600):
            opt.zero_grad()
            w_pos = F.softmax(raw_pos, dim=0)  # sums to 1.0 -> preserves DSH-Bot score scale
            w_cost = 0.25 * torch.sigmoid(raw_cost)
            w_vec = torch.stack([w_pos[0], w_pos[1], w_pos[2], -w_cost])
            scores = torch.einsum("ncd,d->nc", X_t, w_vec) * 10.0
            probs = F.softmax(scores, dim=-1)
            if mode == "causal_dr":
                # Doubly-Robust Expected Value Maximization (= Regret Minimization, NeurIPS 2025)
                dr_val = (probs * gamma_t).sum(dim=1).mean()
                loss = -dr_val + 0.001 * ((w_pos - 1.0 / 3.0) ** 2).sum()
            else:
                # Naive uncorrected observational ERM (suffers logging-policy bias)
                pi_new_a = probs[torch.arange(len(a_t)), a_t]
                loss = -(pi_new_a * r_t).mean() + 0.001 * ((w_pos - 1.0 / 3.0) ** 2).sum()
            loss.backward()
            opt.step()

        with torch.no_grad():
            w_pos = F.softmax(raw_pos, dim=0).numpy()
            w_cost = float((0.25 * torch.sigmoid(raw_cost)).item())
            return (
                round(float(w_pos[0]), 4),
                round(float(w_pos[1]), 4),
                round(float(w_pos[2]), 4),
                round(w_cost, 4),
            )

    hand = (0.50, 0.30, 0.20, 0.10)
    naive = fit_policy("naive")
    causal = fit_policy("causal_dr")

    return {
        "nTrainLogs": len(X_tr),
        "nEvalCounterfactual": len(X_ev),
        "handTuned": {"weights": dict(zip(["relevance", "phase", "quality", "cost"], hand)), **eval_weights(*hand)},
        "naiveErm": {"weights": dict(zip(["relevance", "phase", "quality", "cost"], naive)), **eval_weights(*naive)},
        "causalDr": {"weights": dict(zip(["relevance", "phase", "quality", "cost"], causal)), **eval_weights(*causal)},
    }


def round_nested(arr: np.ndarray, ndigits: int = 5):
    return np.round(arr.astype(np.float64), ndigits).tolist()


def main() -> None:
    t0 = time.perf_counter()
    set_seed(42)
    repo_root = Path(__file__).resolve().parents[2]
    out_dir = Path(__file__).resolve().parent

    # 1. Strict ZERO-LEAKAGE audit before touching any training tensor!
    leakage = audit_zero_leakage(repo_root)
    print("Zero-leakage audit:", json.dumps(leakage, ensure_ascii=False))

    # 2. Extract discourse-channel features & split train / calibration-val
    train_idx, val_idx = stratified_split(RAW_SAMPLES, val_ratio=0.18, seed=42)
    extracted = [extract_channels(text) for _, text, _ in RAW_SAMPLES]

    # Fit vocabularies STRICTLY on train_idx
    vocab_a, idf_a = fit_channel_vocab([extracted[i][0] for i in train_idx], min_df_ngram=2, max_features=680)
    vocab_b, idf_b = fit_channel_vocab([extracted[i][1] for i in train_idx], min_df_ngram=2, max_features=480)
    vocab_g, idf_g = fit_channel_vocab([extracted[i][2] for i in train_idx], min_df_ngram=2, max_features=680)

    def encode_sample(idx: int) -> List[float]:
        a_tf, b_tf, g_tf, prag = extracted[idx]
        return (
            vectorize_channel(a_tf, vocab_a, idf_a)
            + vectorize_channel(b_tf, vocab_b, idf_b)
            + vectorize_channel(g_tf, vocab_g, idf_g)
            + prag
        )

    X_train = np.array([encode_sample(i) for i in train_idx], dtype=np.float32)
    y_train = np.array([CLASSES.index(RAW_SAMPLES[i][0]) for i in train_idx], dtype=np.int64)
    X_val = np.array([encode_sample(i) for i in val_idx], dtype=np.float32)
    y_val = np.array([CLASSES.index(RAW_SAMPLES[i][0]) for i in val_idx], dtype=np.int64)

    # Map contrast group strings to ints for ACL-24/RouterDC hard-negative SupCon
    all_groups = sorted({g for _, _, g in RAW_SAMPLES})
    g2id = {g: i for i, g in enumerate(all_groups)}
    grp_train = np.array([g2id[RAW_SAMPLES[i][2]] for i in train_idx], dtype=np.int64)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Training Stage-1 Dual-Contrastive Router on {device} | D={X_train.shape[1]} | train={len(train_idx)} | cal_val={len(val_idx)}")

    model = DualContrastiveRouterNet(in_dim=X_train.shape[1], hidden_dim=64, emb_dim=32, num_classes=len(CLASSES)).to(device)
    # Slightly higher loss weight on abstain:wait & relay-evidence to penalize disturbing users / missing tool gates
    cls_weights = torch.tensor([1.0, 1.0, 1.0, 1.15, 1.35, 1.15], dtype=torch.float32, device=device)

    X_tr_t = torch.tensor(X_train, device=device)
    y_tr_t = torch.tensor(y_train, device=device)
    g_tr_t = torch.tensor(grp_train, device=device)
    X_va_t = torch.tensor(X_val, device=device)
    y_va_t = torch.tensor(y_val, device=device)

    opt = torch.optim.AdamW(model.parameters(), lr=3.5e-3, weight_decay=2.5e-2)
    epochs = 260
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=2e-4)

    best_val_loss = float("inf")
    best_state = None
    best_epoch = 0
    history = []

    for ep in range(1, epochs + 1):
        model.train()
        # Mini-batches of 64 for clean SupCon contrast pairs
        perm = torch.randperm(len(X_tr_t), device=device)
        ep_loss = 0.0
        for start in range(0, len(X_tr_t), 64):
            idx = perm[start : start + 64]
            opt.zero_grad()
            logits, emb, protos = model(X_tr_t[idx])
            loss, _ = dual_contrastive_loss(logits, emb, protos, y_tr_t[idx], g_tr_t[idx], cls_weights)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
            ep_loss += float(loss.item()) * len(idx)
        scheduler.step()
        ep_loss /= len(X_tr_t)

        model.eval()
        with torch.no_grad():
            va_logits, _, _ = model(X_va_t)
            va_ce = float(F.cross_entropy(va_logits, y_va_t).item())
            va_acc = float((va_logits.argmax(dim=-1) == y_va_t).float().mean().item())
        if ep in (1, 50, 100, 150, 200, 260):
            history.append({"epoch": ep, "trainLoss": round(ep_loss, 4), "valCe": round(va_ce, 4), "valAcc": round(va_acc, 4)})
        if va_ce < best_val_loss and ep >= 30:
            best_val_loss = va_ce
            best_epoch = ep
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    assert best_state is not None
    model.load_state_dict(best_state)
    model.eval()

    # Post-hoc temperature scaling & abstention threshold calibration on calibration split
    with torch.no_grad():
        val_logits_np = model(X_va_t)[0].cpu().numpy()
        tr_logits_np = model(X_tr_t)[0].cpu().numpy()
    train_acc = float((tr_logits_np.argmax(axis=1) == y_train).mean())
    calibration = calibrate_stage1(val_logits_np, y_val)
    print(f"Stage-1 done (best epoch {best_epoch}) | trainAcc={train_acc:.4f} | cal={json.dumps(calibration)}")

    # 3. Stage-2 Causal Observational Weight Learning (NeurIPS 2025)
    stage2 = train_stage2_causal_weights(seed=2026)
    print("Stage-2 Causal DR result:", json.dumps(stage2, ensure_ascii=False))

    # 4. Export compact pure-JSON model artifact for TypeScript Host
    sd = {k: v.detach().cpu().numpy() for k, v in model.state_dict().items()}
    protos_norm = sd["prototypes"] / np.maximum(np.linalg.norm(sd["prototypes"], axis=1, keepdims=True), 1e-8)
    scale_val = float(np.clip(math.exp(float(sd["log_scale"].item())), 1.0, 25.0))

    train_corpus_sha = hashlib.sha256(
        json.dumps(RAW_SAMPLES, ensure_ascii=False).encode("utf-8")
    ).hexdigest()

    artifact = {
        "schemaVersion": 1,
        "modelId": "dsh-router-v1-dual-contrastive-causal",
        "classes": CLASSES,
        "pragmaticFeatures": PRAGMATIC_NAMES,
        "channels": {
            "active": {"terms": list(vocab_a.keys()), "idf": [round(x, 5) for x in idf_a]},
            "bg": {"terms": list(vocab_b.keys()), "idf": [round(x, 5) for x in idf_b]},
            "global": {"terms": list(vocab_g.keys()), "idf": [round(x, 5) for x in idf_g]},
        },
        "encoder": {
            "inDim": int(X_train.shape[1]),
            "hiddenDim": 64,
            "embDim": 32,
            "w1": round_nested(sd["fc1.weight"], 4),
            "b1": round_nested(sd["fc1.bias"], 5),
            "ln1Weight": round_nested(sd["ln1.weight"], 5),
            "ln1Bias": round_nested(sd["ln1.bias"], 5),
            "ln1Eps": 1e-5,
            "w2": round_nested(sd["fc2.weight"], 4),
            "b2": round_nested(sd["fc2.bias"], 5),
            "prototypes": round_nested(protos_norm, 5),
            "logitScale": round(scale_val, 5),
            "logitBias": round_nested(sd["logit_bias"], 5),
        },
        "calibration": {
            "temperature": calibration["temperature"],
            "minStepConfidence": calibration["minStepConfidence"],
            "minProbMargin": calibration["minProbMargin"],
        },
        "stage2Weights": stage2["causalDr"]["weights"],
        "provenance": {
            "device": str(device),
            "gpuName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
            "trainCorpusSha256": train_corpus_sha,
            "leakageAudit": leakage,
            "bestEpoch": best_epoch,
            "trainAccuracy": round(train_acc, 4),
            "calibrationReport": calibration,
            "stage2Comparison": stage2,
            "wallSeconds": round(time.perf_counter() - t0, 3),
        },
    }

    model_path = out_dir / "router-model.json"
    model_bytes = json.dumps(artifact, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    model_path.write_bytes(model_bytes)
    model_sha = hashlib.sha256(model_bytes).hexdigest()

    # Export parity reference vectors for Python <-> TypeScript exact verification
    parity_prompts = [
        "请逐篇校准出版日期。",
        "这些日期和结论都已经核实好了。请把它们编成一段能在组会上直接念的汇报稿，日期照抄即可。",
        "要继续搜论文，还是先核对手里的证据？我还没定，等我确认了再开始。",
        "目标五篇，现在只有三篇。请再找两篇合条件的，把各自的来源也贴上来。",
        "请用群内定向消息，把这份证据单独转交给下一位核验人，保留发送回执。",
        "我刚刚已经确认好了，现在立刻去核查那几篇论文的首次发表时间。",
    ]
    parity_rows = []
    with torch.no_grad():
        for p in parity_prompts:
            a_tf, b_tf, g_tf, prag = extract_channels(p)
            vec = (
                vectorize_channel(a_tf, vocab_a, idf_a)
                + vectorize_channel(b_tf, vocab_b, idf_b)
                + vectorize_channel(g_tf, vocab_g, idf_g)
                + prag
            )
            xt = torch.tensor([vec], dtype=torch.float32, device=device)
            lg = model(xt)[0].cpu().numpy()[0]
            probs = F.softmax(torch.tensor(lg / calibration["temperature"]), dim=-1).numpy()
            parity_rows.append({
                "prompt": p,
                "pragmatic": prag,
                "logits": [round(float(v), 5) for v in lg],
                "probs": [round(float(v), 5) for v in probs],
                "topClass": CLASSES[int(probs.argmax())],
            })
    (out_dir / "parity-reference.json").write_text(
        json.dumps(parity_rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    report = {
        "status": "TRAINED",
        "modelFile": str(model_path),
        "modelBytes": len(model_bytes),
        "modelSha256": model_sha,
        "vocabSizes": {"active": len(vocab_a), "bg": len(vocab_b), "global": len(vocab_g), "totalDim": int(X_train.shape[1])},
        "history": history,
        "provenance": artifact["provenance"],
    }
    (out_dir / "training-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Exported {model_path} ({len(model_bytes)/1024:.1f} KB, sha256={model_sha[:16]}...) in {report['provenance']['wallSeconds']}s")


if __name__ == "__main__":
    main()
