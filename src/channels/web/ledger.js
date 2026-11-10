// 记忆账本：看记住了什么、每次是怎么改的，可以作废和撤销。
// 和 page.js 共用 token、log、composer 这些全局变量。内容一律用 textContent 写入。

const ledgerPanel = document.getElementById("ledger");
const ledgerList = document.getElementById("ledger-list");
const ledgerSearch = document.getElementById("ledger-search");
const ledgerMessage = document.getElementById("ledger-message");
const ledgerFilter = document.getElementById("ledger-filter");
const ledgerTabs = [...document.querySelectorAll("[data-tab]")];

const TYPE_LABELS = { preference: "偏好", event: "事件", decision: "决定", fact: "事实", person: "人物" };
const ACTION_LABELS = { added: "新增", invalidated: "作废", edited: "改写" };

let ledgerData = { memories: [], entries: [] };
let ledgerTab = "active";
// 点了某条记忆的“历史”：只看和它有关的修改。
let ledgerFocus = null;
let composerWasHidden = false;

async function openLedger() {
	composerWasHidden = composer.hidden;
	log.hidden = true;
	composer.hidden = true;
	ledgerPanel.hidden = false;
	ledgerMessage.textContent = "";
	await loadLedger();
}

function closeLedger() {
	ledgerPanel.hidden = true;
	log.hidden = false;
	composer.hidden = composerWasHidden;
	scrollToEnd();
}

async function loadLedger() {
	try {
		const response = await fetch("/ledger", { headers: { Authorization: `Bearer ${token}` } });
		if (!response.ok) throw new Error(String(response.status));
		ledgerData = await response.json();
	} catch {
		ledgerMessage.textContent = "读不到记忆账本，请检查连接。";
	}
	renderLedger();
}

function renderLedger() {
	const active = ledgerData.memories.filter((memory) => memory.status === "active");
	const invalid = ledgerData.memories.filter((memory) => memory.status === "invalidated");
	const counts = { active: active.length, changes: ledgerData.entries.length, invalid: invalid.length };
	const names = { active: "现在记得的", changes: "修改记录", invalid: "已作废" };
	for (const tab of ledgerTabs) {
		const name = tab.dataset.tab;
		tab.textContent = `${names[name]}（${counts[name]}）`;
		tab.setAttribute("aria-selected", String(name === ledgerTab));
	}

	ledgerFilter.hidden = !(ledgerTab === "changes" && ledgerFocus);
	if (ledgerFocus) ledgerFilter.querySelector("span").textContent = `只看“${ledgerFocus.content}”的修改`;

	const keyword = ledgerSearch.value.trim();
	ledgerList.replaceChildren();
	if (ledgerTab === "active")
		renderMemories(
			active.filter((memory) => matches(memory.content, keyword)),
			true,
		);
	if (ledgerTab === "invalid")
		renderMemories(
			invalid.filter((memory) => matches(memory.content, keyword)),
			false,
		);
	if (ledgerTab === "changes") {
		const entries = ledgerData.entries.filter(
			(entry) => (!ledgerFocus || touches(entry, ledgerFocus)) && matches(entryText(entry), keyword),
		);
		renderEntries(entries);
	}
	if (ledgerList.childElementCount === 0) {
		const empty = document.createElement("p");
		empty.className = "empty";
		empty.textContent = keyword ? `没有和“${keyword}”有关的。` : "这里还是空的。";
		ledgerList.append(empty);
	}
}

function renderMemories(memories, active) {
	if (!active) {
		for (const memory of memories.reverse()) ledgerList.append(memoryCard(memory, false));
		return;
	}
	// 按类型分组，每组里新的在前。
	for (const type of Object.keys(TYPE_LABELS)) {
		const items = memories.filter((memory) => memory.type === type).reverse();
		if (items.length === 0) continue;
		const heading = document.createElement("h3");
		heading.className = "ledger-group";
		heading.textContent = `${TYPE_LABELS[type]}（${items.length}）`;
		ledgerList.append(heading);
		for (const memory of items) ledgerList.append(memoryCard(memory, true));
	}
}

function memoryCard(memory, active) {
	const card = element("div", "ledger-item");
	card.append(element("p", "ledger-content", memory.content));
	// 生效的按类型分了组，组名已经写了类型；已作废的没分组，才写出来。
	const meta = active ? [memory.id] : [TYPE_LABELS[memory.type] ?? memory.type, memory.id];
	const learned = dateOf(memory.source);
	if (learned) meta.push(`${learned}记`);
	if (memory.origin === "said") meta.push(memory.quote ? `亲口说：“${memory.quote}”` : "亲口说");
	else if (memory.origin === "external") meta.push(`来自网页${hostOf(memory.originUrl)}${memory.quote ? `：“${memory.quote}”` : ""}`);
	else if (memory.origin === "inferred") meta.push("助理推断");
	// 早期的记忆没有出处，只能说那段对话读没读过网页。
	else if (memory.source.includes("读过外部内容")) meta.push("那段对话读过网页等外部内容");
	if (!active) {
		if (memory.invalidatedAt) meta.push(`${dateOf(memory.invalidatedAt) || memory.invalidatedAt}作废`);
		if (memory.reason) meta.push(`原因：${memory.reason}`);
		if (memory.replacedBy) meta.push(`由 ${memory.replacedBy} 取代`);
	}
	card.append(element("p", "ledger-meta", meta.join(" · ")));

	const actions = element("div", "ledger-actions");
	actions.append(
		button("历史", () => {
			ledgerFocus = { id: memory.id, content: memory.content };
			ledgerTab = "changes";
			ledgerMessage.textContent = "";
			ledgerSearch.value = "";
			renderLedger();
		}),
	);
	if (active) {
		actions.append(
			button("作废", () =>
				confirmInline(actions, "作废这条记忆？以后可以在修改记录里撤销。", () => runAction("/ledger/forget", { id: memory.id })),
			),
		);
	}
	card.append(actions);
	return card;
}

function renderEntries(entries) {
	for (const entry of entries) {
		const card = element("div", `ledger-item${entry.reverted ? " reverted" : ""}${entry.kind === "revert" ? " revert" : ""}`);
		const meta = [timeOf(entry.time)];
		if (entry.reverted) meta.push("已撤销");
		card.append(element("p", "ledger-meta", meta.join(" · ")));
		card.append(element("p", "ledger-content", entry.title));
		// 一次改了好几条（比如整段对话的提炼），把每一条列出来；只改一条时标题已经说清楚了。
		if (entry.items.length > 1 || (entry.items.length === 1 && !entry.title.includes(entry.items[0].content))) {
			const list = element("ul", "ledger-details");
			for (const item of entry.items) {
				const reason = item.reason ? `，原因：${item.reason}` : "";
				list.append(element("li", "", `${ACTION_LABELS[item.action]} ${item.id}「${item.content}」${reason}`));
			}
			card.append(list);
		}
		if (entry.undoable) {
			const actions = element("div", "ledger-actions");
			actions.append(
				button("撤销这次", () => confirmInline(actions, "撤销这次修改？", () => runAction("/ledger/undo", { sha: entry.sha }))),
			);
			card.append(actions);
		}
		ledgerList.append(card);
	}
}

/** 按钮换成“确定 / 取消”，不弹窗。 */
function confirmInline(actions, question, onYes) {
	const original = [...actions.childNodes];
	const restore = () => actions.replaceChildren(...original);
	actions.replaceChildren(
		element("span", "ledger-question", question),
		button(
			"确定",
			() => {
				for (const child of actions.querySelectorAll("button")) child.disabled = true;
				onYes();
			},
			"approve",
		),
		button("取消", restore),
	);
}

async function runAction(path, body) {
	ledgerMessage.textContent = "处理中……";
	try {
		const response = await api(path, body);
		const result = await response.json().catch(() => ({}));
		ledgerMessage.textContent = response.ok ? result.message : `没成功：${result.error ?? "未知原因"}`;
	} catch {
		ledgerMessage.textContent = "没发出去，请检查连接。";
	}
	await loadLedger();
}

function touches(entry, focus) {
	return entry.items.some((item) => item.id === focus.id && item.content === focus.content) || entry.title.includes(`「${focus.content}」`);
}

function entryText(entry) {
	return [entry.title, ...entry.items.map((item) => `${item.content} ${item.reason ?? ""}`)].join(" ");
}

function matches(text, keyword) {
	return !keyword || text.toLowerCase().includes(keyword.toLowerCase());
}

function hostOf(url) {
	try {
		return url ? `（${new URL(url).host}）` : "";
	} catch {
		return "";
	}
}

function dateOf(text) {
	const match = text.match(/(\d{4})-(\d{2})-(\d{2})/);
	return match ? `${Number(match[2])} 月 ${Number(match[3])} 日` : "";
}

function timeOf(iso) {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	const minutes = String(date.getMinutes()).padStart(2, "0");
	return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${date.getHours()}:${minutes}`;
}

function element(tag, className, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function button(label, onClick, className) {
	const node = element("button", className, label);
	node.type = "button";
	node.addEventListener("click", onClick);
	return node;
}

document.getElementById("open-ledger").addEventListener("click", () => {
	ledgerFocus = null;
	ledgerTab = "active";
	ledgerSearch.value = "";
	void openLedger();
});
document.getElementById("close-ledger").addEventListener("click", closeLedger);
ledgerFilter.querySelector("button").addEventListener("click", () => {
	ledgerFocus = null;
	renderLedger();
});
ledgerSearch.addEventListener("input", renderLedger);
for (const tab of ledgerTabs) {
	tab.addEventListener("click", () => {
		ledgerTab = tab.dataset.tab;
		ledgerMessage.textContent = "";
		if (ledgerTab !== "changes") ledgerFocus = null;
		renderLedger();
	});
}
