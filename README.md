<div align="center">

<img src="docs/images/logo.svg" width="68" height="68" alt="Nota Logo" />

# Nota

**给 Claude Code、Codex、Cursor 等 AI 工具共用的本地透明记忆工作台**

0 key 即可一键接入多款 AI · 本机一处删改全员同步 · 本地 Markdown + Git 步步可撤

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-235a4e.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Node-%3E%3D22.19-235a4e.svg" alt="Node >= 22.19" />
  <img src="https://img.shields.io/badge/MCP-Native-235a4e.svg" alt="MCP Native" />
  <img src="https://img.shields.io/badge/API%20Key-Optional%20(0--Key)-494138.svg" alt="0-Key Ready" />
</p>

<p>
  <a href="#1-分钟上手无需-api-key">快速开始</a> ·
  <a href="#一键接入哪些-ai">接入其他 AI</a> ·
  <a href="#特色--斜杠指令">斜杠指令</a> ·
  <a href="docs/mcp.md">MCP 接入文档</a> ·
  <a href="docs/deploy.md">服务器部署</a>
</p>

</div>

<br />

![Nota 跨 AI 记忆工作台：极简纸面双栏，右侧实时同步的记忆活页与客户端来源标示](docs/images/workspace.png)

<p align="center">
  <a href="https://github.com/jesko2004/assistant-app/releases/tag/v0.1.0">▶ Watch 48s Product Demo Video (1080p English · Paper Edition)</a>
</p>

## 为什么做 Nota

同时用 Claude Code、Codex、Cursor、豆包、Kimi 的时候，每个工具的记忆互相隔离：刚在一个软件里交代完编码习惯和项目约束，切到另一个又像第一次见面。就算某个产品自带记忆功能，也大多是黑盒，看不到记了什么、记错了也没法精准回滚。

Nota 把记忆抽出来，变成一份归你自己掌控、所有 AI 共用的本地透明账本：

| 核心能力 | 解决什么问题 |
|---|---|
| **跨 AI 共享记忆 + 一键接入** | 通过标准 MCP 让 Claude Code、Codex、Cursor、Claude Desktop、Antigravity 共用同一份记忆；写前自动备份 `.nota-bak`。网页版 AI 支持一键复制个人上下文 |
| **只读导入旧 Agent 记忆** | 自动只读扫描本机 Claude Code / Codex / Cursor / Antigravity 已有记忆或粘贴导出文本；自动过滤密钥与单项目工程规则防污染，勾选导入一次原子提交、原文件一字不改、随时一键撤销 |
| **本机总控台，一处删改全同步** | 右侧记忆活页标清每条来自哪个客户端（`Claude Code` / `Codex` / `Cursor` / `手动记下`），随时查找、补记、改写或作废，所有已接入的 Agent 实时同步 |
| **特色 `/` 斜杠指令系统** | 输入 `/` 呼出指令菜单，支持中文关键词筛选、`Tab` 补全和 `Esc` 分层关闭，全程手不离键盘 |
| **本地明文 + Git 可撤回** | 底层就是硬盘里的 Markdown + Git 仓库；区分亲口说（附原话）、AI 推断（先放待核实）和网页资料，任何一次改动都能一键撤销 |
| **0 key 起步，带 key 变聊天系统** | 不配任何 API key 就能直接连接各路 Agent 当记忆底座；按需填一个模型 key，左侧立刻解锁内置对话和自动记忆提炼 |

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/connect-panel.png" alt="一键接入面板：自动检测本机 Claude Code、Codex、Cursor 等客户端并支持复制个人上下文" />
      <br /><sub><b>一键接入本机 AI 工具</b>：自动检测已安装客户端，支持写前备份与网页 AI 上下文复制</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/workspace-dark.png" alt="深色纸面工作台：支持顶栏按钮或 /theme 随时切换深浅色" />
      <br /><sub><b>按需开启内置对话</b>：填 key 解锁左侧问答与记忆依据脚注，支持浅色 / 深色切换</sub>
    </td>
  </tr>
</table>

## 1 分钟上手（无需 API Key）

环境要求：[Git](https://git-scm.com) 与 [Node.js](https://nodejs.org)（22.19 及以上）。

**Windows（PowerShell）**

```powershell
irm https://raw.githubusercontent.com/jesko2004/assistant-app/main/scripts/install.ps1 | iex
```

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/jesko2004/assistant-app/main/scripts/install.sh | sh
```

安装完成后浏览器会自动打开 Nota 工作台：

1. **接入本机 AI**：点右上角 **接入 AI**，按需一键接入 Claude Code、Codex、Cursor、Claude Desktop 或 Antigravity（也可以在终端运行 `npm run connect -- --all`）。
2. **只读导入旧记忆**：切到 **导入旧记忆** 标签页（或发 `/import`、运行 `npm run import`），勾选导入各 Agent 原有的习惯与偏好，不用从零培养；原文件只读不改。
3. **手动补记与同步**：在右侧记忆活页点 **记一条**，写下偏好或项目背景，所有已接入的 AI 立刻生效。
4. **网页版 AI 兜底**：点 **复制上下文**（或发 `/copy`），直接粘贴给豆包、Kimi 或 ChatGPT。
5. **开启内置对话（可选）**：点页面上的 **配置模型 key**，填入 [DeepSeek](https://platform.deepseek.com/api_keys) 等模型 key，左侧立刻变成完整聊天系统。

日常启动方式：

- **Windows**：双击 `用户文件夹\assistant\app\start-assistant.bat`（托盘静默运行，无黑窗口）。
- **macOS / Linux**：运行 `cd ~/assistant/app && npm start`，按 `Ctrl+C` 或 `Q` 退出。

## 一键接入哪些 AI

| 客户端 | 接入方式 | 写入位置 / 说明 |
|---|---|---|
| **Claude Code** | 一键接入 / 复制 CLI 命令 | `~/.claude.json`（用户级全局生效） |
| **Codex** | 一键接入 / 复制 CLI 命令 | `~/.codex/config.toml` |
| **Cursor** | 一键接入 / 复制 JSON | `~/.cursor/mcp.json` |
| **Claude Desktop** | 一键接入 / 复制 JSON | 桌面端 `claude_desktop_config.json` |
| **Antigravity** | 一键接入 / 复制 JSON | `~/.gemini/config/mcp_config.json` |
| **Cherry Studio / 其他 MCP 客户端** | 复制 JSON | 支持任意 stdio MCP 客户端 |
| **豆包 / Kimi / ChatGPT 网页版** | 一键复制个人上下文 | 生成 10–20 行个人背景摘要，开新对话直接粘贴 |

完整工具清单（`get_profile`、`remember`、`recall`、`memory_timeline`、`forget`、`memory_history`、`undo_change` 及 `nota://about` 资源）与服务器远程 SSH 接入方式见 [docs/mcp.md](docs/mcp.md)。

## 特色 `/` 斜杠指令

在内置对话模式下，输入 `/` 弹出指令菜单，支持中文关键词过滤与 `Tab` 补全：

| 指令 | 作用 |
|---|---|
| `/memory [关键词]` | 查看记住了什么；带关键词时连同 Git 修改记录一起列出 |
| `/connect` | 打开接入其他 AI 面板 |
| `/copy` | 一键复制个人背景上下文 |
| `/back [更正内容]` | 撤回上一条回答，连同这一轮产生的记忆变化一起回滚 |
| `/undo` | 撤销最近一次记忆变化，对话内容不变 |
| `/incognito [on\|off]` | 开关不记模式（仅放内存，关掉后整段清掉） |

更多指令：`/about [关键词]` 筛选右侧活页，`/new` 开始新对话，`/export` 导出 Markdown 记忆档案，`/theme` 切换浅色 / 深色，`/stop`（或 `Esc`）打断回答，`/status` 查看状态与花费，`/help` 查看全部指令。

## 放到服务器上，24 小时在线

想在多台设备或手机上随时查看与管理记忆，可以部署到装有 Docker 的 Linux 服务器：

```bash
git clone https://github.com/jesko2004/assistant-app.git app
sudo sh app/deploy.sh
```

远程安全访问与每晚自动备份配置见 [docs/deploy.md](docs/deploy.md)。

## 可选内置对话模型

仅在开启 Nota 左侧内置对话时需要填写 API key；纯当跨 AI 记忆底座使用时完全不需要。

| 模型 | 说明 |
|---|---|
| **DeepSeek V4.1 Flash** | 默认推荐，完整测试过，网页搜索共用它的 key |
| **Kimi / MiniMax / 小米 MiMo** | 支持，国内直连 |
| **智谱 GLM / OpenAI / Claude / Gemini** | 支持，可在 `.env` 中通过 `PA_MODEL` 指定 |

## 数据与隐私

- 程序在 `assistant/app`，你的数据在旁边的 `assistant/data`：记忆、画像、聊天记录均为本地明文文件，组成一个独立 Git 仓库。
- 模型 key 保存在 `data/settings.json`，默认加入 `.gitignore`，不会进入 Git 历史，也不会随备份推送。
- 内置对话默认每天花费上限 1 美元，随时可通过 `/status` 查看。
- 更多安全设计细节见 [SECURITY.md](SECURITY.md)。

## 参与开发

- [docs/development.md](docs/development.md)：本地开发、代码规范与测试方式。
- [docs/plugins.md](docs/plugins.md)：如何扩展工具、渠道和后台服务。

## 许可

本项目基于 [MIT License](LICENSE) 开源。
