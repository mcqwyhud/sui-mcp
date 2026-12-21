# S-UI 远程管理实施设计

> 状态：代码实现已提交；构建、部署与实机联调待完成
>
> 本文记录 `sui-mcp`、`sui-master`、`sui-agent`、`sui-core` 四个仓库协同实现 S-UI 远程管理的目标架构、职责边界、接口能力及实施结果。代码已提交并完成静态回读；构建、部署和真实 Broker/S-UI 联调仍需执行。凡标注“待验证”的内容均属于运行验证，不应误认为已实测。

## 1. 背景与目标

当前 MCP 已具备连接 Sui Master、使用管理员账号认证、读取 Master OpenAPI 并动态生成 MCP Tools 的基础能力。本次扩展的目标，是让 AI 在既有 Master 权限约束下，能够管理各 VPS 上 S-UI 的入站、出站和路由配置。

目标请求链路：

```text
AI 客户端
   │ MCP tools/call
   ▼
sui-mcp
   │ HTTPS + Master 管理员 JWT
   ▼
sui-master（权限校验、目标定位、请求转发）
   │ IoGame Broker（逻辑服之间请求/响应）
   ▼
sui-agent（目标 VPS 上的子控）
   │ 本机 S-UI API v2
   ▼
S-UI

共享协议：sui-core（Master 与 Agent 编译时共同依赖，不是运行时转发节点）
```

关键原则：

1. **总控负责管理入口和权限边界。** MCP 只调用 Master HTTP API；不直接连接 VPS，也不保存每台 VPS 的 S-UI Token。
2. **子控负责 S-UI 业务操作。** S-UI API v2 的调用、配置转换、保存和结果判断均在对应 VPS 的 Agent 内完成。
3. **复用现有节点与房间关系。** 不重构现有 Node/VPS 关系，不引入第二套节点映射，不新增数据库表来保存 S-UI 管理连接。
4. **复用现有 SuiManager。** 不把 S-UI 操作逻辑搬到 Master，也不在 MCP 中重写 S-UI 业务逻辑。
5. **使用同步请求/响应语义。** MCP 调用需要得到目标子控的真实处理结果，不能把现有单向节点上报消息误当作管理请求。
6. **权限由 Master 最终裁决。** MCP 工具可见性不代表有权操作；所有管理 API 都必须经过 Master 现有管理员认证和权限检查。
7. **诚实表达执行结果。** S-UI 配置保存成功、配置应用成功、sing-box 实际运行成功是不同状态，不得混为一谈。

## 2. 非目标

本次不做以下工作：

- 不改变总控 Node 与 VPS 的既有数据模型和关联方式。
- 不增加一套独立的 S-UI 节点、VPS 或连接数据库。
- 不让 MCP 直接访问子控、Broker 或 VPS 的公网管理端口。
- 不让 Master 直接持有各 VPS 的 S-UI API URL、Token 或登录凭证。
- 不把 S-UI API v2 的实现复制到 Master。
- 不用 Node 的新增、删除或编辑接口代替 S-UI 入站管理。
- 不重写已经存在的入站、出站、路由核心操作。
- 不在本阶段增加 MCP 专用的 S-UI 业务适配层；优先由 Master OpenAPI 自动发现新 API。
- 不在未核实 Broker API 前假设某个 IoGame 方法、消息类型或回调机制存在。

## 3. 现有架构与复用点

以下是前期源码检查已确认的基础事实。实施时仍应以目标分支最新源码为准。

### 3.1 sui-master

目标仓库：`mcqwyhud/sui-master`

目标分支：`feature/ai-integration-foundation`

已确认的基础设施：

- `NodeAction` 当前处理 `regNode` 和 `changeNode` 节点上报。
- `NodeAction.regNodeMsg(NodeProto, FlowContext)` 根据 `proto.getServerID()` 调用 `MyRoomService.me().getRoomByServerId()`，取得对应房间和 `VpsData`，再交给 `NodeManager.handleNodeSync`。
- `changeNode` 走相同的节点同步处理路径。
- `NodeManager.handleNodeSync` 根据收到的 `NodeProto.nodeList` 构造节点集合，并通过 `setNodes(protoNodes)` 全量替换节点列表。
- `VpsData` 中存在非数据库字段 `BrokerClient client`。经检查 `BrokerClientEvent.onlineLogic(..., BrokerClient client)`，这里的 `client` 参数是 Master 自己的 BrokerClient（回调所属客户端），并不是远端 Agent 的 BrokerClient 实例；Master 在每个 VPS 的 VpsData 中保存的是同一个 Master 本地 BrokerClient 引用。它可作为 Master 发起 Broker 调用的入口，但**不能**据此认为每个 VpsData 都持有一条独立的 Agent 连接。
- `MyRoomService.getRoomByServerId(serverId)` 已存在。
- Node 的 `uniqueId` 现有格式为 `serverId + "$" + inbound.getId()`。
- `Node.serverId` 用于定位所属 VPS。
- Master 已有 API-only OpenAPI、JWT Bearer 认证及权限拦截基础。

重要约束：

- `VpsData.client` 保存的是 Master 本地 BrokerClient 调用入口，不是远端 Agent 连接。请求/响应 API 已确认存在；目标 endpoint、超时和错误回传需按本文第 17 节的源码核查结论实现。
- 现有节点上报是单向消息，不能直接当作管理请求使用。
- `NodeController` 的节点 CRUD 是管理总控节点数据，不是操作 VPS 上 S-UI 入站的接口。

### 3.2 sui-agent

目标仓库：`mcqwyhud/sui-agent`

目标分支：`master`

已确认的基础设施：

- `src/main/java/com/mcqwy/agent/util/SuiManager.java` 已实现 S-UI 入站、出站和路由的核心管理操作。
- 路由操作包含 `addRouteRule`、`editRouteRule`、`deleteRouteRule`、`moveRouteRule`。
- 路由写入采用读取完整配置及 configStamp，再保存完整配置的方式，保留 route 以外的配置字段。
- 无法取得 configStamp 时拒绝写入，以降低并发覆盖配置的风险。
- `src/main/java/com/mcqwy/agent/util/Tooll.java` 中的 `sendNodeMsg()` 从 `Tooll.getSuiDataHolder().getInbounds()` 读取入站，构造 `NodeProto` 并通过现有节点命令上报总控。

实现要求：

- 新增管理命令入口应调用现有 `SuiManager`，避免复制其内部逻辑。
- 入站写操作完成后必须重新读取完整入站列表，再通过现有节点同步机制上报总控。
- 出站和路由修改不触发节点列表重新上报。
- 子控必须返回可区分的成功、失败和应用状态，不能仅返回“已收到命令”。

已核查的启动与通信事实：

- Master 与 Agent 的 `pom.xml` 均声明 `ioGame.version=21.34`。
- Agent 启动入口为 `AgentApplication` → `AgentLogicStartup`。Agent 的 `createBarSkeleton()` 当前只创建 `BarSkeletonBuilderParamConfig`、添加 `MyRunner`，没有像 Master 那样显式调用 `scanActionPackage(...)`；Agent 当前源码树也未见现有 Action Controller 目录。新增管理 Action 时必须明确增加 Action 包扫描/注册，不能只添加类就假定它会生效。
- Master 的 `MasterLogicStartup.createBarSkeleton()` 显式扫描 `NodeAction`、`MasterAction`、`WebAction` 所在包。
- Agent 的 `agentTag` 当前是同类子控共用标签，`agentName` 和 `pid` 用于区分实例；Master 的 `BrokerClientEvent.onlineLogic` 从对端模块消息的 `ioGamePid` 读取现有 `serverId`。
- IoGame 21.34 提供 `invokeModuleMessage` 同步请求/响应、async 和 future API；当前节点上报使用的 `invokeModuleVoidMessage` 是无响应通知。
- 精确 endpoint 路由、`idHash` 获取、`HeadMetadata.setEndPointClientId` 和默认选择器回退行为已在 IoGame 21.34 源码中核实，详见第 17.4 节。
- 请求/响应 DTO/Proto 的归属已确定为 `sui-core`；具体 Protobuf order 与序列化兼容性在实现时复核。

### 3.3 sui-core

目标仓库：`mcqwyhud/sui-core`

目标分支：`master`

该仓库是 Master 与 Agent 共用的协议/模型库，两个项目均通过 Maven 依赖 `com.mcqwy.suicore:sui-core:1.0-SNAPSHOT`。已检查其当前源码：

- `com.mcqwy.suicore.message.CmdModule` 统一定义 IoGame 模块命令号，当前已有 `agentLoginCmd`、`nodeCmd`、`userCmd`、`masterCmd`、`webCmd`。
- `NodeCmd` 定义现有节点上报子命令。
- `NodeProto`、`Inbound` 等消息类使用 JProtobuf 的 `@ProtobufClass`、`@Protobuf(order=...)` 以及 Lombok getter/setter。
- `NodeProto` 是现有 Agent → Master 节点同步协议；S-UI 管理请求/响应应与节点上报协议分开，不要复用或扩展成一个语义混杂的大消息。

本次建议在 `sui-core` 增加独立管理命令模块号及请求/响应 DTO，使 Agent 和 Master 使用同一套序列化契约，避免两个仓库各自定义重复类。

### 3.4 sui-mcp

目标仓库：`mcqwyhud/sui-mcp`

目标分支：`main`

已存在的能力：

- Master 注册表与多 Master 隔离。
- AI 专用管理员账号认证和 JWT 管理。
- OpenAPI 文档加载、operation 扫描、输入 Schema 转换。
- 动态生成带 Master 命名空间的 MCP Tools。
- 通用 HTTP 请求执行和错误映射。
- 高影响操作确认及能力诊断。
- Linux Bash 与 Windows PowerShell 部署脚本。

因此，原则上 MCP 不需要增加 S-UI 专用工具实现。Master 新增并正确暴露的 JSON HTTP API，应由现有 OpenAPI 动态工具发现流程接入。

## 4. 目标定位模型

### 4.1 现有关系

现有关系保持不变：

```text
Master 本地 BrokerClient（共享的调用入口）

VPS（serverId）
  └── MyRoom
       └── VpsData
            ├── online 状态
            └── Agent 的 Broker endpoint 标识（已新增为非数据库字段 brokerEndpointId）

Node（总控节点）
  ├── serverId
  └── uniqueId = serverId + "$" + inboundId
```

这里的“总控节点”对应子控从本机 S-UI 读取到的一个入站；它不是一台 VPS。一个 VPS 房间中可以存在多个 Node。

### 4.2 目标解析

建议 Master 对外管理 API 以 `serverId` 作为 S-UI 实例的主要定位参数，因为实际管理目标是一台 VPS 上的一个 S-UI 实例。

如果调用方从现有 Node 出发，也可以通过 `nodeUniqueId` 解析：

1. 根据 `uniqueId` 找到现有 Node。
2. 从 Node 读取 `serverId`。
3. 通过 `MyRoomService.getRoomByServerId(serverId)` 找到 VPS 房间。
4. 从房间的 `VpsData` 读取在线状态及该 Agent 注册时的 Broker endpoint 标识（已由 BrokerClientEvent.onlineLogic 捕获并保存到非数据库字段 brokerEndpointId）。
5. 从 Master 逻辑服启动器持有的本地 BrokerClient 取得 `InvokeModuleContext`。
6. 将 endpoint 标识写入 IoGame 支持的定向路由元数据，再发起请求/响应调用。

对入站资源，若 API 使用 `serverId`，入站 ID 作为 S-UI 资源 ID；不要把 S-UI 入站 ID 与 Master Node 的数据库 ID 混淆。

是否同时提供 Node 定位入口，应根据现有 API 风格确定。避免为同一操作同时维护两套重复 Controller/Service 实现。可以由 Service 内部提供统一解析函数。

## 5. 请求与响应链路

### 5.1 请求步骤

1. AI 客户端调用 MCP 动态生成的 Master Tool。
2. MCP 使用该 Master 对应的管理员 JWT 调用 Master HTTP API。
3. Master 完成 JWT 认证、权限校验、参数校验。
4. Master 解析目标 `serverId`，定位房间及其 VPS 状态。
5. Master 通过本地 BrokerClient 发起请求，并将目标 Agent 的逻辑服实例 ID 以 IoGame 21.34 支持的定向字段传递；该字段与 `serverId` 的映射必须先验证。
6. Broker 将请求精确路由到目标 Agent，再由 Agent 处理并返回响应。
7. Agent 的管理 Action 校验操作类型及参数，调用 `SuiManager`。
8. Agent 将真实执行结果封装成响应消息返回。
9. Master 将子控响应映射为稳定的 HTTP JSON 响应。
10. MCP 将 HTTP 响应返回给 AI 客户端。

### 5.2 必须是请求/响应

现有节点上报流程使用单向消息调用，适用于子控主动通知 Master，不适用于 MCP 发起的管理操作。

**请求消息的构造方式沿用 Agent 现有的 Tooll 写法，不另造一套协议构造流程。** 已核对 `sui-agent/src/main/java/com/mcqwy/agent/util/Tooll.java` 中的 `sendNodeMsg()` 和 `reportInboundChanges()`：

1. 用 `CmdInfo.getCmdInfo(module, command)` 或 `CmdInfo.of(module, command)` 构造 `CmdInfo`。
2. 创建共享请求 DTO。
3. 用 `BarMessageKit.createRequestMessage(cmdInfo, dto)` 创建 `RequestMessage`。
4. 按调用方向和目标设置 `HeadMetadata`。
5. 通过 `InvokeModuleContext` 发送。

Master 端应复用相同的 `CmdInfo + BarMessageKit.createRequestMessage` 构造方式，但**不能照搬 Agent 的 `BrokerClientHelper.getInvokeModuleContext()`**：Master 应先通过目标 VPS 的 `VpsData` 取得其中保存的 Master 本地 `BrokerClient`，再从该客户端获取调用上下文。请求创建完成后，设置目标 Agent 的 `endPointClientId`，最后调用 `invokeModuleMessage(requestMessage)` 取得响应。这样既保持项目现有请求构造风格，也明确区分“请求构造”“目标寻址”和“请求/响应发送”。

示意代码（管理模块/命令常量及 DTO 均为计划新增项，不代表当前源码已存在）：

```java
VpsData vpsData = room.getVpsData();
BrokerClient brokerClient = vpsData.getClient();
InvokeModuleContext context = brokerClient.getInvokeModuleContext();

CmdInfo cmdInfo = CmdInfo.getCmdInfo(
        CmdModule.suiManageCmd, SuiManageCmd.execute);
SuiManageRequest request = buildRequest(targetServerId, operation, payload);

RequestMessage requestMessage =
        BarMessageKit.createRequestMessage(cmdInfo, request);
requestMessage.getHeadMetadata().setEndPointClientId(
        vpsData.getBrokerEndpointId());
// userId 按 Master 现有逻辑服调用约定设置，不直接照搬 Agent 上报代码中的固定值。

ResponseMessage response = context.invokeModuleMessage(requestMessage);
```

`CmdModule.suiManageCmd`、`SuiManageCmd.execute`、`SuiManageRequest` 和 `VpsData.getBrokerEndpointId()` 已按本轮实现落地。Master 从上线事件的远端 `idHash` 保存 endpoint 标识，不从 `VpsData.client` 推断远端连接。

管理请求需要明确具备：

- 请求与响应的关联能力。
- 指定目标 VPS/子控。
- 有限且可配置的等待超时。
- 子控离线或请求无法投递时的明确错误。
- 子控业务异常能回传 Master。
- Master 断开、请求超时、响应丢失时不会被误报为成功。
- 并发请求之间不会串响应。

`VpsData.client` 保存的是 Master 本地 BrokerClient 引用；所有房间可能共享同一个引用。不得把它当成远端 Agent 的独立连接，也不得仅凭字段存在就认为可以直接按 serverId 发送。

### 5.3 Broker 核验任务（实现前置条件）

在编写 Broker 转发代码之前，必须在 Master 和 Agent 两端检查：

1. [已确认] Master 与 Agent 均使用 IoGame 21.34。
2. [已确认] 框架提供逻辑服间 request/response：`InvokeModuleContext.invokeModuleMessage(RequestMessage)` 返回 `ResponseMessage`；也提供 async/future 形式。现有 `invokeModuleVoidMessage` 是无响应通知，不适用于管理操作。
3. [已确认] 精确 endpoint 路由可通过 `HeadMetadata.setEndPointClientId` 实现，endpoint hash 可从 Master 上线事件的 `otherModuleMessage.getIdHash()` 取得。
4. [已确认风险] endpoint 不存在时默认选择器可能回退到随机同类 Agent，Agent 必须校验 `targetServerId`。
5. [已确认] Agent 当前启动配置没有显式 `scanActionPackage`，新增 Action 必须明确注册。
6. [待验证] 响应错误对象、请求超时/取消、Agent 离线和 Action 异常在 21.34 的实际运行行为。
7. [待验证] 请求/响应 DTO/Proto 的序列化约定及是否需要扩展 sui-core。
8. [待验证] 请求处理线程与 S-UI HTTP 阻塞调用的隔离方式及 Broker 断连时在途请求的结束方式。

核实结果应先写入代码实现说明或更新本文，再开始编码。若当前框架没有合适的 request/response 能力，应设计一个符合现有 IoGame 机制的消息方案，而不是用单向上报伪装同步调用。

## 6. 跨仓库消息协议设计

协议 DTO 的归属已明确为 `sui-core`：Master 与 Agent 共同依赖同一套 JProtobuf 消息类。以下字段是建议的共享契约，最终字段类型、命名和 Protobuf order 必须按当前 `sui-core` 规范实现。

### 6.1 请求

建议在 `sui-core` 的 `com.mcqwy.suicore.message` 中增加独立的 `SuiManageRequest`，并通过单一管理 Action 承载有限操作枚举，而不是每种 S-UI 操作都单独建立一套 Broker 路由：

| 字段 | 语义 |
| --- | --- |
| requestId | 业务追踪 ID（IoGame 本身负责请求/响应关联） |
| targetServerId | Master 解析得到的目标 VPS serverId；Agent 必须与本机 pid 比较 |
| operation | 有限的操作标识，例如 inbound.list、inbound.create、route.move |
| resourceId | 目标资源 ID；创建操作可为空 |
| payloadJson | JSON 字符串；Agent 按 operation 解析成对应的强类型 DTO |

请求 envelope 建议保持简单的 Protobuf 标量字段，不在共享协议中定义全部 S-UI 深层配置模型。`payloadJson` 不允许触发任意类名反序列化；Agent 必须按白名单 operation 映射到固定 Java 类型。

约束：

- `operation` 使用有限枚举或明确白名单，不允许 Agent 将任意字符串反射调用 Java 方法。
- `payload` 必须按操作类型解析为明确 DTO，不能直接把任意 JSON 映射到任意 S-UI 配置类。
- 目标 VPS 应由 Master 根据 Broker 路由确定，不允许请求体自行指定其他 VPS。
- 不得在请求日志中输出 S-UI Token 或敏感配置字段。

### 6.2 响应

建议在 `sui-core` 增加 `SuiManageResponse`，逻辑字段：

| 字段 | 语义 |
| --- | --- |
| requestId | 对应请求的业务追踪 ID |
| success | 业务操作是否成功 |
| code | 稳定的结果/错误代码 |
| message | 面向调用方的简明说明 |
| dataJson | 查询结果或操作结果 JSON |
| configSaved | 是否已保存到 S-UI；未知可为空 |
| applied | 是否确认已应用配置；未知可为空 |
| inboundSyncSubmitted | 入站写操作后的全量节点同步消息是否成功提交；不代表 Master 已完成处理 |

最终响应模型应遵循现有协议风格。若现有 DTO 不适合承载以上状态，可调整字段，但必须保留“保存”和“应用”状态的区分。

### 6.3 错误代码建议

| 错误类型 | 含义 |
| --- | --- |
| TARGET_NOT_FOUND | 找不到目标 VPS/房间 |
| AGENT_OFFLINE | 子控未连接或连接不可用 |
| BROKER_UNAVAILABLE | Broker 请求无法发送 |
| BROKER_TIMEOUT | 等待子控响应超时 |
| UNSUPPORTED_OPERATION | 子控不支持该操作 |
| INVALID_ARGUMENT | 请求参数不合法 |
| RESOURCE_NOT_FOUND | S-UI 资源不存在 |
| CONFIG_CONFLICT | 配置版本冲突或 configStamp 失效 |
| SUI_API_ERROR | S-UI API 返回错误 |
| AGENT_INTERNAL_ERROR | 子控内部执行异常 |

HTTP 状态码与业务错误码的映射由 Master 统一定义。不要把所有子控错误都映射成 HTTP 200，也不要把业务失败包装为成功响应。

## 7. S-UI 管理能力范围

管理 API 应按资源组织，命名遵循 Master 现有 Controller/API 约定。下面列的是能力要求，不是已经存在的接口路径。

### 7.1 入站（Inbound）

| 能力 | 说明 |
| --- | --- |
| 查询列表 | 获取目标 S-UI 的入站摘要列表；通过详情操作获取单个入站的完整配置 |
| 查询详情 | 按 S-UI 入站 ID 获取配置 |
| 新增 | 新建入站 |
| 编辑 | 修改指定入站 |
| 删除 | 删除指定入站 |

注意：

- 入站是总控 Node 的数据来源之一。
- 新增、编辑、删除完成后，Agent 必须重新获取完整入站列表。
- Agent 应调用现有节点同步路径，将完整列表上报 Master。
- 不得只上报新增/修改的那一条入站，因为 Master 的 `handleNodeSync` 会全量替换节点集合。
- 节点同步失败时，S-UI 写操作可能已经成功。响应必须区分 S-UI 操作结果与节点同步结果，避免用户误以为配置没有保存或节点数据已同步。

### 7.2 出站（Outbound）

| 能力 | 说明 |
| --- | --- |
| 查询列表 | 获取完整出站列表 |
| 查询详情 | 按出站 ID 获取配置 |
| 新增 | 新建出站 |
| 编辑 | 修改指定出站 |
| 删除 | 删除指定出站 |

出站操作不改变现有 Node 列表，不触发节点全量上报。

### 7.3 路由（Route）

| 能力 | 说明 |
| --- | --- |
| 查询 | 获取完整路由配置或规则列表 |
| 全量替换 | 在校验配置版本后保存完整路由配置 |
| 新增规则 | 添加一条规则 |
| 编辑规则 | 修改指定规则 |
| 删除规则 | 删除指定规则 |
| 移动规则 | 调整规则顺序 |

路由操作优先复用 `SuiManager` 现有方法。继续保持读取完整配置和 configStamp 后再保存的保护策略；缺少 configStamp 时应拒绝写入，不得静默退化为无版本保护的覆盖。

路由更新必须保留非 route 配置字段。对于移动规则等操作，应明确使用稳定规则定位方式，避免仅依赖可能变化的数组下标。

## 8. Agent 实施设计

Agent 是 S-UI API v2 的唯一实际调用方。

预期新增职责：

1. 在现有 IoGame 逻辑服中注册管理请求处理入口。
2. 解析并校验管理请求 DTO。
3. 根据资源与操作映射到现有 `SuiManager`。
4. 捕获 S-UI API 错误、参数错误和执行异常。
5. 生成结构化响应。
6. 对入站写操作，在 S-UI 操作后重新读取完整入站列表，并通过既有节点同步机制上报 Master。
7. 对出站和路由操作不触发 Node 同步。

建议内部划分：

- Broker Action/Handler：负责接收消息和响应。
- Request Dispatcher：负责有限操作枚举到 SuiManager 方法的映射。
- DTO/Validator：负责按操作校验参数。
- SuiManager：继续负责实际 S-UI API v2 操作。
- Inbound Sync：负责完整入站列表刷新及现有节点上报。

这是职责划分建议，不要求为了分层而增加大量类。应遵循 Agent 当前项目结构与 Action 风格，避免无必要的框架式重构。

### 8.1 入站同步顺序

入站新增/编辑/删除建议按以下顺序执行：

1. 校验请求。
2. 调用 S-UI API 执行写操作。
3. 确认 S-UI API 返回结果。
4. 重新获取完整入站列表。
5. 构造现有 NodeProto/节点同步数据。
6. 通过现有 `changeNode` 同步入口上报 Master。
7. 返回管理操作结果，并包含节点同步状态。

如果第 2 步失败，不进行节点同步。
如果第 2 步成功而第 4-6 步失败，必须明确返回“入站配置已保存，但节点同步失败/待重试”，不能伪装成整个操作完全失败，也不能报告同步成功。

是否需要自动重试节点同步，应在确认现有节点同步幂等性后决定。不得引入可能重复创建节点的盲目重试。

## 9. Master 实施设计

Master 是管理 API 的唯一公开入口和 Broker 转发中间层。

预期职责：

1. 暴露统一的 S-UI 管理 HTTP API。
2. 通过现有管理员 JWT 和权限机制保护接口。
3. 校验 `serverId`、资源 ID、操作类型及请求体。
4. 通过既有房间服务定位 VPS。
5. 检查 `VpsData.online`，并读取该 VPS 对应 Agent 的 Broker endpoint 标识；使用 Master 本地 BrokerClient 的 `InvokeModuleContext` 发起调用。
6. 使用核实后的 IoGame request/response 能力向 Agent 转发请求。
7. 对等待超时、离线、业务错误和 Agent 响应进行统一映射。
8. 将结构化 JSON 响应返回 MCP。

建议服务层将“定位目标子控”和“Broker 请求/响应”封装为可复用能力，避免每个 Controller 方法重复操作房间、VpsData 和 BrokerClient。

不要让 Controller 直接承担 Broker 协议细节。也不要把 S-UI API 的业务实现放进 Master。

### 9.1 API 组织建议

可按资源组织为 Inbound、Outbound、Route 管理接口，也可按项目现有 API 风格采用统一的 S-UI 管理 Controller。最终以现有 Master 路由和权限命名规范为准。

建议 API 必须具备：

- 明确的目标 VPS 参数。
- 明确的资源 ID。
- 清晰的请求 DTO 和响应 DTO。
- OpenAPI operationId、summary、description。
- 适当的请求体约束。
- 明确的权限声明/资源名称。
- 统一异常映射。

不要为每个 Agent Broker 消息建立一条对外 HTTP API；HTTP API 关注业务资源，Broker 内部协议关注转发。

### 9.2 权限

- 复用 Master 现有管理员权限体系。
- 每个业务 Handler 必须按项目既有方式声明权限/资源。
- 不能因新增 Controller 而绕过 PermissionInterceptor。
- 不要把 MCP 是否展示 Tool 当作权限依据。
- AI 管理员账号实际能否执行，由 Master 当前权限配置决定。
- 对删除、全量替换等高影响写操作，MCP 现有确认策略应能识别；Master 仍需正常做权限和参数校验。

## 10. MCP 接入原则

MCP 不承担 S-UI 业务实现。

Master API 完成后：

1. 确认接口出现在 Master 的 `/v3/api-docs`。
2. 确认 operationId、请求 Schema、响应结构正确。
3. 确认权限声明符合 Master 当前规则。
4. 通过现有 OpenAPI 扫描器检查接口是否被识别为 eligible。
5. 若被跳过或 unsupported，先检查 Schema/媒体类型/筛选规则，不要第一时间添加手工工具。
6. 使用 AI 管理员账号验证动态 Tool 是否出现。
7. 分别验证有权限、无权限、参数错误、目标离线和子控执行失败。

原则上不新增 S-UI 专用 MCP 文件或硬编码工具名。只有在现有 OpenAPI 通用适配器确实无法表达某种通用协议能力时，才评估适配器扩展，并说明其通用性。

## 11. 安全、可靠性与一致性

### 11.1 安全

- S-UI Token/API 地址只保留在 Agent 本机配置或既有安全配置中。
- Master 和 MCP 不接触 VPS 的 S-UI 凭证。
- Broker 消息只承载完成操作所需的最小数据。
- 所有写操作在 Agent 端再次校验资源与参数。
- 不允许通过 operation 字符串任意调用类方法。
- 日志不记录密码、Token、完整敏感配置或 Authorization。
- 错误信息不能泄露堆栈、密钥或内部路径。
- 目标 VPS 由 Master 解析确定，调用方不能在 payload 中覆盖目标路由。

### 11.2 超时与离线

- Master 对 Broker 请求设置有限超时。
- 子控离线时应快速返回明确错误。
- 超时后不能声称 S-UI 操作失败，因为请求可能已在 Agent 执行但响应未能返回。
- 对超时的写请求，不应自动盲目重放；需要幂等设计或先查询实际状态。
- Master 不得无限期占用 HTTP 请求线程或 Broker 请求关联资源。

### 11.3 并发与配置冲突

- 路由继续使用 configStamp/配置版本保护。
- 对同一 VPS 的并发写操作，应评估 SuiManager 当前是否已串行化；若没有，增加适当的单实例操作锁或版本冲突保护。
- 锁的粒度应以 VPS/S-UI 实例为单位，避免不同 VPS 互相阻塞。
- 不得用 Master 内存锁代替 Agent 本机的 S-UI 配置并发保护，因为实际写入发生在 Agent。

### 11.4 结果语义

至少区分：

- 请求是否已被 Master 接收。
- Broker 是否成功投递/响应。
- Agent 是否成功调用 S-UI API。
- S-UI 配置是否保存。
- 配置是否确认应用。
- 入站节点列表是否同步回 Master。

只有拿到相应证据才能报告对应阶段成功。若 S-UI API 仅确认保存，不能推断 sing-box 已经成功重启或新配置已生效。

## 12. 预期改动范围

以下是候选文件/模块范围。实际文件名应在实施前根据最新源码和现有项目规范核实，不能为了匹配本文而强行创建重复结构。

### 12.1 sui-agent

仓库：`mcqwyhud/sui-agent`，分支：`master`

预计涉及：

- Agent Action 注册：已在 `AgentLogicStartup.createBarSkeleton()` 显式扫描 `SuiManageAction`。
- 管理请求/响应 DTO 或 Proto 定义：按现有协议规范扩展。
- 管理命令分发器/校验逻辑：将有限 operation 映射到 SuiManager。
- `SuiManager.java`：原则上复用现有方法；只有缺少明确能力时才做小范围补充。
- `Tooll.java` 或现有节点同步辅助逻辑：复用完整入站列表上报，不应复制一套节点同步机制。
- Agent 部署脚本/配置：仅在新增运行配置确有必要时修改。

### 12.2 sui-master

仓库：`mcqwyhud/sui-master`，分支：`feature/ai-integration-foundation`

预计涉及：

- 现有 `NodeAction`/IoGame Broker 交互层：增加请求响应处理或可复用转发服务（准确方案待 Broker API 核验）。
- 现有 `MyRoomService`、`MyRoom`、`VpsData`：优先复用，不重构节点/VPS关系。
- 新增 S-UI 管理 Service：目标定位、在线检查、Broker 请求、结果转换。
- 新增 S-UI 管理 Controller/DTO：公开 HTTP JSON API。
- 权限声明/资源名称：按现有权限体系注册。
- OpenAPI 注解/Schema：确保 MCP 可动态发现。
- 对应 Vue 前端：本次若只新增供 MCP 调用的 API、不改变现有后台页面流程，则不需要新增 Vue 页面；若修改现有页面使用的 DTO 或 API 契约，必须检查并同步 Vue API 封装和页面。

**禁止在该分支运行 Maven build、test、package 或 deploy。** 可做静态源码检查和文档/API 契约审查。

### 12.3 sui-core

仓库：`mcqwyhud/sui-core`，分支：`master`

预计涉及：

- `CmdModule`：增加独立的 S-UI 管理模块命令号，不能复用 `nodeCmd`。
- 新增 `SuiManageCmd`：定义管理请求 Action 的子命令。
- 新增 `SuiManageRequest`、`SuiManageResponse`：使用现有 JProtobuf 注解规范定义共享消息。
- `SuiManageRequest` 至少包含 `requestId`、`targetServerId`、`operation`、`resourceId`、`payloadJson`。
- `SuiManageResponse` 至少包含 `requestId`、`success`、`code`、`message`、`dataJson`、`configSaved`、`applied`、`inboundSyncSubmitted`。
- 不修改既有 `NodeProto` 的字段和序列化顺序，保持现有节点同步协议兼容。
- 不在共享 DTO 的 `toString()` 中输出完整 `payloadJson`/`dataJson`，避免把用户配置或敏感信息写入日志。

### 12.4 sui-mcp

仓库：`mcqwyhud/sui-mcp`，分支：`main`

预计：

- 以 OpenAPI 自动发现为主。
- 验证动态 Tool Catalog 是否识别新增 API。
- 只有发现通用适配器缺陷时才修改 MCP 代码。
- 不增加 S-UI 专用业务逻辑。
- 不改变已有 Master 认证或权限边界。

## 13. 推荐实施顺序

按依赖关系推进，避免先写 HTTP API 再发现 Broker 无法按预期请求响应。

### 阶段 A：Broker 通信机制核实

1. [已完成静态核对] 确认 Master 与 Agent 均依赖 IoGame 21.34。
2. [已确认] 框架具备 `invokeModuleMessage` 同步 request/response，以及 async/future API。
3. [已确认] Master 使用 `MasterLogicStartup` 显式扫描 Action 包；Agent 本轮已在 `AgentLogicStartup` 显式扫描 `SuiManageAction`。
4. [已完成源码核对] `HeadMetadata.setEndPointClientId(int)`、Agent `idHash` 和内部 Broker endpoint 选择器均已在 IoGame 21.34 源码中确认。
5. [已确认风险] endpoint 不存在时默认选择器可能回退同 tag 随机实例；必须加 Agent `targetServerId` 校验。
6. [运行验证待完成] 21.34 的错误响应、超时及离线行为仍需真实 Broker 环境验证。
7. [已完成] `sui-core` 已增加独立模块号、请求/响应 DTO 和 Protobuf order。

**阶段 A 的源码核查已完成，运行验证待执行；阶段 B/C/D 的代码实现已提交。**

### 阶段 B：共享协议与 Agent 管理命令（代码已提交，构建验证待执行）

1. 在 `sui-core` 增加独立的管理模块号、命令和 request/response DTO。
2. 确保 Master 与 Agent 使用同一版 `sui-core` 工件，按当前发布/本地安装流程同步依赖。
3. 在 Agent 的 `AgentLogicStartup` 中显式扫描新增管理 Action 包。
4. 实现有限操作分发、目标 serverId 校验和参数校验。
5. 复用 SuiManager 的入站、出站、路由操作。
6. 实现结构化成功/失败响应。
7. 完成入站写操作后的完整节点同步。
8. 静态检查所有操作映射和异常路径。

### 阶段 C：Master 转发与 HTTP API（代码已提交，构建验证待执行）

1. 实现统一目标 VPS 定位。
2. 实现 Broker 请求/响应封装。
3. 实现超时、离线、错误码转换。
4. 增加 S-UI 管理 Service 和 HTTP Controller。
5. 声明权限并补齐 OpenAPI 文档。
6. 检查 Node/VPS 既有模型未被改变。
7. 检查现有 Vue 前端是否受到 API/DTO 改动影响。

### 阶段 D：MCP 动态发现（适配代码已提交，连接实测待执行）

1. 检查 Master OpenAPI 文档。
2. 检查 MCP operation 诊断。
3. 验证工具名称、参数和描述。
4. 验证管理员账号权限裁决。
5. 修复通用 Schema/扫描问题，而不是复制 S-UI 业务逻辑。

### 阶段 E：端到端验收

按第 14 节执行测试和验收。

## 14. 测试与验收标准

### 14.1 Agent 单元/组件验证

- 入站列表查询返回摘要；入站详情查询返回完整配置。
- 入站新增、编辑、删除均调用对应 SuiManager 能力。
- 每次入站写操作后重新读取完整入站列表并上报。
- 出站新增、编辑、删除不触发节点列表同步。
- 路由查询和规则增删改移调用现有 SuiManager 能力。
- configStamp 缺失/冲突时拒绝路由写操作。
- 非 route 配置字段在路由修改后保持不变。
- 非法 operation、非法 payload 和未知资源 ID 返回明确错误。
- S-UI API 异常不会导致 Agent 无响应或错误报告成功。

### 14.2 Master 验证

- 正确的 serverId 能定位正确房间及 VPS。
- 不存在的 serverId 返回明确错误。
- 子控离线时返回明确错误，不等待无期限。
- 请求只能到达目标 VPS 的 Agent。
- 并发请求响应不会串线。
- Agent 业务错误能正确回传 HTTP 层。
- Broker 超时不会被包装成操作成功。
- 未授权账号得到 401/403，不能绕过 PermissionInterceptor。
- 现有 Node/VPS 数据模型和普通节点同步流程保持兼容。

### 14.3 MCP 验证

- 新增 HTTP API 出现在 Master OpenAPI。
- 动态扫描器将支持的接口注册为 Tools。
- 工具输入参数与 OpenAPI Schema 一致。
- 管理员 JWT 正常转发。
- Master 403 被 MCP 保留为权限错误。
- 高风险写操作触发既有确认策略。
- MCP 不会将任意 URL 或目标 VPS 注入请求。
- 不需要为每一个 S-UI 操作增加手工 MCP Tool。

### 14.4 端到端场景

至少覆盖：

1. 选择 VPS A，查询其入站/出站/路由。
2. 新增 VPS A 入站，验证 S-UI 配置和 Master Node 列表都更新。
3. 修改 VPS A 入站，验证其他 Node 没有消失。
4. 删除 VPS A 入站，验证完整节点列表正确同步。
5. 修改 VPS A 出站，确认 VPS B 不受影响。
6. 新增、编辑、删除和移动 VPS A 路由规则。
7. VPS A 子控离线时调用管理接口。
8. Broker 响应超时。
9. Agent 返回 S-UI API 错误。
10. 使用无权限管理员账号调用写接口。
11. 两台 VPS 并发管理，确认目标隔离。
12. 路由 configStamp 冲突，确认不会覆盖其他配置。

### 14.5 部署验收

- Agent 更新后管理 Action 正常注册。
- Master 更新后 HTTP API 和 Broker 转发能力正常。
- MCP 通过现有部署脚本更新后可自动发现新 API。
- Linux 与 Windows 的 MCP 部署脚本保持可用。
- 不要求额外数据库迁移。
- 不需要开放 VPS 上 S-UI 管理 API 的公网端口。
- 回滚 Master/Agent 后，原有节点上报、节点列表和现有 S-UI 管理行为不受破坏。

静态源码检查、编译、自动化测试和实机联调必须分别记录。没有执行的验证不得标记为通过。

## 15. 风险与待决事项

| 事项 | 当前状态 | 处理要求 |
| --- | --- | --- |
| Broker 请求/响应 API | 已确认 `invokeModuleMessage` / async / future | 精确目标路由已由 21.34 源码确认；错误/超时行为仍需验证 |
| Agent Action 注册位置 | 已新增显式扫描 | 启动后仍需验证 Action 可实际调用 |
| 请求/响应 DTO 或 Proto 归属 | 已确定放在 `sui-core` | 按现有 JProtobuf 规范增加独立管理消息，不改动 NodeProto |
| Broker 超时及取消 | 已设置 60 秒请求等待上限；错误分类受框架限制 | `invokeModuleMessage` 对 RemotingException/InterruptedException 会返回系统错误响应，稳定区分超时与连接异常仍需实测 |
| SuiManager 具体方法签名 | 已按当前源码映射 | 编译和运行时继续验证方法调用结果 |
| 入站同步失败补偿 | 已实现部分成功状态 | 区分保存、刷新、同步消息提交；单向上报不代表 Master 已确认处理 |
| 写操作幂等 | 未实现请求去重 | 超时后不得盲目重放非幂等操作；先查询资源状态 |
| S-UI 保存后是否自动应用 | 需核实 | 响应中区分保存与应用，不推断 sing-box 状态 |
| 同一 VPS 并发写保护 | 需核实 | 检查 Agent 现有并发策略，必要时增加实例级保护 |
| Master 权限资源命名 | 已实现 `view:sui` / `edit:sui` | 由现有 PermissionScanner 自动注册；账号授权仍需检查 |
| MCP Schema 适配 | 已接入现有 OpenAPI 动态发现 | 连接真实 Master 后验证 operation 注册和 payload Schema |

## 16. 最终架构结论

采用：

```text
MCP
  → sui-master 总控 HTTP API
  → IoGame Broker 请求/响应
  → sui-agent 子控
  → 本机 S-UI API v2
```

其中：

- 总控节点仍然是子控入站在 Master 中的节点表示。
- VPS 仍然是实际服务器及 Agent 的运行位置。
- Master 使用现有 Node 的 `uniqueId`/`serverId`、Room、VpsData 定位 VPS，并使用 Master 本地 BrokerClient + `VpsData.brokerEndpointId` 定向请求 Agent。
- Agent 复用现有 SuiManager 完成 S-UI 操作。
- 入站写操作完成后，Agent 重新上报完整入站列表，确保 Master Node 列表不会因部分同步而丢失其他节点。
- 出站和路由操作不触发节点列表同步。
- MCP 继续通过 Master OpenAPI 自动发现接口，不复制业务实现。
- 不新增数据库，不重构 Node/VPS 关系，不让 S-UI 管理 API 暴露公网。

**首个技术关口已经通过源码核查：IoGame 21.34 支持请求/响应及 endpoint 定向。** 当前剩余前置工作是验证超时/离线错误语义，并落实 Agent 端目标 VPS 二次校验。


## 17. 阶段 A 源码核查补充（2026-12-21）

本节记录对两个实际目标分支的静态源码核查，以及 IoGame 通信 API 文档核对结果。

### 17.1 版本与启动入口

| 仓库 | 分支 | IoGame 版本 | 关键入口 |
| --- | --- | --- | --- |
| sui-agent | master | 21.34 | `AgentApplication` → `AgentLogicStartup` |
| sui-master | feature/ai-integration-foundation | 21.34 | `MasterLogicStartup` |

源码事实：

- Agent 的 `AgentLogicStartup.createBarSkeleton()` 当前创建 `BarSkeletonBuilderParamConfig`，添加 `MyRunner` 和 EventBus Runner，但没有显式调用 `scanActionPackage(...)`。
- Master 的 `MasterLogicStartup.createBarSkeleton()` 显式扫描 `NodeAction`、`MasterAction`、`WebAction` 的包。
- Agent 已新增 `SuiManageAction`，并在 `AgentLogicStartup` 显式扫描；启动后的实际注册验证待执行。
- Agent 的 `BrokerClientEvent.onlineLogic` 使用 Agent 上报的 `ioGamePid` 作为 Master 的 `serverId`。
- 多个 Agent 使用同一个 `agentTag` 类别标签，具体实例通过 `pid` 区分；`agentName` 是逻辑服名称。

### 17.2 请求/响应 API 已确认

IoGame 官方文档及 API 文档列出逻辑服间的请求/响应接口：

- `invokeModuleMessage(RequestMessage)`：同步请求并取得 `ResponseMessage`。
- `invokeModuleMessageAsync(...)`：异步回调。
- `invokeModuleMessageFuture(...)`：Future 形式。
- `invokeModuleVoidMessage(...)`：无响应通知，继续用于节点上报等不需要返回值的场景。

因此，本项目不需要额外实现一套底层请求响应机制。Agent 的管理 Action 应声明非 void 返回值，Master 使用 request/response API 获取处理结果。

参考：
- [ioGame FlowContext 通信文档](https://iohao.github.io/game/docs/manual/flow_context/)
- [ioGame request/response 通信模型](https://iohao.github.io/game/docs/communication/request_response/)
- [InvokeModuleContext API](https://apidoc.gitee.com/iohao/ioGame/com/iohao/game/action/skeleton/core/commumication/InvokeModuleContext.html)

说明：以上公开文档的当前版本页面不等同于 21.34 的依赖源码。两端 pom 已确认版本号相同，但精确目标路由、超时和错误传播仍须用 21.34 实际 API 核对。

### 17.3 必须修正的 VpsData.client 语义

检查 Master 的 `BrokerClientEvent.onlineLogic(BrokerClientModuleMessage otherModuleMessage, BrokerClient client)` 后发现：

- 回调方法中的 `client` 是执行该监听器的 Master 本地 BrokerClient。
- Master 将该对象写入对应 VPS 的 `VpsData.client`。
- 因而 `VpsData.client` 不是远端 Agent 的 BrokerClient 连接对象。多个 VPS 的 VpsData 可能持有同一个 Master BrokerClient 引用。
- 这个引用可作为 Master 发起逻辑服间调用的入口，但并不天然携带“我要访问哪台 Agent”的目标信息。

因此，文档中的目标解析模型应理解为：Room/VpsData 用来校验目标 VPS 的在线状态并保存该 Agent 的 endpoint 标识；Master 本地 BrokerClient 提供调用入口；真正的 Agent 精确寻址必须由 IoGame 消息路由元数据完成。

### 17.4 精确路由机制及安全边界（IoGame 21.34 源码已核实）

已直接检查 IoGame 21.34 源码（项目依赖版本与两个目标仓库 pom 一致），确认：

- `HeadMetadata` 使用 Lombok `@Getter/@Setter`，可直接设置 `endPointClientId`。
- `BrokerClientBuilder` 未显式设置 `id` 时会自动生成 UUID。
- `BrokerClientModuleMessage.setId(id)` 会计算 `idHash=HashKit.hash32(id)`。
- Master 的 `BrokerClientEvent.onlineLogic` 收到远端模块信息时可读取该 `idHash`。
- `InnerModuleMessageBrokerProcessor` 会把请求元数据交给 `EndPointClientIdKit`，再按 `endPointClientId` 选择目标。
- `DefaultBrokerClientRegion` 会优先查找该 endpoint，但找不到时会回退随机同类 Agent。

因此建议实施路径：

1. Master 的 `onlineLogic` 将 `otherModuleMessage.getIdHash()` 保存到对应 `VpsData` 的新增非数据库字段，例如 `brokerEndpointId`。
2. `offlineLogic` 只有在下线事件的 endpoint hash 与当前 `brokerEndpointId` 一致时，才清除此字段，防止旧连接的离线事件误清新连接。
3. Master 构造管理 `RequestMessage` 后调用 `requestMessage.getHeadMetadata().setEndPointClientId(vpsData.getBrokerEndpointId())`，再调用 `BrokerClient.getInvokeModuleContext().invokeModuleMessage(requestMessage)`。
4. 管理请求 payload 必须带 Master 解析得到的 `targetServerId`。Agent 在任何 S-UI 操作前，将它与 `AgentConfigLoader.config.pid` 比较；不一致立即返回 `TARGET_MISMATCH`，不得执行任何操作。
5. Master 对 `VpsData.online`、endpoint hash 是否已记录、请求响应错误状态做前置检查；超时或 endpoint 不可用时不得重试到其他 Agent。

这条路径不需要更改 Agent 当前随机生成的 Broker module ID，也不需要新增数据库表或重构 Node/VPS 关系。仍需在实际 21.34 依赖上验证超时、断连和错误响应语义。

剩余验证项：

1. 实际 21.34 依赖运行时是否按上述源码路径处理 endpoint 元数据。
2. 多个相同 tag Agent 在线时，endpoint hash 是否只命中指定实例。
3. Agent 离线、Broker 断连和请求超时时的返回码/异常表现。
4. `BrokerClientItem` 的 `timeoutMillis` 默认来自 `IoGameGlobalConfig.timeoutMillis`；本轮 Master 已通过现有 BrokerClientBuilder 显式设置为 60 秒。
目标寻址机制已由 21.34 源码确认：Master 将捕获的 endpoint hash 写入 `HeadMetadata.endPointClientId`，再调用 `invokeModuleMessage(requestMessage)`。但由于目标 endpoint 不存在时框架会回退随机 Agent，Agent 端的 `targetServerId` 二次校验是上线前置条件，不能省略。管理请求一旦路由错 VPS，可能直接修改错误服务器配置，这是不可接受的。

对应的 IoGame 21.34 源码（固定到核查时的 commit，便于后续复核）：

- [HeadMetadata.java](https://github.com/iohao/ioGame/blob/7294ee67f220de7197e82779da643d2be094d65b/common/common-core/src/main/java/com/iohao/game/action/skeleton/protocol/HeadMetadata.java)
- [BrokerClientBuilder.java](https://github.com/iohao/ioGame/blob/7294ee67f220de7197e82779da643d2be094d65b/net-bolt/bolt-core/src/main/java/com/iohao/game/bolt/broker/core/client/BrokerClientBuilder.java)
- [BrokerClientModuleMessage.java](https://github.com/iohao/ioGame/blob/7294ee67f220de7197e82779da643d2be094d65b/net-bolt/bolt-core/src/main/java/com/iohao/game/bolt/broker/core/message/BrokerClientModuleMessage.java)
- [InnerModuleMessageBrokerProcessor.java](https://github.com/iohao/ioGame/blob/7294ee67f220de7197e82779da643d2be094d65b/net-bolt/bolt-broker-server/src/main/java/com/iohao/game/bolt/broker/server/processor/InnerModuleMessageBrokerProcessor.java)
- [DefaultBrokerClientRegion.java](https://github.com/iohao/ioGame/blob/7294ee67f220de7197e82779da643d2be094d65b/net-bolt/bolt-broker-server/src/main/java/com/iohao/game/bolt/broker/server/balanced/region/DefaultBrokerClientRegion.java)
- [BrokerClientItem.java](https://github.com/iohao/ioGame/blob/7294ee67f220de7197e82779da643d2be094d65b/net-bolt/bolt-core/src/main/java/com/iohao/game/bolt/broker/core/client/BrokerClientItem.java)
- [HashKit.java](https://github.com/iohao/ioGame/blob/7294ee67f220de7197e82779da643d2be094d65b/common/common-micro-kit/src/main/java/com/iohao/game/common/kit/HashKit.java)

以上是源码静态核对，不等同于本项目在真实 Broker 环境中的运行验证。

### 17.5 安全配置提醒

本次静态检查还发现 Agent 仓库当前跟踪的配置文件中包含看起来像凭证的字段（Broker key 与 S-UI API key）。本文不复制这些值。若它们是真实或仍在使用的凭证，应尽快轮换，并将配置改为部署时注入的本机私密配置；仅从当前文件删除并不能清除 Git 历史中的旧值。此项是独立的安全整改，不应与 S-UI 管理功能混在同一个提交中。


## 18. sui-core 共享协议核查补充

已检查私有仓库 `mcqwyhud/sui-core` 的 `master` 分支：

- Agent 与 Master 均依赖 `com.mcqwy.suicore:sui-core:1.0-SNAPSHOT`。
- `CmdModule` 统一维护 IoGame 模块号，`NodeCmd` 维护节点上报子命令。
- 共享消息类使用 JProtobuf 的 `@ProtobufClass`、`@Protobuf(order=...)` 和 Lombok getter/setter。
- 因此，管理消息契约应放在 `sui-core`，而不是分别写在 Agent 和 Master，也不应把管理命令塞入现有 `NodeCmd`。
- 建议增加独立 `suiManageCmd` 模块号及 `SuiManageCmd`，并新增 `SuiManageRequest`/`SuiManageResponse`。管理 Action 使用非 void 返回类型，保证 Broker request/response。
- 为降低跨仓库配置模型耦合，建议共享 envelope 使用标量字段和 JSON 字符串承载 payload/data；Agent 按 operation 白名单将 JSON 解析为固定强类型 DTO，严禁任意类名反序列化。
- 不修改 `NodeProto` 的现有 Protobuf 字段顺序和语义；节点全量同步仍走原有 `NodeCmd.changeNode`。

这意味着实际协同范围是四个仓库：`sui-core` 定义共享消息契约，`sui-agent` 执行 S-UI 操作，`sui-master` 做权限和 Broker 转发，`sui-mcp` 通过 OpenAPI 自动发现 Master API。


### 17.6 Broker 错误与超时处理（21.34 源码核查）

本节基于固定 commit `7294ee67f220de7197e82779da643d2be094d65b` 的 `BrokerClientItem`、`BrokerClientBuilder` 和 `BrokerClient` 源码补充。

已确认的行为：

- `BrokerClientBuilder.timeoutMillis` 是可配置项，默认值来自 `IoGameGlobalConfig.timeoutMillis`；构建 BrokerClient 时会传递到 BrokerClientItem。
- `BrokerClientItem.invokeSync(request)` 使用该 timeoutMillis 调用 Bolt `rpcClient.invokeSync(...)`。
- `BrokerClientItem.invokeModuleMessage(requestMessage)` 会把请求包装成 `InnerModuleMessage` 并同步等待响应。
- 该方法捕获 `RemotingException` 和 `InterruptedException`，记录日志，并返回一个新的 `ResponseMessage`；其 `responseStatus` 设置为 `ActionErrorEnum.systemOtherErrCode`，`validatorMsg` 设置为异常消息。
- 若当前 Broker 连接不可用，底层 `activeConnection()` 会抛出 `RemotingException`，同样会被上述方法转换成系统错误响应。
- 因此，调用 `invokeModuleMessage` 的上层通常不会直接收到超时异常。仅靠该返回值的系统错误状态，不能可靠地区分“请求超时”“Broker 连接不可用”“其他 Remoting 错误”。不能通过匹配异常文案来做稳定业务判断。

本轮 Master 已将现有 BrokerClientBuilder 的请求等待上限设为 60 秒。Agent 的 S-UI API v2 单次 HTTP 超时为 15 秒；入站编辑/删除包含读取、保存和刷新步骤，因此 Broker 需要覆盖多次 API 调用。MCP 到 Master 的 HTTP 超时设为 70 秒。

```java
BrokerClient brokerClient = BrokerClient.newBuilder()
        .appName("sui-master")
        .tag("sui-master")
        .timeoutMillis(60_000)
        // 保留项目当前已有的 barSkeleton、brokerAddress 等配置
        .build();
```

这是构建器配置片段，不应另起一个 BrokerClient 覆盖 Master 当前已经运行的实例；实际修改应落在 Master 现有 BrokerClient 创建位置，并保留已有配置链。

Master 调用侧应先验证目标 VPS 在线状态和 endpoint 标识，再发起调用，并检查响应状态。下面是错误处理结构示例；`SUCCESS_STATUS_CODE` 应在实现时使用项目当前 IoGame 21.34 中确认的成功状态常量，不要凭猜测定义：

```java
ResponseMessage response;
try {
    response = brokerClient.getInvokeModuleContext()
            .invokeModuleMessage(requestMessage);
} catch (RuntimeException ex) {
    // 只兜底捕获调用入口之外的运行时异常。
    // invokeModuleMessage 内部的 RemotingException /
    // InterruptedException 通常已被框架转换成 ResponseMessage。
    log.error("S-UI Broker 调用发生未预期异常, serverId={}", serverId, ex);
    throw new SuiManageException("BROKER_CALL_FAILED",
            "Broker 调用失败");
}

if (response == null) {
    throw new SuiManageException("BROKER_NO_RESPONSE",
            "Broker 未返回响应");
}

if (response.getResponseStatus() != SUCCESS_STATUS_CODE) {
    // 框架传输异常会落到 systemOtherErrCode；
    // 业务 Action 的错误状态也会通过 ResponseMessage 返回。
    // 这里不要把所有非成功状态都认定为超时。
    log.warn("S-UI Broker 返回错误, serverId={}, status={}, detail={}",
            serverId,
            response.getResponseStatus(),
            response.getValidatorMsg());

    throw new SuiManageException("BROKER_REMOTE_ERROR",
            "子控请求失败或 Broker 通信异常");
}

// 只有 Broker 响应本身成功后，才继续解析共享 SuiManageResponse，
// 并依据其中的 success/code 判断 S-UI 业务操作是否成功。
```

注意：上面是结构示例，`SuiManageException`、`serverId`、`SUCCESS_STATUS_CODE` 需要在实际 Master 代码中按现有异常体系、局部变量和 IoGame 21.34 成功状态常量落实；不是声称这些项目类/常量目前已经存在。

#### 错误分类规则

| 场景 | Master 对外建议错误 | 处理 |
| --- | --- | --- |
| serverId 无对应房间 | TARGET_NOT_FOUND | 不调用 Broker |
| VPS 未在线或 endpointId 缺失 | AGENT_OFFLINE | 不调用 Broker |
| 框架返回 systemOtherErrCode | BROKER_TRANSPORT_ERROR | 记录 validatorMsg；不要仅凭文案断言超时 |
| Broker 返回其他非成功状态 | BROKER_REMOTE_ERROR | 保留框架状态用于内部诊断 |
| Agent 返回 success=false | 使用 Agent 的稳定业务 code | 映射为 HTTP 业务错误 |
| 收到合法响应但 dataJson 无法解析 | AGENT_RESPONSE_INVALID | 不得当作成功 |
| 超过 Broker 等待上限 | 当前框架包装为 systemOtherErrCode | 若要稳定区分 BROKER_TIMEOUT，需增加可验证的超时识别机制，或改用可直接观察底层异常的受控调用封装 |

**重要限制：** 当前核查到的 `invokeModuleMessage` 封装把 RemotingException 和 InterruptedException 合并成同一种系统错误响应。仅靠该 API 的上层 ResponseMessage，不能可靠区分超时与连接不可用。实施时第一版应将其统一映射为 `BROKER_TRANSPORT_ERROR`，不要伪造精确的 `BROKER_TIMEOUT`。若产品必须向 MCP 精确报告超时，需要在 Master 中实现并验证一层能够保留底层异常类型的调用封装；同时要处理线程中断并恢复中断标记，不能简单吞掉 InterruptedException。

超时后禁止自动重试新增/删除等非幂等写操作，因为 Agent 可能已经完成写入，只是响应未能返回。应返回“请求超时，执行结果未知”语义，并让调用方先查询资源状态再决定后续动作。


## 18. 已提交实现与验证边界

本节记录本轮已提交的代码实现。它表示代码已写入目标分支并完成 GitHub 回读，不代表已经通过 Maven 构建、单元测试或真实 Broker/S-UI 联调。

### 18.1 sui-core（master）

已新增：
- `SuiManageRequest`：统一请求 envelope，包含 requestId、targetServerId、operation、resourceId、payloadJson。
- `SuiManageResponse`：统一响应 envelope，区分 success、configSaved、applied、inboundSyncSubmitted。
- `SuiManageCmd`：统一执行命令。
- `CmdModule.suiManageCmd = 6`：独立模块号，不复用 NodeCmd。

### 18.2 sui-agent（master）

已新增 `com.mcqwy.agent.action.SuiManageAction`，并在 `AgentLogicStartup.createBarSkeleton()` 显式扫描该 Action 包。

已接入操作：
- 入站：`inbound.list` 返回摘要列表，`inbound.get` 返回完整详情；另支持 `inbound.create/edit/delete`
- 出站：`outbound.list/get/create/edit/delete`
- 路由：`route.get`、`route.rules.list`、`route.replace`、`route.rule.add/edit/delete/move`
- 状态：`system.status`

安全与状态处理：
- Agent 在执行任何 S-UI 操作前，核对请求的 targetServerId 与本机配置 pid；不匹配返回 `TARGET_MISMATCH`。
- operation 采用 switch 白名单，不做反射调用。
- payloadJson 只解析为 JSON 对象，并按具体 operation 取字段。
- 入站写操作成功后重新加载 SuiDataHolder，并用现有 `Tooll.reportInboundChanges()` 上报完整入站列表。
- 入站保存成功但刷新失败返回 `INBOUND_REFRESH_FAILED`；保存成功但同步消息提交失败返回 `INBOUND_SYNC_SUBMIT_FAILED`，两者都保留 `configSaved=true`。`inboundSyncSubmitted=true` 只表示 Agent 成功提交了现有单向节点同步消息，不代表 Master 已确认处理完成。
- S-UI 写入成功不会将 `applied` 设置为 true；该字段保持未知，避免误报 sing-box 已应用。
- 路由配置冲突按 `CONFIG_CONFLICT` 返回。

### 18.3 sui-master（feature/ai-integration-foundation）

已修改：
- `VpsData` 新增非数据库字段 `brokerEndpointId`，标记远端 Agent endpoint hash；原有 `client` 仍是 Master 本地 BrokerClient。
- `BrokerClientEvent.onlineLogic()` 在线时记录 `otherModuleMessage.getIdHash()`。
- `offlineLogic()` 只有在下线事件 endpoint 与当前 endpoint 一致时才清理状态，避免旧连接的迟到下线事件误清理新连接。
- 新增 `SuiManageHttpRequest`，为 OpenAPI 描述 operation、resourceId 和结构化 payload 对象；目标 serverId 仅从 URL 路径获取。
- 新增 `SuiManageController`：
  - `POST /api/sui/{serverId}/query`，权限 `view:sui`。
  - `POST /api/sui/{serverId}/execute`，权限 `edit:sui`。
  - 通过 `MyRoomService.getRoomByServerId()` 定位 VPS。
  - 从对应 VpsData 取得 Master 本地 BrokerClient 和远端 endpoint hash。
  - 使用 `CmdInfo + BarMessageKit.createRequestMessage()` 构造请求，设置 userId 和 endpoint，使用 `invokeModuleMessage()` 请求/响应。
  - URL 中的 serverId 覆盖请求体目标字段，不接受调用方通过 body 改写目标。
  - 请求前检查 VPS 在线状态、BrokerClient 和 endpoint 是否存在。
- S-UI 写操作记录 Master 操作日志，但关闭请求参数和返回结果记录，避免将完整配置或凭据写入管理日志。

权限由现有 `PermissionScanner` 从 `@RequirePermission` 自动扫描注册；无需增加数据库表或手工权限初始化代码。OpenAPI 继续使用现有 JWT Bearer 安全配置。

### 18.4 sui-mcp（main）

MCP 继续使用既有 OpenAPI 动态工具发现，不增加重复的 S-UI 专用业务客户端。

已调整 `MasterToolCatalog`：
- `executeSuiOnVps` / `/api/sui/{serverId}/execute` 识别为高风险操作，执行前要求明确确认。
- `querySuiOnVps` 标记为只读操作。
- OpenAPI capability 诊断会显示这两个 operation 的注册状态及原因。

### 18.5 错误与超时语义

Agent 业务响应代码：
- `INVALID_REQUEST`
- `INVALID_OPERATION`
- `INVALID_ARGUMENT`
- `TARGET_MISMATCH`
- `UNSUPPORTED_OPERATION`
- `RESOURCE_NOT_FOUND`
- `CONFIG_CONFLICT`
- `SUI_API_ERROR`
- `INBOUND_REFRESH_FAILED`
- `INBOUND_SYNC_SUBMIT_FAILED`

Master Broker 请求超时设为 60 秒，MCP 到 Master 的 HTTP 超时设为 70 秒，以覆盖 S-UI API v2 单次 15 秒超时及入站读写/刷新步骤。Broker 超时配置作用于 Master 逻辑服的 BrokerClient 请求，不是单个操作独立计时器。\n\nMaster HTTP 响应错误：
- `400`：operation 或参数不符合该查询/执行入口白名单。
- `404`：VPS 房间不存在。
- `503`：Agent 离线、Master BrokerClient 不可用或 endpoint 未记录。
- `502`：Broker 远程错误、传输失败、空响应或响应无法解析。
- `502`：Broker 返回系统错误时使用；IoGame 21.34 会把 RemotingException/InterruptedException 转换为 `systemOtherErrCode`，仅凭该响应不能稳定区分超时和连接异常。\n- `504`：仅当超时异常以运行时异常形式直接抛出并被 Master 捕获时返回。

注意：具体运行时异常类型和 Broker 超时表现仍需在项目使用的 IoGame 21.34 依赖环境中联调确认；不能仅凭代码提交视为验证通过。若超时后 Agent 可能已经完成写操作，调用方必须先查询配置确认结果，再决定是否重试，避免重复创建或覆盖。

### 18.6 当前验证边界

已完成：目标分支代码提交、关键文件回读、静态源码路径和方法签名核对。

尚未完成：
- `sui-core`、`sui-agent` Maven 编译及测试。
- `sui-master` Maven 编译及测试（本轮按约束未运行）。
- Master 启动后检查 `/v3/api-docs` 是否包含两个新 operation。
- 检查权限初始化后 AI 管理员账号是否拥有 `view:sui` 与 `edit:sui`。
- 实机验证多台同 tag Agent 时 endpoint 定向与 `TARGET_MISMATCH` 防误投递。
- 实机验证 Broker 超时、Agent 离线、S-UI API 错误、入站全量同步失败。
- 在 MCP 侧调用 `sui_refresh_tools`，检查两个工具注册及写操作确认流程。

没有新增数据库表、没有重构 Node/VPS 关系，也没有在 Master 的 master 分支上提交代码。
