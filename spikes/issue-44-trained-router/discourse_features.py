"""
Domain-agnostic Chinese discourse-channel feature extraction for DSH-Router.
Mirrored 1:1 in TypeScript (`packages/dsh-bot/src/host/groups/routing-trained.ts`)
so Python GPU training and Node.js Host inference produce identical feature vectors.
"""
from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from typing import Dict, List, Sequence, Tuple

PUNCT_SPLIT_RE = re.compile(r"[,，。;；!！?？\n]+")

# Explicit inter-step sequence connectors (NEVER split single-step "再找两篇").
SEQ_CONNECTOR_RE = re.compile(
    r"(?=(?:然后|随后|接着|之后再|下一轮再|下一步再|后面再|最后再|然后再|而是|"
    r"最后(?=[写整汇交发生成编定做])|之后(?=[再写整交发核查审])|"
    r"\bthen\b|\bafterwards\b|\bfinally\b))"
)

FIRST_THEN_ZAI_RE = re.compile(r"^(.*?(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])).+?)(再(?=[把请让写查审补找核对辨整交发转编]))")

# Universal Chinese discourse markers (zero task/domain nouns).
WAIT_RE = re.compile(
    r"(?:等我|等一下|等大家|等和|等跟|先等等|先暂停|暂停一下|暂缓|"
    r"还没定|还没决定|还没想好|尚未决定|尚未确定|还没拍板|未定|待确认|待定|"
    r"先别开始|先别动|先别开工|先不动|暂不开工|别急着|别急|先搁置|"
    r"确认后再|确认了再|商量完再|碰一下|拍板前|确定之前|确定方向之前|确定后再|等等再)"
)

NEGATED_RE = re.compile(
    r"(?:不要|不必|不用|不需要|无需|暂不|先不|先别|别再|请勿|别去|不是让你|别急着|不用再|无需再|切勿|莫要)|(?:^|请|\s)别"
)

IMPERATIVE_RE = re.compile(
    r"(?:请把|请直接|请帮|请给|请先|请再|请用|请将|请核|请查|请找|请补|请写|请整理|请复核|请转|请发|请搜|请检索|请核对|请核实|"
    r"麻烦|帮我|帮忙|把它们|把这|把那|把结论|把材料|把清单|把引文|把出处|把来源|"
    r"立刻去|马上去|现在就|直接整理|直接写|开始核|开始查|开始写|开始找|去核|去查|去找|去补)"
)

COMPLETED_PRED_RE = re.compile(
    r"(?:已经.{0,12}(?:好了|完了|完毕|完成|找齐|凑齐|齐了|定稿了|无误|结束了|通过了|确认好了|核实好了|核对好了)|"
    r"都已经.{0,10}(?:好|完|齐|清|准|定|无误|结束|通过|成)|"
    r"刚刚已经.{0,8}(?:好|完|定|确认)|"
    r"都.{0,4}(?:好了|完了|齐了|定稿了|核实了|核对了|确认了|完成了)|"
    r"已(?:确认完毕|核实完毕|核对完毕|核验无误|复核完毕|全部找齐|找齐|凑齐|定稿)|"
    r"照抄即可|直接沿用|不用重)"
)

DEFERRED_FUTURE_RE = re.compile(
    r"(?:^(?:然后|随后|接着|最后|之后|下一轮|下一步|后面再|后续|再之后|再(?=[把请让写查审补找核对辨整交发转编])|等.{0,10}(?:后|结束|完成))|"
    r"(?:放到|留到|排在)(?:下一轮|下一步|后面|之后)|"
    r"供.{1,8}使用|\b(?:then|finally|afterwards)\b)"
)

EXPLICIT_FIRST_RE = re.compile(
    r"(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])|第一步|本轮先|这一步|当前先|现在立刻|现在可以开始|接下来|\bfirst\b)"
)

PRE_FRAME_RE = re.compile(r"^.{1,10}(?:前|之前)$")

CHOICE_Q_RE = re.compile(r"(?:还是|要不要|该不该|是否要|谁能|怎么办|哪个合适|弄一下|处理一下)")

SIMULTANEOUS_RE = re.compile(r"(?:同时|一边.{1,18}一边|并行|一起(?:做|开始|执行|完成|推进))")

NUMERIC_GAP_RE = re.compile(
    r"(?:还差|只剩|只有|缺[少了]?|不足|凑不够|不够|补[足齐上找]|再找|再补|再[淘捞添补]).{0,10}[一二两三四五六七八九十\d]|"
    r"[一二两三四五六七八九十\d].{0,4}(?:篇|条|份|个).{0,12}(?:还差|只剩|只有|补|再找|凑齐|缺)"
)

VAGUE_SHORT_RE = re.compile(r"(?:处理一下|弄一下|看一下|搞一下|改一下|帮我看|不太对|怪怪的|有问题)")

CJK_OR_ALNUM_RE = re.compile(r"[\u4e00-\u9fff0-9a-z]+")


def normalize_text(text: str) -> str:
    return unicodedata.normalize("NFKC", text).lower().strip()


def split_clauses(text: str) -> List[Tuple[str, bool]]:
    """Split text into (clause_text, ended_with_question_mark) tuples."""
    norm = normalize_text(text)
    if not norm:
        return []
    # Preserve whether punctuation was a question mark.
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
        # Step 1: split on explicit multi-step connectors if non-empty prefix exists.
        sub = [s.strip() for s in SEQ_CONNECTOR_RE.split(chunk) if s.strip()]
        # Step 2: split "先...再..." within the same chunk.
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
class ClauseInfo:
    text: str
    is_wait: bool
    is_negated: bool
    is_completed: bool
    is_deferred: bool
    is_pre_frame: bool
    is_explicit_first: bool
    is_choice_q: bool
    is_question: bool
    is_simultaneous: bool


def analyze_clauses(text: str) -> List[ClauseInfo]:
    raw = split_clauses(text)
    infos: List[ClauseInfo] = []
    for c, is_q in raw:
        is_wait = bool(WAIT_RE.search(c))
        is_neg = bool(NEGATED_RE.search(c))
        is_imp = bool(IMPERATIVE_RE.search(c))
        # Completed predicate only if no imperative request in the same clause
        # (protects "请把已经确认的改动整理成一页简报"!).
        is_comp = bool(COMPLETED_PRED_RE.search(c)) and (not is_imp)
        is_pre = bool(PRE_FRAME_RE.match(c)) and (not is_imp) and (not is_wait)
        is_choice = bool(CHOICE_Q_RE.search(c))
        is_sim = bool(SIMULTANEOUS_RE.search(c))
        is_first = bool(EXPLICIT_FIRST_RE.search(c)) and (not is_neg) and (not is_wait) and (not is_choice)
        is_def = bool(DEFERRED_FUTURE_RE.search(c)) and (not is_first)
        infos.append(ClauseInfo(
            text=c,
            is_wait=is_wait,
            is_negated=is_neg,
            is_completed=is_comp,
            is_deferred=is_def,
            is_pre_frame=is_pre,
            is_explicit_first=is_first,
            is_choice_q=is_choice,
            is_question=is_q,
            is_simultaneous=is_sim,
        ))
    return infos


def extract_ngrams(text: str) -> List[str]:
    """Extract char 1-grams, 2-grams, and 3-grams from contiguous CJK/alnum spans."""
    spans = CJK_OR_ALNUM_RE.findall(normalize_text(text))
    grams: List[str] = []
    for sp in spans:
        n = len(sp)
        # 1-grams (skip standalone ascii letters unless full word; keep all CJK chars & digits)
        for ch in sp:
            if "\u4e00" <= ch <= "\u9fff":
                grams.append(ch)
        # 2-grams
        for i in range(n - 1):
            grams.append(sp[i : i + 2])
        # 3-grams
        for i in range(n - 2):
            grams.append(sp[i : i + 3])
        # Whole ascii/alnum token if >= 2 chars (e.g., "a", "v1", "p3" handled via 2/3-gram or token)
        if re.fullmatch(r"[a-z0-9_-]{2,16}", sp):
            grams.append("tok:" + sp)
    return grams


PRAGMATIC_NAMES = [
    "has_wait",
    "has_negation",
    "has_completed",
    "has_active_after_completed",
    "has_deferred_future",
    "has_explicit_first",
    "has_choice_q",
    "has_question",
    "has_simultaneous",
    "has_numeric_gap",
    "has_vague_short",
    "active_ratio",
]


def extract_channels(text: str) -> Tuple[Dict[str, float], Dict[str, float], Dict[str, float], List[float]]:
    """
    Returns (active_tf, bg_tf, global_tf, pragmatic_vec) with exact deterministic weights.
    """
    norm = normalize_text(text)
    infos = analyze_clauses(norm)
    active_tf: Dict[str, float] = {}
    bg_tf: Dict[str, float] = {}
    global_tf: Dict[str, float] = {}

    has_wait = any(c.is_wait for c in infos)
    has_neg = any(c.is_negated for c in infos)
    has_comp = any(c.is_completed for c in infos)
    has_def = any(c.is_deferred for c in infos)
    has_first = any(c.is_explicit_first for c in infos)
    has_choice = any(c.is_choice_q for c in infos)
    has_q = any(c.is_question for c in infos)
    has_sim = any(c.is_simultaneous for c in infos)
    has_gap = bool(NUMERIC_GAP_RE.search(norm))
    has_vague = bool(VAGUE_SHORT_RE.search(norm)) and len(norm) <= 32

    def add_grams(target: Dict[str, float], clause_text: str, weight: float) -> None:
        if weight <= 0:
            return
        for g in extract_ngrams(clause_text):
            target[g] = target.get(g, 0.0) + weight

    active_count = 0
    seen_comp = False
    has_active_after_comp = False

    for c in infos:
        add_grams(global_tf, c.text, 1.0)
        is_bg = c.is_wait or c.is_negated or c.is_completed or c.is_deferred or c.is_pre_frame
        if c.is_completed:
            seen_comp = True

        if has_wait:
            # Wait utterance: push everything to BG, keep light trace in active only if non-wait.
            add_grams(bg_tf, c.text, 1.2 if c.is_wait else 0.9)
            if not is_bg and not c.is_choice_q:
                add_grams(active_tf, c.text, 0.25)
        else:
            if is_bg:
                add_grams(bg_tf, c.text, 1.0)
            else:
                # Active clause!
                if c.is_question and c.is_choice_q:
                    # Choice question without wait: keep in both BG and light active
                    add_grams(bg_tf, c.text, 0.9)
                    add_grams(active_tf, c.text, 0.4)
                elif c.is_question and any(not o.is_question and not (o.is_wait or o.is_negated or o.is_completed or o.is_deferred or o.is_pre_frame) for o in infos):
                    # Context question followed by imperative (e.g. "这几条填的是首次公开的日子吗？逐条对照论文首页")
                    add_grams(active_tf, c.text, 0.75)
                    add_grams(bg_tf, c.text, 0.35)
                    active_count += 1
                else:
                    w = 1.5 if c.is_explicit_first else (0.55 if has_first else 1.0)
                    add_grams(active_tf, c.text, w)
                    active_count += 1
                    if seen_comp:
                        has_active_after_comp = True

    active_ratio = (active_count / len(infos)) if infos else 0.0
    pragmatic = [
        1.0 if has_wait else 0.0,
        1.0 if has_neg else 0.0,
        1.0 if has_comp else 0.0,
        1.0 if has_active_after_comp else 0.0,
        1.0 if has_def else 0.0,
        1.0 if has_first else 0.0,
        1.0 if has_choice else 0.0,
        1.0 if has_q else 0.0,
        1.0 if has_sim else 0.0,
        1.0 if has_gap else 0.0,
        1.0 if has_vague else 0.0,
        round(active_ratio, 6),
    ]
    return active_tf, bg_tf, global_tf, pragmatic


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
