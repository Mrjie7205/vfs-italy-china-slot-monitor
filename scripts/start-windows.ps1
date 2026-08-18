param(
    [switch]$NoOpen
)

$ErrorActionPreference = "Stop"

$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$dashboardUrl = "http://127.0.0.1:8787"
$entryPath = Join-Path $projectRoot "monitor.mjs"
$configPath = Join-Path $projectRoot "config.json"
$configExamplePath = Join-Path $projectRoot "config.example.json"
$logDir = Join-Path $projectRoot "logs"
$runtimeDir = Join-Path $projectRoot "runtime"
$pidPath = Join-Path $runtimeDir "service.pid"

function Test-Dashboard {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "$dashboardUrl/api/status" -TimeoutSec 2
        return $response.StatusCode -eq 200
    }
    catch {
        return $false
    }
}

if (Test-Dashboard) {
    Write-Host "VFS 监测器已经在后台运行，正在打开控制台。"
    if (-not $NoOpen) { Start-Process $dashboardUrl }
    exit 0
}

if (Test-Path -LiteralPath $pidPath) {
    $existingPid = 0
    if ([int]::TryParse((Get-Content -LiteralPath $pidPath -Raw).Trim(), [ref]$existingPid)) {
        $existingProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $existingPid" -ErrorAction SilentlyContinue
        if ($existingProcess -and $existingProcess.CommandLine -and $existingProcess.CommandLine.Contains($entryPath)) {
            Write-Host "VFS 监测器正在启动，请稍候……"
            for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
                if (Test-Dashboard) {
                    if (-not $NoOpen) { Start-Process $dashboardUrl }
                    exit 0
                }
                Start-Sleep -Milliseconds 500
            }
            Write-Host "后台进程存在但控制台没有响应，请让 Codex 执行停止后再重启。" -ForegroundColor Yellow
            exit 1
        }
    }
    Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
}

$nodeCommand = Get-Command "node.exe" -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    Write-Host "未检测到 Node.js 20 或更高版本。" -ForegroundColor Yellow
    Write-Host "官方下载地址：https://nodejs.org/"
    exit 1
}

Set-Location -LiteralPath $projectRoot
New-Item -ItemType Directory -Force -Path $logDir, $runtimeDir | Out-Null

if (-not (Test-Path -LiteralPath $configPath)) {
    Copy-Item -LiteralPath $configExamplePath -Destination $configPath
    Write-Host "已从安全默认模板创建 config.json。"
}

$stdoutPath = Join-Path $logDir "service-out.log"
$stderrPath = Join-Path $logDir "service-error.log"
$quotedEntry = '"' + $entryPath + '"'
$process = Start-Process `
    -FilePath $nodeCommand.Source `
    -ArgumentList $quotedEntry `
    -WorkingDirectory $projectRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutPath `
    -RedirectStandardError $stderrPath `
    -PassThru

Set-Content -LiteralPath (Join-Path $runtimeDir "service.pid") -Value $process.Id -Encoding ascii

for ($attempt = 0; $attempt -lt 60; $attempt += 1) {
    if (Test-Dashboard) {
        Write-Host "VFS 监测器已在后台启动：正常 Chrome 低频值守模式。"
        if (-not $NoOpen) { Start-Process $dashboardUrl }
        exit 0
    }
    if ($process.HasExited) { break }
    Start-Sleep -Milliseconds 500
    $process.Refresh()
}

Write-Host "服务未能正常启动，请查看 logs\service-error.log。" -ForegroundColor Red
exit 1
