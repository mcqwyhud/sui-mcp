import type { MasterHttpMethod } from "../http/master-http-client.js";

export type OpenApiParameter = Readonly<Record<string, unknown>>;
export type ParameterInput = Readonly<Record<string, unknown>>;
export type SerializedParameters = Readonly<{
  path: string;
  query: Readonly<Record<string, string | number | boolean | readonly (string | number | boolean)[]>>;
  headers: Readonly<Record<string, string>>;
}>;

export class UnsupportedParameterSerializationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedParameterSerializationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encode(value: unknown): string {
  if (value === null || value === undefined || typeof value === "object") {
    throw new UnsupportedParameterSerializationError("参数值不能为 null、undefined 或对象");
  }
  return encodeURIComponent(String(value)).replace(/[!\x27()*]/g, (character) =>
    "%" + character.charCodeAt(0).toString(16).toUpperCase()
  );
}

function scalar(value: unknown): string {
  if (value === null || value === undefined || typeof value === "object") {
    throw new UnsupportedParameterSerializationError("参数值类型与标量序列化不匹配");
  }
  return String(value);
}

function pair(name: string, value: string): [string, string] {
  return [name, value];
}

function flattenObject(value: unknown): Array<[string, unknown]> {
  if (!isRecord(value)) {
    throw new UnsupportedParameterSerializationError("对象序列化要求参数值为 JSON 对象");
  }
  return Object.entries(value);
}

function serializePath(parameter: OpenApiParameter, value: unknown): string {
  const name = String(parameter.name);
  const style = typeof parameter.style === "string" ? parameter.style : "simple";
  const explode = parameter.explode === true;

  if (style === "simple") {
    if (Array.isArray(value)) return value.map(encode).join(",");
    if (isRecord(value)) {
      return flattenObject(value).map(([key, item]) =>
        explode ? encode(key) + "=" + encode(item) : encode(key) + "," + encode(item)
      ).join(",");
    }
    return encode(value);
  }

  if (style === "label") {
    if (Array.isArray(value)) return "." + value.map(encode).join(explode ? "." : ",");
    if (isRecord(value)) {
      return "." + flattenObject(value).map(([key, item]) =>
        explode
          ? encode(key) + "=" + encode(item)
          : encode(key) + "," + encode(item)
      ).join(explode ? "." : ",");
    }
    return "." + encode(value);
  }

  if (style === "matrix") {
    if (Array.isArray(value)) {
      return explode
        ? value.map((item) => ";" + encode(name) + "=" + encode(item)).join("")
        : ";" + encode(name) + "=" + value.map(encode).join(",");
    }
    if (isRecord(value)) {
      const entries = flattenObject(value);
      return explode
        ? entries.map(([key, item]) => ";" + encode(key) + "=" + encode(item)).join("")
        : ";" + encode(name) + "=" + entries.flatMap(([key, item]) => [encode(key), encode(item)]).join(",");
    }
    return ";" + encode(name) + "=" + encode(value);
  }

  throw new UnsupportedParameterSerializationError("暂不支持 Path 参数 style：" + style);
}

function queryPairs(parameter: OpenApiParameter, value: unknown): Array<[string, string]> {
  const name = String(parameter.name);
  const style = typeof parameter.style === "string" ? parameter.style : "form";
  const explode = parameter.explode === undefined ? style === "form" : parameter.explode === true;

  if (style === "deepObject") {
    if (!isRecord(value) || !explode) {
      throw new UnsupportedParameterSerializationError("deepObject 仅支持 explode=true 的对象参数");
    }
    return flattenObject(value).map(([key, item]) => pair(name + "[" + key + "]", scalar(item)));
  }

  if (style === "form") {
    if (Array.isArray(value)) {
      return explode
        ? value.map((item) => pair(name, scalar(item)))
        : [pair(name, value.map(scalar).join(","))];
    }
    if (isRecord(value)) {
      const entries = flattenObject(value);
      return explode
        ? entries.map(([key, item]) => pair(key, scalar(item)))
        : [pair(name, entries.flatMap(([key, item]) => [key, scalar(item)]).join(","))];
    }
    return [pair(name, scalar(value))];
  }

  if (style === "spaceDelimited" || style === "pipeDelimited") {
    if (!Array.isArray(value) || explode) {
      throw new UnsupportedParameterSerializationError(style + " 仅支持 explode=false 的数组参数");
    }
    return [pair(name, value.map(scalar).join(style === "spaceDelimited" ? " " : "|"))];
  }

  throw new UnsupportedParameterSerializationError("暂不支持 Query 参数 style：" + style);
}

function serializeHeader(parameter: OpenApiParameter, value: unknown): string {
  const name = String(parameter.name);
  if (/^(authorization|cookie|set-cookie|host|content-type|accept|forwarded|x-forwarded-.+|x-real-ip|sec-.+)$/i.test(name)) {
    throw new UnsupportedParameterSerializationError("禁止覆盖安全请求头：" + name);
  }
  const style = typeof parameter.style === "string" ? parameter.style : "simple";
  if (style !== "simple") {
    throw new UnsupportedParameterSerializationError("暂不支持 Header 参数 style：" + style);
  }
  if (Array.isArray(value)) return value.map(scalar).join(",");
  if (isRecord(value)) {
    return flattenObject(value).flatMap(([key, item]) =>
      parameter.explode === true ? [key + "=" + scalar(item)] : [key, scalar(item)]
    ).join(",");
  }
  return scalar(value);
}

export function serializeOpenApiParameters(
  templatePath: string,
  parameters: readonly OpenApiParameter[],
  input: ParameterInput
): SerializedParameters {
  const pathValues = new Map<string, string>();
  const query: Record<string, string | readonly string[]> = {};
  const headers: Record<string, string> = {};
  const consumed = new Set<string>();

  for (const parameter of parameters) {
    const name = parameter.name;
    const location = parameter.in;
    if (typeof name !== "string" || !["path", "query", "header"].includes(String(location))) {
      throw new UnsupportedParameterSerializationError("OpenAPI 参数缺少有效 name/in");
    }
    if (location === "query" && parameter.allowReserved === true) {
      throw new UnsupportedParameterSerializationError("暂不支持 allowReserved=true 的 Query 参数：" + name);
    }
    const key = String(location) + "." + name;
    consumed.add(key);
    const value = input[key];

    if (value === undefined) {
      if (parameter.required === true || location === "path") {
        throw new UnsupportedParameterSerializationError("缺少必填参数：" + key);
      }
      continue;
    }

    if (location === "path") {
      pathValues.set(name, serializePath(parameter, value));
    } else if (location === "query") {
      for (const [queryName, queryValue] of queryPairs(parameter, value)) {
        const existing = query[queryName];
        if (existing === undefined) {
          query[queryName] = queryValue;
        } else if (typeof existing === "string") {
          query[queryName] = [existing, queryValue];
        } else {
          query[queryName] = [...existing, queryValue];
        }
      }
    } else {
      headers[name] = serializeHeader(parameter, value);
    }
  }

  for (const key of Object.keys(input)) {
    if (!consumed.has(key) && key !== "body") {
      throw new UnsupportedParameterSerializationError("存在未声明的 Tool 输入字段：" + key);
    }
  }

  const path = templatePath.replace(/\{([^{}]+)\}/g, (_match, name: string) => {
    const value = pathValues.get(name);
    if (value === undefined) {
      throw new UnsupportedParameterSerializationError("Path 模板缺少参数：" + name);
    }
    return value;
  });

  if (/[{}]/.test(path)) {
    throw new UnsupportedParameterSerializationError("Path 模板包含未解析的占位符");
  }

  return Object.freeze({
    path,
    query: Object.freeze(query),
    headers: Object.freeze(headers)
  });
}

export type OpenApiOperationRequest = Readonly<{
  method: MasterHttpMethod;
  path: string;
  query: SerializedParameters["query"];
  headers: SerializedParameters["headers"];
  contentType?: string;
  body?: unknown;
}>;

export function buildOpenApiOperationRequest(
  templatePath: string,
  method: MasterHttpMethod,
  parameters: readonly OpenApiParameter[],
  input: ParameterInput,
  requestBodyRequired = false,
  requestContentType?: string
): OpenApiOperationRequest {
  const serialized = serializeOpenApiParameters(templatePath, parameters, input);
  const hasBody = Object.hasOwn(input, "body") && input.body !== undefined;
  if (requestBodyRequired && !hasBody) {
    throw new UnsupportedParameterSerializationError("缺少必填 JSON 请求体：body");
  }
  if (hasBody && method === "GET") {
    throw new UnsupportedParameterSerializationError("GET operation 不允许 JSON 请求体");
  }
  return Object.freeze({
    method,
    path: serialized.path,
    query: serialized.query,
    headers: serialized.headers,
    ...(hasBody ? { body: input.body } : {}),
    ...(hasBody && requestContentType ? { contentType: requestContentType } : {})
  });
}
