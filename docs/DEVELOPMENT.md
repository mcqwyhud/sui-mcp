# 开发规范

## 1. 仓库工作流程

仓库目前处于初始化阶段，直接使用 `main` 分支。提交应保持范围明确、便于审查。出现并行开发、发布稳定或需要隔离评审时，再创建其他分支。

未经用户明确授权，不运行构建、测试、打包、部署或启动服务的命令。允许进行静态源码检查和文档审查。

## 2. 架构边界

- 本仓库是 MCP 协议适配层，不是 Sui Master 的替代品。
- Master HTTP API 及其现有 Service 仍是业务实现。
- Master 是唯一权限裁决方。
- OpenAPI 是 API operation 和 Schema 元数据的来源。
- MCP Tool 生成应由数据驱动并尽量通用，不按业务模块重复编写适配逻辑。

## 3. API 适配规则

- 优先使用 OpenAPI 的 `operationId` 作为稳定的 operation 身份。
- 生成确定性、带 Master 命名空间的工具名，并检测命名冲突。
- 输入 Schema 只能由 Path、Query、Header 和 requestBody 构建。
- 不能把响应字段暴露为输入参数。
- 登录/登出/Token 刷新、健康检查、页面/静态资源和内部运维接口不注册为普通业务 Tool。
- 不能仅因为普通业务接口是写操作就将其排除。
- 能力诊断中必须保留暂不支持的接口及原因。
- 在对应执行器实现前，不得宣称支持 multipart、二进制、流式响应或复杂 Schema。

## 4. HTTP 执行规则

- Master 只能从可信配置的注册表中选择。
- Tool 参数不能接受任意目标 URL。
- 使用对应 Master 的 Bearer Token。
- 防止调用方覆盖 Authorization 和其他受保护的传输 Header。
- OpenAPI 参数序列化必须按 style/explode 实现；不支持的组合应显式失败，不得默默使用错误编码。
- JSON RequestBody 的媒体类型必须保持为 OpenAPI 声明的 application/json 或 application/*+json。
- 设置超时以及请求/响应大小限制。
- 忠实映射 HTTP 错误，尤其是 401 和 403。
- 避免记录凭证和敏感请求/响应内容。

## 5. 前端联动检查

本仓库当前没有 Vue 前端。

如果未来修改影响到 Master API 契约、DTO、权限逻辑或响应结构，必须检查 `sui-master` 仓库中对应的 Vue 页面、API 封装、Store 和权限指令，并记录是否需要前端同步调整。

仅修改本 MCP 仓库或其文档，不需要因此调整 Vue。

## 6. 修改纪律

每项有实际意义的修改都应遵循：

1. 检查当前仓库状态和相关源码。
2. 实施范围最小且逻辑完整的修改。
3. 检查变更文件及其与整体架构的关系。
4. 在 `docs/PROGRESS.md` 中记录决策、限制和后续步骤。
5. 没有实际执行构建或测试时，不得声称构建或测试通过。

## 7. 技术栈与部署

- 使用 TypeScript 严格模式和 Node.js LTS；当前最低运行版本为 Node.js 24。
- 使用官方 `@modelcontextprotocol/server` SDK，当前固定版本 2.6.0；Tool 输入 Schema 使用 Zod 4。
- 第一阶段使用 STDIO，由 AI 客户端按需启动，不创建常驻服务或 systemd 单元。
- Linux 使用 `scripts/deploy.sh`，目标为 x86_64 和 ARM64。
- Windows 使用 `scripts/deploy.ps1`，首期目标为 x64；ARM64 必须在实机验证后才标记为正式支持。
- 两套脚本均提供安装、更新、卸载和输出 AI 客户端 STDIO 配置能力。
- STDIO 程序应安装在 AI 客户端实际运行的主机上；远程 VPS 部署需要未来的 Streamable HTTP 模式。
- 业务代码必须跨平台：使用 `node:path`、`node:os` 等标准 API；不得假定 `/` 路径、Linux shell、systemd 或特定 home 目录结构。
- 平台差异仅放在部署脚本和少量明确的系统凭证适配器中；不得把 PowerShell/Bash 命令拼接到业务执行路径。
- 部署脚本默认用户级安装；安装或更新不得覆盖已有配置，卸载默认保留配置和凭证。
- 安装脚本如需下载 Node.js，必须使用官方发行源并校验 SHA-256；不得使用未经校验的 `curl | bash` 安装方式。
- 未经用户明确授权，不执行部署脚本，不运行构建或依赖安装命令。

## 8. 配置与密钥

提交的配置示例只能包含安全占位值。真实 Master 地址、账号凭证、JWT 和部署密钥不得进入版本库。POSIX 系统上的配置文件应限制为仅当前用户可读写（权限 0600）；Windows 应使用当前用户 ACL。日志不得输出密钥。
