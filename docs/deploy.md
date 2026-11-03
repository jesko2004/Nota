# 部署到服务器

部署后助理 24 小时在线，电脑关了也能用，手机也能打开。服务器和 API key 都是你自己的，项目本身不提供任何服务。

## 需要准备

- 一台 Linux 服务器，装好 Docker。
- DeepSeek 的 API key。
- 一个私有 Git 仓库，用来备份（强烈建议）。

## 第一步：启动

把项目放到服务器上，然后：

```bash
cd app
cp .env.example .env
openssl rand -hex 32   # 生成访问口令，填进 .env 的 PA_WEB_TOKEN
nano .env              # 再填上 DEEPSEEK_API_KEY 和 TZ（时区）
docker compose up -d --build
docker compose logs -f
```

看到“已连接”就成功了。第一次运行会自动建好数据仓库。

## 第二步：填写画像

镜像里没有编辑器，所以把文件拿出来改，再放回去：

```bash
docker compose cp assistant:/data/profile.json profile.json
nano profile.json      # 把名字和城市改成你的
docker compose cp profile.json assistant:/data/profile.json
```

改完下一句话就生效，不用重启。

## 第三步：从电脑或手机访问

端口只开放给服务器本机，不要直接暴露到公网：现在的连接没有加密，口令会被看到。选一种方式：

**SSH 隧道（最简单，适合电脑）**

```bash
ssh -L 8765:127.0.0.1:8765 用户名@服务器地址
```

然后打开 `http://127.0.0.1:8765/`，输入口令。

**Tailscale（适合手机）**

服务器和手机都装上 Tailscale 并登录同一个账号，流量是加密的。

1. 在服务器上运行 `sudo tailscale serve --bg --http=8765 localhost:8765`，它会打印一个地址，比如 `http://my-server.tail1234.ts.net:8765/`。这个设置重启后还在，也不用改 `docker-compose.yml`，SSH 隧道可以继续用。
2. 在 `.env` 里写 `PA_WEB_ALLOWED_HOSTS=my-server.tail1234.ts.net:8765`。
3. 运行 `docker compose up -d`，手机打开打印出来的地址，输入口令。

要用名字访问。用 `100.x` 开头的地址会得到 `404 page not found`。

iPhone 的中国区 App Store 没有官方 Tailscale，要用外区账号下载，开发者是 Tailscale Inc.。

## 第四步：每晚备份

数据都在 Docker 卷里，服务器坏了就没了，所以要备份到别处。**仓库必须是私有的**：里面有你所有的记忆和聊天记录。

在 `.env` 里填：

```bash
PA_BACKUP_REMOTE=https://用户名:令牌@代码托管网站/你的仓库.git
```

每天 3 点会自动提交并推送，可以用 `PA_BACKUP_HOUR` 改时间。

## 第五步：掉线通知（选做）

到 Healthchecks 这类在线监控服务建一个检查，把地址填进 `PA_HEARTBEAT_URL`。助理每 5 分钟报一次平安，收不到时监控服务会通知你。

## 搬家：把电脑上的数据搬到服务器

服务器第一次启动前，把数据放进卷里。先在电脑上把数据推到私有仓库，填好 `.env` 里的 `PA_BACKUP_REMOTE`，再在服务器上：

```bash
docker compose run --rm assistant sh -c 'git clone "$PA_BACKUP_REMOTE" /data && git -C /data remote set-url origin 不带令牌的仓库地址'
docker compose up -d
```

卷必须是空的，这条命令才能成功。第二段 `git` 命令是把令牌从数据卷的 Git 配置里删掉。

## 平时维护

| 要做的事 | 命令 |
|---|---|
| 看运行状况 | 在助理里发 `/status` |
| 看日志 | `docker compose logs -f` |
| 更新到最新代码并重启 | `sudo sh deploy.sh` |
| 停止（会先整理记忆） | `docker compose stop` |

## 注意

- 同一份数据只能运行一个助理。上云后，电脑上就不要再开了，否则记忆编号会冲突。
- 现在助理只有记忆工具。以后接入网页、邮件这些外部内容之前，要先做防注入加固。
