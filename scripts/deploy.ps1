param(
    [ValidateSet("install", "update", "uninstall", "print-config")]
    [string]$Action = "install",
    [switch]$PurgeConfig
)

$ErrorActionPreference = "Stop"
$AppName = "sui-mcp"
$MinNodeMajor = 24
$NodeMajor = if ($env:SUI_MCP_NODE_MAJOR) { $env:SUI_MCP_NODE_MAJOR } else { "26" }
$InstallRoot = if ($env:SUI_MCP_HOME) { $env:SUI_MCP_HOME } else { Join-Path (Get-Location).Path "sui-mcp" }
$InstallRoot = [System.IO.Path]::GetFullPath($InstallRoot)
$AppDir = Join-Path $InstallRoot "app"
$RuntimeDir = Join-Path $InstallRoot "runtime"
$BinDir = if ($env:SUI_MCP_BIN_DIR) { [System.IO.Path]::GetFullPath($env:SUI_MCP_BIN_DIR) } else { Join-Path $InstallRoot "bin" }
$ConfigDir = if ($env:SUI_MCP_CONFIG_DIR) { [System.IO.Path]::GetFullPath($env:SUI_MCP_CONFIG_DIR) } else { Join-Path $InstallRoot "config" }
$ConfigFile = Join-Path $ConfigDir "masters.json"
$CommandPath = Join-Path $BinDir "sui-mcp.cmd"
$ScriptRoot = Split-Path -Parent $PSScriptRoot

function Write-Log([string]$Message) {
    Write-Host "[$AppName] $Message"
}

function Stop-WithError([string]$Message) {
    throw "[$AppName] $Message"
}

function Get-NodeMajor([string]$NodePath) {
    try {
        return [int](& $NodePath -p "Number(process.versions.node.split('.')[0])")
    } catch {
        return 0
    }
}

function Test-NodeLts([string]$NodePath) {
    try {
        $Major = Get-NodeMajor $NodePath
        $IsLts = (& $NodePath -p "Boolean(process.release.lts)").Trim()
        return ($Major -ge $MinNodeMajor -and $IsLts -eq "true")
    } catch {
        return $false
    }
}

function Get-Architecture {
    # 使用操作系统架构而非当前 PowerShell 进程架构，避免 ARM64 上的 x64 仿真进程误判。
    try {
        $OsArchitecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
        if ($OsArchitecture -eq "X64") { return "x64" }
        if ($OsArchitecture -eq "Arm64") { return "arm64" }
    } catch {
        # 旧版运行时回退到环境变量识别。
    }
    if ($env:PROCESSOR_ARCHITEW6432 -eq "ARM64" -or $env:PROCESSOR_ARCHITECTURE -eq "ARM64") {
        return "arm64"
    }
    if ($env:PROCESSOR_ARCHITEW6432 -eq "AMD64" -or $env:PROCESSOR_ARCHITECTURE -eq "AMD64") {
        return "x64"
    }
    Stop-WithError "暂不支持此 Windows CPU 架构；当前支持 x64，ARM64 需 Node.js 官方发行包可用。"
}

function Ensure-Node {
    $ExistingNode = Get-Command node -ErrorAction SilentlyContinue
    if ($ExistingNode -and (Test-NodeLts $ExistingNode.Source)) {
        $script:NodeExe = $ExistingNode.Source
        Write-Log "使用现有 Node.js $(& $script:NodeExe --version)。"
        return
    }

    $Arch = Get-Architecture
    $BaseUrl = "https://nodejs.org/dist/latest-v$NodeMajor.x"
    $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sui-mcp-node-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
    try {
        Write-Log "从 Node.js 官方发行源下载 v$NodeMajor LTS。"
        $ChecksumsPath = Join-Path $TempDir "SHASUMS256.txt"
        Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/SHASUMS256.txt" -OutFile $ChecksumsPath
        $ArchiveName = "node-v$NodeMajor.0.0-win-$Arch.zip"
        $ChecksumLine = Get-Content $ChecksumsPath | Where-Object { $_ -match "node-v\d+\.\d+\.\d+-win-$Arch\.zip$" } | Select-Object -Last 1
        if (-not $ChecksumLine) {
            Stop-WithError "官方发行清单中没有找到 Windows $Arch 的 Node.js 安装包。"
        }
        $ChecksumParts = $ChecksumLine.Trim() -split "\s+"
        $ExpectedHash = $ChecksumParts[0]
        $ArchiveName = $ChecksumParts[-1]
        $ArchivePath = Join-Path $TempDir $ArchiveName
        Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/$ArchiveName" -OutFile $ArchivePath
        $ActualHash = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($ActualHash -ne $ExpectedHash.ToLowerInvariant()) {
            Stop-WithError "Node.js 安装包 SHA-256 校验失败。"
        }

        Expand-Archive -Path $ArchivePath -DestinationPath $TempDir -Force
        $ExtractedDir = Join-Path $TempDir ([System.IO.Path]::GetFileNameWithoutExtension($ArchiveName))
        if (-not (Test-Path (Join-Path $ExtractedDir "node.exe"))) {
            Stop-WithError "Node.js 解压后未找到 node.exe。"
        }
        New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
        $RuntimeTarget = Join-Path $RuntimeDir (Split-Path -Leaf $ExtractedDir)
        if (Test-Path $RuntimeTarget) {
            Remove-Item $RuntimeTarget -Recurse -Force
        }
        Move-Item $ExtractedDir $RuntimeTarget
        $script:NodeExe = Join-Path $RuntimeTarget "node.exe"
        Write-Log "Node.js $(& $script:NodeExe --version) 已安装，SHA-256 已校验。"
    } finally {
        if (Test-Path $TempDir) {
            Remove-Item $TempDir -Recurse -Force
        }
    }
}

function Write-Launcher {
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
    $NodeDir = Split-Path -Parent $script:NodeExe
    $TempLauncher = Join-Path $BinDir ("sui-mcp.tmp." + [guid]::NewGuid().ToString("N"))
    try {
        # Build the CMD launcher without a PowerShell here-string so this remains
        # parseable by Windows PowerShell 5.1 as well as PowerShell 7.
        $Launcher = @(
            "@echo off"
            "set `"PATH=$NodeDir;%PATH%`""
            "cd /d `"$InstallRoot`""
            "`"$script:NodeExe`" `"$AppDir\dist\index.js`" --config `"$ConfigFile`" %*"
        ) -join "`r`n"
        Set-Content -Path $TempLauncher -Value $Launcher -Encoding ASCII
        Move-Item -Path $TempLauncher -Destination $CommandPath -Force
    } finally {
        if (Test-Path $TempLauncher) {
            Remove-Item $TempLauncher -Force
        }
    }
}
function Install-App {
    if (-not (Test-Path (Join-Path $ScriptRoot "package.json"))) {
        Stop-WithError "请在 sui-mcp 仓库目录中运行 scripts\deploy.ps1。"
    }
    if (-not (Test-Path (Join-Path $ScriptRoot "src\index.ts"))) {
        Stop-WithError "未找到 TypeScript 源码。"
    }

    Ensure-Node
    $NodeDir = Split-Path -Parent $script:NodeExe
    $env:PATH = "$NodeDir;$env:PATH"
    $Npm = Join-Path $NodeDir "npm.cmd"
    if (-not (Test-Path $Npm)) {
        Stop-WithError "未找到 npm.cmd。"
    }

    Write-Log "安装依赖并编译 TypeScript。"
    Push-Location $ScriptRoot
    try {
        & $Npm install --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { Stop-WithError "npm install 失败，退出码：$LASTEXITCODE" }
        & $Npm run build
        if ($LASTEXITCODE -ne 0) { Stop-WithError "TypeScript 编译失败，退出码：$LASTEXITCODE" }
    } finally {
        Pop-Location
    }

    New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
    $StageDir = Join-Path $InstallRoot ("app.tmp." + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
    try {
        Copy-Item (Join-Path $ScriptRoot "package.json") $StageDir
        $LockFile = Join-Path $ScriptRoot "package-lock.json"
        if (Test-Path $LockFile) {
            Copy-Item $LockFile $StageDir
        }
        Copy-Item (Join-Path $ScriptRoot "dist") $StageDir -Recurse
        Push-Location $StageDir
        try {
            if (Test-Path (Join-Path $StageDir "package-lock.json")) {
                & $Npm ci --omit=dev --ignore-scripts --no-audit --no-fund
            } else {
                & $Npm install --omit=dev --ignore-scripts --no-audit --no-fund
            }
            if ($LASTEXITCODE -ne 0) { Stop-WithError "生产依赖安装失败，退出码：$LASTEXITCODE" }
        } finally {
            Pop-Location
        }

        # 保留旧版本备份，直到程序切换、启动器写入和配置初始化全部成功。
        $BackupDir = Join-Path $InstallRoot ("app.backup." + [guid]::NewGuid().ToString("N"))
        $HadPrevious = Test-Path $AppDir
        if ($HadPrevious) {
            Move-Item $AppDir $BackupDir
        }
        try {
            Move-Item $StageDir $AppDir
            Write-Launcher
            New-Item -ItemType Directory -Path (Split-Path -Parent $ConfigFile) -Force | Out-Null
            if (-not (Test-Path $ConfigFile)) {
                Copy-Item (Join-Path $ScriptRoot "config\masters.example.json") $ConfigFile
                Write-Log "已创建初始配置：$ConfigFile"
            } else {
                Write-Log "保留现有配置：$ConfigFile"
            }
        } catch {
            $InstallError = $_
            if (Test-Path $AppDir) {
                Remove-Item $AppDir -Recurse -Force
            }
            if ($HadPrevious -and (Test-Path $BackupDir)) {
                try {
                    Move-Item $BackupDir $AppDir
                } catch {
                    Stop-WithError "安装失败，且旧版本恢复失败；旧版本备份位于：$BackupDir"
                }
            } elseif (Test-Path $CommandPath) {
                Remove-Item $CommandPath -Force
            }
            throw $InstallError
        }
        if (Test-Path $BackupDir) {
            try {
                Remove-Item $BackupDir -Recurse -Force -ErrorAction Stop
                Write-Log "旧版本备份已清理。"
            } catch {
                # A running MCP process may keep native modules in the previous app
                # directory locked on Windows. Cleanup must not turn a successful
                # deployment into a reported failure or trigger a rollback.
                Write-Log "警告：新版已部署成功，但旧版本备份暂时无法清理；可能仍有进程占用文件。备份保留在：$BackupDir"
            }
        }
    } finally {
        if (Test-Path $StageDir) {
            Remove-Item $StageDir -Recurse -Force
        }
    }

    Write-Log "安装完成：$CommandPath"
    Write-Log "下一步：编辑 $ConfigFile，启用并配置需要连接的 Master。"
    Write-Log "然后在本机终端执行：`"$CommandPath`" credentials set <master-id>"
    Write-Log "将以下通用 STDIO 配置片段加入 AI 客户端的 MCP 设置（客户端配置文件位置因产品而异）："
    Print-ClientConfig
}

function Uninstall-App {
    if (Test-Path $CommandPath) { Remove-Item $CommandPath -Force }
    if (Test-Path $AppDir) { Remove-Item $AppDir -Recurse -Force }
    if (Test-Path $RuntimeDir) { Remove-Item $RuntimeDir -Recurse -Force }
    Write-Log "程序文件和脚本安装的 Node.js 运行时已移除。"
    if ($PurgeConfig) {
        if (Test-Path $ConfigDir) { Remove-Item $ConfigDir -Recurse -Force }
        Write-Log "已按显式要求删除配置目录。"
    } else {
        Write-Log "配置和凭证保留在：$ConfigFile"
    }
}

function Print-ClientConfig {
    $Config = @{
        mcpServers = @{
            "sui-mcp" = @{
                command = $CommandPath
                args = @("--config", $ConfigFile)
            }
        }
    }
    $Config | ConvertTo-Json -Depth 8
}

switch ($Action) {
    "install" {
        Install-App
    }
    "update" {
        $Git = Get-Command git -ErrorAction SilentlyContinue
        if (-not $Git) { Stop-WithError "更新操作需要 git。" }
        & git -C $ScriptRoot pull --ff-only
        if ($LASTEXITCODE -ne 0) { Stop-WithError "Git 快进更新失败。" }
        Install-App
    }
    "uninstall" {
        Uninstall-App
    }
    "print-config" {
        Print-ClientConfig
    }
}
