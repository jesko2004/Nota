# 私人助理

一个轻量的私人助理：一个 key 就能跑，国内直接用。它记得的每件事，你都看得见出处、改得回去。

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

很多助理都会“记住你”，但你很难知道它记了什么、为什么这么说、记错了怎么改。这个助理把这些都摆在明面上：

- **回答带依据**：用到记忆时，回答下面会写明依据的是哪一条、什么时候记的。编造的依据会被自动去掉。
- **分得清来源**：每条新记忆都标明是你亲口说的、助理推断的，还是来自网页，亲口说的附上你的原话。这是程序对照对话原文判断的，不是助理自己说了算。
- **记忆看得见**：每条记忆都是普通文字，存在你自己的 Git 仓库里，每次改动都有记录。
- **记忆账本**：点网页上的“记忆”，能看到现在记得的每一条、每次修改的时间和原因，任何一次修改都能单独撤销，不只是最近一次。
- **看得出怎么变的**：问“我对喝茶的看法是怎么变的”，助理会按时间讲清每一步和原因；账本里的“变化”一栏也能看到每串偏好的前后版本。
- **改得回去**：记错了一键作废；改坏了一键撤销；整轮回答说错了，连同这一轮记下的东西一起撤回。
- **不偷偷改**：改你的画像（城市、作息这类）要先问你；你拒绝过的内容，不会在整理记忆时又被记回来。

三个指令就够用：

| 指令 | 做什么 |
|---|---|
| `/memory [关键词]` | 看记住了什么；带关键词时连修改记录一起看 |
| `/back [更正内容]` | 撤回上一条回答，这一轮的记忆变化也一起撤销；带上更正内容会接着回答 |
| `/undo` | 撤销最近一次记忆变化，对话不变 |

其他：`/new` 开始新对话，`/status` 看运行状况和花费，`/help` 看所有指令。网页上方也有对应的按钮。

## 还能做什么

- **搜索和读网页**：问最新的事会自己去查，给它网址也能读。网页内容会被当作外部内容隔离，读过网页之后要改记忆，会先问你，防止网页里藏着的指令借机改你的数据。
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

记忆可以通过 MCP 接到 Claude 桌面版、Cursor、Cherry Studio 这类应用里，和助理共用同一份记忆：在哪边记的，两边都看得到，每次改动都能在账本里撤销。配置方法见 [docs/mcp.md](docs/mcp.md)。

## 接下来

- 新旧说法矛盾时，先问你再改。

## 参与开发

- [docs/development.md](docs/development.md)：怎么改代码、怎么确认没改坏。
- [docs/plugins.md](docs/plugins.md)：怎么新增工具、渠道和后台服务。
