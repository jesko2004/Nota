// 模型偶尔会说“记下了”，这一轮却没有真的调用成功。提示词挡不住每一次，所以由程序核对，对不上就告诉用户。

// “之前已经记下了”说的是以前的事，不算这一轮的承诺。
const EARLIER = /(之前|以前|早就|上次|本来就|一直)\S{0,4}$/;

const CLAIMS = [
	{
		tool: "remember",
		// 记下了、记住啦、帮你记好了、存下来了。“没记下”“要我记下吗”不算。
		pattern: /(记下|记住|记好|存下|记录下?)来?(了|啦)(?![吗么？?])/g,
		warning: "（提醒：上面说已经记下了，但这一轮其实没有写进记忆。要记的话，请再说一次“记住……”。）",
	},
	{
		tool: "forget",
		pattern: /(作废|删掉|删除|忘掉)(了|啦)(?![吗么？?])/g,
		warning: "（提醒：上面说已经作废了，但这一轮其实没有作废任何记忆。）",
	},
];

/** 回答里声称做了、这一轮却没有成功调用对应工具时，返回要告诉用户的话。 */
export function unbackedClaims(answer: string, succeededTools: string[]): string[] {
	const warnings: string[] = [];
	for (const claim of CLAIMS) {
		if (succeededTools.includes(claim.tool)) continue;
		for (const match of answer.matchAll(claim.pattern)) {
			const before = answer.slice(Math.max(0, match.index - 8), match.index);
			// 前面紧挨着否定词的不算：“没记下了”“不用作废了”。
			if (/(没有?|不用|不必|无需|不要|不会|未|别|不)$/.test(before) || EARLIER.test(before)) continue;
			warnings.push(claim.warning);
			break;
		}
	}
	return warnings;
}
