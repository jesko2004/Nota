// 聊天页面。模型的回答一律当文字处理，绝不当 HTML，也不生成链接和图片。
const TOKEN_KEY = "assistant-token";
const THEME_KEY = "assistant-theme";

const log = document.getElementById("log");
const statusLine = document.getElementById("status");
const stopButton = document.getElementById("stop");
const incognitoButton = document.getElementById("incognito");
const themeToggle = document.getElementById("theme-toggle");
const incognitoBar = document.getElementById("incognito-bar");
const composer = document.getElementById("composer");
const slashMenu = document.getElementById("slash-menu");
const input = document.getElementById("input");
const sendButton = document.getElementById("send");
const login = document.getElementById("login");
const tokenInput = document.getElementById("token");
const loginError = document.getElementById("login-error");

const DEFAULT_PLACEHOLDER = "说点什么，或输入 / 查看指令";
const HISTORY_MAX = 50;

// 网页里支持的所有 / 指令，顺序和 /help 保持一致。支持按英文名或中文关键词过滤。
const COMMANDS = [
	{ name: "/memory", hint: "[关键词]", desc: "看记住了什么；带关键词连修改记录一起看", keywords: "记忆 查 搜索 历史 memory" },
	{ name: "/back", hint: "[更正内容]", desc: "撤回上一条回答，这一轮的记忆变化也一起撤销", keywords: "撤回 退回 重说 错了 back" },
	{ name: "/undo", hint: "", desc: "撤销最近一次记忆变化，对话不变", keywords: "撤销 还原 恢复 undo" },
	{ name: "/about", hint: "[关键词]", desc: "打开“关于我”和记忆账本，带关键词直接筛选", keywords: "关于我 账本 档案 记忆 about ledger" },
	{ name: "/connect", hint: "", desc: "接入 Claude Code、Codex、Cursor 等其他 AI", keywords: "接入 连接 mcp claude codex cursor connect" },
	{ name: "/import", hint: "", desc: "只读扫描并勾选导入其他 AI 已有旧记忆", keywords: "导入 旧记忆 迁移 claude codex cursor import" },
	{
		name: "/copy",
		hint: "",
		desc: "复制个人背景上下文，粘贴给豆包 / Kimi / ChatGPT",
		keywords: "复制 上下文 背景 豆包 kimi chatgpt copy context",
	},
	{ name: "/incognito", hint: "[on|off]", desc: "开关不记模式，这段对话不进记忆、关掉就清掉", keywords: "不记 隐私 无痕 悄悄话 incognito" },
	{ name: "/new", hint: "", desc: "整理当前对话的记忆，开始新对话", keywords: "新对话 清空 重开 整理 new" },
	{ name: "/export", hint: "", desc: "把记得的事、出处和修改记录导出成文档", keywords: "导出 下载 备份 文档 export" },
	{ name: "/theme", hint: "", desc: "切换浅色或深色界面", keywords: "主题 深色 浅色 暗色 亮色 夜间 theme dark light" },
	{ name: "/stop", hint: "", desc: "立即打断正在写的回答（也可按 Esc）", keywords: "停止 打断 取消 stop" },
	{ name: "/status", hint: "", desc: "看运行状况、模型和花费", keywords: "状态 花费 费用 模型 预算 status cost" },
	{ name: "/help", hint: "", desc: "列出全部指令说明", keywords: "帮助 指令 命令 help" },
];

let token = readToken();
let replyBubble = null;
let replyText = "";
let busy = false;
let connected = false;
let chatReady = true;
let incognitoOn = false;
let generation = 0;
const confirmCards = new Map();
const waitingForgetButtons = new Set();

const sentHistory = [];
let historyCursor = -1;
let historyDraft = "";
let slashMatches = [];
let slashIndex = 0;
let slashDismissedFor = null;
// 某些浏览器/输入法环境在 keydown 阻止 Enter 后仍可能补发 insertLineBreak，顺手拦掉避免残留空行。
let suppressLineBreak = false;

// 页面已经开着时再点启动链接，只有 # 后面变了，页面不会重新加载。
window.addEventListener("hashchange", () => {
	const fromLink = readToken();
	if (fromLink !== token) {
		token = fromLink;
		connect();
	}
});

function readToken() {
	const fromLink = new URLSearchParams(location.hash.slice(1)).get("token");
	if (fromLink) {
		// 口令从地址栏拿掉，避免留在历史记录里或被人看到。
		history.replaceState(null, "", location.pathname);
		saveToken(fromLink);
		return fromLink;
	}
	try {
		return localStorage.getItem(TOKEN_KEY);
	} catch {
		return null;
	}
}

function saveToken(value) {
	try {
		localStorage.setItem(TOKEN_KEY, value);
	} catch {
		// 隐私模式下存不了，这次打开还能用。
	}
}

function forgetToken() {
	token = null;
	try {
		localStorage.removeItem(TOKEN_KEY);
	} catch {
		// 同上。
	}
}

function api(path, body) {
	return fetch(path, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

// ---- 显示 ----

function scrollToEnd() {
	log.scrollTop = log.scrollHeight;
}

function addMessage(className) {
	log.querySelector(".empty:not(.workbench-home)")?.remove();
	const element = document.createElement("div");
	element.className = `message ${className}`;
	log.append(element);
	return element;
}

function addUser(text) {
	addMessage("user").textContent = text;
	scrollToEnd();
}

function addNotice(text) {
	addMessage("notice").textContent = text;
	scrollToEnd();
}

function addAssistant(text, footer) {
	const element = addMessage("assistant");
	renderMarkdown(element, text);
	renderFooter(element, footer);
	scrollToEnd();
}

function renderFooter(parent, footer) {
	if (!footer) return;
	const box = document.createElement("div");
	box.className = "citations";
	box.append("依据：");
	for (const citation of footer.citations) {
		const item = document.createElement("span");
		item.className = "citation";
		if (citation.memoryId) {
			const link = document.createElement("button");
			link.type = "button";
			link.className = "citation-link";
			link.title = "在记忆活页里看这条的修改记录";
			if (citation.origin) link.append(originMark(citation.origin));
			link.append(citation.label);
			link.addEventListener("click", () => window.ledgerView?.focusHistory(citation.memoryId, citation.label));
			item.append(link);

			const forget = document.createElement("button");
			forget.type = "button";
			forget.className = "citation-forget";
			forget.textContent = "作废";
			forget.title = "这条记忆不对或过时了，把它作废。会先问你，也可以在记忆活页里撤销。";
			forget.addEventListener("click", () => {
				// 问题答完才能再点，免得连点时问好几次。
				forget.disabled = true;
				waitingForgetButtons.add(forget);
				api("/forget", { id: citation.memoryId }).catch(() => {
					addNotice("没发出去，请检查连接。");
					forget.disabled = false;
				});
			});
			item.append(forget);
		} else {
			if (citation.origin) item.append(originMark(citation.origin));
			const label = document.createElement("span");
			label.textContent = citation.label;
			item.append(label);
		}
		box.append(item);
	}
	parent.append(box);
}

const ORIGIN_NAMES = { said: "亲口说", inferred: "助理推断，待核实", confirmed: "助理推断，你确认过", external: "来自网页" };

/** 出处标记：实心点 = 亲口说，灰圈 = 推断待核实，绿圈 = 推断你确认过，小方块 = 来自网页。记忆账本里也用它。 */
function originMark(origin) {
	const mark = document.createElement("span");
	mark.className = `mark ${origin}`;
	mark.title = ORIGIN_NAMES[origin] ?? "";
	mark.setAttribute("aria-hidden", "true");
	return mark;
}

// 只支持几种常见写法：段落、列表、代码块、加粗、行内代码。全部用 textContent 写入。
function renderMarkdown(parent, source) {
	parent.replaceChildren();
	const lines = source.split("\n");
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (line.startsWith("```")) {
			const code = [];
			index++;
			while (index < lines.length && !lines[index].startsWith("```")) code.push(lines[index++]);
			index++;
			const pre = document.createElement("pre");
			pre.textContent = code.join("\n");
			parent.append(pre);
		} else if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
			const ordered = /^\s*\d+\./.test(line);
			const list = document.createElement(ordered ? "ol" : "ul");
			while (index < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[index])) {
				const item = document.createElement("li");
				appendInline(item, lines[index].replace(/^\s*([-*]|\d+\.)\s+/, ""));
				list.append(item);
				index++;
			}
			parent.append(list);
		} else if (line.trim() === "") {
			index++;
		} else {
			const paragraph = document.createElement("p");
			appendInline(paragraph, line.replace(/^#{1,6}\s+/, ""));
			parent.append(paragraph);
			index++;
		}
	}
}

function appendInline(parent, text) {
	for (const part of text.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
		if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
			const strong = document.createElement("strong");
			strong.textContent = part.slice(2, -2);
			parent.append(strong);
		} else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
			const code = document.createElement("code");
			code.textContent = part.slice(1, -1);
			parent.append(code);
		} else if (part) {
			parent.append(part);
		}
	}
}

function startReply() {
	replyText = "";
	replyBubble = addMessage("assistant");
}

function appendReply(text) {
	if (!replyBubble) startReply();
	replyText += text;
	renderMarkdown(replyBubble, replyText);
	scrollToEnd();
}

function endReply(footer) {
	if (replyBubble) renderFooter(replyBubble, footer);
	replyBubble = null;
	replyText = "";
	scrollToEnd();
}

function addConfirm({ id, request }) {
	if (confirmCards.has(id)) return;
	const card = document.createElement("div");
	card.className = "confirm";
	card.setAttribute("role", "group");
	const question = document.createElement("p");
	question.textContent = request.question;
	card.append(question);
	for (const detail of request.details ?? []) {
		const line = document.createElement("p");
		line.className = "details";
		line.textContent = detail;
		card.append(line);
	}
	const actions = document.createElement("div");
	actions.className = "actions";
	const answer = (approved) => {
		for (const button of actions.children) button.disabled = true;
		api("/confirm", { id, approved }).catch(() => addNotice("没发出去，请检查连接。"));
	};
	const approve = document.createElement("button");
	approve.type = "button";
	approve.className = "approve";
	approve.textContent = request.labels?.approve ?? "同意";
	approve.addEventListener("click", () => answer(true));
	const reject = document.createElement("button");
	reject.type = "button";
	reject.textContent = request.labels?.reject ?? "拒绝";
	reject.addEventListener("click", () => answer(false));
	actions.append(approve, reject);
	card.append(actions);
	log.querySelector(".empty")?.remove();
	log.append(card);
	card.dataset.approve = request.labels?.approve ?? "同意";
	card.dataset.reject = request.labels?.reject ?? "拒绝";
	confirmCards.set(id, card);
	refreshHint();
	scrollToEnd();
}

function closeConfirm(id) {
	confirmCards.get(id)?.remove();
	confirmCards.delete(id);
	refreshHint();
	for (const button of waitingForgetButtons) button.disabled = false;
	waitingForgetButtons.clear();
}

/** 有问题在等回答时，输入框里提示可以直接打字回答，全程用键盘就行。 */
function refreshHint() {
	const [waiting] = confirmCards.values();
	input.placeholder = waiting
		? `打“${waiting.dataset.approve}”或“${waiting.dataset.reject}”回答上面的问题，也可以接着说别的`
		: DEFAULT_PLACEHOLDER;
}

function setStatus(text, bad = false) {
	statusLine.textContent = text;
	statusLine.classList.toggle("bad", bad);
	statusLine.classList.toggle("live", connected && !bad);
}

function refreshStatus() {
	if (!connected) return;
	if (busy) setStatus("处理中");
	else setStatus(chatReady ? "已连接" : "记忆底座模式");
}

function renderSnapshot(snapshot) {
	chatReady = snapshot.chatReady !== false;
	log.replaceChildren();
	confirmCards.clear();
	refreshHint();
	replyBubble = null;
	replyText = "";
	if (!chatReady) showWorkbenchHome();
	for (const entry of snapshot.history) {
		if (entry.kind === "user") addUser(entry.text);
		else if (entry.kind === "assistant") addAssistant(entry.text, entry.footer);
		else addNotice(entry.text);
	}
	if (snapshot.currentReply) appendReply(snapshot.currentReply);
	for (const confirm of snapshot.confirms) addConfirm(confirm);
	setAnswering(Boolean(snapshot.answering));
	setIncognito(Boolean(snapshot.incognito));
	if (window.connectView) window.connectView.syncVisibility();
	else composer.hidden = !chatReady;
	refreshStatus();
	if (log.childElementCount === 0) showEmpty();
}

// 空白页：右上角和右侧活页功能已齐备，主纸面只留安静的 Nota 标识，不摆 AI 模板式快捷卡片。
const SVG_NS = "http://www.w3.org/2000/svg";

function createNotaLogo(className) {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 32 32");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("class", className);

	const rect = document.createElementNS(SVG_NS, "rect");
	rect.setAttribute("class", "brand-mark-bg");
	rect.setAttribute("x", "2");
	rect.setAttribute("y", "2");
	rect.setAttribute("width", "28");
	rect.setAttribute("height", "28");
	rect.setAttribute("rx", "8");

	const path = document.createElementNS(SVG_NS, "path");
	path.setAttribute("class", "brand-mark-stroke");
	path.setAttribute("d", "M10 22V10L22 22V15.5");

	const dot = document.createElementNS(SVG_NS, "circle");
	dot.setAttribute("class", "brand-mark-dot");
	dot.setAttribute("cx", "22");
	dot.setAttribute("cy", "10");
	dot.setAttribute("r", "2.2");

	svg.append(rect, path, dot);
	return svg;
}

function createBrandHeader() {
	const brand = document.createElement("div");
	brand.className = "empty-brand";
	const name = document.createElement("span");
	name.textContent = "Nota";
	brand.append(createNotaLogo("brand-mark hero"), name);
	return brand;
}

function showEmpty() {
	if (!chatReady) {
		showWorkbenchHome();
		return;
	}
	const empty = document.createElement("div");
	empty.className = "empty";
	empty.append(createBrandHeader());
	log.append(empty);
}

/** 零 key 模式：同样只留安静的 Nota 标识；因为没有底部对话框，仅附一个按需开启对话的轻入口。 */
function showWorkbenchHome() {
	const box = document.createElement("div");
	box.className = "empty workbench-home";

	const setupHost = document.createElement("div");
	setupHost.className = "inline-setup-host";
	setupHost.hidden = true;

	let setupLoaded = false;
	const setupToggle = document.createElement("button");
	setupToggle.type = "button";
	setupToggle.className = "quiet workbench-setup-link";
	setupToggle.textContent = "配置模型 key";
	setupToggle.addEventListener("click", () => {
		setupHost.hidden = !setupHost.hidden;
		setupToggle.textContent = setupHost.hidden ? "配置模型 key" : "收起模型配置";
		if (!setupHost.hidden && !setupLoaded) {
			setupLoaded = true;
			void renderInlineSetup(setupHost);
		}
	});

	box.append(createBrandHeader(), setupToggle, setupHost);
	log.append(box);
}

async function renderInlineSetup(host) {
	const loading = document.createElement("p");
	loading.className = "setup-note";
	loading.textContent = "正在读取可选模型……";
	host.replaceChildren(loading);

	let data;
	try {
		const response = await fetch("/setup/options", { headers: { Authorization: `Bearer ${token}` } });
		if (!response.ok) throw new Error(String(response.status));
		data = await response.json();
	} catch {
		loading.textContent = "当前环境未开启在线配置，可在 .env 里填写 DEEPSEEK_API_KEY 后重启。";
		return;
	}

	const form = document.createElement("form");
	form.className = "setup inline-setup";

	const modelLabel = document.createElement("label");
	modelLabel.setAttribute("for", "inline-model");
	modelLabel.textContent = "选择模型";
	const modelSelect = document.createElement("select");
	modelSelect.id = "inline-model";
	for (const choice of data.choices ?? []) {
		const option = document.createElement("option");
		option.value = choice.spec;
		option.textContent = choice.label;
		modelSelect.append(option);
	}
	modelSelect.value = data.current || data.choices?.[0]?.spec || "";

	const keyHint = document.createElement("p");
	keyHint.className = "setup-note";
	const syncHint = () => {
		const selected = (data.choices ?? []).find((choice) => choice.spec === modelSelect.value);
		keyHint.replaceChildren();
		if (!selected) return;
		if (selected.overseas) keyHint.append("这个模型需要能访问海外接口。");
		if (selected.keyUrl) {
			keyHint.append("申请 key：");
			const link = document.createElement("a");
			link.href = selected.keyUrl;
			link.target = "_blank";
			link.rel = "noopener noreferrer";
			link.textContent = selected.keyUrl;
			keyHint.append(link);
		}
	};
	modelSelect.addEventListener("change", syncHint);
	syncHint();

	const keyLabel = document.createElement("label");
	keyLabel.setAttribute("for", "inline-apikey");
	keyLabel.textContent = "API Key";
	const keyInput = document.createElement("input");
	keyInput.id = "inline-apikey";
	keyInput.type = "password";
	keyInput.autocomplete = "off";
	keyInput.placeholder = "粘贴对应服务商的 API Key";

	const nameLabel = document.createElement("label");
	nameLabel.setAttribute("for", "inline-name");
	nameLabel.textContent = "怎么称呼你（可选）";
	const nameInput = document.createElement("input");
	nameInput.id = "inline-name";
	nameInput.type = "text";
	nameInput.maxLength = 20;
	nameInput.value = data.name ?? "";
	nameInput.placeholder = "例如：Andy";

	const errorLine = document.createElement("p");
	errorLine.className = "setup-error";
	errorLine.setAttribute("role", "alert");

	const submitRow = document.createElement("div");
	submitRow.className = "workbench-actions";
	const submitBtn = document.createElement("button");
	submitBtn.type = "submit";
	submitBtn.className = "approve";
	submitBtn.textContent = "测试并开启内置对话";
	submitRow.append(submitBtn);

	form.addEventListener("submit", async (event) => {
		event.preventDefault();
		errorLine.textContent = "";
		submitBtn.disabled = true;
		submitBtn.textContent = "正在测试 key……";
		try {
			const response = await api("/setup", {
				model: modelSelect.value,
				apiKey: keyInput.value.trim(),
				name: nameInput.value.trim(),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) {
				errorLine.textContent = result.error ?? "配置没成功，请检查 key。";
				submitBtn.disabled = false;
				submitBtn.textContent = "测试并开启内置对话";
				return;
			}
			keyInput.value = "";
		} catch {
			errorLine.textContent = "没发出去，请检查连接。";
			submitBtn.disabled = false;
			submitBtn.textContent = "测试并开启内置对话";
		}
	});

	form.append(modelLabel, modelSelect, keyHint, keyLabel, keyInput, nameLabel, nameInput, errorLine, submitRow);
	host.replaceChildren(form);
	keyInput.focus();
}

function setIncognito(on) {
	incognitoOn = on;
	incognitoButton.hidden = !on;
	incognitoButton.disabled = false;
	incognitoBar.hidden = !on;
	document.body.classList.toggle("incognito", on);
	// 提示条占了一行，对话区变矮，不滚一下最后一行会被挡住。
	scrollToEnd();
}

function setAnswering(answering) {
	stopButton.hidden = !answering;
	stopButton.disabled = false;
}

function handleEvent(event) {
	switch (event.type) {
		case "snapshot":
			renderSnapshot(event);
			break;
		case "user":
			addUser(event.text);
			break;
		case "reply-start":
			startReply();
			break;
		case "reply-delta":
			appendReply(event.text);
			break;
		case "reply-end":
			endReply(event.footer);
			window.ledgerView?.refreshIfOpen();
			break;
		case "notice":
			addNotice(event.text);
			window.ledgerView?.refreshIfOpen();
			break;
		case "confirm":
			addConfirm(event);
			break;
		case "confirm-closed":
			closeConfirm(event.id);
			break;
		case "busy":
			busy = event.busy;
			refreshStatus();
			break;
		case "answering":
			setAnswering(event.answering);
			break;
		case "incognito":
			setIncognito(event.on);
			break;
		case "chat-ready":
			chatReady = Boolean(event.ready);
			if (window.connectView) window.connectView.syncVisibility();
			else composer.hidden = !chatReady;
			refreshStatus();
			if (chatReady) {
				log.querySelector(".workbench-home")?.remove();
				if (log.childElementCount === 0) showEmpty();
				if (!composer.hidden) input.focus();
			} else if (!log.querySelector(".workbench-home")) {
				log.querySelector(".empty")?.remove();
				showWorkbenchHome();
			}
			break;
	}
}

// ---- 连接 ----

async function connect() {
	const mine = ++generation;
	setStatus("连接中");
	try {
		const response = await fetch("/events", { headers: { Authorization: `Bearer ${token}` } });
		if (response.status === 401) return showLogin(token ? "口令不对或已过期。" : "");
		if (!response.ok) throw new Error(String(response.status));
		showChat();
		connected = true;
		refreshStatus();

		const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
		let buffer = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done || mine !== generation) break;
			buffer += value;
			const lines = buffer.split("\n");
			buffer = lines.pop();
			for (const line of lines) if (line) handleEvent(JSON.parse(line));
		}
	} catch {
		// 下面统一重连。
	}
	if (mine !== generation) return;
	connected = false;
	setStatus("连接断了，正在重连。如果助理已关闭，请重新启动。", true);
	setTimeout(connect, 2000);
}

function showLogin(message) {
	forgetToken();
	connected = false;
	closeSlashMenu();
	window.connectView?.hideForLogin();
	window.ledgerView?.hideForLogin();
	setStatus("需要口令", true);
	composer.hidden = true;
	login.hidden = false;
	loginError.textContent = message;
	tokenInput.focus();
}

function showChat() {
	login.hidden = true;
	composer.hidden = !chatReady || Boolean(window.connectView?.isOpen());
	window.ledgerView?.syncDesktopOnConnect();
	if (!composer.hidden) input.focus();
}

// ---- 主题切换 ----

const darkMedia = window.matchMedia?.("(prefers-color-scheme: dark)");

function readSavedTheme() {
	try {
		const value = localStorage.getItem(THEME_KEY);
		return value === "light" || value === "dark" ? value : null;
	} catch {
		return null;
	}
}

function currentTheme() {
	const explicit = document.documentElement.dataset.theme;
	if (explicit === "light" || explicit === "dark") return explicit;
	return darkMedia?.matches ? "dark" : "light";
}

function syncThemeButton() {
	if (!themeToggle) return;
	const dark = currentTheme() === "dark";
	themeToggle.textContent = dark ? "浅色" : "深色";
	themeToggle.setAttribute("aria-pressed", String(dark));
}

function applyTheme(theme, persist = true) {
	document.documentElement.dataset.theme = theme;
	if (persist) {
		try {
			localStorage.setItem(THEME_KEY, theme);
		} catch {
			// 隐私模式下存不了，这次打开照常生效。
		}
	}
	syncThemeButton();
}

function toggleTheme(explicit) {
	const next = explicit ?? (currentTheme() === "dark" ? "light" : "dark");
	applyTheme(next, true);
	return next;
}

const initialTheme = readSavedTheme();
if (initialTheme) document.documentElement.dataset.theme = initialTheme;
syncThemeButton();
darkMedia?.addEventListener?.("change", syncThemeButton);
themeToggle?.addEventListener("click", () => {
	toggleTheme();
	if (!composer.hidden) input.focus();
});

// ---- 输入、指令菜单与键盘流 ----

async function sendText(text) {
	const response = await api("/message", { text }).catch(() => null);
	if (!response?.ok) addNotice("没发出去，请检查连接。");
	return Boolean(response?.ok);
}

function resizeInput() {
	if (!input.value) {
		input.style.height = "";
		return;
	}
	input.style.height = "auto";
	input.style.height = `${Math.max(44, input.scrollHeight + 2)}px`;
}

function closeSlashMenu() {
	slashMatches = [];
	slashIndex = 0;
	slashMenu.hidden = true;
	slashMenu.replaceChildren();
}

function renderSlashMenu() {
	slashMenu.replaceChildren();
	for (const [index, command] of slashMatches.entries()) {
		const row = document.createElement("button");
		row.type = "button";
		row.className = "slash-item";
		row.setAttribute("role", "option");
		row.setAttribute("aria-selected", String(index === slashIndex));
		const name = document.createElement("span");
		name.className = "slash-cmd";
		name.textContent = command.name;
		if (command.hint) {
			const hint = document.createElement("span");
			hint.className = "slash-hint";
			hint.textContent = command.hint;
			name.append(hint);
		}
		const desc = document.createElement("span");
		desc.className = "slash-desc";
		desc.textContent = command.desc;
		row.append(name, desc);
		// mousedown 阻止失焦，免得输入框丢掉光标；点一下直接执行。
		row.addEventListener("mousedown", (event) => {
			event.preventDefault();
			applySlashCommand(command, true);
		});
		slashMenu.append(row);
	}
	slashMenu.hidden = slashMatches.length === 0;
	slashMenu.children[slashIndex]?.scrollIntoView({ block: "nearest" });
}

function updateSlashMenu() {
	const value = input.value;
	if (!value.startsWith("/") || /\s/.test(value) || value === slashDismissedFor) {
		closeSlashMenu();
		return;
	}
	const query = value.slice(1).toLowerCase();
	slashMatches = query
		? COMMANDS.filter(
				(command) =>
					command.name.slice(1).includes(query) ||
					command.desc.toLowerCase().includes(query) ||
					command.keywords.toLowerCase().includes(query),
			)
		: [...COMMANDS];
	if (slashMatches.length === 0) {
		closeSlashMenu();
		return;
	}
	if (slashIndex >= slashMatches.length) slashIndex = 0;
	renderSlashMenu();
}

function moveSlashSelection(delta) {
	if (slashMatches.length === 0) return;
	slashIndex = (slashIndex + delta + slashMatches.length) % slashMatches.length;
	renderSlashMenu();
}

function applySlashCommand(command, submit) {
	closeSlashMenu();
	slashDismissedFor = null;
	if (submit) {
		input.value = command.name;
		resizeInput();
		composer.requestSubmit();
		return;
	}
	input.value = command.hint ? `${command.name} ` : command.name;
	resizeInput();
	input.focus();
	input.setSelectionRange(input.value.length, input.value.length);
}

function recordSentHistory(text) {
	if (incognitoOn) return;
	if (sentHistory[sentHistory.length - 1] !== text) {
		sentHistory.push(text);
		if (sentHistory.length > HISTORY_MAX) sentHistory.shift();
	}
	historyCursor = -1;
	historyDraft = "";
}

function isOnFirstLine(field) {
	return !field.value.slice(0, field.selectionStart).includes("\n");
}

function isOnLastLine(field) {
	return !field.value.slice(field.selectionEnd).includes("\n");
}

function stepHistory(direction) {
	if (sentHistory.length === 0) return false;
	if (direction < 0) {
		if (historyCursor === -1) {
			historyDraft = input.value;
			historyCursor = sentHistory.length - 1;
		} else if (historyCursor > 0) {
			historyCursor--;
		} else {
			return true;
		}
		input.value = sentHistory[historyCursor];
	} else {
		if (historyCursor === -1) return false;
		if (historyCursor < sentHistory.length - 1) {
			historyCursor++;
			input.value = sentHistory[historyCursor];
		} else {
			historyCursor = -1;
			input.value = historyDraft;
		}
	}
	closeSlashMenu();
	resizeInput();
	input.setSelectionRange(input.value.length, input.value.length);
	return true;
}

function triggerStop() {
	stopButton.disabled = true;
	api("/stop", {}).catch(() => {
		addNotice("没发出去，请检查连接。");
		stopButton.disabled = false;
	});
}

composer.addEventListener("submit", async (event) => {
	event.preventDefault();
	const text = input.value.trim();
	if (!text) {
		if (input.value) {
			input.value = "";
			resizeInput();
		}
		return;
	}
	closeSlashMenu();
	slashDismissedFor = null;
	recordSentHistory(text);
	input.value = "";
	resizeInput();

	// 网页本地指令：直接打开账本、接入面板、复制上下文或导出文档，不用走对话接口。
	if (text === "/about" || text.startsWith("/about ") || text === "/ledger" || text.startsWith("/ledger ")) {
		const keyword = text.replace(/^\/(?:about|ledger)\s*/, "").trim();
		void window.ledgerView?.openWith(keyword);
		return;
	}
	if (text === "/connect") {
		void window.connectView?.open("clients");
		return;
	}
	if (text === "/import") {
		void window.connectView?.openImport();
		return;
	}
	if (text === "/copy") {
		void window.connectView?.copyContext().then(
			() => addNotice("已复制个人上下文，直接粘贴给豆包、Kimi 或 ChatGPT 即可。"),
			() => addNotice("复制没成功，请检查连接。"),
		);
		return;
	}
	if (text === "/export") {
		void window.ledgerView?.exportFile().then(
			(name) => addNotice(`已导出 ${name}，在浏览器的下载里。`),
			() => addNotice("导出没成功，请检查连接。"),
		);
		return;
	}
	if (text === "/theme" || text.startsWith("/theme ")) {
		const arg = text.slice("/theme".length).trim().toLowerCase();
		const target =
			arg === "dark" || arg === "深色" || arg === "暗色"
				? "dark"
				: arg === "light" || arg === "浅色" || arg === "亮色"
					? "light"
					: undefined;
		const next = toggleTheme(target);
		addNotice(`已切换到${next === "dark" ? "深色" : "浅色"}界面。`);
		return;
	}

	sendButton.disabled = true;
	const sent = await sendText(text);
	sendButton.disabled = false;
	if (!sent && !input.value) {
		input.value = text;
		resizeInput();
	}
	if (!composer.hidden) input.focus();
});

function blockNextLineBreak() {
	suppressLineBreak = true;
	setTimeout(() => {
		suppressLineBreak = false;
	}, 50);
}

input.addEventListener("beforeinput", (event) => {
	if (suppressLineBreak && event.inputType === "insertLineBreak") {
		event.preventDefault();
		suppressLineBreak = false;
	}
});

input.addEventListener("keyup", (event) => {
	if (event.key === "Enter") suppressLineBreak = false;
});

input.addEventListener("keydown", (event) => {
	// 输入法选字时按 Enter / 方向键是选词，不拦截。
	if (event.isComposing || event.keyCode === 229) return;
	if (!slashMenu.hidden && slashMatches.length > 0) {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			moveSlashSelection(1);
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			moveSlashSelection(-1);
			return;
		}
		if (event.key === "Tab") {
			event.preventDefault();
			applySlashCommand(slashMatches[slashIndex], false);
			return;
		}
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			blockNextLineBreak();
			applySlashCommand(slashMatches[slashIndex], true);
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			slashDismissedFor = input.value;
			closeSlashMenu();
			return;
		}
	}
	if (event.key === "Enter" && !event.shiftKey) {
		event.preventDefault();
		blockNextLineBreak();
		composer.requestSubmit();
		return;
	}
	if (
		event.key === "ArrowUp" &&
		(historyCursor !== -1 || input.value.trim() === "" || (isOnFirstLine(input) && input.selectionStart === 0))
	) {
		if (stepHistory(-1)) event.preventDefault();
		return;
	}
	if (event.key === "ArrowDown" && historyCursor !== -1 && isOnLastLine(input)) {
		if (stepHistory(1)) event.preventDefault();
	}
});

input.addEventListener("input", () => {
	historyCursor = -1;
	if (input.value !== slashDismissedFor) slashDismissedFor = null;
	resizeInput();
	updateSlashMenu();
});

// 全局快捷键：Esc 依次关闭指令菜单、退回输入框或关窄屏账本、打断回答或收起确认；聊天页按 / 直接进指令输入。
document.addEventListener("keydown", (event) => {
	if (event.isComposing || event.keyCode === 229) return;
	if (event.key === "Escape") {
		if (!slashMenu.hidden) {
			event.preventDefault();
			slashDismissedFor = input.value;
			closeSlashMenu();
			return;
		}
		if (window.connectView?.isOpen()) {
			if (window.connectView.handleEscape?.()) {
				event.preventDefault();
				return;
			}
			event.preventDefault();
			window.connectView.close();
			return;
		}
		if (window.ledgerView?.isOpen()) {
			if (document.activeElement?.classList.contains("ledger-edit") || document.activeElement?.closest("#ledger-add-form")) return;
			if (!window.ledgerView.isDesktopSplit()) {
				event.preventDefault();
				window.ledgerView.close();
				return;
			}
			if (window.ledgerView.contains(document.activeElement)) {
				event.preventDefault();
				if (!composer.hidden) input.focus();
				return;
			}
		}
		if (!stopButton.hidden || confirmCards.size > 0) {
			event.preventDefault();
			triggerStop();
		}
		return;
	}
	if (
		event.key === "/" &&
		!event.ctrlKey &&
		!event.metaKey &&
		!event.altKey &&
		login.hidden &&
		!composer.hidden &&
		!window.connectView?.isOpen() &&
		(window.ledgerView?.isChatVisible() ?? true) &&
		document.activeElement !== input &&
		!["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName ?? "")
	) {
		input.focus();
	}
});

// 顶栏的“不记中”标签只在开启时显示，点一下就关掉。
incognitoButton.addEventListener("click", () => {
	incognitoButton.disabled = true;
	api("/incognito", { on: false }).catch(() => {
		addNotice("没发出去，请检查连接。");
		incognitoButton.disabled = false;
	});
	if (!composer.hidden) input.focus();
});

stopButton.addEventListener("click", triggerStop);

login.addEventListener("submit", (event) => {
	event.preventDefault();
	token = tokenInput.value.trim();
	tokenInput.value = "";
	if (!token) return;
	saveToken(token);
	connect();
});

connect();
