# 在 Windows 右下角托盘里运行助理：不留黑窗口，右键可以打开、设置开机自动启动、查看日志、退出。
# start-assistant.bat 会用它启动。加 -AutoStart 表示是开机自动启动的，不弹出浏览器。
# 这个文件要保存成带 BOM 的 UTF-8，否则 Windows 自带的 PowerShell 5.1 会读错中文。
param([switch]$AutoStart)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$scriptPath = $PSCommandPath
$appDir = Split-Path -Parent $PSScriptRoot
$logPath = Join-Path $appDir "assistant.log"
$iconPath = Join-Path $appDir "src\channels\web\icons\icon-32.png"
$shortcutPath = Join-Path ([Environment]::GetFolderPath("Startup")) "Nota.lnk"
$quitTimeoutSeconds = 180

# 先看环境变量，再看 .env，都没有就用默认值。
function Read-Setting([string]$name, [string]$fallback) {
	$fromEnv = [Environment]::GetEnvironmentVariable($name)
	if ($fromEnv) { return $fromEnv }
	$envFile = Join-Path $appDir ".env"
	if (Test-Path $envFile) {
		foreach ($line in Get-Content $envFile -Encoding UTF8) {
			if ($line -match "^\s*$name\s*=\s*(.+?)\s*$") { $v = ($Matches[1] -replace "\s+#.*$", "").Trim().Trim('"').Trim("'"); if ($v) { return $v } }
		}
	}
	return $fallback
}

# 带口令的网页地址，点开就能进。
function Get-PageUrl {
	$port = Read-Setting "PA_WEB_PORT" "8765"
	$token = Read-Setting "PA_WEB_TOKEN" ""
	$tokenFile = Join-Path $appDir ".web-token"
	if (-not $token -and (Test-Path $tokenFile)) { $token = (Get-Content $tokenFile -Raw).Trim() }
	$url = "http://127.0.0.1:$port/"
	if ($token) { $url += "#token=$([Uri]::EscapeDataString($token))" }
	return $url
}

function Open-Page { Start-Process (Get-PageUrl) }

# 只开一个托盘：已经开着时再启动，打开网页就好。
$created = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\PersonalAssistantTray", [ref]$created)
if (-not $created) {
	Open-Page
	return
}

# 启动助理：输出写进日志；它的输入接在这里，退出时关掉输入，助理就会整理完记忆再退出。
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = "cmd.exe"
$info.Arguments = "/d /c node --disable-warning=ExperimentalWarning src\web.ts > `"$logPath`" 2>&1"
$info.WorkingDirectory = $appDir
$info.UseShellExecute = $false
$info.RedirectStandardInput = $true
$info.CreateNoWindow = $true
$info.EnvironmentVariables["PA_TRAY"] = "1"
if ($AutoStart) { $info.EnvironmentVariables["PA_WEB_OPEN"] = "0" }
$process = [System.Diagnostics.Process]::Start($info)
$startedAt = Get-Date
$script:quitAt = $null

$tray = New-Object System.Windows.Forms.NotifyIcon
$bitmap = [System.Drawing.Bitmap]::FromFile($iconPath)
$tray.Icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
$tray.Text = "Nota"
$tray.Visible = $true

function Stop-Assistant {
	if ($script:quitAt) { return }
	$script:quitAt = Get-Date
	$tray.Text = "Nota：正在整理记忆"
	$tray.ShowBalloonTip(3000, "Nota", "正在整理这段对话的记忆，整理完会自己退出。", [System.Windows.Forms.ToolTipIcon]::Info)
	try { $process.StandardInput.Close() } catch {}
}

function Switch-AutoStart {
	if (Test-Path $shortcutPath) {
		Remove-Item $shortcutPath
	} else {
		$shell = New-Object -ComObject WScript.Shell
		$link = $shell.CreateShortcut($shortcutPath)
		$link.TargetPath = "powershell.exe"
		$link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -AutoStart"
		$link.WorkingDirectory = $appDir
		$link.Description = "开机时在托盘里启动 Nota"
		$link.Save()
	}
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = New-Object System.Windows.Forms.ToolStripMenuItem("打开 Nota")
$openItem.add_Click({ Open-Page })
$autoItem = New-Object System.Windows.Forms.ToolStripMenuItem("开机自动启动")
$autoItem.Checked = Test-Path $shortcutPath
$autoItem.add_Click({
	Switch-AutoStart
	$autoItem.Checked = Test-Path $shortcutPath
})
$logItem = New-Object System.Windows.Forms.ToolStripMenuItem("查看日志")
$logItem.add_Click({ if (Test-Path $logPath) { Start-Process notepad.exe $logPath } })
$quitItem = New-Object System.Windows.Forms.ToolStripMenuItem("退出")
$quitItem.add_Click({ Stop-Assistant })
[void]$menu.Items.Add($openItem)
[void]$menu.Items.Add($autoItem)
[void]$menu.Items.Add($logItem)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
[void]$menu.Items.Add($quitItem)
$tray.ContextMenuStrip = $menu
$tray.add_DoubleClick({ Open-Page })

# 每秒看一眼助理还在不在。退出了就收起图标；不是用户点的退出，就告诉用户去看日志。
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.add_Tick({
	if (-not $process.HasExited) {
		# 整理记忆卡住了，等太久就直接关掉。对话原文还在，下次不会丢。
		if ($script:quitAt -and ((Get-Date) - $script:quitAt).TotalSeconds -gt $quitTimeoutSeconds) {
			try { & taskkill.exe /T /F /PID $process.Id 2>$null | Out-Null } catch { try { $process.Kill() } catch {} }
		}
		return
	}
	$timer.Stop()
	# 刚启动就正常退出，是发现助理已经在运行，它自己会打开网页，不用提示。
	$alreadyRunning = ((Get-Date) - $startedAt).TotalSeconds -lt 15 -and $process.ExitCode -eq 0
	$tray.Visible = $false
	if (-not $script:quitAt -and -not $alreadyRunning) {
		[void][System.Windows.Forms.MessageBox]::Show("Nota 退出了，原因写在日志里：`n$logPath", "Nota")
	}
	$tray.Dispose()
	[System.Windows.Forms.Application]::Exit()
})
$timer.Start()

[System.Windows.Forms.Application]::Run()
$mutex.ReleaseMutex()
