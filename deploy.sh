#!/bin/sh
# 在服务器上启动或更新助理。第一次：git clone 下来后运行 sh deploy.sh；以后每次更新也运行它。
# 重启前助理会先整理记忆。需要 Docker；不是 root 时用 sudo sh deploy.sh。
set -e
cd "$(dirname "$0")"

# 第一次部署：没有 .env 就建一个，自动生成访问口令。key 不用填，打开网页时在设置页填。
if [ ! -f .env ]; then
	cp .env.example .env
	if command -v openssl >/dev/null 2>&1; then
		token="$(openssl rand -hex 32)"
	else
		token="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
	fi
	# 用服务器的时区；查不到就按北京时间。
	zone="$(cat /etc/timezone 2>/dev/null || timedatectl show -p Timezone --value 2>/dev/null || true)"
	[ -n "$zone" ] && [ "$zone" != "Etc/UTC" ] && [ "$zone" != "UTC" ] || zone="Asia/Shanghai"
	sed -i "s|^PA_WEB_TOKEN=.*|PA_WEB_TOKEN=$token|; s|^TZ=.*|TZ=$zone|" .env
	chmod 600 .env
	first_run=1
fi

git pull --ff-only
if ! APP_VERSION="$(git rev-parse --short HEAD)" docker compose up -d --build --wait --wait-timeout 180; then
	docker compose logs --tail 30
	echo "更新失败：助理没有正常启动，看上面的日志。"
	exit 1
fi
docker compose logs --tail 5
echo "更新完成，现在是 $(git log -1 --format='%h %s')"

if [ -n "${first_run:-}" ]; then
	echo ""
	echo "第一次部署完成。已生成 .env，时区 $zone。"
	echo "访问口令（只在这里显示一次，忘了可以在 .env 的 PA_WEB_TOKEN 里查）："
	echo "  $token"
	echo "助理只开放给服务器本机。从电脑访问：ssh -L 8765:127.0.0.1:8765 用户名@服务器地址，"
	echo "再打开 http://127.0.0.1:8765/ 输入口令即可进入 Nota 工作台（不用 key 也能管理记忆，需要内置对话时再按需配 key）。手机访问见 docs/deploy.md。"
fi
