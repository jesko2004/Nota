import type { Memory } from "./store.ts";

/** 按关键词找记忆：中文切成两个字一组，匹配到的词越多越靠前，一样多时重要的靠前。没匹配到的不返回。 */
export function searchMemories(memories: Memory[], query: string, limit: number): Memory[] {
	const terms = searchTerms(query);
	return memories
		.map((memory) => ({ memory, score: scoreMemory(memory, terms) }))
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score || b.memory.importance - a.memory.importance)
		.slice(0, limit)
		.map(({ memory }) => memory);
}

/** 按重要性取前几条，用于关键词一条都没匹配到的时候。 */
export function topMemories(memories: Memory[], limit: number): Memory[] {
	return [...memories].sort((a, b) => b.importance - a.importance).slice(0, limit);
}

/** 模型和用户看到的记忆写法，如 [m001] 不吃香菜（preference，2026-11-02）。 */
export function formatMemory(memory: Memory): string {
	const date = memory.source.match(/\d{4}-\d{2}-\d{2}/)?.[0];
	// 推断的记忆写明有没有经用户确认，没确认的模型要说得留有余地。
	const review = memory.origin === "inferred" ? (memory.confirmedAt ? "推断，用户确认过" : "推断，待核实") : "";
	const labels = [memory.type, date, review].filter(Boolean).join("，");
	const line = `[${memory.id}] ${memory.content}（${labels}）`;
	if (memory.status === "active") return line;
	const replaced = memory.replacedBy ? `由 ${memory.replacedBy} 取代，` : "";
	return `${line} 已作废，${replaced}原因：${memory.reason ?? "未说明"}`;
}

/** 一段文字匹配到几个词。 */
export function scoreText(text: string, terms: Set<string>): number {
	const lower = text.toLowerCase();
	let score = 0;
	for (const term of terms) if (lower.includes(term)) score++;
	return score;
}

export function searchTerms(query: string): Set<string> {
	const terms = new Set<string>();
	const chunks = query.toLowerCase().match(/\p{Script=Han}+|[^\p{Script=Han}\s\p{P}\p{S}]+/gu) ?? [];
	for (const chunk of chunks) {
		if (!/\p{Script=Han}/u.test(chunk) || chunk.length === 1) {
			terms.add(chunk);
			continue;
		}
		for (let i = 0; i < chunk.length - 1; i++) terms.add(chunk.slice(i, i + 2));
	}
	return terms;
}

function scoreMemory(memory: Memory, terms: Set<string>): number {
	return scoreText(memory.content, terms);
}
