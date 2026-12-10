// 记忆账本：看记住了什么、每次是怎么改的，可以作废和撤销。
// 和 page.js 共用 token、log、composer 这些全局变量。内容一律用 textContent 写入。

const ledgerPanel = document.getElementById("ledger");
const ledgerList = document.getElementById("ledger-list");
const ledgerSearch = document.getElementById("ledger-search");
const ledgerMessage = document.getElementById("ledger-message");
const ledgerFilter = document.getElementById("ledger-filter");
const ledgerTabs = [...document.querySelectorAll("[data-tab]")];

const TYPE_LABELS = { preference: "偏好", event: "事件", decision: "决定", fact: "事实", person: "人物" };
const ACTION_LABELS = { added: "新增", invalidated: "作废", edited: "改写", confirmed: "确认" };

let ledgerData = { memories: [], entries: [] };
let ledgerTab = "about";
// 点了某条记忆的“历史”：只看和它有关的修改。
let ledgerFocus = null;
let composerWasHidden = false;

async function openLedger() {
	closeSlashMenu();
	// 账本已经开着时再点“记忆”只刷新。否则会把“输入框正被账本藏着”当成原样记下，关掉账本后输入框就回不来了。
	if (ledgerPanel.hidden) composerWasHidden = composer.hidden;
	log.hidden = true;
	composer.hidden = true;
	ledgerPanel.hidden = false;
	ledgerMessage.textContent = "";
	ledgerSearch.focus();
	ledgerSearch.setSelectionRange(ledgerSearch.value.length, ledgerSearch.value.length);
	await loadLedger();
}

function openLedgerWith(keyword = "") {
	ledgerFocus = null;
	ledgerTab = "about";
	ledgerSearch.value = keyword;
	return openLedger();
}

function closeLedger() {
	ledgerPanel.hidden = true;
	log.hidden = false;
	composer.hidden = composerWasHidden;
	scrollToEnd();
	if (!composer.hidden) input.focus();
}

// 导出：带着口令取回文档，在页面里存成文件，不经过地址栏。
async function exportMemoriesFile() {
	const response = await fetch("/export", { headers: { Authorization: `Bearer ${token}` } });
	if (!response.ok) throw new Error(String(response.status));
	const blob = new Blob([await response.text()], { type: "text/markdown;charset=utf-8" });
	const filename = `记忆导出-${new Date().toLocaleDateString("sv")}.md`;
	const link = element("a", "");
	link.href = URL.createObjectURL(blob);
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
	return filename;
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
	const counts = { about: active.length, changes: ledgerData.entries.length, invalid: invalid.length };
	const names = { about: "关于我", timeline: "变化", changes: "修改记录", invalid: "已作废" };
	for (const tab of ledgerTabs) {
		const name = tab.dataset.tab;
		tab.textContent = counts[name] === undefined ? names[name] : `${names[name]}（${counts[name]}）`;
		tab.setAttribute("aria-selected", String(name === ledgerTab));
	}
	// “变化”要另外向助理要数据，搜索框里写的是话题。
	if (ledgerTab === "timeline") {
		ledgerFilter.hidden = true;
		void loadTimeline(ledgerSearch.value.trim());
		return;
	}

	ledgerFilter.hidden = !(ledgerTab === "changes" && ledgerFocus);
	if (ledgerFocus) ledgerFilter.querySelector("span").textContent = `只看“${ledgerFocus.content}”的修改`;

	const keyword = ledgerSearch.value.trim();
	ledgerList.replaceChildren();
	if (ledgerTab === "about") {
		renderAbout(
			active.filter((memory) => matches(memory.content, keyword)),
			keyword,
		);
		return;
	}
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
		empty.textContent = keyword ? `没有和“${keyword}”有关的` : "这里还是空的";
		ledgerList.append(empty);
	}
}

/** “关于我”：一页能读的个人档案。最上面是名字和基本信息，然后是待核实的推断，再按类型列出记得的事。 */
function renderAbout(memories, keyword) {
	if (!keyword) ledgerList.append(aboutHead(ledgerData.about ?? { name: "用户", fields: [] }));
	const review = memories.filter(needsReviewOf);
	if (review.length > 0) {
		ledgerList.append(element("h3", "ledger-group", `待核实（${review.length}）`));
		ledgerList.append(element("p", "ledger-hint", "这些是助理从对话里推断的，没听你亲口说过。对的点“对”，不对的点“不对”就作废。"));
		for (const memory of review.reverse()) ledgerList.append(memoryCard(memory, true));
	}
	renderMemories(
		memories.filter((memory) => !needsReviewOf(memory)),
		true,
	);
	if (memories.length === 0) {
		ledgerList.append(element("p", "empty", keyword ? `没有和“${keyword}”有关的` : "还没记住什么。聊聊天，或者直接说“记住……”。"));
	}
}

function aboutHead(about) {
	const head = element("div", "about-head");
	head.append(element("p", "about-name", about.name));
	if (about.fields.length > 0) {
		const fields = element("dl", "about-fields");
		for (const field of about.fields) fields.append(element("dt", "", field.label), element("dd", "", field.value));
		head.append(fields);
	}
	// 出处标记的图例，只在这里说一次。
	const legend = element("p", "ledger-legend");
	for (const origin of ["said", "inferred", "confirmed", "external"]) {
		const item = element("span", "");
		item.append(originMark(origin), ORIGIN_NAMES[origin]);
		legend.append(item);
	}
	head.append(legend);
	return head;
}

function needsReviewOf(memory) {
	return memory.status === "active" && memory.origin === "inferred" && !memory.confirmedAt;
}

/** 档案里读着顺：去掉开头的名字或“用户”，“小明的妈妈”这种不动。 */
function displayContent(content) {
	const name = ledgerData.about?.name;
	const subjects = [name, "用户"].filter(Boolean).map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	const stripped = content.replace(new RegExp(`^(${subjects.join("|")})(?!的)\\s*`), "");
	return stripped || content;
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
	const content = element("p", "ledger-content", active ? displayContent(memory.content) : memory.content);
	card.append(content);
	// 生效的按类型分了组，组名已经写了类型；已作废的没分组，才写出来。编号对人没用，不显示。
	const meta = active ? [] : [TYPE_LABELS[memory.type] ?? memory.type];
	const learned = dateOf(memory.source);
	if (learned) meta.push(`${learned}记`);
	if (memory.origin === "said")
		meta.push(memory.quote ? `亲口说：“${memory.quote}”` : memory.source.startsWith("“关于我”页") ? "你在这里改的" : "亲口说");
	else if (memory.origin === "external") meta.push(`来自网页${hostOf(memory.originUrl)}${memory.quote ? `：“${memory.quote}”` : ""}`);
	else if (memory.origin === "inferred")
		meta.push(memory.confirmedAt ? `助理推断，你 ${dateOf(memory.confirmedAt) || memory.confirmedAt}确认过` : "助理推断，待核实");
	// 早期的记忆没有出处，只能说那段对话读没读过网页。
	else if (memory.source.includes("读过外部内容")) meta.push("那段对话读过网页等外部内容");
	if (!active) {
		if (memory.invalidatedAt) meta.push(`${dateOf(memory.invalidatedAt) || memory.invalidatedAt}作废`);
		if (memory.reason) meta.push(`原因：${memory.reason}`);
		if (memory.replacedBy) {
			const by = ledgerData.memories.find((item) => item.id === memory.replacedBy && item.status === "active");
			meta.push(by ? `由“${by.content}”取代` : `由 ${memory.replacedBy} 取代`);
		}
	}
	card.append(metaLine(meta, shownOriginOf(memory)));

	const actions = element("div", "ledger-actions");
	if (needsReviewOf(memory)) {
		actions.append(
			button("对", () => runAction("/memory/review", { id: memory.id, correct: true }), "approve"),
			button("不对", () =>
				confirmInline(actions, "这条作废？以后可以在修改记录里撤销。", () =>
					runAction("/memory/review", { id: memory.id, correct: false }),
				),
			),
		);
	}
	if (active) actions.append(button("改", () => startEdit(content, actions, memory)));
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

// 打字时每个字都会触发一次，只认最后一次的结果。
let timelineRequest = 0;

async function loadTimeline(topic) {
	const mine = ++timelineRequest;
	let data;
	try {
		const response = await fetch(`/timeline?topic=${encodeURIComponent(topic)}`, { headers: { Authorization: `Bearer ${token}` } });
		if (!response.ok) throw new Error(String(response.status));
		data = await response.json();
	} catch {
		data = null;
	}
	if (mine !== timelineRequest || ledgerTab !== "timeline") return;
	ledgerList.replaceChildren();
	if (!data) {
		ledgerList.append(element("p", "empty", "读不到变化记录，请检查连接。"));
		return;
	}
	if (topic) {
		if (data.events.length === 0) {
			ledgerList.append(element("p", "empty", `没有和“${topic}”有关的记忆`));
			return;
		}
		const card = element("div", "ledger-item");
		card.append(element("p", "ledger-group", `“${topic}”从早到晚`), timelineList(data.events));
		ledgerList.append(card);
		return;
	}
	ledgerList.append(element("p", "ledger-hint", "在上面的搜索框输入一个话题，比如“茶”，看它从早到晚是怎么变的。"));
	if (data.groups.length === 0) {
		ledgerList.append(element("p", "empty", "还没有哪条偏好变过"));
		return;
	}
	for (const group of data.groups) {
		const card = element("div", "ledger-item");
		card.append(element("p", "ledger-content", `现在：${group.title}`), timelineList(group.events));
		ledgerList.append(card);
	}
}

/** 竖着的时间线：每一步写时间、记下还是作废、内容，以及出处或原因。 */
function timelineList(events) {
	const list = element("ol", "timeline");
	for (const event of events) {
		const stillActive = event.action === "added" && event.active;
		const item = element("li", `timeline-item ${event.action}${stillActive ? " current" : ""}`);
		const verb = event.action === "added" ? "记下" : "作废";
		item.append(element("p", "ledger-meta", `${whenOf(event.when)} · ${verb}${stillActive ? " · 现在生效" : ""}`));
		item.append(element("p", "ledger-content", event.content));
		const notes = [];
		if (event.action === "added") {
			if (event.origin === "said") notes.push(event.quote ? `亲口说：“${event.quote}”` : "亲口说");
			else if (event.origin === "external") notes.push("来自网页");
			else if (event.origin === "inferred") notes.push("助理推断，待核实");
			else if (event.origin === "confirmed") notes.push("助理推断，你确认过");
		} else {
			notes.push(`原因：${event.reason ?? "未说明"}`);
			if (event.replacedBy) notes.push(`由 ${event.replacedBy} 取代`);
		}
		if (notes.length > 0) item.append(metaLine(notes, event.action === "added" ? event.origin : undefined));
		list.append(item);
	}
	return list;
}

function whenOf(text) {
	const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}:\d{2}))?$/);
	if (!match) return text;
	return `${Number(match[2])} 月 ${Number(match[3])} 日${match[4] ? ` ${match[4]}` : ""}`;
}

/** 就地改一条记忆：文字变成输入框，按钮换成“保存 / 取消”。保存后旧的作废，记下新的。 */
function startEdit(content, actions, memory) {
	const field = element("textarea", "ledger-edit");
	field.value = memory.content;
	field.rows = 2;
	field.maxLength = 100;
	field.setAttribute("aria-label", "改成");
	const originalActions = [...actions.childNodes];
	const cancel = () => {
		field.replaceWith(content);
		actions.replaceChildren(...originalActions);
	};
	const save = () => {
		const text = field.value.trim();
		if (!text || text === memory.content) return cancel();
		for (const child of actions.querySelectorAll("button")) child.disabled = true;
		void runAction("/memory/edit", { id: memory.id, content: text });
	};
	field.addEventListener("keydown", (event) => {
		if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
			event.preventDefault();
			save();
		}
		if (event.key === "Escape") cancel();
	});
	content.replaceWith(field);
	actions.replaceChildren(
		element("span", "ledger-question", "改好后保存，旧的会作废，可以撤销"),
		button("保存", save, "approve"),
		button("取消", cancel),
	);
	field.focus();
	field.setSelectionRange(field.value.length, field.value.length);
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

/** 一行说明，有出处时前面带出处标记（originMark 在 page.js 里）。 */
function metaLine(parts, origin) {
	const line = element("p", "ledger-meta");
	if (origin) line.append(originMark(origin));
	line.append(element("span", "", parts.join(" · ")));
	return line;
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
	void openLedgerWith("");
});
document.getElementById("close-ledger").addEventListener("click", closeLedger);
document.getElementById("export-ledger").addEventListener("click", async () => {
	ledgerMessage.textContent = "";
	try {
		const filename = await exportMemoriesFile();
		ledgerMessage.textContent = `已导出 ${filename}，在浏览器的下载里。`;
	} catch {
		ledgerMessage.textContent = "导出没成功，请检查连接。";
	}
});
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

/** 推断的记忆分成“待核实”和“你确认过”，标记不一样。 */
function shownOriginOf(memory) {
	return memory.origin === "inferred" && memory.confirmedAt ? "confirmed" : memory.origin;
}
