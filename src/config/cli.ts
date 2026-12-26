import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { getDefaultConfigPath, initializeConfigFile, loadMasterRegistryConfig } from "./master-config.js";

function output(value: unknown, json: boolean): void {
  if (typeof value === "string") process.stdout.write(value + "\n");
  else process.stdout.write(JSON.stringify(value, null, 2) + "\n");
  void json;
}
function parseValue(value: string): unknown {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  try { return JSON.parse(value) as unknown; } catch { return value; }
}
function setPath(target: Record<string, unknown>, dottedPath: string, value: unknown): void {
  const parts = dottedPath.split(".");
  if (parts.some((part) => !/^[A-Za-z][A-Za-z0-9]*$/.test(part))) throw new Error("配置键路径无效。");
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (next === undefined) {
      current[part] = {};
      current = current[part] as Record<string, unknown>;
      continue;
    }
    if (typeof next !== "object" || next === null || Array.isArray(next)) throw new Error("配置路径不是对象：" + part);
    current = next as Record<string, unknown>;
  }
  current[parts[parts.length - 1]!] = value;
}

export async function runManagementCommand(args: readonly string[], configPath: string): Promise<boolean> {
  const command = args[0];
  const json = args.includes("--json");
  if (command === "--help" || command === "-h" || command === "help") {
    output("sui-mcp <init|start|info|doctor|config|credentials|version>\n  init                         初始化配置文件（不会覆盖已有文件）\n  config show [--json]         查看当前配置\n  config set <key> <value>     修改配置并在写入前校验\n  info [--json]                查看运行配置摘要\n  doctor [--json]              检查配置文件和 Master 绑定\n  credentials set <master-id>  安全录入管理员凭证\n  --config <path>              指定配置文件路径", json);
    return true;
  }
  if (!command) return false;
  if (command === "init") {
    await initializeConfigFile(configPath);
    output({ status: "initialized", configPath }, json);
    return true;
  }
  if (command === "version" || command === "--version" || command === "-v") {
    output({ name: "sui-mcp", version: "0.3.0" }, json);
    return true;
  }
  if (command === "info") {
    const config = await loadMasterRegistryConfig(configPath);
    output({
      name: "sui-mcp", version: "0.3.0", configPath,
      transport: config.runtime.transport,
      enabledMasters: config.masters.filter((item) => item.enabled).map(({ id, name, baseUrl }) => ({ id, name, baseUrl })),
      http: config.runtime.http,
      ustBinaryConfigured: Boolean(config.runtime.ust.binaryPath),
      ustConfigPathConfigured: Boolean(config.runtime.ust.configPath)
    }, json);
    return true;
  }
  if (command === "doctor") {
    const config = await loadMasterRegistryConfig(configPath);
    output({
      status: "ok", configPath, configValid: true,
      enabledMasterCount: config.masters.filter((item) => item.enabled).length,
      transport: config.runtime.transport,
      warnings: config.masters.some((item) => item.enabled) ? [] : ["尚未启用任何 Master。"]
    }, json);
    return true;
  }
  if (command === "config") {
    const action = args[1];
    if (action === "show") {
      const config = await loadMasterRegistryConfig(configPath);
      output({ configPath, ...config }, json);
      return true;
    }
    if (action === "set") {
      const key = args[2];
      const rawValue = args[3];
      if (!key || rawValue === undefined) throw new Error("用法：sui-mcp config set <配置键> <值>");
      const original = await readFile(configPath, "utf8");
      const parsed = JSON.parse(original) as Record<string, unknown>;
      setPath(parsed, key, parseValue(rawValue));
      const temporary = configPath + ".tmp-" + process.pid;
      await writeFile(temporary, JSON.stringify(parsed, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      try {
        await loadMasterRegistryConfig(temporary);
        await rename(temporary, configPath);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
      output({ status: "updated", key, configPath }, json);
      return true;
    }
    throw new Error("用法：sui-mcp config <show|set>");
  }
  return false;
}

export function resolveCliArguments(argv: readonly string[]): { args: string[]; configPath: string } {
  const args = [...argv];
  let explicitPath: string | undefined;
  const index = args.indexOf("--config");
  if (index >= 0) {
    explicitPath = args[index + 1];
    if (!explicitPath) throw new Error("--config 后必须提供配置文件路径。");
    args.splice(index, 2);
  }
  return { args, configPath: path.resolve(getDefaultConfigPath(explicitPath)) };
}
