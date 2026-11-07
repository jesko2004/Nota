import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import { createWebPageTool, fetchWebPage, htmlToText, isPublicAddress } from "./web-page.ts";

let server: Server;
let base: string;
let routes: Record<string, (res: import("node:http").ServerResponse) => void>;
const allowAll = { isAllowedAddress: () => true };

beforeEach(async () => {
	routes = {};
	server = createServer((req, res) => {
		const route = routes[req.url ?? ""];
		if (route) route(res);
		else {
			res.writeHead(404);
			res.end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address && typeof address === "object");
	base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
	await new Promise((resolve) => server.close(resolve));
});

const html =
	(body: string, type = "text/html; charset=utf-8") =>
	(res: import("node:http").ServerResponse) => {
		res.writeHead(200, { "Content-Type": type });
		res.end(body);
	};

test("内网、本机、Tailscale 和云厂商元数据地址都不算公网", () => {
	for (const address of [
		"127.0.0.1",
		"10.1.2.3",
		"192.168.1.1",
		"172.20.0.1",
		"100.82.165.92",
		"169.254.169.254",
		"0.0.0.0",
		"::1",
		"fd00::1",
		"fe80::1",
		"::ffff:127.0.0.1",
	]) {
		assert.equal(isPublicAddress(address), false, address);
	}
	for (const address of ["8.8.8.8", "43.129.253.36", "2606:4700::1111"]) {
		assert.equal(isPublicAddress(address), true, address);
	}
});

test("默认不能读本机的网页，比如服务器上的助理自己", async () => {
	routes["/"] = html("<p>秘密</p>");
	await assert.rejects(fetchWebPage(`${base}/`), /不能访问内网地址 127\.0\.0\.1/);
	await assert.rejects(fetchWebPage("http://localhost:1/"), /不能访问内网地址/);
});

test("跳转到内网也拦得住", async () => {
	routes["/jump"] = (res) => {
		res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
		res.end();
	};
	await assert.rejects(
		fetchWebPage(`${base}/jump`, { isAllowedAddress: (address) => address === "127.0.0.1" }),
		/不能访问内网地址 169\.254\.169\.254/,
	);
});

test("只读 http 和 https，网址不能带密码", async () => {
	await assert.rejects(fetchWebPage("file:///etc/passwd", allowAll), /只能读 http 和 https/);
	await assert.rejects(fetchWebPage("ftp://example.com/", allowAll), /只能读 http 和 https/);
	await assert.rejects(fetchWebPage("https://user:pass@example.com/", allowAll), /不能带用户名和密码/);
	await assert.rejects(fetchWebPage("不是网址", allowAll), /网址格式不对/);
});

test("读出标题和正文，去掉脚本、样式和标签", async () => {
	routes["/a"] = html(
		"<html><head><title>茶叶&amp;市场</title><style>p{}</style></head><body><script>alert(1)</script><h1>标题</h1><p>白茶&nbsp;涨价</p><div>绿茶<br>稳定</div></body></html>",
	);
	const page = await fetchWebPage(`${base}/a`, allowAll);
	assert.equal(page.title, "茶叶&市场");
	assert.equal(page.text, "标题\n白茶 涨价\n绿茶\n稳定");
	assert.equal(page.truncated, false);
});

test("跟着正常的跳转走，最终地址也给出来", async () => {
	routes["/old"] = (res) => {
		res.writeHead(301, { Location: "/new" });
		res.end();
	};
	routes["/new"] = html("<p>新地址</p>");
	const page = await fetchWebPage(`${base}/old`, allowAll);
	assert.equal(page.url, `${base}/new`);
	assert.equal(page.text, "新地址");
});

test("GBK 编码的老网站不会乱码", async () => {
	routes["/gbk"] = (res) => {
		res.writeHead(200, { "Content-Type": "text/html" });
		res.end(Buffer.concat([Buffer.from('<meta charset="gb2312"><p>'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from("</p>")]));
	};
	assert.equal((await fetchWebPage(`${base}/gbk`, allowAll)).text, "中文");
});

test("不是网页的链接、打不开的网页都说清原因", async () => {
	routes["/pic"] = html("x", "image/png");
	await assert.rejects(fetchWebPage(`${base}/pic`, allowAll), /不是网页（image\/png）/);
	await assert.rejects(fetchWebPage(`${base}/missing`, allowAll), /状态码 404/);
});

test("正文太长只取前一部分，并告诉模型", async () => {
	routes["/long"] = html(`<p>${"字".repeat(30_000)}</p>`);
	const tool = createWebPageTool(allowAll);
	const result = await tool.definition.execute("t", { url: `${base}/long` }, undefined, undefined, undefined as never);
	const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
	assert.match(text, /正文太长，只取了前 20000 字/);
});

test("工具标成外部内容、只读；读不到时把原因告诉模型", async () => {
	const tool = createWebPageTool();
	assert.equal(tool.external, true);
	assert.equal(tool.tier, "L0");
	const result = await tool.definition.execute("t", { url: `${base}/x` }, undefined, undefined, undefined as never);
	assert.match(result.content.map((block) => (block.type === "text" ? block.text : "")).join(""), /没读到：不能访问内网地址/);
});

test("纯文字网页原样保留", () => {
	assert.deepEqual(htmlToText("<title> a  b </title>"), { title: "a b", text: "a b" });
});
