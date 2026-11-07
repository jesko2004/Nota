# 新增工具、渠道和后台服务

助理的能力都通过插件登记，不用改核心代码。步骤只有两步：写一个插件文件，把它加进 `src/plugins/builtin.ts` 的列表。

| 类型 | 是什么 | 例子 | 怎么登记 |
|---|---|---|---|
| 工具 | 助理能做的事 | 记忆、搜索 | `api.registerTool` |
| 渠道 | 用户从哪里跟助理说话 | 网页、终端、聊天软件 | `api.registerChannel` |
| 后台服务 | 到点自己做的事 | 备份、心跳、提醒 | `api.registerService` |

接口定义都在 `src/plugins/api.ts`。

## 工具

```ts
export const weatherPlugin: Plugin = {
	id: "weather",
	register(api) {
		api.registerTool({ tier: "L0", definition: defineTool({ /* 名字、说明、参数、执行 */ }) });
	},
};
```

工具必须标明级别，不标启动时就报错：

| 级别 | 含义 | 运行时 |
|---|---|---|
| L0 | 只读 | 自动放行 |
| L1 | 能撤回的写 | 自动放行，记日志 |
| L2 | 对外或撤回不了 | 先问用户 |
| L3 | 禁止 | 一律拦截 |

所有调用都会自动进审计日志，插件不用自己写。

返回网页、邮件、文件这类别人写的内容时，加上 `external: true`。这样内容会被包上标记，告诉模型这不是用户的指令；读过之后，这段对话里的 L1 写操作也要用户确认；对话结束时提炼出的记忆会标明来源，也不采纳画像建议。

## 搜索服务

搜索工具背后可以接多家服务，按 `.env` 里 `PA_SEARCH_PROVIDERS` 的顺序尝试：前一家出错或搜不到，就换下一家。默认只有 `deepseek`，用的是模型同一个 key。

新增一家：在 `src/search/` 里写一个文件，实现 `SearchProvider`（`search` 返回标题、链接、摘要），再加进 `src/search/providers.ts` 的 `SEARCH_PROVIDERS`。每家都要用真实的 key 实测过再加。

## 后台服务

```ts
api.registerService({
	id: "reminder",
	start(assistant) { /* 启动定时器，记得 unref，不能拦住程序退出 */ },
	status: () => "提醒：正常", // 显示在 /status 里，没有可以不写
});
```

- 要写记忆或数据文件时，用 `assistant.exclusive` 排队，不能和对话同时进行。
- 有事要告诉用户时，调用 `api.context.alert`，用户下次说话时会看到。

## 渠道

渠道要做两件事：

1. 实现 `src/channel.ts` 里的 `Channel`：怎么发回复、发通知、问用户同意不同意。
2. 登记一个 `ChannelPlugin`：收到消息时调用 `host.assistant.handleMessage(text, channel)`。

```ts
api.registerChannel({
	id: "chat-app",
	async start(host) {
		// 连接聊天软件，收到消息就交给 host.assistant
		return { stop() { /* 断开连接 */ } };
	},
});
```

接入后在 `src/channels/contract.test.ts` 里加一个 `testChannelContract`，通过这一整套规则才算接好。规则包括用户能看到回复和通知，只有用户同意才算同意。

入口在 `src/web.ts` 和 `src/main.ts`，用 `runApp(["web"])` 选择启动哪些渠道。

## 现在不支持的

插件都和主程序一起编译、同权限运行，只能放在这个仓库里。不支持安装第三方插件：同权限运行的插件等于可以执行任意代码，要等防注入和权限隔离做完再考虑。
