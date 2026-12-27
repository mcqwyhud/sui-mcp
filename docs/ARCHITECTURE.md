# 整体架构

## 1. 项目定位与边界

Sui MCP 是 MCP 客户端与 Sui Master HTTP API 之间的协议适配层。它不拥有业务规则、业务数据持久化或权限裁决能力。

预期请求链路：

`AI 客户端 → MCP 服务 → 已配置的 Master → 现有 HTTP API → Master 权限校验与业务服务`

Master 始终是权威服务。MCP Tool 是否注册、是否展示，不代表当前 AI 账号一定有权执行该操作。

## 2. 核心原则

1. **由 OpenAPI 驱动适配。** 从已配置 Master 的 OpenAPI 文档发现接口、参数、请求体和 Schema。
2. **Master 是唯一权限裁决方。** MCP 使用 AI 专用管理员账号的 JWT 调用 Master，并保留 Master 的 401/403 权限判断结果。
3. **不复制业务逻辑。** 不在本仓库重新实现用户、节点、VPS、流量、仪表盘、云商管理或其他 Master 业务服务。
4. **尽可能覆盖业务接口。** 对符合条件的业务 operation 自动适配，不按业务模块维护一份手工工具清单。
5. **少量、明确地排除接口。** 默认排除认证生命周期接口、页面/静态资源路由、健康检查和内部运维接口。
6. **安全执行请求。** 只能访问可信配置中指定的 Master 地址；MCP 调用方不能提供任意目标 URL。
7. **工具身份稳定。** 优先使用 OpenAPI 的 `operationId`，结合已配置 Master 的标识生成稳定工具名，并检测命名冲突。
8. **能力缺口可见。** 对已注册、已排除、跳过和暂不支持的 operation 提供状态及原因。

## 3. 核心组件

### MasterRegistry（Master 注册表）

保存已配置的 Master 实例。每个实例具有稳定的本地标识、名称、固定的基础 URL、启用状态、OpenAPI 文档路径和凭证引用。`baseUrl` 是完整基础地址，格式为 `https://域名或IP:端口/可选部署前缀`；协议、主机、端口和反向代理子路径统一放在该 URL 中，不另设容易产生歧义的 host/port 字段。例如 `https://master.example.com:8443`、`https://192.0.2.10:9443` 或 `https://master.example.com:8443/sui`。认证接口、OpenAPI 路径和业务 API 都相对于该基础地址构建。远程 Master 必须使用 HTTPS；仅 localhost/回环地址允许 HTTP。配置文件带 schemaVersion，启动时严格校验 ID 唯一性、URL 协议和字段范围。注册表由本地配置控制，不能由 MCP 调用方临时指定目标。

当前实现使用 JSON 文件加载配置；Windows 默认位于用户 Roaming 配置目录，Linux 默认遵循 XDG 配置目录。MCP 运行配置集中在 masters.json 的 runtime 节点，CLI 使用 --config 指定路径；`--config <path>` 仅保留为旧部署方式的路径兼容入口。非 Windows 系统会拒绝组/其他用户可读写的配置文件。

### CredentialProvider / AuthManager（凭证提供器与认证管理器）

CredentialProvider 按凭证引用读取指定 Master 的 AI 专用管理员账号凭证；AuthManager 使用该凭证登录 Master，并按 Master ID 隔离维护管理员 JWT 会话和并发认证请求。Master 的 `/api/auth/login` 实际只查询和验证 `AdminUser`，不认证普通用户；普通用户登录与 MCP 总控认证无关。

Master 当前认证契约是 `POST /api/auth/login` 使用管理员 `username`/`password`，成功响应的 `data.token` 为管理员 JWT；没有独立 Refresh Token。Master `MasterConfig.jwtExpiration` 默认值为 300000 毫秒（5 分钟）；`JwtUtil.canRefreshToken` 的默认刷新窗口是过期前 30 分钟。由于默认 JWT 生命周期只有 5 分钟，因此 Token 签发后即处于可刷新窗口，客户端应按 `iat`/`exp` 安排刷新，而不是等待进入 30 分钟窗口。当前 AuthManager 在默认 5 分钟有效期下，约在签发后 4 分钟刷新，为过期留出约 1 分钟余量；若部署配置修改 JWT 有效期，则按 Token 实际 `iat`/`exp` 计算。刷新失败时重新登录；业务 API 返回 401 后由调用方触发一次认证恢复并最多重放原请求一次，403 不触发刷新或重试。

当前已实现 `SystemCredentialStore`：`keyring:` 引用通过 `@napi-rs/keyring` 保存到 Windows Credential Manager 或 Linux Secret Service；Linux 显式固定 Secret Service，缺少服务时失败关闭。`env:` 环境变量 Provider 保留为开发/兼容入口。每个 Master 的引用固定为 `keyring:master/<master-id>`，避免凭证跨 Master 共享。Token 仅驻留进程内存，STDIO 进程退出后清除。

本机命令 `sui-mcp credentials set <master-id>` 通过交互式终端隐藏输入密码，先向 Master 验证管理员登录，成功后才写入系统密钥库；登录失败不会覆盖旧凭证。密码不得通过 MCP Tool 参数或普通 AI 对话录入。凭证缺失/失效分别通过 `credentials_required` / `credentials_invalid` 状态报告。

MCP 启动时会尝试为每个启用的 Master 加载 OpenAPI。凭证缺失或失效时，不注册该 Master 的业务 Tools，但始终保留 `sui_master_status` 和 `sui_refresh_tools`；状态中返回 `credentials_required` / `credentials_invalid` 及本机补录指引。AI 客户端据此提示用户运行独立本地命令，密码不能经过模型上下文或普通 Tool 参数。用户完成隐藏输入后调用 `sui_refresh_tools`，即可加载业务 Tools，无需重启 MCP。

### OpenApiDocumentLoader（OpenAPI 文档加载器）

通过已配置的连接和认证策略获取 Master 的 OpenAPI 文档。必须校验响应内容，限制超时时间和响应体大小，并避免重定向到不可信目标。

当前 `OpenApiDocumentLoader` 已通过 MasterHttpClient 获取注册项指定的 `openApiPath`，并校验 HTTP 状态、JSON 对象结构、OpenAPI 3.0.x/3.1.x 版本以及 `info`、`paths`。`OpenApiOperationScanner` 已枚举 GET/POST/PUT/PATCH/DELETE operation，执行认证生命周期、健康检查、管理员个人中心、菜单/字典/字典项、暂缓接入的支付配置等路径排除；已明确未实现的 assignUserRoles 和 createNode operation 也跳过。缺失或重复 operationId 时按 HTTP 方法和路径生成稳定 fallback ID，并在能力报告中注明。

### OpenApiParser 与 SchemaResolver（文档解析器与 Schema 解析器）

Schema 转换器当前已支持本地 JSON Pointer `$ref`、循环引用检测、对象/数组、required、additionalProperties、minProperties/maxProperties、基础类型、enum、常见字符串/数字约束（含 OpenAPI 3.0 布尔式 exclusiveMinimum/exclusiveMaximum）、nullable、anyOf/allOf，以及 JSON RequestBody 和 Parameter 本地引用。`oneOf` 不再近似转换为普通 union，而是失败关闭并标记 unsupported；const、not、条件 Schema、uniqueItems 等尚未支持的约束同样失败关闭。尚未全面覆盖 discriminator 和所有 3.0/3.1 差异；无法安全表达的 operation 会跳过并记录诊断。文件上传、下载和预览不属于项目功能范围；multipart、非 JSON 媒体类型或 binary Schema 的 operation 保持 unsupported，不注册为普通 JSON Tool。

### OperationFilter（接口筛选器）

将 operation 分类为 eligible、excluded、skipped 或 unsupported。

- **eligible（可注册）：** 当前通用执行器能够安全表达和执行的业务接口。
- **excluded（明确排除）：** 根据策略主动排除的接口，并记录排除原因。
- **skipped（跳过）：** 明确未实现或不应执行的 operation，例如 Master 已标注未实现的 `assignUserRoles`、`createNode`。缺失或重复 operationId 不会直接跳过，而是按 method + path 生成稳定 fallback ID 并在诊断中注明。
- **unsupported（暂不支持）：** 已识别，但当前通用 JSON 执行器不能安全表达或执行的接口；文件上传、下载和预览接口属于明确不支持且不计划扩展的范围。

当前 `OpenApiOperationScanner` 已枚举 GET/POST/PUT/PATCH/DELETE operation，并对认证生命周期、健康检查、页面/静态资源、菜单/字典管理、支付配置 `/api/payment-config` 及指定支付回调路径执行基础排除；明确未实现的 `assignUserRoles`、`createNode` 跳过。缺少或重复 `operationId` 时生成稳定 fallback ID，不会因此丢失业务接口。排除规则按路径段边界匹配，避免把相似前缀的其他业务路由误排除。该规则仍需结合 Master 实际 OpenAPI 文档逐项核验，尤其是个人中心和特殊业务接口。

接口筛选不能演变成第二套业务权限系统。不能仅因为接口是写操作或属于某个业务模块，就将普通业务接口排除。

### ToolRegistry（工具注册表）

根据可注册的 OpenAPI operation 生成 MCP Tool 定义。工具名必须确定、可重复生成、能够检测冲突，并通过 Master 标识进行命名空间隔离。

工具描述应综合 OpenAPI 的 summary、description、tags、HTTP 方法/路径上下文以及输入参数语义，生成便于 AI 理解的说明。

工具输入 Schema 只能由请求输入构建：path 参数、query 参数、受控 header 参数和 JSON requestBody。响应 Schema 不会作为输入参数暴露。当前 `MasterToolCatalog` 已为每个启用的 Master 动态生成带 Master 命名空间的工具名，并使用 summary/description/operationId 生成描述；`sui_master_status` 和 `sui_refresh_tools` 提供状态查询及无重启刷新。

### HttpRequestBuilder 与 HttpExecutor（请求构建器与执行器）

根据经过校验的 Tool 参数构造 HTTP 请求。第一阶段支持 path、query、受控 header 和 JSON 请求体。

执行器必须使用所选注册项中的固定基础 URL，附加对应的 Bearer Token，设置超时和响应大小限制，并防止凭证被转发到其他来源。

当前 `parameter-serializer.ts` 支持常见 Path `simple`/`label`/`matrix`、Query `form`/`deepObject`/`spaceDelimited`/`pipeDelimited` 和 Header `simple` 序列化；未支持 style 或 `allowReserved=true` 显式失败。`operation-request-builder.ts` 合并 Path Item/Operation 参数，映射 Path/Query/Header/JSON Body，并校验 RequestBody Schema。`MasterHttpClient` 只接受注册表 Master ID 和相对路径，限制同源、禁止重定向，校验路径穿越、受控 Header、请求/响应体大小和超时；401 恢复一次管理员认证并最多重放一次，403 不刷新。已由动态 Tool Catalog 调用该请求链路，但尚未构建或集成验证。

### ResponseMapper（响应转换器）

将 Master 成功响应转换为 MCP Tool 结果，保留有用的 JSON 结构。401/403 使用明确的认证/权限错误；4xx 错误仅返回状态码、业务 code/message 等有限信息；5xx 隐藏服务端响应体，避免泄露堆栈和内部基础设施细节。

### RiskConfirmation（高风险操作确认）

针对高影响操作设置明确的确认策略，例如删除用户、删除 VPS、修改管理员权限或重启服务。

确认机制是防止误操作的安全措施，不是 Master 权限的替代品。

当前高风险 Tool 通过 MCP `input_required` 多轮交互请求客户端向用户展示确认；确认响应与同一次 `tools/call` 的原始参数绑定，重入处理器后再次校验。拒绝、取消、未勾选或客户端不支持确认时均不执行。确认预览会隐藏 password/token/secret/credential 等字段。高风险识别基于 DELETE 方法、写操作语义关键词，以及请求参数/Body Schema 中的密码、Token、Secret、Credential、API Key 等字段；仍是防误操作启发式，需按 Master 实际 OpenAPI 清单复核。

### CapabilityReport（能力报告）

当前 `sui_master_capabilities` 已提供每个 Master 的 operation 诊断，展示 registered、excluded、skipped、unsupported 状态及原因；`sui_master_status` 展示凭证和工具加载状态。报告不得包含凭证或敏感运行时数据。

## 4. OpenAPI 发现与工具生成流程

1. 加载指定 Master 的 OpenAPI 文档。
2. 校验文档结构和支持的 OpenAPI 版本。
3. 枚举 HTTP operations。
4. 解析 operation 身份和元数据。
5. 应用少量非业务接口排除策略。
6. 解析输入 Schema，并判断当前执行器是否支持。
7. 生成稳定、带 Master 命名空间的工具名和描述。
8. 检查工具名唯一性和 JSON Schema 合法性。
9. 原子发布新的工具快照。

优先使用 `operationId` 作为 operation 的身份标识。缺失或重复的 operationId 使用 HTTP method + path 的 FNV 稳定哈希作为回退身份，并在能力诊断中保留原因；不依赖接口枚举顺序。

## 5. 请求与响应支持范围

### 第一阶段目标

第一阶段优先支持常见 JSON 业务 API：

- Path 参数
- Query 参数
- JSON 请求体
- 必填/可选字段
- 基本类型和嵌套对象属性
- 数组和枚举
- Bearer JWT 认证
- JSON 成功响应和错误响应

### 明确不支持的接口

文件上传、下载、预览以及对应的 multipart、binary、非 JSON 响应接口不属于 Sui MCP 的功能范围。扫描时将其标记为 unsupported，不注册为 MCP Tool，也不计划增加专用适配器。通用 JSON 执行器不得尝试处理这些接口。

## 6. 错误映射

至少区分以下情况：

- `401`：认证失败或 Token 已过期
- `403`：Master 拒绝当前账号执行操作
- `400` / `422`：请求参数无效或校验失败
- `404`：资源或接口不存在
- `409`：状态冲突
- `429`：请求频率受限
- `5xx`：Master 或上游服务故障
- 网络超时/不可达：连接失败

错误信息应提供足够上下文，帮助 AI 客户端修正输入或解释权限拒绝。不能把 401/403 转换成成功，不能使用权限更高的账号重试，也不能在本地自行推断权限。

## 7. 缓存与刷新

后续应按内容哈希或 ETag 缓存每个 Master 的 OpenAPI 快照。当前刷新会先获取并转换新文档，再替换动态工具注册；持久化缓存和刷新失败时的最近有效快照保留策略仍需完善。

除非底层 operation 身份或配置的 Master 身份发生变化，否则工具身份应在文档刷新前后保持稳定。

## 8. 多 Master 支持

通过服务端注册表标识或明确的工具命名空间选择 Master。MCP 调用方不能提供 URL、主机、协议或任意路径前缀来重定向请求。

每个 Master 分别维护基础 URL（含域名/IP、端口和可选部署路径前缀）、凭证引用、OpenAPI 快照和工具命名空间。新增 Master 只需在本地 `masters.json` 的 `masters` 数组中增加一项，并使用独立 ID 与 `keyring:master/<id>` 凭证引用；不同 Master 的凭证不能隐式共享。

## 9. 运行时与协议基线

- **TypeScript：** 作为独立协议适配器的主要开发语言，启用严格类型检查；不与 Master 强行统一语言，因为两者通过 HTTP/OpenAPI 协作，不共享 Java Service 或进程内 DTO。
- **Node.js LTS：** 部署运行时要求 Node.js 24 或更高 LTS 版本。部署脚本优先使用系统中满足要求的 Node.js；缺少合适版本时，从 Node.js 官方发行源安装用户级运行时，并校验 SHA-256。
- **官方 MCP TypeScript SDK：** 使用 `@modelcontextprotocol/server`，当前固定版本 2.6.0；使用官方 SDK 实现协议与 STDIO 传输，不自行实现 MCP wire protocol。升级 SDK 必须经过依赖评估。
- **Schema 与构建：** 使用 Zod 4 描述 Tool 输入 Schema，TypeScript 编译为 Node.js 可运行的 JavaScript。依赖版本应固定或通过锁文件锁定，不使用运行时动态下载代码。
- **保持轻量：** 第一版不引入 Web 框架、数据库、Spring 类框架或 AI Agent 运行时。只有远程 Streamable HTTP 真正进入实施阶段时，才评估必要的 HTTP 适配依赖。
- **初始传输方式：** 第一阶段使用 STDIO，由 AI 客户端启动 MCP 子进程；不需要将 MCP 作为 24 小时常驻服务。
- **部署位置：** STDIO 进程必须安装在 AI 客户端能够启动它的同一台主机上。把程序安装到远程 VPS 并不会自动让本地 AI 客户端通过 STDIO 访问它。
- **远程传输方式：** 后续再增加 Streamable HTTP。开放前必须明确客户端入站认证、Origin/Host 校验、TLS/反向代理假设、速率限制和会话与调用主体绑定。Session ID 不能被当作凭证。

## 10. 部署设计

- 提供 Linux Bash 与 Windows PowerShell 一键部署脚本。Linux 目标架构为 x86_64 和 ARM64；Windows 首期目标为 x64，ARM64 在实机验证前保持待验证状态。
- 两个平台的脚本均支持 `install`、`update`、`uninstall` 和输出 STDIO 客户端配置；默认安装到当前用户目录，不要求管理员/root 权限。
- 安装/更新时保留用户配置和凭证；卸载默认只删除程序文件，不删除配置，除非用户显式选择清理配置。
- Node.js 运行时优先复用满足版本要求的系统安装；否则安装到用户级目录。下载官方发行包时校验 SHA-256，不执行未经校验的远程脚本。
- 部署脚本不自动创建或启动 systemd 常驻服务。STDIO 进程由 AI 客户端按需启动；未来 Streamable HTTP 常驻部署另行设计。
- 脚本必须检测架构、操作系统、依赖和目录权限，并提供清晰错误信息；不得覆盖现有配置或在日志中输出密钥。
- Windows 使用 PowerShell 脚本和 `.cmd` 启动器；Linux 使用 Bash 脚本。业务代码不得依赖这些平台脚本，所有路径操作必须使用 Node.js 跨平台 API。
- macOS 暂不列入首期部署支持范围，后续按用户实际需求补充和验证。

## 11. 初始交付里程碑

1. 完成文档、TypeScript 工程骨架和部署脚本。
2. 实现 Master 注册表和安全凭证配置。
3. 实现 OpenAPI 加载、operation 筛选、Schema 转换和能力诊断。
4. 实现通用 JSON 请求执行、响应转换和错误映射。
5. 将动态生成的 Tools 注册到 MCP 服务。
6. 实现高影响操作确认和 OpenAPI 文档刷新。
7. 远程 Streamable HTTP 不属于第一阶段；未来确有远程常驻接入需求时，再单独设计认证和网络安全边界。文件上传、下载和预览明确不在项目计划内。

当前代码已支持多个 Master 的独立地址、凭证、OpenAPI 快照和工具命名空间。验证阶段先用单个 Master 完成端到端核验，再验证多 Master 隔离与并发；这属于验证顺序，不代表多 Master 功能尚未实现。


## UST 通用工具适配

Sui MCP 可选桥接本机 Unified Service Tool。调用链为：

`AI 客户端 → Sui MCP → UST CLI 子进程 → UST Tool Handler → Provider Runtime → 供应商 API`

该链路与 Sui Master OpenAPI 工具目录并列，不经过 Master HTTP API。UST 不需要 MCP 服务端、HTTP Server 或常驻 Worker。MCP 使用 `spawn(command, args, { shell: false })` 按需启动 CLI，并通过 stdin 的 `-` 参数传入 JSON。

### 工具发现与调用

- 启动时执行 `ust tools list`，读取 UST Manifest。Manifest 是工具 ID、effect、描述和输入 Schema 的唯一事实来源。
- MCP 将 Manifest 中每个工具动态注册为 `ust_<tool-id>`；工具 ID 中的点号、连字符等会转换为下划线。供应商增加或修改 YAML 工作流后，MCP 无需增加对应业务代码。
- 所有动态工具统一通过 `ust tool <tool-id> -` 调用。不得为 purchase、renew、release 或其他供应商操作名称添加 CLI 特殊分支。
- `provider.schema` 和 `provider.workflow.schema` 用于读取操作/组合工作流的输入 Schema；`provider.call` 执行只读操作；`provider.execute` 执行写操作；`provider.destroy` 执行破坏性操作。其余工具以当前 Manifest 为准。
- `ust_list_providers` 用于查看供应商配置及其声明的操作；`ust_configure_provider` 和 `ust_configure_provider_api_base_url` 是 MCP 提供的本地管理流程。UST 不再提供独立的 capabilities registry 或 `capabilities list` 命令。

### 权限与确认

UST Manifest 的 `effect` 决定 Master 权限类别：

| Manifest effect | Master permission |
|---|---|
| `read` | `ust:read` |
| `write` | `ust:write` |
| `destructive` | `ust:destructive` |
| `admin` | `ust:admin` |

每次调用动态 UST 工具前，MCP 都使用当前已认证的 AI 管理员身份向对应 Master 校验权限。权限类别由 Manifest effect 决定，不按供应商、产品或操作名称硬编码。权限校验失败、异常或总控身份不匹配时均拒绝执行。

所有非只读工具仍要求 MCP 客户端完成显式确认。确认预览对敏感字段脱敏；确认不能替代 Master 授权。不得通过只读工具执行写操作，也不得把 `provider.call` 当作写操作入口。

### 运行与失败边界

UST 配置目录、凭证、缓存和 SQLite 幂等数据库由 UST 自己管理。MCP 只传递本次 JSON 输入，不读取或保存供应商密钥。UST 可执行文件和配置文件路径分别由 `runtime.ust.binaryPath`、`runtime.ust.configPath` 指定；未指定时按运行配置查找本机/相邻安装目录和 PATH。

UST 子进程设置 120 秒超时、1 MiB 输入上限和 8 MiB 输出上限。超时或进程异常不能证明写操作未发生；应按 UST 工具契约查询幂等状态或供应商资源状态，不能盲目重放。UST 不可用时仅 UST 工具不可用，不应影响 Master OpenAPI 工具注册。
