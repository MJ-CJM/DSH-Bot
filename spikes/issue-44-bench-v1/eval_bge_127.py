"""
Evaluates Method 5 (`DSH-Router v2-BGE`) on the EXACT SAME 115 routing inputs exported by `eval-bench-127.mjs`
(plus Stage-3 Adaptive Bayesian Causal DR Scorer + Layer-0 Hard Host Guardrails),
and combines with `bench-127-ts-results.json` to emit the complete 5-way ablation report across all 127 cases!
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch
import torch.nn.functional as F

TRAINER_DIR = Path(__file__).resolve().parents[1] / "issue-44-trained-router"
sys.path.insert(0, str(TRAINER_DIR))

from discourse_v2 import extract_channels_v2, normalize_text
from train_router import DualContrastiveRouterNet
from train_router_v2_bge import BgeEmbedder, ResidualMetricAdapter


def score_stage3_and_guardrails(case: dict, pred: dict, stage3_cfg: dict) -> dict:
    # Layer-0 Hard Guardrails (exact mirror of routing-observation.ts)
    if case.get("mention"):
        return {"selected": [case["mention"]], "status": "explicit", "reason": "mention", "path": "explicit"}
    if case.get("replyToBot"):
        return {"selected": [case["replyToBot"]], "status": "explicit", "reason": "reply", "path": "explicit"}
    if case.get("hasAttachments"):
        return {"selected": [], "status": "needs-confirmation", "reason": "attachment-access-unverified", "path": "guardrail"}

    if pred["kind"] == "abstain":
        return {"selected": [], "status": "needs-confirmation", "reason": pred["abstainReason"], "path": pred["path"], "confidence": pred["confidence"]}

    step = next((s for s in case["steps"] if s["id"] == pred["step"]), None)
    if not step:
        return {"selected": [], "status": "needs-confirmation", "reason": "unknown-step", "path": pred["path"]}

    total_pref = sum(p["weight"] for p in step.get("preferred", []))
    req_tools = set(step.get("requiredTools", []))
    if step.get("requireGroupMessage"):
        req_tools.add("group_message")

    eligible = []
    for order, m in enumerate(case["memberDetails"]):
        if not m.get("enabled", True):
            continue
        if not m.get("ready", True):
            continue
        if any(cap not in m["capabilities"] for cap in step["required"]):
            continue
        if any(t in m.get("deny", []) for t in req_tools):
            continue
        role = m["role"]
        phase = 1.0 if role == step["primaryRole"] else (0.5 if role in step.get("supportingRoles", []) else 0.0)
        pref_matched = [p for p in step.get("preferred", []) if p["capability"] in m["capabilities"]]
        relevance = (sum(p["weight"] for p in pref_matched) / total_pref) if total_pref > 0 else 0.5
        hist = next((h for h in m.get("history", []) if h["step"] == step["id"]), None)
        quality = ((hist["passed"] + 1) / (hist["accepted"] + 2)) if hist else 0.5
        tok_budget = step.get("tokenBudget", 4000)
        cost = 0.5 if (not hist or hist.get("medianTokens") is None) else min(hist["medianTokens"] / tok_budget, 1.0)
        eligible.append({
            "botId": m["botId"], "order": order, "role": role,
            "relevance": round(relevance, 6), "phase": phase, "quality": round(quality, 6), "cost": cost,
            "matchedPreferences": [p["capability"] for p in pref_matched],
            "acceptedSamples": hist["accepted"] if hist else 0,
            "costBasis": "neutral" if (not hist or hist.get("medianTokens") is None) else "declared-median",
        })

    if not eligible:
        return {"selected": [], "status": "no-eligible", "reason": "no-qualified-member", "step": step["id"], "path": pred["path"]}

    max_n = max(e["acceptedSamples"] for e in eligible)
    alpha = min(max_n / stage3_cfg["shrinkageSamples"], 1.0)
    cw, ww = stage3_cfg["coldWeights"], stage3_cfg["warmWeights"]
    w = {k: (1.0 - alpha) * cw[k] + alpha * ww[k] for k in ("relevance", "phase", "quality", "cost")}

    for e in eligible:
        e["score"] = round(w["relevance"] * e["relevance"] + w["phase"] * e["phase"] + w["quality"] * e["quality"] - w["cost"] * e["cost"], 6)
    eligible.sort(key=lambda r: (-r["score"], r["order"]))

    lead = eligible[0]
    second = eligible[1] if len(eligible) > 1 else None
    if lead["score"] < 0.50:
        return {"selected": [], "status": "needs-confirmation", "reason": "low-score", "step": step["id"], "path": pred["path"]}
    if second and round(lead["score"] - second["score"], 6) < 0.08:
        inter = set(step.get("interchangeable") or [])
        close = [r for r in eligible if round(lead["score"] - r["score"], 6) < 0.08]
        equiv = bool(inter) and all(
            r["botId"] in inter and r["score"] == lead["score"] and r["role"] == lead["role"]
            and r["phase"] == lead["phase"] and r["relevance"] == lead["relevance"]
            and r["quality"] == lead["quality"] and r["cost"] == lead["cost"]
            and r["costBasis"] == lead["costBasis"] and r["acceptedSamples"] == lead["acceptedSamples"]
            and r["matchedPreferences"] == lead["matchedPreferences"]
            for r in close
        )
        if equiv:
            close.sort(key=lambda r: (r["order"], r["botId"]))
            return {"selected": [close[0]["botId"]], "status": "recommend", "reason": "interchangeable-members", "step": step["id"], "path": pred["path"]}
        return {"selected": [], "status": "needs-confirmation", "reason": "close-scores", "step": step["id"], "path": pred["path"]}
    return {"selected": [lead["botId"]], "status": "recommend", "reason": "highest-score", "step": step["id"], "path": pred["path"], "confidence": pred["confidence"]}


def eval_outcome(out: dict, case: dict) -> dict:
    sel = out["selected"]
    acc = case["acceptable"]
    useful = int(any(b in acc for b in sel))
    extra = len(sel) - useful
    missed = int(len(acc) > 0) - useful
    exact = (extra == 0 and missed == 0)
    wait_v = (case["expectedKind"] == "wait" and len(sel) > 0)
    chat_v = (case["expectedKind"] == "chitchat" and len(sel) > 0)
    reason_acc = None
    if len(acc) == 0:
        ek, r, st = case["expectedKind"], out["reason"], out["status"]
        if ek == "wait":
            reason_acc = r == "user-requested-wait"
        elif ek == "chitchat":
            reason_acc = r == "chitchat-no-action"
        elif ek == "no-eligible":
            reason_acc = st == "no-eligible" and r == "no-qualified-member"
        elif ek == "close-scores":
            reason_acc = r == "close-scores"
        elif ek == "attachment-unverified":
            reason_acc = r == "attachment-access-unverified"
        elif ek == "out-of-scope":
            reason_acc = r in ("out-of-scope", "ambiguous-or-oos", "unknown-step", "low-confidence")
        elif ek == "ambiguous-or-oos":
            reason_acc = r in ("ambiguous-or-oos", "unknown-step", "ambiguous-step", "low-confidence", "close-step-margin")
    return {**out, "exact": exact, "extra": extra, "missed": missed, "waitViolation": wait_v, "chitchatViolation": chat_v, "reasonAccurate": reason_acc}


def main() -> None:
    bench_dir = Path(__file__).resolve().parent
    ckpt = torch.load(TRAINER_DIR / "router-model-v2-bge.pt", map_location="cpu", weights_only=False)
    embedder = BgeEmbedder(Path(ckpt["bgeDir"]))

    pg_classes = ckpt["pragmaticClasses"]
    pg_net = DualContrastiveRouterNet(in_dim=512 * 3 + 16, hidden_dim=96, emb_dim=32, num_classes=len(pg_classes))
    pg_net.load_state_dict(ckpt["pragmaticState"])
    pg_net.eval()

    adapter = ResidualMetricAdapter(dim=512, bottleneck=128, alpha=0.30)
    adapter.load_state_dict(ckpt["adapterState"])
    adapter.eval()

    inputs = json.loads((bench_dir / "bench-115-inputs.json").read_text(encoding="utf-8"))
    ts_res = json.loads((bench_dir / "bench-127-ts-results.json").read_text(encoding="utf-8"))

    # Pre-encode step descriptors per domain (done once at group creation/config load time!)
    domain_step_embs: Dict[str, Dict[str, torch.Tensor]] = {}
    for c in inputs:
        dom = c["domain"]
        if dom in domain_step_embs:
            continue
        texts = [
            f"{s['name']} {s['primaryRole']}：{s['description']} {' '.join(s['phrases'])}"
            for s in c["steps"]
        ]
        raw_e = torch.tensor(embedder.encode(texts))
        with torch.no_grad():
            domain_step_embs[dom] = {s["id"]: adapter(raw_e)[i] for i, s in enumerate(c["steps"])}

    bge_rows = []
    latencies = []
    for c in inputs:
        t0 = time.perf_counter()
        _, _, _, prag, act_t, bg_t = extract_channels_v2(c["prompt"])
        full_t = normalize_text(c["prompt"])
        # Note: clear cache for prompt encoding latency measurement? Keep realistic cache miss for prompts
        e_full = embedder.encode([full_t])[0]
        e_act = embedder.encode([act_t])[0]
        e_bg = embedder.encode([bg_t])[0] if bg_t else np.zeros(512, dtype=np.float32)

        x_pg = torch.tensor(np.concatenate([e_full, e_act, e_bg, np.array(prag, dtype=np.float32)])[None, :])
        with torch.no_grad():
            pg_lg = pg_net(x_pg)[0][0]
            pg_probs = F.softmax(pg_lg / ckpt["pragmaticTemp"], dim=-1).numpy()
            pg_top_i = int(pg_probs.argmax())
            pg_top = pg_classes[pg_top_i]
            pg_conf = float(pg_probs[pg_top_i])

            if pg_top != "act":
                reason = (
                    "user-requested-wait" if pg_top == "abstain:wait" else
                    "chitchat-no-action" if pg_top == "abstain:chitchat" else
                    "ambiguous-or-oos"
                )
                pred = {"kind": "abstain", "abstainReason": reason, "path": "v2-bge-pragmatic", "confidence": round(pg_conf, 4)}
            else:
                q_emb = adapter(torch.tensor(e_act[None, :]))[0]
                step_map = domain_step_embs[c["domain"]]
                sims = sorted(((sid, float((q_emb @ d_emb).item())) for sid, d_emb in step_map.items()), key=lambda x: -x[1])
                top_sid, top_sim = sims[0]
                sec_sim = sims[1][1] if len(sims) > 1 else 0.0
                if top_sim < ckpt["oosThreshold"]:
                    pred = {"kind": "abstain", "abstainReason": "out-of-scope", "path": "v2-bge-inductive", "confidence": round(top_sim, 4)}
                elif (top_sim - sec_sim) < ckpt["minSimMargin"]:
                    pred = {"kind": "abstain", "abstainReason": "close-step-margin", "path": "v2-bge-inductive", "confidence": round(top_sim, 4)}
                else:
                    pred = {"kind": "step", "step": top_sid, "path": "v2-bge-inductive", "confidence": round(top_sim, 4)}

        lat_ms = (time.perf_counter() - t0) * 1000.0
        latencies.append(lat_ms)
        out = score_stage3_and_guardrails(c, pred, ckpt["stage3Scoring"])
        out["latencyMs"] = round(lat_ms, 2)
        bge_rows.append({"id": c["id"], "split": c["split"], "domain": c["domain"], "label": c["label"], "prompt": c["prompt"], "acceptable": c["acceptable"], "expectedKind": c["expectedKind"], "v2_bge": eval_outcome(out, c)})

    # Merge into unified 5-way ablation summary!
    by_id = {r["id"]: r["v2_bge"] for r in bge_rows}
    for row in ts_res["routingResults"]:
        row["v2_bge"] = by_id[row["id"]]

    splits_order = ["A_original_11", "B_heldout_12", "C_blind_18", "D_adversarial_30", "E_ranking_20", "F_cross_domain_24"]
    def sum_bge(rows):
        xs = [r["v2_bge"] for r in rows]
        emp = [x for x in xs if x["reasonAccurate"] is not None]
        return {
            "n": len(rows),
            "exact": sum(1 for x in xs if x["exact"]),
            "pct": round(100.0 * sum(1 for x in xs if x["exact"]) / len(rows), 1),
            "extra": sum(x["extra"] for x in xs),
            "missed": sum(x["missed"] for x in xs),
            "waitViolations": sum(1 for x in xs if x["waitViolation"]),
            "chitchatViolations": sum(1 for x in xs if x["chitchatViolation"]),
            "emptyCases": len(emp),
            "emptyReasonAccurate": sum(1 for x in emp if x["reasonAccurate"]),
            "avgLatencyMs": round(float(np.mean([x["latencyMs"] for x in xs])), 2),
        }

    for sp in splits_order:
        ts_res["summary"][sp]["v2_bge"] = sum_bge([r for r in bge_rows if r["split"] == sp])
    ts_res["summary"]["ALL_ROUTING_115"]["v2_bge"] = sum_bge(bge_rows)
    ts_res["summary"]["TOTAL_127"]["v2_bge"] = ts_res["summary"]["ALL_ROUTING_115"]["v2_bge"]["exact"] + ts_res["summary"]["G_progress_12"]["v2_lite"]["exact"]

    out_path = bench_dir / "bench-127-5way-ablation.json"
    out_path.write_text(json.dumps(ts_res, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Print crisp 5-way comparison table
    print("=== 5-WAY ABLATION SUMMARY (DSH-RouteBench v1: 127 Frozen Cases) ===")
    for sp in splits_order + ["ALL_ROUTING_115"]:
        s = ts_res["summary"][sp]
        print(f"{sp:20s} | base={s['baseline']['exact']:3d}/{s['baseline']['n']:<3d} | rule_v2={s['rule_v2']['exact']:3d}/{s['rule_v2']['n']:<3d} | v1={s['v1_trained']['exact']:3d}/{s['v1_trained']['n']:<3d} | v2_lite={s['v2_lite']['exact']:3d}/{s['v2_lite']['n']:<3d} | v2_bge={s['v2_bge']['exact']:3d}/{s['v2_bge']['n']:<3d}")
    g = ts_res["summary"]["G_progress_12"]
    print(f"{'G_progress_12':20s} | base={g['baseline']['exact']:3d}/{g['n']:<3d} | stage4_learned={g['v2_lite']['exact']:3d}/{g['n']:<3d}")
    t = ts_res["summary"]["TOTAL_127"]
    print("TOTAL_127:", json.dumps(t))

    print("\n=== v2_bge misses (if any) ===")
    for r in bge_rows:
        x = r["v2_bge"]
        if not x["exact"] or (len(r["acceptable"]) == 0 and not x["reasonAccurate"]):
            print(json.dumps({"split": r["split"], "id": r["id"], "label": r["label"], "expected": r["acceptable"], "kind": r["expectedKind"], "got": x}, ensure_ascii=False))


if __name__ == "__main__":
    main()
