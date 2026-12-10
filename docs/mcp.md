# 把 Nota 记忆接到其他 AI 工具（MCP）

Nota 的本地记忆库通过标准 MCP（stdio）提供给其他 AI 工具使用，包括 **Claude Code**、**Codex**、**Cursor**、**Claude Desktop**、**Antigravity**、**Cherry Studio** 等。无需给 Nota 配置任何模型 API key 即可运行。

所有接入的工具共用你电脑上同一份 Markdown + Git 记忆库：在一个工具里记下的偏好和项目决定，切到另一个马上能读到；每次写入或作废都有 Git 提交记录，并在 Nota 网页工作台的记忆活页里标明来自哪个客户端，随时可改可撤。

## 最快接入方式：一键写入

在 Nota 网页工作台右上角点 **接入 AI**，或直接运行命令行工具：

```bash
# 查看本机扫描结果与各客户端接入命令
npm run connect

# 一键接入指定客户端（改写已有文件前自动生成 .nota-bak 备份）
npm run connect -- claude-code
npm run connect -- codex
npm run connect -- cursor

# 一键接入所有已检测到的本机客户端
npm run connect -- --all

# 只读预览本机 Claude Code / Codex / Cursor / Antigravity 旧记忆（不修改原文件）
npm run import

# 仅导入推荐的个人习惯与偏好（单次原子 Git 提交，可一键撤销）
npm run import -- --apply
```

不支持 MCP 的网页版 AI（豆包、Kimi、ChatGPT 等），可以在网页工作台点 **复制上下文**（或发 `/copy`），生成 10-20 行个人背景摘要直接粘贴。

## 提供哪些工具与资源

| 类型 | 名称 | 做什么 |
|---|---|---|
| Resource | `nota://about` | 用户的个人画像与最重要、最近的生效记忆摘要 |
| Tool | `get_profile` | 一次取回用户的基本画像和重点长期记忆（新对话开场推荐） |
| Tool | `remember` | 记住一件事。带上用户原话（`user_words`）会标成“亲口说” |
| Tool | `recall` | 按关键词查记忆；不带关键词列出最重要的几条 |
| Tool | `memory_timeline` | 按时间列出某个话题的偏好变化、原因和出处 |
| Tool | `forget` | 作废一条过期或错误的记忆（不会硬删除，可撤销） |
| Tool | `memory_history` | 查看最近的 Git 修改记录 |
| Tool | `undo_change` | 按提交编号撤销某一次修改 |

从外部工具写入的记忆会自动记录来源（如 `Claude Code 通过 MCP，2026-12-10`），并在记忆活页中显示对应的客户端来源标示。

## 手动配置示例

如果不想用一键写入，也可以把下面配置手动加入对应客户端（路径替换为你的实际安装位置）：

### Claude Code（CLI 命令或 `~/.claude.json`）

```bash
claude mcp add -s user nota -- node --disable-warning=ExperimentalWarning "C:/Users/你的用户名/assistant/app/src/mcp.ts"
```

### Codex（CLI 命令或 `~/.codex/config.toml`）

```toml
[mcp_servers.nota]
command = "node"
args = ["--disable-warning=ExperimentalWarning", "C:/Users/你的用户名/assistant/app/src/mcp.ts"]
```

### Cursor / Claude Desktop / Antigravity / Cherry Studio（JSON）

```json
{
  "mcpServers": {
    "nota": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "C:/Users/你的用户名/assistant/app/src/mcp.ts"]
    }
  }
}
```

数据默认在 `assistant/data`。如果要指向自定义目录，在配置里加 `"env": { "PA_DATA_DIR": "文件夹路径" }`。

## 记忆在服务器上

Nota 部署在 Linux 服务器上时，让本地客户端通过 SSH 启动远程 MCP 服务：

```json
{
  "mcpServers": {
    "nota": {
      "command": "ssh",
      "args": ["-i", "C:/Users/你的用户名/.ssh/你的密钥", "用户名@服务器地址", "cd ~/app && docker compose exec -T assistant node --disable-warning=ExperimentalWarning src/mcp.ts"]
    }
  }
}
```

## 注意

- Nota 网页工作台与多个外部 AI 客户端可以同时运行；写入记忆时带跨进程文件锁，不会撞编号。
- 外部 AI 改错或误删记忆时，随时可以在 Nota 网页的“记录”标签页一键撤销。
- 不要把服务器上的数据复制一份到本机再接 MCP，否则两份数据会各自演进、无法自动合并。
