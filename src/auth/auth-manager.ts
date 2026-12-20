import type { MasterConfig } from "../config/master-config.js";
import type { CredentialProvider, MasterPasswordCredential } from "../credentials/credential-provider.js";
import type { MasterRegistry } from "../registry/master-registry.js";

type TokenSession = Readonly<{
  accessToken: string;
  expiresAt: number;
  refreshAt: number;
}>;

type MasterAuthEnvelope = Readonly<{
  code?: unknown;
  message?: unknown;
  data?: unknown;
}>;

export class CredentialsInvalidError extends Error {
  readonly code = "credentials_invalid";
  readonly masterId: string;
  readonly masterName: string;

  constructor(master: MasterConfig) {
    super("Master「" + master.name + "」拒绝当前管理员凭证，请重新录入");
    this.name = "CredentialsInvalidError";
    this.masterId = master.id;
    this.masterName = master.name;
  }
}

export class CredentialsRequiredError extends Error {
  readonly code = "credentials_required";
  readonly masterId: string;
  readonly masterName: string;

  constructor(master: MasterConfig) {
    super("Master「" + master.name + "」尚未配置管理员凭证");
    this.name = "CredentialsRequiredError";
    this.masterId = master.id;
    this.masterName = master.name;
  }
}

const REFRESH_WINDOW_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * 管理每个 Master 独立的管理员 JWT 会话。
 * Master 登录接口只认证 AdminUser 管理员账号；普通用户登录与 MCP 总控认证无关。
 * Master 当前使用同一个 JWT 作为访问凭证和刷新凭证，不存在独立 Refresh Token。
 */
export class AuthManager {
  readonly #registry: MasterRegistry;
  readonly #credentials: CredentialProvider;
  readonly #fetch: typeof fetch;
  readonly #sessions = new Map<string, TokenSession>();
  readonly #inFlight = new Map<string, Promise<string>>();

  constructor(
    registry: MasterRegistry,
    credentials: CredentialProvider,
    fetcher: typeof fetch = fetch
  ) {
    this.#registry = registry;
    this.#credentials = credentials;
    this.#fetch = fetcher;
  }

  async getAccessToken(masterId: string): Promise<string> {
    const master = this.#requireMaster(masterId);
    return this.#serialize(master.id, async () => {
      const session = this.#sessions.get(master.id);
      if (!session) return this.#login(master);

      const remaining = session.expiresAt - Date.now();
      if (remaining <= 0) {
        this.#sessions.delete(master.id);
        return this.#login(master);
      }

      if (Date.now() >= session.refreshAt) {
        try {
          return await this.#refresh(master, session.accessToken);
        } catch {
          // Master 不接受刷新时重新登录；不向调用方暴露凭证或原始响应体。
          this.#sessions.delete(master.id);
          return this.#login(master);
        }
      }

      return session.accessToken;
    });
  }

  /**
   * 仅在业务 API 明确返回 HTTP 401 后调用；调用方最多重放原请求一次。
   * 403 不应调用此方法。
   */
  async recoverAfterUnauthorized(masterId: string, rejectedToken: string): Promise<string> {
    const master = this.#requireMaster(masterId);
    return this.#serialize(master.id, async () => {
      const current = this.#sessions.get(master.id);
      if (current && current.accessToken !== rejectedToken) {
        return current.accessToken;
      }

      this.#sessions.delete(master.id);
      return this.#login(master);
    });
  }

  invalidate(masterId: string): void {
    this.#sessions.delete(masterId);
  }

  clear(): void {
    this.#sessions.clear();
  }

  #requireMaster(masterId: string): MasterConfig {
    const master = this.#registry.get(masterId);
    if (!master) throw new Error(`Master 不存在或未启用：${masterId}`);
    return master;
  }

  #serialize(masterId: string, operation: () => Promise<string>): Promise<string> {
    const pending = this.#inFlight.get(masterId);
    if (pending) return pending;

    const current = operation().finally(() => {
      if (this.#inFlight.get(masterId) === current) {
        this.#inFlight.delete(masterId);
      }
    });
    this.#inFlight.set(masterId, current);
    return current;
  }

  /**
   * 供本机 credentials set 命令使用：先向 Master 验证管理员凭证并建立内存会话。
   * 调用方必须在该方法成功后才把凭证写入系统密钥库。
   */
  async authenticateWithCredential(
    masterId: string,
    credential: MasterPasswordCredential
  ): Promise<void> {
    const master = this.#requireMaster(masterId);
    await this.#serialize(master.id, () => this.#loginWithCredential(master, credential));
  }

  async #login(master: MasterConfig): Promise<string> {
    const credential = await this.#getPasswordCredential(master);
    return this.#loginWithCredential(master, credential);
  }

  async #loginWithCredential(
    master: MasterConfig,
    credential: MasterPasswordCredential
  ): Promise<string> {
    if (!credential.username || !credential.password) {
      throw new Error("管理员用户名和密码不能为空");
    }
    let envelope: MasterAuthEnvelope;
    try {
      envelope = await this.#request(master, "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ username: credential.username, password: credential.password })
      });
    } catch (error) {
      if (error instanceof Error && (error.message.includes("HTTP 400") || error.message.includes("HTTP 401") || error.message.includes("HTTP 403"))) {
        throw new CredentialsInvalidError(master);
      }
      throw error;
    }
    const token = this.#readToken(envelope, "登录");
    this.#saveSession(master.id, token);
    return token;
  }

  async #refresh(master: MasterConfig, oldToken: string): Promise<string> {
    const envelope = await this.#request(master, "/api/auth/refresh-token", {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Authorization": `Bearer ${oldToken}`
      }
    });
    const token = this.#readToken(envelope, "刷新 Token");
    this.#saveSession(master.id, token);
    return token;
  }

  async #getPasswordCredential(master: MasterConfig): Promise<MasterPasswordCredential> {
    const credential = await this.#credentials.get(master.credentialRef);
    if (!credential || credential.kind !== "password") {
      throw new CredentialsRequiredError(master);
    }
    return credential;
  }

  async #request(master: MasterConfig, endpoint: string, init: RequestInit): Promise<MasterAuthEnvelope> {
    const url = `${master.baseUrl}${endpoint}`;
    let response: Response;
    try {
      response = await this.#fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch {
      throw new Error("Master 认证网络请求失败或超时");
    }

    const body = await this.#readLimitedBody(response);
    if (!response.ok) {
      throw new Error(`Master 认证请求失败（HTTP ${response.status}）`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(`Master 认证接口返回非 JSON 响应（HTTP ${response.status}）`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Master 认证响应结构无效");
    }

    const envelope = parsed as MasterAuthEnvelope;
    if (envelope.code !== 200) {
      if (endpoint === "/api/auth/login"
        && (envelope.code === 400 || envelope.code === 401 || envelope.code === 403)) {
        throw new CredentialsInvalidError(master);
      }
      throw new Error("Master 认证失败（业务 code：" + String(envelope.code) + "）");
    }
    return envelope;
  }

  async #readLimitedBody(response: Response): Promise<string> {
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > 1_048_576) {
      throw new Error("Master 认证响应超过大小限制");
    }
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 1_048_576) {
          await reader.cancel();
          throw new Error("Master 认证响应超过大小限制");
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

  #readToken(envelope: MasterAuthEnvelope, action: string): string {
    if (typeof envelope.data !== "object" || envelope.data === null || Array.isArray(envelope.data)) {
      throw new Error(`Master ${action}响应缺少 data 对象`);
    }
    const token = (envelope.data as Record<string, unknown>).token;
    if (typeof token !== "string" || token.length === 0) {
      throw new Error(`Master ${action}响应缺少有效 token`);
    }
    return token;
  }

  #saveSession(masterId: string, accessToken: string): void {
    const { issuedAt, expiresAt } = this.#readJwtTimes(accessToken);
    const lifetime = expiresAt - issuedAt;
    if (lifetime <= 0) throw new Error("Master 返回的 JWT 有效期无效");
    // Master 只允许在过期前 30 分钟内刷新；短有效期 Token 按生命周期的 20% 提前刷新，避免每次调用都刷新。
    const refreshLead = Math.min(REFRESH_WINDOW_MS, lifetime * 0.2);
    this.#sessions.set(masterId, Object.freeze({
      accessToken,
      expiresAt,
      refreshAt: expiresAt - refreshLead
    }));
  }

  #readJwtTimes(token: string): { issuedAt: number; expiresAt: number } {
    const parts = token.split(".");
    const payloadPart = parts[1];
    if (parts.length !== 3 || !payloadPart) throw new Error("Master 返回的 JWT 格式无效");

    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    } catch {
      throw new Error("Master 返回的 JWT Payload 无法解析");
    }

    if (typeof payload !== "object" || payload === null || !("exp" in payload) || !("iat" in payload)
      || typeof payload.exp !== "number" || !Number.isFinite(payload.exp)
      || typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) {
      throw new Error("Master 返回的 JWT 缺少有效 iat/exp 声明");
    }

    // iat/exp 仅用于客户端刷新调度；Token 的真实性仍由 Master 服务端验证。
    return { issuedAt: payload.iat * 1000, expiresAt: payload.exp * 1000 };
  }
}
