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
        if ($OsArchitecture -eq "Arm64") { Stop-WithError "Windows ARM64 尚未纳入正式发布目标；当前正式支持 Windows x64。" }
    } catch {
        # 旧版运行时回退到环境变量识别。
    }
    if ($env:PROCESSOR_ARCHITEW6432 -eq "ARM64" -or $env:PROCESSOR_ARCHITECTURE -eq "ARM64") {
        Stop-WithError "Windows ARM64 尚未纳入正式发布目标；当前正式支持 Windows x64。"
    }
    if ($env:PROCESSOR_ARCHITEW6432 -eq "AMD64" -or $env:PROCESSOR_ARCHITECTURE -eq "AMD64") {
        return "x64"
    }
    Stop-WithError "暂不支持此 Windows CPU 架构；当前正式支持 Windows x64。"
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
function Download-GitHubAsset([string]$Repository, [long]$AssetId, [string]$Destination) {
    $AssetHeaders = @{ "User-Agent" = "sui-mcp-installer"; "Accept" = "application/octet-stream" }
    Invoke-WebRequest -UseBasicParsing -Headers $AssetHeaders -Uri "https://api.github.com/repos/$Repository/releases/assets/$AssetId" -OutFile $Destination
}

function Get-LatestRelease {
    $Headers = @{ "User-Agent" = "sui-mcp-installer"; "Accept" = "application/vnd.github+json" }
    try {
        return Invoke-RestMethod -UseBasicParsing -Headers $Headers -Uri "https://api.github.com/repos/mcqwyhud/sui-mcp/releases/latest"
    } catch {
        Stop-WithError "无法读取 GitHub 最新 Release。请确认网络可访问 GitHub，且仓库已有正式 Release。"
    }
}

function Install-Ust {
    $UstInstallDir = Join-Path (Split-Path -Parent $InstallRoot) "ust"
    $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sui-mcp-ust-installer-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
    try {
        $Headers = @{ "User-Agent" = "sui-mcp-installer"; "Accept" = "application/vnd.github+json" }
        Write-Log "读取 UST 最新 Release。"
        $Release = Invoke-RestMethod -UseBasicParsing -Headers $Headers -Uri "https://api.github.com/repos/mcqwyhud/unified-service-tool/releases/latest"
        $AssetName = "ust-$($Release.tag_name)-windows-x64.zip"
        $Asset = $Release.assets | Where-Object { $_.name -eq $AssetName } | Select-Object -First 1
        if (-not $Asset -or -not $Asset.id) {
            Stop-WithError "UST Release $($Release.tag_name) 缺少 Windows x64 安装包。"
        }

        $ArchivePath = Join-Path $TempDir $Asset.name
        Write-Log "下载并更新 UST $($Release.tag_name)，安装目录：$UstInstallDir"
        Download-GitHubAsset "mcqwyhud/unified-service-tool" $Asset.id $ArchivePath
        if ($Asset.digest -and $Asset.digest -match "^sha256:([0-9a-fA-F]{64})$") {
            $ExpectedHash = $Matches[1].ToLowerInvariant()
            $ActualHash = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($ActualHash -ne $ExpectedHash) { Stop-WithError "UST 安装包 SHA-256 校验失败。" }
        }

        $ExtractDir = Join-Path $TempDir "extract"
        Expand-Archive -Path $ArchivePath -DestinationPath $ExtractDir -Force
        $NewBinary = Join-Path $ExtractDir "ust.exe"
        $SourceConfig = Join-Path $ExtractDir "config"
        if (-not (Test-Path $NewBinary -PathType Leaf) -or -not (Test-Path $SourceConfig -PathType Container)) {
            Stop-WithError "UST 安装包结构不完整，缺少 ust.exe 或 config/。"
        }

        New-Item -ItemType Directory -Path $UstInstallDir -Force | Out-Null
        $DestinationBinary = Join-Path $UstInstallDir "ust.exe"
        $TempBinary = Join-Path $UstInstallDir "ust.exe.new"
        Copy-Item -LiteralPath $NewBinary -Destination $TempBinary -Force
        Move-Item -LiteralPath $TempBinary -Destination $DestinationBinary -Force

        $DestinationConfig = Join-Path $UstInstallDir "config"
        New-Item -ItemType Directory -Path $DestinationConfig -Force | Out-Null
        Get-ChildItem -LiteralPath $SourceConfig -File -Recurse | ForEach-Object {
            $RelativePath = $_.FullName.Substring($SourceConfig.Length).TrimStart([char[]]"\\/")
            $Destination = Join-Path $DestinationConfig $RelativePath
            $DestinationDirectory = Split-Path -Parent $Destination
            New-Item -ItemType Directory -Path $DestinationDirectory -Force | Out-Null
            if (-not (Test-Path -LiteralPath $Destination)) {
                Copy-Item -LiteralPath $_.FullName -Destination $Destination
            }
        }

        # Refresh only provider directories included in the UST release. Locally added
        # provider directories are retained; credentials and runtime files are untouched.
        $SourceProviders = Join-Path $SourceConfig "providers"
        if (Test-Path -LiteralPath $SourceProviders -PathType Container) {
            $DestinationProviders = Join-Path $DestinationConfig "providers"
            New-Item -ItemType Directory -Path $DestinationProviders -Force | Out-Null
            Get-ChildItem -LiteralPath $SourceProviders -Directory | ForEach-Object {
                $ProviderName = $_.Name
                $ProviderSource = $_.FullName
                $ProviderTarget = Join-Path $DestinationProviders $ProviderName
                $ProviderStage = Join-Path $DestinationProviders (".$ProviderName.update." + [guid]::NewGuid().ToString("N"))
                $ProviderBackup = Join-Path $DestinationProviders (".$ProviderName.backup." + [guid]::NewGuid().ToString("N"))
                New-Item -ItemType Directory -Path $ProviderStage -Force | Out-Null
                try {
                    Copy-Item -Path (Join-Path $ProviderSource "*") -Destination $ProviderStage -Recurse -Force
                    $HadProvider = Test-Path -LiteralPath $ProviderTarget
                    if ($HadProvider) { Move-Item -LiteralPath $ProviderTarget -Destination $ProviderBackup }
                    try {
                        Move-Item -LiteralPath $ProviderStage -Destination $ProviderTarget
                        if (Test-Path -LiteralPath $ProviderBackup) {
                            Remove-Item -LiteralPath $ProviderBackup -Recurse -Force
                        }
                    } catch {
                        if (Test-Path -LiteralPath $ProviderTarget) {
                            Remove-Item -LiteralPath $ProviderTarget -Recurse -Force
                        }
                        if (Test-Path -LiteralPath $ProviderBackup) {
                            Move-Item -LiteralPath $ProviderBackup -Destination $ProviderTarget
                        }
                        throw
                    }
                } finally {
                    if (Test-Path -LiteralPath $ProviderStage) {
                        Remove-Item -LiteralPath $ProviderStage -Recurse -Force -ErrorAction SilentlyContinue
                    }
                }
            }
        }

        $RuntimeConfig = Join-Path $UstInstallDir "ust.yaml"
        if (-not (Test-Path -LiteralPath $RuntimeConfig -PathType Leaf)) {
            Push-Location $UstInstallDir
            try {
                & $DestinationBinary init
                if ($LASTEXITCODE -ne 0) { Stop-WithError "UST 配置初始化失败。" }
            } finally { Pop-Location }
        }
        Write-Log "UST 程序已更新；现有 ust.yaml、config 和 data 保留。"
    } finally {
        if (Test-Path $TempDir) { Remove-Item $TempDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
function Stop-InstalledProcesses {
    $UstInstallDir = Join-Path (Split-Path -Parent $InstallRoot) "ust"
    $UstExecutable = [System.IO.Path]::GetFullPath((Join-Path $UstInstallDir "ust.exe"))
    $McpEntry = [System.IO.Path]::GetFullPath((Join-Path $AppDir "dist\index.js"))
    try {
        $Processes = Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
            ($_.ExecutablePath -and [string]::Equals($_.ExecutablePath, $UstExecutable, [System.StringComparison]::OrdinalIgnoreCase)) -or
            ($_.CommandLine -and $_.CommandLine.IndexOf($McpEntry, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
        }
    } catch {
        Stop-WithError "无法检查 MCP/UST 运行状态；为避免覆盖正在运行的程序，已中止更新。"
    }
    foreach ($ProcessInfo in $Processes) {
        Write-Log "停止正在运行的进程：$($ProcessInfo.Name)（PID $($ProcessInfo.ProcessId)）"
        Stop-Process -Id $ProcessInfo.ProcessId -Force -ErrorAction Stop
        try {
            Wait-Process -Id $ProcessInfo.ProcessId -Timeout 15 -ErrorAction SilentlyContinue
        } catch {}
        if (Get-Process -Id $ProcessInfo.ProcessId -ErrorAction SilentlyContinue) {
            Stop-WithError "进程 PID $($ProcessInfo.ProcessId) 未能停止；已中止更新。"
        }
    }
}

function Install-App {
    Stop-InstalledProcesses
    Ensure-Node
    $Arch = Get-Architecture
    $Release = Get-LatestRelease
    if (-not $Release.tag_name) { Stop-WithError "GitHub 未返回有效 Release 版本。" }
    $AssetName = "sui-mcp-$($Release.tag_name)-windows-$Arch.zip"
    $Asset = $Release.assets | Where-Object { $_.name -eq $AssetName } | Select-Object -First 1
    $ChecksumAsset = $Release.assets | Where-Object { $_.name -eq "SHA256SUMS" } | Select-Object -First 1
    if (-not $Asset -or -not $ChecksumAsset) { Stop-WithError "Release $($Release.tag_name) 缺少 Windows $Arch 安装包或 SHA256SUMS。" }

    $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sui-mcp-release-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
    $ArchivePath = Join-Path $TempDir $AssetName
    $ChecksumsPath = Join-Path $TempDir "SHA256SUMS"
    try {
        Write-Log "下载 GitHub Release $($Release.tag_name)（windows-$Arch）。"
        Download-GitHubAsset "mcqwyhud/sui-mcp" $Asset.id $ArchivePath
        Download-GitHubAsset "mcqwyhud/sui-mcp" $ChecksumAsset.id $ChecksumsPath
        $ChecksumLine = Get-Content $ChecksumsPath | Where-Object { $_ -match ("\s" + [regex]::Escape($AssetName) + "$") } | Select-Object -First 1
        if (-not $ChecksumLine) { Stop-WithError "SHA256SUMS 中没有安装包校验记录。" }
        $ExpectedHash = ($ChecksumLine.Trim() -split "\s+")[0].ToLowerInvariant()
        $ActualHash = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($ActualHash -ne $ExpectedHash) { Stop-WithError "SUI MCP 安装包 SHA-256 校验失败。" }

        $ExtractDir = Join-Path $TempDir "extract"
        Expand-Archive -Path $ArchivePath -DestinationPath $ExtractDir -Force
        $NewApp = Join-Path $ExtractDir "app"
        $ExampleConfig = Join-Path $ExtractDir "config\masters.example.json"
        if (-not (Test-Path (Join-Path $NewApp "dist\index.js")) -or -not (Test-Path (Join-Path $NewApp "node_modules"))) {
            Stop-WithError "Release 安装包结构不完整。"
        }

        New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
        $BackupDir = Join-Path $InstallRoot ("app.backup." + [guid]::NewGuid().ToString("N"))
        $HadPrevious = Test-Path $AppDir
        if ($HadPrevious) { Move-Item $AppDir $BackupDir }
        try {
            Move-Item $NewApp $AppDir
            Write-Launcher
            New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
            if (-not (Test-Path $ConfigFile)) {
                if (-not (Test-Path $ExampleConfig)) { Stop-WithError "Release 中缺少 masters.example.json。" }
                Copy-Item $ExampleConfig $ConfigFile
                Write-Log "已创建初始配置：$ConfigFile"
            } else {
                Write-Log "保留现有配置：$ConfigFile"
            }
        } catch {
            $InstallError = $_
            if (Test-Path $AppDir) { Remove-Item $AppDir -Recurse -Force }
            if ($HadPrevious -and (Test-Path $BackupDir)) {
                try { Move-Item $BackupDir $AppDir } catch {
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
                Write-Log "警告：新版已部署成功，但旧版本备份暂时无法清理；可能仍有进程占用文件。备份保留在：$BackupDir"
            }
        }
        Install-Ust
        Write-Log "安装完成：$CommandPath（$($Release.tag_name)）"
        Write-Log "配置和凭证保存在：$ConfigFile"
        Write-Log "然后在本机终端执行：`"$CommandPath`" credentials set <master-id>"
        Write-Log "AI 客户端 STDIO 配置："
        Print-ClientConfig
    } finally {
        if (Test-Path $TempDir) { Remove-Item $TempDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

function Uninstall-App {
    Stop-InstalledProcesses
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
    "update" { Install-App }
    "uninstall" {
        Uninstall-App
    }
    "print-config" {
        Print-ClientConfig
    }
}
