# 把记忆接到别的 AI 应用（MCP）

助理的记忆可以通过 MCP 给别的 AI 应用用，比如 Claude 桌面版、Cursor、Cherry Studio，以及其他支持 MCP 的应用。它们和助理用的是同一份记忆：在别处记下的，助理这边也看得到；每次改动照样有记录，照样能在助理的“记忆”账本里撤销。

## 能做什么

| 工具 | 做什么 |
|---|---|
| `remember` | 记住一件事。带上用户的原话（`user_words`），会标成“亲口说” |
| `recall` | 按关键词查记忆；不带关键词就列出最重要的几条 |
| `memory_timeline` | 某个话题的偏好是怎么变的，按时间列出每一步、原因和出处 |
| `forget` | 作废一条记忆，要写原因，之后还能撤销 |
| `memory_history` | 看最近的修改记录 |
| `undo_change` | 撤销某一次修改 |

从别的应用记下的记忆，来源会写成“某某应用 通过 MCP”，在账本里一眼能看出来。

## 记忆在自己电脑上

助理装在电脑上（用 [README](../README.md) 里的一行命令装的）时，在应用的 MCP 设置里加一个服务。下面的路径换成你自己的：

```json
{
  "mcpServers": {
    "memory": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "C:/Users/你的用户名/assistant/app/src/mcp.ts"]
    }
  }
}
```

- **Claude 桌面版**：设置 → 开发者 → 编辑配置，把上面的内容合并进 `claude_desktop_config.json`，重启。
- **Cursor**：设置 → MCP → 添加，或者写进项目里的 `.cursor/mcp.json`。
- **Cherry Studio**：设置 → MCP 服务器 → 添加，类型选“标准输入输出（stdio）”，命令填 `node`，参数一行一个填上面两项。

数据默认在 `assistant/data`，和助理的一样。要用别的文件夹，在配置里加 `"env": { "PA_DATA_DIR": "文件夹路径" }`。

## 记忆在服务器上

助理部署在服务器上时，记忆在服务器的 Docker 卷里，电脑上没有。这时让应用通过 SSH 在服务器上启动 MCP 服务：

```json
{
  "mcpServers": {
    "memory": {
      "command": "ssh",
      "args": ["-i", "C:/Users/你的用户名/.ssh/你的密钥", "用户名@服务器地址", "cd ~/app && docker compose exec -T assistant node --disable-warning=ExperimentalWarning src/mcp.ts"]
    }
  }
}
```

这把密钥要能在服务器上执行命令。如果你按部署文档给 SSH 隧道建过一把只能转发端口的密钥，那把不行，要另建一把。

## 注意

- 助理和别的应用可以同时开着。两边同时写记忆时会排队，不会撞编号。
- 别的应用里的模型也能作废、撤销记忆。每次改动都有记录，改错了可以在助理的账本里撤销回来。
- 别把服务器上的数据复制到电脑上再接 MCP：两份数据会各改各的，对不上。
