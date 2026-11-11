# 部署到服务器

部署后助理 24 小时在线，电脑关了也能用，手机也能打开。服务器和 API key 都是你自己的，项目本身不提供任何服务。

## 需要准备

- 一台 Linux 服务器，装好 Git 和 Docker。
- 一个模型的 API key，推荐 DeepSeek。
- 一个私有 Git 仓库，用来备份（强烈建议）。

## 第一步：启动

```bash
git clone https://github.com/jesko2004/assistant-app.git app
sudo sh app/deploy.sh
```

第一次运行会自动生成 `app/.env`，里面有随机的访问口令和服务器的时区，然后构建并启动助理。结束时会显示一次访问口令，记下来；忘了可以在 `.env` 的 `PA_WEB_TOKEN` 里查。

key 不用现在填：第一次打开网页时，设置页会让你填称呼、选模型、填 key，试通了才保存。也可以直接写进 `.env` 的 `DEEPSEEK_API_KEY`，再运行一次 `sudo sh app/deploy.sh`；`.env` 里的 key 优先。

## 第二步：从电脑或手机访问

端口只开放给服务器本机，不要直接暴露到公网：现在的连接没有加密，口令会被看到。选一种方式：

**SSH 隧道（最简单，适合电脑）**

```bash
ssh -L 8765:127.0.0.1:8765 用户名@服务器地址
```

然后打开 `http://127.0.0.1:8765/`，输入口令。

**Tailscale（适合手机）**

服务器和手机都装上 Tailscale 并登录同一个账号，流量是加密的。

1. 在服务器上运行 `sudo tailscale serve --bg --http=8765 localhost:8765`，它会打印一个地址，比如 `http://my-server.tail1234.ts.net:8765/`。这个设置重启后还在，SSH 隧道可以继续用。
2. 在 `.env` 里写 `PA_WEB_ALLOWED_HOSTS=my-server.tail1234.ts.net:8765`。
3. 运行 `sudo sh app/deploy.sh`，手机打开打印出来的地址，输入口令。

要用名字访问。用 `100.x` 开头的地址会得到 `404 page not found`。

iPhone 的中国区 App Store 没有官方 Tailscale，要用外区账号下载，开发者是 Tailscale Inc.。

**手机上像 App 一样用**：打开网页后，iPhone 在 Safari 里点“分享”→“添加到主屏幕”，安卓在浏览器菜单里点“添加到主屏幕”或“安装应用”。之后从桌面图标打开，没有浏览器地址栏。第一次从图标打开要再输一次口令。

## 第三步：每晚备份

数据都在 Docker 卷里，服务器坏了就没了，所以要备份到别处。**仓库必须是私有的**：里面有你所有的记忆和聊天记录。key 不在里面。

在 `.env` 里填：

```bash
PA_BACKUP_REMOTE=https://用户名:令牌@代码托管网站/你的仓库.git
```

再运行一次 `sudo sh app/deploy.sh`。每天 3 点会自动提交并推送，可以用 `PA_BACKUP_HOUR` 改时间。`/status` 里能看到上次备份的结果，失败了助理也会在你下次说话时告诉你。

## 第四步：掉线通知（选做）

到 Healthchecks 这类在线监控服务建一个检查，把地址填进 `PA_HEARTBEAT_URL`。助理每 5 分钟报一次平安，收不到时监控服务会通知你。

## 搬家：把电脑上的数据搬到服务器

数据要在助理第一次启动前放进卷里，所以这时**先不要**运行 `deploy.sh`：

1. 在电脑上把数据推到私有仓库。
2. 在服务器上 `git clone` 项目后，`cp app/.env.example app/.env`，填好 `PA_WEB_TOKEN`（用 `openssl rand -hex 32` 生成）、`TZ` 和 `PA_BACKUP_REMOTE`。
3. 把数据克隆进卷，再启动：

```bash
cd app
docker compose run --rm assistant sh -c 'git clone "$PA_BACKUP_REMOTE" /data && git -C /data remote set-url origin 不带令牌的仓库地址'
sudo sh deploy.sh
```

卷必须是空的，克隆才能成功。第二段 `git` 命令是把令牌从数据卷的 Git 配置里删掉。

## 平时维护

在 `app` 文件夹里运行：

| 要做的事 | 命令 |
|---|---|
| 看运行状况和花费 | 在助理里发 `/status` |
| 看日志 | `docker compose logs -f` |
| 更新到最新代码并重启 | `sudo sh deploy.sh` |
| 停止（会先整理记忆） | `docker compose stop` |
| 换模型或 key | 改 `.env` 的 `PA_MODEL`、`DEEPSEEK_API_KEY` 后 `sudo sh deploy.sh`；或者 `docker compose exec assistant rm /data/settings.json` 后 `docker compose restart`，重新走一遍设置页 |
| 改画像（城市、作息等） | 直接跟助理说，它会问你要不要改；也可以 `docker compose cp assistant:/data/profile.json .` 改完再 `cp` 回去 |

## 注意

- 同一份数据只能运行一个助理。上云后，电脑上就不要再开了，否则记忆编号会冲突。
- 不要把 8765 端口直接开放到公网，用上面的 SSH 隧道或 Tailscale。
