# 开发进度

## 仓库初始化

- [x] 确认私有仓库 `mcqwyhud/sui-mcp` 已创建。
- [x] 确认仓库初始为空，默认分支为 `main`。
- [x] 决定仓库初始化阶段直接在 `main` 开发。
- [x] 明确项目定位与边界。
- [x] 编写 OpenAPI 到 MCP 的整体架构设计。
- [x] 编写 Master 权限为唯一裁决方的安全设计。
- [x] 编写开发约束和代码审查规范。
- [x] 检查 Sui Master 的 Maven 配置，确认其 Java 版本基线为 Java 21。
- [x] 核对官方 MCP Java SDK，并选定 2.2.1 作为当前依赖版本基线。
- [x] 选择不引入 Spring Boot 的独立 Java/Maven 适配服务。
- [x] 添加 Java 21 Maven 工程描述，并通过 BOM 管理官方 MCP Java SDK 2.2.1。
- [x] 添加初始 STDIO MCP 服务入口。
- [x] 添加构建产物、IDE 文件和本地密钥的忽略规则。
- [x] 将项目文档统一为简体中文。

## 技术决策

- Java 21，与 Sui Master 保持一致。
- 使用 Maven 管理项目和依赖。
- 使用官方 MCP Java SDK 2.2.1，固定依赖版本，不使用浮动版本。
- 第一版不引入 Spring Boot / Spring AI。
- 第一阶段使用 STDIO，避免在远程入站认证和会话绑定尚未设计完成时开放网络监听。
- 后续增加远程 Streamable HTTP 时，必须先完成客户端认证、Origin/Host 校验、TLS/反向代理约束、速率限制和会话主体绑定。
- MCP 业务工具处理逻辑与传输层解耦；是否支持更新的无状态协议，根据目标客户端需求决定。

## 当前实现状态

目前已添加 Java 应用入口，可以通过 STDIO 启动 MCP 服务，并声明支持 tools 能力。尚未注册任何 Master 业务 Tool。

尚未运行构建、测试、打包、部署或服务启动命令。

## 架构决策

- Sui MCP 适配现有 Sui Master HTTP API，不复制业务逻辑。
- OpenAPI 是 operation 元数据和请求 Schema 的来源。
- 使用 AI 专用管理员账号及其 JWT 调用 Master API。
- Master 是权限和数据范围的唯一裁决方。
- 尽可能自动适配所有符合条件的业务 operation；默认只排除少量认证生命周期和非业务接口。
- 高影响操作可以增加确认机制，用于防止误操作。
- 第一阶段优先打通单个 Master 和常见 JSON API。
- 文件传输、二进制响应、流式响应和少见 Schema 结构需要专门适配，在实现前明确标记为不支持。
- Master 目标地址由可信配置固定，Tool 调用方不能提供任意 URL。

## 下一步计划

1. 设计安全的 Master 注册表和每个 Master 独立的凭证配置。
2. 实现 OpenAPI 加载、operation 筛选、Schema 转换和能力诊断。
3. 实现通用 JSON 请求执行、响应转换和错误映射。
4. 将动态生成的 Tools 注册到 MCP 服务。
5. 实现高影响操作确认和 OpenAPI 文档刷新。
6. 增加带入站认证和会话绑定的远程 Streamable HTTP 传输。
7. 在 JSON API 链路稳定后，再增加专用 multipart/二进制支持。

## 验证记录

- 已通过 GitHub 集成检查仓库元数据和初始空仓库状态。
- 文档内容已按当前架构设计完成审阅。
- 构建/测试/打包/部署验证：根据用户要求，尚未执行。
