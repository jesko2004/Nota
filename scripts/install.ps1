# 一条命令装好并启动助理（Windows）。在 PowerShell 里运行：
#   irm https://raw.githubusercontent.com/jesko2004/assistant-app/main/scripts/install.ps1 | iex
# 程序装在 用户文件夹\assistant\app，数据在旁边的 data；已经装过就更新到最新版。以后双击 app 里的 start-assistant.bat 启动。
# 可以用环境变量改：PA_HOME 安装位置，PA_REPO 代码仓库地址。
& {
	$ErrorActionPreference = "Stop"
	$repo = if ($env:PA_REPO) { $env:PA_REPO } else { "https://github.com/jesko2004/assistant-app.git" }
	# 数据默认放在程序文件夹旁边的 data，所以程序装进 assistant\app。
	$root = if ($env:PA_HOME) { $env:PA_HOME } else { Join-Path $HOME "assistant" }
	$dir = Join-Path $root "app"
	$minNode = [version]"22.19.0"

	if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
		Write-Host "还没装 Git。先运行：winget install Git.Git （或到 https://git-scm.com 下载），装好后重新打开 PowerShell 再运行这条命令。" -ForegroundColor Yellow
		return
	}
	$nodeOk = $false
	if (Get-Command node -ErrorAction SilentlyContinue) {
		$nodeVersion = [version](node -p "process.versions.node")
		$nodeOk = $nodeVersion -ge $minNode
	}
	if (-not $nodeOk) {
		Write-Host "需要 Node.js $minNode 以上。先运行：winget install OpenJS.NodeJS.LTS （或到 https://nodejs.org 下载），装好后重新打开 PowerShell 再运行这条命令。" -ForegroundColor Yellow
		return
	}

	if (Test-Path (Join-Path $dir ".git")) {
		Write-Host "已经装过，更新到最新版：$dir"
		git -C $dir pull --ff-only
	} else {
		Write-Host "下载到：$dir"
		git clone --depth 1 $repo $dir
	}
	if ($LASTEXITCODE -ne 0) {
		Write-Host "下载没成功，看上面的报错。" -ForegroundColor Yellow
		return
	}

	Push-Location $dir
	try {
		npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund
		if ($LASTEXITCODE -ne 0) {
			Write-Host "安装依赖没成功，看上面的报错。国内网络慢可以先运行：npm config set registry https://registry.npmmirror.com" -ForegroundColor Yellow
			return
		}
		Write-Host ""
		Write-Host "装好了。以后双击 $dir\start-assistant.bat 就能启动。" -ForegroundColor Green
		Write-Host "现在启动，浏览器会自动打开；不用填 API key 也能直接接入其他 AI、导入旧记忆、查改记忆，想内置聊天时再按需配 key。"
		npm.cmd start -s
	} finally {
		Pop-Location
	}
}
