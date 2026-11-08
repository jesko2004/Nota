# 开发和测试

## 准备

```bash
git clone https://github.com/jesko2004/assistant-app.git app
cd app
npm install
```

开发要装全部依赖（`npm install`），普通用户的安装脚本只装运行要用的。`npm start` 用 Node 直接运行 `src/web.ts`，不经过编译。

在自己电脑上试的时候，用 `PA_DATA_DIR` 指向一个临时文件夹，别碰真实数据，比如 `PA_DATA_DIR=/tmp/pa-test npm start`。

## 改完代码怎么确认没坏

| 要确认什么 | 命令 | 花钱吗 |
|---|---|---|
| 类型、代码规范和全部自动测试 | `npm run check` | 不花 |
| 自动整理代码格式 | `npm run format` | 不花 |
| 用真实模型试几句话 | `npm run try -- "你好" "/status"` | 花一点 |
| 用真实模型跑评估集 | `npm run eval` | 花一点 |

推送到 GitHub 后，自动检查会再跑一遍 `npm run check` 的内容，并构建 Docker 镜像、确认它能启动。结果是绿色再部署。

## 测试分几层

大部分测试不需要打开网页，也不需要真实模型。

| 层 | 测什么 | 怎么做 |
|---|---|---|
| 单元测试 | 记忆、权限、花费这类逻辑 | `*.test.ts`，只用临时文件夹 |
| 核心测试 | 对话、命令和确认的完整流程 | 假模型加假渠道，见 `assistant.test.ts` |
| 真实模型 | 回答和提炼的质量 | `npm run eval`、`npm run try` |
| 人工验收 | 界面和实际使用的感受 | 只有界面相关的改动才需要打开网页 |

新增工具、渠道或后台服务的方法见 [plugins.md](plugins.md)。

配置都在 `src/config.ts` 里读取和检查，填错时启动就报错。新增配置项也要加在这里。

`npm run try` 默认用临时文件夹，不碰真实数据，结束后删除。加 `--data 文件夹` 可以把数据留下来，下次接着用。需要确认的操作会自动拒绝。
