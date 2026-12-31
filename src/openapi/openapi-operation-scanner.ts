import type { OpenApiDocument } from "./openapi-document-loader.js";

export type OperationMethod = "get" | "post" | "put" | "patch" | "delete";

export type OperationStatus = "eligible" | "excluded" | "skipped" | "unsupported";

export type ScannedOperation = Readonly<{
  identity: string;
  path: string;
  method: OperationMethod;
  operationId?: string;
  summary?: string;
  description?: string;
  tags: readonly string[];
  status: OperationStatus;
  reason?: string;
  operation: Readonly<Record<string, unknown>>;
}>;

const METHODS = new Set<OperationMethod>(["get", "post", "put", "patch", "delete"]);
const EXCLUDED_EXACT_PATHS = new Set([
  "/api/health",
  "/api/payment/notify",
  "/api/payment/return",
  // MasterConfig 包含 brokerKey、JWT 密钥、数据库密码和邮件授权码，不得暴露给模型。
  "/api/system-config/get",
  // MCP 启动时由本机进程通过管理员凭证内部读取；绝不能注册成可被模型调用的工具，
  // 否则 MCP OAuth clientSecret 会进入模型上下文。
  "/api/ai-platform/mcp-credentials"
]);
const SKIPPED_OPERATION_IDS = new Map([
  ["assignUserRoles", "Master 已明确标注该接口尚未实现，不注册为可执行 Tool"],
  ["createNode", "Master 已明确标注该接口尚未实现，不注册为可执行 Tool"]
]);
const EXCLUDED_PREFIXES = [
  "/api/auth",
  "/api/admin-user/profile",
  "/api/menu",
  "/api/dict",
  "/api/dict-item",
  "/api/payment-config",
  "/actuator",
  "/swagger-ui",
  "/v3/api-docs"
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function getExclusionReason(path: string): string | undefined {
  if (EXCLUDED_EXACT_PATHS.has(path)) return "认证回调、健康检查或暂不接入的支付回调接口";
  if (path === "/api/admin-user/profile" || path.startsWith("/api/admin-user/profile/")) {
    return "管理员个人中心接口，不作为 AI 业务工具";
  }
  if (!path.startsWith("/api/")) return "非业务 API 路径";
  if (EXCLUDED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix + "/"))) {
    return "认证生命周期、页面/字典管理或内部运维接口";
  }
  return undefined;
}

export class OpenApiOperationScanner {
  scan(document: OpenApiDocument): readonly ScannedOperation[] {
    const discovered: Array<Omit<ScannedOperation, "status" | "reason">> = [];

    for (const [path, pathItemValue] of Object.entries(document.paths)) {
      if (!isRecord(pathItemValue)) continue;

      for (const [methodName, operationValue] of Object.entries(pathItemValue)) {
        const method = methodName.toLowerCase() as OperationMethod;
        if (!METHODS.has(method) || !isRecord(operationValue)) continue;

        const operationId = optionalString(operationValue.operationId);
        const tags = Array.isArray(operationValue.tags)
          ? operationValue.tags.filter((tag): tag is string => typeof tag === "string")
          : [];

        const summary = optionalString(operationValue.summary);
        const description = optionalString(operationValue.description);
        discovered.push({
          identity: method.toUpperCase() + " " + path,
          path,
          method,
          ...(operationId === undefined ? {} : { operationId }),
          ...(summary === undefined ? {} : { summary }),
          ...(description === undefined ? {} : { description }),
          tags: Object.freeze(tags),
          operation: Object.freeze(operationValue)
        });
      }
    }

    const operationIdCounts = new Map<string, number>();
    for (const item of discovered) {
      if (item.operationId && !getExclusionReason(item.path)) {
        operationIdCounts.set(item.operationId, (operationIdCounts.get(item.operationId) ?? 0) + 1);
      }
    }

    const results = discovered.map((item): ScannedOperation => {
      const exclusion = getExclusionReason(item.path);
      if (exclusion) {
        return Object.freeze({ ...item, status: "excluded", reason: exclusion });
      }

      const knownSkipReason = item.operationId
        ? SKIPPED_OPERATION_IDS.get(item.operationId)
        : undefined;
      if (knownSkipReason) {
        return Object.freeze({
          ...item,
          status: "skipped",
          reason: knownSkipReason
        });
      }

      const duplicateOperationId = item.operationId !== undefined
        && (operationIdCounts.get(item.operationId) ?? 0) > 1;
      if (!item.operationId || duplicateOperationId) {
        let hash = 2166136261;
        for (const character of item.identity) {
          hash ^= character.charCodeAt(0);
          hash = Math.imul(hash, 16777619);
        }
        const generatedOperationId = "auto_" + item.method + "_" + (hash >>> 0).toString(16).padStart(8, "0");
        return Object.freeze({
          ...item,
          operationId: generatedOperationId,
          status: "eligible",
          reason: !item.operationId
            ? "OpenAPI 未提供 operationId，已根据 HTTP 方法和路径生成稳定 ID"
            : "OpenAPI operationId 重复，已根据 HTTP 方法和路径生成独立 ID"
        });
      }

      return Object.freeze({ ...item, status: "eligible" });
    });

    return Object.freeze(results);
  }
}
