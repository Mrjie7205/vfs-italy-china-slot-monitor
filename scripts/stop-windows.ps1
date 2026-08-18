$ErrorActionPreference = "Stop"

$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$runtimeDir = Join-Path $projectRoot "runtime"
$pidPath = Join-Path $runtimeDir "service.pid"
$entryPath = Join-Path $projectRoot "monitor.mjs"

if (-not (Test-Path -LiteralPath $pidPath)) {
    Write-Host "没有发现正在运行的 VFS 后台。"
    exit 0
}

$savedPid = 0
if (-not [int]::TryParse((Get-Content -LiteralPath $pidPath -Raw).Trim(), [ref]$savedPid)) {
    Write-Host "后台进程记录无效；没有停止任何进程。" -ForegroundColor Yellow
    exit 1
}

$target = Get-CimInstance Win32_Process -Filter "ProcessId = $savedPid" -ErrorAction SilentlyContinue
if (-not $target) {
    Remove-Item -LiteralPath $pidPath -Force
    Write-Host "监测器已经停止，已清理过期记录。"
    exit 0
}

if ([string]::IsNullOrWhiteSpace($target.CommandLine) -or -not $target.CommandLine.Contains($entryPath)) {
    Write-Host "进程编号已被其他程序使用；为避免误关程序，本次未执行停止。" -ForegroundColor Yellow
    exit 1
}

Stop-Process -Id $savedPid
Start-Sleep -Milliseconds 500
Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
Write-Host "VFS 监测器已停止。"
