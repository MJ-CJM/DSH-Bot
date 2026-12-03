/** A standalone accounting question. Quoted task instructions and account balances use another route. */
export function usageQuestion(text: string) {
  if (/["“「`\n]/u.test(text) || /(?:账户|余额|还剩|balance|free requests|remaining)/iu.test(text)) return false;
  return /^(?:请问|请帮我|请|帮我)?(?:刚才|上一?[次轮]|查询|查一下|查查|查|看一下|查看|看|这[一笔个次单轮]|那[一笔个次单轮]|任务|本[次单轮]|用量|[Tt]okens?\b|[Ss]coped:)/u.test(text) &&
    /用量|用了多少|多少钱|多少.{0,16}token|tokens?|usage|cost/iu.test(text) ||
    /^(?:please\s+)?(?:how (?:much|many)|what(?:'s| was| is| did)|show|check|view|report)\b.*\b(?:tokens?|usage|cost|spend|charge)\b/iu.test(text);
}

/** Price is not part of the native model route contract. Explicit free-only jobs need a verified source. */
export function freeRouteRequired(text: string) {
  return /仅免费|只(?:能)?用免费|(?:用|使用)免费模型|(?:整单|全程|整笔)(?:必须|只用|仅限)?免费|\bfree[- ]only\b|\b(?:using|use|with) (?:only )?(?:a )?free model\b|\b(?:whole|entire) (?:task|job) (?:must be |for )?free\b/iu.test(text);
}
