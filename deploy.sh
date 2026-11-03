#!/bin/sh
# 在服务器上更新到最新代码并重启，重启前助理会先整理记忆。用法：sudo sh deploy.sh
set -e
cd "$(dirname "$0")"

git pull --ff-only
if ! APP_VERSION="$(git rev-parse --short HEAD)" docker compose up -d --build --wait --wait-timeout 180; then
	docker compose logs --tail 30
	echo "更新失败：助理没有正常启动，看上面的日志。"
	exit 1
fi
docker compose logs --tail 5
echo "更新完成，现在是 $(git log -1 --format='%h %s')"
