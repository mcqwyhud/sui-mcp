import { z } from "zod";
import { acceptedContent, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import type { MasterRegistry } from "../registry/master-registry.js";
import type { MasterHttpClient } from "../http/master-http-client.js";
import { CredentialsInvalidError, CredentialsRequiredError } from "../auth/auth-manager.js";
import { OpenApiDocumentLoader, type OpenApiDocument } from "./openapi-document-loader.js";
import { OpenApiOperationScanner, type ScannedOperation } from "./openapi-operation-scanner.js";
import {
  convertOpenApiParameterObject,
  convertOpenApiRequestBody,
  resolveOpenApiLocalReference,
  resolveOpenApiParameters
} from "./schema-converter.js";
import { buildOperationRequest } from "./operation-request-builder.js";
import type { MasterHttpMethod } from "../http/master-http-client.js";

type MasterCatalogStatus = {
  masterId: string;
  masterName: string;
  status: "ready" | "credentials_required" | "credentials_invalid" | "error";
  toolCount: number;
  message?: string;
};

type OperationDiagnostic = Readonly<{
  identity: string;
  status: "registered" | "excluded" | "skipped" | "unsupported";
  reason?: string;
  toolName?: string;
}>;

type PreparedTool = {
  masterId: string;
  document: OpenApiDocument;
  operation: ScannedOperation;
  inputSchema: z.ZodType;
  highRisk: boolean;
  destructive: boolean;
  name: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function operationParameters(
  document: OpenApiDocument,
  operation: ScannedOperation
): readonly unknown[] {
  const pathItem = document.paths[operation.path];
  if (!isRecord(pathItem)) throw new Error("OpenAPI Path Item 无效");
  const pathParameters = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
  const ownParameters = Array.isArray(operation.operation.parameters)
    ? operation.operation.parameters
    : [];
  const merged = new Map<string, unknown>();

  for (const parameter of [
    ...resolveOpenApiParameters(pathParameters, document),
    ...resolveOpenApiParameters(ownParameters, document)
  ]) {
    if (!isRecord(parameter) || typeof parameter.name !== "string" || typeof parameter.in !== "string") {
      throw new Error("OpenAPI Parameter Object 缺少 name/in");
    }
    merged.set(parameter.in + ":" + parameter.name, parameter);
  }
  return Object.freeze([...merged.values()]);
}

function toolName(masterId: string, operation: ScannedOperation): string {
  const operationPart = (operation.operationId ?? operation.method + "_" + operation.path)
    .replace(/[^A-Za-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "operation";
  let hash = 2166136261;
  for (const character of operation.identity) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, "0");
  const prefix = "sui_" + masterId + "_";
  const availableOperationLength = Math.max(1, 96 - prefix.length - suffix.length - 1);
  return prefix + operationPart.slice(0, availableOperationLength) + "_" + suffix;
}

function isDestructive(operation: ScannedOperation): boolean {
  const semantic = (operation.operationId ?? "") + " " + (operation.summary ?? "") + " " + operation.path;
  const suiMutation = operation.operationId === "executeSuiOnVps"
    || (operation.path.startsWith("/api/sui/") && operation.path.endsWith("/execute"));
  return suiMutation
    || operation.method === "delete"
    || (operation.method !== "get"
      && /(delete|remove|destroy|restart|reboot|reset|disable|revoke|permission|role|balance|migrate|transfer|assign|ban|unbind|clear|batch|admin|grant|privilege|owner|root)/i.test(semantic));
}

function containsSensitiveSchema(
  schema: unknown,
  document: OpenApiDocument,
  references = new Set<string>(),
  depth = 0
): boolean {
  if (depth > 64) throw new Error("Schema 嵌套超过安全扫描深度");
  if (!isRecord(schema)) return false;
  if (typeof schema.$ref === "string") {
    if (references.has(schema.$ref)) throw new Error("敏感字段 Schema 存在循环引用：" + schema.$ref);
    const next = new Set(references);
    next.add(schema.$ref);
    return containsSensitiveSchema(
      resolveOpenApiLocalReference(document, schema.$ref),
      document,
      next,
      depth + 1
    );
  }
  if (isRecord(schema.properties)) {
    for (const [name, property] of Object.entries(schema.properties)) {
      if (/(pass(?:word)?|passwd|pwd|token|secret|credential|authorization|cookie|api.?key|private.?key|access.?key)/i.test(name)
        || (isRecord(property) && (property.writeOnly === true || property.format === "password"))
        || containsSensitiveSchema(property, document, references, depth + 1)) {
        return true;
      }
    }
  }
  if (schema.items !== undefined && containsSensitiveSchema(schema.items, document, references, depth + 1)) {
    return true;
  }
  if (isRecord(schema.additionalProperties)
    && containsSensitiveSchema(schema.additionalProperties, document, references, depth + 1)) {
    return true;
  }
  for (const key of ["allOf", "oneOf", "anyOf", "prefixItems"]) {
    if (Array.isArray(schema[key])
      && schema[key].some((item) => containsSensitiveSchema(item, document, references, depth + 1))) {
      return true;
    }
  }
  return false;
}

function containsSensitiveResponseSchema(responses: unknown, document: OpenApiDocument): boolean {
  if (!isRecord(responses)) return false;
  for (const responseValue of Object.values(responses)) {
    let response = responseValue;
    const references = new Set<string>();
    while (isRecord(response) && typeof response.$ref === "string") {
      if (references.has(response.$ref)) {
        throw new Error("敏感响应 Schema 存在循环引用：" + response.$ref);
      }
      references.add(response.$ref);
      response = resolveOpenApiLocalReference(document, response.$ref);
    }
    if (!isRecord(response) || !isRecord(response.content)) continue;
    for (const mediaValue of Object.values(response.content)) {
      if (isRecord(mediaValue) && mediaValue.schema !== undefined
        && containsSensitiveSchema(mediaValue.schema, document)) {
        return true;
      }
    }
  }
  return false;
}

export function isHighRisk(operation: ScannedOperation, document: OpenApiDocument): boolean {
  const semantic = (operation.operationId ?? "") + " " + (operation.summary ?? "") + " " + operation.path;
  // 读取响应中包含密码、Token、密钥等敏感字段的接口同样属于高风险操作，
  // 即使 HTTP 方法是 GET，也必须先取得用户明确确认。
  if (containsSensitiveResponseSchema(operation.operation.responses, document)) {
    return true;
  }
  // S-UI execute API 接受有限写操作白名单，所有调用均必须经过 MCP 高风险确认。
  if (operation.operationId === "executeSuiOnVps"
    || (operation.path.startsWith("/api/sui/") && operation.path.endsWith("/execute"))) {
    return true;
  }
  if (operation.method === "delete"
    || (operation.method !== "get"
      && /(delete|remove|destroy|restart|reboot|reset|enable|disable|revoke|permission|role|balance|password|credential|migrate|transfer|assign|ban|unbind|clear|batch|admin|grant|privilege|owner|root|config|cdk|redeem|payment|deposit|withdraw|refund|charge|unlock)/i.test(semantic))
    || /(pass(?:word)?|passwd|pwd|token|secret|credential|authorization|cookie|api.?key|private.?key|access.?key)/i.test(operation.path)) {
    return true;
  }

  const pathItem = document.paths[operation.path];
  if (!isRecord(pathItem)) return false;
  const parameters = [
    ...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
    ...(Array.isArray(operation.operation.parameters) ? operation.operation.parameters : [])
  ];
  for (const parameter of resolveOpenApiParameters(parameters, document)) {
    if (!isRecord(parameter)) continue;
    if (typeof parameter.name === "string"
      && /(pass(?:word)?|passwd|pwd|token|secret|credential|authorization|cookie|api.?key|private.?key|access.?key)/i.test(parameter.name)) {
      return true;
    }
    // 对象型 Query/Header 参数也可能在嵌套属性中携带敏感值，不能只检查参数名称。
    if (parameter.schema !== undefined && containsSensitiveSchema(parameter.schema, document)) {
      return true;
    }
  }

  let requestBody = operation.operation.requestBody;
  const seen = new Set<string>();
  while (isRecord(requestBody) && typeof requestBody.$ref === "string") {
    if (seen.has(requestBody.$ref)) throw new Error("requestBody 引用存在循环，无法安全分类");
    seen.add(requestBody.$ref);
    requestBody = resolveOpenApiLocalReference(document, requestBody.$ref);
  }
  if (!isRecord(requestBody) || !isRecord(requestBody.content)) return false;
  for (const mediaValue of Object.values(requestBody.content)) {
    if (isRecord(mediaValue) && mediaValue.schema !== undefined
      && containsSensitiveSchema(mediaValue.schema, document)) {
      return true;
    }
  }
  return false;
}

function containsBinarySchema(
  schema: unknown,
  document: OpenApiDocument,
  references = new Set<string>(),
  depth = 0
): boolean {
  if (depth > 64) throw new Error("响应 Schema 嵌套超过安全扫描深度");
  if (!isRecord(schema)) return false;
  if (schema.format === "binary") return true;
  if (typeof schema.$ref === "string") {
    if (references.has(schema.$ref)) throw new Error("响应 Schema 存在循环引用：" + schema.$ref);
    const next = new Set(references);
    next.add(schema.$ref);
    return containsBinarySchema(
      resolveOpenApiLocalReference(document, schema.$ref),
      document,
      next,
      depth + 1
    );
  }
  if (isRecord(schema.properties)
    && Object.values(schema.properties).some((item) => containsBinarySchema(item, document, references, depth + 1))) {
    return true;
  }
  if (schema.items !== undefined && containsBinarySchema(schema.items, document, references, depth + 1)) {
    return true;
  }
  if (isRecord(schema.additionalProperties)
    && containsBinarySchema(schema.additionalProperties, document, references, depth + 1)) {
    return true;
  }
  for (const key of ["allOf", "oneOf", "anyOf", "prefixItems"]) {
    if (Array.isArray(schema[key])
      && schema[key].some((item) => containsBinarySchema(item, document, references, depth + 1))) {
      return true;
    }
  }
  return false;
}

export function ensureJsonResponsesSupported(
  document: OpenApiDocument,
  operation: ScannedOperation
): void {
  const responses = operation.operation.responses;
  if (responses === undefined) return;
  if (!isRecord(responses)) throw new Error("OpenAPI responses 结构无效");

  for (const [status, responseValue] of Object.entries(responses)) {
    let response = responseValue;
    const references = new Set<string>();
    while (isRecord(response) && typeof response.$ref === "string") {
      if (references.has(response.$ref)) throw new Error("Response 引用存在循环：" + response.$ref);
      references.add(response.$ref);
      response = resolveOpenApiLocalReference(document, response.$ref);
    }
    if (!isRecord(response) || response.content === undefined) continue;
    if (!isRecord(response.content)) throw new Error("Response content 结构无效：" + status);

    for (const [declaredMediaType, mediaValue] of Object.entries(response.content)) {
      const mediaType = declaredMediaType.trim();
      if (!isRecord(mediaValue)) throw new Error("Response 媒体类型定义无效：" + mediaType);

      const isJson = /^application\/(?:json|[a-z0-9.+-]+\+json)$/i.test(mediaType);
      const isWildcard = mediaType === "*/*"
        || /^[a-z0-9!#$&^_.+-]+\/\*$/i.test(mediaType);
      if (!isJson && !isWildcard) {
        throw new Error("响应媒体类型暂不支持：" + mediaType);
      }

      // OpenAPI wildcard media ranges do not guarantee a JSON wire format.
      // Require an explicit, non-binary schema before accepting them. At runtime
      // MasterHttpClient parses according to the actual Content-Type header.
      if (isWildcard && mediaValue.schema === undefined) {
        throw new Error("通配响应媒体类型缺少 schema，无法确认响应结构：" + mediaType);
      }
      if (mediaValue.schema !== undefined && containsBinarySchema(mediaValue.schema, document)) {
        throw new Error("响应 Schema 包含 binary 数据；文件下载/预览不属于 Sui MCP 支持范围");
      }
    }
  }
}

function validateOperationPath(path: string): void {
  if (!path.startsWith("/api/") || path.startsWith("//") || /[?#\\]/.test(path)) {
    throw new Error("OpenAPI operation 路径不是安全的相对业务 API 路径");
  }
  for (const segment of path.split("/")) {
    let decoded = segment;
    for (let depth = 0; depth < 4; depth += 1) {
      let next: string;
      try {
        next = decodeURIComponent(decoded);
      } catch {
        throw new Error("OpenAPI operation 路径包含无效或多层百分号编码");
      }
      decoded = next;
      if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
        throw new Error("OpenAPI operation 路径包含路径回退或编码分隔符");
      }
      if (!decoded.includes("%")) break;
    }
    if (decoded.includes("%")) {
      throw new Error("OpenAPI operation 路径包含过深的百分号编码");
    }
  }
}

function createInputSchema(
  document: OpenApiDocument,
  operation: ScannedOperation
): z.ZodType {
  validateOperationPath(operation.path);
  ensureJsonResponsesSupported(document, operation);
  const parameters = operationParameters(document, operation);
  const parameterSchema = convertOpenApiParameterObject(parameters, document);
  const pathItem = document.paths[operation.path];
  if (!isRecord(pathItem)) throw new Error("OpenAPI Path Item 无效");

  if (operation.operation.requestBody === undefined) {
    return parameterSchema;
  }
  if (operation.method === "get") {
    throw new Error("GET operation 声明了 JSON RequestBody，当前 HTTP 执行器不支持 GET 请求体");
  }

  const requestBody = convertOpenApiRequestBody(operation.operation.requestBody, document);
  return parameterSchema.extend({
    body: requestBody.required ? requestBody.schema : requestBody.schema.optional()
  });
}

function redactForConfirmation(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[嵌套内容已省略]";
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => redactForConfirmation(item, depth + 1));
  if (!isRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = /(pass(?:word)?|passwd|pwd|token|secret|credential|authorization|cookie|api.?key|private.?key|access.?key)/i.test(key)
      ? "[已隐藏]"
      : redactForConfirmation(item, depth + 1);
  }
  return result;
}

function safeHttpErrorText(response: {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: unknown;
}): string {
  if (response.status >= 500) {
    return "Master 或其上游服务发生内部错误（HTTP " + response.status + "）。为避免泄露内部堆栈和基础设施信息，已隐藏服务端错误响应体。";
  }
  const details: Record<string, string | number> = {};
  if (isRecord(response.body)) {
    if (typeof response.body.code === "string" || typeof response.body.code === "number") {
      details.code = response.body.code;
    }
    if (typeof response.body.message === "string") {
      details.message = response.body.message.slice(0, 2000);
    }
  }
  const retryAfter = response.headers["retry-after"];
  if (retryAfter) details.retryAfter = retryAfter;
  return Object.keys(details).length > 0
    ? outputText(details)
    : "Master 请求失败（HTTP " + response.status + "），未返回可安全展示的错误详情。";
}

function outputText(value: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    serialized = String(value);
  }
  return serialized.length > 30_000
    ? serialized.slice(0, 30_000) + "\n\n[响应内容已截断]"
    : serialized;
}

export class MasterToolCatalog {
  readonly #registry: MasterRegistry;
  readonly #http: MasterHttpClient;
  readonly #loader: OpenApiDocumentLoader;
  readonly #scanner = new OpenApiOperationScanner();
  readonly #prepared = new Map<string, PreparedTool[]>();
  readonly #statuses = new Map<string, MasterCatalogStatus>();
  readonly #diagnostics = new Map<string, readonly OperationDiagnostic[]>();

  constructor(registry: MasterRegistry, http: MasterHttpClient) {
    this.#registry = registry;
    this.#http = http;
    this.#loader = new OpenApiDocumentLoader(registry, http);
  }

  async refresh(): Promise<readonly MasterCatalogStatus[]> {
    const masters = this.#registry.listEnabled();
    await Promise.all(masters.map(async (master) => {
      try {
        const document = await this.#loader.load(master.id);
        const scanned = this.#scanner.scan(document);
        const prepared: PreparedTool[] = [];
        const diagnostics: OperationDiagnostic[] = [];
        for (const operation of scanned) {
          if (operation.status !== "eligible") {
            diagnostics.push({
              identity: operation.identity,
              status: operation.status === "excluded" ? "excluded" : operation.status === "unsupported" ? "unsupported" : "skipped",
              ...(operation.reason ? { reason: operation.reason } : {})
            });
            continue;
          }
          try {
            const name = toolName(master.id, operation);
            prepared.push({
              masterId: master.id,
              document,
              operation,
              inputSchema: createInputSchema(document, operation),
              highRisk: isHighRisk(operation, document),
              destructive: isDestructive(operation),
              name
            });
            diagnostics.push({
              identity: operation.identity,
              status: "registered",
              toolName: name,
              ...(operation.reason ? { reason: operation.reason } : {})
            });
          } catch (error) {
            const reason = error instanceof Error ? error.message : "Schema 转换失败";
            diagnostics.push({ identity: operation.identity, status: "unsupported", reason });
            console.error("[sui-mcp] 跳过不支持的 OpenAPI operation " + operation.identity + "：" + reason);
          }
        }
        this.#prepared.set(master.id, prepared);
        this.#diagnostics.set(master.id, Object.freeze(diagnostics));
        this.#statuses.set(master.id, {
          masterId: master.id,
          masterName: master.name,
          status: "ready",
          toolCount: prepared.length
        });
      } catch (error) {
        const previousTools = this.#prepared.get(master.id) ?? [];
        if (error instanceof CredentialsRequiredError) {
          this.#statuses.set(master.id, {
            masterId: master.id,
            masterName: master.name,
            status: "credentials_required",
            toolCount: previousTools.length,
            message: "尚未配置管理员凭证。请在本机终端执行：sui-mcp credentials set " + master.id + "；完成后调用 sui_refresh_tools。"
          });
        } else if (error instanceof CredentialsInvalidError) {
          this.#statuses.set(master.id, {
            masterId: master.id,
            masterName: master.name,
            status: "credentials_invalid",
            toolCount: previousTools.length,
            message: "已保存的管理员凭证被 Master 拒绝。请重新录入：sui-mcp credentials set " + master.id + "；完成后调用 sui_refresh_tools。"
          });
        } else {
          this.#statuses.set(master.id, {
            masterId: master.id,
            masterName: master.name,
            status: "error",
            toolCount: previousTools.length,
            message: (error instanceof Error ? error.message : "OpenAPI 加载失败")
              + (previousTools.length > 0 ? "；已保留上一次可用的工具目录。" : "")
          });
        }
      }
    }));

    for (const master of masters) {
      if (!this.#statuses.has(master.id)) {
        this.#statuses.set(master.id, {
          masterId: master.id,
          masterName: master.name,
          status: "error",
          toolCount: 0,
          message: "OpenAPI 文档尚未加载"
        });
      }
    }
    return this.getStatuses();
  }

  getCapabilities(): readonly Readonly<{
    masterId: string;
    masterName: string;
    status: MasterCatalogStatus["status"];
    operations: readonly OperationDiagnostic[];
  }>[] {
    return Object.freeze(this.#registry.listEnabled().map((master) => ({
      masterId: master.id,
      masterName: master.name,
      status: this.#statuses.get(master.id)?.status ?? "error",
      operations: this.#diagnostics.get(master.id) ?? Object.freeze([])
    })));
  }

  getStatuses(): readonly MasterCatalogStatus[] {
    return Object.freeze(this.#registry.listEnabled().map((master) =>
      this.#statuses.get(master.id) ?? {
        masterId: master.id,
        masterName: master.name,
        status: "error" as const,
        toolCount: 0,
        message: "尚未扫描 OpenAPI 文档"
      }
    ));
  }

  register(server: McpServer, caller?: AuthInfo): void {
    const registered = new Map<string, ReturnType<McpServer["registerTool"]>>();
    const callerMasterId = typeof caller?.extra?.masterId === "string" ? caller.extra.masterId : undefined;
    const registerPrepared = () => {
      for (const handle of registered.values()) handle.remove();
      registered.clear();
      for (const tools of this.#prepared.values()) {
        for (const tool of tools) {
          if (callerMasterId && tool.masterId !== callerMasterId) continue;
          const summary = tool.operation.summary ?? tool.operation.operationId ?? tool.operation.identity;
          const riskNote = tool.highRisk
            ? " 高风险操作：执行前必须向用户说明影响并取得明确确认。"
            : "";
          const handle = server.registerTool(
            tool.name,
            {
              title: summary.slice(0, 120),
              description: [
                "Master：" + this.#registry.get(tool.masterId)?.name,
                tool.operation.method.toUpperCase() + " " + tool.operation.path,
                tool.operation.description ?? summary,
                "operationId：" + (tool.operation.operationId ?? "未提供"),
                riskNote
              ].filter(Boolean).join("\n"),
              inputSchema: tool.inputSchema,
              annotations: {
                readOnlyHint: tool.operation.method === "get" || tool.operation.operationId === "querySuiOnVps",
                destructiveHint: tool.destructive,
                idempotentHint: ["get", "put", "delete"].includes(tool.operation.method),
                openWorldHint: true
              }
            },
            async (input, extra) => {
              try {
                if (tool.highRisk) {
                  const confirmationSchema = z.object({
                    confirm: z.boolean().meta({ title: "确认执行" })
                  });
                  const priorResponse = inputResponse(extra.mcpReq.inputResponses, "risk_confirmation");
                  if (priorResponse.kind === "elicit" && priorResponse.action !== "accept") {
                    return {
                      isError: true,
                      content: [{ type: "text", text: "用户取消或拒绝确认，高风险操作未执行。" }]
                    };
                  }
                  const confirmation = acceptedContent(
                    extra.mcpReq.inputResponses,
                    "risk_confirmation",
                    confirmationSchema
                  );
                  if (confirmation?.confirm !== true) {
                    if (priorResponse.kind === "elicit" && priorResponse.action === "accept") {
                      return {
                        isError: true,
                        content: [{ type: "text", text: "用户未勾选确认，高风险操作未执行。" }]
                      };
                    }
                    return inputRequired({
                      inputRequests: {
                        risk_confirmation: inputRequired.elicit({
                          message: "高风险操作确认\nMaster：" + (this.#registry.get(tool.masterId)?.name ?? tool.masterId)
                            + "\n操作：" + tool.operation.method.toUpperCase() + " " + tool.operation.path
                            + "\n说明：" + (tool.operation.summary ?? tool.operation.operationId ?? tool.operation.identity)
                            + "\n参数（敏感字段已隐藏）：\n" + outputText(redactForConfirmation(input))
                            + "\n\n只有在你明确同意执行这项操作时才选择确认。",
                          requestedSchema: confirmationSchema
                        })
                      }
                    });
                  }
                }

                const authInfo = extra.http?.authInfo;
                if (authInfo && authInfo.extra?.masterId !== tool.masterId) {
                  return { isError: true, content: [{ type: "text", text: "当前登录身份不属于此 Master，已拒绝跨总控调用。" }] };
                }
                const request = buildOperationRequest(
                  tool.document,
                  tool.operation,
                  input as Readonly<Record<string, unknown>>
                );
                const response = await this.#http.request(tool.masterId, {
                  method: request.method as MasterHttpMethod,
                  path: request.path,
                  query: request.query,
                  headers: request.headers,
                  ...(request.contentType === undefined ? {} : { contentType: request.contentType }),
                  ...(request.body === undefined ? {} : { body: request.body })
                }, authInfo?.token);

                if (response.status === 401) {
                  return {
                    isError: true,
                    content: [{
                      type: "text",
                      text: authInfo ? "OAuth 委托令牌无效或已过期，请重新登录 AI 客户端。" : "Master 管理员认证失败（HTTP 401）。请检查或重新录入管理员凭证：sui-mcp credentials set " + tool.masterId
                    }]
                  };
                }
                if (response.status === 403) {
                  return {
                    isError: true,
                    content: [{
                      type: "text",
                      text: "Master 拒绝该操作（HTTP 403）。这是 Master 返回的权限拒绝，MCP 不会刷新 Token、切换账号或重试授权。"
                    }]
                  };
                }
                if (response.status < 200 || response.status >= 300) {
                  return {
                    isError: true,
                    content: [{
                      type: "text",
                      text: "HTTP " + response.status + "\n" + safeHttpErrorText(response)
                    }]
                  };
                }
                return {
                  content: [{
                    type: "text",
                    text: "HTTP " + response.status + "\n" + outputText(response.body)
                  }]
                };
              } catch (error) {
                const message = error instanceof CredentialsRequiredError
                  ? "缺少 Master 管理员凭证。请在本机终端执行：sui-mcp credentials set " + tool.masterId + "；完成后调用 sui_refresh_tools。"
                  : error instanceof CredentialsInvalidError
                    ? "Master 已拒绝当前管理员凭证。请重新录入：sui-mcp credentials set " + tool.masterId + "；完成后调用 sui_refresh_tools。"
                    : error instanceof Error ? error.message : "Tool 执行失败";
                return { isError: true, content: [{ type: "text", text: message }] };
              }
            }
          );
          registered.set(tool.name, handle);
        }
      }
    };

    server.registerTool(
      "sui_master_status",
      {
        title: "查看 Sui Master 连接状态",
        description: "查看已配置 Master 的 OpenAPI 加载状态、动态工具数量及凭证配置指引；若业务工具尚未出现，应先调用本工具查看状态。结果不会显示密码或凭证内容。",
        inputSchema: z.object({})
      },
      async (_input, context) => {
        const masterId = context.http?.authInfo?.extra?.masterId;
        const statuses = typeof masterId === "string"
          ? this.getStatuses().filter(status => status.masterId === masterId)
          : this.getStatuses();
        return { content: [{ type: "text", text: outputText(statuses) }] };
      }
    );

    server.registerTool(
      "sui_master_capabilities",
      {
        title: "查看 Sui Master API 能力",
        description: "列出每个 Master 的 OpenAPI operation 状态：已注册、已排除、已跳过或暂不支持，并给出原因。",
        inputSchema: z.object({})
      },
      async (_input, context) => {
        const masterId = context.http?.authInfo?.extra?.masterId;
        const capabilities = typeof masterId === "string"
          ? this.getCapabilities().filter(item => item.masterId === masterId)
          : this.getCapabilities();
        return { content: [{ type: "text", text: outputText(capabilities) }] };
      }
    );

    server.registerTool(
      "sui_refresh_tools",
      {
        title: "刷新 Sui Master 工具",
        description: "检查已配置 Master 的连接和当前管理员会话，重新读取 OpenAPI 并注册动态业务工具。首次配置凭证后调用此工具，无需重启 MCP。",
        inputSchema: z.object({})
      },
      async (_input, context) => {
        if (context.http?.authInfo) {
          return { isError: true, content: [{ type: "text", text: "远程 OAuth 模式下不允许使用进程级凭据刷新工具目录；请由受控运维进程刷新。" }] };
        }
        const statuses = await this.refresh();
        registerPrepared();
        return {
          content: [{
            type: "text",
            text: "Master 工具目录已刷新。\n" + outputText(statuses)
          }]
        };
      }
    );

    registerPrepared();
  }
}
