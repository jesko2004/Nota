import type { LedgerEntry } from "./ledger.ts";
import { type ShownOrigin, shownOrigin } from "./origin.ts";
import { searchMemories } from "./search.ts";
import type { Memory, MemoryType } from "./store.ts";

/** 时间线上的一步：记下了一条，或者作废了一条。 */
export interface TimelineEvent {
	/** 排序用的时间戳（毫秒）。 */
	at: number;
	/** 给人看的时间：有准确时间写到分钟，只有日期就写日期。 */
	when: string;
	action: "added" | "invalidated";
	id: string;
	content: string;
	type: MemoryType;
	origin?: ShownOrigin;
	quote?: string;
	reason?: string;
	replacedBy?: string;
	/** 这条记忆现在还生效。 */
	active: boolean;
	/** 在账本里的先后，越大越晚。Git 的时间只精确到秒，同一秒里的几步靠它分先后；账本里查不到时为 0。 */
	order: number;
}

/** 一串前后版本，比如“偏爱乌龙茶 → 讨厌乌龙茶 → 改喝咖啡”。 */
export interface TimelineGroup {
	/** 现在生效的那条；全作废了就是最后一条。 */
	title: string;
	events: TimelineEvent[];
}

const TOPIC_LIMIT = 50;
const GROUP_LIMIT = 20;

/** 一个话题从早到晚的变化：关键词找到的记忆，加上和它们前后相连的版本。 */
export function topicTimeline(memories: Memory[], entries: LedgerEntry[], topic: string): TimelineEvent[] {
	const matched = searchMemories(memories, topic, TOPIC_LIMIT);
	return eventsOf(withChains(matched, memories), entries);
}

/** 有过变化的偏好：每串至少两个版本，最近变过的在前。 */
export function changedGroups(memories: Memory[], entries: LedgerEntry[], limit = GROUP_LIMIT): TimelineGroup[] {
	const seen = new Set<Memory>();
	const groups: TimelineGroup[] = [];
	for (const memory of memories) {
		if (seen.has(memory)) continue;
		const chain = withChains([memory], memories);
		for (const item of chain) seen.add(item);
		if (chain.length < 2) continue;
		const events = eventsOf(chain, entries);
		const current = [...chain].reverse().find((item) => item.status === "active") ?? latestAdded(chain, events);
		groups.push({ title: current.content, events });
	}
	return groups.sort((a, b) => (b.events.at(-1)?.at ?? 0) - (a.events.at(-1)?.at ?? 0)).slice(0, limit);
}

/** 写给模型看的时间线。 */
export function formatTimeline(events: TimelineEvent[]): string {
	return events
		.map((event) => {
			const origin =
				event.origin === "said" && event.quote
					? `（亲口说：“${event.quote}”）`
					: event.origin === "external"
						? "（来自网页）"
						: event.origin === "inferred"
							? "（推断，待核实）"
							: event.origin === "confirmed"
								? "（推断，用户确认过）"
								: "";
			if (event.action === "added") return `${event.when} 记下 [${event.id}] ${event.content}${origin}`;
			const replaced = event.replacedBy ? `，由 ${event.replacedBy} 取代` : "";
			return `${event.when} 作废 [${event.id}] ${event.content}${replaced}，原因：${event.reason ?? "未说明"}`;
		})
		.join("\n");
}

/**
 * 顺着“谁取代了谁”往前往后补全。
 * 撤销后编号可能被重用，这时会多连上一条同编号的记忆；很少见，宁可多列一条也不漏。
 */
function withChains(start: Memory[], all: Memory[]): Memory[] {
	const result = new Set<Memory>(start);
	const queue = [...start];
	while (queue.length > 0) {
		const memory = queue.shift() as Memory;
		const linked = [
			...(memory.replacedBy ? all.filter((item) => item.id === memory.replacedBy && item !== memory) : []),
			...all.filter((item) => item.replacedBy === memory.id && item !== memory),
		];
		for (const item of linked) {
			if (result.has(item)) continue;
			result.add(item);
			queue.push(item);
		}
	}
	return [...result];
}

function eventsOf(chain: Memory[], entries: LedgerEntry[]): TimelineEvent[] {
	const times = changeTimes(entries);
	const events: TimelineEvent[] = [];
	for (const memory of chain) {
		const base = {
			id: memory.id,
			content: memory.content,
			type: memory.type,
			origin: shownOrigin(memory),
			quote: memory.quote,
			active: memory.status === "active",
		};
		const added = times.added.get(key(memory));
		const addedTime = added?.time ?? dateOf(memory.source);
		events.push({ ...base, action: "added", order: added?.order ?? 0, ...stamp(addedTime) });
		if (memory.status === "invalidated") {
			const invalidated = times.invalidated.get(key(memory));
			events.push({
				...base,
				action: "invalidated",
				reason: memory.reason,
				replacedBy: memory.replacedBy,
				order: invalidated?.order ?? 0,
				...stamp(invalidated?.time ?? memory.invalidatedAt ?? addedTime),
			});
		}
	}
	// 同一次提交里（比如提炼时“更新”一条），先写作废旧的、再写记下新的，读起来顺。
	// 同一条记忆一定是先记下、后作废，时间分不出先后时也一样。
	return events.sort((a, b) => {
		if (a.at !== b.at) return a.at - b.at;
		if (a.order !== b.order) return a.order - b.order;
		if (a.action === b.action) return 0;
		const sameMemory = a.id === b.id && a.content === b.content;
		const first = sameMemory ? "added" : "invalidated";
		return a.action === first ? -1 : 1;
	});
}

/** 从账本里找每条记忆记下和作废的准确时间。账本新的在前，第一次碰到的就是现在这条（被撤销过的不算）。 */
function changeTimes(entries: LedgerEntry[]) {
	const added = new Map<string, { time: string; order: number }>();
	const invalidated = new Map<string, { time: string; order: number }>();
	for (const [index, entry] of entries.entries()) {
		if (entry.kind !== "change" || entry.reverted) continue;
		for (const item of entry.items) {
			if (item.action === "confirmed") continue;
			const target = item.action === "invalidated" ? invalidated : added;
			const itemKey = `${item.id}\0${item.content}`;
			if (!target.has(itemKey)) target.set(itemKey, { time: entry.time, order: entries.length - index });
		}
	}
	return { added, invalidated };
}

function latestAdded(chain: Memory[], events: TimelineEvent[]): Memory {
	const last = [...events].reverse().find((event) => event.action === "added");
	return chain.find((memory) => memory.id === last?.id && memory.content === last?.content) ?? chain[0];
}

function key(memory: Memory): string {
	return `${memory.id}\0${memory.content}`;
}

function dateOf(text: string): string | undefined {
	return text.match(/\d{4}-\d{2}-\d{2}/)?.[0];
}

function stamp(time: string | undefined): { at: number; when: string } {
	if (!time) return { at: 0, when: "时间不详" };
	if (/^\d{4}-\d{2}-\d{2}$/.test(time)) return { at: new Date(`${time}T00:00:00`).getTime(), when: time };
	const date = new Date(time);
	return Number.isNaN(date.getTime()) ? { at: 0, when: time } : { at: date.getTime(), when: date.toLocaleString("sv").slice(0, 16) };
}
