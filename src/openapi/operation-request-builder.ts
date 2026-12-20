import type { OpenApiDocument } from "./openapi-document-loader.js";
import type { ScannedOperation } from "./openapi-operation-scanner.js";
import {
  buildOpenApiOperationRequest,
  type OpenApiParameter,
  type OpenApiOperationRequest
} from "./parameter-serializer.js";
import {
  convertOpenApiRequestBody,
  resolveOpenApiParameters
} from "./schema-converter.js";
import { UnsupportedParameterSerializationError } from "./parameter-serializer.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeParameters(
  pathParameters: readonly unknown[],
  operationParameters: readonly unknown[],
  document: OpenApiDocument
): readonly OpenApiParameter[] {
  const merged = new Map<string, OpenApiParameter>();
  for (const parameter of [
    ...resolveOpenApiParameters(pathParameters, document),
    ...resolveOpenApiParameters(operationParameters, document)
  ]) {
    if (!isRecord(parameter) || typeof parameter.name !== "string"
      || typeof parameter.in !== "string") {
      throw new UnsupportedParameterSerializationError("OpenAPI Parameter Object 缺少 name/in");
    }
    merged.set(parameter.in + ":" + parameter.name, parameter);
  }
  return Object.freeze([...merged.values()]);
}

/**
 * 将扫描到的 OpenAPI operation 与已通过 Zod 校验的 Tool 输入映射为
 * MasterHttpClient 可执行的相对路径、查询参数和 JSON 请求体。
 */
export function buildOperationRequest(
  document: OpenApiDocument,
  scanned: ScannedOperation,
  validatedInput: Readonly<Record<string, unknown>>
): OpenApiOperationRequest {
  if (scanned.status !== "eligible") {
    throw new UnsupportedParameterSerializationError(
      "不能执行未纳入工具注册的 operation：" + scanned.identity
    );
  }

  const pathItem = document.paths[scanned.path];
  if (!isRecord(pathItem)) {
    throw new UnsupportedParameterSerializationError("OpenAPI Path Item 不存在或无效");
  }

  const pathParameters = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
  const operationParameters = Array.isArray(scanned.operation.parameters)
    ? scanned.operation.parameters
    : [];
  const parameters = mergeParameters(pathParameters, operationParameters, document);

  const method = scanned.method.toUpperCase() as OpenApiOperationRequest["method"];
  let requestBodyRequired = false;
  let requestContentType: string | undefined;
  const hasRequestBody = scanned.operation.requestBody !== undefined;
  let normalizedInput: Readonly<Record<string, unknown>> = validatedInput;

  if (hasRequestBody) {
    const converted = convertOpenApiRequestBody(scanned.operation.requestBody, document);
    requestBodyRequired = converted.required;
    requestContentType = converted.mediaType;
    const bodyValue = validatedInput.body;
    if (bodyValue === undefined) {
      if (requestBodyRequired) {
        throw new UnsupportedParameterSerializationError("缺少必填 JSON 请求体：body");
      }
    } else {
      const parsed = converted.schema.safeParse(bodyValue);
      if (!parsed.success) {
        throw new UnsupportedParameterSerializationError("JSON 请求体未通过 OpenAPI Schema 校验");
      }
      normalizedInput = Object.freeze({ ...validatedInput, body: parsed.data });
    }
  } else if (Object.hasOwn(validatedInput, "body")) {
    throw new UnsupportedParameterSerializationError("该 operation 未声明 requestBody，不能传入 body");
  }

  const request = buildOpenApiOperationRequest(
    scanned.path,
    method,
    parameters,
    normalizedInput,
    requestBodyRequired,
    requestContentType
  );

  if (!hasRequestBody && request.body !== undefined) {
    throw new UnsupportedParameterSerializationError("该 operation 不接受请求体");
  }

  return request;
}
