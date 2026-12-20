import { Entry } from "@napi-rs/keyring";
import { EnvironmentCredentialProvider } from "./credential-provider.js";
import type {
  CredentialStore,
  MasterCredential,
  MasterPasswordCredential
} from "./credential-provider.js";

const SERVICE_NAME = "sui-mcp";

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
  if (process.platform === "linux") {
    return new Entry(SERVICE_NAME, account, {
      linux: { store: "secret-service" }
    });
  }
  return new Entry(SERVICE_NAME, account);
}

/**
 * 使用操作系统原生凭证库保存每个 Master 的管理员用户名/密码。
 * Linux 强制使用 Secret Service，禁止静默回退到重启后会丢失的 keyutils。
 */
export class KeyringCredentialStore implements CredentialStore {
  async get(reference: string): Promise<MasterCredential | undefined> {
    if (!reference.startsWith("keyring:")) return undefined;
    const raw = createEntry(reference).getPassword();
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
    createEntry(reference).setPassword(JSON.stringify({
      username: credential.username,
      password: credential.password
    }));
  }

  async delete(reference: string): Promise<void> {
    createEntry(reference).deletePassword();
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
