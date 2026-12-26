# 安全设计

## 1. 安全裁决权

Sui Master 是业务权限和数据访问范围的唯一裁决方。Sui MCP 不得引入并行的角色、权限或数据范围系统。

MCP 服务使用专门的 AI 管理员账号访问每个已配置的 Master。该账号的权限由运维人员在 Master 中配置。每次 API 请求都由 Master 现有的认证和权限机制进行校验。

某个 Tool 被注册或展示，不代表当前账号一定有权调用它。

## 2. 认证与凭证

- 远程连接 Master 时使用 HTTPS。
- 使用专门的 AI 管理员账号，不使用人工管理员的个人账号。
- 凭证存放在受保护的密钥机制中；配置文件只保存凭证引用。Token 仅保存在进程内存中。
- 不得将凭证、JWT、Refresh Token、API Key 或生产密钥提交到版本库。
- 不得在日志、链路追踪、异常信息或 Authorization Header 输出中记录凭证。
- 每个 Master 的凭证必须隔离保存。
- 收到 401/403 后不得静默切换账号或提升权限。
- MCP 必须使用 AI 专用管理员账号认证；Master `/api/auth/login` 实际验证 `AdminUser`，普通用户登录不属于 MCP 总控认证流程。
- 当前 Master 不签发独立 Refresh Token；认证管理器只能使用登录返回的管理员 JWT 调用 `/api/auth/refresh-token`。
- Master 默认 JWT 有效期为 5 分钟（`jwtExpiration=300000`）；这是 Token 生命周期，不等同于刷新窗口。
- 刷新接口只接受尚未过期且进入过期前 30 分钟窗口的 JWT。JWT 的 `iat`/`exp` 仅用于客户端安排刷新时间，不能替代 Master 的签名、有效期和 Token 缓存校验。
- 业务 API 返回 401 时，允许认证管理器恢复一次会话，并由 HTTP 执行器最多重放原请求一次；重放仍失败必须返回错误。403 绝不触发认证恢复或重试。

### 凭证引用与存储边界

- `masters.json` 只保存 Master ID、名称、基础 URL、启用状态、OpenAPI 路径和凭证引用；不得保存用户名、密码、JWT 或 Refresh Token。
- 每个 Master 使用独立的 `credentialRef`，禁止跨 Master 隐式复用凭证。
- 凭证由 `SystemCredentialStore` 读取。`keyring:` 引用通过 `@napi-rs/keyring` 使用 Windows Credential Manager 或 Linux Secret Service；`env:` Provider 仅作为开发/兼容入口。
- Linux 强制使用 Secret Service；若当前用户会话没有可用服务，必须明确失败，不得静默降级到仅驻留内存、重启后丢失的 keyutils 或明文文件。
- 首次调用某个 Master 的业务工具时，如果没有凭证，MCP 必须返回可识别的 `credentials_required` 状态，包含 Master 的本地 ID/名称和安全补录指引；AI 客户端据此提示用户完成配置，不能把缺少凭证误报为 Master 权限不足。
- 用户名和密码必须通过本机独立的安全配置入口录入。STDIO 的标准输入/输出由 MCP 协议占用，因此首期采用单独的 `sui-mcp credentials set <master-id>` 本地命令：密码使用隐藏输入，不回显、不进入 AI 对话上下文、MCP Tool 参数或普通日志。
- 凭证补录流程由 `sui-mcp credentials set <master-id>` 完成：验证 Master 已注册且启用、凭证引用严格匹配 `keyring:master/<master-id>`，在交互式 TTY 中隐藏输入密码，先验证管理员登录，成功后才写入系统密钥库。登录失败不保存凭证；替换凭证时保留旧凭证，直到新凭证验证并成功写入。
- AI 可以在对话中询问用户是否愿意配置，并说明需要执行的本地安全录入步骤；不得要求用户把密码直接发到聊天消息中，也不得通过普通 MCP elicitation/tool 参数收集密码。
- 凭证提供器的接口与 Master 注册表解耦；未来增加操作系统密钥库不应改变 OpenAPI 或 HTTP 执行模块。
- Token 仅保存在进程内存中，按 Master 隔离；STDIO 进程退出后清除。不得把 Token 写入注册表文件或日志。

## 3. Master 目标地址完整性

- Master 基础 URL 由运维人员配置，并绑定到注册表中的对应实例。
- MCP Tool 参数绝不能指定任意 URL 或主机。
- 校验已配置 URL；远程部署时仅允许预期的安全传输协议。
- 不得将 Authorization Header 随重定向转发到其他来源。
- 设置连接超时、响应大小限制和安全的重定向策略。
- OpenAPI 文档中的外部引用或 servers URL 不得绕过已配置的 Master 目标地址，除非经过明确的可信配置。

## 4. 权限行为

将指定账号的 Bearer JWT 转发给 Master，并保留 Master 的权限裁决：

- 401 表示认证缺失、无效或已过期。
- 403 表示 Master 拒绝当前操作。
- 不得用本地计算或镜像 Master 权限的方式替代服务端校验。
- 不得在被拒绝后使用另一个账号重试。
- 不得声称某个可见 Tool 对所有配置账号都可执行。

OpenAPI 文档描述的是 API 结构，不授予任何权限。

## 5. 接口筛选

登录、登出、Token 刷新等认证生命周期接口不注册为普通 MCP Tool。同时排除页面/静态资源路由、健康检查和不属于业务能力的内部运维接口。当前 `/api/payment-config/**` 按项目既定范围暂缓接入；Master 明确标注未实现的 `assignUserRoles`、`createNode` 不注册为可执行 Tool。

不能仅根据 HTTP 方法、业务模块或接口是否会修改数据，就大范围排除业务操作。目标是尽可能完整地适配业务 API，并由 Master 自身完成权限检查。

## 6. 高影响操作

对高影响操作按明确策略要求额外确认。典型操作包括删除用户、删除 VPS、修改管理员权限和重启服务。

确认机制只是防止误操作的安全措施，不能授予权限，也不能绕过 Master 的权限校验。

当前高风险 Tool 通过 MCP `input_required` 多轮交互请求客户端向用户展示确认；确认响应与同一次 `tools/call` 的原始参数绑定，处理器重入后重新校验。拒绝、取消、未勾选或客户端不支持确认时均不执行。确认预览会隐藏 password/token/secret/credential 等字段。高风险识别基于 DELETE 方法、写操作的 operationId/summary/path 关键词，以及请求参数/Body Schema 中的密码、Token、Secret、Credential、API Key 等字段；关键词覆盖配置变更、CDK 创建/兑换、资金、权限、账号、迁移、重启等高影响语义。它仍是防误操作启发式，必须结合真实 Master OpenAPI 清单复核。

## 7. 输入与输出处理

- 根据生成的输入 Schema 校验 Tool 参数，再构建请求。
- 安全编码 Path 和 Query 参数；不能把不可信字符串直接拼接到 URL。
- 不允许调用方传入的 Header 覆盖 Authorization、Host 或其他受保护的传输 Header。
- 限制请求体和响应体大小。
- 默认不记录完整请求体或响应体。
- 将 Master 响应内容视为数据，不能当作可执行指令。
- Tool 错误不得泄露堆栈、内部文件路径、凭证或敏感基础设施信息。

## 8. OpenAPI 文档可信边界

OpenAPI 文档只作为元数据和 Schema 输入，不能作为可执行代码。不得执行描述字段或扩展字段中的脚本、表达式。解析引用时必须实施明确的网络访问和信任限制；外部引用不能触发任意出站请求。

## 9. 运维诊断

能力报告可以包含 operationId、HTTP 方法/路径模板、工具名和排除/不支持原因，但不得包含 Token、密码、秘密配置值或用户数据。

涉及安全的配置变更可以被审计，但审计记录不能包含秘密值。


## 10. UST 子进程边界

- UST CLI 路径默认使用 PATH 中的 `ust`，可通过 MCP 配置文件 `runtime.ust.binaryPath` 指定；MCP Tool 参数不能指定可执行文件路径、工作目录、环境变量或 Shell 命令。
- 使用 Node.js `spawn` 并固定参数数组，`shell: false`；请求 JSON 通过标准输入传递，不拼接命令字符串或临时文件路径。
- UST 的供应商凭证、配置目录和幂等数据库由 UST 自己管理。MCP 不读取、复制或记录凭证；仅继承本机运行环境中的 `UST_CONFIG_DIR`、`UST_DB_PATH`。
- UST CLI 输入限制为 1 MiB，标准输出限制为 8 MiB，错误输出只截取有限长度；执行超时后终止子进程并明确提示写操作结果可能未知。
- UST 的远程调用权限由 SUI MCP 在启动 UST CLI 之前向选定的 Master 调用 `POST /api/auth/check-permission` 校验；每次工具调用都重新检查，不缓存授权结论。认证失败、权限拒绝、网络错误或接口响应异常时，MCP 不得启动 UST。
- 权限编码采用 `ust:<tool-id>`。Master 启动时会自动注册这些权限，并按现有机制同步给超级管理员；必须在 Master 权限管理中将需要的权限显式分配给专用 AI 管理员账号。未分配时默认拒绝。状态、供应商/能力目录读取也要求总控管理员会话和对应权限。
- UST 权限码包括：`ust:status`、`ust:providers.list`、`ust:capabilities.list`、`ust:purchase`、`ust:purchase.get`、`ust:resource.get`、`ust:resource.renew`、`ust:resource.renew.get`、`ust:resource.release`、`ust:resource.release.get`、`ust:provider.call`、`ust:provider.execute`。`sui-master` 的 `feature/ai-integration-foundation` 分支已加入 `ust:provider.execute` 的显式初始化注册；部署包含该修改的版本并完成启动权限初始化后，该权限会出现在总控权限管理中。MCP 按 Manifest 工具 ID 映射权限；`resource.renew.batch` 复用 `ust:resource.renew`。管理员仍须单独给 AI 专用管理员分配 `ust:provider.execute`，否则总控继续拒绝。不得把 `ust:provider.call` 只读权限借给写操作。MCP 不自动授予权限。
- 配置文件 `runtime.ustMasterId` 用于明确指定负责 UST 授权的 Master。仅配置一个启用 Master 时可自动选择该实例；存在多个启用实例时必须在配置文件中显式指定，禁止猜测。
- UST 本身不验证 Master 管理员身份或角色，也不接收调用方自报的权限字段。UST 继续负责参数校验、业务规则、幂等和实际执行；SSH 用户直接执行本机 UST CLI 时仍按本机 SSH 访问边界视为管理员。
- MCP 的交互式二次确认只代表用户确认意图，不等于 Master 权限授权。
- MCP 启动时通过 `ust tools list` 读取 UST Manifest 并动态注册工具；Manifest 只负责发现和描述，不构成授权。Schema 无法安全表达时发现失败关闭，不降级为宽松输入。
- 采购、续费、释放分别调用 UST 专用 Tool ID，不得经 `provider.call` 绕过 UST 业务层。通用 `provider.call` 只允许 UST 自身接受的只读工作流。
- UST 的幂等键和 result_unknown 语义必须由调用方保留；超时后先查询对应状态，不自动重放写操作。
