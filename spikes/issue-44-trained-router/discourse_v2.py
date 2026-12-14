"""
Domain-agnostic Chinese + English discourse-channel parser (v2) for DSH-Router.
Zero domain/task nouns — pure universal linguistic pragmatics:
  - Handles double negation ("不是不需要核对" -> positive!),
  - Handles bilingual wait/hold & conditional wait ("hold on", "如果...但我还没看"),
  - Handles pure chitchat / social acknowledgements & aside disclaimers ("随口一提"),
  - Separates background narrative / completed preconditions / deferred steps / pre-frames
    from the immediate active imperative clause(s).

Mirrored 1:1 in TypeScript (`packages/dsh-bot/src/host/groups/routing-trained.ts`).
"""
from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from typing import Dict, List, Sequence, Tuple

# Explicit inter-step sequence connectors (NEVER splits single-step "再找两篇").
SEQ_CONNECTOR_RE = re.compile(
    r"(?=(?:然后|随后|接着|之后再|下一轮再|下一步再|后面再|最后再|然后再|而是|通过之后再|"
    r"最后(?=[写整汇交发生成编定做])|之后(?=[再写整交发核查审执])|"
    r"\bthen\b|\bafterwards\b|\bfinally\b))"
)

FIRST_THEN_ZAI_RE = re.compile(
    r"^(.*?(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])).+?)(再(?=[把请让写查审补找核对辨整交发转编跑发执]))"
)

# Universal wait / hold / deferral / undecided markers (ZH + EN)
WAIT_RE = re.compile(
    r"(?:等我|等一下|等大家|等和|等跟|先等等|等等等|先暂停|暂停一下|暂缓|先放着|放着|"
    r"还没定|还没决定|还没想好|尚未决定|尚未确定|还没拍板|还没看完|还没看呢|还没看|未定|待确认|待定|"
    r"先别开始|先别动|先别开工|先不动|暂不开工|别急着|别急|先搁置|有点犹豫|还在犹豫|"
    r"确认后再|确认了再|商量完再|碰一下|拍板前|确定之前|确定方向之前|确定后再|等等再|回复确认之前|"
    r"等我发话|等我通知|过完再说|看完再说|别开跑|别启动|先不要启动|先暂停不要|"
    r"\bhold\s+on\b|\bwait\s+a\s+(?:sec|moment|minute)\b|\bdo\s+not\s+start\b|\bpause\b)"
)

# Negation — explicitly guards against double negation ("不是不需要" / "并非不要")
DOUBLE_NEG_RE = re.compile(r"(?:不是不|并非不|并不是不|并非无需|不是不用|并非不必)")
NEGATED_RE = re.compile(
    r"(?:不要|不必|不用|不需要|无需|暂不|先不|先别|别再|请勿|别去|不是让你|并非还要|别急着|不用再|无需再|切勿|莫要)|(?:^|请|\s)别"
)

# Pure social acknowledgement / chitchat closure
PURE_ACK_RE = re.compile(
    r"^(?:好的|好滴|好哒|好嘞|收到|收到啦|嗯嗯|嗯|明白|明白了|知道了|了解|了解了|谢谢|谢谢大家|多谢|感谢|"
    r"辛苦|辛苦了|辛苦啦|辛苦安排|今天.{0,4}辛苦了|没问题|明天见|拜拜|哈哈|可以|行|行的|"
    r"ok|okay|got\s+it|thanks|thank\s+you|thx|noted|sounds\s+good|cheers|everyone|all|"
    r"大家|了|啦|呀|啊|哦|喔|哈|！|!|，|,|。|\.|~|\s)+$"
)

# Aside / disclaimer ("顺便问一句", "随口一提")
ASIDE_RE = re.compile(r"(?:顺便问一句|随口一提|顺便聊|题外话|扯句题外话)")

# Actionable imperative cues (ZH + EN)
IMPERATIVE_RE = re.compile(
    r"(?:请把|请直接|请帮|请给|请先|请再|请用|请将|请核|请查|请找|请补|请写|请整理|请复核|请转|请发|请搜|请检索|请核对|请核实|请盘点|请替|请执行|请审|"
    r"麻烦|帮我|帮忙|把它们|把这|把那|把结论|把材料|把清单|把引文|把出处|把来源|把这个|把目前|把刚才|把核心|"
    r"赶紧|立刻|马上|现在就|直接整理|直接写|直接出|开始核|开始查|开始写|开始找|去核|去查|去找|去补|去修|"
    r"翻出来|翻开|修好|修一下|修干净|排查一下|跑一遍|跑通|补一组|整理成|编写成|润色成|汇总成|"
    r"\bdouble\s+check\b|\bplease\b|\brelay\b|\bfix\b|\breview\b)"
)

# Completed precondition predicates (only when NOT combined with an imperative in the same clause!)
COMPLETED_PRED_RE = re.compile(
    r"(?:已经.{0,14}(?:好了|完了|完毕|完成|找齐|凑齐|齐了|定稿了|无误|结束了|通过了|确认好了|核实好了|核对好了|发完了|修完了|排好了|安排好了|订好了|过完了|锁定了)|"
    r"都已经.{0,12}(?:好|完|齐|清|准|定|无误|结束|通过|成|核实过|核对过|确认过)|"
    r"刚刚已经.{0,8}(?:好|完|定|确认)|"
    r"都.{0,6}(?:好了|完了|齐了|定稿了|核实了|核对了|确认了|完成了|没毛病了|没问题了|verified了|verified\s*了)|"
    r"已(?:确认完毕|核实完毕|核对完毕|核验无误|复核完毕|全部找齐|全部通过|找齐|凑齐|定稿)|"
    r"照抄即可|直接沿用|不用重|确认无误|都已经核实过)"
)

# Background narrative / past context framing in long multi-sentence messages
BG_NARRATIVE_RE = re.compile(
    r"(?:^(?:昨天|上周|前天|刚才|刚刚|这一周|我看|我粗略|为了赶上|不过我就是|毕竟|特别是).+|"
    r"^.{0,8}(?:刚刚把|刚才说|刚刚发进|提了几个|整体进度比))"
)

DEFERRED_FUTURE_RE = re.compile(
    r"(?:^(?:然后|随后|接着|最后|之后|通过之后|下一轮|下一步|后面再|后续|再之后|再(?=[把请让写查审补找核对辨整交发转编跑执])|等.{0,10}(?:后|结束|完成))|"
    r"(?:放到|留到|排在)(?:下一轮|下一步|后面|之后)|"
    r"供.{1,8}使用|\b(?:then|finally|afterwards)\b)"
)

EXPLICIT_FIRST_RE = re.compile(
    r"(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])|第一步|本轮先|这一步|当前先|现在立刻|现在可以开始|现在请|现在直接|接下来|而是先|\bfirst\b)"
)

PRE_FRAME_RE = re.compile(r"^.{1,10}(?:前|之前)$")

CHOICE_Q_RE = re.compile(r"(?:还是|要不要|该不该|是否要|谁能|怎么办|哪个合适|弄一下|处理一下|优化一下)")

SIMULTANEOUS_RE = re.compile(r"(?:同时|同步把|一边.{1,20}一边|并行|一起(?:做|开始|执行|完成|推进))")

NUMERIC_GAP_RE = re.compile(
    r"(?:还差|只剩|只剩下|只有|缺[少了]?|不足|凑不够|不够数|不够|补[足齐上找]|再找|再补|再[淘捞添补]|重捞).{0,10}[一二两三四五六七八九十\d]|"
    r"[一二两三四五六七八九十\d].{0,4}(?:篇|条|份|个).{0,14}(?:还差|只剩|只有|补|再找|凑齐|缺|不够)"
)

VAGUE_SHORT_RE = re.compile(r"(?:处理一下|弄一下|看一下|搞一下|改一下|优化一下|帮我看|不太对|不太舒服|怪怪的|有问题)")

CJK_OR_ALNUM_RE = re.compile(r"[\u4e00-\u9fff0-9a-z]+")


def normalize_text(text: str) -> str:
    return unicodedata.normalize("NFKC", text).lower().strip()


def split_clauses(text: str) -> List[Tuple[str, bool]]:
    norm = normalize_text(text)
    if not norm:
        return []
    parts = re.split(r"([,，。;；!！?？\n]+)", norm)
    raw_chunks: List[Tuple[str, bool]] = []
    i = 0
    while i < len(parts):
        chunk = parts[i].strip()
        punct = parts[i + 1] if i + 1 < len(parts) else ""
        is_q = ("?" in punct) or ("？" in punct)
        if chunk:
            raw_chunks.append((chunk, is_q))
        i += 2

    clauses: List[Tuple[str, bool]] = []
    for chunk, is_q in raw_chunks:
        sub = [s.strip() for s in SEQ_CONNECTOR_RE.split(chunk) if s.strip()]
        expanded: List[str] = []
        for s in sub:
            m = FIRST_THEN_ZAI_RE.match(s)
            if m:
                left = m.group(1).strip()
                right = s[len(m.group(1)):].strip()
                if left:
                    expanded.append(left)
                if right:
                    expanded.append(right)
            else:
                expanded.append(s)
        for idx, s in enumerate(expanded):
            clauses.append((s, is_q and (idx == len(expanded) - 1)))
    return clauses


@dataclass
class ClauseInfoV2:
    text: str
    is_wait: bool
    is_negated: bool
    is_double_neg: bool
    is_completed: bool
    is_bg_narrative: bool
    is_aside: bool
    is_deferred: bool
    is_pre_frame: bool
    is_explicit_first: bool
    is_imperative: bool
    is_choice_q: bool
    is_question: bool
    is_simultaneous: bool


def analyze_clauses_v2(text: str) -> List[ClauseInfoV2]:
    raw = split_clauses(text)
    infos: List[ClauseInfoV2] = []
    for c, is_q in raw:
        is_wait = bool(WAIT_RE.search(c))
        is_dneg = bool(DOUBLE_NEG_RE.search(c))
        is_neg = bool(NEGATED_RE.search(c)) and (not is_dneg)
        is_imp = bool(IMPERATIVE_RE.search(c))
        is_comp = bool(COMPLETED_PRED_RE.search(c)) and (not is_imp)
        is_aside = bool(ASIDE_RE.search(c))
        is_bg_narr = bool(BG_NARRATIVE_RE.search(c)) and (not is_imp) and (not is_wait)
        is_pre = bool(PRE_FRAME_RE.match(c)) and (not is_imp) and (not is_wait)
        is_choice = bool(CHOICE_Q_RE.search(c))
        is_sim = bool(SIMULTANEOUS_RE.search(c))
        is_first = bool(EXPLICIT_FIRST_RE.search(c)) and (not is_neg) and (not is_wait) and (not is_choice)
        is_def = bool(DEFERRED_FUTURE_RE.search(c)) and (not is_first)
        infos.append(ClauseInfoV2(
            text=c,
            is_wait=is_wait,
            is_negated=is_neg,
            is_double_neg=is_dneg,
            is_completed=is_comp,
            is_bg_narrative=is_bg_narr,
            is_aside=is_aside,
            is_deferred=is_def,
            is_pre_frame=is_pre,
            is_explicit_first=is_first,
            is_imperative=is_imp,
            is_choice_q=is_choice,
            is_question=is_q,
            is_simultaneous=is_sim,
        ))
    return infos


def extract_ngrams(text: str) -> List[str]:
    spans = CJK_OR_ALNUM_RE.findall(normalize_text(text))
    grams: List[str] = []
    for sp in spans:
        n = len(sp)
        for ch in sp:
            if "\u4e00" <= ch <= "\u9fff":
                grams.append(ch)
        for i in range(n - 1):
            grams.append(sp[i : i + 2])
        for i in range(n - 2):
            grams.append(sp[i : i + 3])
        if re.fullmatch(r"[a-z0-9_-]{2,24}", sp):
            grams.append("tok:" + sp)
    return grams


PRAGMATIC_NAMES_V2 = [
    "has_wait",
    "has_negation",
    "has_double_neg",
    "has_completed",
    "has_active_after_completed",
    "has_deferred_future",
    "has_explicit_first",
    "has_choice_q",
    "has_question",
    "has_simultaneous",
    "has_numeric_gap",
    "has_vague_short",
    "is_pure_ack",
    "has_aside",
    "has_imperative",
    "active_ratio",
]


def extract_channels_v2(text: str) -> Tuple[Dict[str, float], Dict[str, float], Dict[str, float], List[float], str, str]:
    """
    Returns (active_tf, bg_tf, global_tf, pragmatic_16d, active_text, bg_text).
    `active_text` and `bg_text` are clean reconstructed strings also used by BGE semantic encoder
    and inductive descriptor matching!
    """
    norm = normalize_text(text)
    infos = analyze_clauses_v2(norm)
    active_tf: Dict[str, float] = {}
    bg_tf: Dict[str, float] = {}
    global_tf: Dict[str, float] = {}
    active_parts: List[str] = []
    bg_parts: List[str] = []

    is_pure_ack = bool(PURE_ACK_RE.match(norm))
    has_wait = any(c.is_wait for c in infos)
    has_neg = any(c.is_negated for c in infos)
    has_dneg = any(c.is_double_neg for c in infos)
    has_comp = any(c.is_completed for c in infos)
    has_def = any(c.is_deferred for c in infos)
    has_first = any(c.is_explicit_first for c in infos)
    has_choice = any(c.is_choice_q for c in infos)
    has_q = any(c.is_question for c in infos)
    has_sim = any(c.is_simultaneous for c in infos)
    has_aside = any(c.is_aside for c in infos)
    has_imp = any(c.is_imperative and not c.is_negated and not c.is_wait and not c.is_deferred for c in infos)
    has_gap = bool(NUMERIC_GAP_RE.search(norm))
    has_vague = bool(VAGUE_SHORT_RE.search(norm)) and len(norm) <= 34

    def add_grams(target: Dict[str, float], clause_text: str, weight: float) -> None:
        if weight <= 0:
            return
        for g in extract_ngrams(clause_text):
            target[g] = target.get(g, 0.0) + weight

    active_count = 0
    seen_comp = False
    has_active_after_comp = False
    has_non_q_active = any(
        not o.is_question
        and not (o.is_wait or o.is_negated or o.is_completed or o.is_deferred or o.is_pre_frame or o.is_bg_narrative or o.is_aside)
        for o in infos
    )

    for c in infos:
        add_grams(global_tf, c.text, 1.0)
        is_bg = c.is_wait or c.is_negated or c.is_completed or c.is_deferred or c.is_pre_frame or c.is_bg_narrative or c.is_aside
        if c.is_completed:
            seen_comp = True

        if has_wait or is_pure_ack:
            add_grams(bg_tf, c.text, 1.2 if c.is_wait else 0.9)
            bg_parts.append(c.text)
            if not is_bg and not c.is_choice_q and not is_pure_ack:
                add_grams(active_tf, c.text, 0.25)
        elif is_bg:
            add_grams(bg_tf, c.text, 1.0)
            bg_parts.append(c.text)
        else:
            if c.is_question and c.is_choice_q:
                add_grams(bg_tf, c.text, 0.9)
                add_grams(active_tf, c.text, 0.4)
                active_parts.append(c.text)
            elif c.is_question and has_non_q_active:
                add_grams(active_tf, c.text, 0.75)
                add_grams(bg_tf, c.text, 0.35)
                active_parts.append(c.text)
                active_count += 1
            else:
                if c.is_explicit_first:
                    w = 1.6
                elif c.is_imperative:
                    w = 1.4 if not has_first else 0.9
                elif has_first or has_imp:
                    w = 0.5
                else:
                    w = 1.0
                add_grams(active_tf, c.text, w)
                active_parts.append(c.text)
                active_count += 1
                if seen_comp:
                    has_active_after_comp = True

    active_ratio = (active_count / len(infos)) if infos else 0.0
    pragmatic = [
        1.0 if has_wait else 0.0,
        1.0 if has_neg else 0.0,
        1.0 if has_dneg else 0.0,
        1.0 if has_comp else 0.0,
        1.0 if has_active_after_comp else 0.0,
        1.0 if has_def else 0.0,
        1.0 if has_first else 0.0,
        1.0 if has_choice else 0.0,
        1.0 if has_q else 0.0,
        1.0 if has_sim else 0.0,
        1.0 if has_gap else 0.0,
        1.0 if has_vague else 0.0,
        1.0 if is_pure_ack else 0.0,
        1.0 if has_aside else 0.0,
        1.0 if has_imp else 0.0,
        round(active_ratio, 6),
    ]
    active_text = "，".join(active_parts) if active_parts else norm
    bg_text = "，".join(bg_parts)
    return active_tf, bg_tf, global_tf, pragmatic, active_text, bg_text


def vectorize_channel(tf: Dict[str, float], vocab: Dict[str, int], idf: Sequence[float]) -> List[float]:
    vec = [0.0] * len(vocab)
    norm_sq = 0.0
    for term, raw_w in tf.items():
        idx = vocab.get(term)
        if idx is not None and raw_w > 0.0:
            val = (1.0 + math.log(raw_w)) * idf[idx]
            vec[idx] = val
            norm_sq += val * val
    if norm_sq > 0.0:
        inv = 1.0 / math.sqrt(norm_sq)
        for i in range(len(vec)):
            vec[i] *= inv
    return vec
