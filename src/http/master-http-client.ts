import { createHash } from "node:crypto";
import type { MasterRegistry } from "../registry/master-registry.js";
import type { AuthManager } from "../auth/auth-manager.js";

export type MasterHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type MasterHttpRequest = Readonly<{
  method: MasterHttpMethod;
  /** 已完成 Path 参数替换的相对路径；不得包含查询串或主机名。 */
  path: string;
  query?: Readonly<Record<string, string | number | boolean | readonly (string | number | boolean)[] | undefined>>;
  /** OpenAPI Header 参数；认证及安全请求头由客户端独占管理。 */
  headers?: Readonly<Record<string, string>>;
  /** 仅允许 application/json 或 application/*+json。 */
  contentType?: string;
  /** 仅允许 JSON 请求体。 */
  body?: unknown;
}>;

export type MasterHttpResponse = Readonly<{
  status: number;
  headers: Readonly<Record<string, string>>;
  body: unknown;
}>;

// Master may wait for S-UI API v2 (15s per request) plus refresh/synchronization steps.
const REQUEST_TIMEOUT_MS = 70_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const FORBIDDEN_PATH_SEGMENTS = new Set([".", ".."]);
export type McpOAuthConfig = Readonly<{ issuer: string; clientId: string; clientSecret: string; resourceUrl: string }>;
type DelegatedToken = Readonly<{ accessToken: string; expiresAt: number }>;

function oauthBasicAuth(clientId: string, clientSecret: string): string {
  const formEncode = (value: string) => new URLSearchParams({ value }).toString().slice("value=".length);
  return "Basic " + Buffer.from(formEncode(clientId) + ":" + formEncode(clientSecret)).toString("base64");
}

export class MasterHttpClient {
  readonly #registry: MasterRegistry;
  readonly #auth: AuthManager;
  readonly #fetch: typeof fetch;
  readonly #oauthConfig: McpOAuthConfig | undefined;
  readonly #delegatedTokens = new Map<string, DelegatedToken>();

  constructor(registry: MasterRegistry, auth: AuthManager, fetcher: typeof fetch = fetch, oauthConfig?: McpOAuthConfig) {
    this.#registry = registry;
    this.#auth = auth;
    this.#fetch = fetcher;
    this.#oauthConfig = oauthConfig;
  }

  async request(masterId: string, request: MasterHttpRequest, subjectToken?: string): Promise<MasterHttpResponse> {
    const master = this.#registry.get(masterId);
    if (!master) throw new Error("Master 不存在或未启用");

    const url = this.#buildUrl(master.baseUrl, request.path, request.query);
    const body = request.body === undefined ? undefined : JSON.stringify(request.body);
    const contentType = request.contentType ?? "application/json";
    if (body !== undefined && !/^application\/(?:json|[a-z0-9.+-]+\+json)$/i.test(contentType)) {
      throw new Error("Master 请求体仅支持 JSON 媒体类型");
    }
    if (request.method === "GET" && body !== undefined) {
      throw new Error("GET 请求不允许携带 JSON 请求体");
    }
    if (body !== undefined && Buffer.byteLength(body, "utf8") > MAX_RESPONSE_BYTES) {
      throw new Error("Master 请求体超过大小限制");
    }

    if (subjectToken !== undefined) {
      // Remote HTTP requests use only a token exchanged from this caller's verified token.
      // Never fall back to the process-wide STDIO credential.
      const delegatedToken = await this.#getDelegatedToken(subjectToken);
      return this.#send(url, request.method, body, delegatedToken, request.headers, contentType);
    }

    const token = await this.#auth.getAccessToken(masterId);
    let response = await this.#send(url, request.method, body, token, request.headers, contentType);
    if (response.status === 401) {
      const recoveredToken = await this.#auth.recoverAfterUnauthorized(masterId, token);
      response = await this.#send(url, request.method, body, recoveredToken, request.headers, contentType);
    }
    return response;
  }

  async #getDelegatedToken(subjectToken: string): Promise<string> {
    const oauth = this.#oauthConfig;
    if (!oauth?.issuer || !oauth.clientId || !oauth.clientSecret) {
      throw new Error("远程 OAuth 配置尚未从总控同步；本次操作未执行。");
    }
    const issuer = oauth.issuer.trim();
    const clientId = oauth.clientId.trim();
    const clientSecret = oauth.clientSecret;
    const key = createHash("sha256").update(issuer).update("\0").update(subjectToken).digest("hex");
    const cached = this.#delegatedTokens.get(key);
    if (cached && cached.expiresAt > Date.now() + 30_000) return cached.accessToken;

    const issuerBase = issuer.endsWith("/") ? issuer : issuer + "/";
    const tokenUrl = new URL("oauth2/token", issuerBase);
    const form = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: subjectToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      audience: "sui-master-api",
      scope: "sui-master-api"
    });
    let response: Response;
    try {
      response = await this.#fetch(tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          Authorization: oauthBasicAuth(clientId, clientSecret)
        },
        body: form.toString(),
        redirect: "error",
        signal: AbortSignal.timeout(15_000)
      });
    } catch {
      throw new Error("Master OAuth Token Exchange 网络请求失败或超时；本次操作未执行。");
    }
    const raw = await this.#readLimitedBody(response);
    if (!response.ok) throw new Error("Master OAuth Token Exchange 被拒绝（HTTP " + response.status + "）；本次操作未执行。");
    let data: unknown;
    try { data = JSON.parse(raw) as unknown; }
    catch { throw new Error("Master OAuth Token Exchange 响应不是有效 JSON；本次操作未执行。"); }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new Error("Master OAuth Token Exchange 响应结构无效；本次操作未执行。");
    }
    const result = data as { access_token?: unknown; expires_in?: unknown };
    if (typeof result.access_token !== "string" || !result.access_token
      || typeof result.expires_in !== "number" || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
      throw new Error("Master OAuth Token Exchange 未返回有效的委托访问令牌；本次操作未执行。");
    }
    const expiresAt = Date.now() + result.expires_in * 1000;
    this.#delegatedTokens.set(key, { accessToken: result.access_token, expiresAt });
    if (this.#delegatedTokens.size > 1000) {
      for (const [cacheKey, value] of this.#delegatedTokens) {
        if (value.expiresAt <= Date.now()) this.#delegatedTokens.delete(cacheKey);
      }
      while (this.#delegatedTokens.size > 1000) {
        const oldest = this.#delegatedTokens.keys().next().value;
        if (oldest === undefined) break;
        this.#delegatedTokens.delete(oldest);
      }
    }
    return result.access_token;
  }

  #buildUrl(
    baseUrl: string,
    requestPath: string,
    query?: MasterHttpRequest["query"]
  ): URL {
    const pathSegments = requestPath.split("/");
    const hasTraversal = pathSegments.some((segment) => {
      let decoded = segment;
      // 最多解码四轮，阻止 %2e、%252e 等多层编码绕过路径段检查。
      for (let depth = 0; depth < 4; depth += 1) {
        let next: string;
        try { next = decodeURIComponent(decoded); } catch { return true; }
        decoded = next;
        if (FORBIDDEN_PATH_SEGMENTS.has(decoded) || decoded.includes("/") || decoded.includes("\\")) {
          return true;
        }
        if (!decoded.includes("%")) return false;
      }
      // 仍含百分号说明可能存在更深层编码；不接受不透明的路径编码。
      return decoded.includes("%");
    });
    if (!requestPath.startsWith("/") || requestPath.startsWith("//")
      || /[?#\\]/.test(requestPath) || hasTraversal) {
      throw new Error("Master API 路径无效");
    }

    const base = new URL(baseUrl);
    const basePath = base.pathname.endsWith("/") ? base.pathname : base.pathname + "/";
    const url = new URL(requestPath.slice(1), base.origin + basePath);
    if (url.origin !== base.origin || url.username || url.password || url.hash) {
      throw new Error("Master API 请求目标无效");
    }

    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (key.length === 0 || key.length > 256 || /[\u0000-\u001f]/.test(key)) {
          throw new Error("Master API 查询参数名称无效");
        }
        if (value === undefined) continue;
        const values = typeof value === "string" || typeof value === "number" || typeof value === "boolean"
          ? [value]
          : value;
        for (const item of values) {
          url.searchParams.append(key, String(item));
        }
      }
    }

    return url;
  }

  async #send(
    url: URL,
    method: MasterHttpMethod,
    body: string | undefined,
    token: string,
    customHeaders: Readonly<Record<string, string>> = {},
    contentType = "application/json"
  ): Promise<MasterHttpResponse> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: "Bearer " + token
    };
    for (const [name, value] of Object.entries(customHeaders)) {
      if (!/^[!#$%&\x27*+.^_`|~0-9A-Za-z-]+$/.test(name)
        || /^(authorization|proxy-authorization|cookie|set-cookie|host|content-type|accept|content-length|connection|transfer-encoding|te|upgrade|keep-alive|proxy-connection|trailer|origin|referer|forwarded|x-forwarded-.+|x-real-ip|sec-.+)$/i.test(name)
        || value.length > 8192 || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new Error("Master API 自定义请求头无效或包含受保护字段");
      }
      headers[name] = value;
    }
    if (body !== undefined) headers["Content-Type"] = contentType;

    let response: Response;
    try {
      response = await this.#fetch(url, {
        method,
        headers,
        ...(method === "GET" || body === undefined ? {} : { body }),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch {
      throw new Error("Master API 网络请求失败或超时");
    }

    const responseBody = await this.#readLimitedBody(response);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() === "content-type" || key.toLowerCase() === "retry-after") {
        responseHeaders[key.toLowerCase()] = value;
      }
    });

    return Object.freeze({
      status: response.status,
      headers: Object.freeze(responseHeaders),
      body: this.#parseBody(responseBody, response.headers.get("content-type"))
    });
  }

  async #readLimitedBody(response: Response): Promise<string> {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new Error("Master API 响应超过大小限制");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }

  #parseBody(body: string, contentType: string | null): unknown {
    if (body.length === 0) return null;
    if (contentType?.toLowerCase().includes("json")) {
      try {
        return JSON.parse(body) as unknown;
      } catch {
        return { parseError: "Master 返回了无效 JSON" };
      }
    }
    return body;
  }
}
