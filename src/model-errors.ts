/** 各家模型服务的报错五花八门，常见的几种换成人话，其余的原样给出。设置页和聊天时共用。 */
export function explainFailure(reason: string): string {
	if (/\b401\b|\b403\b|unauthori[sz]ed|invalid[\s_-]*(api[\s_-]*key|auth)|incorrect api key|authentication/i.test(reason))
		return "key 不对，或者已经失效";
	if (/\b402\b|insufficient|balance|quota|余额|欠费/i.test(reason)) return "账户余额不足或额度用完了";
	if (/aborted|timeout|timed out|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed/i.test(reason))
		return "连不上这家服务（国内网络可能连不上海外的服务）";
	if (/\b429\b|rate limit|too many requests/i.test(reason)) return "请求太频繁，服务那边限流了，过一会儿再试";
	if (/\b5\d\d\b|overloaded|server error|service unavailable/i.test(reason)) return "服务那边暂时出错了，过一会儿再试";
	return reason;
}
