// 接入其他 AI 面板、只读导入旧记忆与复制个人上下文工具。内容全部用 textContent 写入，绝不拼 HTML。

const connectPanel = document.getElementById("connect-panel");
const connectList = document.getElementById("connect-list");
const connectMessage = document.getElementById("connect-message");
const openConnectButton = document.getElementById("open-connect");
const closeConnectButton = document.getElementById("close-connect");
const connectCopyContextButton = document.getElementById("connect-copy-context");
const connectPreviewContextButton = document.getElementById("connect-preview-context");
const connectContextPreview = document.getElementById("connect-context-preview");
const connectTabs = [...document.querySelectorAll("[data-connect-tab]")];
const connectTabClients = document.getElementById("connect-tab-clients");
const connectTabImport = document.getElementById("connect-tab-import");

const importRescanButton = document.getElementById("import-rescan");
const importTogglePasteButton = document.getElementById("import-toggle-paste");
const importSelectRecommendedButton = document.getElementById("import-select-recommended");
const importClearSelectionButton = document.getElementById("import-clear-selection");
const importApplyButton = document.getElementById("import-apply");
const importPasteBox = document.getElementById("import-paste-box");
const importPasteSource = document.getElementById("import-paste-source");
const importPasteText = document.getElementById("import-paste-text");
const importParseSubmit = document.getElementById("import-parse-submit");
const importPasteCancel = document.getElementById("import-paste-cancel");
const importSummary = document.getElementById("import-summary");
const importList = document.getElementById("import-list");

const IMPORT_TYPE_LABELS = { preference: "偏好", event: "事件", decision: "决定", fact: "事实", person: "人物" };

let connectTab = "clients";
let connectClients = [];
let connectLoaded = false;

let importSources = [];
let importCandidates = [];
let importSelected = new Set();
let importLoaded = false;
let importBusy = false;
let importScanSeq = 0;
let pasteBatch = 0;

async function copyPlainText(text) {
	if (navigator.clipboard?.writeText) {
		try {
			await navigator.clipboard.writeText(text);
			return;
		} catch {
			// 页面未聚焦或权限受限时退回 execCommand 复制
		}
	}
	const helper = document.createElement("textarea");
	helper.value = text;
	helper.style.position = "fixed";
	helper.style.opacity = "0";
	document.body.append(helper);
	helper.select();
	const ok = document.execCommand("copy");
	helper.remove();
	if (!ok) throw new Error("copy failed");
}

async function fetchContextSnippet() {
	const response = await fetch("/context", { headers: { Authorization: `Bearer ${token}` } });
	if (!response.ok) throw new Error(String(response.status));
	return response.text();
}

async function copyContextSnippet() {
	const text = await fetchContextSnippet();
	await copyPlainText(text);
	return text;
}

function syncConnectVisibility() {
	const open = !connectPanel.hidden;
	openConnectButton.setAttribute("aria-expanded", String(open));
	log.hidden = open;
	if (open) {
		closeSlashMenu();
		composer.hidden = true;
	} else if (connected && login.hidden) {
		composer.hidden = !chatReady;
	}
}

function setConnectTab(tab) {
	connectTab = tab === "import" ? "import" : "clients";
	for (const button of connectTabs) {
		button.setAttribute("aria-selected", String(button.dataset.connectTab === connectTab));
	}
	connectTabClients.hidden = connectTab !== "clients";
	connectTabImport.hidden = connectTab !== "import";
}

async function openConnectPanel(tab = "clients") {
	if (!window.ledgerView?.isDesktopSplit() && window.ledgerView?.isOpen()) {
		window.ledgerView.close();
	}
	connectPanel.hidden = false;
	connectMessage.textContent = "";
	setConnectTab(tab);
	syncConnectVisibility();
	if (connectTab === "import") {
		await loadImportCandidates();
	} else {
		await loadConnectClients();
	}
}

function closeConnectPanel() {
	if (connectPanel.hidden) return;
	closePasteBox();
	connectPanel.hidden = true;
	syncConnectVisibility();
	if (!composer.hidden) input.focus();
}

function hideConnectForLogin() {
	closePasteBox();
	connectPanel.hidden = true;
	openConnectButton.setAttribute("aria-expanded", "false");
	log.hidden = false;
}

function handleConnectEscape() {
	if (!importPasteBox.hidden) {
		closePasteBox();
		return true;
	}
	return false;
}

// ---- 一键接入 AI ----

async function loadConnectClients() {
	if (!connectLoaded) {
		connectList.replaceChildren(node("p", "ledger-empty", "正在扫描本机已安装的 AI 工具……"));
	}
	try {
		const response = await fetch("/connect/clients", { headers: { Authorization: `Bearer ${token}` } });
		if (!response.ok) throw new Error(String(response.status));
		const data = await response.json();
		connectClients = data.clients ?? [];
		connectLoaded = true;
		renderConnectClients();
	} catch {
		connectList.replaceChildren(node("p", "ledger-empty", "暂时读取不到客户端状态，请检查连接后重试。"));
	}
}

function renderConnectClients() {
	connectList.replaceChildren();
	for (const client of connectClients) {
		const row = node("div", "connect-item");

		const top = node("div", "connect-item-head");
		const titleBox = node("div", "connect-item-title");
		titleBox.append(node("span", "connect-name", client.name), node("span", "connect-summary", client.summary));

		const badgeText = client.connected ? "已接入" : client.installed ? "已检测到" : client.canAutoConnect ? "可写入配置" : "手动复制";
		const badge = node("span", `connect-badge${client.connected ? " connected" : client.installed ? " detected" : ""}`, badgeText);
		top.append(titleBox, badge);
		row.append(top);

		if (client.configPath) {
			row.append(node("p", "connect-path", client.configPath));
		}
		row.append(node("p", "connect-note", client.note));

		const actions = node("div", "connect-actions");
		const codeBox = node("pre", "connect-code", client.command ? `${client.command}\n\n${client.snippet}` : client.snippet);
		codeBox.hidden = true;

		if (client.canAutoConnect) {
			const applyBtn = node("button", client.connected ? "secondary-action" : "approve", client.connected ? "重新写入" : "一键接入");
			applyBtn.type = "button";
			applyBtn.addEventListener("click", async () => {
				applyBtn.disabled = true;
				connectMessage.textContent = `正在写入 ${client.name} 的配置……`;
				try {
					const response = await api("/connect/apply", { id: client.id });
					const data = await response.json().catch(() => ({}));
					if (!response.ok) {
						connectMessage.textContent = `写入没成功：${data.error ?? "未知原因"}`;
						applyBtn.disabled = false;
						return;
					}
					connectMessage.textContent = data.message ?? `已接入 ${client.name}。`;
					if (Array.isArray(data.clients)) {
						connectClients = data.clients;
						renderConnectClients();
					} else {
						await loadConnectClients();
					}
				} catch {
					connectMessage.textContent = "没发出去，请检查连接。";
					applyBtn.disabled = false;
				}
			});
			actions.append(applyBtn);
		}

		if (client.command) {
			const copyCmd = node("button", "quiet", "复制命令");
			copyCmd.type = "button";
			copyCmd.addEventListener("click", async () => {
				try {
					await copyPlainText(client.command);
					connectMessage.textContent = `已复制 ${client.name} 终端接入命令。`;
				} catch {
					connectMessage.textContent = "复制失败，请点“查看配置”手动复制。";
				}
			});
			actions.append(copyCmd);
		}

		const copyCfg = node("button", client.canAutoConnect ? "quiet" : "secondary-action", "复制配置");
		copyCfg.type = "button";
		copyCfg.addEventListener("click", async () => {
			try {
				await copyPlainText(client.snippet);
				connectMessage.textContent = `已复制 ${client.name} 的 MCP 配置片段。`;
			} catch {
				connectMessage.textContent = "复制失败，请点“查看配置”手动复制。";
			}
		});
		actions.append(copyCfg);

		const toggleCode = node("button", "quiet", "查看配置");
		toggleCode.type = "button";
		toggleCode.addEventListener("click", () => {
			codeBox.hidden = !codeBox.hidden;
			toggleCode.textContent = codeBox.hidden ? "查看配置" : "收起配置";
		});
		actions.append(toggleCode);

		row.append(actions, codeBox);
		connectList.append(row);
	}
}

// ---- 只读导入旧记忆 ----

function openPasteBox() {
	importPasteBox.hidden = false;
	importTogglePasteButton.setAttribute("aria-expanded", "true");
	importPasteText.focus();
}

function closePasteBox() {
	importPasteBox.hidden = true;
	importTogglePasteButton.setAttribute("aria-expanded", "false");
}

function syncImportApplyState() {
	const count = importSelected.size;
	importApplyButton.textContent = count > 0 ? `导入已选（${count}）` : "导入已选";
	importApplyButton.disabled = importBusy || count === 0;
}

async function loadImportCandidates(force = false) {
	if (importLoaded && !force) {
		renderImportCandidates();
		return;
	}
	const seq = ++importScanSeq;
	importBusy = true;
	syncImportApplyState();
	importRescanButton.disabled = true;
	importSummary.textContent = "只读扫描本机 Claude Code / Codex / Cursor / Antigravity 记忆文件……";
	if (!importLoaded) {
		importList.replaceChildren(node("p", "ledger-empty", "正在扫描本机旧记忆文件（只读，不修改原文件）……"));
	}
	try {
		const response = await fetch("/import/scan", { headers: { Authorization: `Bearer ${token}` } });
		if (!response.ok) throw new Error(String(response.status));
		const data = await response.json();
		if (seq !== importScanSeq) return;
		importSources = data.sources ?? [];
		importCandidates = data.candidates ?? [];
		importSelected = new Set(
			importCandidates
				.filter((item) => item.recommended && !item.alreadyExists)
				.slice(0, 50)
				.map((item) => item.id),
		);
		importLoaded = true;
		renderImportCandidates();
	} catch {
		if (seq !== importScanSeq) return;
		importSummary.textContent = "";
		importList.replaceChildren(node("p", "ledger-empty", "暂时扫描不到本机记忆文件，请检查连接或点“粘贴文本”手动导入。"));
	} finally {
		if (seq === importScanSeq) {
			importBusy = false;
			importRescanButton.disabled = false;
			syncImportApplyState();
		}
	}
}

function renderImportCandidates() {
	const available = importCandidates.filter((item) => !item.alreadyExists);
	const recommendedCount = available.filter((item) => item.recommended).length;
	if (importCandidates.length === 0) {
		importSummary.textContent = "未在本机常见目录发现可导入的旧记忆；也可以点“粘贴文本”直接解析其他 AI 的记忆导出。";
		importList.replaceChildren(node("p", "ledger-empty", "没有待导入的候选条目。"));
		syncImportApplyState();
		return;
	}

	const sourceCount = importSources.length;
	const parts = [];
	if (sourceCount > 0) parts.push(`已只读扫描 ${sourceCount} 个文件`);
	parts.push(`共 ${importCandidates.length} 条候选`);
	if (recommendedCount > 0) parts.push(`默认勾选 ${recommendedCount} 条通用习惯`);
	parts.push("原文件不会被修改");
	importSummary.textContent = `${parts.join(" · ")}。`;

	importList.replaceChildren();
	for (const candidate of importCandidates) {
		const checked = importSelected.has(candidate.id);
		const row = node("label", `import-item${candidate.alreadyExists ? " imported" : !candidate.recommended ? " cautious" : ""}`);

		const checkbox = document.createElement("input");
		checkbox.type = "checkbox";
		checkbox.checked = checked;
		checkbox.disabled = candidate.alreadyExists;
		checkbox.setAttribute("aria-label", candidate.content);
		checkbox.addEventListener("change", () => {
			if (checkbox.checked) {
				if (importSelected.size >= 50) {
					checkbox.checked = false;
					connectMessage.textContent = "一次最多勾选 50 条，分批导入更稳妥。";
					return;
				}
				importSelected.add(candidate.id);
			} else {
				importSelected.delete(candidate.id);
			}
			syncImportApplyState();
		});

		const body = node("div", "import-item-body");
		body.append(node("p", "import-item-content", candidate.content));

		const meta = node("p", "import-item-meta");
		meta.append(node("span", "source-badge", candidate.sourceLabel));
		meta.append(node("span", "import-type", IMPORT_TYPE_LABELS[candidate.type] ?? candidate.type));
		if (candidate.alreadyExists) {
			meta.append(node("span", "import-flag exists", "记忆库已有"));
		} else if (!candidate.recommended) {
			meta.append(node("span", "import-flag cautious", candidate.reason ?? "偏单项目规则，默认不勾选防污染"));
		}
		body.append(meta);

		row.append(checkbox, body);
		importList.append(row);
	}
	syncImportApplyState();
}

function node(tag, className, text) {
	const el = document.createElement(tag);
	if (className) el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

// ---- 事件绑定 ----

openConnectButton.addEventListener("click", () => {
	if (!connectPanel.hidden) closeConnectPanel();
	else void openConnectPanel("clients");
});

closeConnectButton.addEventListener("click", closeConnectPanel);

for (const tabButton of connectTabs) {
	tabButton.addEventListener("click", () => {
		const next = tabButton.dataset.connectTab;
		if (next === connectTab) return;
		connectMessage.textContent = "";
		setConnectTab(next);
		if (next === "import") void loadImportCandidates();
		else void loadConnectClients();
	});
}

importRescanButton.addEventListener("click", () => {
	connectMessage.textContent = "";
	void loadImportCandidates(true);
});

importTogglePasteButton.addEventListener("click", () => {
	if (importPasteBox.hidden) openPasteBox();
	else closePasteBox();
});

importPasteCancel.addEventListener("click", closePasteBox);

importSelectRecommendedButton.addEventListener("click", () => {
	connectMessage.textContent = "";
	importSelected = new Set(
		importCandidates
			.filter((item) => item.recommended && !item.alreadyExists)
			.slice(0, 50)
			.map((item) => item.id),
	);
	renderImportCandidates();
});

importClearSelectionButton.addEventListener("click", () => {
	connectMessage.textContent = "";
	importSelected.clear();
	renderImportCandidates();
});

importPasteBox.addEventListener("submit", async (event) => {
	event.preventDefault();
	const raw = importPasteText.value.trim();
	if (!raw) {
		importPasteText.focus();
		return;
	}
	const sourceLabel = importPasteSource.value.trim() || "手动粘贴";
	importScanSeq++;
	importParseSubmit.disabled = true;
	connectMessage.textContent = "正在本地解析粘贴内容……";
	try {
		const response = await api("/import/parse", { text: raw, sourceLabel });
		const data = await response.json().catch(() => ({}));
		if (!response.ok) {
			connectMessage.textContent = `解析没成功：${data.error ?? "未知原因"}`;
			return;
		}
		const parsed = Array.isArray(data.candidates) ? data.candidates : [];
		if (parsed.length === 0) {
			connectMessage.textContent = "这段内容里没有抽取出可导入的记忆条目。";
			return;
		}
		pasteBatch++;
		const existingContents = new Set(importCandidates.map((item) => item.content.toLowerCase()));
		const fresh = [];
		for (let index = 0; index < parsed.length; index++) {
			const item = parsed[index];
			if (existingContents.has(item.content.toLowerCase())) continue;
			const next = { ...item, id: `paste-${pasteBatch}-${index + 1}` };
			fresh.push(next);
			if (next.recommended && !next.alreadyExists && importSelected.size < 50) {
				importSelected.add(next.id);
			}
		}
		importCandidates = [...fresh, ...importCandidates];
		importLoaded = true;
		importPasteText.value = "";
		closePasteBox();
		connectMessage.textContent =
			fresh.length > 0 ? `已解析出 ${fresh.length} 条候选，勾选后点“导入已选”即可写入。` : "解析出的条目都已经在列表里了。";
		renderImportCandidates();
	} catch {
		connectMessage.textContent = "没发出去，请检查连接。";
	} finally {
		importParseSubmit.disabled = false;
	}
});

importApplyButton.addEventListener("click", async () => {
	const chosen = importCandidates.filter((item) => importSelected.has(item.id) && !item.alreadyExists);
	if (chosen.length === 0 || importBusy) return;
	importBusy = true;
	syncImportApplyState();
	connectMessage.textContent = `正在导入 ${chosen.length} 条记忆并写入本地 Git……`;
	try {
		const response = await api("/import/apply", {
			items: chosen.map((item) => ({
				content: item.content,
				type: item.type,
				sourceLabel: item.sourceLabel,
			})),
		});
		const data = await response.json().catch(() => ({}));
		if (!response.ok) {
			connectMessage.textContent = `导入没成功：${data.error ?? "未知原因"}`;
			return;
		}
		const appliedContents = Array.isArray(data.importedContents) ? new Set(data.importedContents) : null;
		const importedIds = new Set(chosen.filter((item) => !appliedContents || appliedContents.has(item.content)).map((item) => item.id));
		importCandidates = importCandidates.map((item) => (importedIds.has(item.id) ? { ...item, alreadyExists: true } : item));
		for (const id of importedIds) importSelected.delete(id);
		connectMessage.textContent = data.message ?? "已导入选中的记忆。";
		renderImportCandidates();
		window.ledgerView?.refreshIfOpen();
	} catch {
		connectMessage.textContent = "没发出去，请检查连接。";
	} finally {
		importBusy = false;
		syncImportApplyState();
	}
});

connectCopyContextButton.addEventListener("click", async () => {
	connectMessage.textContent = "";
	try {
		const text = await copyContextSnippet();
		connectMessage.textContent = "已复制个人上下文，直接粘贴给豆包、Kimi 或 ChatGPT 即可。";
		if (!connectContextPreview.hidden) connectContextPreview.textContent = text;
	} catch {
		connectMessage.textContent = "复制没成功，请检查连接或点“预览内容”手动复制。";
	}
});

connectPreviewContextButton.addEventListener("click", async () => {
	if (!connectContextPreview.hidden) {
		connectContextPreview.hidden = true;
		connectPreviewContextButton.textContent = "预览内容";
		return;
	}
	connectPreviewContextButton.disabled = true;
	try {
		connectContextPreview.textContent = await fetchContextSnippet();
		connectContextPreview.hidden = false;
		connectPreviewContextButton.textContent = "收起预览";
	} catch {
		connectMessage.textContent = "读不到个人上下文，请检查连接。";
	} finally {
		connectPreviewContextButton.disabled = false;
	}
});

function invalidateImportCache() {
	importLoaded = false;
	if (!connectPanel.hidden && connectTab === "import") {
		void loadImportCandidates(true);
	}
}

window.connectView = {
	open: openConnectPanel,
	openImport: () => openConnectPanel("import"),
	close: closeConnectPanel,
	handleEscape: handleConnectEscape,
	hideForLogin: hideConnectForLogin,
	invalidateImportCache,
	isOpen: () => !connectPanel.hidden,
	copyContext: copyContextSnippet,
	syncVisibility: syncConnectVisibility,
};
