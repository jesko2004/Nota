// 接入其他 AI 面板与复制个人上下文工具。内容全部用 textContent 写入，绝不拼 HTML。

const connectPanel = document.getElementById("connect-panel");
const connectList = document.getElementById("connect-list");
const connectMessage = document.getElementById("connect-message");
const openConnectButton = document.getElementById("open-connect");
const closeConnectButton = document.getElementById("close-connect");
const connectCopyContextButton = document.getElementById("connect-copy-context");
const connectPreviewContextButton = document.getElementById("connect-preview-context");
const connectContextPreview = document.getElementById("connect-context-preview");

let connectClients = [];
let connectLoaded = false;

async function copyPlainText(text) {
	if (navigator.clipboard?.writeText) {
		await navigator.clipboard.writeText(text);
		return;
	}
	const helper = document.createElement("textarea");
	helper.value = text;
	helper.style.position = "fixed";
	helper.style.opacity = "0";
	document.body.append(helper);
	helper.select();
	document.execCommand("copy");
	helper.remove();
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

async function openConnectPanel() {
	if (!window.ledgerView?.isDesktopSplit() && window.ledgerView?.isOpen()) {
		window.ledgerView.close();
	}
	connectPanel.hidden = false;
	connectMessage.textContent = "";
	syncConnectVisibility();
	await loadConnectClients();
}

function closeConnectPanel() {
	if (connectPanel.hidden) return;
	connectPanel.hidden = true;
	syncConnectVisibility();
	if (!composer.hidden) input.focus();
}

function hideConnectForLogin() {
	connectPanel.hidden = true;
	openConnectButton.setAttribute("aria-expanded", "false");
	log.hidden = false;
}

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

function node(tag, className, text) {
	const el = document.createElement(tag);
	if (className) el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

openConnectButton.addEventListener("click", () => {
	if (!connectPanel.hidden) closeConnectPanel();
	else void openConnectPanel();
});

closeConnectButton.addEventListener("click", closeConnectPanel);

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

window.connectView = {
	open: openConnectPanel,
	close: closeConnectPanel,
	hideForLogin: hideConnectForLogin,
	isOpen: () => !connectPanel.hidden,
	copyContext: copyContextSnippet,
	syncVisibility: syncConnectVisibility,
};
