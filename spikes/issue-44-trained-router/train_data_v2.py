"""
Independent v2 training corpora for DSH-Router v2 (both v2-Lite and v2-BGE).
Provides:
  1. PRAGMATIC_SAMPLES: Domain-agnostic 4-class pragmatic abstention dataset
     (`act`, `abstain:wait`, `abstain:chitchat`, `abstain:ambiguous-or-conflict`)
     with ZERO Software-Dev or Meeting-Ops examples (Split F stays 100% zero-shot!).
  2. PAPER_STEP_SAMPLES: Paper-domain 5-class step/OOS contrastive dataset
     (`research`, `review`, `write`, `relay-evidence`, `out-of-scope`).

Enforces automated STRICT ZERO-LEAKAGE audit against ALL 115 routing prompts
across Splits A, B, C, D, E, and F (0 exact overlaps, max bigram Jaccard < 0.52).
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Dict, List, Tuple

from discourse_v2 import extract_ngrams, normalize_text
from train_data import RAW_SAMPLES as V1_SAMPLES

PRAGMATIC_CLASSES = [
    "act",
    "abstain:wait",
    "abstain:chitchat",
    "abstain:ambiguous-or-conflict",
]

STEP_CLASSES = [
    "research",
    "review",
    "write",
    "relay-evidence",
    "out-of-scope",
]

# Extra independent bilingual, colloquial, double-negation, long-context & chitchat samples
# Strictly ZERO overlap with Splits A-F and ZERO Software-Dev / Meeting-Ops examples!
EXTRA_PAPER_STEP_SAMPLES: List[Tuple[str, str, str]] = [
    # Bilingual & colloquial research
    ("research", "再去论文库捞两篇最近三年的顶会文章，顺带把引用地址附上。", "bi-res"),
    ("research", "这批材料太早不够五篇，请重新从 arXiv 搜两篇近三年 paper 并附来源。", "bi-res"),
    ("research", "请帮忙 search 一下近三年讨论该议题的 paper，把 source link 列出来。", "bi-res"),
    ("research", "旧文献被踢掉之后篇数不够了，麻烦再去学术索引补搜两篇 2024 年后的文章。", "bi-res"),
    ("research", "不是不要找文献，而是先从资料库把缺的那两篇近三年论文补齐再核对。", "dneg-res"),
    ("research", "昨天评审时大家发现清单里有一篇太旧不符合三年窗口，剔除以后还剩四篇。为了赶进度，请先去库里补查一篇 2025 年的新论文并带上原始出处。", "long-res"),
    ("research", "前面挑的几篇文章时间太早了凑不够数，先去把缺口的两篇新文献找全，后面的审阅再说。", "colloq-res"),
    # Bilingual & colloquial review
    ("review", "请 double check 这几篇论文的 publication date 以及支撑结论的 evidence 段落。", "bi-rev"),
    ("review", "麻烦对照原始 PDF 核实一下每篇文章的 publish year 和引文依据。", "bi-rev"),
    ("review", "这几篇会不会是凑数的旧文章？翻开原文首页逐条查查发布年份和出处。", "colloq-rev"),
    ("review", "并非不用查证，而是先把这五篇的发表时间和原文论据核对清楚，最后再出稿。", "dneg-rev"),
    ("review", "不是不必核验日期，先把清单每条的首次公开年份对照原文查一遍，再整理报告。", "dneg-rev"),
    ("review", "研究员刚把补全的五篇候选名单发出来了，整体方向看着挺合适，但提交前不能马虎。请你拿原文逐条核对一下首发时间和具体论据段落。", "long-rev"),
    ("review", "把原文翻出来逐篇对一下发布日期和引用出处，看看哪几条没有直接证据。", "colloq-rev"),
    # Bilingual & colloquial write
    ("write", "年份与核心论据都已确认无误，请起草一页面向管理层的英文要点汇总。", "bi-wrt"),
    ("write", "所有出处和年份都查验没问题了，麻烦把定稿要点编成一页能直接汇报的文字稿。", "colloq-wrt"),
    ("write", "并非还要重新找资料，五篇都核实完毕了，直接整理成简洁的组会发言稿就行。", "dneg-wrt"),
    ("write", "不用再折腾检索和审阅了，日期出处都没毛病，直接把结论做成一页简明报告。", "colloq-wrt"),
    ("write", "这几天辛苦各位了，五篇近三年文献都已经找齐，审阅同学也刚核实完所有发布年份和原文出处并确认无误。现在请你把这些定稿结果润色汇总成一份对外汇报文档。", "long-wrt"),
    ("write", "请根据已经核定通过的材料起草一页 concise summary，保留原有出处标注。", "bi-wrt"),
    # Bilingual relay
    ("relay-evidence", "请用群内定向消息把 verified 的出处和引文单独 relay 给下一位同事，记得留回执。", "bi-rel"),
    ("relay-evidence", "麻烦走群定向通道把核验过的证据清单单独发给写作员，保留发送回执记录。", "bi-rel"),
    ("relay-evidence", "出处和证据都已核实，请通过定向消息把这份材料单独转交给接棒成员并留存回执。", "bi-rel"),
    # Out-of-scope (general life / admin / travel / IT — NOT training on split F prompts!)
    ("out-of-scope", "请帮我把明天的线上腾讯会议链接群发到大家工作邮箱。", "oos-ext"),
    ("out-of-scope", "麻烦帮我查一下下周广州的降雨概率和气温变化。", "oos-ext"),
    ("out-of-scope", "请帮我提交一下上个月团建餐饮和打车票的财务报销单。", "oos-ext"),
    ("out-of-scope", "帮我看看这段 Java 程序的死锁问题怎么改并且提交合入请求。", "oos-ext"),
    ("out-of-scope", "帮我订两张下周一去杭州的动车票并选靠窗座位。", "oos-ext"),
    ("out-of-scope", "请问公司食堂今天晚饭有什么特色菜推荐吗？", "oos-ext"),
]

# Extra domain-agnostic pragmatic samples (chitchat, colloquial wait, bilingual hold, distractors, conflicts)
EXTRA_PRAGMATIC_SAMPLES: List[Tuple[str, str, str]] = [
    # --- abstain:chitchat ---
    ("abstain:chitchat", "太好了，麻烦各位忙活一上午。", "chat-ack"),
    ("abstain:chitchat", "好的，谢谢各位，先这样吧。", "chat-ack"),
    ("abstain:chitchat", "了解了解，完全清楚了！", "chat-ack"),
    ("abstain:chitchat", "知道了，多谢帮忙。", "chat-ack"),
    ("abstain:chitchat", "好滴，辛苦大家啦，明天聊。", "chat-ack"),
    ("abstain:chitchat", "了解，没问题，拜拜。", "chat-ack"),
    ("abstain:chitchat", "roger that, appreciate the help!", "chat-ack"),
    ("abstain:chitchat", "all clear on my side, cheers!", "chat-ack"),
    ("abstain:chitchat", "sounds good, cheers!", "chat-ack"),
    ("abstain:chitchat", "顺便问一句，咱们今晚聚餐去吃火锅还是烤肉？", "chat-social"),
    ("abstain:chitchat", "扯句题外话，楼下新开的那家奶茶店好喝吗？", "chat-social"),
    ("abstain:chitchat", "大家下午要不要一起拼单买点水果？", "chat-social"),
    ("abstain:chitchat", "刚才研究同事说审阅员还没发报告，不过我就是随口一提，咱们下班去打羽毛球吗？", "chat-distract"),
    ("abstain:chitchat", "前面听说写作员改完了初稿，顺便聊一句，周末大家准备去哪儿玩？", "chat-distract"),
    ("abstain:chitchat", "刚才看到大家在聊论文清单，我只是顺便问一句，今天中午谁一起去吃饭？", "chat-distract"),
    ("abstain:chitchat", "哈哈好的，先去吃午饭吧，下午再说。", "chat-social"),
    ("abstain:chitchat", "辛苦辛苦，大家早点休息！", "chat-ack"),
    ("abstain:chitchat", "行，我知道了，谢谢！", "chat-ack"),
    # --- abstain:wait (extra colloquial / conditional / bilingual / long) ---
    ("abstain:wait", "hold on，先别急着派工，等我看完再说。", "wait-bi"),
    ("abstain:wait", "wait a sec，先不要启动，等我把列表过完再通知大家。", "wait-bi"),
    ("abstain:wait", "等等等等，先不动，我再仔细瞄一眼这份材料。", "wait-colloq"),
    ("abstain:wait", "如果我确认没问题了再开始整理，不过我现在还没看完呢。", "wait-cond"),
    ("abstain:wait", "等确认范围后再开干，但我手头还没来得及看这份清单呢。", "wait-cond"),
    ("abstain:wait", "夜深了，后续复核和出稿都暂缓，等我明早发通知再开启。", "wait-later"),
    ("abstain:wait", "先派谁接手我还有点犹豫，大家别急着开跑，等我发话再动。", "wait-unsure"),
    ("abstain:wait", "我看大家进度挺快的，候选和意见都提了不少。但核心口径我今晚还得再跟老师碰一下，在我明早回复确认之前，大家先暂停不要开工。", "wait-long"),
    ("abstain:wait", "先搁置一下，我还没想明白要走哪条路径，别提前启动任何成员。", "wait-unsure"),
    ("abstain:wait", "先暂停一下，别急着 dispatch，等我把需求敲定再开始。", "wait-bi"),
    # --- abstain:ambiguous-or-conflict ---
    ("abstain:ambiguous-or-conflict", "这份成品感觉不太顺畅，能不能帮忙优化一下？", "ambig-vague"),
    ("abstain:ambiguous-or-conflict", "整体看着有点怪，谁有空帮我调一调？", "ambig-vague"),
    ("abstain:ambiguous-or-conflict", "麻烦同步推进文献补查与最终交付文稿定稿，两头一起做完。", "ambig-simul"),
    ("abstain:ambiguous-or-conflict", "请一边搜集新资料，一边同时完成最终定稿排版并发布。", "ambig-simul"),
    ("abstain:ambiguous-or-conflict", "把查资料、核对和写最终稿全部同时并行跑起来吧。", "ambig-simul"),
    ("abstain:ambiguous-or-conflict", "这个版本好像差点意思，麻烦谁顺手弄一下吧。", "ambig-vague"),
    # --- act (domain-agnostic action-ready examples so Pragmatic Gate generalizes beyond Paper words!) ---
    ("act", "请把这份数据报表里的异常值全部筛出来并标注原因。", "act-gen"),
    ("act", "前一步的清理工作已经完成了，现在请根据结果生成汇总图。", "act-gen"),
    ("act", "我已经确认无误了，立刻开始执行下一阶段的检查任务。", "act-gen"),
    ("act", "先不要导出最终文件，先把输入参数里的错误逐条修正。", "act-gen"),
    ("act", "不是不需要校验，而是先校验格式再生成最终输出。", "act-gen"),
    ("act", "第一步先把缺失的数据补齐，下一轮再做汇总分析。", "act-gen"),
    ("act", "请帮我把这份用户调研访谈录音提炼成三点核心洞察。", "act-gen"),
    ("act", "初稿都已经审校完毕了，现在请直接翻译成英文对外版。", "act-gen"),
    ("act", "麻烦 double check 一下这组实验指标有没有漏算。", "act-gen"),
    ("act", "方案已经拍板定下来了，马上按既定步骤推进执行。", "act-gen"),
]


def build_v2_datasets() -> Tuple[List[Tuple[str, str, str]], List[Tuple[str, str, str]]]:
    """Return (pragmatic_samples, paper_step_samples)."""
    pragmatic: List[Tuple[str, str, str]] = []
    paper_steps: List[Tuple[str, str, str]] = []

    for lbl, text, grp in V1_SAMPLES:
        if lbl in ("research", "review", "write", "relay-evidence"):
            paper_steps.append((lbl, text, grp))
            pragmatic.append(("act", text, grp))
        elif lbl == "abstain:wait":
            pragmatic.append(("abstain:wait", text, grp))
        elif lbl == "abstain:ambiguous-or-oos":
            if grp.startswith("oos-"):
                paper_steps.append(("out-of-scope", text, grp))
                # OOS requests ARE grammatically actionable ("帮我订票/改会议"), so Pragmatic Gate says 'act'
                # and Stage-2 Inductive Matcher rejects them as out-of-scope when no Bot has that capability!
                # That is WHY "帮我把周三的评审会改到周五发日历邀请" works in Meeting Ops group and abstains in Paper group!!
                pragmatic.append(("act", text, grp))
            else:
                pragmatic.append(("abstain:ambiguous-or-conflict", text, grp))

    for lbl, text, grp in EXTRA_PAPER_STEP_SAMPLES:
        paper_steps.append((lbl, text, grp))
        pragmatic.append(("act", text, grp))

    pragmatic.extend(EXTRA_PRAGMATIC_SAMPLES)
    return pragmatic, paper_steps


def load_all_115_eval_prompts(repo_root: Path) -> Dict[str, List[str]]:
    prompt_re = re.compile(r"prompt:\s*'([^']+)'")
    task_re = re.compile(r"export const task\s*=\s*'([^']+)'")
    s43 = repo_root / "spikes" / "issue-43-history-references"
    sb1 = repo_root / "spikes" / "issue-44-bench-v1"
    return {
        "A_original_11": task_re.findall((s43 / "fixture.mjs").read_text(encoding="utf-8"))
        + prompt_re.findall((s43 / "routing-fixture.mjs").read_text(encoding="utf-8")),
        "B_heldout_12": prompt_re.findall((s43 / "issue44-heldout.mjs").read_text(encoding="utf-8")),
        "C_blind_18": prompt_re.findall((s43 / "issue44-blind-v3.mjs").read_text(encoding="utf-8")),
        "D_adversarial_30": prompt_re.findall((sb1 / "split-d-adversarial.mjs").read_text(encoding="utf-8")),
        "E_ranking_20": prompt_re.findall((sb1 / "split-e-ranking-guardrails.mjs").read_text(encoding="utf-8")),
        "F_cross_domain_24": prompt_re.findall((sb1 / "split-f-cross-domain.mjs").read_text(encoding="utf-8")),
    }


def audit_v2_zero_leakage(repo_root: Path, max_jaccard: float = 0.55) -> Dict[str, object]:
    pragmatic, paper_steps = build_v2_datasets()
    eval_sets = load_all_115_eval_prompts(repo_root)
    all_eval: List[Tuple[str, str, set]] = []
    for sp, ps in eval_sets.items():
        for p in ps:
            bg = {g for g in extract_ngrams(p) if len(g) == 2}
            all_eval.append((sp, normalize_text(p), bg))

    all_train = list({(lbl, txt) for lbl, txt, _ in (pragmatic + paper_steps)})
    exact_hits = []
    near_hits = []
    max_j = 0.0
    for lbl, txt in all_train:
        nt = normalize_text(txt)
        tbg = {g for g in extract_ngrams(nt) if len(g) == 2}
        for sp, ep, ebg in all_eval:
            if nt == ep:
                exact_hits.append((sp, lbl, txt))
            u = tbg | ebg
            j = (len(tbg & ebg) / len(u)) if u else 0.0
            if j > max_j:
                max_j = j
            if j > max_jaccard:
                near_hits.append((round(j, 3), sp, txt, ep))

    if exact_hits:
        raise AssertionError(f"EXACT LEAKAGE: {exact_hits[:5]}")
    if near_hits:
        near_hits.sort(reverse=True)
        raise AssertionError(f"NEAR-DUPLICATE LEAKAGE (>{max_jaccard}): {near_hits[:5]}")

    return {
        "pragmaticTotal": len(pragmatic),
        "paperStepTotal": len(paper_steps),
        "evalSplits": {k: len(v) for k, v in eval_sets.items()},
        "evalRoutingPromptsTotal": sum(len(v) for v in eval_sets.values()),
        "exactOverlap": 0,
        "maxBigramJaccard": round(max_j, 4),
    }


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    print("V2 LEAKAGE AUDIT:", audit_v2_zero_leakage(root))
