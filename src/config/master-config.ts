import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

const MasterIdSchema = z.string().min(1).max(48).regex(
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/,
  "Master ID 只能包含小写字母、数字和连字符"
);

const MasterConfigSchema = z.object({
  id: MasterIdSchema,
  name: z.string().trim().min(1).max(100),
  baseUrl: z.string().url().max(2048),
  enabled: z.boolean().default(true),
  credentialRef: z.string().trim().min(1).max(200),
  openApiPath: z.string().startsWith("/").max(512).refine(
    (value) => !value.startsWith("//") && !/[?#\\]/.test(value)
      && !value.split("/").some((segment) => segment === "." || segment === ".."),
    "OpenAPI 路径不能包含外部主机、查询、片段或路径回退"
  ).default("/v3/api-docs")
}).strict().superRefine((master, context) => {
  const url = new URL(master.baseUrl);
  const isLoopback = url.hostname === "localhost"
    || url.hostname === "127.0.0.1"
    || url.hostname === "[::1]";

  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    context.addIssue({
      code: "custom",
      path: ["baseUrl"],
      message: "远程 Master 必须使用 HTTPS；HTTP 仅允许 localhost 回环地址"
    });
  }
  if (url.username || url.password || url.search || url.hash) {
    context.addIssue({
      code: "custom",
      path: ["baseUrl"],
      message: "baseUrl 不得包含账号、密码、查询参数或片段"
    });
  }

  if (master.credentialRef.startsWith("keyring:")
    && master.credentialRef !== "keyring:master/" + master.id) {
    context.addIssue({
      code: "custom",
      path: ["credentialRef"],
      message: "每个 Master 必须使用独立引用 keyring:master/<master-id>"
    });
  } else if (master.credentialRef.startsWith("env:")
    && !/^env:[A-Z_][A-Z0-9_]*$/.test(master.credentialRef)) {
    context.addIssue({
      code: "custom",
      path: ["credentialRef"],
      message: "环境变量凭证引用必须使用 env:UPPER_SNAKE_CASE 格式"
    });
  } else if (!master.credentialRef.startsWith("keyring:")
    && !master.credentialRef.startsWith("env:")) {
    context.addIssue({
      code: "custom",
      path: ["credentialRef"],
      message: "凭证引用仅支持 keyring: 或 env: 类型"
    });
  }
});

const MasterRegistryConfigSchema = z.object({
  schemaVersion: z.literal(1),
  masters: z.array(MasterConfigSchema).max(100)
}).strict();

export type MasterConfig = Readonly<z.infer<typeof MasterConfigSchema>>;
export type MasterRegistryConfig = Readonly<{
  schemaVersion: 1;
  masters: readonly MasterConfig[];
}>;

export function getDefaultConfigPath(): string {
  if (process.env.SUI_MCP_CONFIG) {
    return path.resolve(process.env.SUI_MCP_CONFIG);
  }

  if (process.platform === "win32" && process.env.APPDATA) {
    return path.join(process.env.APPDATA, "sui-mcp", "masters.json");
  }

  const configHome = process.env.XDG_CONFIG_HOME
    ? path.resolve(process.env.XDG_CONFIG_HOME)
    : path.join(homedir(), ".config");

  return path.join(configHome, "sui-mcp", "masters.json");
}

export async function loadMasterRegistryConfig(
  configPath = getDefaultConfigPath()
): Promise<MasterRegistryConfig> {
  const fileInfo = await stat(configPath);

  if (process.platform !== "win32" && (fileInfo.mode & 0o077) !== 0) {
    throw new Error(
      `配置文件权限过于宽松，请将其权限设置为仅当前用户可读写：${configPath}`
    );
  }

  const raw = await readFile(configPath, "utf8");
  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new Error(`Master 配置文件不是有效的 JSON：${configPath}`);
  }

  const result = MasterRegistryConfigSchema.safeParse(parsedJson);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Master 配置校验失败：${details}`);
  }

  const seen = new Set<string>();
  for (const master of result.data.masters) {
    if (seen.has(master.id)) {
      throw new Error(`Master ID 重复：${master.id}`);
    }
    seen.add(master.id);
  }

  return Object.freeze({
    schemaVersion: 1,
    masters: Object.freeze(result.data.masters.map((master) =>
      Object.freeze({ ...master, baseUrl: new URL(master.baseUrl).toString().replace(/\/+$/, "") })
    ))
  });
}
