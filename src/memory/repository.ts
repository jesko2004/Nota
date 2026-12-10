import { commitFiles } from "../git.ts";
import {
	addMemoriesBatch,
	addMemory,
	confirmMemory,
	type Invalidation,
	invalidateMemory,
	type Memory,
	type MemoryBatchChange,
	type MemoryChange,
	type NewMemory,
	readMemories,
} from "./store.ts";

export interface MemoryRepository {
	read(): Promise<Memory[]>;
	add(input: NewMemory): Promise<Memory>;
	/** 批量新增并生成单次原子 Git 提交（适合导入，一键可撤）。 */
	addBatch?(inputs: NewMemory[], subject: string): Promise<Memory[]>;
	invalidate(id: string, invalidation: Invalidation): Promise<Memory>;
	/** 用户确认一条推断的记忆是对的。 */
	confirm(id: string): Promise<Memory>;
}

/** 工具和提炼都走这里写记忆：每次变化自动成为一个 Git 提交，不会有哪条路径忘了提交。 */
export function createMemoryRepository(dir: string): MemoryRepository {
	const onChange = async (change: MemoryChange) => {
		try {
			await commitFiles(dir, [change.file], commitMessage(change));
		} catch (error) {
			// 记忆已经写进文件，提交失败不该让这次对话失败。
			const reason = error instanceof Error ? error.message : String(error);
			console.warn(`[记忆] ${change.memory.id} 已写入文件，但 Git 提交失败：${reason}`);
		}
	};

	const onBatchChange = async (change: MemoryBatchChange, subject: string) => {
		try {
			await commitFiles(dir, change.files, subject);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			console.warn(`[记忆] 已批量写入 ${change.memories.length} 条记忆，但 Git 提交失败：${reason}`);
		}
	};

	return {
		read: () => readMemories(dir),
		add: (input) => addMemory(dir, input, onChange),
		addBatch: (inputs, subject) => addMemoriesBatch(dir, inputs, (change) => onBatchChange(change, subject)),
		invalidate: (id, invalidation) => invalidateMemory(dir, id, invalidation, onChange),
		confirm: (id) => confirmMemory(dir, id, onChange),
	};
}

function commitMessage({ kind, memory }: MemoryChange): string {
	const subject = `${memory.id} 「${memory.content}」`;
	if (kind === "added") return `memory: 新增 ${subject}（来自${memory.source}）`;
	if (kind === "confirmed") return `memory: 确认 ${subject}，用户说这条推断是对的`;
	const replaced = memory.replacedBy ? `由 ${memory.replacedBy} 取代，` : "";
	return `memory: 作废 ${subject}，${replaced}原因：${memory.reason}`;
}
