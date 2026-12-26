# SUI MCP Remote HTTP OAuth

## 运行模式

- `SUI_MCP_TRANSPORT=stdio`：默认模式，保持现有 STDIO 和本地管理员凭据配置。
- `SUI_MCP_TRANSPORT=http`：启动 Streamable HTTP OAuth Resource Server。
- `SUI_MCP_TRANSPORT=both`：同一进程同时启动两种传输。

HTTP 模式使用官方 MCP SDK v2 的 `@modelcontextprotocol/express`、`@modelcontextprotocol/node` 和 `@modelcontextprotocol/server`。SUI MCP 不签发令牌，只验证 Master 签发的访问令牌。

## 必需环境变量

| 变量 | 说明 |
|---|---|
| `SUI_MCP_OAUTH_ISSUER` | Master OIDC/OAuth Issuer，需与 Master 配置一致 |
| `SUI_MCP_OAUTH_CLIENT_ID` | Master 预注册的 SUI MCP Token Exchange 客户端 ID |
| `SUI_MCP_OAUTH_CLIENT_SECRET` | 对应客户端密钥；只放在 SUI MCP 服务端 |
| `SUI_MCP_RESOURCE_URL` | 本 MCP 资源完整 URL，例如 `https://mcp.example.com/mcp` |
| `SUI_MCP_OAUTH_MASTER_ID` | 此 HTTP 端点绑定的 Master registry ID |
| `SUI_MCP_UST_MASTER_ID` | UST 权限校验使用的 Master ID；远程 OAuth 下必须与 OAuth Master ID 相同 |
| `SUI_MCP_HTTP_HOST` | 监听地址，默认 `127.0.0.1` |
| `SUI_MCP_HTTP_PORT` | 监听端口，默认 `3000` |
| `SUI_MCP_HTTP_ALLOWED_HOSTS` | 非回环监听必须配置的逗号分隔 Host allowlist |

同时确保 `config/masters.json` 中存在该 Master，且 `SUI_MCP_OAUTH_MASTER_ID` 与 registry 的 ID 一致。

## 请求身份与授权流程

1. AI 客户端通过 OIDC Authorization Code + PKCE 向 Master 登录，取得 audience 为 MCP Resource URL、scope 含 `mcp` 的用户 Access Token。
2. MCP SDK v2 的 `requireBearerAuth` 调用 Master Token Introspection，逐次验证 active、sub、audience、scope 和过期时间。
3. MCP 从 Introspection 的已验证结果提取稳定管理员 ID 和 Master ID；不接受请求参数自报的 adminId。
4. MCP 以服务端专用客户端凭据执行 RFC 8693 Token Exchange，交换出 audience 为 `sui-master-api` 的短期委托令牌。
5. Master API 过滤器验证签名、Issuer、Audience、授权记录 active 状态，并从数据库读取管理员当前权限。
6. 每个工具调用都以该管理员身份经过 Master 业务权限检查；MCP 进程级 STDIO 凭据不会作为远程 HTTP 调用的回退凭据。

HTTP OAuth 进程绑定单一 Master Issuer / Master ID。多总控环境应为每个独立身份源配置独立 MCP 端点，不能将一个 Master 的令牌拿去调用另一个 Master。

## 安全部署

- MCP HTTP 服务建议只监听回环地址，由 HTTPS 反向代理转发。
- 如果监听非回环地址，必须设置 `SUI_MCP_HTTP_ALLOWED_HOSTS`。如果服务监听回环地址但由反向代理保留公网 Host 头，也应将公网域名加入 allowlist。
- 不要把 MCP 服务端客户端密钥发给 AI 客户端；客户端只持有自己的用户访问令牌。
- 不要把共享 Master 凭据用于远程 HTTP 业务调用。共享凭据仅用于现有 STDIO 配置及服务启动时的 OpenAPI 工具目录读取；远程业务调用必须使用当前请求的委托令牌。
- MCP 远程工具目录按已验证的 Master ID 过滤；不显示其他 Master 的工具。远程模式禁用进程级凭据刷新工具。
- STDIO 继续使用每个本地运行实例的凭据配置；不要让多个管理员共享同一个凭据文件或工作目录。
