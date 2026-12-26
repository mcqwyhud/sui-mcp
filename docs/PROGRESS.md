# 开发进度

## 仓库初始化

- [x] 创建私有仓库并确认默认分支为 `main`。
- [x] 完成项目定位、OpenAPI → MCP 架构、安全原则和开发规范文档。
- [x] 将项目文档统一为简体中文。
- [x] 确认 MCP 适配层不复制 Master 业务逻辑，Master 是唯一权限裁决方。
- [x] 确认第一阶段使用 STDIO，由 AI 客户端按需启动。

## 技术决策

- 使用 TypeScript + Node.js LTS，不再使用 Java/Maven。
- Node.js 最低运行版本为 24；部署脚本优先复用合适的系统 LTS 版本。
- 使用官方 MCP TypeScript SDK `@modelcontextprotocol/server`，当前固定版本 2.6.0。
- 使用 Zod 4 定义 Tool 输入 Schema，启用 TypeScript 严格模式。
- 第一版保持轻量，不引入 Web 框架、数据库或 AI Agent 运行时。
- 第一阶段使用 STDIO；远程 Streamable HTTP 等入站认证、安全边界完成设计后再实施。
- STDIO 部署位置必须是 AI 客户端能够启动 MCP 子进程的主机；远程 VPS 部署需要未来的 HTTP 传输。

## 已完成

- [x] 增加带 schemaVersion 的 Master 注册表配置结构和严格校验。
- [x] 增加 MasterRegistry，只向调用方提供已启用的 Master。
- [x] 增加 CredentialProvider/CredentialStore 抽象、环境变量兼容 Provider 和 Windows/Linux 系统密钥库 Provider。
- [x] 根据 Master 真实管理员登录/刷新接口实现 AuthManager，使用 AI 专用管理员账号，按 Master 隔离管理员 JWT 会话并合并并发认证请求。
- [x] 确认 Master 默认 JWT 有效期为 5 分钟；刷新窗口为过期前 30 分钟，两者不是同一个时间设置。
- [x] 按 Master JWT `iat`/`exp` 安排刷新；刷新失败重新登录，401 恢复与 403 不重试规则已实现接口边界。
- [x] 增加 MasterHttpClient：固定注册表目标、Bearer 管理员 JWT、401 认证恢复后最多重放一次、403 不触发认证恢复。
- [x] Master 配置不保存账号密码或 Token；每个 Master 独立引用凭证。
- [x] AuthManager 增加 `credentials_required` / `credentials_invalid` 专用错误；管理员登录验证成功后才允许保存凭证，认证请求禁止重定向并限制响应体大小。
- [x] 增加配置路径跨平台解析和非 Windows 配置文件权限检查。

- [x] README 更新为 TypeScript 技术基线。
- [x] 架构文档更新运行时、SDK、STDIO 和部署设计。
- [x] 开发规范增加 TypeScript、密钥保护和部署脚本约束。
- [x] 明确 Linux 一键部署目标：x86_64、ARM64。
- [x] 添加 Windows PowerShell 一键部署脚本，首期目标为 Windows x64；ARM64 仍待实机验证。
- [x] 添加 Linux 部署脚本，支持 install、update、uninstall 和输出 STDIO 客户端配置。
- [x] 部署脚本优先复用 Node.js LTS；需要安装时从官方发行源下载并校验 SHA-256。
- [x] 添加 Master 注册表示例配置。
- [x] 明确 Master `baseUrl` 包含协议、域名/IP、端口和可选部署路径前缀，并补充多 Master 配置示例及独立凭证引用说明。
- [x] 明确部署脚本提供 install、update、uninstall 和 STDIO 配置输出。
- [x] 明确安装/更新保留配置，卸载默认保留配置和凭证。
- [x] 明确未经用户授权，不运行构建、测试、打包、部署或服务启动命令。

- [x] 新增 OpenAPI Schema → Zod 转换器基础版：支持本地 JSON Pointer `$ref`、循环引用检测、对象/数组、必填字段、additionalProperties、基础类型、enum、常见字符串/数字约束、nullable、anyOf/allOf；`oneOf`、const、条件 Schema、uniqueItems 等无法精确表达的约束失败关闭；参数对象支持 path/query/header 分组，并禁止 Tool 控制 Authorization/Cookie/Host。
- [x] 增加 RequestBody 转换：支持 `application/json` 和 `application/*+json`，解析 RequestBody 本地 `$ref`，保留 required 与媒体类型；非 JSON 媒体类型明确标记为暂不支持。
- [x] 增加 Parameter Object 本地 `$ref` 解析，并接入参数对象转换流程。
- [x] 新增 OpenAPI 参数序列化器：支持 Path `simple`/`label`/`matrix`、Query `form`/`deepObject`/`spaceDelimited`/`pipeDelimited` 和 Header `simple` 常见形式；遇到未支持 style 显式失败。
- [x] 新增 operation 请求构建器：合并 Path Item 与 Operation 参数、替换 Path 占位符、映射 Query/Header/JSON Body，并校验 RequestBody Schema，保留 application/*+json 媒体类型。
- [x] MasterHttpClient 支持受控 Header 参数、JSON 媒体类型、查询参数编码、路径穿越/双重编码检查、请求/响应体限制和重定向禁止。
- [x] Schema 转换器补充 `minProperties`/`maxProperties`、默认 `additionalProperties=true` 保留字段、OpenAPI 3.0 布尔式 exclusiveMinimum/exclusiveMaximum；对 `oneOf`、const、条件 Schema、uniqueItems 等尚未精确支持的约束失败关闭。
- [ ] Schema 转换器仍需处理 OpenAPI 3.0/3.1 全部差异、discriminator、Parameter content、更多边界情况；尚未构建或测试，不能视为生产就绪。

## 当前实现状态

已完成 TypeScript/Node.js 工程骨架和初始 STDIO MCP 入口；原 Java/Maven 工程文件已移除。已添加 Linux Bash 部署脚本（x86_64、ARM64）和 Windows PowerShell 部署脚本（首期 x64），均提供用户级安装、更新、卸载和输出客户端 STDIO 配置。部署脚本尚未实际执行或做运行验证；Windows ARM64 仍待实机验证。

Master 注册表配置使用 `baseUrl` 表示完整 Master 基础地址（协议 + 域名/IP + 可选端口 + 可选反向代理路径前缀）；`masters` 数组支持多个实例，每个实例使用唯一 ID、独立 keyring 凭证引用和独立工具命名空间。README 与示例配置已补充域名、IP、自定义端口、子路径及多 Master 的填写方式。

Master 注册表、AuthManager、MasterHttpClient 已接入 STDIO 运行入口。管理员凭证通过 `SystemCredentialStore` 保存：Windows 使用系统 Credential Manager，Linux 强制使用 Secret Service；`env:` 保留为开发兼容方式。`sui-mcp credentials set <master-id>` 使用隐藏密码输入，先验证管理员登录，成功后写入系统密钥库；缺失/失效凭证分别报告 `credentials_required` / `credentials_invalid`。Token 只保存在进程内存，按 Master 隔离。

MasterHttpClient 已接入动态 Tool 执行链路：仅接受注册表中的 Master ID 和相对 API 路径，禁止重定向，限制请求/响应体大小，设置请求超时，保护认证及传输请求头，并保留 OpenAPI JSON 媒体类型。401 时调用 AuthManager 恢复管理员认证并重放一次；第二次仍为 401 时将响应交给上层，403 不刷新、不重试。尚未做构建或运行验证。

OpenApiDocumentLoader、OpenApiOperationScanner、Schema Converter、Parameter Serializer 和 Operation Request Builder 已实现基础版本。缺失或重复 operationId 会根据 HTTP 方法和路径生成稳定 fallback ID，并在能力报告中注明；已明确未实现的 `assignUserRoles`、`createNode` 仍跳过；支付配置 `/api/payment-config` 按既定暂缓范围排除。新增 `MasterToolCatalog`，从每个启用 Master 的 OpenAPI 动态生成带 Master 命名空间的 MCP Tools，并将已校验参数映射到 MasterHttpClient。MCP 静态工具 `sui_master_status` 查询 Master/工具状态，`sui_master_capabilities` 展示每个 operation 的 registered/excluded/skipped/unsupported 诊断，`sui_refresh_tools` 重新加载 OpenAPI 并动态替换工具，无需重启。刷新失败时保留上一次可用工具目录。高风险操作通过 MCP `input_required` 请求用户确认，识别 DELETE、管理员/权限/余额/重启/迁移、配置变更、CDK 创建/兑换及资金相关等写操作，并扫描请求参数和 Body Schema 的密码/Token/Secret 等字段；拒绝/取消/客户端不支持确认时失败关闭。当前已连接主要 JSON API 请求链路，但没有构建或运行验证；文件上传、下载和预览不属于项目范围，相关 multipart、非 JSON/binary operation 保持 unsupported，不注册为 MCP Tool，不计划开发专用文件适配器。

## 第一阶段冻结后的验收事项

第一阶段功能范围冻结，不再主动扩展功能。后续仅处理验收中发现的阻断性缺陷，或用户明确提出的新需求。

1. 使用实际部署 Master 的 OpenAPI JSON，逐项复核 registered/excluded/skipped/unsupported 诊断及高风险操作识别；静态 Controller 对照不能代替运行时 OpenAPI 结果。
2. 完成 Windows x64 与 Linux x86_64/ARM64 实机验证，重点验证系统密钥库、隐藏输入、Node.js 原生模块和一键部署；Windows ARM64 在实机验证前不列为正式支持。
3. 在可联网且 Node.js 24+ 的环境生成并提交 package-lock.json；已加入 GitHub Actions CI，在 Ubuntu/Windows + Node.js 24 上生成临时锁文件、执行 npm ci、TypeScript check、build 和单元测试。
4. OpenAPI 3.0/3.1 的 discriminator、Parameter content、更多 Schema 边界、完整响应 Schema 校验和持久化文档缓存属于后续能力，不阻碍本阶段静态代码冻结，但不应宣称已支持。
5. 远程 Streamable HTTP 暂不纳入第一阶段；只有未来确有远程常驻接入需求时再单独设计。文件上传、下载和预览明确不在项目计划内。

## 本轮静态审查修正（2026-12-21）

- [x] 对照 `sui-master` `feature/ai-integration-foundation` 分支全部 Web Controller 路由清单，发现并排除暂缓接入的 `/api/payment-config/**`。
- [x] 跳过 Master 已明确标注未实现的 `createNode`；继续跳过未实现的 `assignUserRoles`，避免把返回成功但不执行的接口暴露为可执行工具。
- [x] 扩展高风险确认关键词，覆盖配置写入、CDK 创建/兑换、支付/资金操作、启停和解锁等语义；普通 GET 查询不因这些关键词触发确认。
- [x] 修复 Schema 转换中 `additionalProperties` 默认语义、required 但未声明 properties 的字段、min/maxProperties 和 OpenAPI 3.0 exclusiveMinimum/exclusiveMaximum。
- [x] 对无法精确表达的 `oneOf`、const、条件 Schema、uniqueItems 等关键字失败关闭，避免把约束错误放宽后注册。
- [x] 静态检查 Windows 部署脚本时修复 Node ZIP 解压目录名截断问题，并优先依据操作系统架构识别 ARM64，避免仿真进程架构误判。
- [x] TypeScript 检查、构建和单元测试已由 GitHub Actions 在 Ubuntu/Windows + Node.js 24 验证通过（run `50788030734`）。
- [ ] 真实 Master OpenAPI 运行时覆盖、Windows/Linux 实机部署及系统密钥库实测仍未执行。
- [x] 静态审查发现部署升级原先先删除旧程序目录再替换；Linux/Windows 脚本现先保留旧版本备份，替换失败时尝试恢复旧版本。此回滚路径尚未在实机执行验证。
- [x] 扩展高风险字段扫描：除检查参数名称外，也递归检查对象型 Path/Query/Header 参数 Schema，避免嵌套 password/token/secret 等字段漏掉确认要求。

## 验证记录

- 已通过 GitHub 集成检查仓库文件并回读核对文档修改。
- GitHub Actions run `50788030734` 已通过：Node.js 24 的 Ubuntu 与 Windows 两个 job 均完成依赖安装、TypeScript 检查、构建和 14 项单元测试（14 passed，0 failed）。


## 第一阶段收尾静态审查（2026-12-21）

- [x] 对照 GitHub main 分支完整文件树，审查 README、架构/安全/开发文档、依赖配置、Master 配置校验、认证与凭证、HTTP 客户端、OpenAPI Loader/Scanner/Schema/参数序列化/请求构建、动态 Tool Catalog、入口及 Windows/Linux 部署脚本。
- [x] 修复 Linux/Windows 安装器事务边界：旧版本备份保留到程序目录切换、启动器写入和配置初始化全部成功后才清理；失败时尝试恢复旧版本。
- [x] 启动器采用临时文件写入后替换，避免直接覆盖导致半写入文件。
- [x] 加强 Master API 与 OpenAPI operation 路径检查，递归检查多层百分号编码，拒绝深层编码的路径回退或分隔符。
- [x] Schema 转换遇到带约束兄弟字段的 $ref 不再静默忽略；enum 与其他约束组合按类型进行交叉校验，无法安全处理的组合明确标记 unsupported。
- [x] 修复 README 中 Windows PowerShell 部署命令的路径示例。
- [x] 本轮只修改 sui-mcp；没有修改 Master API、DTO、权限逻辑或响应结构，因此不需要 Vue 页面/API/Store 同步调整。
- [ ] 仓库目前仍未提交 package-lock.json；CI 会在运行环境解析并安装依赖，后续应将经过验证的锁文件纳入版本控制以固定传递依赖版本。
- [ ] Linux/Windows 安装升级回滚、密钥库、隐藏输入、MCP 客户端联调及真实 Master OpenAPI 覆盖均未实测。
- [x] 第一阶段功能冻结；后续只处理验收阻断项或用户明确提出的新任务。

## S-UI 远程管理扩展（2026-12-21）

- [x] `sui-core` 新增统一 `SuiManageRequest` / `SuiManageResponse` / `SuiManageCmd`，并注册 `CmdModule.suiManageCmd = 6`。
- [x] `sui-agent` 新增 `SuiManageAction`，显式注册 Action 扫描，覆盖入站、出站、路由及状态查询。
- [x] Agent 校验 `targetServerId == AgentConfigLoader.config.pid`，使用 operation 白名单，禁止请求错误路由到其他 VPS 后执行。
- [x] 入站写操作后重新加载 SuiDataHolder，并复用现有单向节点同步消息提交完整入站列表；响应明确区分 S-UI 保存、刷新和同步消息提交状态。
- [x] `sui-master` 在 VpsData 新增非数据库字段 `brokerEndpointId`；上线事件记录远端 `idHash`，下线事件按 endpoint 匹配，防止旧连接迟到事件清理新连接状态。
- [x] `sui-master` 新增 `/api/sui/{serverId}/query` 与 `/api/sui/{serverId}/execute`，分别使用 `view:sui` / `edit:sui` 权限，并沿用现有 BrokerClient + endpoint 定向请求/响应。
- [x] Master 使用现有 PermissionScanner 自动发现并注册新权限；不新增数据库表，不修改 Node/VPS 关系。
- [x] Master Broker 请求等待上限设为 60 秒；MCP HTTP 请求超时设为 70 秒。IoGame 21.34 将 RemotingException/InterruptedException 转换为系统错误响应，超时与连接异常不保证能稳定区分；错误结果应视为可能未知，写操作先查询再决定是否重试。
- [x] `sui-mcp` 继续复用 OpenAPI 动态 Tool 发现；S-UI 写操作标记为高风险并要求用户确认，查询操作标记为只读。
- [x] 更新 `docs/SUI_REMOTE_MANAGEMENT.md`，记录实现内容、错误码、超时预算和验证边界。
- [ ] 尚未执行 `sui-core` / `sui-agent` Maven 构建与测试；`sui-master` Maven 构建/测试按约束未运行。
- [ ] 尚未通过真实 Master `/v3/api-docs` 验证 S-UI 新 operation 是否出现在动态工具目录中；这属于接口发现与调用链验收，不进行权限体系检查。
- [ ] 尚未实测多 Agent endpoint 定向、Agent 目标二次校验、S-UI API 操作、Broker 超时和入站同步。
- [ ] 尚未在 MCP 客户端实际调用 `sui_refresh_tools` 并完成端到端测试。


## 与 Master 节点 Metadata 的动态契约联动（2026-12-21）

- [x] `sui-master` feature/ai-integration-foundation 已为 Node API 增加 `nodeType`、`typeName`、`autoAssign`、`metadataJson` 运行时字段，并通过 `@Schema` 暴露给 SpringDoc。
- [x] MCP 不增加针对 Node Metadata 的专用 Tool 或重复 DTO；`MasterToolCatalog` 继续从 Master OpenAPI 动态读取 Node API Schema，随文档刷新获得新字段。
- [x] 已确认子控 `Tooll.sendNodeMsg()` / `reportInboundChanges()` 直接上报 `SuiDataHolder` 中的 Core `Inbound` 对象；S-UI `metadata` 通过 Core `Inbound.setMetadata(JsonNode)` 保存为 `metadataJson`，可进入现有 Protobuf 上报链路，不需要额外新增消息字段。
- [ ] 尚未使用真实 Master `/v3/api-docs` 执行 `sui_refresh_tools` 并确认 Node operation 的最终 Tool Schema；需要完成运行时验收。
- [ ] 仍未执行 npm 依赖安装、TypeScript check/build 或 MCP 客户端联调；按项目开发约定，等待用户明确授权后再执行。


## UST 通用工具接入（2026-12-22）

- [x] 对照 `unified-service-tool` 的 `docs/TOOL_CONTRACT.md`、CLI 和 Tool Handler 实现确认调用契约；不修改 UST 仓库。
- [x] 新增 `src/ust/ust-tool-catalog.ts`，通过本机 UST CLI 子进程调用，不增加 HTTP 服务或常驻进程。
- [x] 注册供应商/能力发现、通用采购/采购状态、资源查询、续费/续费状态、释放/释放状态及任意供应商只读工作流调用工具。
- [x] 采购、续费、释放请求不按 VPS/域名/住宅 IP 写死字段，完整 JSON 请求交由 UST Tool Handler 校验。
- [x] 保留 UST 专用写操作入口；`provider.call` 仅用于 UST 配置中标记为 read 的工作流。
- [x] MCP 通过 `runtime.ust.binaryPath` 配置 UST CLI；继承 UST 自己的 `UST_CONFIG_DIR` 和 `UST_DB_PATH`，不复制供应商凭证。
- [x] 子进程执行禁用 Shell，设置 120 秒超时、1 MiB 输入和 8 MiB 输出上限；超时错误提示写操作结果可能未知。
- [ ] 尚未执行 TypeScript 检查、构建或测试；按仓库开发约定，等待用户明确授权。
- [ ] 尚未在安装 UST CLI 和真实供应商配置的环境执行 MCP 联调；尚未验证所有 UST 操作的实际输入输出。

## UST Manifest 自动发现改造（2026-12-26）

- [x] UST CLI 新增 `ust tools list`，直接输出内嵌 Manifest，不加载供应商配置、不初始化数据库、不触发任何业务副作用。
- [x] 增加 CLI 测试，验证 Manifest JSON、版本、工具数量及参数错误。
- [x] SUI MCP 启动时自动读取 Manifest，按工具 ID、说明、effect 和 inputSchema 动态注册工具；不再手工维护采购/续费/释放等固定业务工具定义。
- [x] MCP Schema 转换覆盖当前 Manifest 实际使用的对象、数组、必填字段、additionalProperties、enum、const、uniqueItems、字符串和数值约束；遇到无法安全表达的关键字时拒绝注册，不放宽约束。
- [x] 每次动态工具调用仍通过总控 `/api/auth/check-permission` 逐次授权；effect 只控制确认流程，不作为授权凭证。
- [x] 对照总控权限初始化机制，并在 `sui-master` 的 `feature/ai-integration-foundation` 分支新增 `ust:provider.execute` 显式权限注册；部署该分支修改后的版本并完成启动初始化后，权限将出现在总控权限管理中。AI 专用管理员仍须显式分配该权限；`resource.renew.batch` 继续复用 `ust:resource.renew`。
- [x] 子进程仍使用 `shell: false`、stdin JSON、输入/输出限制和超时；不再把 CLI stderr 原文返回给 AI 客户端，避免意外泄露供应商敏感信息。
- [x] UST GitHub Actions 已通过 Go tests、供应商配置校验、静态分析及 Linux/Windows/macOS x64/ARM64 构建矩阵。
- [x] SUI MCP GitHub Actions 已通过 Node.js 24 的 Ubuntu/Windows TypeScript 检查、构建和全部单元测试（最新代码 run `51861490925` 两个平台的测试步骤均成功）。
- [x] 复核旧 `feature/ust-integration` 的 7 个独有提交：内容是通用任意命令源适配器，缺少本项目要求的逐工具 Master 权限校验，不合并；当前 UST 专用集成已实现更严格的边界。
- [x] 复核 `feature/mcp-completion`：相较 main 无独有提交，属于过期分支。
- [ ] 尚未在真实安装 UST 的主机上验证 Manifest 发现及采购/续费/释放端到端流程。
