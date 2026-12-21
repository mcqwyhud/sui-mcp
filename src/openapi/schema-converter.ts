import { z } from "zod";

type JsonObject = Record<string, unknown>;

export class UnsupportedOpenApiSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedOpenApiSchemaError";
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapePointerSegment(value: string): string {
  return value.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function resolveOpenApiLocalReference(document: JsonObject, reference: string): unknown {
  if (!reference.startsWith("#/")) {
    throw new UnsupportedOpenApiSchemaError(
      `暂不支持 OpenAPI 外部引用：${reference}`
    );
  }

  let current: unknown = document;
  for (const rawSegment of reference.slice(2).split("/")) {
    const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(current) || !(segment in current)) {
      throw new UnsupportedOpenApiSchemaError(
        `OpenAPI 引用不存在：${reference}`
      );
    }
    current = current[segment];
  }
  return current;
}

function applyNullable(schema: z.ZodType, definition: JsonObject): z.ZodType {
  return definition.nullable === true ? schema.nullable() : schema;
}

function applyStringConstraints(schema: z.ZodString, definition: JsonObject): z.ZodType {
  let result = schema;
  if (typeof definition.minLength === "number") result = result.min(definition.minLength);
  if (typeof definition.maxLength === "number") result = result.max(definition.maxLength);
  if (typeof definition.pattern === "string") {
    try {
      result = result.regex(new RegExp(definition.pattern));
    } catch {
      throw new UnsupportedOpenApiSchemaError("字符串 pattern 不是有效的正则表达式");
    }
  }

  switch (definition.format) {
    case "email": result = result.email(); break;
    case "uri":
    case "url": result = result.url(); break;
    case "uuid": result = result.uuid(); break;
    case "date-time": result = result.datetime({ offset: true }); break;
    case undefined:
    case "date":
    case "time":
    case "hostname":
    case "ipv4":
    case "ipv6":
    case "byte":
    case "binary":
    case "password":
      break;
    default:
      // 未知 format 不擅自施加错误约束，基础字符串类型仍可安全表达。
      break;
  }
  return result;
}

function applyNumberConstraints(schema: z.ZodNumber, definition: JsonObject): z.ZodType {
  let result = schema;
  if (typeof definition.exclusiveMinimum === "number") {
    result = result.gt(definition.exclusiveMinimum);
  } else if (definition.exclusiveMinimum === true && typeof definition.minimum === "number") {
    // OpenAPI 3.0 / JSON Schema Draft 4 boolean exclusiveMinimum.
    result = result.gt(definition.minimum);
  } else if (typeof definition.minimum === "number") {
    result = result.min(definition.minimum);
  }
  if (typeof definition.exclusiveMaximum === "number") {
    result = result.lt(definition.exclusiveMaximum);
  } else if (definition.exclusiveMaximum === true && typeof definition.maximum === "number") {
    result = result.lt(definition.maximum);
  } else if (typeof definition.maximum === "number") {
    result = result.max(definition.maximum);
  }
  if (typeof definition.multipleOf === "number" && definition.multipleOf > 0) {
    result = result.multipleOf(definition.multipleOf);
  }
  return result;
}

function literalUnion(values: unknown[]): z.ZodType {
  if (values.length === 0) {
    throw new UnsupportedOpenApiSchemaError("enum 不能为空");
  }
  const variants = values.map((value) => z.literal(value as string | number | boolean | null));
  if (variants.length === 1) return variants[0]!;
  return z.union(variants as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]);
}

/**
 * 将 OpenAPI 3.x Schema 转换为 Zod 输入校验器。
 * 仅支持本地 JSON Pointer 引用；递归引用和无法安全表达的结构会显式失败，
 * 由上层将对应 operation 标记为 unsupported，而不是生成过宽的输入类型。
 */
export function convertOpenApiSchema(
  schema: unknown,
  document: JsonObject
): z.ZodType {
  return convert(schema, document, new Set<string>(), 0);
}

function convert(
  schema: unknown,
  document: JsonObject,
  referenceStack: Set<string>,
  depth: number
): z.ZodType {
  if (depth > 64) {
    throw new UnsupportedOpenApiSchemaError("Schema 嵌套超过 64 层限制");
  }
  if (!isObject(schema)) {
    throw new UnsupportedOpenApiSchemaError("Schema 必须是 JSON 对象");
  }

  if (typeof schema.$ref === "string") {
    const reference = schema.$ref;
    if (referenceStack.has(reference)) {
      throw new UnsupportedOpenApiSchemaError(`检测到循环 Schema 引用：${reference}`);
    }
    // OpenAPI 3.1 / JSON Schema 允许 $ref 与断言关键字并存。
    // 当前转换器不合并 $ref siblings；若忽略它们会放宽输入约束，因此只允许纯注释字段。
    const annotationKeys = new Set([
      "$ref", "title", "description", "default", "example", "examples",
      "deprecated", "readOnly", "writeOnly", "xml"
    ]);
    const unsupportedSibling = Object.keys(schema).find((key) =>
      !annotationKeys.has(key) && !key.startsWith("x-")
    );
    if (unsupportedSibling) {
      throw new UnsupportedOpenApiSchemaError(
        "暂不支持带约束兄弟字段的 Schema $ref：" + unsupportedSibling
      );
    }
    const target = resolveOpenApiLocalReference(document, reference);
    const nextStack = new Set(referenceStack);
    nextStack.add(reference);
    return convert(target, document, nextStack, depth + 1);
  }

  const definition = schema;
  const unsupportedKeywords = [
    "const", "not", "if", "then", "else", "dependentSchemas", "dependentRequired",
    "propertyNames", "patternProperties", "contains", "minContains", "maxContains",
    "uniqueItems", "unevaluatedProperties", "unevaluatedItems"
  ];
  const unsupportedKeyword = unsupportedKeywords.find((key) => Object.hasOwn(definition, key));
  if (unsupportedKeyword) {
    throw new UnsupportedOpenApiSchemaError("暂不支持 OpenAPI Schema 关键字：" + unsupportedKeyword);
  }

  if (Array.isArray(definition.enum)) {
    if (!definition.enum.every((value) =>
      value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    )) {
      throw new UnsupportedOpenApiSchemaError("enum 当前仅支持字符串、数字、布尔值或 null");
    }
    const enumSchema = literalUnion(definition.enum);
    if (typeof definition.type === "string" || Array.isArray(definition.type)) {
      const constraints = { ...definition };
      delete constraints.enum;
      const constrainedSchema = convert(constraints, document, referenceStack, depth + 1);
      return z.intersection(enumSchema, constrainedSchema);
    }
    const validationKeys = [
      "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
      "minLength", "maxLength", "pattern", "format", "minItems", "maxItems",
      "minProperties", "maxProperties", "allOf", "anyOf", "oneOf", "not",
      "const", "type"
    ];
    const unsupportedEnumConstraint = validationKeys.find((key) => Object.hasOwn(definition, key));
    if (unsupportedEnumConstraint) {
      throw new UnsupportedOpenApiSchemaError(
        "enum 与约束字段组合尚未支持：" + unsupportedEnumConstraint
      );
    }
    return applyNullable(enumSchema, definition);
  }

  if (Array.isArray(definition.oneOf)) {
    throw new UnsupportedOpenApiSchemaError("oneOf 要求恰好匹配一个分支，当前版本不将其近似为 anyOf");
  }
  if (Array.isArray(definition.anyOf)) {
    const alternatives = definition.anyOf as unknown[];
    if (alternatives.length < 2) {
      throw new UnsupportedOpenApiSchemaError("anyOf 至少需要两个分支");
    }
    const variants = alternatives.map((item) =>
      convert(item, document, referenceStack, depth + 1)
    );
    const union = z.union(variants as [z.ZodType, z.ZodType, ...z.ZodType[]]);
    return applyNullable(union, definition);
  }

  if (Array.isArray(definition.allOf)) {
    const parts = definition.allOf as unknown[];
    if (parts.length === 0) {
      throw new UnsupportedOpenApiSchemaError("allOf 不能为空");
    }
    let combined = convert(parts[0], document, referenceStack, depth + 1);
    for (const part of parts.slice(1)) {
      combined = z.intersection(
        combined,
        convert(part, document, referenceStack, depth + 1)
      );
    }
    return applyNullable(combined, definition);
  }

  const type = definition.type;
  if (Array.isArray(type)) {
    const nonNullTypes = type.filter((item) => item !== "null");
    if (nonNullTypes.length !== 1 || typeof nonNullTypes[0] !== "string") {
      throw new UnsupportedOpenApiSchemaError("type 联合仅支持单一类型加 null");
    }
    return convert({ ...definition, type: nonNullTypes[0], nullable: true }, document, referenceStack, depth + 1);
  }

  if (type === "object" || isObject(definition.properties) || definition.additionalProperties !== undefined) {
    const properties = isObject(definition.properties) ? definition.properties : {};
    const required = new Set(Array.isArray(definition.required)
      ? definition.required.filter((item): item is string => typeof item === "string")
      : []);
    const shape: Record<string, z.ZodType> = {};

    for (const [name, propertySchema] of Object.entries(properties)) {
      const property = convert(propertySchema, document, referenceStack, depth + 1);
      shape[name] = required.has(name) ? property : property.optional();
    }
    for (const name of required) {
      if (!Object.hasOwn(shape, name)) {
        shape[name] = definition.additionalProperties === false
          ? z.never()
          : isObject(definition.additionalProperties)
            ? convert(definition.additionalProperties, document, referenceStack, depth + 1)
            : z.unknown();
      }
    }

    let objectSchema: z.ZodType = z.object(shape);
    if (definition.additionalProperties === false) {
      objectSchema = (objectSchema as z.ZodObject<z.ZodRawShape>).strict();
    } else if (isObject(definition.additionalProperties)) {
      objectSchema = (objectSchema as z.ZodObject<z.ZodRawShape>).catchall(
        convert(definition.additionalProperties, document, referenceStack, depth + 1)
      );
    } else {
      // JSON Schema / OpenAPI 默认 additionalProperties=true；不能静默丢弃调用方字段。
      objectSchema = (objectSchema as z.ZodObject<z.ZodRawShape>).passthrough();
    }

    const minProperties = definition.minProperties;
    const maxProperties = definition.maxProperties;
    if (minProperties !== undefined
      && (typeof minProperties !== "number" || !Number.isInteger(minProperties) || minProperties < 0)) {
      throw new UnsupportedOpenApiSchemaError("minProperties 必须是非负整数");
    }
    if (maxProperties !== undefined
      && (typeof maxProperties !== "number" || !Number.isInteger(maxProperties) || maxProperties < 0)) {
      throw new UnsupportedOpenApiSchemaError("maxProperties 必须是非负整数");
    }
    if (typeof minProperties === "number" || typeof maxProperties === "number") {
      objectSchema = objectSchema.refine((value) => {
        const count = Object.keys(value as Record<string, unknown>).length;
        return (typeof minProperties !== "number" || count >= minProperties)
          && (typeof maxProperties !== "number" || count <= maxProperties);
      }, "对象属性数量不符合 minProperties/maxProperties");
    }
    return applyNullable(objectSchema, definition);
  }

  if (type === "array") {
    if (definition.items === undefined) {
      throw new UnsupportedOpenApiSchemaError("数组 Schema 缺少 items");
    }
    let arraySchema = z.array(convert(definition.items, document, referenceStack, depth + 1));
    if (typeof definition.minItems === "number") arraySchema = arraySchema.min(definition.minItems);
    if (typeof definition.maxItems === "number") arraySchema = arraySchema.max(definition.maxItems);
    return applyNullable(arraySchema, definition);
  }

  if (type === "string") {
    return applyNullable(applyStringConstraints(z.string(), definition), definition);
  }

  if (type === "integer") {
    return applyNullable(applyNumberConstraints(z.number().int(), definition), definition);
  }

  if (type === "number") {
    return applyNullable(applyNumberConstraints(z.number(), definition), definition);
  }

  if (type === "boolean") {
    return applyNullable(z.boolean(), definition);
  }

  if (type === undefined) {
    // 空 Schema 在 JSON Schema 中表示不限制值；显式返回 unknown，而非 any。
    if (Object.keys(definition).length === 0 || definition.description || definition.title) {
      return z.unknown();
    }
  }

  throw new UnsupportedOpenApiSchemaError(
    `暂不支持的 OpenAPI Schema 类型：${String(type)}`
  );
}

/** 将 OpenAPI operation 的参数名安全映射为 Zod 对象字段。 */
export function convertOpenApiParameterObject(
  parameters: readonly unknown[],
  document: JsonObject
): z.ZodObject<z.ZodRawShape> {
  const shape: Record<string, z.ZodType> = {};
  for (const parameter of resolveOpenApiParameters(parameters, document)) {
    if (!isObject(parameter) || typeof parameter.name !== "string") {
      throw new UnsupportedOpenApiSchemaError("Operation 参数缺少有效 name");
    }
    if (parameter.in !== "path" && parameter.in !== "query" && parameter.in !== "header") {
      throw new UnsupportedOpenApiSchemaError(
        `暂不支持的参数位置：${String(parameter.in)}`
      );
    }
    if (!isObject(parameter.schema)) {
      throw new UnsupportedOpenApiSchemaError(`参数缺少 Schema：${parameter.name}`);
    }
    if (parameter.in === "header" && /^(authorization|proxy-authorization|cookie|set-cookie|host|content-type|accept|content-length|connection|transfer-encoding|te|upgrade|keep-alive|proxy-connection|trailer|origin|referer|forwarded|x-forwarded-.+|x-real-ip|sec-.+)$/i.test(parameter.name)) {
      throw new UnsupportedOpenApiSchemaError(`禁止由 Tool 输入控制安全请求头：${parameter.name}`);
    }

    const key = `${String(parameter.in)}.${parameter.name}`;
    let field = convertOpenApiSchema(parameter.schema, document);
    if (parameter.required === true || parameter.in === "path") {
      shape[key] = field;
    } else {
      shape[key] = field.optional();
    }
  }
  return z.object(shape).strict();
}


export type ConvertedOpenApiRequestBody = Readonly<{
  schema: z.ZodType;
  required: boolean;
  mediaType: string;
}>;

/**
 * 解析 operation 的 requestBody。第一阶段只接受 application/json 或
 * application/*+json；multipart、表单和二进制内容必须交由专用执行器处理。
 */
export function convertOpenApiRequestBody(
  requestBody: unknown,
  document: JsonObject
): ConvertedOpenApiRequestBody {
  let definition = requestBody;
  const seen = new Set<string>();

  while (isObject(definition) && typeof definition.$ref === "string") {
    const reference = definition.$ref;
    if (seen.has(reference)) {
      throw new UnsupportedOpenApiSchemaError(`检测到循环 requestBody 引用：${reference}`);
    }
    seen.add(reference);
    definition = resolveOpenApiLocalReference(document, reference);
  }

  if (!isObject(definition)) {
    throw new UnsupportedOpenApiSchemaError("requestBody 必须是对象或有效的本地引用");
  }
  if (!isObject(definition.content)) {
    throw new UnsupportedOpenApiSchemaError("requestBody 缺少 content 媒体类型定义");
  }

  const mediaTypes = Object.keys(definition.content);
  const selectedMediaType = mediaTypes.find((item) => item.toLowerCase() === "application/json")
    ?? mediaTypes.find((item) => /^application\/[a-z0-9.+-]+\+json$/i.test(item));

  if (!selectedMediaType) {
    throw new UnsupportedOpenApiSchemaError(
      `requestBody 不包含受支持的 JSON 媒体类型：${mediaTypes.join(", ") || "无"}`
    );
  }

  const mediaDefinition = definition.content[selectedMediaType];
  if (!isObject(mediaDefinition) || !("schema" in mediaDefinition)) {
    throw new UnsupportedOpenApiSchemaError("JSON requestBody 媒体类型缺少 schema");
  }

  return Object.freeze({
    schema: convertOpenApiSchema(mediaDefinition.schema, document),
    required: definition.required === true,
    mediaType: selectedMediaType
  });
}

/**
 * OpenAPI Parameter Object 可通过 $ref 引用；解析后再转换其 name/in/schema。
 * 参数级 $ref 仅支持本地 JSON Pointer，且循环引用显式拒绝。
 */
export function resolveOpenApiParameters(
  parameters: readonly unknown[],
  document: JsonObject
): readonly JsonObject[] {
  return Object.freeze(parameters.map((parameter) => {
    let current = parameter;
    const seen = new Set<string>();

    while (isObject(current) && typeof current.$ref === "string") {
      const reference = current.$ref;
      if (seen.has(reference)) {
        throw new UnsupportedOpenApiSchemaError(`检测到循环 Parameter 引用：${reference}`);
      }
      seen.add(reference);
      current = resolveOpenApiLocalReference(document, reference);
    }

    if (!isObject(current)) {
      throw new UnsupportedOpenApiSchemaError("Parameter 引用未解析为对象");
    }
    return current;
  }));
}
