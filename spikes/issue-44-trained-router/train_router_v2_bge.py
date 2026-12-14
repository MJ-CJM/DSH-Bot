"""
DSH-Router v2-BGE Trainer & Evaluator Backbone (BAAI/bge-small-zh-v1.5 + Dual-Contrastive Residual Adapter).

Architecture (100% Unified & Inductive across ALL domains — zero closed-set step classifier!):
  - Stage 0: Universal Discourse Parser v2 (`active_text`, `bg_text`, `pragmatic_16d`)
  - Stage 1: BGE Pragmatic Abstention Gate (`[BGE(full), BGE(active), BGE(bg), pragmatic_16d]`
             -> Dual-Contrastive MLP -> `act / abstain:wait / abstain:chitchat / abstain:ambiguous-or-conflict`)
  - Stage 2: Unified Inductive BGE Residual Bi-Encoder:
             g_theta(e) = Norm(e + alpha * MLP_theta(e))
             Matches g_theta(BGE(active_text)) against g_theta(BGE(step_descriptor_k)) for ANY group's steps!
             Trained with RouterDC Dual-Contrastive Loss STRICTLY on Paper-domain training samples
             (ZERO Software-Dev or Meeting-Ops training samples; ZERO overlap with Splits A-G!).
  - Stage 3: Same Regime-Aware Adaptive Bayesian Causal DR Scorer as v2-Lite.

Saves trained weights to `router-model-v2-bge.pt` + `training-report-v2-bge.json`.
"""
from __future__ import annotations

import json
import math
import random
import time
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from transformers import AutoModel, AutoTokenizer

from discourse_v2 import extract_channels_v2, normalize_text
from train_data_v2 import PRAGMATIC_CLASSES, audit_v2_zero_leakage, build_v2_datasets
from train_router import DualContrastiveRouterNet, dual_contrastive_loss, expected_calibration_error, set_seed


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

PAPER_DESCRIPTORS = {
    "research": "文献检索与论文补齐 研究员：从资料库或 arXiv 检索、搜索、寻找、收集、补找、补齐、凑齐近三年符合条件的学术论文与文献候选，并附上原始来源与引用出处。",
    "review": "日期与证据核验 审阅员：对照论文原文首页与引文段落，逐篇核对、校验、核验、查验、核实、复核发表日期、出版年份、首次公开时间以及证据是否支持核心结论。",
    "write": "报告与简报撰写 写作员：基于已经确认或核验无误的材料与结论，撰写、编写、整理、汇总、润色、起草正式报告、组会汇报稿、一页简报、对外纪要、发言提纲或摘要。",
    "relay-evidence": "群内定向转交证据 审阅员：通过群内定向消息工具单独转交、转发、递交、发送已核验的证据材料与引文出处给下一位协作者，并保留发送回执。",
}


class BgeEmbedder:
    def __init__(self, model_dir: Path):
        self.tok = AutoTokenizer.from_pretrained(str(model_dir), local_files_only=True)
        self.mod = AutoModel.from_pretrained(str(model_dir), local_files_only=True)
        self.mod.eval()
        self._cache: Dict[str, np.ndarray] = {}

    @torch.no_grad()
    def encode(self, texts: Sequence[str], batch_size: int = 32) -> np.ndarray:
        missing = [t for t in dict.fromkeys(texts) if t and t not in self._cache]
        for start in range(0, len(missing), batch_size):
            batch = missing[start : start + batch_size]
            enc = self.tok(batch, padding=True, truncation=True, max_length=256, return_tensors="pt")
            out = self.mod(**enc)
            cls_emb = F.normalize(out.last_hidden_state[:, 0, :], p=2, dim=-1).cpu().numpy().astype(np.float32)
            for t, v in zip(batch, cls_emb):
                self._cache[t] = v
        dim = self.mod.config.hidden_size
        res = np.zeros((len(texts), dim), dtype=np.float32)
        for i, t in enumerate(texts):
            if t:
                res[i] = self._cache[t]
        return res


class ResidualMetricAdapter(nn.Module):
    """Metric-preserving residual bi-encoder adapter: keeps BGE zero-shot geometry while sharpening task boundaries."""

    def __init__(self, dim: int = 512, bottleneck: int = 128, alpha: float = 0.30):
        super().__init__()
        self.alpha = alpha
        self.net = nn.Sequential(
            nn.Linear(dim, bottleneck),
            nn.LayerNorm(bottleneck),
            nn.GELU(),
            nn.Dropout(0.25),
            nn.Linear(bottleneck, dim),
        )
        # Near-identity initialization so zero-shot geometry starts intact
        nn.init.zeros_(self.net[-1].weight)
        nn.init.zeros_(self.net[-1].bias)
        self.log_scale = nn.Parameter(torch.tensor(math.log(12.0)))

    def forward(self, e: torch.Tensor) -> torch.Tensor:
        return F.normalize(e + self.alpha * self.net(e), p=2, dim=-1, eps=1e-8)


def main() -> None:
    t0 = time.perf_counter()
    set_seed(42)
    repo_root = Path(__file__).resolve().parents[2]
    out_dir = Path(__file__).resolve().parent
    model_dir = repo_root.parent / ".model-cache" / "bge-small-zh-v1.5"

    leakage = audit_v2_zero_leakage(repo_root, max_jaccard=0.52)
    print("BGE V2 ZERO-LEAKAGE PASS:", json.dumps(leakage, ensure_ascii=False))

    pragmatic_samples, paper_step_samples = build_v2_datasets()
    embedder = BgeEmbedder(model_dir)

    # Benchmark raw single-query CPU encoding latency
    lat_samples = [
        "目标五篇，现在只有三篇。请再找两篇合条件的，把各自的来源也贴上来。",
        "这些日期和结论都已经核实好了。请把它们编成一段能在组会上直接念的汇报稿。",
        "登录接口在空 token 时会报空指针崩溃，请把这个 bug 修好。",
    ]
    # Warmup
    embedder.encode(lat_samples)
    embedder._cache.clear()
    t_lat0 = time.perf_counter()
    for s in lat_samples * 5:
        embedder._cache.clear()
        embedder.encode([s])
    single_encode_ms = ((time.perf_counter() - t_lat0) / (len(lat_samples) * 5)) * 1000.0
    print(f"Measured BGE-small-zh single-text CPU encode latency: {single_encode_ms:.2f} ms")

    # Pre-encode all training utterances (full, active, bg)
    def build_bge_features(samples: Sequence[Tuple[str, str, str]]):
        fulls, actives, bgs, prags = [], [], [], []
        for _, txt, _ in samples:
            _, _, _, prag, act_t, bg_t = extract_channels_v2(txt)
            fulls.append(normalize_text(txt))
            actives.append(act_t)
            bgs.append(bg_t)
            prags.append(prag)
        e_full = embedder.encode(fulls)
        e_act = embedder.encode(actives)
        e_bg = embedder.encode(bgs)
        p_arr = np.array(prags, dtype=np.float32)
        return e_full, e_act, e_bg, p_arr

    # ==================== Stage 1: BGE Pragmatic Abstention Gate ====================
    ef_p, ea_p, eb_p, pr_p = build_bge_features(pragmatic_samples)
    X_prag = np.concatenate([ef_p, ea_p, eb_p, pr_p], axis=1)  # 1552-d
    y_prag = np.array([PRAGMATIC_CLASSES.index(lbl) for lbl, _, _ in pragmatic_samples], dtype=np.int64)
    all_pg_grps = sorted({g for _, _, g in pragmatic_samples})
    pg_g2id = {g: i for i, g in enumerate(all_pg_grps)}
    grp_prag = np.array([pg_g2id[g] for _, _, g in pragmatic_samples], dtype=np.int64)

    tr_p, va_p = stratified_split_generic(pragmatic_samples, PRAGMATIC_CLASSES, val_ratio=0.18, seed=42)
    pg_net = DualContrastiveRouterNet(in_dim=X_prag.shape[1], hidden_dim=96, emb_dim=32, num_classes=len(PRAGMATIC_CLASSES))
    cls_w = torch.tensor([1.0, 1.45, 1.35, 1.25], dtype=torch.float32)
    opt_p = torch.optim.AdamW(pg_net.parameters(), lr=2.5e-3, weight_decay=3e-2)
    sched_p = torch.optim.lr_scheduler.CosineAnnealingLR(opt_p, T_max=220, eta_min=1e-4)

    Xtr_t, ytr_t, gtr_t = torch.tensor(X_prag[tr_p]), torch.tensor(y_prag[tr_p]), torch.tensor(grp_prag[tr_p])
    Xva_t, yva_t = torch.tensor(X_prag[va_p]), torch.tensor(y_prag[va_p])

    best_vl, best_ep_p, best_sd_p = float("inf"), 0, None
    for ep in range(1, 221):
        pg_net.train()
        perm = torch.randperm(len(Xtr_t))
        for s in range(0, len(Xtr_t), 64):
            idx = perm[s : s + 64]
            opt_p.zero_grad()
            lg, emb, protos = pg_net(Xtr_t[idx])
            loss, _ = dual_contrastive_loss(lg, emb, protos, ytr_t[idx], gtr_t[idx], cls_w)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(pg_net.parameters(), 2.0)
            opt_p.step()
        sched_p.step()
        pg_net.eval()
        with torch.no_grad():
            vlg, _, _ = pg_net(Xva_t)
            vce = float(F.cross_entropy(vlg, yva_t).item())
        if vce < best_vl and ep >= 25:
            best_vl, best_ep_p = vce, ep
            best_sd_p = {k: v.detach().clone() for k, v in pg_net.state_dict().items()}

    assert best_sd_p is not None
    pg_net.load_state_dict(best_sd_p)
    pg_net.eval()
    with torch.no_grad():
        va_lg_p = pg_net(Xva_t)[0].numpy()
    best_Tp, best_obj = 1.0, float("inf")
    for cT in np.linspace(1.0, 2.5, 61):
        p = F.softmax(torch.tensor(va_lg_p) / float(cT), dim=-1).numpy()
        obj = float(F.cross_entropy(torch.tensor(va_lg_p) / float(cT), yva_t).item()) + 0.5 * expected_calibration_error(p, y_prag[va_p])
        if obj < best_obj:
            best_obj, best_Tp = obj, float(cT)
    p_va_p = F.softmax(torch.tensor(va_lg_p) / best_Tp, dim=-1).numpy()
    pg_val_acc = float((p_va_p.argmax(axis=1) == y_prag[va_p]).mean())
    print(f"[BGE Stage1-PragmaticGate] bestEp={best_ep_p} valAcc={pg_val_acc:.4f} T={best_Tp:.3f}")

    # ==================== Stage 2: Unified Inductive Residual Bi-Encoder ====================
    step_ids = list(PAPER_DESCRIPTORS.keys())  # 4 actionable paper steps
    step_desc_emb = torch.tensor(embedder.encode([PAPER_DESCRIPTORS[k] for k in step_ids]))  # [4, 512]

    _, ea_s, _, _ = build_bge_features(paper_step_samples)
    # Split Paper samples into train / val (including OOS samples for OOS margin + threshold calibration!)
    step_classes_all = step_ids + ["out-of-scope"]
    tr_s, va_s = stratified_split_generic(paper_step_samples, step_classes_all, val_ratio=0.18, seed=43)

    adapter = ResidualMetricAdapter(dim=512, bottleneck=128, alpha=0.30)
    opt_a = torch.optim.AdamW(adapter.parameters(), lr=2e-3, weight_decay=3e-2)
    sched_a = torch.optim.lr_scheduler.CosineAnnealingLR(opt_a, T_max=180, eta_min=1e-4)

    ea_tr = torch.tensor(ea_s[tr_s])
    y_tr_s = torch.tensor([step_classes_all.index(paper_step_samples[i][0]) for i in tr_s], dtype=torch.long)
    ea_va = torch.tensor(ea_s[va_s])
    y_va_s = torch.tensor([step_classes_all.index(paper_step_samples[i][0]) for i in va_s], dtype=torch.long)
    oos_idx = step_classes_all.index("out-of-scope")

    best_va_s, best_ep_s, best_sd_a = float("inf"), 0, None
    for ep in range(1, 181):
        adapter.train()
        opt_a.zero_grad()
        q_emb = adapter(ea_tr)
        d_emb = adapter(step_desc_emb)  # [4, 512]
        scale = torch.clamp(adapter.log_scale.exp(), 4.0, 22.0)
        cos_mat = q_emb @ d_emb.T  # [N, 4]

        in_mask = y_tr_s != oos_idx
        oos_mask = y_tr_s == oos_idx
        # Loss 1: In-domain step InfoNCE matching active utterance to its step descriptor
        loss_in = F.cross_entropy(scale * cos_mat[in_mask], y_tr_s[in_mask])
        # Loss 2: OOS margin push-down (ensure OOS utterances stay below cosine 0.42 to all domain steps!)
        if oos_mask.any():
            oos_max = cos_mat[oos_mask].max(dim=1).values
            loss_oos = F.relu(oos_max - 0.42).pow(2).mean()
        else:
            loss_oos = torch.tensor(0.0)
        # Loss 3: Mild L2 regularization on residual delta to preserve BGE zero-shot geometry for unseen domains!
        reg_geo = ((q_emb - ea_tr).pow(2).sum(dim=1).mean() + (d_emb - step_desc_emb).pow(2).sum(dim=1).mean())
        loss = loss_in + 3.0 * loss_oos + 0.35 * reg_geo
        loss.backward()
        torch.nn.utils.clip_grad_norm_(adapter.parameters(), 2.0)
        opt_a.step()
        sched_a.step()

        adapter.eval()
        with torch.no_grad():
            qv = adapter(ea_va)
            dv = adapter(step_desc_emb)
            cmv = qv @ dv.T
            vin = y_va_s != oos_idx
            voos = y_va_s == oos_idx
            vloss = float(F.cross_entropy(scale * cmv[vin], y_va_s[vin]).item())
            if voos.any():
                vloss += 3.0 * float(F.relu(cmv[voos].max(dim=1).values - 0.42).pow(2).mean().item())
        if vloss < best_va_s and ep >= 20:
            best_va_s, best_ep_s = vloss, ep
            best_sd_a = {k: v.detach().clone() for k, v in adapter.state_dict().items()}

    assert best_sd_a is not None
    adapter.load_state_dict(best_sd_a)
    adapter.eval()

    # Calibrate OOS cosine threshold & minMargin STRICTLY on Paper validation split!
    with torch.no_grad():
        qv = adapter(ea_va)
        dv = adapter(step_desc_emb)
        cmv = (qv @ dv.T).numpy()

    best_th_acc, best_oos_th = -1.0, 0.50
    for th in np.linspace(0.35, 0.68, 67):
        ok = 0
        for row, gt in zip(cmv, y_va_s.numpy()):
            top_i = int(row.argmax())
            top_v = float(row[top_i])
            if gt == oos_idx:
                if top_v < th:
                    ok += 1
            else:
                if top_v >= th and top_i == int(gt):
                    ok += 1
        acc = ok / len(cmv)
        if acc > best_th_acc or (acc == best_th_acc and abs(th - 0.50) < abs(best_oos_th - 0.50)):
            best_th_acc, best_oos_th = acc, float(th)

    in_scores = cmv[y_va_s.numpy() != oos_idx].max(axis=1)
    oos_scores = cmv[y_va_s.numpy() == oos_idx].max(axis=1)
    print(f"[BGE Stage2-InductiveBiEncoder] bestEp={best_ep_s} valAcc={best_th_acc:.4f} oosTh={best_oos_th:.3f} | inMean={in_scores.mean():.3f} oosMean={oos_scores.mean():.3f}")

    # Load stage3 & stage4 from v2-Lite report so comparison isolates ONLY Stage1+Stage2 backbone!
    v2_lite = json.loads((out_dir / "router-model-v2-lite.json").read_text(encoding="utf-8"))

    ckpt = {
        "modelId": "dsh-router-v2-bge-inductive-causal",
        "bgeDir": str(model_dir),
        "pragmaticClasses": PRAGMATIC_CLASSES,
        "pragmaticState": pg_net.state_dict(),
        "pragmaticTemp": best_Tp,
        "adapterState": adapter.state_dict(),
        "oosThreshold": round(best_oos_th, 4),
        "minSimMargin": 0.02,
        "stage3Scoring": v2_lite["stage3Scoring"],
        "stage4Progress": v2_lite["stage4Progress"],
    }
    ckpt_path = out_dir / "router-model-v2-bge.pt"
    torch.save(ckpt, ckpt_path)

    report = {
        "modelId": ckpt["modelId"],
        "ckptFile": str(ckpt_path),
        "singleEncodeCpuMs": round(single_encode_ms, 2),
        "pragmaticValAcc": round(pg_val_acc, 4),
        "pragmaticTemp": round(best_Tp, 4),
        "inductiveValAcc": round(best_th_acc, 4),
        "oosThreshold": round(best_oos_th, 4),
        "inDomainCosMean": round(float(in_scores.mean()), 4),
        "oosCosMean": round(float(oos_scores.mean()), 4),
        "leakageAudit": leakage,
        "wallSeconds": round(time.perf_counter() - t0, 2),
    }
    (out_dir / "training-report-v2-bge.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("Saved DSH-Router v2-BGE:", json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
