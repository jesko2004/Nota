# Nota

一个轻量的自托管私人助理：一个 API key 就能跑，国内直接用。它记得的每件事，都摆在对话旁边的记忆活页里，看得见出处、改得回去。

![桌面双栏工作台：左侧无气泡笔记式对话与记忆依据，右侧实时同步的记忆活页](docs/images/workspace.png)

## 3 分钟上手

需要先装好 [Git](https://git-scm.com) 和 [Node.js](https://nodejs.org)（22.19 以上），再准备一个模型的 API key，推荐 [DeepSeek](https://platform.deepseek.com/api_keys)，充几块钱能用很久。

**Windows**：打开 PowerShell，粘贴这一行：

```powershell
irm https://raw.githubusercontent.com/jesko2004/assistant-app/main/scripts/install.ps1 | iex
```

**Mac、Linux**：打开终端，粘贴这一行：

```bash
curl -fsSL https://raw.githubusercontent.com/jesko2004/assistant-app/main/scripts/install.sh | sh
```

装好后浏览器会自动打开。第一次会让你填称呼、选模型、填 key，填完就能聊。

以后启动：

- **Windows**：双击 `用户文件夹\assistant\app\start-assistant.bat`。助理在右下角托盘里运行，没有黑窗口；右键图标可以打开、设置开机自动启动、退出。
- **Mac、Linux**：运行 `cd ~/assistant/app && npm start`，关闭时在那个窗口按 Ctrl+C 或 Q。

退出时助理会先把这段对话整理进记忆。再运行一次上面那行安装命令，就是更新到最新版。

## 它记得的事，你都管得了

很多助理都会说“我记住你了”，但你看不到它到底记了什么、凭什么这么说、记错了怎么撤。这里把记忆直接摊在明面上：

- **对话旁就是记忆活页**：宽屏打开时，右侧就是你的记忆活页，随对话自动更新（可随时收起，窄屏自动切为独立页）。回答下方写明依据，点一下就能在右侧直接跳到那条记忆的修改记录。
- **分得清来源**：每条记忆都标明是亲口说（实心点）、助理推断（空心圈）还是来自网页（小方块），亲口说的附上原话。来源由程序对照对话原文判断，不由模型自己编。
- **推断的要你过目**：助理自己推断出来、你没亲口说过的，先放进“待核实”，每周挑几条问你对不对；在右侧活页里也能随时点“对 / 不对”。
- **看得出怎么变的**：问“我对喝茶的看法是怎么变的”，助理会按时间讲清每一步和原因；活页里的“变化”一栏也能按话题展开完整时间线。
- **改得回去、不偷偷改**：每条记忆都是你本地 Git 仓库里的普通文字。记错了直接就地改写或作废，任何一次修改都能单独撤销；整轮回答说错了，发 `/back` 连同这一轮记下的东西一起撤回。新说法与旧记忆冲突、作废或改画像前，都会先问你。
- **不记模式与随时导出**：发 `/incognito` 开启不记模式，接下来的对话只放内存、不进记忆，关掉后整段清掉；发 `/export` 或点活页里的“导出”，随时带走一份能直接阅读的 Markdown 档案。
- **越用越干净**：每天自动找出重复和过期的记忆，等你确认再清理；你拒绝过的不会再反复问。

<table>
  <tr>
    <td width="46%" valign="top">
      <img src="docs/images/timeline.png" alt="偏好变化时间线：按时间列出记下、作废原因与当前生效版本" />
      <br /><sub>偏好变化时间线：每一步的出处与作废原因</sub>
    </td>
    <td width="54%" valign="top">
      <img src="docs/images/workspace-dark.png" alt="深色纸面工作台：支持顶栏按钮或 /theme 随时切换深浅色" />
      <br /><sub>深色工作台：默认跟随系统，也可随时手动切换</sub>
    </td>
  </tr>
</table>

### 键盘指令为主

在输入框打 `/` 弹出指令菜单，支持用中文关键词过滤和 `Tab` 补全，全程用键盘就能操作。三个核心指令最常用：

| 指令 | 做什么 |
|---|---|
| `/memory [关键词]` | 看记住了什么；带关键词时连修改记录一起看 |
| `/back [更正内容]` | 撤回上一条回答，这一轮的记忆变化也一起撤销；带上更正内容会接着回答 |
| `/undo` | 撤销最近一次记忆变化，对话不变 |

其他指令：`/new` 开始新对话，`/incognito` 开关不记模式，`/about [关键词]` 定位并筛选记忆活页，`/export` 导出记忆，`/theme` 切换深浅色，`/stop`（或按 `Esc`）打断回答，`/status` 看运行状况和花费，`/help` 看全部指令。

## 还能做什么

- **搜索和读网页**：问最新的事会自己去查，给它网址也能读。网页内容会被当作外部内容隔离，读过网页之后要改记忆会先问你，防止网页里藏着的指令借机改你的数据。
- **翻旧对话**：“上个月我们聊过的那家店叫什么”，它会去翻以前的聊天记录。
- **花费有上限**：每天默认最多花 1 美元，到了就暂停，第二天恢复。`/status` 能看到今天和最近 7 天花了多少。

## 放到服务器上，24 小时在线

电脑关了也想用、想在手机上用，就放到一台装了 Docker 的 Linux 服务器上：

```bash
git clone https://github.com/jesko2004/assistant-app.git app
sudo sh app/deploy.sh
```

第一次运行会自动生成访问口令并启动。怎么从电脑和手机安全地访问、怎么每晚备份，见 [docs/deploy.md](docs/deploy.md)。

## 模型

| 模型 | 说明 |
|---|---|
| DeepSeek V4.1 Flash | 默认，完整测试过，网页搜索也用它的 key |
| Kimi、MiniMax、小米 MiMo | 支持，没有完整测试 |
| 智谱 GLM（国际站）、OpenAI、Claude、Gemini | 支持，没有完整测试，国内网络可能连不上 |

用的不是 DeepSeek 时，网页搜索不可用，`/status` 里会写明。也可以在 `.env` 里用 `PA_MODEL` 指定别的模型。

## 数据在哪

- 程序在 `assistant/app`，你的数据在旁边的 `assistant/data`：记忆、画像、聊天记录、提示词都在里面，是一个 Git 仓库。
- key 存在 `data/settings.json`，这个文件不进 Git，也不会跟着备份推出去。
- 可以每晚自动把数据推到你自己的**私有**仓库做备份，见 [docs/deploy.md](docs/deploy.md)。
- 项目不提供任何服务器，不收集任何数据。模型的调用直接发给你选的服务商。

## 接到别的 AI 应用

记忆可以通过 MCP 接到 Claude 桌面版、Cursor、Cherry Studio 这类应用里，和助理共用同一份记忆：在哪边记的，两边都看得到，每次改动都能在活页里撤销。配置方法见 [docs/mcp.md](docs/mcp.md)。

## 参与开发

- [docs/development.md](docs/development.md)：怎么改代码、怎么确认没改坏。
- [docs/plugins.md](docs/plugins.md)：怎么新增工具、渠道和后台服务。

## 许可

[MIT](LICENSE)
