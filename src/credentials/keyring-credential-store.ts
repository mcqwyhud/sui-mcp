import { Entry } from "@napi-rs/keyring";
import { EnvironmentCredentialProvider } from "./credential-provider.js";
import type {
  CredentialStore,
  MasterCredential,
  MasterPasswordCredential
} from "./credential-provider.js";

const SERVICE_NAME = "sui-mcp";

function keyringError(error: unknown): Error {
  const code = typeof error === "object" && error !== null && "code" in error
    && typeof error.code === "string" ? error.code : undefined;
  const messages: Record<string, string> = {
    NoStorageAccess: "操作系统凭证库已锁定或拒绝访问，请先解锁当前用户的系统密钥库。",
    PlatformFailure: "操作系统凭证库服务不可用；Linux 请检查当前会话的 Secret Service/D-Bus。",
    TooLong: "管理员凭证超过当前系统密钥库允许的长度。",
    BadEncoding: "系统密钥库中的凭证不是有效文本。",
    BadDataFormat: "系统密钥库中的凭证数据格式无效。",
    BadStoreFormat: "系统密钥库存储格式无效。",
    NotSupportedByStore: "当前系统密钥库不支持所需的凭证操作。",
    GenericFailure: "访问操作系统凭证库失败。"
  };
  return new Error(code && messages[code] ? messages[code] : "访问操作系统凭证库失败。");
}

function getAccount(reference: string): string {
  if (!reference.startsWith("keyring:")) {
    throw new Error("系统密钥库只支持 keyring: 凭证引用");
  }
  const account = reference.slice("keyring:".length);
  if (!/^master\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(account)) {
    throw new Error("Master 系统密钥库引用格式无效");
  }
  return account;
}

function createEntry(reference: string): Entry {
  const account = getAccount(reference);
  try {
    if (process.platform === "linux") {
      return new Entry(SERVICE_NAME, account, {
        linux: { store: "secret-service" }
      });
    }
    return new Entry(SERVICE_NAME, account);
  } catch (error) {
    throw keyringError(error);
  }
}

/**
 * 使用操作系统原生凭证库保存每个 Master 的管理员用户名/密码。
 * Linux 强制使用 Secret Service，禁止静默回退到重启后会丢失的 keyutils。
 */
export class KeyringCredentialStore implements CredentialStore {
  async get(reference: string): Promise<MasterCredential | undefined> {
    if (!reference.startsWith("keyring:")) return undefined;
    let raw: string | null;
    try {
      raw = createEntry(reference).getPassword();
    } catch (error) {
      throw keyringError(error);
    }
    if (!raw) return undefined;

    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error("系统密钥库中的 Master 凭证格式无效");
    }

    if (typeof value !== "object" || value === null
      || !("username" in value) || !("password" in value)
      || typeof value.username !== "string" || typeof value.password !== "string"
      || value.username.length === 0 || value.password.length === 0) {
      throw new Error("系统密钥库中的 Master 凭证结构无效");
    }

    return Object.freeze({
      kind: "password",
      username: value.username,
      password: value.password
    });
  }

  async set(reference: string, credential: MasterPasswordCredential): Promise<void> {
    if (!credential.username || !credential.password) {
      throw new Error("管理员用户名和密码不能为空");
    }
    try {
      createEntry(reference).setPassword(JSON.stringify({
        username: credential.username,
        password: credential.password
      }));
    } catch (error) {
      throw keyringError(error);
    }
  }

  async delete(reference: string): Promise<void> {
    try {
      createEntry(reference).deletePassword();
    } catch (error) {
      throw keyringError(error);
    }
  }
}

export class SystemCredentialStore implements CredentialStore {
  readonly #keyring: KeyringCredentialStore;
  readonly #environment: EnvironmentCredentialProvider;

  constructor(
    keyring = new KeyringCredentialStore(),
    environment = new EnvironmentCredentialProvider()
  ) {
    this.#keyring = keyring;
    this.#environment = environment;
  }

  get(reference: string): Promise<MasterCredential | undefined> {
    if (reference.startsWith("env:")) return this.#environment.get(reference);
    return this.#keyring.get(reference);
  }

  set(reference: string, credential: MasterPasswordCredential): Promise<void> {
    return this.#keyring.set(reference, credential);
  }

  delete(reference: string): Promise<void> {
    return this.#keyring.delete(reference);
  }
}
