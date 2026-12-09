import type { PendingConflict } from "./conflicts.ts";
import { needsReview } from "./origin.ts";
import type { Memory } from "./store.ts";

/**
 * 记忆整理：找出重复的记忆和日期已经过了的事件。
 * 只给建议，放进待确认清单，用户同意才改，不自动合并、不自动删。
 */
const DUPLICATE_SIMILARITY = 0.85;
const NEGATION = /[不没别未非无]/;
// 每年、每月都会再来的事，日期过了也不算过期。
const RECURRING = /每年|每月|每周|每天|生日|纪念日/;

export function findTidySuggestions(active: Memory[], now: Date = new Date()): PendingConflict[] {
	return [...findDuplicates(active), ...findExpired(active, now)];
}

/** 两条几乎一样（去掉标点后相邻两字重合八成五以上，否定一致），留编号大的（较新的），作废较早的。 */
function findDuplicates(active: Memory[]): PendingConflict[] {
	const suggestions: PendingConflict[] = [];
	const dropped = new Set<string>();
	const sorted = [...active].sort((a, b) => idNumber(b.id) - idNumber(a.id));
	for (const [index, newer] of sorted.entries()) {
		if (dropped.has(newer.id)) continue;
		for (const older of sorted.slice(index + 1)) {
			if (dropped.has(older.id) || older.type !== newer.type) continue;
			if (!similar(newer.content, older.content)) continue;
			dropped.add(older.id);
			suggestions.push({
				kind: "duplicate",
				oldId: older.id,
				oldContent: older.content,
				reason: `和 ${newer.id}「${newer.content}」说的是一回事`,
				replacedBy: newer.id,
				replacedByContent: newer.content,
			});
		}
	}
	return suggestions;
}

/** 事件里写着明确的日期，而且日期在今天之前。没写年份时按记下那天的年份算。 */
function findExpired(active: Memory[], now: Date): PendingConflict[] {
	const today = startOfDay(now);
	const suggestions: PendingConflict[] = [];
	for (const memory of active) {
		if (memory.type !== "event" || RECURRING.test(memory.content)) continue;
		const date = lastDateIn(memory.content, yearOf(memory.source) ?? now.getFullYear());
		if (!date || date >= today) continue;
		suggestions.push({
			kind: "expired",
			oldId: memory.id,
			oldContent: memory.content,
			reason: `日期 ${date.getMonth() + 1} 月 ${date.getDate()} 日已经过了`,
		});
	}
	return suggestions;
}

/** 内容里写到的最后一天：2026-11-07、2026年11月7日、11月7日，以及“11月7-8日”这种范围取后一天。 */
export function lastDateIn(text: string, defaultYear: number): Date | undefined {
	const dates: Date[] = [];
	for (const [, year, month, day] of text.matchAll(/(\d{4})-(\d{1,2})-(\d{1,2})/g)) dates.push(makeDate(+year, +month, +day));
	for (const [, year, month, day, endDay] of text.matchAll(
		/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})(?:\s*[-~到至]\s*(\d{1,2}))?\s*[日号]/g,
	)) {
		dates.push(makeDate(year ? +year : defaultYear, +month, +(endDay ?? day)));
	}
	const valid = dates.filter((date) => !Number.isNaN(date.getTime()));
	return valid.length > 0 ? new Date(Math.max(...valid.map((date) => date.getTime()))) : undefined;
}

function similar(a: string, b: string): boolean {
	if (a === b) return true;
	const left = normalize(a);
	const right = normalize(b);
	if (NEGATION.test(left) !== NEGATION.test(right)) return false;
	const x = bigrams(left);
	const y = bigrams(right);
	if (x.size === 0 || y.size === 0) return false;
	const shared = [...x].filter((pair) => y.has(pair)).length;
	return shared / Math.max(x.size, y.size) >= DUPLICATE_SIMILARITY;
}

function normalize(text: string): string {
	return text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

function bigrams(text: string): Set<string> {
	const chars = [...text];
	const pairs = new Set<string>();
	for (let index = 0; index < chars.length - 1; index++) pairs.add(chars[index] + chars[index + 1]);
	return pairs;
}

function idNumber(id: string): number {
	return Number(id.slice(1)) || 0;
}

function yearOf(source: string): number | undefined {
	const match = source.match(/(\d{4})-\d{2}-\d{2}/);
	return match ? Number(match[1]) : undefined;
}

function makeDate(year: number, month: number, day: number): Date {
	if (month < 1 || month > 12 || day < 1 || day > 31) return new Date(Number.NaN);
	return new Date(year, month - 1, day);
}

function startOfDay(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** 每次最多拿几条推断的记忆去问，问多了烦人。 */
export const REVIEW_BATCH = 3;

/** 挑出要问用户对不对的推断记忆：还没确认过的，先记下的先问。 */
export function findReviewItems(memories: Memory[], limit = REVIEW_BATCH): PendingConflict[] {
	return memories
		.filter(needsReview)
		.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
		.slice(0, limit)
		.map((memory) => ({ kind: "verify", oldId: memory.id, oldContent: memory.content, reason: "推断的记忆，待核实" }));
}
