const CTRL_C = "\x03";

export interface QuitKeyInput {
	isTTY?: boolean;
	setRawMode?: (mode: boolean) => unknown;
	on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
	resume(): unknown;
}

/**
 * 按 Ctrl+C 或 Q 时调用 onQuit。
 * 程序是从批处理经过 npm、tsx 启动的，系统发的中断信号要穿过好几层，还可能弹出“终止批处理操作吗”。
 * 所以让程序直接读按键：这样 Ctrl+C 只是一个字符，不会再变成系统信号。不是真实终端时什么都不做。
 */
export function watchQuitKeys(input: QuitKeyInput, onQuit: () => void): void {
	if (!input.isTTY || !input.setRawMode) return;
	input.setRawMode(true);
	input.on("data", (chunk) => {
		const text = chunk.toString();
		if (text.includes(CTRL_C) || /q/i.test(text)) onQuit();
	});
	input.resume();
}
