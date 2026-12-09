// 聊天页面。模型的回答一律当文字处理，绝不当 HTML，也不生成链接和图片。
const TOKEN_KEY = "assistant-token";

const log = document.getElementById("log");
const statusLine = document.getElementById("status");
const stopButton = document.getElementById("stop");
const incognitoButton = document.getElementById("incognito");
const incognitoBar = document.getElementById("incognito-bar");
const composer = document.getElementById("composer");
const input = document.getElementById("input");
const sendButton = document.getElementById("send");
const login = document.getElementById("login");
const tokenInput = document.getElementById("token");
const loginError = document.getElementById("login-error");

let token = readToken();
let replyBubble = null;
let replyText = "";
let busy = false;
let connected = false;
let generation = 0;
const confirmCards = new Map();
const waitingForgetButtons = new Set();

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
	log.querySelector(".empty")?.remove();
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
		const label = document.createElement("span");
		label.textContent = citation.label;
		if (citation.origin) item.append(originMark(citation.origin));
		item.append(label);
		if (citation.memoryId) {
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = "作废";
			button.title = "这条记忆不对或过时了，把它作废。会先问你，也可以用“撤销”恢复。";
			button.addEventListener("click", () => {
				// 问题答完才能再点，免得连点时问好几次。
				button.disabled = true;
				waitingForgetButtons.add(button);
				api("/forget", { id: citation.memoryId }).catch(() => {
					addNotice("没发出去，请检查连接。");
					button.disabled = false;
				});
			});
			item.append(button);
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
	input.placeholder = waiting ? `打“${waiting.dataset.approve}”或“${waiting.dataset.reject}”回答上面的问题，也可以接着说别的` : "说点什么";
}

function setStatus(text, bad = false) {
	statusLine.textContent = text;
	statusLine.classList.toggle("bad", bad);
	statusLine.classList.toggle("live", connected && !bad);
}

function refreshStatus() {
	if (!connected) return;
	setStatus(busy ? "处理中" : "已连接");
}

function renderSnapshot(snapshot) {
	log.replaceChildren();
	confirmCards.clear();
	refreshHint();
	replyBubble = null;
	replyText = "";
	for (const entry of snapshot.history) {
		if (entry.kind === "user") addUser(entry.text);
		else if (entry.kind === "assistant") addAssistant(entry.text, entry.footer);
		else addNotice(entry.text);
	}
	if (snapshot.currentReply) appendReply(snapshot.currentReply);
	for (const confirm of snapshot.confirms) addConfirm(confirm);
	setAnswering(Boolean(snapshot.answering));
	setIncognito(Boolean(snapshot.incognito));
	if (log.childElementCount === 0) showEmpty();
}

// 第一次打开时给几句示范，点一下就发，一上来就能碰到“记得你、说得清出处”。
const STARTERS = ["记住：我不吃香菜", "你都记得我哪些事？", "我的口味是怎么变的？"];

function showEmpty() {
	const empty = document.createElement("div");
	empty.className = "empty";
	const hint = document.createElement("p");
	hint.textContent = "可以这样开始";
	const starters = document.createElement("div");
	starters.className = "starters";
	for (const text of STARTERS) {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = text;
		button.addEventListener("click", () => sendText(text));
		starters.append(button);
	}
	empty.append(hint, starters);
	log.append(empty);
}

function setIncognito(on) {
	incognitoButton.setAttribute("aria-pressed", String(on));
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
			break;
		case "notice":
			addNotice(event.text);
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
	setStatus("需要口令", true);
	composer.hidden = true;
	login.hidden = false;
	loginError.textContent = message;
	tokenInput.focus();
}

function showChat() {
	login.hidden = true;
	composer.hidden = false;
	input.focus();
}

// ---- 输入 ----

async function sendText(text) {
	const response = await api("/message", { text }).catch(() => null);
	if (!response?.ok) addNotice("没发出去，请检查连接。");
	return Boolean(response?.ok);
}

function resizeInput() {
	input.style.height = "auto";
	input.style.height = `${input.scrollHeight + 2}px`;
}

composer.addEventListener("submit", async (event) => {
	event.preventDefault();
	const text = input.value.trim();
	if (!text) return;
	sendButton.disabled = true;
	const sent = await sendText(text);
	sendButton.disabled = false;
	if (sent) {
		input.value = "";
		resizeInput();
	}
	input.focus();
});

input.addEventListener("keydown", (event) => {
	// 输入法选字时按 Enter 是确认选词，不是发送。
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
		event.preventDefault();
		composer.requestSubmit();
	}
});
input.addEventListener("input", resizeInput);

// 状态以助理那边为准：点了先禁用，等助理换好会话再更新。
incognitoButton.addEventListener("click", () => {
	const on = incognitoButton.getAttribute("aria-pressed") !== "true";
	incognitoButton.disabled = true;
	api("/incognito", { on }).catch(() => {
		addNotice("没发出去，请检查连接。");
		incognitoButton.disabled = false;
	});
});

stopButton.addEventListener("click", () => {
	stopButton.disabled = true;
	api("/stop", {}).catch(() => {
		addNotice("没发出去，请检查连接。");
		stopButton.disabled = false;
	});
});

for (const button of document.querySelectorAll("[data-command]")) {
	button.addEventListener("click", () => sendText(button.dataset.command));
}

login.addEventListener("submit", (event) => {
	event.preventDefault();
	token = tokenInput.value.trim();
	tokenInput.value = "";
	if (!token) return;
	saveToken(token);
	connect();
});

connect();
