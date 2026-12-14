import { z } from 'zod';
import { progressRoutingConfigSchema } from './routing-progress.js';

const channelSchema = z.strictObject({
  terms: z.array(z.string().min(1)).max(2048),
  idf: z.array(z.number().finite().nonnegative()).max(2048),
}).refine(c => c.terms.length === c.idf.length, 'Channel terms and idf lengths must match');

const encoderSchema = z.strictObject({
  inDim: z.number().int().positive(),
  hiddenDim: z.number().int().positive().max(512),
  embDim: z.number().int().positive().max(256),
  w1: z.array(z.array(z.number().finite())),
  b1: z.array(z.number().finite()),
  ln1Weight: z.array(z.number().finite()),
  ln1Bias: z.array(z.number().finite()),
  ln1Eps: z.number().positive(),
  w2: z.array(z.array(z.number().finite())),
  b2: z.array(z.number().finite()),
  prototypes: z.array(z.array(z.number().finite())),
  logitScale: z.number().finite().positive(),
  logitBias: z.array(z.number().finite()),
});

const submodelSchema = z.strictObject({
  classes: z.array(z.string().min(1)).min(2).max(32),
  channels: z.strictObject({
    active: channelSchema,
    bg: channelSchema,
    global: channelSchema,
  }),
  encoder: encoderSchema,
  calibration: z.strictObject({
    temperature: z.number().finite().positive(),
    minConfidence: z.number().min(0).max(1),
    minMargin: z.number().min(0).max(1),
  }),
});

const weightsQuadSchema = z.strictObject({
  relevance: z.number().min(0).max(1),
  phase: z.number().min(0).max(1),
  quality: z.number().min(0).max(1),
  cost: z.number().min(0).max(1),
});

export const trainedRouterModelV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  modelId: z.string().min(1).max(128),
  classes: z.array(z.string().min(1)).min(2).max(32),
  pragmaticFeatures: z.array(z.string().min(1)).length(12),
  channels: z.strictObject({
    active: channelSchema,
    bg: channelSchema,
    global: channelSchema,
  }),
  encoder: encoderSchema,
  calibration: z.strictObject({
    temperature: z.number().finite().positive(),
    minStepConfidence: z.number().min(0).max(1),
    minProbMargin: z.number().min(0).max(1),
  }),
  stage2Weights: weightsQuadSchema.optional(),
  provenance: z.record(z.string(), z.unknown()).optional(),
}).refine(model => {
  const { active, bg, global: g } = model.channels;
  const expectedIn = active.terms.length + bg.terms.length + g.terms.length + model.pragmaticFeatures.length;
  const e = model.encoder;
  return (
    e.inDim === expectedIn &&
    e.w1.length === e.hiddenDim && e.b1.length === e.hiddenDim &&
    e.ln1Weight.length === e.hiddenDim && e.ln1Bias.length === e.hiddenDim &&
    e.w2.length === e.embDim && e.b2.length === e.embDim &&
    e.prototypes.length === model.classes.length && e.logitBias.length === model.classes.length &&
    e.w1.every(row => row.length === e.inDim) &&
    e.w2.every(row => row.length === e.hiddenDim) &&
    e.prototypes.every(row => row.length === e.embDim)
  );
}, 'Trained router v1 weight tensor dimensions are inconsistent');

function validateSubmodel(sub: z.output<typeof submodelSchema>, pragLen: number): boolean {
  const { active, bg, global: g } = sub.channels;
  const expectedIn = active.terms.length + bg.terms.length + g.terms.length + pragLen;
  const e = sub.encoder;
  return (
    e.inDim === expectedIn &&
    e.w1.length === e.hiddenDim && e.b1.length === e.hiddenDim &&
    e.ln1Weight.length === e.hiddenDim && e.ln1Bias.length === e.hiddenDim &&
    e.w2.length === e.embDim && e.b2.length === e.embDim &&
    e.prototypes.length === sub.classes.length && e.logitBias.length === sub.classes.length &&
    e.w1.every(row => row.length === e.inDim) &&
    e.w2.every(row => row.length === e.hiddenDim) &&
    e.prototypes.every(row => row.length === e.embDim)
  );
}

export const trainedRouterModelV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  modelId: z.string().min(1).max(128),
  pragmaticFeatures: z.array(z.string().min(1)).length(16),
  pragmaticGate: submodelSchema,
  inDomainStepNet: submodelSchema,
  inductiveMatcher: z.strictObject({
    w1: z.number().min(0).max(1),
    w2: z.number().min(0).max(1),
    w3: z.number().min(0).max(1),
    oosThreshold: z.number().min(0).max(1),
    minMargin: z.number().min(0).max(1),
  }),
  stage3Scoring: z.strictObject({
    coldWeights: weightsQuadSchema,
    warmWeights: weightsQuadSchema,
    shrinkageSamples: z.number().positive(),
  }),
  stage4Progress: z.strictObject({
    weights: progressRoutingConfigSchema.shape.weights,
    minEdgeScore: z.number().min(0).max(1),
    trainAcc: z.number().optional(),
  }).optional(),
  provenance: z.record(z.string(), z.unknown()).optional(),
}).refine(model =>
  validateSubmodel(model.pragmaticGate, model.pragmaticFeatures.length) &&
  validateSubmodel(model.inDomainStepNet, model.pragmaticFeatures.length),
'Trained router v2 weight tensor dimensions are inconsistent');

export const trainedRouterModelSchema = z.union([trainedRouterModelV1Schema, trainedRouterModelV2Schema]);
export type TrainedRouterModelV1 = z.output<typeof trainedRouterModelV1Schema>;
export type TrainedRouterModelV2 = z.output<typeof trainedRouterModelV2Schema>;
export type TrainedRouterModel = z.output<typeof trainedRouterModelSchema>;

// ==================== Universal Discourse Parser (v1 & v2) ====================
const PUNCT_CAPTURE_RE = /([,，。;；!！?？\n]+)/u;
const CJK_OR_ALNUM_RE = /[\u4e00-\u9fff0-9a-z]+/gu;
const ALNUM_TOKEN_RE_V1 = /^[a-z0-9_-]{2,16}$/u;
const ALNUM_TOKEN_RE_V2 = /^[a-z0-9_-]{2,24}$/u;

const normalizeText = (text: string) => text.normalize('NFKC').toLowerCase().trim();

// v1 regexes (exact 1:1 mirror of discourse_features.py)
const V1_SEQ_RE = /(?=(?:然后|随后|接着|之后再|下一轮再|下一步再|后面再|最后再|然后再|而是|最后(?=[写整汇交发生成编定做])|之后(?=[再写整交发核查审])|\bthen\b|\bafterwards\b|\bfinally\b))/u;
const V1_FIRST_ZAI_RE = /^(.*?(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])).+?)(再(?=[把请让写查审补找核对辨整交发转编]))/u;
const V1_WAIT_RE = /(?:等我|等一下|等大家|等和|等跟|先等等|先暂停|暂停一下|暂缓|还没定|还没决定|还没想好|尚未决定|尚未确定|还没拍板|未定|待确认|待定|先别开始|先别动|先别开工|先不动|暂不开工|别急着|别急|先搁置|确认后再|确认了再|商量完再|碰一下|拍板前|确定之前|确定方向之前|确定后再|等等再)/u;
const V1_NEG_RE = /(?:不要|不必|不用|不需要|无需|暂不|先不|先别|别再|请勿|别去|不是让你|别急着|不用再|无需再|切勿|莫要)|(?:^|请|\s)别/u;
const V1_IMP_RE = /(?:请把|请直接|请帮|请给|请先|请再|请用|请将|请核|请查|请找|请补|请写|请整理|请复核|请转|请发|请搜|请检索|请核对|请核实|麻烦|帮我|帮忙|把它们|把这|把那|把结论|把材料|把清单|把引文|把出处|把来源|立刻去|马上去|现在就|直接整理|直接写|开始核|开始查|开始写|开始找|去核|去查|去找|去补)/u;
const V1_COMP_RE = /(?:已经.{0,12}(?:好了|完了|完毕|完成|找齐|凑齐|齐了|定稿了|无误|结束了|通过了|确认好了|核实好了|核对好了)|都已经.{0,10}(?:好|完|齐|清|准|定|无误|结束|通过|成)|刚刚已经.{0,8}(?:好|完|定|确认)|都.{0,4}(?:好了|完了|齐了|定稿了|核实了|核对了|确认了|完成了)|已(?:确认完毕|核实完毕|核对完毕|核验无误|复核完毕|全部找齐|找齐|凑齐|定稿)|照抄即可|直接沿用|不用重)/u;
const V1_DEF_RE = /(?:^(?:然后|随后|接着|最后|之后|下一轮|下一步|后面再|后续|再之后|再(?=[把请让写查审补找核对辨整交发转编])|等.{0,10}(?:后|结束|完成))|(?:放到|留到|排在)(?:下一轮|下一步|后面|之后)|供.{1,8}使用|\b(?:then|finally|afterwards)\b)/u;
const V1_FIRST_RE = /(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])|第一步|本轮先|这一步|当前先|现在立刻|现在可以开始|接下来|\bfirst\b)/u;
const V1_PRE_RE = /^.{1,10}(?:前|之前)$/u;
const V1_CHOICE_RE = /(?:还是|要不要|该不该|是否要|谁能|怎么办|哪个合适|弄一下|处理一下)/u;
const V1_SIM_RE = /(?:同时|一边.{1,18}一边|并行|一起(?:做|开始|执行|完成|推进))/u;
const V1_GAP_RE = /(?:还差|只剩|只有|缺[少了]?|不足|凑不够|不够|补[足齐上找]|再找|再补|再[淘捞添补]).{0,10}[一二两三四五六七八九十\d]|[一二两三四五六七八九十\d].{0,4}(?:篇|条|份|个).{0,12}(?:还差|只剩|只有|补|再找|凑齐|缺)/u;
const V1_VAGUE_RE = /(?:处理一下|弄一下|看一下|搞一下|改一下|帮我看|不太对|怪怪的|有问题)/u;

// v2 regexes (exact 1:1 mirror of discourse_v2.py)
const V2_SEQ_RE = /(?=(?:然后|随后|接着|之后再|下一轮再|下一步再|后面再|最后再|然后再|而是|通过之后再|最后(?=[写整汇交发生成编定做])|之后(?=[再写整交发核查审执])|\bthen\b|\bafterwards\b|\bfinally\b))/u;
const V2_FIRST_ZAI_RE = /^(.*?(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])).+?)(再(?=[把请让写查审补找核对辨整交发转编跑发执]))/u;
const V2_WAIT_RE = /(?:等我|等一下|等大家|等和|等跟|先等等|等等等|先暂停|暂停一下|暂缓|先放着|放着|还没定|还没决定|还没想好|尚未决定|尚未确定|还没拍板|还没看完|还没看呢|还没看|未定|待确认|待定|先别开始|先别动|先别开工|先不动|暂不开工|别急着|别急|先搁置|有点犹豫|还在犹豫|确认后再|确认了再|商量完再|碰一下|拍板前|确定之前|确定方向之前|确定后再|等等再|回复确认之前|等我发话|等我通知|过完再说|看完再说|别开跑|别启动|先不要启动|先暂停不要|\bhold\s+on\b|\bwait\s+a\s+(?:sec|moment|minute)\b|\bdo\s+not\s+start\b|\bpause\b)/u;
const V2_DNEG_RE = /(?:不是不|并非不|并不是不|并非无需|不是不用|并非不必)/u;
const V2_NEG_RE = /(?:不要|不必|不用|不需要|无需|暂不|先不|先别|别再|请勿|别去|不是让你|并非还要|别急着|不用再|无需再|切勿|莫要)|(?:^|请|\s)别/u;
const V2_PURE_ACK_RE = /^(?:好的|好滴|好哒|好嘞|收到|收到啦|嗯嗯|嗯|明白|明白了|知道了|了解|了解了|谢谢|谢谢大家|多谢|感谢|辛苦|辛苦了|辛苦啦|辛苦安排|今天.{0,4}辛苦了|没问题|明天见|拜拜|哈哈|可以|行|行的|ok|okay|got\s+it|thanks|thank\s+you|thx|noted|sounds\s+good|cheers|everyone|all|大家|了|啦|呀|啊|哦|喔|哈|！|!|，|,|。|\.|~|\s)+$/u;
const V2_ASIDE_RE = /(?:顺便问一句|随口一提|顺便聊|题外话|扯句题外话)/u;
const V2_IMP_RE = /(?:请把|请直接|请帮|请给|请先|请再|请用|请将|请核|请查|请找|请补|请写|请整理|请复核|请转|请发|请搜|请检索|请核对|请核实|请盘点|请替|请执行|请审|麻烦|帮我|帮忙|把它们|把这|把那|把结论|把材料|把清单|把引文|把出处|把来源|把这个|把目前|把刚才|把核心|赶紧|立刻|马上|现在就|直接整理|直接写|直接出|开始核|开始查|开始写|开始找|去核|去查|去找|去补|去修|翻出来|翻开|修好|修一下|修干净|排查一下|跑一遍|跑通|补一组|整理成|编写成|润色成|汇总成|\bdouble\s+check\b|\bplease\b|\brelay\b|\bfix\b|\breview\b)/u;
const V2_COMP_RE = /(?:已经.{0,14}(?:好了|完了|完毕|完成|找齐|凑齐|齐了|定稿了|无误|结束了|通过了|确认好了|核实好了|核对好了|发完了|修完了|排好了|安排好了|订好了|过完了|锁定了)|都已经.{0,12}(?:好|完|齐|清|准|定|无误|结束|通过|成|核实过|核对过|确认过)|刚刚已经.{0,8}(?:好|完|定|确认)|都.{0,6}(?:好了|完了|齐了|定稿了|核实了|核对了|确认了|完成了|没毛病了|没问题了|verified了|verified\s*了)|已(?:确认完毕|核实完毕|核对完毕|核验无误|复核完毕|全部找齐|全部通过|找齐|凑齐|定稿)|照抄即可|直接沿用|不用重|确认无误|都已经核实过)/u;
const V2_BG_NARR_RE = /(?:^(?:昨天|上周|前天|刚才|刚刚|这一周|我看|我粗略|为了赶上|不过我就是|毕竟|特别是).+|^.{0,8}(?:刚刚把|刚才说|刚刚发进|提了几个|整体进度比))/u;
const V2_DEF_RE = /(?:^(?:然后|随后|接着|最后|之后|通过之后|下一轮|下一步|后面再|后续|再之后|再(?=[把请让写查审补找核对辨整交发转编跑执])|等.{0,10}(?:后|结束|完成))|(?:放到|留到|排在)(?:下一轮|下一步|后面|之后)|供.{1,8}使用|\b(?:then|finally|afterwards)\b)/u;
const V2_FIRST_RE = /(?:首先|(?<![优事率抢])先(?![前后行天导生进别不])|第一步|本轮先|这一步|当前先|现在立刻|现在可以开始|现在请|现在直接|接下来|而是先|\bfirst\b)/u;
const V2_CHOICE_RE = /(?:还是|要不要|该不该|是否要|谁能|怎么办|哪个合适|弄一下|处理一下|优化一下)/u;
const V2_SIM_RE = /(?:同时|同步把|一边.{1,20}一边|并行|一起(?:做|开始|执行|完成|推进))/u;
const V2_GAP_RE = /(?:还差|只剩|只剩下|只有|缺[少了]?|不足|凑不够|不够数|不够|补[足齐上找]|再找|再补|再[淘捞添补]|重捞).{0,10}[一二两三四五六七八九十\d]|[一二两三四五六七八九十\d].{0,4}(?:篇|条|份|个).{0,14}(?:还差|只剩|只有|补|再找|凑齐|缺|不够)/u;
const V2_VAGUE_RE = /(?:处理一下|弄一下|看一下|搞一下|改一下|优化一下|帮我看|不太对|不太舒服|怪怪的|有问题)/u;

function splitClausesGeneric(text: string, seqRe: RegExp, firstZaiRe: RegExp) {
  const norm = normalizeText(text);
  if (!norm) return [];
  const parts = norm.split(PUNCT_CAPTURE_RE);
  const rawChunks: Array<{ chunk: string; isQuestion: boolean }> = [];
  for (let i = 0; i < parts.length; i += 2) {
    const chunk = (parts[i] ?? '').trim();
    const punct = parts[i + 1] ?? '';
    const isQuestion = punct.includes('?') || punct.includes('？');
    if (chunk) rawChunks.push({ chunk, isQuestion });
  }
  const clauses: Array<{ text: string; isQuestion: boolean }> = [];
  for (const { chunk, isQuestion } of rawChunks) {
    const sub = chunk.split(seqRe).map(s => s.trim()).filter(Boolean);
    const expanded: string[] = [];
    for (const s of sub) {
      const m = firstZaiRe.exec(s);
      if (m?.[1]) {
        const left = m[1].trim();
        const right = s.slice(m[1].length).trim();
        if (left) expanded.push(left);
        if (right) expanded.push(right);
      } else expanded.push(s);
    }
    for (let idx = 0; idx < expanded.length; idx++) {
      clauses.push({ text: expanded[idx] ?? '', isQuestion: isQuestion && idx === expanded.length - 1 });
    }
  }
  return clauses;
}

function extractNgrams(text: string, v2: boolean): string[] {
  const spans = normalizeText(text).match(CJK_OR_ALNUM_RE) ?? [];
  const tokRe = v2 ? ALNUM_TOKEN_RE_V2 : ALNUM_TOKEN_RE_V1;
  const grams: string[] = [];
  for (const sp of spans) {
    const n = sp.length;
    for (let i = 0; i < n; i++) {
      const ch = sp[i] ?? '';
      if (ch >= '\u4e00' && ch <= '\u9fff') grams.push(ch);
    }
    for (let i = 0; i < n - 1; i++) grams.push(sp.slice(i, i + 2));
    for (let i = 0; i < n - 2; i++) grams.push(sp.slice(i, i + 3));
    if (tokRe.test(sp)) grams.push(`tok:${sp}`);
  }
  return grams;
}

export function extractDiscourseChannels(text: string) {
  const norm = normalizeText(text);
  const raw = splitClausesGeneric(norm, V1_SEQ_RE, V1_FIRST_ZAI_RE);
  const infos = raw.map(({ text: c, isQuestion }) => {
    const isWait = V1_WAIT_RE.test(c);
    const isNegated = V1_NEG_RE.test(c);
    const isImp = V1_IMP_RE.test(c);
    const isCompleted = V1_COMP_RE.test(c) && !isImp;
    const isPreFrame = V1_PRE_RE.test(c) && !isImp && !isWait;
    const isChoiceQ = V1_CHOICE_RE.test(c);
    const isSimultaneous = V1_SIM_RE.test(c);
    const isExplicitFirst = V1_FIRST_RE.test(c) && !isNegated && !isWait && !isChoiceQ;
    const isDeferred = V1_DEF_RE.test(c) && !isExplicitFirst;
    return { text: c, isWait, isNegated, isCompleted, isDeferred, isPreFrame, isExplicitFirst, isChoiceQ, isQuestion, isSimultaneous };
  });
  const activeTf = new Map<string, number>();
  const bgTf = new Map<string, number>();
  const globalTf = new Map<string, number>();
  const hasWait = infos.some(c => c.isWait);
  const hasNeg = infos.some(c => c.isNegated);
  const hasComp = infos.some(c => c.isCompleted);
  const hasDef = infos.some(c => c.isDeferred);
  const hasFirst = infos.some(c => c.isExplicitFirst);
  const hasChoice = infos.some(c => c.isChoiceQ);
  const hasQ = infos.some(c => c.isQuestion);
  const hasSim = infos.some(c => c.isSimultaneous);
  const hasGap = V1_GAP_RE.test(norm);
  const hasVague = V1_VAGUE_RE.test(norm) && norm.length <= 32;
  const addGrams = (target: Map<string, number>, clauseText: string, weight: number) => {
    if (weight <= 0) return;
    for (const g of extractNgrams(clauseText, false)) target.set(g, (target.get(g) ?? 0) + weight);
  };
  let activeCount = 0, seenComp = false, hasActiveAfterComp = false;
  for (const c of infos) {
    addGrams(globalTf, c.text, 1.0);
    const isBg = c.isWait || c.isNegated || c.isCompleted || c.isDeferred || c.isPreFrame;
    if (c.isCompleted) seenComp = true;
    if (hasWait) {
      addGrams(bgTf, c.text, c.isWait ? 1.2 : 0.9);
      if (!isBg && !c.isChoiceQ) addGrams(activeTf, c.text, 0.25);
    } else if (isBg) addGrams(bgTf, c.text, 1.0);
    else if (c.isQuestion && c.isChoiceQ) { addGrams(bgTf, c.text, 0.9); addGrams(activeTf, c.text, 0.4); }
    else if (c.isQuestion && infos.some(o => !o.isQuestion && !(o.isWait || o.isNegated || o.isCompleted || o.isDeferred || o.isPreFrame))) {
      addGrams(activeTf, c.text, 0.75); addGrams(bgTf, c.text, 0.35); activeCount += 1;
    } else {
      addGrams(activeTf, c.text, c.isExplicitFirst ? 1.5 : hasFirst ? 0.55 : 1.0);
      activeCount += 1;
      if (seenComp) hasActiveAfterComp = true;
    }
  }
  const activeRatio = infos.length ? activeCount / infos.length : 0.0;
  const pragmatic = [
    hasWait ? 1 : 0, hasNeg ? 1 : 0, hasComp ? 1 : 0, hasActiveAfterComp ? 1 : 0,
    hasDef ? 1 : 0, hasFirst ? 1 : 0, hasChoice ? 1 : 0, hasQ ? 1 : 0,
    hasSim ? 1 : 0, hasGap ? 1 : 0, hasVague ? 1 : 0, Number(activeRatio.toFixed(6)),
  ];
  return { activeTf, bgTf, globalTf, pragmatic };
}

export function extractDiscourseChannelsV2(text: string) {
  const norm = normalizeText(text);
  const raw = splitClausesGeneric(norm, V2_SEQ_RE, V2_FIRST_ZAI_RE);
  const infos = raw.map(({ text: c, isQuestion }) => {
    const isWait = V2_WAIT_RE.test(c);
    const isDoubleNeg = V2_DNEG_RE.test(c);
    const isNegated = V2_NEG_RE.test(c) && !isDoubleNeg;
    const isImp = V2_IMP_RE.test(c);
    const isCompleted = V2_COMP_RE.test(c) && !isImp;
    const isAside = V2_ASIDE_RE.test(c);
    const isBgNarr = V2_BG_NARR_RE.test(c) && !isImp && !isWait;
    const isPreFrame = V1_PRE_RE.test(c) && !isImp && !isWait;
    const isChoiceQ = V2_CHOICE_RE.test(c);
    const isSimultaneous = V2_SIM_RE.test(c);
    const isExplicitFirst = V2_FIRST_RE.test(c) && !isNegated && !isWait && !isChoiceQ;
    const isDeferred = V2_DEF_RE.test(c) && !isExplicitFirst;
    return { text: c, isWait, isNegated, isDoubleNeg, isCompleted, isBgNarr, isAside, isDeferred, isPreFrame, isExplicitFirst, isImp, isChoiceQ, isQuestion, isSimultaneous };
  });

  const activeTf = new Map<string, number>();
  const bgTf = new Map<string, number>();
  const globalTf = new Map<string, number>();
  const activeParts: string[] = [];

  const isPureAck = V2_PURE_ACK_RE.test(norm);
  const hasWait = infos.some(c => c.isWait);
  const hasNeg = infos.some(c => c.isNegated);
  const hasDneg = infos.some(c => c.isDoubleNeg);
  const hasComp = infos.some(c => c.isCompleted);
  const hasDef = infos.some(c => c.isDeferred);
  const hasFirst = infos.some(c => c.isExplicitFirst);
  const hasChoice = infos.some(c => c.isChoiceQ);
  const hasQ = infos.some(c => c.isQuestion);
  const hasSim = infos.some(c => c.isSimultaneous);
  const hasAside = infos.some(c => c.isAside);
  const hasImp = infos.some(c => c.isImp && !c.isNegated && !c.isWait && !c.isDeferred);
  const hasGap = V2_GAP_RE.test(norm);
  const hasVague = V2_VAGUE_RE.test(norm) && norm.length <= 34;

  const addGrams = (target: Map<string, number>, clauseText: string, weight: number) => {
    if (weight <= 0) return;
    for (const g of extractNgrams(clauseText, true)) target.set(g, (target.get(g) ?? 0) + weight);
  };

  let activeCount = 0, seenComp = false, hasActiveAfterComp = false;
  const hasNonQActive = infos.some(o =>
    !o.isQuestion && !(o.isWait || o.isNegated || o.isCompleted || o.isDeferred || o.isPreFrame || o.isBgNarr || o.isAside));

  for (const c of infos) {
    addGrams(globalTf, c.text, 1.0);
    const isBg = c.isWait || c.isNegated || c.isCompleted || c.isDeferred || c.isPreFrame || c.isBgNarr || c.isAside;
    if (c.isCompleted) seenComp = true;

    if (hasWait || isPureAck) {
      addGrams(bgTf, c.text, c.isWait ? 1.2 : 0.9);
      if (!isBg && !c.isChoiceQ && !isPureAck) addGrams(activeTf, c.text, 0.25);
    } else if (isBg) {
      addGrams(bgTf, c.text, 1.0);
    } else if (c.isQuestion && c.isChoiceQ) {
      addGrams(bgTf, c.text, 0.9);
      addGrams(activeTf, c.text, 0.4);
      activeParts.push(c.text);
    } else if (c.isQuestion && hasNonQActive) {
      addGrams(activeTf, c.text, 0.75);
      addGrams(bgTf, c.text, 0.35);
      activeParts.push(c.text);
      activeCount += 1;
    } else {
      const w = c.isExplicitFirst ? 1.6 : c.isImp ? (hasFirst ? 0.9 : 1.4) : (hasFirst || hasImp ? 0.5 : 1.0);
      addGrams(activeTf, c.text, w);
      activeParts.push(c.text);
      activeCount += 1;
      if (seenComp) hasActiveAfterComp = true;
    }
  }
  const activeRatio = infos.length ? activeCount / infos.length : 0.0;
  const pragmatic = [
    hasWait ? 1 : 0, hasNeg ? 1 : 0, hasDneg ? 1 : 0, hasComp ? 1 : 0,
    hasActiveAfterComp ? 1 : 0, hasDef ? 1 : 0, hasFirst ? 1 : 0, hasChoice ? 1 : 0,
    hasQ ? 1 : 0, hasSim ? 1 : 0, hasGap ? 1 : 0, hasVague ? 1 : 0,
    isPureAck ? 1 : 0, hasAside ? 1 : 0, hasImp ? 1 : 0, Number(activeRatio.toFixed(6)),
  ];
  const activeText = activeParts.length ? activeParts.join('，') : norm;
  return { activeTf, bgTf, globalTf, pragmatic, activeText };
}

// ==================== Math & Submodel Forward Pass ====================
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
  return sign * y;
}
const INV_SQRT2 = 1 / Math.SQRT2;
const gelu = (x: number) => 0.5 * x * (1 + erf(x * INV_SQRT2));

type ChannelSet = { active: z.output<typeof channelSchema>; bg: z.output<typeof channelSchema>; global: z.output<typeof channelSchema> };
type VocabCache = { active: Map<string, number>; bg: Map<string, number>; global: Map<string, number> };
const vocabCache = new WeakMap<ChannelSet, VocabCache>();

function getVocabMaps(channels: ChannelSet): VocabCache {
  let cached = vocabCache.get(channels);
  if (!cached) {
    cached = {
      active: new Map(channels.active.terms.map((t, i) => [t, i])),
      bg: new Map(channels.bg.terms.map((t, i) => [t, i])),
      global: new Map(channels.global.terms.map((t, i) => [t, i])),
    };
    vocabCache.set(channels, cached);
  }
  return cached;
}

function fillChannel(out: Float64Array, offset: number, tf: Map<string, number>, vocab: Map<string, number>, idf: readonly number[]): number {
  const size = idf.length;
  let normSq = 0;
  for (const [term, rawW] of tf) {
    const idx = vocab.get(term);
    if (idx !== undefined && rawW > 0) {
      const val = (1 + Math.log(rawW)) * (idf[idx] ?? 0);
      out[offset + idx] = val;
      normSq += val * val;
    }
  }
  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < size; i++) out[offset + i] = (out[offset + i] ?? 0) * inv;
  }
  return offset + size;
}

function forwardSubmodel(
  classes: readonly string[],
  channels: ChannelSet,
  enc: z.output<typeof encoderSchema>,
  temperature: number,
  activeTf: Map<string, number>,
  bgTf: Map<string, number>,
  globalTf: Map<string, number>,
  pragmatic: readonly number[],
) {
  const maps = getVocabMaps(channels);
  const x = new Float64Array(enc.inDim);
  let off = fillChannel(x, 0, activeTf, maps.active, channels.active.idf);
  off = fillChannel(x, off, bgTf, maps.bg, channels.bg.idf);
  off = fillChannel(x, off, globalTf, maps.global, channels.global.idf);
  for (let i = 0; i < pragmatic.length; i++) x[off + i] = pragmatic[i] ?? 0;

  const h1 = new Float64Array(enc.hiddenDim);
  let mean = 0;
  for (let i = 0; i < enc.hiddenDim; i++) {
    const row = enc.w1[i] ?? [];
    let sum = enc.b1[i] ?? 0;
    for (let j = 0; j < enc.inDim; j++) {
      const xj = x[j] ?? 0;
      if (xj !== 0) sum += (row[j] ?? 0) * xj;
    }
    const g = gelu(sum);
    h1[i] = g;
    mean += g;
  }
  mean /= enc.hiddenDim;
  let variance = 0;
  for (let i = 0; i < enc.hiddenDim; i++) {
    const d = (h1[i] ?? 0) - mean;
    variance += d * d;
  }
  variance /= enc.hiddenDim;
  const invStd = 1 / Math.sqrt(variance + enc.ln1Eps);
  for (let i = 0; i < enc.hiddenDim; i++)
    h1[i] = ((h1[i] ?? 0) - mean) * invStd * (enc.ln1Weight[i] ?? 1) + (enc.ln1Bias[i] ?? 0);

  const emb = new Float64Array(enc.embDim);
  let embNormSq = 0;
  for (let i = 0; i < enc.embDim; i++) {
    const row = enc.w2[i] ?? [];
    let sum = enc.b2[i] ?? 0;
    for (let j = 0; j < enc.hiddenDim; j++) sum += (row[j] ?? 0) * (h1[j] ?? 0);
    emb[i] = sum;
    embNormSq += sum * sum;
  }
  const invEmbNorm = 1 / Math.max(Math.sqrt(embNormSq), 1e-8);
  for (let i = 0; i < enc.embDim; i++) emb[i] = (emb[i] ?? 0) * invEmbNorm;

  const logits: number[] = [];
  const scaled: number[] = [];
  let maxScaled = -Infinity;
  for (let k = 0; k < classes.length; k++) {
    const proto = enc.prototypes[k] ?? [];
    let dot = 0;
    for (let i = 0; i < enc.embDim; i++) dot += (emb[i] ?? 0) * (proto[i] ?? 0);
    const lg = enc.logitScale * dot + (enc.logitBias[k] ?? 0);
    logits.push(Number(lg.toFixed(6)));
    const sc = lg / temperature;
    scaled.push(sc);
    if (sc > maxScaled) maxScaled = sc;
  }
  const exps = scaled.map(v => Math.exp(v - maxScaled));
  const sumExp = exps.reduce((a, b) => a + b, 0);
  const probs = exps.map(v => v / sumExp);
  const ranked = classes.map((cls, i) => ({ cls, prob: probs[i] ?? 0 })).sort((a, b) => b.prob - a.prob);
  const top1 = ranked[0] ?? { cls: 'out-of-scope', prob: 0 };
  const top2 = ranked[1] ?? { cls: 'out-of-scope', prob: 0 };
  return {
    top1,
    top2,
    confidence: Number(top1.prob.toFixed(6)),
    margin: Number((top1.prob - top2.prob).toFixed(6)),
    probabilities: Object.fromEntries(classes.map((cls, i) => [cls, Number((probs[i] ?? 0).toFixed(6))])),
    logits,
  };
}

// ==================== Zero-Shot Inductive Bi-Encoder (Stage 2B) ====================
export type StepDescriptor = {
  id: string;
  name?: string;
  description?: string;
  primaryRole: string;
  phrases: readonly string[];
  required: readonly string[];
};

function splitScaleCounts(text: string) {
  const grams = extractNgrams(text, true);
  const g1 = new Map<string, number>();
  const g2 = new Map<string, number>();
  const g3 = new Map<string, number>();
  for (const g of grams) {
    if (g.length === 1) g1.set(g, (g1.get(g) ?? 0) + 1);
    else if (g.length === 2 && !g.startsWith('tok:')) g2.set(g, (g2.get(g) ?? 0) + 1);
    else g3.set(g, (g3.get(g) ?? 0) + 1);
  }
  return { g1, g2, g3 };
}

function cosMap(a: Map<string, number>, b: Map<string, number>): number {
  if (!a.size || !b.size) return 0;
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of a) { na += v * v; const bv = b.get(k); if (bv !== undefined) dot += v * bv; }
  for (const v of b.values()) nb += v * v;
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

function predictInductiveStep(model: TrainedRouterModelV2, activeText: string, steps: readonly StepDescriptor[]) {
  const q = splitScaleCounts(activeText);
  const { w1, w2, w3, oosThreshold, minMargin } = model.inductiveMatcher;
  const scored = steps.map(step => {
    const profileText = [step.name ?? '', step.primaryRole, step.description ?? '', ...step.phrases, ...step.required].join(' ');
    const d = splitScaleCounts(profileText);
    const sim = w1 * cosMap(q.g1, d.g1) + w2 * cosMap(q.g2, d.g2) + w3 * cosMap(q.g3, d.g3);
    return { id: step.id, sim: Number(sim.toFixed(6)) };
  }).sort((a, b) => b.sim - a.sim);

  const top1 = scored[0];
  const top2 = scored[1];
  const simMap = Object.fromEntries(scored.map(s => [s.id, s.sim]));
  if (!top1 || top1.sim < oosThreshold) {
    return { kind: 'abstain' as const, abstainReason: 'out-of-scope' as const, topClass: 'out-of-scope', confidence: top1?.sim ?? 0, margin: 0, probabilities: simMap };
  }
  const margin = Number((top1.sim - (top2?.sim ?? 0)).toFixed(6));
  if (top2 && margin < minMargin) {
    return { kind: 'abstain' as const, abstainReason: 'close-step-margin' as const, topClass: top1.id, confidence: top1.sim, margin, probabilities: simMap };
  }
  return { kind: 'step' as const, step: top1.id, topClass: top1.id, confidence: top1.sim, margin, probabilities: simMap };
}

export type TrainedPrediction = {
  modelId: string;
  path: 'v1-closed' | 'v2-pragmatic-abstain' | 'v2-in-domain' | 'v2-inductive';
  kind: 'step' | 'abstain';
  step?: string;
  abstainReason?: 'user-requested-wait' | 'chitchat-no-action' | 'ambiguous-or-oos' | 'out-of-scope' | 'low-confidence' | 'close-step-margin';
  topClass: string;
  confidence: number;
  margin: number;
  probabilities: Record<string, number>;
  logits: number[];
  pragmatic: number[];
  latencyMs: number;
};

export function predictTrainedStep(
  model: TrainedRouterModel,
  text: string,
  steps?: readonly StepDescriptor[],
): TrainedPrediction {
  const t0 = performance.now();
  if (model.schemaVersion === 1) {
    const { activeTf, bgTf, globalTf, pragmatic } = extractDiscourseChannels(text);
    const out = forwardSubmodel(model.classes, model.channels, model.encoder, model.calibration.temperature, activeTf, bgTf, globalTf, pragmatic);
    const latencyMs = Number((performance.now() - t0).toFixed(4));
    if (out.top1.cls === 'abstain:wait')
      return { modelId: model.modelId, path: 'v1-closed', kind: 'abstain', abstainReason: 'user-requested-wait', topClass: out.top1.cls, confidence: out.confidence, margin: out.margin, probabilities: out.probabilities, logits: out.logits, pragmatic, latencyMs };
    if (out.top1.cls === 'abstain:ambiguous-or-oos')
      return { modelId: model.modelId, path: 'v1-closed', kind: 'abstain', abstainReason: 'ambiguous-or-oos', topClass: out.top1.cls, confidence: out.confidence, margin: out.margin, probabilities: out.probabilities, logits: out.logits, pragmatic, latencyMs };
    if (out.confidence < model.calibration.minStepConfidence)
      return { modelId: model.modelId, path: 'v1-closed', kind: 'abstain', abstainReason: 'low-confidence', topClass: out.top1.cls, confidence: out.confidence, margin: out.margin, probabilities: out.probabilities, logits: out.logits, pragmatic, latencyMs };
    if (out.margin < model.calibration.minProbMargin)
      return { modelId: model.modelId, path: 'v1-closed', kind: 'abstain', abstainReason: 'close-step-margin', topClass: out.top1.cls, confidence: out.confidence, margin: out.margin, probabilities: out.probabilities, logits: out.logits, pragmatic, latencyMs };
    return { modelId: model.modelId, path: 'v1-closed', kind: 'step', step: out.top1.cls, topClass: out.top1.cls, confidence: out.confidence, margin: out.margin, probabilities: out.probabilities, logits: out.logits, pragmatic, latencyMs };
  }

  // ==================== DSH-Router v2-Lite ====================
  const { activeTf, bgTf, globalTf, pragmatic, activeText } = extractDiscourseChannelsV2(text);

  // Stage 1: Domain-Agnostic Pragmatic Abstention Gate
  const pg = model.pragmaticGate;
  const pgOut = forwardSubmodel(pg.classes, pg.channels, pg.encoder, pg.calibration.temperature, activeTf, bgTf, globalTf, pragmatic);
  if (pgOut.top1.cls !== 'act') {
    const latencyMs = Number((performance.now() - t0).toFixed(4));
    const reason =
      pgOut.top1.cls === 'abstain:wait' ? 'user-requested-wait' as const :
      pgOut.top1.cls === 'abstain:chitchat' ? 'chitchat-no-action' as const :
      'ambiguous-or-oos' as const;
    return {
      modelId: model.modelId,
      path: 'v2-pragmatic-abstain',
      kind: 'abstain',
      abstainReason: reason,
      topClass: pgOut.top1.cls,
      confidence: pgOut.confidence,
      margin: pgOut.margin,
      probabilities: pgOut.probabilities,
      logits: pgOut.logits,
      pragmatic,
      latencyMs,
    };
  }

  // Stage 2: Check whether all group steps are covered by trained in-domain prototypes;
  // otherwise seamlessly activate Zero-Shot Inductive Descriptor Bi-Encoder!
  const sn = model.inDomainStepNet;
  const knownSteps = new Set(sn.classes.filter(c => c !== 'out-of-scope'));
  const useInDomain = !steps || (steps.length > 0 && steps.every(s => knownSteps.has(s.id)));

  if (useInDomain) {
    const stOut = forwardSubmodel(sn.classes, sn.channels, sn.encoder, sn.calibration.temperature, activeTf, bgTf, globalTf, pragmatic);
    const latencyMs = Number((performance.now() - t0).toFixed(4));
    if (stOut.top1.cls === 'out-of-scope')
      return { modelId: model.modelId, path: 'v2-in-domain', kind: 'abstain', abstainReason: 'out-of-scope', topClass: stOut.top1.cls, confidence: stOut.confidence, margin: stOut.margin, probabilities: stOut.probabilities, logits: stOut.logits, pragmatic, latencyMs };
    if (stOut.confidence < sn.calibration.minConfidence)
      return { modelId: model.modelId, path: 'v2-in-domain', kind: 'abstain', abstainReason: 'low-confidence', topClass: stOut.top1.cls, confidence: stOut.confidence, margin: stOut.margin, probabilities: stOut.probabilities, logits: stOut.logits, pragmatic, latencyMs };
    if (stOut.margin < sn.calibration.minMargin)
      return { modelId: model.modelId, path: 'v2-in-domain', kind: 'abstain', abstainReason: 'close-step-margin', topClass: stOut.top1.cls, confidence: stOut.confidence, margin: stOut.margin, probabilities: stOut.probabilities, logits: stOut.logits, pragmatic, latencyMs };
    return { modelId: model.modelId, path: 'v2-in-domain', kind: 'step', step: stOut.top1.cls, topClass: stOut.top1.cls, confidence: stOut.confidence, margin: stOut.margin, probabilities: stOut.probabilities, logits: stOut.logits, pragmatic, latencyMs };
  }

  const ind = predictInductiveStep(model, activeText, steps);
  const latencyMs = Number((performance.now() - t0).toFixed(4));
  return {
    modelId: model.modelId,
    path: 'v2-inductive',
    ...ind,
    logits: [],
    pragmatic,
    latencyMs,
  };
}

/** Stage-3 Regime-Aware Adaptive Bayesian Causal Weight Blending (Cold-Start <-> Warm Causal DR). */
export function resolveAdaptiveStage3Weights(
  model: TrainedRouterModel | undefined,
  fallbackWeights: { relevance: number; phase: number; quality: number; cost: number },
  maxAcceptedSamples: number,
) {
  if (!model) return { weights: fallbackWeights, regime: 'static' as const, alpha: 0 };
  if (model.schemaVersion === 1) {
    return { weights: model.stage2Weights ?? fallbackWeights, regime: 'v1-causal' as const, alpha: 1 };
  }
  const { coldWeights, warmWeights, shrinkageSamples } = model.stage3Scoring;
  const alpha = Math.min(Math.max(maxAcceptedSamples, 0) / shrinkageSamples, 1);
  const lerp = (a: number, b: number) => Number(((1 - alpha) * a + alpha * b).toFixed(6));
  return {
    weights: {
      relevance: lerp(coldWeights.relevance, warmWeights.relevance),
      phase: lerp(coldWeights.phase, warmWeights.phase),
      quality: lerp(coldWeights.quality, warmWeights.quality),
      cost: lerp(coldWeights.cost, warmWeights.cost),
    },
    regime: alpha === 0 ? 'cold-start' as const : alpha < 1 ? 'blended' as const : 'warm-causal-dr' as const,
    alpha: Number(alpha.toFixed(4)),
  };
}
