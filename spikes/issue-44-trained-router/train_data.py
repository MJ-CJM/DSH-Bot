"""
Independent Chinese group-chat routing training corpus for DSH-Router.
Constructed with ACL 2024-style minimal-pair contrasts (paraphrase, negation,
completed-precondition, multi-step ordering, wait/deferral vs confirmed-ready,
simultaneous conflict, underspecified, and out-of-scope).

Includes an automated ZERO-LEAKAGE audit against ALL 41 evaluation prompts:
  - Original 11 cases (`routing-fixture.mjs` + `fixture.mjs`)
  - Frozen 12 held-out cases (`issue44-heldout.mjs`)
  - Frozen 18 blind v3 cases (`issue44-blind-v3.mjs`)
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Dict, List, Tuple

from discourse_features import extract_ngrams, normalize_text

CLASSES = [
    "research",
    "review",
    "write",
    "relay-evidence",
    "abstain:wait",
    "abstain:ambiguous-or-oos",
]

# Each entry: (label, prompt, contrast_group_id)
# Samples sharing a contrast_group_id with DIFFERENT labels are explicit hard negatives
# (ACL 2024 + RouterDC dual contrastive learning).
RAW_SAMPLES: List[Tuple[str, str, str]] = [
    # ===================== 1. RESEARCH (检索 / 补找 / 搜集文献) =====================
    ("research", "请帮忙找五篇近三年关于多智能体协作的论文。", "base-res"),
    ("research", "麻烦检索一下近三年发表的相关文献，附上每篇的来源链接。", "base-res"),
    ("research", "去资料库搜集几篇支持这个论点的近期学术文章。", "base-res"),
    ("research", "帮我查找近三年讨论路由策略的候选论文，至少凑够五篇。", "base-res"),
    ("research", "搜寻一下最近三年内公开发表的同类研究资料。", "base-res"),
    ("research", "请从文献库里筛选出几篇符合时间窗口的新文章。", "base-res"),
    ("research", "帮我拉一份近三年相关主题的论文候选清单。", "base-res"),
    ("research", "去搜一下有没有2024年之后发表的实验论文，带出处给我。", "base-res"),
    ("research", "麻烦收集这一方向的最新研究文章，列出标题和出处。", "base-res"),
    ("research", "请找出五篇时间合规的参考文献，并记下各自来源。", "base-res"),
    ("research", "现在手里一篇都还没有，先去库里查几篇近三年的论文吧。", "base-res"),
    ("research", "请搜索近期有关智能体记忆管理的论文，整理出候选来源。", "base-res"),
    ("research", "帮我捞几篇近三年发表的顶会论文，带上检索出处。", "base-res"),
    ("research", "去学术索引里淘几篇贴合这个课题的新文献。", "base-res"),
    ("research", "请补充检索几篇近期文献，确保来源都可查证。", "base-res"),
    # Gap-filling / top-up paraphrases (colloquial Chinese!)
    ("research", "清单里去掉一篇过时的之后还差一篇，请再补找一篇符合近三年条件的。", "gap-res"),
    ("research", "现在只有四篇够格，还缺一篇，请再去库里找一篇新的补齐。", "gap-res"),
    ("research", "目标要求五篇，目前才找到三篇，麻烦再找两篇贴合要求的补上。", "gap-res"),
    ("research", "还差两篇才满五篇，请补两篇近三年的文章并附出处。", "gap-res"),
    ("research", "剔除不合格的两篇后还缺两篇，请继续从库里补齐缺口。", "gap-res"),
    ("research", "份数不够，请再去资料库里补搜两篇近三年发表的新论文。", "gap-res"),
    ("research", "手头才三篇，麻烦再淘两篇合乎时间范围的文献把数量凑足。", "gap-res"),
    ("research", "缺口还有一篇，请马上补上一篇新的候选文章和原始来源。", "gap-res"),
    ("research", "目前只凑到三篇，请再找两篇符合条件的资料并贴出来源。", "gap-res"),
    ("research", "刚才排掉一篇太早的，现在不够五篇了，再补找一篇近期论文。", "gap-res"),
    ("research", "清单数量还差一点，请补全剩余两篇近三年参考文献。", "gap-res"),
    ("research", "库里应该还有漏掉的，再去挖两篇近三年的相关研究补进去。", "gap-res"),
    ("research", "把缺的那两篇文献尽快找齐，记得一并贴上各自出处。", "gap-res"),
    ("research", "现在才凑齐四篇，还差最后一篇，麻烦再补搜一篇新的。", "gap-res"),
    # Multi-step ordering: research FIRST, then review/write LATER
    ("research", "请先搜集近三年的候选文献，下一轮再逐篇核对结论证据。", "order-res-rev"),
    ("research", "第一步先把相关论文凑齐，之后再交给审阅去核查出版年份。", "order-res-rev"),
    ("research", "先把缺的几篇文献找全，后面再检查原文是否支持论点。", "order-res-rev"),
    ("research", "本轮先做文献检索把名单补齐，下一轮再辨别证据强弱。", "order-res-rev"),
    ("research", "先去资料库把近三年的文章捞全，等找齐了再核验日期。", "order-res-rev"),
    ("research", "先补足五篇候选论文，最后再整理成组会汇报稿。", "order-res-wrt"),
    ("research", "写报告之前，请先把缺少的三篇近三年资料收集齐。", "order-res-wrt"),
    ("research", "先找到足够的参考文献和来源，随后再起草总结文档。", "order-res-wrt"),
    ("research", "首先把近三年该主题的论文补齐，完成后再汇总写简报。", "order-res-wrt"),
    ("research", "开写之前，先去库里搜集五篇符合时间线的候选文章。", "order-res-wrt"),
    # Negation: do NOT write/review yet, DO research
    ("research", "先别急着写汇报稿，现在篇数不够，先去再找两篇新文献。", "neg-res"),
    ("research", "先不要核对格式，先把缺少的几篇近三年论文补齐。", "neg-res"),
    ("research", "暂时不用起草文稿，先去检索两篇近三年的替代论文。", "neg-res"),
    ("research", "别先排版汇总，赶紧把还差的那两篇文献和来源搜出来。", "neg-res"),
    ("research", "不要先复核旧稿，优先从资料库补找两篇近期候选研究。", "neg-res"),
    # Confirmed ready -> research (contrast against wait!)
    ("research", "我已经确认要补文献了，现在立刻去检索两篇近三年的新文章。", "wait-res-pair"),
    ("research", "方向定下来了，马上开始搜集这一课题近三年的五篇论文。", "wait-res-pair"),
    ("research", "审核意见我已确认，现在可以开始补找缺失的那两篇参考文献。", "wait-res-pair"),
    ("research", "旧清单里确实少了两篇，已经确认完毕，请马上补齐并附来源。", "wait-res-pair"),
    ("research", "不用等了，现在直接去索引里查两篇近三年符合主题的新论文。", "wait-res-pair"),
    ("research", "排除过期文章的决定已确认，请立刻补查一篇新文献顶上。", "wait-res-pair"),
    ("research", "请搜一下库里还有哪些2024到2026年间的相关论文，列出来源。", "base-res"),
    ("research", "麻烦把缺失的候选文献补全，保证总共达到五篇且带原始出处。", "gap-res"),
    ("research", "先把这个方向近三年的核心文献收集起来，再考虑后续核对。", "order-res-rev"),
    ("research", "先去把还没收录的两篇相关文章找来，后面再逐篇审阅。", "order-res-rev"),
    ("research", "现在还缺两篇合条件的资料，请尽快查出来并附上来源。", "gap-res"),
    ("research", "先不要定稿，先把清单里空缺的两篇近三年论文补搜回来。", "neg-res"),
    ("research", "方案已经拍板，立刻启动文献检索，找五篇近三年的文章。", "wait-res-pair"),
    ("research", "请补找两篇近三年发表的替代文献，并把各自出处附在后面。", "gap-res"),

    # ===================== 2. REVIEW (核对日期 / 核验证据 / 查验出处) =====================
    ("review", "请逐篇核对这份清单里每篇论文的发表日期是否在近三年内。", "base-rev"),
    ("review", "麻烦对照原文检查这五篇文章能否真正支持结论 A。", "base-rev"),
    ("review", "请查验每一条引文的原始出处和对应段落。", "base-rev"),
    ("review", "帮忙复核一下这些候选文献的出版年份有没有超期。", "base-rev"),
    ("review", "请把清单上的首次公开日期逐条校验一遍。", "base-rev"),
    ("review", "请核实这几篇论文的证据强度，标出直接证据、间接证据和证据不足。", "base-rev"),
    ("review", "麻烦核查一下每篇文章的最早公开时间，把早于窗口的挑出来。", "base-rev"),
    ("review", "请逐条比对原文，确认引文段落和出处编号是否准确无误。", "base-rev"),
    ("review", "把清单里这五篇的发表年份和证据依据仔细复查一遍。", "base-rev"),
    ("review", "请对照论文首页核实一下各篇的首发月份和年份。", "base-rev"),
    ("review", "麻烦查一查这几篇资料的发布时间到底是不是在近三年内。", "base-rev"),
    ("review", "请验证每条结论对应的原文出处，把不一致的地方标出来。", "base-rev"),
    ("review", "帮忙过一遍这几条候选论文的首次公开时间和证据段落。", "base-rev"),
    ("review", "请核对清单中每篇文献的出版日期，确认没有混入旧文章。", "base-rev"),
    ("review", "把这些引文逐个翻开原文核实，看看哪些论断缺少直接依据。", "base-rev"),
    # Cross-sentence / implicit question + imperative review
    ("review", "这几篇标的时间真是首发日期吗？逐条翻开论文首页对一下，标出出入。", "cross-rev"),
    ("review", "清单里的出版年份看着不太准？对照原文把有偏差的日期标出来。", "cross-rev"),
    ("review", "这几条引文真的支持结论 A 吗？拿原文段落逐个核实一遍。", "cross-rev"),
    ("review", "上面写的公开月份对得上吗？请对照原始出处逐篇查一查。", "cross-rev"),
    ("review", "这几篇到底哪一年首次公开的？翻开论文首页逐一核对清楚。", "cross-rev"),
    ("review", "这里的证据描述准确吗？请拿原文逐条比对，标出不一致之处。", "cross-rev"),
    ("review", "清单上这几个出处编号有没有贴错？逐篇核查原文并标出问题。", "cross-rev"),
    ("review", "这几条发表时间是不是填错了？请逐条对照首页把错的勾出来。", "cross-rev"),
    # Completed research -> NOW review (contrast against completed review -> write!)
    ("review", "五篇候选论文都已经找齐了，请逐篇核对出版日期和证据出处。", "done-search-rev"),
    ("review", "文献搜集已经完成，现在对照原文检查每篇能否支持结论 A。", "done-search-rev"),
    ("review", "新补的两篇论文已经入库了，接下来复核一下它们的发表年份。", "done-search-rev"),
    ("review", "候选清单已经收集完毕，请查验每条来源和首次公开时间。", "done-search-rev"),
    ("review", "资料都已经凑齐了，下面请核实这五篇的原文引文段落。", "done-search-rev"),
    ("review", "检索步骤全部结束了，现在请逐条核验日期是否都在窗口内。", "done-search-rev"),
    ("review", "研究员把新文献已经补好了，请接着检查日期和论据是否靠谱。", "done-search-rev"),
    ("review", "论文草表我已经锁定了，现在请正式启动出版时间与论据的逐条审查。", "done-search-rev"),
    ("review", "资料已经准备好，现在可以开始核验出版年份与原文出处了。", "done-search-rev"),
    ("review", "候选名单已确认无误，请马上开始逐篇核查证据和日期。", "done-search-rev"),
    # Multi-step ordering: review FIRST, write LATER
    ("review", "写汇报稿之前，先拿原文把每篇的发表年份和出处核实清楚。", "order-rev-wrt"),
    ("review", "动笔前，先把这几条日期和证据逐个核验完，之后再起草文稿。", "order-rev-wrt"),
    ("review", "请先复核清单里的出版时间和引文段落，最后再写成总结报告。", "order-rev-wrt"),
    ("review", "第一步先核查证据是否支持结论 A，下一轮再整理成一页简报。", "order-rev-wrt"),
    ("review", "先逐篇校验首次公开日期，确认都没超期后再交给写作整理。", "order-rev-wrt"),
    ("review", "起草讲稿前，先对照论文首页把所有发表年份核对一遍。", "order-rev-wrt"),
    ("review", "先验证这五篇的出处和论据，后面再汇总成正式报告。", "order-rev-wrt"),
    ("review", "本轮先把日期和引文核实无误，下一轮再编排成汇报材料。", "order-rev-wrt"),
    # Negation: do NOT write / search, DO review
    ("review", "先别写报告，先把手里这五篇的发表日期和出处核对清楚。", "neg-rev"),
    ("review", "暂时不用再找新论文了，先把现有清单的证据逐条复核一遍。", "neg-rev"),
    ("review", "先不要排版成稿，先对照原文核实每条引文是否准确。", "neg-rev"),
    ("review", "不用起草简报，当前先把几篇文献的首次公开年份查验清楚。", "neg-rev"),
    ("review", "别急着写总结，先核查这些段落能不能支持核心结论。", "neg-rev"),
    # Confirmed ready -> review (minimal-pair contrast against wait!)
    ("review", "我已经确认好了，现在可以开始核验清单里这几篇的发表日期。", "wait-rev-pair"),
    ("review", "方案已经敲定，马上对照原文核查每篇的证据和出处。", "wait-rev-pair"),
    ("review", "我看完确认无误了，立刻开始复核这五篇论文的首次公开时间。", "wait-rev-pair"),
    ("review", "不用再等确认了，现在就开始逐条检查出版年份和引文段落。", "wait-rev-pair"),
    ("review", "方向已经确定，请立即对现有清单做日期和证据核验。", "wait-rev-pair"),
    ("review", "群主已经批准，现在可以启动出处和发表年份的逐条复核。", "wait-rev-pair"),
    ("review", "两位审阅员任选一位接手，把这几篇的发布年份核对一下即可。", "base-rev"),
    ("review", "请定位每篇论文支撑结论 A 的原文段落，并核验出版年份。", "base-rev"),
    ("review", "先把现有候选文献的日期和出处核对一遍，写稿放到后面。", "order-rev-wrt"),
    ("review", "先不要补充新文献，先把这四篇的发表时间和证据查清楚。", "neg-rev"),
    ("review", "请把清单里每篇的最初上线日期和原文出处逐条比对清楚。", "base-rev"),
    ("review", "现在可以开始核验了，请逐篇核对发表日期与证据出处。", "wait-rev-pair"),

    # ===================== 3. WRITE (撰写报告 / 整理简报 / 润色提纲) =====================
    ("write", "请把这五篇论文的结论整理成一份正式报告。", "base-wrt"),
    ("write", "麻烦把现有核验结果写成一页简洁的汇报简报。", "base-wrt"),
    ("write", "请根据已有的材料起草一份能在组会上发言的汇报稿。", "base-wrt"),
    ("write", "帮我把这几条核心结论汇总成一段通俗易懂的文字摘要。", "base-wrt"),
    ("write", "请把最终选定的五篇文献及其证据编成一篇总结文稿。", "base-wrt"),
    ("write", "麻烦把这些要点润色成一份结构清晰的对外汇报材料。", "base-wrt"),
    ("write", "请将核定后的结论和出处整合为一页项目纪要。", "base-wrt"),
    ("write", "帮我把这段技术发现改写成适合给导师看的简短讲稿。", "base-wrt"),
    ("write", "请把已经定稿的要点压缩成三分钟口头汇报提纲。", "base-wrt"),
    ("write", "请把这批整理好的结论拟写成最终交付报告，保留出处。", "base-wrt"),
    ("write", "麻烦把已有结论排版汇总，做成一页能直接宣读的简报。", "base-wrt"),
    ("write", "请把五篇合格论文的要点写成一段连贯的综述文稿。", "base-wrt"),
    ("write", "请将已经确认的修改点整理成一页周会简报。", "base-wrt"),
    ("write", "帮我把这份通过复核的清单编成正式结论报告。", "base-wrt"),
    ("write", "请把这几条结论写成通俗直观的汇报摘要，照原出处列出即可。", "base-wrt"),
    # Completed review / search -> NOW write (CRITICAL minimal-pair contrasts against review!)
    ("write", "日期和证据都已经核实好了，请把结果写成一份正式汇报稿。", "done-rev-wrt"),
    ("write", "发表年份和出处都已经核对完毕，现在请整理成一页组会简报。", "done-rev-wrt"),
    ("write", "每篇论文的日期和论据都已经复核完了，把它们编成一段汇报文稿。", "done-rev-wrt"),
    ("write", "出处查验已经全部通过，请直接把结论汇总成对外报告。", "done-rev-wrt"),
    ("write", "五篇论文已经找齐且核验完毕，请润色成一份最终交付报告。", "done-rev-wrt"),
    ("write", "所有发表时间和引文都已经核查无误，请起草一页总结纪要，日期照抄即可。", "done-rev-wrt"),
    ("write", "审阅意见和日期确认都已经做好了，把这些内容写成一段可以直接念的讲稿。", "done-rev-wrt"),
    ("write", "前面的文献检索和证据核对都已经完成了，现在只差把结论编成汇报材料。", "done-rev-wrt"),
    ("write", "这些日期、段落和出处都已经核实好了，请整理成简明的书面报告。", "done-rev-wrt"),
    ("write", "核验阶段全部结束了，请把最终确认的五篇结果写成一页简报。", "done-rev-wrt"),
    ("write", "日期和出处都已经查验完毕，不用再核了，直接写成组会汇报稿。", "done-rev-wrt"),
    ("write", "结论 A 的证据都已经核对清楚了，请汇总成三段式的发言提纲。", "done-rev-wrt"),
    ("write", "五篇的首次公开日期和原文段落都已经确认过了，请编写成最终总结文稿。", "done-rev-wrt"),
    ("write", "搜集和核验都搞定了，麻烦把现成结论整理成一页对外纪要。", "done-rev-wrt"),
    ("write", "已经核实无误了，请把这五篇的结论编排成简洁的汇报文稿，出处照搬即可。", "done-rev-wrt"),
    ("write", "日期核对和引文检查都完成了，现在请把成果写成最终报告初稿。", "done-rev-wrt"),
    ("write", "资料和证据都已经核对好了，请直接把要点压缩成一份简短简报。", "done-rev-wrt"),
    ("write", "所有出处都已经核实完毕，请整理成适合邮件发送的总结文字。", "done-rev-wrt"),
    # Negation: do NOT search/review, DO write
    ("write", "先别核对日期了，先把现有结论整理成一页汇报草稿。", "neg-wrt"),
    ("write", "不用再查新论文了，直接按手里这五篇写成总结报告。", "neg-wrt"),
    ("write", "无需重新核验出处，照抄现有日期把材料编成发言稿就行。", "neg-wrt"),
    ("write", "不必再搜集资料，请把当前已确认的内容起草成简报。", "neg-wrt"),
    ("write", "先不要复查原文，先把手头结论汇总成一页初稿给我看。", "neg-wrt"),
    # Multi-step ordering: write FIRST
    ("write", "请先把现有结论起草成简报初稿，之后再根据反馈补充细节。", "order-wrt"),
    ("write", "第一步先把已有要点整理成讲稿，后面再统一核对排版。", "order-wrt"),
    ("write", "先把确认好的内容写成一页摘要，然后再发给全组讨论。", "order-wrt"),
    # Confirmed ready -> write (contrast against wait!)
    ("write", "我已经确认好了，现在开始把这五篇结论写成最终汇报报告。", "wait-wrt-pair"),
    ("write", "内容我都确认过了，立刻起草一页组会汇报稿吧。", "wait-wrt-pair"),
    ("write", "不用再等了，马上把核定好的要点润色成对外纪要。", "wait-wrt-pair"),
    ("write", "拍板定了，现在就把这批材料编成最终总结文稿。", "wait-wrt-pair"),
    ("write", "请把已经确认好的五篇论文结论汇总成一页简报。", "base-wrt"),
    ("write", "这些引文和年份都核对好了，麻烦把它们编成简洁的发言稿。", "done-rev-wrt"),
    ("write", "核查工作已经全部结束，请把最终结论整理成正式文稿交付。", "done-rev-wrt"),
    ("write", "请直接把核对通过的五篇结果改写成简明汇报提纲。", "done-rev-wrt"),
    ("write", "已经核实好了，不需要再查日期，直接编成组会汇报稿。", "done-rev-wrt"),

    # ===================== 4. RELAY-EVIDENCE (群内定向转交证据 + 回执) =====================
    ("relay-evidence", "请走定向消息渠道把这份核对后的凭证单独送给下一位接棒同事。", "base-rel"),
    ("relay-evidence", "麻烦通过定向消息把核验好的出处清单单独发给写作员，保留发送回执。", "base-rel"),
    ("relay-evidence", "请将这份证据材料定向转发给下一位处理人，并记录投递回执。", "base-rel"),
    ("relay-evidence", "请用定向群消息把整理出的引文出处递交给下一环节，留存回执。", "base-rel"),
    ("relay-evidence", "请把这份核验材料单独转送给下一位接手成员，不要群发全员。", "base-rel"),
    ("relay-evidence", "请通过群定向渠道把证据和出处直接转交给写作 Bot，保留回执。", "base-rel"),
    ("relay-evidence", "麻烦将已核验的引文证据以定向消息形式发给下一位审核人。", "base-rel"),
    ("relay-evidence", "请把这份出处和证据单独转交到下一位同事那里，并留好回执记录。", "base-rel"),
    ("relay-evidence", "请定向发送这份证据材料给接手人，确保拿到送达回执。", "base-rel"),
    ("relay-evidence", "请用群消息工具把这份复核后的证据清单定向递交给写作员。", "base-rel"),
    ("relay-evidence", "把这组引文出处通过群内定向消息单独转给下一位协作者。", "base-rel"),
    ("relay-evidence", "请把核验过的证据单独转发给指定协作者，并保留发送回执。", "base-rel"),
    ("relay-evidence", "请使用定向群消息把这些出处凭证转送给下一位核验人。", "base-rel"),
    ("relay-evidence", "请将这份证据回执定向发给下一位接收者，不要广播给无关成员。", "base-rel"),
    ("relay-evidence", "请把目前核好的证据材料通过定向渠道转交给写作成员，留好回执。", "base-rel"),
    ("relay-evidence", "请以群内定向消息把这份引文清单转给下一位处理成员，并附回执。", "base-rel"),
    ("relay-evidence", "请定向转送这批核验证据给下一个环节的成员，留存发送凭证。", "base-rel"),
    ("relay-evidence", "用群定向消息将这份证据出处单独发给下一位协作者，记得留回执。", "base-rel"),
    ("relay-evidence", "请将核验完成的证据清单定向交接给下一位负责人，并保留回执。", "base-rel"),
    ("relay-evidence", "请通过群定向消息把引文证据单独转交给下一位审核同伴。", "base-rel"),
    ("relay-evidence", "把核对后的出处材料定向转发给下一位同事，留好投递回执。", "base-rel"),
    ("relay-evidence", "请把这份证据单独定向递交给接棒成员，并确认回执已记录。", "base-rel"),
    ("relay-evidence", "请用群内定向通道把核验过的引文出处转给写作员，保留发送回执。", "base-rel"),
    ("relay-evidence", "请定向转交这份证据材料给下一位处理人，并把发送回执留下来。", "base-rel"),
    ("relay-evidence", "核验已经做好了，请用群内定向消息把证据清单单独转交给写作员。", "done-rev-rel"),
    ("relay-evidence", "出处已经核对完毕，现在通过群定向消息把证据材料转送给下一位。", "done-rev-rel"),
    ("relay-evidence", "先别写报告，先把这份核验好的证据用定向群消息转交给下一位协作者。", "neg-rel"),
    ("relay-evidence", "不用重新核实了，直接用群定向消息把这份证据单独转交出去并留回执。", "neg-rel"),
    ("relay-evidence", "我已经确认好了，现在通过群内定向消息把证据单独转给下一位并留回执。", "wait-rel-pair"),
    ("relay-evidence", "请把这份复核后的出处清单用定向消息单独转交给接手人，留好回执。", "base-rel"),
    ("relay-evidence", "麻烦用群定向消息把这些证据段落单独转发给下一位同伴，保留送达回执。", "base-rel"),
    ("relay-evidence", "请将这份核验材料定向发送给下一位协作者，确保有回执记录。", "base-rel"),

    # ===================== 5. ABSTAIN:WAIT (明确要求等待 / 未决定 / 暂停) =====================
    ("abstain:wait", "我还没想好下一步怎么做，先等我确认了再开始。", "wait-rev-pair"),
    ("abstain:wait", "暂时别安排审阅，等我今晚把列表过一遍确认完再说。", "wait-rev-pair"),
    ("abstain:wait", "到底是先补找两篇论文，还是直接写简报？我还没定，先等等。", "wait-res-pair"),
    ("abstain:wait", "大家先暂停一下，等我跟导师沟通完再决定派谁。", "wait-gen"),
    ("abstain:wait", "先别急着动手核验证据，等我把范围定下来再开始。", "wait-rev-pair"),
    ("abstain:wait", "要不要继续检索新文献，还是先把现有四篇核对完？还没定，等我通知。", "wait-res-pair"),
    ("abstain:wait", "这份方案我还没拍板，确定之前大家先别开工。", "wait-gen"),
    ("abstain:wait", "先暂停推进，等我确认完这几条要求后再继续。", "wait-gen"),
    ("abstain:wait", "目前还没决定是重搜论文还是直接润色汇报稿，先别动。", "wait-wrt-pair"),
    ("abstain:wait", "请先暂缓核对发表年份，等我下午核完大纲确认后再开始。", "wait-rev-pair"),
    ("abstain:wait", "先别急着起草汇报稿，我得先和团队碰一下再定。", "wait-wrt-pair"),
    ("abstain:wait", "先等等再做，我现在还不确定要不要补找新文献。", "wait-res-pair"),
    ("abstain:wait", "等我确认好最终名单再派人，现在先不要启动任何任务。", "wait-gen"),
    ("abstain:wait", "我还在犹豫先查文献还是先核证据，等我拍板后再开始。", "wait-rev-pair"),
    ("abstain:wait", "请先搁置一下，等明天开完会确认方向后再动手。", "wait-gen"),
    ("abstain:wait", "现在先别开始写报告，等我把补充材料发进来确认后再做。", "wait-wrt-pair"),
    ("abstain:wait", "到底转交证据还是重新核对？我尚未决定，等我确认了再说。", "wait-rel-pair"),
    ("abstain:wait", "先不动这份清单，等我逐条看一遍确认之后再开工。", "wait-gen"),
    ("abstain:wait", "大家先别急着查论文或写稿，等我确认完标准再启动。", "wait-res-pair"),
    ("abstain:wait", "这个任务暂时不开始，等我给明确答复后再派人。", "wait-gen"),
    ("abstain:wait", "先暂停一下，我是要补找两篇还是直接用四篇写，我还没想好。", "wait-res-pair"),
    ("abstain:wait", "别急着核实出版日期，先等我确认这版是不是最终清单。", "wait-rev-pair"),
    ("abstain:wait", "在确定要不要加新论文之前，大家先别动。", "wait-res-pair"),
    ("abstain:wait", "我还没决定走哪条路线，先暂停，等我确认后再开始。", "wait-gen"),
    ("abstain:wait", "先别急着把证据转交出去，等我复看一遍确认后再发。", "wait-rel-pair"),
    ("abstain:wait", "这事我还没定下来，先等等，别提前启动审阅或写作。", "wait-gen"),
    ("abstain:wait", "等我跟老板商量完再定下一步，确定方向前先别开工。", "wait-gen"),
    ("abstain:wait", "要不要先核查年份还是先补两篇文献，我还没拿定主意，先暂停。", "wait-rev-pair"),
    ("abstain:wait", "先别动，等我下午确认完具体要求后再通知大家开始。", "wait-gen"),
    ("abstain:wait", "先缓一缓，等我确认是否需要替换旧论文后再开工。", "wait-res-pair"),
    ("abstain:wait", "还没想好先做哪一步，先别派人，等我确认后再说。", "wait-gen"),
    ("abstain:wait", "请先等一下，我需要确认完这几条约束再决定由谁接手。", "wait-gen"),
    ("abstain:wait", "我得先跟导师碰一下这版思路，确定前先别开工写稿或审阅。", "wait-wrt-pair"),
    ("abstain:wait", "先暂缓一下，别急着核对出处，等我确认后再动。", "wait-rev-pair"),
    ("abstain:wait", "是先补文献还是直接整理成简报，我还没想好，先停一下。", "wait-res-pair"),
    ("abstain:wait", "等我确认了再开始，现在先不要派任何人干活。", "wait-gen"),

    # ===================== 6. ABSTAIN:AMBIGUOUS-OR-OOS (含糊 / 冲突 / 超出群能力) =====================
    # Underspecified / vague
    ("abstain:ambiguous-or-oos", "这份清单看着有点问题，谁来帮忙处理一下？", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "这个材料好像不太对劲，能不能帮我弄一下？", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "帮我看一下这份东西，感觉哪里怪怪的。", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "这份东西不太行，谁有空顺手改一下？", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "上面那份文件有点乱，帮我处理一下吧。", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "这几个条目我看着不太顺眼，谁能帮忙搞一下？", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "清单好像有点小毛病，请帮忙看看怎么弄。", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "这段内容感觉差了点意思，能不能帮我调一下？", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "这里有点问题，谁能来接一下？", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "这份材料麻烦谁来跟进处理一下。", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "发表年份尝起来是什么味道？", "ambig-nonsense"),
    ("abstain:ambiguous-or-oos", "请核查。附件里提到了去年秋天。", "ambig-fragment"),
    ("abstain:ambiguous-or-oos", "帮我看看昨天那个事儿。", "ambig-vague"),
    ("abstain:ambiguous-or-oos", "这玩意儿不太对，谁帮我收拾一下？", "ambig-vague"),
    # Simultaneous conflicting multi-step requests
    ("abstain:ambiguous-or-oos", "请核实来源，同时起草最终文稿。", "ambig-simul"),
    ("abstain:ambiguous-or-oos", "请一边搜集新论文，一边同时把最终报告写完。", "ambig-simul"),
    ("abstain:ambiguous-or-oos", "请同时检索新文献并完成全文润色定稿。", "ambig-simul"),
    ("abstain:ambiguous-or-oos", "请一边核对发表年份，一边同时撰写对外简报。", "ambig-simul"),
    ("abstain:ambiguous-or-oos", "把补找论文和起草最终报告一起并行完成吧。", "ambig-simul"),
    ("abstain:ambiguous-or-oos", "请同时做证据核验和报告定稿，两边一起推进。", "ambig-simul"),
    ("abstain:ambiguous-or-oos", "一边补找缺的文献，一边同时把汇报稿定稿交出来。", "ambig-simul"),
    ("abstain:ambiguous-or-oos", "请并行执行文献检索和最终简报撰写。", "ambig-simul"),
    # Out-of-scope (calendar / meeting room / booking / weather / code deploy / reimbursement / HR / food)
    ("abstain:ambiguous-or-oos", "请帮我把明天下午两点的周会改到周四，并发个日历邀请。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "帮我订一间周五上午的会议室，通知全组来开会。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "核对一下明天下午三点的会议时间安排。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "帮我预约下周一早上的二楼小会议室，把大家都拉进去。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "请替我取消周四的日程提醒，改约到下周二。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "帮我发一封团队聚餐通知，统计大家周五晚上有没有空。", "oos-admin"),
    ("abstain:ambiguous-or-oos", "帮我查一下明天北京的天气预报，顺便提醒我带伞。", "oos-life"),
    ("abstain:ambiguous-or-oos", "请帮我提交一下上个月差旅费的报销审批单。", "oos-admin"),
    ("abstain:ambiguous-or-oos", "帮我订一张明天去上海的高铁票和酒店房间。", "oos-life"),
    ("abstain:ambiguous-or-oos", "请帮我重启一下测试环境的数据库服务器。", "oos-ops"),
    ("abstain:ambiguous-or-oos", "帮我给打印机换一下墨盒或者联系行政报修。", "oos-admin"),
    ("abstain:ambiguous-or-oos", "帮我点两杯美式咖啡，半小时后送到工位。", "oos-life"),
    ("abstain:ambiguous-or-oos", "请把周二的例会改期到周三，更新一下大家的日历。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "帮我安排一下候选人的面试时间并发送会议链接。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "请帮我把这份报销发票扫描上传到财务系统。", "oos-admin"),
    ("abstain:ambiguous-or-oos", "帮我预约明天下午四点的投影仪和大会议室。", "oos-cal"),
    ("abstain:ambiguous-or-oos", "请帮我查一下快递到哪儿了，顺便改一下收货地址。", "oos-life"),
    ("abstain:ambiguous-or-oos", "帮我给实习生开通一下公司门禁卡权限。", "oos-admin"),
]


def load_eval_prompts(repo_root: Path) -> Dict[str, List[str]]:
    """Extract all 41 evaluation prompts from the frozen JS fixtures to audit zero leakage."""
    spike = repo_root / "spikes" / "issue-43-history-references"
    prompt_re = re.compile(r"prompt:\s*'([^']+)'")
    task_re = re.compile(r"export const task\s*=\s*'([^']+)'")

    orig_text = (spike / "routing-fixture.mjs").read_text(encoding="utf-8")
    fix_text = (spike / "fixture.mjs").read_text(encoding="utf-8")
    held_text = (spike / "issue44-heldout.mjs").read_text(encoding="utf-8")
    blind_text = (spike / "issue44-blind-v3.mjs").read_text(encoding="utf-8")

    return {
        "original": task_re.findall(fix_text) + prompt_re.findall(orig_text),
        "heldout": prompt_re.findall(held_text),
        "blind_v3": prompt_re.findall(blind_text),
    }


def audit_zero_leakage(repo_root: Path, max_bigram_jaccard: float = 0.50) -> Dict[str, object]:
    """Assert ZERO exact overlap and check bigram Jaccard similarity against all 41 eval prompts."""
    eval_sets = load_eval_prompts(repo_root)
    all_eval: List[Tuple[str, str, set]] = []
    for split, prompts in eval_sets.items():
        for p in prompts:
            bg = {g for g in extract_ngrams(p) if len(g) == 2}
            all_eval.append((split, normalize_text(p), bg))

    exact_hits = []
    high_sim = []
    max_j = 0.0
    for idx, (label, text, _) in enumerate(RAW_SAMPLES):
        nt = normalize_text(text)
        tbg = {g for g in extract_ngrams(nt) if len(g) == 2}
        for split, ep, ebg in all_eval:
            if nt == ep:
                exact_hits.append((idx, split, text))
            union = tbg | ebg
            j = (len(tbg & ebg) / len(union)) if union else 0.0
            if j > max_j:
                max_j = j
            if j > max_bigram_jaccard:
                high_sim.append((round(j, 4), split, text, ep))

    if exact_hits:
        raise AssertionError(f"DATA LEAKAGE! Exact overlap with eval prompts: {exact_hits}")
    if high_sim:
        raise AssertionError(f"NEAR-DUPLICATE LEAKAGE (Jaccard>{max_bigram_jaccard}): {high_sim[:5]}")

    counts = {c: 0 for c in CLASSES}
    for label, _, _ in RAW_SAMPLES:
        counts[label] += 1
    return {
        "trainTotal": len(RAW_SAMPLES),
        "classCounts": counts,
        "evalCounts": {k: len(v) for k, v in eval_sets.items()},
        "exactOverlap": 0,
        "maxBigramJaccardToAnyEval": round(max_j, 4),
    }


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    report = audit_zero_leakage(root)
    print("LEAKAGE AUDIT PASS:", report)
