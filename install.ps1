# SUI MCP one-command installer bootstrap for Windows PowerShell 5.1+
$ErrorActionPreference = "Stop"
$Headers = @{ "User-Agent" = "sui-mcp-installer"; "Accept" = "application/vnd.github+json" }
$Uri = "https://api.github.com/repos/mcqwyhud/sui-mcp/contents/scripts/deploy.ps1?ref=main"
$Response = $null
for ($Attempt = 1; $Attempt -le 5; $Attempt++) {
    try {
        $Response = Invoke-RestMethod -UseBasicParsing -Headers $Headers -Uri $Uri -TimeoutSec 60
        break
    } catch {
        if ($Attempt -eq 5) { throw }
        Write-Warning "获取部署脚本失败，第 $Attempt 次尝试；稍后重试。"
        Start-Sleep -Seconds ([Math]::Min(2 * $Attempt, 10))
    }
}
if (-not $Response.content -or $Response.encoding -ne "base64") {
    throw "GitHub API 未返回有效的部署脚本内容。"
}
$ScriptText = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($Response.content -replace '\s', ''))).TrimStart([char]0xFEFF)
& ([scriptblock]::Create($ScriptText)) -Action install
