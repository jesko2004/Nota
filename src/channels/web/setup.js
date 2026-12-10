// 设置页：选模型、填 key 和名字。设置好后助理启动，页面换成聊天页。
const TOKEN_KEY = "assistant-token";
const THEME_KEY = "assistant-theme";

try {
	const savedTheme = localStorage.getItem(THEME_KEY);
	if (savedTheme === "light" || savedTheme === "dark") document.documentElement.dataset.theme = savedTheme;
} catch {
	// 隐私模式下读不到，跟随系统主题。
}

const login = document.getElementById("login");
const tokenInput = document.getElementById("token");
const loginError = document.getElementById("login-error");
const form = document.getElementById("setup");
const nameInput = document.getElementById("name");
const modelSelect = document.getElementById("model");
const modelNote = document.getElementById("model-note");
const keyInput = document.getElementById("key");
const keyUrl = document.getElementById("key-url");
const saveButton = document.getElementById("save");
const setupError = document.getElementById("setup-error");
const progress = document.getElementById("setup-progress");

let token = readToken();
let choices = [];

function readToken() {
	const fromLink = new URLSearchParams(location.hash.slice(1)).get("token");
	if (fromLink) {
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

function showLogin(message) {
	form.hidden = true;
	login.hidden = false;
	loginError.textContent = message;
	tokenInput.focus();
}

async function load() {
	if (!token) return showLogin("");
	const response = await fetch("/setup", { headers: { Authorization: `Bearer ${token}` } });
	if (response.status === 401) return showLogin("口令不对。");
	if (!response.ok) return showLogin("打不开设置，刷新试试。");
	const data = await response.json();
	choices = data.choices;
	modelSelect.replaceChildren(
		...choices.map((choice) => {
			const option = document.createElement("option");
			option.value = choice.spec;
			option.textContent = choice.tested ? `${choice.label}（推荐）` : choice.label;
			return option;
		}),
	);
	modelSelect.value = data.current;
	nameInput.value = data.name;
	describeModel();
	login.hidden = true;
	form.hidden = false;
	(nameInput.value ? keyInput : nameInput).focus();
}

function describeModel() {
	const choice = choices.find((item) => item.spec === modelSelect.value);
	if (!choice) return;
	const notes = [
		choice.tested ? "完整测试过，网页搜索也用这个 key。" : "支持，但没有完整测试过；没有 DeepSeek 的 key 时，网页搜索不可用。",
	];
	if (choice.overseas) notes.push("国内网络可能连不上。");
	modelNote.textContent = notes.join("");
	keyUrl.href = choice.keyUrl;
	keyUrl.textContent = choice.keyUrl;
}

async function waitForAssistant() {
	for (;;) {
		await new Promise((resolve) => setTimeout(resolve, 1000));
		try {
			const health = await (await fetch("/health")).json();
			if (health.ok && !health.setup) return location.reload();
		} catch {
			// 换服务的那一下连不上，接着等。
		}
	}
}

modelSelect.addEventListener("change", describeModel);

login.addEventListener("submit", (event) => {
	event.preventDefault();
	token = tokenInput.value.trim();
	if (!token) return;
	saveToken(token);
	void load();
});

form.addEventListener("submit", async (event) => {
	event.preventDefault();
	setupError.textContent = "";
	saveButton.disabled = true;
	progress.textContent = "正在用这个 key 试一下……";
	try {
		const response = await fetch("/setup", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ model: modelSelect.value, apiKey: keyInput.value, name: nameInput.value }),
		});
		const result = await response.json().catch(() => ({}));
		if (!response.ok) {
			progress.textContent = "";
			setupError.textContent = result.error || "没保存成功，再试一次。";
			saveButton.disabled = false;
			return;
		}
		keyInput.value = "";
		progress.textContent = "设置好了，正在启动助理……";
		await waitForAssistant();
	} catch {
		progress.textContent = "";
		setupError.textContent = "连不上助理，看看运行它的窗口有没有报错。";
		saveButton.disabled = false;
	}
});

void load();
