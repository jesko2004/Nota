#!/bin/sh
# 一条命令装好并启动助理（Mac、Linux）。在终端里运行：
#   curl -fsSL https://raw.githubusercontent.com/jesko2004/assistant-app/main/scripts/install.sh | sh
# 程序装在 ~/assistant/app，数据在旁边的 data；已经装过就更新到最新版。以后在 app 里运行 npm start 启动。
# 可以用环境变量改：PA_HOME 安装位置，PA_REPO 代码仓库地址。
set -e

REPO="${PA_REPO:-https://github.com/jesko2004/assistant-app.git}"
# 数据默认放在程序文件夹旁边的 data，所以程序装进 assistant/app。
DIR="${PA_HOME:-$HOME/assistant}/app"
MIN_NODE="22.19.0"

if ! command -v git >/dev/null 2>&1; then
	echo "还没装 Git。Mac 运行 xcode-select --install，Linux 用系统的包管理器装 git，然后再运行这条命令。"
	exit 1
fi
if ! command -v node >/dev/null 2>&1 || ! node -e "
	const [a, b, c] = process.versions.node.split('.').map(Number);
	const [x, y, z] = '$MIN_NODE'.split('.').map(Number);
	process.exit(a > x || (a === x && (b > y || (b === y && c >= z))) ? 0 : 1);
"; then
	echo "需要 Node.js $MIN_NODE 以上。到 https://nodejs.org 下载，或者用 nvm、Homebrew 安装，然后再运行这条命令。"
	exit 1
fi

if [ -d "$DIR/.git" ]; then
	echo "已经装过，更新到最新版：$DIR"
	git -C "$DIR" pull --ff-only
else
	echo "下载到：$DIR"
	git clone --depth 1 "$REPO" "$DIR"
fi

cd "$DIR"
if ! npm ci --omit=dev --ignore-scripts --no-audit --no-fund; then
	echo "安装依赖没成功，看上面的报错。国内网络慢可以先运行：npm config set registry https://registry.npmmirror.com"
	exit 1
fi

echo ""
echo "装好了。以后运行 cd $DIR && npm start 就能启动。"
echo "现在启动，浏览器会自动打开；不用填 API key 也能直接接入其他 AI、导入旧记忆、查改记忆，想内置聊天时再按需配 key。"
# 用 curl ... | sh 运行时，标准输入是下载下来的脚本，要换成键盘，Ctrl+C 和 Q 才能用。
if (: </dev/tty) 2>/dev/null; then exec npm start -s </dev/tty; fi
exec npm start -s
