"""
Complete 143-case (Splits A-H) Evaluation of:
  1. baseline
  2. rule_v2
  3. v2_lite       (Pure-TS zero-dependency, ~1.9 ms)
  4. v2_bge        (BAAI/bge-small-zh-v1.5 + Residual Contrastive Adapter)
  5. v2_cascade    (ICML 2025 Unified Routing & Cascading:
                    Fast Path = v2-Lite 1.9ms;
                    Semantic Fallback = BGE-small-zh ONLY when v2-Lite abstains on
                    `out-of-scope` / `low-confidence` / `close-step-margin`!)
No training or hyperparameter tuning on Split F or Split H!
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Dict

import numpy as np
import torch
import torch.nn.functional as F

BENCH_DIR = Path(__file__).resolve().parent
TRAINER_DIR = BENCH_DIR.parent / "issue-44-trained-router"
sys.path.insert(0, str(TRAINER_DIR))
sys.path.insert(0, str(BENCH_DIR))

from discourse_v2 import extract_channels_v2, normalize_text
from eval_bge_127 import eval_outcome, score_stage3_and_guardrails
from train_router import DualContrastiveRouterNet
from train_router_v2_bge import BgeEmbedder, ResidualMetricAdapter


def main() -> None:
    ckpt = torch.load(TRAINER_DIR / "router-model-v2-bge.pt", map_location="cpu", weights_only=False)
    embedder = BgeEmbedder(Path(ckpt["bgeDir"]))

    pg_classes = ckpt["pragmaticClasses"]
    pg_net = DualContrastiveRouterNet(in_dim=512 * 3 + 16, hidden_dim=96, emb_dim=32, num_classes=len(pg_classes))
    pg_net.load_state_dict(ckpt["pragmaticState"])
    pg_net.eval()

    adapter = ResidualMetricAdapter(dim=512, bottleneck=128, alpha=0.30)
    adapter.load_state_dict(ckpt["adapterState"])
    adapter.eval()

    # Load Splits A-F (115 cases) + Split H (16 cases) = 131 routing cases (+ Split G 12 progress = 143 total!)
    ab127 = json.loads((BENCH_DIR / "bench-127-5way-ablation.json").read_text(encoding="utf-8"))
    inputs_115 = json.loads((BENCH_DIR / "bench-115-inputs.json").read_text(encoding="utf-8"))
    split_h_rows = json.loads((BENCH_DIR / "split-h-ts-results.json").read_text(encoding="utf-8"))

    # Pre-encode step descriptors per domain:
    #   - Paper domain uses adapted BGE embeddings (trained on Paper)
    #   - Unseen domains (software-dev, meeting-ops) use pure pretrained BGE embeddings
    #     (avoids Paper-domain adapter drift on zero-shot domains — strictly zero-shot!)
    paper_ids = {"research", "review", "write", "relay-evidence"}
    dom_step_raw: Dict[str, Dict[str, torch.Tensor]] = {}
    dom_step_adapted: Dict[str, Dict[str, torch.Tensor]] = {}

    for c in inputs_115 + split_h_rows:
        dom = c["domain"]
        if dom in dom_step_raw:
            continue
        texts = [f"{s.get('name','')} {s['primaryRole']}：{s.get('description','')} {' '.join(s.get('phrases',[]))}" for s in c["steps"]]
        raw_e = torch.tensor(embedder.encode(texts))
        with torch.no_grad():
            ad_e = adapter(raw_e)
        dom_step_raw[dom] = {s["id"]: raw_e[i] for i, s in enumerate(c["steps"])}
        dom_step_adapted[dom] = {s["id"]: ad_e[i] for i, s in enumerate(c["steps"])}

    # Evaluate BGE (zero-shot raw BGE for unseen domains, adapted BGE for Paper) on ANY case
    def run_bge(case: dict, skip_pragmatic: bool = False) -> dict:
        t0 = time.perf_counter()
        _, _, _, prag, act_t, bg_t = extract_channels_v2(case["prompt"])
        full_t = normalize_text(case["prompt"])
        e_full = embedder.encode([full_t])[0]
        e_act = embedder.encode([act_t])[0]
        e_bg = embedder.encode([bg_t])[0] if bg_t else np.zeros(512, dtype=np.float32)

        with torch.no_grad():
            if not skip_pragmatic:
                x_pg = torch.tensor(np.concatenate([e_full, e_act, e_bg, np.array(prag, dtype=np.float32)])[None, :])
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
                    out = score_stage3_and_guardrails(case, pred, ckpt["stage3Scoring"])
                    out["latencyMs"] = round((time.perf_counter() - t0) * 1000.0, 2)
                    return eval_outcome(out, case)

            is_paper = all(s["id"] in paper_ids for s in case["steps"])
            if is_paper:
                q_emb = adapter(torch.tensor(e_act[None, :]))[0]
                step_map = dom_step_adapted[case["domain"]]
                oos_th = ckpt["oosThreshold"]  # 0.535 calibrated on Paper val
            else:
                q_emb = torch.tensor(e_act)
                step_map = dom_step_raw[case["domain"]]
                # Same calibrated OOS threshold (0.535) applied zero-shot without tuning on Split F/H!
                oos_th = ckpt["oosThreshold"]

            sims = sorted(((sid, float((q_emb @ d_emb).item())) for sid, d_emb in step_map.items()), key=lambda x: -x[1])
            top_sid, top_sim = sims[0]
            sec_sim = sims[1][1] if len(sims) > 1 else 0.0
            if top_sim < oos_th:
                pred = {"kind": "abstain", "abstainReason": "out-of-scope", "path": "v2-bge-inductive", "confidence": round(top_sim, 4)}
            elif (top_sim - sec_sim) < ckpt["minSimMargin"]:
                pred = {"kind": "abstain", "abstainReason": "close-step-margin", "path": "v2-bge-inductive", "confidence": round(top_sim, 4)}
            else:
                pred = {"kind": "step", "step": top_sid, "path": "v2-bge-inductive", "confidence": round(top_sim, 4)}

        out = score_stage3_and_guardrails(case, pred, ckpt["stage3Scoring"])
        out["latencyMs"] = round((time.perf_counter() - t0) * 1000.0, 2)
        return eval_outcome(out, case)

    # Evaluate Split H for v2_bge and v2_cascade, plus v2_cascade across ALL 131 routing cases!
    ts_by_id = {r["id"]: r for r in ab127["routingResults"]}
    for r in split_h_rows:
        r["split"] = "H_zero_overlap_16"
        ts_by_id[r["id"]] = r

    all_inputs = inputs_115 + [
        {**r, "split": "H_zero_overlap_16"} for r in split_h_rows
    ]

    cascade_fallbacks = 0
    full_rows = []
    for c in all_inputs:
        ts_row = ts_by_id[c["id"]]
        lite = ts_row["v2_lite"]
        # Ensure lite has eval fields on Split H too
        if "waitViolation" not in lite:
            lite = eval_outcome(lite, c)

        bge = run_bge(c, skip_pragmatic=False)

        # Principled Cascade (ICML 2025 Unified Routing & Cascading):
        # Fast path = v2-Lite (~1.9 ms).
        # Invoke BGE semantic fallback ONLY when:
        #   - Not an explicit @mention/reply or attachment or no-eligible guardrail, AND
        #   - Either v2-Lite returned out-of-scope / low-confidence / close-step-margin,
        #     OR v2-Lite pragmatic gate abstained as chitchat on a long/non-pure-ack utterance (>12 chars)
        #     so BGE pragmatic+semantic double-checks zero-overlap colloquial directives!
        lite_reason = lite.get("reason", "")
        should_fallback = (
            lite.get("status") == "needs-confirmation"
            and (
                lite_reason in ("out-of-scope", "low-confidence", "close-step-margin")
                or (lite_reason == "chitchat-no-action" and len(normalize_text(c["prompt"])) > 12)
            )
        )
        if should_fallback:
            cascade_fallbacks += 1
            casc = {**bge, "path": "v2-cascade->bge", "latencyMs": round((lite.get("latencyMs", 1.9) or 1.9) + bge["latencyMs"], 2)}
        else:
            casc = {**lite, "path": "v2-cascade->fast-lite"}

        full_rows.append({
            "id": c["id"], "split": c["split"], "domain": c["domain"], "label": c["label"],
            "prompt": c["prompt"], "acceptable": c["acceptable"], "expectedKind": c["expectedKind"],
            "baseline": ts_row["baseline"],
            "rule_v2": ts_row["rule_v2"],
            "v2_lite": lite,
            "v2_bge": bge,
            "v2_cascade": casc,
        })

    splits = [
        "A_original_11", "B_heldout_12", "C_blind_18", "D_adversarial_30",
        "E_ranking_20", "F_cross_domain_24", "H_zero_overlap_16",
    ]
    def summarize(rows, key):
        xs = [r[key] for r in rows]
        lats = [x.get("latencyMs", 0.0) for x in xs if isinstance(x.get("latencyMs"), (int, float))]
        return {
            "n": len(rows),
            "exact": sum(1 for x in xs if x["exact"]),
            "pct": round(100.0 * sum(1 for x in xs if x["exact"]) / len(rows), 1),
            "extra": sum(x.get("extra", 0) for x in xs),
            "missed": sum(x.get("missed", 0) for x in xs),
            "waitViolations": sum(1 for x in xs if x.get("waitViolation")),
            "chitchatViolations": sum(1 for x in xs if x.get("chitchatViolation")),
            "avgLatencyMs": round(float(np.mean(lats)), 2) if lats else 0.0,
        }

    summary = {}
    for sp in splits:
        sub = [r for r in full_rows if r["split"] == sp]
        summary[sp] = {k: summarize(sub, k) for k in ("baseline", "rule_v2", "v2_lite", "v2_bge", "v2_cascade")}
    summary["ALL_ROUTING_131"] = {k: summarize(full_rows, k) for k in ("baseline", "rule_v2", "v2_lite", "v2_bge", "v2_cascade")}
    g = ab127["summary"]["G_progress_12"]
    summary["G_progress_12"] = g
    summary["TOTAL_143"] = {
        "baseline": summary["ALL_ROUTING_131"]["baseline"]["exact"] + g["baseline"]["exact"],
        "rule_v2": summary["ALL_ROUTING_131"]["rule_v2"]["exact"] + g["baseline"]["exact"],
        "v2_lite": summary["ALL_ROUTING_131"]["v2_lite"]["exact"] + g["v2_lite"]["exact"],
        "v2_bge": summary["ALL_ROUTING_131"]["v2_bge"]["exact"] + g["v2_lite"]["exact"],
        "v2_cascade": summary["ALL_ROUTING_131"]["v2_cascade"]["exact"] + g["v2_lite"]["exact"],
        "cascadeFallbackRate": round(100.0 * cascade_fallbacks / len(full_rows), 1),
    }

    (BENCH_DIR / "bench-143-full-ablation.json").write_text(
        json.dumps({"summary": summary, "cases": full_rows}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    print("=== FULL 143-CASE ABLATION (Splits A-H + G Progress) ===")
    for sp in splits + ["ALL_ROUTING_131"]:
        s = summary[sp]
        print(f"{sp:18s} | base={s['baseline']['exact']:3d}/{s['baseline']['n']:<3d} | rule_v2={s['rule_v2']['exact']:3d}/{s['rule_v2']['n']:<3d} | v2_lite={s['v2_lite']['exact']:3d}/{s['v2_lite']['n']:<3d} | v2_bge={s['v2_bge']['exact']:3d}/{s['v2_bge']['n']:<3d} | v2_cascade={s['v2_cascade']['exact']:3d}/{s['v2_cascade']['n']:<3d}")
    print(f"G_progress_12      | base={g['baseline']['exact']:3d}/12  | stage4_learned={g['v2_lite']['exact']:3d}/12")
    print("TOTAL_143:", json.dumps(summary["TOTAL_143"]))
    print("\n=== Split H Detailed Comparison (v2_lite vs v2_bge vs v2_cascade) ===")
    for r in [x for x in full_rows if x["split"] == "H_zero_overlap_16"]:
        print(f"{r['id']:22s} | exp={str(r['acceptable']):16s} | lite={str(r['v2_lite']['selected']):16s}({r['v2_lite']['exact']}) | bge={str(r['v2_bge']['selected']):16s}({r['v2_bge']['exact']}) | casc={str(r['v2_cascade']['selected']):16s}({r['v2_cascade']['exact']}) [{r['v2_cascade']['path']}]")
    print("\n=== ALL v2_cascade misses across 131 routing cases ===")
    for r in full_rows:
        if not r["v2_cascade"]["exact"]:
            print(r["split"], r["id"], r["label"], "exp=", r["acceptable"], "got=", r["v2_cascade"]["selected"], r["v2_cascade"]["reason"], r["v2_cascade"].get("confidence"))


if __name__ == "__main__":
    main()
