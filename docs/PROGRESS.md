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
- [x] 增加 CredentialProvider 抽象和环境变量引用实现；系统密钥库 Provider 尚未实现。
- [x] 根据 Master 真实管理员登录/刷新接口实现 AuthManager，使用 AI 专用管理员账号，按 Master 隔离管理员 JWT 会话并合并并发认证请求。
- [x] 确认 Master 默认 JWT 有效期为 5 分钟；刷新窗口为过期前 30 分钟，两者不是同一个时间设置。
- [x] 按 Master JWT `iat`/`exp` 安排刷新；刷新失败重新登录，401 恢复与 403 不重试规则已实现接口边界。
- [x] 增加 MasterHttpClient：固定注册表目标、Bearer 管理员 JWT、401 认证恢复后最多重放一次、403 不触发认证恢复。
- [x] Master 配置不保存账号密码或 Token；每个 Master 独立引用凭证。
- [x] AuthManager 增加 `CredentialsRequiredError`，以稳定的 `credentials_required` 代码区分凭证缺失与 Master 401/403；可写入凭证存储接口 `CredentialStore` 已定义，操作系统密钥库和安全录入命令尚未实现。
- [x] 增加配置路径跨平台解析和非 Windows 配置文件权限检查。

- [x] README 更新为 TypeScript 技术基线。
- [x] 架构文档更新运行时、SDK、STDIO 和部署设计。
- [x] 开发规范增加 TypeScript、密钥保护和部署脚本约束。
- [x] 明确 Linux 一键部署目标：x86_64、ARM64。
- [x] 添加 Windows PowerShell 一键部署脚本，首期目标为 Windows x64；ARM64 仍待实机验证。
- [x] 添加 Linux 部署脚本，支持 install、update、uninstall 和输出 STDIO 客户端配置。
- [x] 部署脚本优先复用 Node.js LTS；需要安装时从官方发行源下载并校验 SHA-256。
- [x] 添加 Master 注册表示例配置。
- [x] 明确部署脚本提供 install、update、uninstall 和 STDIO 配置输出。
- [x] 明确安装/更新保留配置，卸载默认保留配置和凭证。
- [x] 明确未经用户授权，不运行构建、测试、打包、部署或服务启动命令。

- [x] 新增 OpenAPI Schema → Zod 转换器基础版：支持本地 JSON Pointer `$ref`、循环引用检测、对象/数组、必填字段、additionalProperties、基础类型、enum、常见字符串/数字约束、nullable、oneOf/anyOf/allOf；参数对象支持 path/query/header 分组，并禁止 Tool 控制 Authorization/Cookie/Host。
- [x] 增加 RequestBody 转换：支持 `application/json` 和 `application/*+json`，解析 RequestBody 本地 `$ref`，保留 required 与媒体类型；非 JSON 媒体类型明确标记为暂不支持。
- [x] 增加 Parameter Object 本地 `$ref` 解析，并接入参数对象转换流程。
- [x] 新增 OpenAPI 参数序列化器：支持 Path `simple`/`label`/`matrix`、Query `form`/`deepObject`/`spaceDelimited`/`pipeDelimited` 和 Header `simple` 常见形式；遇到未支持 style 显式失败。
- [x] 新增 operation 请求构建器：合并 Path Item 与 Operation 参数、替换 Path 占位符、映射 Query/Header/JSON Body，并校验 RequestBody Schema。
- [x] MasterHttpClient 支持受控 Header 参数，保护 Authorization/Host/Cookie 等请求头，并拒绝解码后为 `.`/`..` 的路径段。
- [ ] Schema 转换器仍需处理 OpenAPI 3.0/3.1 差异、discriminator、对象属性数量约束、参数 style/explode 序列化和更多边界情况；尚未构建或测试，不能视为生产就绪。

## 当前实现状态

已完成 TypeScript/Node.js 工程骨架和初始 STDIO MCP 入口；原 Java/Maven 工程文件已移除。已添加 Linux Bash 部署脚本（x86_64、ARM64）和 Windows PowerShell 部署脚本（首期 x64），均提供用户级安装、更新、卸载和输出客户端 STDIO 配置。部署脚本尚未实际执行或做运行验证；Windows ARM64 仍待实机验证。

Master 注册表配置模型、JSON 加载校验、启用实例索引、CredentialProvider 接口和 AuthManager 已建立。AuthManager 使用管理员账号认证，已按 Master 隔离内存管理员 JWT，会合并并发登录/刷新请求，并按 Master 当前 JWT 契约刷新（默认 5 分钟有效期下约每 4 分钟刷新一次）；尚未接入 STDIO 启动流程，也尚未由业务 HTTP Executor 调用。当前只有环境变量凭证 Provider；Windows Credential Manager、Linux Secret Service 尚未实现。凭证缺失时 AuthManager 现可抛出带 `credentials_required` 代码的专用错误；`CredentialStore` 写入接口已定义，但 `credentials set` 隐藏密码录入、管理员登录验证和系统密钥库持久化仍待实现。

MasterHttpClient 已实现通用 JSON HTTP 请求基础：仅接受注册表中的 Master ID 和相对 API 路径，禁止重定向，限制请求/响应体大小，设置请求超时，并只返回必要响应头。401 时调用 AuthManager 恢复管理员认证并重放一次；第二次仍为 401 时将响应交给上层，403 不刷新、不重试。该客户端尚未接入 MCP Tool 执行链路，也未做运行验证。

OpenApiDocumentLoader 已实现：通过 MasterHttpClient 获取注册 Master 配置的 OpenAPI 路径，校验 HTTP 状态、JSON 对象结构、OpenAPI 3.0.x/3.1.x 版本及 info/paths。OpenApiOperationScanner 已实现基础 operation 枚举、非业务路径排除、缺失/重复 operationId 诊断。Schema 转换器现已支持常见 JSON Schema 结构、Parameter 本地引用和 JSON RequestBody 本地引用。新增参数序列化器和 operation 请求构建器，已把请求构建结果对齐 MasterHttpClient 的相对路径、Query、Header 和 JSON Body 接口；MasterHttpClient 支持 deepObject 查询键、受控 Header 和解码路径段穿越检查。尚未与 MCP Tool 注册/执行流程集成，也未做构建或运行验证。文件上传、二进制下载/预览仍需专用适配器。

## 下一步计划

1. 静态审查跨平台部署脚本和 TypeScript 工程；待用户授权后再执行依赖安装、构建或脚本验证。
2. 实现 Windows Credential Manager 和 Linux Secret Service 凭证 Provider，以及 `credentials set` 安全补录命令（隐藏密码输入、先验证后保存）；缺少凭证时返回 `credentials_required`。
3. 完善 operation 筛选规则，补齐 OpenAPI Schema/RequestBody 边界和能力报告。
4. 将参数序列化器、operation 请求构建器和 MasterHttpClient 接入动态 Tool 执行链路，补充响应转换和错误映射。
5. 实现动态 MCP Tool 注册、高风险操作确认和文档刷新。
6. JSON API 闭环稳定后，再增加文件/二进制支持和远程 Streamable HTTP。

## 验证记录

- 已通过 GitHub 集成检查仓库文件并回读核对文档修改。
- 尚未运行 npm install、构建、测试、打包、部署或服务启动命令；没有声称这些操作通过。
