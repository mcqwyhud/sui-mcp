# Sui MCP

Sui MCP 是一个轻量级的模型上下文协议（Model Context Protocol，MCP）服务，用于将一个或多个 Sui Master 实例的业务能力提供给支持 MCP 的 AI 客户端。

本项目通过读取 Master 的 OpenAPI 文档，将现有 HTTP API 自动适配为 MCP Tools。业务规则、数据访问和权限判断仍由 Sui Master 负责；本项目只承担协议适配、连接管理和面向 AI 的工具描述生成。

## 项目目标

- 通过标准 MCP 协议，将 AI 客户端连接到 Sui Master。
- 从已配置 Master 的 OpenAPI 文档中自动发现可用业务 API。
- 根据 OpenAPI operation 和 Schema 生成稳定、语义清晰的 MCP Tools。
- 使用专用 AI 管理员账号及其 JWT 访问 Master。
- 由 Master 继续作为权限和数据访问范围的唯一裁决方。
- 支持配置多个 Master，同时禁止调用方指定任意目标 URL。
- 明确报告未支持、已排除和跳过的接口及其原因，不静默隐藏能力缺口。

## 非项目目标

- 不重新实现 Sui Master 的业务逻辑，也不维护第二套权限系统。
- 不开发通用 AI Agent、大模型运行时或聊天界面。
- 不把登录、登出、Token 刷新、健康检查、页面路由、静态资源或内部运维接口注册为普通业务工具。
- 不允许调用方在执行 MCP Tool 时任意指定 Master URL。
- 不允许高影响操作在缺少适当确认的情况下被自动执行。

## 整体架构

`AI 客户端 → MCP 服务 → Master 客户端 → Sui Master HTTP API`

MCP 服务读取每个已配置 Master 的 OpenAPI 文档，筛选符合条件的接口，解析输入 Schema，生成 MCP 工具定义；执行时将请求发送到固定的 Master 地址，并把 HTTP 响应和错误转换为 MCP 结果。

详细设计请参阅：

- [整体架构](docs/ARCHITECTURE.md)
- [安全设计](docs/SECURITY.md)
- [开发规范](docs/DEVELOPMENT.md)
- [开发进度](docs/PROGRESS.md)
- [通用 AI 客户端接入教程](docs/CLIENT_SETUP.md)
- [AI 客户端兼容性清单](docs/CLIENT_SETUP.md#11-主流-ai-客户端兼容性清单)

## 当前状态

已完成 TypeScript / Node.js 工程、Master 注册表、管理员认证、Windows/Linux 系统密钥库、安全凭证录入命令、OpenAPI Schema 转换、参数序列化、HTTP 请求构建和动态 MCP Tool 注册基础链路。已对照 Master Controller 静态路由清单补齐暂缓/未实现接口排除及部分高风险确认规则。文件上传、下载和预览不属于本项目功能范围，相关接口会保持 unsupported，不注册为 MCP Tool。仓库已加入 Node.js 内置单元测试和 GitHub Actions CI；最新 run `50788030734` 在 Ubuntu/Windows + Node.js 24 上通过 TypeScript 检查、构建及 14 项单元测试。

S-UI 远程管理代码已在 `sui-core`、`sui-agent` 和 `sui-master` 对应目标分支提交：MCP 通过 Master OpenAPI 动态发现查询/执行工具，写操作要求用户确认。当前代码已完成静态回读，但尚未进行 Maven 构建、真实 Master OpenAPI 扫描、Broker/S-UI 实机联调或 MCP 端到端验证；详见 [S-UI 远程管理实施记录](docs/SUI_REMOTE_MANAGEMENT.md)。

## 技术基线

- TypeScript，运行于 Node.js LTS；当前部署基线为 Node.js 24 或更高 LTS 版本。
- 使用官方 MCP TypeScript SDK v2，服务端依赖固定为 `@modelcontextprotocol/server` 2.6.0。
- 使用 Zod 4 定义和校验 MCP Tool 输入 Schema，使用 TypeScript 严格类型检查。
- 使用 `@napi-rs/keyring` 将管理员凭证保存到 Windows Credential Manager / Linux Secret Service；Linux 不可用 Secret Service 时明确失败，不回退到临时密钥环。
- 默认使用 STDIO；同时支持基于官方 MCP SDK v2、Express 的 Streamable HTTP OAuth 传输。两种传输复用同一套工具目录与业务处理逻辑。
- HTTP 模式通过 Master OIDC Introspection 验证用户令牌、通过 RFC 8693 Token Exchange 执行短期委托，并强制 Host allowlist / HTTPS 反向代理部署约束。
- Linux 部署目标覆盖 x86_64 和 ARM64；Windows 首期目标为 x64，ARM64 需在对应设备上验证。部署脚本支持安装、更新、卸载及输出 AI 客户端 STDIO 配置。STDIO 服务应安装在运行 AI 客户端的主机上，而不是误认为安装在远程 VPS 后即可被本地客户端直接调用。

## 一键安装与更新（GitHub Release）

正式版本由 GitHub Actions 自动构建并发布。用户无需安装 Git、下载源码、安装 TypeScript 或在本机编译；安装脚本会根据操作系统和 CPU 架构下载对应的预编译运行包，校验 SHA-256 后安装。

支持的正式发布目标：

- Windows x64
- Linux x86_64
- Linux ARM64

Node.js 24 或更高版本的 LTS 版本会优先使用系统现有安装；若没有符合要求的版本，脚本会从 Node.js 官方发行源下载并校验 SHA-256。运行包中的生产依赖（包括平台对应的原生模块）已由发布工作流预先安装。

### Linux

在运行 AI 客户端的 Linux 主机上执行：

```bash
curl -fsSL https://api.github.com/repos/mcqwyhud/sui-mcp/contents/install.sh?ref=main | python3 -c 'import base64,json,sys;sys.stdout.buffer.write(base64.b64decode(json.load(sys.stdin)["content"]))' | bash -s -- install
```

更新到最新正式版本：

```bash
curl -fsSL https://api.github.com/repos/mcqwyhud/sui-mcp/contents/install.sh?ref=main | python3 -c 'import base64,json,sys;sys.stdout.buffer.write(base64.b64decode(json.load(sys.stdin)["content"]))' | bash -s -- update
```

输出 AI 客户端配置：

```bash
curl -fsSL https://api.github.com/repos/mcqwyhud/sui-mcp/contents/install.sh?ref=main | python3 -c 'import base64,json,sys;sys.stdout.buffer.write(base64.b64decode(json.load(sys.stdin)["content"]))' | bash -s -- print-config
```

### Windows 10/11

在 PowerShell 中执行：

```powershell
$r = irm "https://api.github.com/repos/mcqwyhud/sui-mcp/contents/install.ps1?ref=main"; & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($r.content -replace '\s', '')))))
```

更新到最新正式版本：

```powershell
$r = irm "https://api.github.com/repos/mcqwyhud/sui-mcp/contents/scripts/deploy.ps1?ref=main"; $s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($r.content -replace '\s', ''))); & ([scriptblock]::Create($s)) -Action update
```

输出 AI 客户端配置：

```powershell
$r = irm "https://api.github.com/repos/mcqwyhud/sui-mcp/contents/scripts/deploy.ps1?ref=main"; $s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($r.content -replace '\s', ''))); & ([scriptblock]::Create($s)) -Action print-config
```

卸载仍可通过下载脚本后调用 `uninstall`（Linux）或 `-Action uninstall`（Windows）；默认保留配置和凭证。只有显式指定 `--purge-config`（Linux）或 `-PurgeConfig`（Windows）才会删除配置。

### 安装目录

两种系统均默认以执行安装命令时的当前目录下的 `sui-mcp/` 作为安装根目录：

- 程序：`sui-mcp/app`
- Node.js 运行时（仅脚本安装时）：`sui-mcp/runtime`
- 启动器：`sui-mcp/bin`
- Master 配置和本机凭证引用：`sui-mcp/config/masters.json`

可通过 `SUI_MCP_HOME`、`SUI_MCP_BIN_DIR`、`SUI_MCP_CONFIG_DIR` 显式覆盖对应目录。脚本不会修改系统 PATH。更新时保留现有配置和凭证；新版本切换或启动器/配置初始化失败时恢复旧版本。Windows 上若旧进程占用旧版原生模块，清理失败只会保留备份并警告，不会把已成功的升级报告为失败。 MCP 安装/更新会同时更新 UST 程序，并同步 UST Release 随附的官方供应商配置；UST 中独立命名的自定义供应商目录、`credentials.yaml`、`ust.yaml` 和 SQLite 数据保留。官方同名供应商目录由 Release 管理，更新时会替换为新版配置。

`install` 和 `update` 均安装 GitHub 最新正式 Release，不会从 main 分支拉取源码，也不会在用户设备上编译。开发版提交不会自动覆盖用户安装的稳定版。

STDIO MCP 进程由 AI 客户端启动，因此 STDIO 部署脚本必须运行在 AI 客户端能够启动该进程的主机上。若要提供远程 MCP 连接，应在 VPS 上部署 Streamable HTTP 服务，并按 [Remote HTTP OAuth](docs/REMOTE_HTTP_OAUTH.md) 配置 HTTPS 反向代理和 Host allowlist。

## Master 连接配置

部署后编辑当前安装目录下的 `config/masters.json`（或 `SUI_MCP_CONFIG_DIR` 指定目录中的 `masters.json`）。每个 `masters` 数组元素代表一个独立的 Sui Master：

| 字段 | 含义 |
| --- | --- |
| `id` | 本地唯一标识，只能使用小写字母、数字和连字符；用于工具命名空间及凭证隔离 |
| `name` | 管理界面/诊断中显示的 Master 名称 |
| `baseUrl` | 完整 Master 基础地址，包含协议、域名或 IP、端口（如非默认端口）以及可选部署路径前缀 |
| `enabled` | 是否启用该 Master |
| `credentialRef` | 该 Master 独立的系统密钥库凭证引用，必须与 ID 对应 |
| `openApiPath` | OpenAPI JSON 地址路径，通常为 `/v3/api-docs` |

例如：

- 域名和自定义端口：`https://master.example.com:8443`
- IP 和自定义端口：`https://192.0.2.10:9443`
- Master 部署在反向代理子路径下：`https://master.example.com:8443/sui`
- 本机回环调试：`http://127.0.0.1:8080`（远程 Master 不允许使用 HTTP）

`baseUrl` 不要填写登录 API、OpenAPI API 或某个具体业务 API 的完整地址；只填写 Master 的基础地址。若 Master 通过反向代理部署在子路径下，子路径放在 `baseUrl` 末尾，例如 `https://master.example.com:8443/sui`。MCP 会在这个基础地址下请求 `/api/auth/login`、`/api/auth/refresh-token`、`/v3/api-docs` 及业务 API。HTTPS 证书必须对配置的域名/IP 有效。

每个 Master 的 `id` 必须唯一，凭证引用必须独立，例如：

- `primary` → `keyring:master/primary`
- `secondary` → `keyring:master/secondary`

新增 Master 时复制一个配置对象，修改 ID、名称、地址和凭证引用即可；不要让两个 Master 共用同一个 keyring 凭证。将需要连接的实例设置为 `enabled: true`，不使用的示例项可以删除或保持禁用。配置文件不保存密码或 JWT。

## 首次配置管理员凭证

1. 编辑部署后用户配置目录中的 `masters.json`，为每个 Master 设置真实地址、`enabled: true` 和独立凭证引用，例如 `keyring:master/primary`。
2. 在本机终端执行 `sui-mcp credentials set <master-id>`，例如 `sui-mcp credentials set primary`。
3. 输入 AI 专用管理员用户名和密码；密码不会回显，也不会通过 MCP 对话传递。
4. MCP 先向对应 Master 验证管理员登录，只有验证成功才写入操作系统密钥库。
5. AI 客户端启动 MCP 后调用 `sui_master_status` 查看状态；录入凭证后调用 `sui_refresh_tools`，即可动态加载该 Master 的业务工具，无需重启 MCP。调用 `sui_master_capabilities` 可查看每个 OpenAPI operation 的注册、排除、跳过和不支持原因。

如果没有凭证，MCP 仍会提供状态和刷新工具，并提示本机录入命令。若 `sui-mcp` 未加入 PATH，请使用部署脚本输出的 launcher 完整路径执行同一命令。不要把管理员密码直接发送到 AI 聊天中。Linux 需要当前用户会话可访问 Secret Service（例如 GNOME Keyring 或 KWallet）。

## 开发约束

- 仓库初始化阶段直接在 `main` 分支开发；出现并行开发、发布稳定或需要隔离评审时，再创建其他分支。
- 未经明确授权，不运行构建、测试、打包或部署命令。
- 每次修改尽量保持范围小、便于审查。
- 不提交凭证、JWT、包含秘密的真实 Master 地址或生产环境配置。


## AI 客户端接入

Sui MCP 第一阶段使用标准 **MCP STDIO** 传输。只要 AI 客户端支持通过本地命令启动 MCP Server（STDIO），就可以接入；Sui MCP 不依赖某个 AI 品牌，也不为不同客户端重复开发业务 API。

安装脚本会创建 Master 配置文件，并输出通用的 `mcpServers` 配置片段。将片段中的 `command`、`args` 和 `env` 按客户端要求填入其 MCP 配置即可。不同客户端的配置文件路径、导入方式和 JSON 外层结构并不完全相同，因此脚本不会未经确认就修改客户端配置文件；这不影响 MCP 协议层的通用兼容性。

完整步骤（包括 Windows/Linux 配置示例、凭证录入、连接验证和故障排查）见[通用 AI 客户端接入教程](docs/CLIENT_SETUP.md)。

快速流程：

1. 在运行 AI 客户端的本机执行部署脚本。
2. 编辑 `masters.json`，配置 Master 地址并启用实例。
3. 在本机终端执行 `sui-mcp credentials set <master-id>`，安全录入管理员凭证。
4. 将 `print-config` 输出的 STDIO 配置加入 AI 客户端。
5. 重启/刷新 AI 客户端连接，并调用 `sui_master_status`、`sui_refresh_tools`。

**注意：** 仅向 AI 客户端提供 GitHub 仓库地址或 Master API 地址，不会自动建立 MCP 连接。上面的安装方式仅配置本地 STDIO；远程客户端应连接已部署的 Streamable HTTP MCP Resource URL，并按 [Remote HTTP OAuth](docs/REMOTE_HTTP_OAUTH.md) 配置总控授权。



## GitHub Release 与直接运行

正式部署统一使用上面的 Release 安装脚本。仓库源码通过 GitHub Actions 自动构建为 Windows x64、Linux x86_64 和 Linux ARM64 运行包，并随 GitHub Release 发布；每个版本附带 `SHA256SUMS`。用户安装时只下载对应平台的构建产物，不需要 Git，也不需要本机编译。

开发者发布新版本时，先更新 `package.json` 的 `version`，确保版本号与准备创建的 Tag 一致，再推送对应的版本 Tag（例如 `v0.2.0`）。Release 工作流会执行类型检查、单元测试、构建、按平台安装生产依赖、打包并创建 GitHub Release。Tag 与 `package.json` 版本不一致时，发布构建会失败。

## MCP CLI 与统一配置

MCP 运行配置统一保存在 `masters.json` 的 `runtime` 节点中，配置文件是唯一权威来源；传输模式、HTTP 监听参数、OAuth/UST Master 绑定、UST 可执行文件路径和 UST 配置文件路径均不再从 MCP 环境变量读取；若 UST 与 MCP 同目录，MCP 会自动发现 UST，否则可通过 `runtime.ust.binaryPath` 和 `runtime.ust.configPath` 显式指定。

```bash
sui-mcp --help
sui-mcp init
sui-mcp config show --json
sui-mcp config set runtime.transport http
sui-mcp config set runtime.http.port 3000
sui-mcp info --json
sui-mcp doctor --json
sui-mcp credentials set primary
```

`--config <path>` 可显式指定配置文件路径；未指定时使用操作系统对应的标准用户配置目录。MCP 不读取 `SUI_MCP_CONFIG`，部署脚本也不提供该旧入口。 `config set` 会先校验新配置再替换原文件；修改运行配置后需要重启 MCP 进程生效。

## UST 通用服务工具

Sui MCP 可选桥接本机 UST（Unified Service Tool）。调用链为：

`AI 客户端 → Sui MCP → UST CLI 子进程 → UST Tool Handler → Provider Runtime → 供应商 API`

该链路与 Sui Master OpenAPI 工具目录并列，不经过 Master HTTP API。UST 不启动 MCP Server、HTTP Server 或常驻 Worker。

### 工具发现与调用

- MCP 启动时执行 `ust tools list`，读取 UST 版本化 Manifest；Manifest 是工具 ID、描述、effect 和输入 Schema 的唯一事实来源。
- Manifest 中的工具动态注册为 `ust_<tool-id>`，无需在 sui-mcp 中按供应商、产品或业务操作名称手工增加工具。
- UST 统一输出契约的正式字段语义由 UST 字段注册表维护；MCP 只动态转发工具和原始结构化结果，不按业务字段硬编码转换。AI Skill 遵循注册表语义负责正确解释和展示（例如 `duration` 的 ISO 8601 值）。
- 所有动态工具统一通过 `ust tool <tool-id> -` 调用。采购、续费、释放等名称只是供应商 YAML 中声明的操作名，不是 UST CLI 的专用子命令或 Go 业务模型。
- `provider.schema` / `provider.workflow.schema` 用于读取输入 Schema；`provider.call` 用于只读操作；`provider.execute` 用于写操作；`provider.destroy` 用于破坏性操作。其余入口以实时 Manifest 为准。
- `ust_list_providers` 查看供应商及已声明操作；`ust_configure_provider` 和 `ust_configure_provider_api_base_url` 是 MCP 提供的本地管理工具。UST 不再提供独立 capabilities registry 或 `capabilities list` 命令。

### 权限与安全确认

Manifest 的 `effect` 映射为 Master 的通用 UST 权限类别：

| effect | Master 权限 |
|---|---|
| `read` | `ust:read` |
| `write` | `ust:write` |
| `destructive` | `ust:destructive` |
| `admin` | `ust:admin` |

MCP 每次调用动态 UST 工具前，都使用当前认证的 AI 管理员身份向选定 Master 校验权限。权限类别由 Manifest effect 决定，不按工具 ID、供应商或产品名称硬编码。所有非只读工具仍要求客户端显式确认；确认不能替代 Master 授权。

供应商凭据通过 `ust_configure_provider` 的安全输入表单收集，并通过标准输入传给本机 UST；MCP 不读取或保存供应商密钥。高级 API 地址配置仍受供应商 `api.allowed_hosts` 白名单约束。客户端不支持 elicitation 时，凭据流程失败关闭，不回退为让模型接收明文密钥。

### 本地配置与运行边界

- 默认从 PATH 查找 `ust`；也可在 `masters.json` 的 `runtime.ust.binaryPath` 中指定 UST 可执行文件。
- 可通过 `runtime.ust.configPath` 指定 UST 的 `ust.yaml`。
- UST 自己管理供应商 YAML、凭证、缓存和 SQLite 幂等数据库；MCP 不复制这些数据。
- UST 子进程使用 `shell: false`，输入上限 1 MiB、输出上限 8 MiB、执行超时 120 秒。
- Manifest 无效或 UST 不可用时，不注册动态 UST 工具，但 Master OpenAPI 工具仍可正常工作。
- 写操作超时或结果未知时，必须先查询幂等状态/资源状态，不得盲目重放；只读 `provider.call` 不得用于写操作。

## Agent Skill（客户端无关）

仓库提供标准 Agent Skills 格式的基础设施技能：[`skills/sui-infrastructure/SKILL.md`](skills/sui-infrastructure/SKILL.md)。

该 Skill 为支持 Agent Skills 的 AI 客户端提供 SUI/UST 领域知识和操作约束，覆盖外部资源、VPS/子控、住宅 IP 出站、入站/出站/路由、节点同步、用户分配以及安全确认。它不依赖 Goose 或任何单一客户端，也不会增加 MCP 工具或绕过现有权限。

使用方式：
- 支持 Agent Skills 的客户端：按客户端自身的 Skills 文档，将仓库中的 `skills/sui-infrastructure/` 目录安装/链接到其 Skills 搜索路径。
- 仅支持 MCP、不支持 Agent Skills 的客户端：仍可正常使用 Sui MCP 工具；不会自动获得该 Skill 的额外领域指导。
- Skill 与 MCP 工具是互补关系：工具负责实际执行，Skill 负责指导 AI 正确发现和组合现有工具。执行能力始终以当前 MCP 工具列表、实时 Schema、UST 配置和 Master 权限为准。

Skill 文件采用通用 `SKILL.md` 格式，不包含客户端专有配置。不同客户端的安装路径和自动发现机制可能不同，请遵循对应客户端文档。


## Remote HTTP OAuth

SUI MCP keeps STDIO as the default transport and can additionally run the official v2 Streamable HTTP resource-server adapter. Configure the Master registry and the MCP resource URL in Sui Master. At HTTP startup, SUI MCP retrieves the issuer, resource URL and token-exchange client credentials from Master using its dedicated administrator credential and the `read:mcp-credentials` permission; no OAuth client secret needs to be copied into MCP environment variables. Configure the optional Master binding and Host allowlist as documented in [Remote HTTP OAuth](docs/REMOTE_HTTP_OAUTH.md). The MCP service never accepts a caller-supplied admin ID and never falls back to its process credential for remote business calls.


## 正式版本构建与发布规则

发布工作流：[release.yml](.github/workflows/release.yml)。

- 工作流只监听 main 分支上的 VERSION 文件变更；普通代码提交不会触发正式发布。
- VERSION 必须填写 MAJOR.MINOR.PATCH 格式（例如 1.0.4），发布工作流会据此构建 Windows x64、Linux x86_64 和 Linux ARM64 运行包。
- 构建产物通过后，工作流自动创建 v版本号 Tag 和 GitHub Release，并上传各平台安装包；已有 Tag 或 Release 不会被覆盖。
- 安装脚本的 install/update 操作获取 GitHub Latest Release，不会安装 main 分支的开发提交，也不会在用户设备上编译源码。

查看：[GitHub Releases](https://github.com/mcqwyhud/sui-mcp/releases)。