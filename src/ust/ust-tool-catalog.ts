import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { acceptedContent, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";

const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_STDERR = 16 * 1024;
const MAX_INPUT = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_SCHEMA_DEPTH = 64;

type PermissionAuthorizer = (permissionCode: string, subjectToken?: string) => Promise<boolean>;
type JsonObject = Record<string, unknown>;
export type UstEffect = "read" | "write" | "destructive" | "admin";
export type UstManifestTool = Readonly<{
  id: string;
  description: string;
  effect: UstEffect;
  inputSchema: JsonObject;
}>;
export type UstManifest = Readonly<{ schemaVersion: 1; tools: readonly UstManifestTool[] }>;

export class UstCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UstCliError";
  }
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (isRecord(value)) {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stableJson(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function literalSchema(value: unknown): z.ZodType {
  if (value !== null && !["string", "number", "boolean"].includes(typeof value)) {
    throw new UstCliError("UST Manifest 包含不支持的 const 值。");
  }
  return z.literal(value as string | number | boolean | null);
}

/** Convert the Manifest JSON Schema subset without weakening constraints. */
export function ustJsonSchemaToZod(schema: unknown, depth = 0): z.ZodType {
  if (depth > MAX_SCHEMA_DEPTH || !isRecord(schema)) {
    throw new UstCliError("UST Manifest Schema 无效或嵌套过深。");
  }
  const supportedKeywords = new Set([
    "type", "properties", "required", "additionalProperties", "minProperties", "maxProperties",
    "items", "minItems", "maxItems", "uniqueItems", "minLength", "maxLength", "pattern", "format",
    "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "enum", "const", "nullable",
    "title", "description", "default", "examples", "example", "deprecated", "readOnly", "writeOnly"
  ]);
  const unsupported = Object.keys(schema).find((key) =>
    !supportedKeywords.has(key) && !key.startsWith("x-")
  );
  if (unsupported) throw new UstCliError("UST Manifest 暂不支持或无法验证 Schema 关键字：" + unsupported);
  if (typeof schema.exclusiveMinimum === "boolean" || typeof schema.exclusiveMaximum === "boolean") {
    throw new UstCliError("UST Manifest 暂不支持布尔型 exclusiveMinimum/exclusiveMaximum。");
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) {
    throw new UstCliError("UST Manifest enum 必须是数组。");
  }
  if (schema.required !== undefined
    && (!Array.isArray(schema.required) || !schema.required.every((item) => typeof item === "string"))) {
    throw new UstCliError("UST Manifest required 必须是字符串数组。");
  }
  if (schema.additionalProperties !== undefined
    && typeof schema.additionalProperties !== "boolean" && !isRecord(schema.additionalProperties)) {
    throw new UstCliError("UST Manifest additionalProperties 类型无效。");
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") {
    throw new UstCliError("UST Manifest uniqueItems 必须是布尔值。");
  }
  if (schema.nullable !== undefined && typeof schema.nullable !== "boolean") {
    throw new UstCliError("UST Manifest nullable 必须是布尔值。");
  }

  if (Object.hasOwn(schema, "const")) return literalSchema(schema.const);
  if (Array.isArray(schema.enum)) {
    if (schema.enum.length === 0) throw new UstCliError("UST Manifest enum 不能为空。");
    const values = schema.enum.map(literalSchema);
    let result = values[0]!;
    if (values.length > 1) result = z.union(values as [z.ZodType, z.ZodType, ...z.ZodType[]]);
    return result;
  }

  let result: z.ZodType;
  switch (schema.type) {
    case "object": {
      const properties = schema.properties === undefined ? {} : schema.properties;
      if (!isRecord(properties)) throw new UstCliError("UST Manifest object.properties 必须是对象。");
      const required = new Set(Array.isArray(schema.required)
        ? schema.required.filter((item): item is string => typeof item === "string") : []);
      for (const key of required) {
        if (!Object.hasOwn(properties, key)) {
          throw new UstCliError("UST Manifest required 字段未在 properties 中声明：" + key);
        }
      }
      const shape = Object.create(null) as Record<string, z.ZodType>;
      for (const [name, property] of Object.entries(properties)) {
        const converted = ustJsonSchemaToZod(property, depth + 1);
        shape[name] = required.has(name) ? converted : converted.optional();
      }
      let object = z.object(shape);
      if (schema.additionalProperties === false) {
        object = object.strict();
      } else if (isRecord(schema.additionalProperties)) {
        object = object.catchall(ustJsonSchemaToZod(schema.additionalProperties, depth + 1));
      } else {
        object = object.passthrough();
      }
      const min = schema.minProperties;
      const max = schema.maxProperties;
      if (min !== undefined && (typeof min !== "number" || !Number.isInteger(min) || min < 0)) {
        throw new UstCliError("UST Manifest minProperties 无效。");
      }
      if (max !== undefined && (typeof max !== "number" || !Number.isInteger(max) || max < 0)) {
        throw new UstCliError("UST Manifest maxProperties 无效。");
      }
      result = (typeof min === "number" || typeof max === "number")
        ? object.refine((value) => Object.keys(value).length >= (typeof min === "number" ? min : 0)
          && Object.keys(value).length <= (typeof max === "number" ? max : Number.MAX_SAFE_INTEGER),
        "对象属性数量不符合 Manifest 限制")
        : object;
      break;
    }
    case "array": {
      if (schema.items === undefined) throw new UstCliError("UST Manifest array.items 缺失。");
      let array = z.array(ustJsonSchemaToZod(schema.items, depth + 1));
      if (typeof schema.minItems === "number") array = array.min(schema.minItems);
      if (typeof schema.maxItems === "number") array = array.max(schema.maxItems);
      if (schema.uniqueItems === true) {
        array = array.refine((items) => new Set(items.map(stableJson)).size === items.length,
          "数组元素必须唯一");
      }
      result = array;
      break;
    }
    case "string": {
      let string = z.string();
      if (typeof schema.minLength === "number") string = string.min(schema.minLength);
      if (typeof schema.maxLength === "number") string = string.max(schema.maxLength);
      if (typeof schema.pattern === "string") {
        try { string = string.regex(new RegExp(schema.pattern)); }
        catch { throw new UstCliError("UST Manifest string.pattern 无效。"); }
      }
      if (schema.format === "email") string = string.email();
      else if (schema.format === "uri" || schema.format === "url") string = string.url();
      else if (schema.format === "uuid") string = string.uuid();
      result = string;
      break;
    }
    case "integer": {
      let number = z.number().int();
      if (typeof schema.minimum === "number") number = number.min(schema.minimum);
      if (typeof schema.maximum === "number") number = number.max(schema.maximum);
      if (typeof schema.exclusiveMinimum === "number") number = number.gt(schema.exclusiveMinimum);
      if (typeof schema.exclusiveMaximum === "number") number = number.lt(schema.exclusiveMaximum);
      result = number;
      break;
    }
    case "number": {
      let number = z.number();
      if (typeof schema.minimum === "number") number = number.min(schema.minimum);
      if (typeof schema.maximum === "number") number = number.max(schema.maximum);
      if (typeof schema.exclusiveMinimum === "number") number = number.gt(schema.exclusiveMinimum);
      if (typeof schema.exclusiveMaximum === "number") number = number.lt(schema.exclusiveMaximum);
      result = number;
      break;
    }
    case "boolean": result = z.boolean(); break;
    case "null": result = z.null(); break;
    case undefined: result = z.unknown(); break;
    default: throw new UstCliError("UST Manifest 包含不支持的 Schema 类型。");
  }
  return schema.nullable === true ? result.nullable() : result;
}

export function parseUstManifest(value: unknown): UstManifest {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.tools)) {
    throw new UstCliError("UST Manifest 格式无效或 schemaVersion 不受支持。");
  }
  if (value.tools.length > 256) throw new UstCliError("UST Manifest 工具数量超过 256 项限制。");
  const seen = new Set<string>();
  const names = new Set<string>();
  const tools = value.tools.map((item): UstManifestTool => {
    if (!isRecord(item) || typeof item.id !== "string"
      || item.id.length > 64
      || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(item.id)
      || typeof item.description !== "string" || !item.description.trim()
      || !["read", "write", "destructive", "admin"].includes(String(item.effect))
      || !isRecord(item.inputSchema) || item.inputSchema.type !== "object") {
      throw new UstCliError("UST Manifest 中存在无效工具定义。");
    }
    if (seen.has(item.id)) throw new UstCliError("UST Manifest 存在重复工具 ID：" + item.id);
    seen.add(item.id);
    const toolName = mcpToolName(item.id);
    if (names.has(toolName)) throw new UstCliError("UST Manifest 工具 ID 映射后发生 MCP 名称冲突：" + toolName);
    names.add(toolName);
    const effect = item.effect as UstEffect;
    const inputSchema = item.inputSchema;
    // Validate support at discovery time; never expose a widened schema.
    ustJsonSchemaToZod(inputSchema);
    return Object.freeze({ id: item.id, description: item.description, effect, inputSchema });
  });
  return Object.freeze({ schemaVersion: 1, tools: Object.freeze(tools) });
}

export function resolveUstCommand(configuredCommand?: string, workingDirectory = process.cwd(), platform = process.platform): string {
  const configured = configuredCommand?.trim();
  if (configured) return configured;
  const localBinary = resolve(workingDirectory, platform === "win32" ? "ust.exe" : "ust");
  return existsSync(localBinary) ? localBinary : "ust";
}

export class UstCliClient {
  readonly #command: string;
  readonly #configPath: string | undefined;
  readonly #timeoutMs: number;
  readonly #authorize: PermissionAuthorizer;

  constructor(
    command?: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    authorize: PermissionAuthorizer = async () => false,
    configPath?: string
  ) {
    this.#command = resolveUstCommand(command);
    this.#configPath = configPath?.trim() || undefined;
    this.#timeoutMs = timeoutMs;
    this.#authorize = authorize;
  }

  async #requirePermission(permissionCode: string, subjectToken?: string): Promise<void> {
    let allowed = false;
    try {
      allowed = await this.#authorize(permissionCode, subjectToken);
    } catch {
      throw new UstCliError("无法向总控完成权限校验；为安全起见，本次 UST 调用未执行。");
    }
    if (!allowed) {
      throw new UstCliError("总控拒绝或未配置此操作权限（" + permissionCode + "），UST 未执行。");
    }
  }

  async version(subjectToken?: string): Promise<string> {
    await this.#requirePermission("ust:read", subjectToken);
    return (await this.#run(["version"])).trim();
  }

  async listProviders(subjectToken?: string): Promise<unknown> {
    await this.#requirePermission("ust:read", subjectToken);
    return this.#json(["providers", "list"]);
  }

  async listProvidersAfterAuthorization(): Promise<unknown> {
    return this.#json(["providers", "list"]);
  }

  async configureProviderAfterAuthorization(
    providerId: string,
    profile: string,
    credentials: Record<string, unknown>
  ): Promise<unknown> {
    const json = JSON.stringify(credentials);
    if (Buffer.byteLength(json, "utf8") > MAX_INPUT) {
      throw new UstCliError("UST credential input exceeds 1 MiB.");
    }
    return this.#json(["providers", "configure", providerId, profile, "-"], json);
  }


  async listTools(): Promise<UstManifest> {
    const output = await this.#run(["tools", "list"]);
    if (Buffer.byteLength(output, "utf8") > MAX_MANIFEST_BYTES) {
      throw new UstCliError("UST Manifest 超过 1 MiB 限制。");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(output) as unknown; }
    catch { throw new UstCliError("UST tools list 返回的不是有效 JSON。"); }
    return parseUstManifest(parsed);
  }

  async authorize(permissionCode: string, subjectToken?: string): Promise<void> {
    await this.#requirePermission(permissionCode, subjectToken);
  }

  async call(toolId: string, input: unknown, subjectToken?: string, effect?: UstEffect): Promise<unknown> {
    if (!effect) throw new UstCliError("缺少 UST 工具风险等级；拒绝执行：" + toolId);
    await this.authorize(ustPermissionCodeForTool(toolId, effect), subjectToken);
    return this.callAfterAuthorization(toolId, input);
  }

  /** Execute only after the current MCP invocation has passed Master authorization. */
  async callAfterAuthorization(toolId: string, input: unknown): Promise<unknown> {
    const json = JSON.stringify(input ?? {});
    if (Buffer.byteLength(json, "utf8") > MAX_INPUT) {
      throw new UstCliError("UST 输入超过 1 MiB 限制。");
    }
    return this.#json(ustCliArgsForTool(toolId), json);
  }

  async #json(args: string[], stdin?: string): Promise<unknown> {
    const output = await this.#run(args, stdin);
    try { return JSON.parse(output) as unknown; }
    catch { throw new UstCliError("UST 返回的不是有效 JSON。"); }
  }

  async #run(args: string[], stdin?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const childArgs = this.#configPath ? ["--config", this.#configPath, ...args] : args;
      const child = spawn(this.#command, childArgs, {
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env }
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outputBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      const finish = (error?: Error, output = "") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(output);
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(new UstCliError("UST 执行超时（" + this.#timeoutMs + " ms）。如果本次调用属于写操作，结果可能未知，请先查询状态，不要直接重试。"));
      }, this.#timeoutMs);

      child.on("error", (error) => {
        finish(new UstCliError("无法启动 UST CLI。请将 UST 安装在 MCP 安装目录或 PATH 中，或在 masters.json 的 runtime.ust.binaryPath 中指定。原因：" + error.message));
      });
      child.stdout.on("data", (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > MAX_OUTPUT) {
          child.kill();
          finish(new UstCliError("UST 输出超过 8 MiB 限制。"));
          return;
        }
        stdout.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrBytes >= MAX_STDERR) return;
        const remaining = MAX_STDERR - stderrBytes;
        const kept = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stderr.push(kept);
        stderrBytes += kept.length;
      });
      child.on("close", (code) => {
        if (settled) return;
        const out = Buffer.concat(stdout).toString("utf8");
        if (code !== 0) {
          const diagnostic = Buffer.concat(stderr).toString("utf8");
          finish(new UstCliError(
            "UST 执行失败（退出码 " + String(code) + "）。"
            + (diagnostic ? " 本地错误信息：" + diagnostic : " UST 未提供详细错误信息。")
          ));
          return;
        }
        finish(undefined, out);
      });
      if (stdin !== undefined) child.stdin.end(stdin);
      else child.stdin.end();
    });
  }
}

/**
 * Convert the UST unified resource contract into a compact, record-oriented
 * MCP result. The raw JSON remains unchanged inside UST and snapshots; only
 * this read-only presentation layer is transformed.
 */
export function formatUstResourceDiscoveryResult(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.data)) return value;
  const collections = value.data;
  if (!collections.every((item) => isRecord(item)
    && typeof item["编号"] === "string"
    && typeof item["类型"] === "string"
    && typeof item["名称"] === "string"
    && (item["规格定义"] === undefined || Array.isArray(item["规格定义"]))
    && Array.isArray(item["数据列定义"])
    && Array.isArray(item["数据"]))) return value;

  // Validate the entire contract before transforming anything. If a row is
  // malformed or a spec index cannot be resolved, preserve the original result.
  for (const collection of collections) {
    if (!isRecord(collection)) return value;
    const dimensions = (Array.isArray(collection["规格定义"]) ? collection["规格定义"] : []) as unknown[];
    const columns = collection["数据列定义"] as unknown[];
    const rows = collection["数据"] as unknown[];
    if (!dimensions.every((dimension) => isRecord(dimension)
      && Array.isArray(dimension["选项"]))
      || !columns.every((column) => isRecord(column)
        && typeof column["编号"] === "string"
        && typeof column["名称"] === "string")) return value;
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== dimensions.length + columns.length) return value;
      for (let index = 0; index < dimensions.length; index++) {
        const dimension = dimensions[index];
        const optionIndex = row[index];
        if (!isRecord(dimension) || typeof optionIndex !== "number" || !Number.isInteger(optionIndex)) return value;
        if (optionIndex === -1) continue;
        const options = Array.isArray(dimension["选项"]) ? dimension["选项"] : [];
        if (optionIndex < 0 || !isRecord(options[optionIndex])) return value;
      }
    }
  }

  const formatted = collections.map((collection) => {
    const dimensions = (Array.isArray(collection["规格定义"]) ? collection["规格定义"] : []) as unknown[];
    const columns = collection["数据列定义"] as unknown[];
    const rows = collection["数据"] as unknown[];
    const expectedWidth = dimensions.length + columns.length;
    const records: JsonObject[] = [];

    for (const rowValue of rows) {
      if (!Array.isArray(rowValue) || rowValue.length !== expectedWidth) return value;
      const specs: JsonObject = {};
      const fields: JsonObject = {};
      for (let index = 0; index < dimensions.length; index++) {
        const dimension = dimensions[index];
        if (!isRecord(dimension)) return value;
        const id = typeof dimension["编号"] === "string" ? dimension["编号"] : "spec_" + index;
        const optionIndex = rowValue[index];
        if (typeof optionIndex !== "number" || !Number.isInteger(optionIndex)) return value;
        if (optionIndex === -1) {
          specs[id] = null;
          continue;
        }
        const options = Array.isArray(dimension["选项"]) ? dimension["选项"] : [];
        const option = options[optionIndex];
        if (optionIndex < 0 || !isRecord(option)) return value;
        specs[id] = {
          名称: option["名称"] ?? option["标签"] ?? option["值"] ?? null,
          值: option["值"] ?? null
        };
      }
      for (let index = 0; index < columns.length; index++) {
        const column = columns[index];
        if (!isRecord(column)) return value;
        const id = typeof column["编号"] === "string" ? column["编号"] : "field_" + index;
        const raw = rowValue[dimensions.length + index];
        const options = Array.isArray(column["选项"]) ? column["选项"] : [];
        const encodedOption = typeof raw === "number" && Number.isInteger(raw)
          ? options.find((option) => isRecord(option)
            && Number.isInteger(option["编码"]) && option["编码"] === raw)
          : undefined;
        const valueOption = options.find((option) => isRecord(option)
          && Object.hasOwn(option, "值") && option["值"] === raw);
        const matchedOption = encodedOption ?? valueOption;
        fields[id] = matchedOption && isRecord(matchedOption)
          ? {
              ...(encodedOption ? { 编码: raw } : {}),
              值: matchedOption["值"] ?? raw,
              名称: matchedOption["名称"] ?? matchedOption["标签"] ?? matchedOption["值"] ?? null
            }
          : raw;
      }
      records.push({ 规格: specs, 数据: fields });
    }

    return {
      编号: collection["编号"],
      类型: collection["类型"],
      名称: collection["名称"],
      ...(collection["属性定义"] !== undefined ? { 属性定义: collection["属性定义"] } : {}),
      ...(collection["属性值"] !== undefined ? { 属性值: collection["属性值"] } : {}),
      规格: dimensions.map((dimension, index) => {
        if (!isRecord(dimension)) return { 编号: "spec_" + index };
        const options = Array.isArray(dimension["选项"]) ? dimension["选项"] : [];
        return {
          编号: dimension["编号"] ?? "spec_" + index,
          名称: dimension["名称"] ?? dimension["编号"] ?? "规格 " + (index + 1),
          选项: options.map((option) => isRecord(option)
            ? { 值: option["值"] ?? null, 名称: option["名称"] ?? option["标签"] ?? option["值"] ?? null }
            : option)
        };
      }),
      数据列: columns.map((column, index) => isRecord(column)
        ? { 编号: column["编号"] ?? "field_" + index,
            名称: column["名称"] ?? column["编号"] ?? "数据列 " + (index + 1) }
        : column),
      记录数: records.length,
      记录: records
    };
  });

  const metadata: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (key !== "data") metadata[key] = item;
  }
  return { ...metadata, 格式: "UST 资源选择结果", data: formatted };
}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function failure(error: unknown) {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: (error instanceof Error ? error.message : "UST 调用失败。")
        + "\n请向用户报告本次失败并停止当前操作。除非用户明确要求排查，不要切换供应商、调用 Shell、搜索环境变量或读取客户端配置。写操作结果未知时先查询状态，不要直接重试。"
    }]
  };
}

function requireWriteConfirmation(
  extra: any,
  operation: string,
  preview: unknown
): true | ReturnType<typeof inputRequired> | ReturnType<typeof failure> {
  const schema = z.object({ confirm: z.boolean().meta({ title: "确认执行" }) });
  const prior = inputResponse(extra.mcpReq.inputResponses, "ust_write_confirmation");
  if (prior.kind === "elicit" && prior.action !== "accept") {
    return failure(new Error("用户取消或拒绝确认，" + operation + "未执行。"));
  }
  const accepted = acceptedContent(extra.mcpReq.inputResponses, "ust_write_confirmation", schema);
  if (accepted?.confirm === true) return true;
  if (prior.kind === "elicit" && prior.action === "accept") {
    return failure(new Error("用户未勾选确认，" + operation + "未执行。"));
  }
  return inputRequired({
    inputRequests: {
      ust_write_confirmation: inputRequired.elicit({
        message: "UST 高影响操作确认\n操作：" + operation
          + "\n请求参数：\n" + JSON.stringify(preview, null, 2)
          + "\n\n只有在你明确同意执行此操作时才选择确认。",
        requestedSchema: schema
      })
    }
  });
}

export function ustCliArgsForTool(toolId: string): string[] {
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(toolId) || toolId.length > 64) {
    throw new UstCliError("UST 工具 ID 无效；拒绝执行。");
  }
  return ["tool", toolId, "-"];
}

function mcpToolName(toolId: string): string {
  return "ust_" + toolId.replace(/[^A-Za-z0-9_]/g, "_");
}

/** Fixed risk tiers are defined by Sui Master; UST tools are discovered from Manifest. */
export function ustPermissionCodeForEffect(effect: UstEffect): string {
  switch (effect) {
    case "read": return "ust:read";
    case "write": return "ust:write";
    case "destructive": return "ust:destructive";
    case "admin": return "ust:admin";
    default: throw new UstCliError("UST Manifest effect 未知；拒绝执行。");
  }
}

export function ustPermissionCodeForTool(toolId: string, effect?: UstEffect): string {
  if (!effect) throw new UstCliError("缺少 UST 工具风险等级；拒绝执行：" + toolId);
  return ustPermissionCodeForEffect(effect);
}

export class UstToolCatalog {
  readonly #cli: UstCliClient;
  #manifest: UstManifest | undefined;
  readonly #oauthMasterId: string | undefined;

  constructor(cli = new UstCliClient(), oauthMasterId?: string) {
    this.#cli = cli;
    this.#oauthMasterId = oauthMasterId;
  }

  async discover(): Promise<void> {
    this.#manifest = await this.#cli.listTools();
  }

  register(server: McpServer, caller?: AuthInfo): void {
    if (caller && caller.extra?.masterId !== this.#oauthMasterId) return;
    server.registerTool("ust_status", {
      title: "检查 UST 工具状态",
      description: "检查 UST CLI 是否已安装并可执行。UST 由 MCP 以子进程按需调用，不启动常驻服务。",
      inputSchema: z.object({})
    }, async (_input, ctx) => {
      try { return result({ version: await this.#cli.version(ctx.http?.authInfo?.token), status: "ready" }); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_list_providers", {
      title: "列出 UST 全部供应商",
      description: "读取 UST 供应商列表及本地配置状态、缺失字段数量、支持的操作和 API 地址。default_api_base_url 是供应商预置的官方地址，api_base_url 是当前实际生效地址，api_base_url_overridden 表示是否设置了高级覆盖。config_status 仅表示本地配置是否齐全；verification 为 not_checked 时不代表远程认证成功。若缺少配置，向用户报告并等待配置，不要自动切换供应商或搜索凭证。",
      inputSchema: z.object({})
    }, async (_input, ctx) => {
      try { return result(await this.#cli.listProviders(ctx.http?.authInfo?.token)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_configure_provider", {
      title: "配置 UST 供应商凭据",
      description: "在本机 UST 的 credentials.yaml 中配置或更新指定供应商认证资料。供应商官方 API 地址已预置在 provider.yaml 中，普通配置只会通过 MCP 客户端安全输入表单收集认证凭据；敏感值不会作为工具参数发送给模型。支持 bearer.token、api_key.api_key、basic.username/password、alibaba_rpc.access_key_id/access_key_secret、headers.headers。提交表单后保存到本地，只返回字段名和状态，不会回显凭据值。需要自定义 API 地址时，另行使用 ust_configure_provider_api_base_url 高级工具。仅管理员权限 ust:admin 可执行。",
      inputSchema: z.object({
        provider_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
        profile: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).default("main")
      })
    }, async (input, ctx) => {
      try {
        const token = ctx.http?.authInfo?.token;
        await this.#cli.authorize("ust:admin", token);
        const listing = await this.#cli.listProvidersAfterAuthorization();
        if (!Array.isArray(listing)) throw new UstCliError("UST 供应商列表格式无效。");
        const provider = listing.find((item) => isRecord(item) && item.id === input.provider_id);
        if (!isRecord(provider) || !Array.isArray(provider.auth_profiles)) {
          throw new UstCliError("找不到指定供应商或其认证配置。请先检查供应商列表。");
        }
        const selected = provider.auth_profiles.find((item) => isRecord(item) && item.name === input.profile);
        if (!isRecord(selected) || !Array.isArray(selected.fields)) {
          throw new UstCliError("指定供应商认证档案不存在或未定义字段。");
        }
        const fieldDefinitions = selected.fields
          .filter((field): field is JsonObject => isRecord(field) && typeof field.name === "string")
          .map((field) => ({ name: field.name as string, configured: field.configured === true }));
        if (fieldDefinitions.length === 0) throw new UstCliError("该认证档案没有可配置的凭据字段。");

        const fieldTitles: Record<string, string> = {
          token: "API Token",
          api_key: "API Key",
          username: "用户名",
          password: "密码",
          access_key_id: "AccessKey ID",
          access_key_secret: "AccessKey Secret",
          headers: "认证请求头"
        };
        const shape: Record<string, z.ZodType> = Object.create(null) as Record<string, z.ZodType>;
        for (const field of fieldDefinitions) {
          if (field.name === "headers") {
            const headerSchema = z.string().min(2).meta({
              title: "认证请求头 JSON",
              description: "输入 JSON 对象，例如 {\"Userid\":\"...\",\"Token\":\"...\"}。值仅用于本次本地配置写入。"
            });
            shape.headers_json = field.configured ? headerSchema.optional() : headerSchema;
          } else {
            const valueSchema = z.string().min(1).meta({
              title: fieldTitles[field.name] ?? field.name,
              description: field.configured
                ? "已配置；留空表示保留现有值。需要更换时再填写新值。"
                : "必填敏感配置值，仅用于本次本地配置写入。"
            });
            shape[field.name] = field.configured ? valueSchema.optional() : valueSchema;
          }
        }
        const credentialSchema = z.object(shape);
        const prior = inputResponse(ctx.mcpReq.inputResponses, "ust_provider_credentials");
        if (prior.kind === "elicit" && prior.action !== "accept") {
          return failure(new Error("用户取消或拒绝凭据输入，未修改配置。"));
        }
        const accepted = acceptedContent(ctx.mcpReq.inputResponses, "ust_provider_credentials", credentialSchema);
        if (!accepted) {
          if (prior.kind === "elicit" && prior.action === "accept") {
            return failure(new Error("凭据表单返回的数据无效，未修改配置。"));
          }
          return inputRequired({
            inputRequests: {
              ust_provider_credentials: inputRequired.elicit({
                message: "配置 " + String(provider.name ?? input.provider_id) + "（认证档案：" + input.profile + "）\n请在此表单中填写凭据。提交后会直接保存到本机 UST 的 credentials.yaml；敏感字段不会作为工具参数交给模型。官方 API 地址已由供应商配置预置，请只填写认证凭据。",
                requestedSchema: credentialSchema
              })
            }
          });
        }
        const credentials: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(accepted)) {
          if (key === "headers_json") {
            let headers: unknown;
            try { headers = JSON.parse(String(value)) as unknown; }
            catch { throw new UstCliError("认证请求头必须是有效 JSON 对象。"); }
            if (!isRecord(headers) || Object.values(headers).some((item) => typeof item !== "string")) {
              throw new UstCliError("认证请求头必须是字符串键值组成的 JSON 对象。");
            }
            credentials.headers = headers;
          } else if (value !== undefined && value !== "") {
            credentials[key] = value;
          }
        }
        return result(await this.#cli.configureProviderAfterAuthorization(
          input.provider_id, input.profile, credentials
        ));
      } catch (error) {
        return failure(error);
      }
    });

    server.registerTool("ust_configure_provider_api_base_url", {
      title: "高级配置 UST 供应商 API 地址",
      description: "仅用于代理、私有部署或兼容 API 等高级场景。供应商官方 API 地址已预置，普通用户不需要调用此工具。通过安全输入表单设置 API 地址；UST 会严格校验 HTTPS 和 provider.yaml 中 api.allowed_hosts 白名单。将官方默认地址重新填入即可恢复官方地址。仅管理员权限 ust:admin 可执行。",
      inputSchema: z.object({
        provider_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
      })
    }, async (input, ctx) => {
      try {
        await this.#cli.authorize("ust:admin", ctx.http?.authInfo?.token);
        const listing = await this.#cli.listProvidersAfterAuthorization();
        if (!Array.isArray(listing)) throw new UstCliError("UST 供应商列表格式无效。");
        const provider = listing.find((item) => isRecord(item) && item.id === input.provider_id);
        if (!isRecord(provider)) throw new UstCliError("找不到指定供应商。");
        const profiles = Array.isArray(provider.auth_profiles) ? provider.auth_profiles : [];
        const profile = profiles.find((item) => isRecord(item) && typeof item.name === "string");
        if (!isRecord(profile) || typeof profile.name !== "string") {
          throw new UstCliError("该供应商没有可用于保存高级 API 地址的认证档案。");
        }
        const defaultUrl = typeof provider.default_api_base_url === "string"
          ? provider.default_api_base_url : "";
        const currentUrl = typeof provider.api_base_url === "string"
          ? provider.api_base_url : defaultUrl;
        const endpointSchema = z.object({
          api_base_url: z.string().url().meta({
            title: "自定义 API 地址",
            description: "必须使用供应商 provider.yaml 中 api.allowed_hosts 允许的主机名。输入官方默认地址即可恢复默认。"
          })
        });
        const prior = inputResponse(ctx.mcpReq.inputResponses, "ust_provider_api_endpoint");
        if (prior.kind === "elicit" && prior.action !== "accept") {
          return failure(new Error("用户取消或拒绝 API 地址配置，未修改配置。"));
        }
        const accepted = acceptedContent(ctx.mcpReq.inputResponses, "ust_provider_api_endpoint", endpointSchema);
        if (!accepted) {
          if (prior.kind === "elicit" && prior.action === "accept") {
            return failure(new Error("API 地址表单返回的数据无效，未修改配置。"));
          }
          return inputRequired({
            inputRequests: {
              ust_provider_api_endpoint: inputRequired.elicit({
                message: "高级 API 地址设置：" + String(provider.name ?? input.provider_id)
                  + "\n官方默认地址：" + defaultUrl
                  + "\n当前生效地址：" + currentUrl
                  + "\n普通使用无需修改。只有在使用代理、私有部署或兼容 API 时才填写自定义地址。",
                requestedSchema: endpointSchema
              })
            }
          });
        }
        return result(await this.#cli.configureProviderAfterAuthorization(
          input.provider_id, profile.name, { api_base_url: accepted.api_base_url }
        ));
      } catch (error) {
        return failure(error);
      }
    });

    for (const tool of this.#manifest?.tools ?? []) {
      const inputSchema = ustJsonSchemaToZod(tool.inputSchema);
      if (!(inputSchema instanceof z.ZodObject)) {
        throw new UstCliError("UST 工具输入 Schema 顶层必须是 object：" + tool.id);
      }
      const name = mcpToolName(tool.id);
      const title = "UST " + tool.id;
      server.registerTool(name, {
        title,
        description: tool.description + "\n失败时向用户报告并停止当前操作；不要自行切换供应商、执行 Shell 或搜索环境变量及客户端配置。写操作结果未知时先查询状态，不要直接重试。",
        inputSchema,
        annotations: {
          readOnlyHint: tool.effect === "read",
          destructiveHint: tool.effect === "destructive",
          openWorldHint: true
        }
      }, async (input, ctx) => {
        try {
          // Check Master permission as the authenticated remote caller before prompting for confirmation.
          await this.#cli.authorize(ustPermissionCodeForTool(tool.id, tool.effect), ctx.http?.authInfo?.token);
          if (tool.effect !== "read") {
            const operation = tool.effect === "destructive"
              ? tool.id + "（不可逆/破坏性操作）"
              : tool.effect === "admin"
                ? tool.id + "（UST 管理操作）"
                : tool.id + "（写操作）";
            const confirmation = requireWriteConfirmation(ctx, operation, input);
            if (confirmation !== true) return confirmation;
          }
          const output = await this.#cli.callAfterAuthorization(tool.id, input);
          return result(tool.effect === "read" ? formatUstResourceDiscoveryResult(output) : output);
        } catch (error) {
          return failure(error);
        }
      });
    }
  }
}
