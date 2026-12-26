# SUI MCP one-command installer bootstrap for Windows PowerShell 5.1+
$ErrorActionPreference = "Stop"
$Headers = @{ "User-Agent" = "sui-mcp-installer"; "Accept" = "application/vnd.github+json" }
$Uri = "https://api.github.com/repos/mcqwyhud/sui-mcp/contents/scripts/deploy.ps1?ref=main"
try {
    $Response = Invoke-RestMethod -UseBasicParsing -Headers $Headers -Uri $Uri
    $ScriptText = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($Response.content -replace '\s', ''))).TrimStart([char]0xFEFF)
    & ([scriptblock]::Create($ScriptText)) -Action install
} catch {
    Write-Error "SUI MCP 安装/更新失败：$($_.Exception.Message)"
    throw
}
