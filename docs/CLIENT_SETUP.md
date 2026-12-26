# 通用 AI 客户端接入教程

## 1. 支持范围与工作方式

Sui MCP 使用官方 MCP TypeScript SDK，通过 **STDIO** 与 AI 客户端通信：

`AI 客户端 → 本机启动 sui-mcp 子进程 → HTTPS → Sui Master`

因此，客户端只要支持 MCP STDIO（通过本地命令启动 MCP Server），就可以接入 Sui MCP。MCP 协议和 Sui MCP 的业务工具不绑定特定 AI 品牌。

需要区分两件事：

- **协议兼容：** 所有实现兼容 MCP STDIO 的客户端都可以使用同一个 Sui MCP 程序。
- **客户端配置：** 不同客户端的设置入口、配置文件位置、JSON 外层结构和重载方式可能不同。不存在一个能被所有客户端原样导入的统一配置文件。

除本地 STDIO 外，Sui MCP 也支持远程 Streamable HTTP + OAuth。远程客户端连接 MCP Resource URL（通常为 `https://你的域名/mcp`），并按 [Remote HTTP OAuth](REMOTE_HTTP_OAUTH.md) 配置总控授权、HTTPS 反向代理和 Host allowlist。不能把 Master 的 API 地址或 GitHub 仓库地址直接当作 MCP Server 地址。

## 2. 安装位置

必须把 Sui MCP 安装在 AI 客户端能够启动本地进程的机器上：

- AI 客户端运行在 Windows 电脑：在该 Windows 电脑安装。
- AI 客户端运行在 Linux 桌面/服务器：在该 Linux 主机安装。
- AI 客户端运行在远程主机：在远程主机安装，并在该主机的 AI 客户端配置中引用本地启动命令。

仅把 Sui MCP 安装到运行 Sui Master 的 VPS，不会自动让另一台电脑上的 AI 客户端通过 STDIO 连接它。

## 3. 安装

先取得本仓库源码，然后在仓库目录执行。

### Linux

```bash
bash scripts/deploy.sh install
```

默认安装目录是执行安装命令时的当前目录下的 `sui-mcp/`（可用 `SUI_MCP_HOME` 显式覆盖）：

- 程序：`sui-mcp/app`
- Node.js 运行时（仅在本机没有合适 LTS 时安装）：`sui-mcp/runtime`
- 启动命令：`sui-mcp/bin/sui-mcp`
- Master 配置：`sui-mcp/config/masters.json`（可用 `SUI_MCP_CONFIG_DIR` 显式覆盖）

安装脚本不会修改系统 PATH；使用脚本输出的完整启动命令，或自行将 `./bin` 加入 PATH。配置和凭证保存在安装目录中。

### Windows 10/11

在 PowerShell 中执行：

```powershell
.\scripts\deploy.ps1 -Action install
```

默认安装目录是执行安装命令时的当前目录下的 `sui-mcp/`（可用 `SUI_MCP_HOME` 显式覆盖）：

- 程序：`sui-mcp/app`
- Node.js 运行时：`sui-mcp/runtime`
- 启动命令：`sui-mcp/bin/sui-mcp.cmd`
- Master 配置：`sui-mcp/config/masters.json`（可用 `SUI_MCP_CONFIG_DIR` 显式覆盖）

安装脚本不会修改系统 PATH；使用脚本输出的完整启动命令，或自行将 `./bin` 加入 PATH。配置和凭证保存在安装目录中。
安装完成后，脚本会显示下一步操作和通用 MCP 配置片段。若更新代码，先更新本地 Git 工作区，再运行对应的 `update` 命令。

推荐在同一父目录下分别安装两个项目：例如 `/opt/ust` 与 `/opt/sui-mcp`。MCP 会自动检查同级 `../ust/ust`（Windows 为 `../ust/ust.exe`），并使用 `../ust/ust.yaml`；无需把两个项目放进同一个目录。也可通过 `runtime.ust.binaryPath` 和 `runtime.ust.configPath` 显式覆盖。

如果 UST 安装在其他位置，在 `masters.json` 的 `runtime.ust` 中同时填写两个绝对路径：`binaryPath` 指向 UST 可执行文件，`configPath` 指向 UST 的 `ust.yaml`。例如 Linux 可分别填写 `/opt/ust/ust` 和 `/opt/ust/ust.yaml`。
## 4. 配置 Master

编辑安装时创建的 `masters.json`。至少需要设置：

- `id`：本地唯一 ID，例如 `primary`。
- `name`：显示名称。
- `baseUrl`：Master 基础 URL，例如 `https://master.example.com:8443`。若部署在反向代理子路径下，将子路径包含在 URL 中。
- `enabled`：设为 `true`。
- `credentialRef`：必须为 `keyring:master/<id>`，例如 `keyring:master/primary`。
- `openApiPath`：通常为 `/v3/api-docs`。

示例：

```json
{
  "schemaVersion": 1,
  "masters": [
    {
      "id": "primary",
      "name": "主 Master",
      "baseUrl": "https://master.example.com:8443",
      "enabled": true,
      "credentialRef": "keyring:master/primary",
      "openApiPath": "/v3/api-docs"
    }
  ]
}
```

远程 Master 必须使用 HTTPS，且证书对配置的域名/IP 有效。不要把密码或 JWT 写进此文件。

## 5. 安全录入管理员凭证

在运行 Sui MCP 的本机交互式终端执行。必须使用 Master 管理员账号（AdminUser），不是普通用户账号。

Linux：

```bash
./bin/sui-mcp credentials set primary
```

Windows PowerShell：

```powershell
& ".\bin\sui-mcp.cmd" credentials set primary
```

将 `primary` 替换为配置中的 Master ID。用户名正常输入，密码使用隐藏输入，不会回显。程序会先向 Master 验证登录，验证成功后才保存到系统密钥库：

- Windows：Windows Credential Manager
- Linux：Secret Service（例如 GNOME Keyring 或 KWallet）

凭证录入必须在本机交互式 TTY 中执行；不能通过 AI 对话、MCP Tool 参数、管道或普通环境变量传递密码。Linux 当前用户会话必须能够访问 Secret Service，否则程序会明确报错，不会回退保存明文密码。

多个 Master 分别执行一次命令，每个 Master 使用自己的 ID 和凭证引用。

## 6. 将 MCP 配置加入 AI 客户端

安装后执行：

Linux：

```bash
./bin/sui-mcp print-config
```

Windows：在安装目录中执行部署脚本重新输出配置片段：

```powershell
.\scripts\deploy.ps1 -Action print-config
```

将输出中的 `mcpServers.sui-mcp` 配置项，按客户端官方文档要求放入其 MCP Server 配置区域。配置的核心含义如下：

```json
{
  "mcpServers": {
    "sui-mcp": {
      "command": "/本机实际路径/sui-mcp",
      "args": ["--config", "/本机实际路径/masters.json"]
    }
  }
}
```

Windows 的 `command` 应使用部署脚本输出的 `sui-mcp.cmd` 完整路径。不要照抄上面的示例路径。

**不要把整个配置文件原样覆盖到客户端设置中。** 有的客户端要求把配置放在 `mcpServers` 下，有的客户端使用图形界面填写命令和参数，也有客户端采用不同的配置文件位置或结构。以该客户端当前版本的 MCP/STDIO 配置说明为准，只需正确传入：

1. 启动命令（command）
2. 参数（args，当前为空）
3. 配置文件路径参数（`--config`）

Sui MCP 部署脚本不会擅自搜索或修改第三方客户端的配置文件，避免覆盖用户现有配置或误写入不兼容格式。它提供稳定的通用配置片段，客户端特定的导入步骤由各客户端自己的设置界面/文档决定。

## 7. 不克隆仓库，直接从 GitHub 启动

如果 AI 客户端支持标准 MCP STDIO，并且本机已安装 Node.js 24 或更高版本及 Git，可以直接使用现已公开的 GitHub 仓库作为启动来源，不需要先手动下载/克隆源码，也不需要配置 GitHub 私有仓库访问权限：

```json
{
  "mcpServers": {
    "sui-mcp": {
      "command": "npx",
      "args": ["--yes", "--allow-git=all", "github:mcqwyhud/sui-mcp#main"]
    }
  }
}
```

把这段配置按客户端要求加入 MCP Server 设置。客户端若支持导入 MCP 配置，可直接导入；否则由客户端设置界面填写 command 和 args。VS Code 支持安装链接，可从项目 README 的“在 VS Code 中添加 Sui MCP”入口启动安装确认。

这不是 npm 公共包发布：npx 会从公开 GitHub 仓库获取源码，再安装依赖并执行仓库的自动编译步骤。Sui MCP 仍不发布到 npm；`package.json` 的 `private: true` 是 npm 发布保护设置，与 GitHub 仓库的 Public 可见性无关。GitHub 是源码分发入口。

首次使用前，先在本机创建 Master 配置文件。安装脚本默认使用当前安装目录下的 `config/masters.json`；直接使用 GitHub/npx 启动时，仍按系统标准用户配置目录查找 `masters.json`。文件内容可从仓库的 [masters.example.json](https://github.com/mcqwyhud/sui-mcp/blob/main/config/masters.example.json) 复制，并将示例地址、名称和 `enabled` 修改为实际值。然后在本机交互式终端录入管理员凭证，将 `<master-id>` 替换为配置中已启用的 Master ID：

```bash
npx --yes --allow-git=all github:mcqwyhud/sui-mcp credentials set <master-id>
```

密码只在本机终端隐藏输入，并保存到操作系统密钥库。不能在 AI 聊天中提供密码。UST CLI 是可选的独立程序；若未安装，UST 工具会提示不可用，不影响 Master 工具。

## 8. 首次连接和刷新工具

保存客户端配置后，按该客户端要求重启 MCP 连接或重启客户端。连接成功后：

1. 调用 `sui_master_status`，确认 Master 已识别及认证状态。
2. 调用 `sui_refresh_tools`，加载已配置 Master 的 OpenAPI 工具。
3. 调用 `sui_master_capabilities`，查看接口注册、排除、跳过和暂不支持的原因。
4. 再调用所需业务工具。

凭证录入完成后通常不需要重启 MCP；调用 `sui_refresh_tools` 即可刷新工具目录。如果客户端无法热重载工具，则按客户端要求重新连接 MCP Server。

## 9. 常见问题

### 客户端提示找不到 command

- 检查 command 是否为安装脚本输出的完整路径。
- Windows 应使用 `sui-mcp.cmd`。
- Linux 检查文件是否存在且具有执行权限。
- 确保 Sui MCP 安装在 AI 客户端实际运行的那台机器上。

### MCP 启动了，但没有业务工具

- 检查 `masters.json` 中对应 Master 是否为 `enabled: true`。
- 检查 `baseUrl`、反向代理子路径和 `openApiPath`。
- 确认已执行 `credentials set <master-id>` 且管理员登录验证成功。
- 调用 `sui_master_status` 和 `sui_master_capabilities` 查看诊断信息。

### 报告 credentials_required

说明该 Master 尚未录入凭证。在本机终端执行 `sui-mcp credentials set <master-id>`，然后调用 `sui_refresh_tools`。

### 报告 401 或 403

- 401：检查管理员凭证是否有效；重新安全录入后刷新工具。
- 403：Master 拒绝当前管理员账号执行该操作。MCP 不会换账号、提权或绕过 Master 权限控制。

### Linux 提示 Secret Service 不可用

确保运行 AI 客户端的当前用户会话已启动并可访问 Secret Service。无桌面环境的服务器也需要配置兼容的 Secret Service 会话；不要把密码写入配置文件作为替代方案。

### 能否只给 AI 客户端一个 Master URL？

不能。Master URL 是 MCP 访问的后端地址，不是 MCP Server 的连接地址。STDIO 模式需要本机启动命令和配置路径；远程客户端则连接部署好的 Streamable HTTP MCP Resource URL，并按 Master OIDC 流程完成授权。

## 10. 支持边界

- 支持标准 MCP STDIO，以及基于 OAuth 的 Streamable HTTP 远程传输；远程 HTTP 必须按部署文档配置总控、MCP Resource URL、HTTPS 反向代理和 Host allowlist。
- Sui MCP 不绑定任何一家 AI 厂商，不需要为每个客户端开发单独的业务 API。
- 客户端配置文件路径、UI、导入格式和重载行为属于客户端自身差异；是否支持远程 OAuth MCP 需按客户端官方能力确认。

## 11. 主流 AI 客户端兼容性清单

本清单按公开官方文档整理，记录客户端是否提供本地 MCP STDIO 接入方式。**“协议可接入”不等于 Sui MCP 已在该客户端完成实机测试。** 截至 2026-12-22，Sui MCP 尚未对下列客户端逐一完成端到端验收。

状态定义：

- **协议可接入**：客户端官方文档明确提供本地 STDIO 或远程 Streamable HTTP MCP 能力，原则上可连接对应传输。
- **待实测**：尚未在该客户端验证 Sui MCP 的 OAuth、工具发现、工具调用和确认交互。
- **配置需适配**：客户端配置结构与通用 `mcpServers` 示例不同，需要按客户端格式转换。
- **不支持当前传输**：客户端不支持本地 STDIO，也不支持远程 Streamable HTTP。

| AI 客户端 | MCP STDIO | 配置方式/入口 | Sui MCP 实测 |
| --- | --- | --- | --- |
| Claude Desktop | 协议可接入 | Developer 设置中的配置文件，使用 `mcpServers` | 待实测 |
| Claude Code | 协议可接入 | `claude mcp add` 或项目/用户配置 | 待实测 |
| Visual Studio Code + GitHub Copilot | 协议可接入 | MCP Servers 安装界面；新 Copilot harness 使用 `mcpServers` 配置 | 待实测 |
| Cursor | 协议可接入 | MCP 设置界面或 `.cursor/mcp.json` | 待实测 |
| Windsurf / Devin Desktop | 协议可接入 | MCP 设置或本地 `mcp_config.json` | 待实测 |
| Cline | 协议可接入 | MCP Servers 面板或 CLI 配置，使用 `mcpServers` | 待实测 |
| Roo Code | 协议可接入 | MCP 设置或全局/项目配置 | 待实测 |
| Continue | 协议可接入 | Agent 模式；`.continue/mcpServers/` YAML 配置，也可放入 JSON MCP 配置 | 待实测 |
| Zed | 协议可接入 | Settings → AI → MCP Servers；使用 `context_servers` | 待实测 |
| Gemini CLI | 协议可接入 | `gemini mcp add` 或 `~/.gemini/settings.json` | 待实测 |
| OpenAI Codex CLI / IDE | 协议可接入 | Codex MCP 配置/命令行；配置格式与通用 JSON 示例不同 | 待实测 |
| OpenCode | 协议可接入 | `opencode.json` 的 `mcp` 配置；本地命令以数组形式填写 | 待实测 |
| JetBrains AI Assistant | 协议可接入 | Settings → Tools → AI Assistant → MCP | 待实测 |

官方资料入口：

- [MCP 官方客户端列表](https://modelcontextprotocol.io/clients)：各客户端 MCP 功能支持情况。
- [Claude Code MCP](https://docs.anthropic.com/en/docs/claude-code/mcp)：Claude Code 的 MCP 添加与管理。
- [VS Code MCP 配置参考](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)：Copilot harness 配置格式、STDIO 字段及配置位置。
- [Cursor MCP 文档](https://docs.cursor.com/context/mcp)：Cursor MCP 配置。
- [Windsurf MCP 文档](https://docs.windsurf.com/windsurf/cascade/mcp)：Windsurf 本地/远程 MCP 配置。
- [Cline MCP 文档](https://docs.cline.bot/mcp/mcp-overview)：Cline 本地 STDIO 和远程 MCP 配置。
- [Continue MCP 文档](https://docs.continue.dev/customize/deep-dives/mcp)：Continue Agent 模式及 STDIO 配置。
- [Zed MCP 文档](https://zed.dev/docs/ai/mcp)：Zed 本地 Server 配置及动态工具列表更新说明。
- [OpenAI Agents API MCP 文档](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp)：OpenAI Agents API 的 HTTP/STDIO MCP 连接；这不代表 ChatGPT 网页版可直接启动本地 STDIO 进程。

### 兼容性注意事项

1. STDIO 模式是本地 Server。客户端必须在运行环境中能够启动 `command` 指定的本机进程，并具备 Node.js 24+ 和 Git（使用 GitHub 直接启动方式时）；远程 HTTP 模式则连接部署好的 HTTPS MCP 地址，不需要客户端安装 Node.js。
2. GitHub 直接启动是通用的本机命令启动方式，不是所有客户端都提供的原生“输入仓库地址即可安装”功能。只有客户端支持配置本地 STDIO 命令时，才能使用该方式；VS Code 安装链接属于单独的客户端入口。
3. 各客户端的配置根字段并不统一。不要把 `mcpServers` 示例直接复制到使用 `servers`、`context_servers`、YAML 或 TOML 的客户端配置中。
4. Sui MCP 的高风险写操作使用 MCP elicitation/input-required 确认。客户端若不支持相应确认交互，写操作应按失败关闭处理；只读工具是否可用不受此限制。需要逐客户端实测确认弹窗/拒绝/取消行为。
5. Master OpenAPI 工具目录可动态刷新，但客户端是否即时更新工具列表取决于它对 MCP `tools/list_changed` 的处理；不支持自动更新时，需要重连 MCP Server。
6. ChatGPT 网页版自定义 MCP Server 采用远程 HTTPS 接入方式，可评估连接 Sui MCP 的 Streamable HTTP 端点；但仍需按 ChatGPT 当前支持的 OAuth、MCP 传输及账户计划要求配置，并完成真实端到端验收。OpenAI Agents API 的 STDIO 能力属于开发者 API 运行环境，不代表 ChatGPT 网页版支持本地命令配置。

### 实测验收记录

以下项目只有完成真实客户端连接后才能改为“已验证”：

- [ ] Claude Desktop：启动、状态查询、工具发现、只读调用、写操作确认。
- [ ] Claude Code：启动、状态查询、工具发现、只读调用、写操作确认。
- [ ] VS Code + GitHub Copilot：安装链接/手动配置、工具发现、只读调用、写操作确认。
- [ ] Cursor：配置、工具发现、只读调用、写操作确认。
- [ ] Windsurf：配置、工具发现、只读调用、写操作确认。
- [ ] Cline：配置、工具发现、只读调用、写操作确认。
- [ ] Roo Code：配置、工具发现、只读调用、写操作确认。
- [ ] Continue：Agent 模式配置、工具发现、只读调用、写操作确认。
- [ ] Zed：配置、动态工具列表刷新、只读调用、写操作确认。
- [ ] Gemini CLI：配置、工具发现、只读调用、写操作确认。
- [ ] OpenAI Codex CLI / IDE：配置、工具发现、只读调用、写操作确认。
- [ ] OpenCode：配置、工具发现、只读调用、写操作确认。
- [ ] JetBrains AI Assistant：配置、工具发现、只读调用、写操作确认。

清单会随着官方客户端文档和实测结果更新。未完成实测前，不将“协议可接入”宣传为“已适配/已验证”。


## 12. 可选：安装 SUI Infrastructure Skill

Sui MCP 的 MCP 工具可以独立使用。若 AI 客户端还支持标准 Agent Skills，可额外安装仓库中的 [SUI Infrastructure Skill](../skills/sui-infrastructure/SKILL.md)，让 AI 更准确地理解 UST、SUI Master、子控以及 VPS、住宅 IP、入站/出站/路由之间的关系。

该 Skill 是客户端侧的指导文档，不是 MCP Server 插件，也不会增加服务端工具、权限或 API。它不绑定 Goose、Claude Code、Codex 或其他特定客户端。

通用安装原则：

1. 获取 Sui MCP 仓库源码，或单独取得 `skills/sui-infrastructure/` 目录。
2. 按 AI 客户端当前版本的 Agent Skills 文档，将该目录放入其支持的 Skills 目录，或通过客户端提供的导入方式添加。
3. 确认客户端已加载该 Skill；然后按本教程配置并连接 Sui MCP。
4. 如果客户端不支持 Agent Skills，跳过本节即可，MCP 工具仍可独立工作。

不要假设所有客户端使用相同的 Skills 目录、自动发现规则或热加载方式。以客户端官方文档为准。Skill 中的操作建议也必须服从当前 MCP 实际暴露的工具、实时输入 Schema、UST 配置和 Master 权限；缺少工具时不能通过 Skill 虚构执行能力。
