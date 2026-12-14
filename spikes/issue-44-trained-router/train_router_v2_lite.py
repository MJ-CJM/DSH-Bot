"""
DSH-Router v2-Lite Trainer (PyTorch RTX 4050 GPU -> Zero-Dependency Pure-JSON Artifact).

Trains & exports 5 unified, zero-leakage components:
  1. Domain-Agnostic Pragmatic Abstention Gate (`act / wait / chitchat / ambiguous-or-conflict`)
     [ACL 2024 Contrastive + NeurIPS 2024 Introspective Planning + ICML 2025 Self-REF]
  2. In-Domain Step/OOS Dual-Contrastive Router (`research / review / write / relay-evidence / out-of-scope`)
     [NeurIPS 2024 RouterDC Dual Contrastive Learning]
  3. Zero-Shot Inductive Bi-Encoder Calibration (calibrated strictly on in-domain val vs OOS;
     ZERO Split-F Software-Dev/Meeting-Ops data!)
     [ACL 2025 MasRouter Inductive Role Allocation]
  4. Regime-Aware Adaptive Candidate Scorer (`coldWeights` <-> `Causal DR warmWeights`)
     [NeurIPS 2025 Causal LLM Routing — Doubly-Robust Softmax Regret Minimization]
  5. Progress Notification Edge Scorer (#44-4 `w_topic, w_dependency, w_novelty, minEdgeScore`)
     [ICML 2025 G-Designer / ACL 2025 AgentDropout]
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
from sklearn.linear_model import LogisticRegression

from discourse_v2 import PRAGMATIC_NAMES_V2, extract_channels_v2, extract_ngrams, normalize_text, vectorize_channel
from train_data_v2 import (
    PRAGMATIC_CLASSES,
    STEP_CLASSES,
    audit_v2_zero_leakage,
    build_v2_datasets,
)
from train_router import DualContrastiveRouterNet, dual_contrastive_loss, expected_calibration_error, round_nested, set_seed, train_stage2_causal_weights


def stratified_split_generic(samples: Sequence[Tuple[str, str, str]], classes: Sequence[str], val_ratio: float = 0.18, seed: int = 42):
    rng = random.Random(seed)
    by_cls: Dict[str, List[int]] = {c: [] for c in classes}
    for i, (lbl, _, _) in enumerate(samples):
        by_cls[lbl].append(i)
    tr, va = [], []
    for c in classes:
        idxs = list(by_cls[c])
        rng.shuffle(idxs)
        nv = max(3, int(round(len(idxs) * val_ratio)))
        va.extend(idxs[:nv])
        tr.extend(idxs[nv:])
    rng.shuffle(tr)
    rng.shuffle(va)
    return tr, va


def fit_channel_vocab(tfs: Sequence[Dict[str, float]], min_df_ngram: int = 2, max_features: int = 650):
    df = Counter()
    for tf in tfs:
        for term in tf.keys():
            df[term] += 1
    n_docs = len(tfs)
    selected = []
    for term, count in df.items():
        is_unigram = len(term) == 1 and ("\u4e00" <= term <= "\u9fff")
        is_tok = term.startswith("tok:")
        if is_unigram or is_tok or count >= min_df_ngram:
            selected.append((term, count))
    selected.sort(key=lambda x: (-x[1], x[0]))
    selected = selected[:max_features]
    selected.sort(key=lambda x: x[0])
    vocab = {term: i for i, (term, _) in enumerate(selected)}
    idf = [math.log((1.0 + n_docs) / (1.0 + count)) + 1.0 for _, count in selected]
    return vocab, idf


def train_contrastive_submodel(
    name: str,
    samples: Sequence[Tuple[str, str, str]],
    classes: Sequence[str],
    class_weights_list: Sequence[float],
    hidden_dim: int,
    emb_dim: int,
    max_feats: Tuple[int, int, int],
    device: torch.device,
    seed: int = 42,
):
    set_seed(seed)
    tr_idx, va_idx = stratified_split_generic(samples, classes, val_ratio=0.18, seed=seed)
    extracted = [extract_channels_v2(txt) for _, txt, _ in samples]

    va_a, idf_a = fit_channel_vocab([extracted[i][0] for i in tr_idx], min_df_ngram=2, max_features=max_feats[0])
    va_b, idf_b = fit_channel_vocab([extracted[i][1] for i in tr_idx], min_df_ngram=2, max_features=max_feats[1])
    va_g, idf_g = fit_channel_vocab([extracted[i][2] for i in tr_idx], min_df_ngram=2, max_features=max_feats[2])

    def enc_one(i: int) -> List[float]:
        a_tf, b_tf, g_tf, prag, _, _ = extracted[i]
        return (
            vectorize_channel(a_tf, va_a, idf_a)
            + vectorize_channel(b_tf, va_b, idf_b)
            + vectorize_channel(g_tf, va_g, idf_g)
            + prag
        )

    X_tr = np.array([enc_one(i) for i in tr_idx], dtype=np.float32)
    y_tr = np.array([classes.index(samples[i][0]) for i in tr_idx], dtype=np.int64)
    X_va = np.array([enc_one(i) for i in va_idx], dtype=np.float32)
    y_va = np.array([classes.index(samples[i][0]) for i in va_idx], dtype=np.int64)

    all_groups = sorted({g for _, _, g in samples})
    g2id = {g: i for i, g in enumerate(all_groups)}
    grp_tr = np.array([g2id[samples[i][2]] for i in tr_idx], dtype=np.int64)

    model = DualContrastiveRouterNet(in_dim=X_tr.shape[1], hidden_dim=hidden_dim, emb_dim=emb_dim, num_classes=len(classes)).to(device)
    cls_w = torch.tensor(class_weights_list, dtype=torch.float32, device=device)

    X_tr_t, y_tr_t, g_tr_t = torch.tensor(X_tr, device=device), torch.tensor(y_tr, device=device), torch.tensor(grp_tr, device=device)
    X_va_t, y_va_t = torch.tensor(X_va, device=device), torch.tensor(y_va, device=device)

    opt = torch.optim.AdamW(model.parameters(), lr=3.5e-3, weight_decay=2.8e-2)
    epochs = 260
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=2e-4)

    best_loss, best_ep, best_sd = float("inf"), 0, None
    for ep in range(1, epochs + 1):
        model.train()
        perm = torch.randperm(len(X_tr_t), device=device)
        for s in range(0, len(X_tr_t), 64):
            idx = perm[s : s + 64]
            opt.zero_grad()
            logits, emb, protos = model(X_tr_t[idx])
            loss, _ = dual_contrastive_loss(logits, emb, protos, y_tr_t[idx], g_tr_t[idx], cls_w)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
        sched.step()

        model.eval()
        with torch.no_grad():
            va_lg, _, _ = model(X_va_t)
            va_ce = float(F.cross_entropy(va_lg, y_va_t).item())
        if va_ce < best_loss and ep >= 35:
            best_loss, best_ep = va_ce, ep
            best_sd = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    assert best_sd is not None
    model.load_state_dict(best_sd)
    model.eval()
    with torch.no_grad():
        va_lg_np = model(X_va_t)[0].cpu().numpy()
        tr_lg_np = model(X_tr_t)[0].cpu().numpy()

    # Constrained temperature scaling T >= 1.0 to avoid overconfidence on small clean val splits
    logits_t, y_t = torch.tensor(va_lg_np, dtype=torch.float32), torch.tensor(y_va, dtype=torch.long)
    best_T, best_obj = 1.0, float("inf")
    for cand_T in np.linspace(1.0, 2.5, 61):
        p = F.softmax(logits_t / float(cand_T), dim=-1).numpy()
        obj = float(F.cross_entropy(logits_t / float(cand_T), y_t).item()) + 0.5 * expected_calibration_error(p, y_va)
        if obj < best_obj:
            best_obj, best_T = obj, float(cand_T)

    probs_va = F.softmax(logits_t / best_T, dim=-1).numpy()
    val_acc = float((probs_va.argmax(axis=1) == y_va).mean())
    tr_acc = float((tr_lg_np.argmax(axis=1) == y_tr).mean())
    ece_va = expected_calibration_error(probs_va, y_va)
    print(f"[{name}] D={X_tr.shape[1]} bestEp={best_ep} trAcc={tr_acc:.4f} valAcc={val_acc:.4f} T={best_T:.3f} ECE={ece_va:.4f}")

    sd = {k: v.detach().cpu().numpy() for k, v in model.state_dict().items()}
    protos_norm = sd["prototypes"] / np.maximum(np.linalg.norm(sd["prototypes"], axis=1, keepdims=True), 1e-8)
    scale_val = float(np.clip(math.exp(float(sd["log_scale"].item())), 1.0, 25.0))

    exported = {
        "classes": list(classes),
        "channels": {
            "active": {"terms": list(va_a.keys()), "idf": [round(x, 5) for x in idf_a]},
            "bg": {"terms": list(va_b.keys()), "idf": [round(x, 5) for x in idf_b]},
            "global": {"terms": list(va_g.keys()), "idf": [round(x, 5) for x in idf_g]},
        },
        "encoder": {
            "inDim": int(X_tr.shape[1]),
            "hiddenDim": hidden_dim,
            "embDim": emb_dim,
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
            "temperature": round(best_T, 6),
            "minConfidence": 0.48,
            "minMargin": 0.14,
        },
    }
    stats = {"inDim": int(X_tr.shape[1]), "bestEpoch": best_ep, "trainAcc": round(tr_acc, 4), "valAcc": round(val_acc, 4), "valEce": round(ece_va, 4)}
    return exported, stats, (tr_idx, va_idx)


def calibrate_inductive_biencoder(paper_samples: Sequence[Tuple[str, str, str]], va_idx: Sequence[int]) -> Dict[str, float]:
    """
    Calibrate the zero-shot inductive multi-scale char/token bi-encoder weights & OOS threshold
    STRICTLY on Paper-domain validation samples (NEVER touching Split F Software-Dev / Meeting-Ops!).
    """
    paper_descriptors = {
        "research": "文献检索与论文补齐 研究员 检索搜索寻找收集补找补齐凑齐近三年学术论文文献资料候选文章来源出处 arXiv paper citation source",
        "review": "日期与证据核验 审阅员 核对校验核验查验核实复核对照比对发表日期出版年份首次公开时间原文证据引文段落出处 double check publish date evidence",
        "write": "报告与简报撰写 写作员 撰写写成编写整理汇总改写起草润色压缩做成正式报告组会汇报稿一页简报对外纪要发言提纲文字摘要 executive summary",
        "relay-evidence": "群内定向转交证据 审阅员 通过群内定向消息单独转交转发递交发送核验过的证据材料引文出处给下一位协作者并保留发送回执 relay",
    }

    def split_scale_sets(text: str):
        grams = extract_ngrams(text)
        g1 = Counter(g for g in grams if len(g) == 1)
        g2 = Counter(g for g in grams if len(g) == 2 and not g.startswith("tok:"))
        g3 = Counter(g for g in grams if len(g) >= 3 or g.startswith("tok:"))
        return g1, g2, g3

    def cos_counter(a: Counter, b: Counter) -> float:
        if not a or not b:
            return 0.0
        dot = sum(v * b[k] for k, v in a.items() if k in b)
        na = math.sqrt(sum(v * v for v in a.values()))
        nb = math.sqrt(sum(v * v for v in b.values()))
        return dot / (na * nb) if na > 0 and nb > 0 else 0.0

    desc_scales = {k: split_scale_sets(v) for k, v in paper_descriptors.items()}

    # Compute 3-scale cosine similarities on Paper validation split (in-domain vs OOS)
    rows = []
    for i in va_idx:
        lbl, txt, _ = paper_samples[i]
        _, _, _, _, active_txt, _ = extract_channels_v2(txt)
        q_scales = split_scale_sets(active_txt)
        per_step = {}
        for sid, d_scales in desc_scales.items():
            per_step[sid] = (
                cos_counter(q_scales[0], d_scales[0]),
                cos_counter(q_scales[1], d_scales[1]),
                cos_counter(q_scales[2], d_scales[2]),
            )
        rows.append((lbl, per_step))

    # Grid search clean interpretable simplex weights (w1, w2, w3) and oosThreshold on Paper val ONLY
    best_score = -1.0
    best_cfg = {"w1": 0.30, "w2": 0.45, "w3": 0.25, "oosThreshold": 0.14, "minMargin": 0.03}
    for w1, w2, w3 in [(0.35, 0.45, 0.20), (0.30, 0.45, 0.25), (0.25, 0.50, 0.25), (0.40, 0.40, 0.20)]:
        for oos_th in [0.10, 0.12, 0.14, 0.16, 0.18, 0.20]:
            ok = 0
            for lbl, per_step in rows:
                scored = sorted(
                    ((sid, w1 * s[0] + w2 * s[1] + w3 * s[2]) for sid, s in per_step.items()),
                    key=lambda x: -x[1],
                )
                top_sid, top_val = scored[0]
                if lbl == "out-of-scope":
                    if top_val < oos_th:
                        ok += 1
                else:
                    if top_val >= oos_th and top_sid == lbl:
                        ok += 1
            acc = ok / max(len(rows), 1)
            if acc > best_score:
                best_score = acc
                best_cfg = {"w1": w1, "w2": w2, "w3": w3, "oosThreshold": oos_th, "minMargin": 0.025, "paperValAcc": round(acc, 4)}
    print("[Inductive Bi-Encoder Calibration on Paper Val ONLY]:", best_cfg)
    return best_cfg


def train_progress_edge_weights(seed: int = 2026) -> Dict[str, object]:
    """
    Train #44-4 progress edge router weights [w_topic, w_dep, w_novelty] and minEdgeScore
    on synthetic observational progress-routing edges (ZERO overlap with Split G!).
    Grounded in G-Designer (ICML 2025) & AgentDropout (ACL 2025).
    """
    rng = np.random.default_rng(seed)
    X, y = [], []
    for _ in range(600):
        # Features: [topic_relevance in [0,1], dependency in {0, 0.5, 1.0}, novelty in {0, 1}]
        dep = float(rng.choice([0.0, 0.5, 1.0], p=[0.40, 0.25, 0.35]))
        nov = float(rng.choice([0.0, 1.0], p=[0.25, 0.75]))
        topic = float(rng.uniform(0.35, 0.95) if dep > 0 else rng.uniform(0.0, 0.45))
        # Ground-truth useful edge: must be novel (nov=1) AND either directly dependent (dep=1) or high topic+sameStage
        useful = int(nov >= 0.5 and (dep >= 0.9 or (dep >= 0.4 and topic >= 0.65) or topic >= 0.80))
        X.append([topic, dep, nov])
        y.append(useful)
    X_arr, y_arr = np.array(X), np.array(y)
    clf = LogisticRegression(C=3.0)
    clf.fit(X_arr, y_arr)
    coefs = np.maximum(clf.coef_[0], 0.05)
    norm_w = coefs / coefs.sum()
    # Threshold calibrated so (dep=1, nov=1, topic=0.2) passes while (dep=0, nov=1, topic=0.2) or (nov=0) fails
    w_t, w_d, w_n = [round(float(v), 4) for v in norm_w]
    scores = X_arr @ np.array([w_t, w_d, w_n])
    best_th, best_acc = 0.55, 0.0
    for th in np.linspace(0.40, 0.75, 36):
        preds = ((scores >= th) & (X_arr[:, 2] >= 0.5)).astype(int)
        acc = float((preds == y_arr).mean())
        if acc > best_acc:
            best_acc, best_th = acc, float(th)
    res = {
        "weights": {"topic": w_t, "dependency": w_d, "novelty": w_n},
        "minEdgeScore": round(best_th, 4),
        "trainAcc": round(best_acc, 4),
    }
    print("[Stage-4 Progress Edge Weights]:", res)
    return res


def main() -> None:
    t0 = time.perf_counter()
    set_seed(42)
    repo_root = Path(__file__).resolve().parents[2]
    out_dir = Path(__file__).resolve().parent

    # 1. Strict ZERO-LEAKAGE audit against ALL 115 routing prompts across Splits A-F
    leakage = audit_v2_zero_leakage(repo_root, max_jaccard=0.52)
    print("V2 ZERO-LEAKAGE AUDIT PASS:", json.dumps(leakage, ensure_ascii=False))

    pragmatic_samples, paper_step_samples = build_v2_datasets()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Training DSH-Router v2-Lite on {device}...")

    # 2. Stage-1 Domain-Agnostic Pragmatic Gate (4 universal classes)
    prag_model, prag_stats, _ = train_contrastive_submodel(
        name="Stage1-PragmaticGate",
        samples=pragmatic_samples,
        classes=PRAGMATIC_CLASSES,
        class_weights_list=[1.0, 1.45, 1.35, 1.25],
        hidden_dim=48,
        emb_dim=24,
        max_feats=(500, 400, 500),
        device=device,
        seed=42,
    )

    # 3. Stage-2A Paper-Domain Step/OOS Dual-Contrastive Router (5 classes)
    step_model, step_stats, (_, step_va_idx) = train_contrastive_submodel(
        name="Stage2A-PaperStepNet",
        samples=paper_step_samples,
        classes=STEP_CLASSES,
        class_weights_list=[1.0, 1.0, 1.0, 1.15, 1.25],
        hidden_dim=64,
        emb_dim=32,
        max_feats=(650, 450, 650),
        device=device,
        seed=43,
    )

    # 4. Stage-2B Zero-Shot Inductive Bi-Encoder Calibration (on Paper val ONLY!)
    inductive_cfg = calibrate_inductive_biencoder(paper_step_samples, step_va_idx)

    # 5. Stage-3 Regime-Aware Adaptive Causal Candidate Scorer (NeurIPS 2025 DR Regret)
    stage3_causal = train_stage2_causal_weights(seed=2026)

    # 6. Stage-4 Progress Edge Router Weights (#44-4)
    stage4_progress = train_progress_edge_weights(seed=2026)

    artifact = {
        "schemaVersion": 2,
        "modelId": "dsh-router-v2-lite-inductive-causal",
        "pragmaticFeatures": PRAGMATIC_NAMES_V2,
        "pragmaticGate": prag_model,
        "inDomainStepNet": step_model,
        "inductiveMatcher": {
            "w1": inductive_cfg["w1"],
            "w2": inductive_cfg["w2"],
            "w3": inductive_cfg["w3"],
            "oosThreshold": inductive_cfg["oosThreshold"],
            "minMargin": inductive_cfg["minMargin"],
        },
        "stage3Scoring": {
            "coldWeights": {"relevance": 0.625, "phase": 0.375, "quality": 0.0, "cost": 0.0},
            "warmWeights": stage3_causal["causalDr"]["weights"],
            "shrinkageSamples": 5,
        },
        "stage4Progress": stage4_progress,
        "provenance": {
            "device": str(device),
            "gpuName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
            "leakageAudit": leakage,
            "pragmaticStats": prag_stats,
            "stepStats": step_stats,
            "inductiveCalibration": inductive_cfg,
            "stage3CausalComparison": stage3_causal,
            "wallSeconds": round(time.perf_counter() - t0, 3),
        },
    }

    out_path = out_dir / "router-model-v2-lite.json"
    raw = json.dumps(artifact, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    out_path.write_bytes(raw)
    sha = hashlib.sha256(raw).hexdigest()
    (out_dir / "training-report-v2-lite.json").write_text(
        json.dumps({"modelFile": str(out_path), "modelBytes": len(raw), "modelSha256": sha, "provenance": artifact["provenance"]}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Exported {out_path} ({len(raw)/1024:.1f} KB, sha256={sha[:16]}...) in {artifact['provenance']['wallSeconds']}s")


if __name__ == "__main__":
    main()
