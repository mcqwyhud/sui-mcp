import type { MasterRegistry } from "../registry/master-registry.js";
import type { MasterHttpClient } from "../http/master-http-client.js";

export type OpenApiDocument = Readonly<{
  openapi: string;
  info: Readonly<Record<string, unknown>>;
  paths: Readonly<Record<string, unknown>>;
  [key: string]: unknown;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class OpenApiDocumentLoader {
  readonly #registry: MasterRegistry;
  readonly #http: MasterHttpClient;

  constructor(registry: MasterRegistry, http: MasterHttpClient) {
    this.#registry = registry;
    this.#http = http;
  }

  async load(masterId: string): Promise<OpenApiDocument> {
    const master = this.#registry.get(masterId);
    if (!master) throw new Error("Master 不存在或未启用");

    const response = await this.#http.request(masterId, {
      method: "GET",
      path: master.openApiPath
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error("Master OpenAPI 文档获取失败（HTTP " + response.status + "）");
    }

    if (!isRecord(response.body)) {
      throw new Error("Master OpenAPI 文档不是有效的 JSON 对象");
    }

    const version = response.body.openapi;
    if (typeof version !== "string"
      || !(version.startsWith("3.0.") || version.startsWith("3.1."))) {
      throw new Error("暂不支持该 OpenAPI 版本，仅支持 3.0.x 和 3.1.x");
    }

    if (!isRecord(response.body.info) || !isRecord(response.body.paths)) {
      throw new Error("Master OpenAPI 文档缺少有效的 info 或 paths");
    }

    return Object.freeze(response.body as OpenApiDocument);
  }
}
