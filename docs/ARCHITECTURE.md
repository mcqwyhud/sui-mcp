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

保存已配置的 Master 实例。每个实例具有稳定的本地标识、固定的基础 URL 和凭证引用。注册表由服务端配置控制，不能由 MCP 调用方临时指定目标。

### CredentialProvider / AuthManager（凭证提供器与认证管理器）

为指定 Master 获取 AI 专用管理员账号的凭证，并取得或提供对应 JWT。密钥必须来自受保护的密钥来源或本地受保护配置。凭证不得出现在日志、工具描述、异常信息或能力报告中。

### OpenApiDocumentLoader（OpenAPI 文档加载器）

通过已配置的连接和认证策略获取 Master 的 OpenAPI 文档。必须校验响应内容，限制超时时间和响应体大小，并避免重定向到不可信目标。

### OpenApiParser 与 SchemaResolver（文档解析器与 Schema 解析器）

解析 OpenAPI operation，并解析 Schema 引用。分阶段支持常见 JSON Schema/OpenAPI 结构，包括 `$ref`、循环引用检测、对象属性、数组、required 字段、enum、format、nullable，以及常见组合结构（`allOf`、`oneOf`、`anyOf`）。遇到递归引用时必须安全失败，不能无限循环。

### OperationFilter（接口筛选器）

将 operation 分类为 eligible、excluded、skipped 或 unsupported。

- **eligible（可注册）：** 当前通用执行器能够安全表达和执行的业务接口。
- **excluded（明确排除）：** 根据策略主动排除的接口，并记录排除原因。
- **skipped（跳过）：** 因缺少或存在无效元数据而不注册的接口，例如缺少稳定身份或 operationId 冲突。
- **unsupported（暂不支持）：** 已识别，但当前适配器尚不能正确执行的接口，例如尚未实现的二进制或 multipart 处理路径。

接口筛选不能演变成第二套业务权限系统。不能仅因为接口是写操作或属于某个业务模块，就将普通业务接口排除。

### ToolRegistry（工具注册表）

根据可注册的 OpenAPI operation 生成 MCP Tool 定义。工具名必须确定、可重复生成、能够检测冲突，并通过 Master 标识进行命名空间隔离。

工具描述应综合 OpenAPI 的 summary、description、tags、HTTP 方法/路径上下文以及输入参数语义，生成便于 AI 理解的说明。

工具输入 Schema 只能由请求输入构建：path 参数、query 参数、允许使用的 header 参数和 requestBody。响应 Schema 描述的是输出，不能错误地作为输入参数暴露。

### HttpRequestBuilder 与 HttpExecutor（请求构建器与执行器）

根据经过校验的 Tool 参数构造 HTTP 请求。第一阶段支持 path、query、受控 header 和 JSON 请求体。

执行器必须使用所选注册项中的固定基础 URL，附加对应的 Bearer Token，设置超时和响应大小限制，并防止凭证被转发到其他来源。

### ResponseMapper（响应转换器）

将 Master 成功响应转换为 MCP Tool 结果。尽可能保留有用的结构化 JSON。将 HTTP 错误映射为简洁、可操作的工具错误，但不能泄露 Token、堆栈信息、内部主机细节或敏感响应字段。

### RiskConfirmation（高风险操作确认）

针对高影响操作设置明确的确认策略，例如删除用户、删除 VPS、修改管理员权限或重启服务。

确认机制是防止误操作的安全措施，不是 Master 权限的替代品。

确认记录必须绑定：
- 确切的 Master 实例标识
- 确切的 operation 身份
- 已校验参数的规范化摘要
- 有效期和一次性使用约束

### CapabilityReport（能力报告）

提供接口发现与适配诊断，展示每个 operation 的状态：registered、excluded、skipped 或 unsupported，并说明原因。报告不得包含凭证或敏感运行时数据。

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

优先使用 `operationId` 作为 operation 的身份标识。缺失或重复的 operationId 必须产生明确诊断，不能依赖接口枚举顺序生成不稳定身份。只有在明确制定确定性兼容策略后，才考虑使用 path + method 作为回退身份。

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

### 分阶段支持

Multipart 上传、二进制下载/预览、流式响应和复杂多态 Schema 需要专用处理逻辑。不能把这些请求交给通用 JSON 执行器，也不能将其伪装成已支持。未实现前必须标记为 unsupported。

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

按内容哈希或可用的 ETag 等校验标识缓存每个 Master 最近一次有效的 OpenAPI 快照。刷新时必须先构建并校验完整的新快照，再原子替换当前快照。刷新失败时保留最近一次有效快照，并报告刷新失败。

除非底层 operation 身份或配置的 Master 身份发生变化，否则工具身份应在文档刷新前后保持稳定。

## 8. 多 Master 支持

通过服务端注册表标识或明确的工具命名空间选择 Master。MCP 调用方不能提供 URL、主机、协议或任意路径前缀来重定向请求。

每个 Master 分别维护基础 URL、凭证引用、OpenAPI 快照和工具命名空间。不同 Master 的凭证不能隐式共享。

## 9. 运行时与协议基线

- **Java 21：** 与 Sui Master 当前 Java 基线一致，同时使用受支持的 LTS 版本。
- **Maven：** 使用常规 Maven 工程，便于现有 Java 开发生态维护。
- **官方 MCP Java SDK：** 使用上游 SDK，不自行实现 MCP wire protocol、工具列表或传输行为。固定经过核对的稳定版本，并在适当时通过 BOM 统一管理 SDK 依赖。
- **第一版不引入 Spring Boot：** MCP 适配器是一个轻量独立服务。避免继承 Master 的 Web 应用栈，也不为暴露 MCP 而额外引入 Spring AI。只有出现明确运维需求时才考虑引入框架。
- **初始传输方式：** 第一阶段先使用 STDIO。它基于进程通信，可以避免在服务端入站认证边界尚未实现前暴露网络监听端口。
- **远程传输方式：** 后续再增加 Streamable HTTP。开放前必须明确客户端入站认证、Origin/Host 校验、TLS/反向代理假设、速率限制和会话与调用主体绑定。SDK 的传输实现本身不等于客户端认证；Session ID 不能被当作凭证。
- **协议兼容：** 初始目标为当前成熟的会话式 MCP 协议。业务工具处理器和 Master HTTP 执行逻辑必须与传输方式解耦。SDK 也提供更新的无状态协议实现，可在目标客户端需要时增加。
- **SDK 版本：** 初始化时核对并固定官方 Java SDK 2.2.1，支持 Java 17+；依赖版本应通过明确的升级评审调整，不能使用浮动版本。

## 10. 初始交付里程碑

1. 完成文档和仓库开发规范。
2. 建立 Java 21 / Maven 工程骨架和 MCP 服务入口。
3. 实现 Master 注册表和安全凭证配置。
4. 实现 OpenAPI 加载、解析、筛选和能力报告。
5. 实现工具生成和通用 JSON HTTP 执行。
6. 实现错误映射、文档刷新和高风险操作确认。
7. 在 JSON API 链路稳定后，增加专用文件/二进制支持和更广泛的 Schema 兼容能力。

第一阶段应优先完成单个 Master、STDIO 传输和完整 JSON API 调用闭环，再扩展远程传输及多 Master 运维能力。
