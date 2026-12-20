export type MasterPasswordCredential = Readonly<{
  kind: "password";
  username: string;
  password: string;
}>;

export type MasterCredential = MasterPasswordCredential;

/**
 * Secret storage boundary.
 * Implementations must never log credential values. A future OS keychain
 * provider can implement this interface without changing registry consumers.
 */
export interface CredentialProvider {
  get(reference: string): Promise<MasterCredential | undefined>;
}

/** 可写入操作系统密钥库的凭证存储接口；普通环境变量 Provider 不实现此接口。 */
export interface CredentialStore extends CredentialProvider {
  set(reference: string, credential: MasterCredential): Promise<void>;
  delete(reference: string): Promise<void>;
}

export class EnvironmentCredentialProvider implements CredentialProvider {
  async get(reference: string): Promise<MasterCredential | undefined> {
    if (!reference.startsWith("env:")) {
      throw new Error(`当前凭证提供器不支持此引用类型：${reference.split(":")[0] ?? "unknown"}`);
    }

    const variableName = reference.slice(4);
    if (!/^[A-Z_][A-Z0-9_]*$/.test(variableName)) {
      throw new Error("凭证环境变量引用格式无效");
    }

    const raw = process.env[variableName];
    if (!raw) {
      return undefined;
    }

    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(`凭证环境变量 ${variableName} 必须包含 JSON 对象`);
    }

    if (
      typeof value !== "object"
      || value === null
      || !("username" in value)
      || !("password" in value)
      || typeof value.username !== "string"
      || typeof value.password !== "string"
      || value.username.length === 0
      || value.password.length === 0
    ) {
      throw new Error(`凭证环境变量 ${variableName} 的结构无效`);
    }

    return Object.freeze({
      kind: "password",
      username: value.username,
      password: value.password
    });
  }
}
