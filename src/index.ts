#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadMasterRegistryConfig } from "./config/master-config.js";
import { MasterRegistry } from "./registry/master-registry.js";
import { AuthManager } from "./auth/auth-manager.js";
import { SystemCredentialStore } from "./credentials/keyring-credential-store.js";
import { runCredentialCommand } from "./credentials/credential-cli.js";
import { MasterHttpClient } from "./http/master-http-client.js";
import { MasterToolCatalog } from "./openapi/master-tool-catalog.js";
import { UstCliClient, UstToolCatalog } from "./ust/ust-tool-catalog.js";

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && error.code === "ENOENT";
}

async function loadRegistry(): Promise<MasterRegistry> {
  try {
    return new MasterRegistry(await loadMasterRegistryConfig());
  } catch (error) {
    if (!isMissingFile(error)) throw error;
    console.error("[sui-mcp] 尚未找到 Master 配置文件。请先配置 masters.json。");
    return new MasterRegistry({ schemaVersion: 1, masters: [] });
  }
}

async function main(): Promise<void> {
  if (await runCredentialCommand(process.argv.slice(2))) return;

  const registry = await loadRegistry();
  const credentials = new SystemCredentialStore();
  const auth = new AuthManager(registry, credentials);
  const http = new MasterHttpClient(registry, auth);
  const masterCatalog = new MasterToolCatalog(registry, http);
  const enabledMasters = registry.listEnabled();
  const configuredUstMasterId = process.env.SUI_MCP_UST_MASTER_ID?.trim();
  const ustMasterId = configuredUstMasterId
    || (enabledMasters.length === 1 ? enabledMasters[0]?.id : undefined);

  const authorizeUst = async (permissionCode: string): Promise<boolean> => {
    if (!ustMasterId) {
      throw new Error("UST 权限校验未配置唯一总控。请设置 SUI_MCP_UST_MASTER_ID；不能自动猜测总控实例。");
    }
    const response = await http.request(ustMasterId, {
      method: "POST",
      path: "/api/auth/check-permission",
      body: { permissionCode }
    });
    if (response.status === 401) {
      throw new Error("总控管理员认证失败，UST 调用已拒绝。");
    }
    if (response.status === 403) return false;
    if (response.status < 200 || response.status >= 300
      || typeof response.body !== "object" || response.body === null || Array.isArray(response.body)) {
      throw new Error("总控权限校验接口返回异常，UST 调用已拒绝。");
    }
    const envelope = response.body as { code?: unknown; data?: unknown };
    if (envelope.code !== 200 || typeof envelope.data !== "object"
      || envelope.data === null || Array.isArray(envelope.data)) {
      throw new Error("总控权限校验响应格式无效，UST 调用已拒绝。");
    }
    const data = envelope.data as { permissionCode?: unknown; allowed?: unknown };
    return data.permissionCode === permissionCode && data.allowed === true;
  };

  const ustCli = new UstCliClient(undefined, undefined, authorizeUst);
  const ustCatalog = new UstToolCatalog(ustCli);

  // Manifest 仅用于发现工具，不构成授权；每次实际调用仍逐工具向总控检查权限。
  // UST 未安装或 Manifest 无效时不影响 Master MCP 工具启动，但不注册任何 UST 动态工具。
  try {
    await ustCatalog.discover();
  } catch (error) {
    console.error("[sui-mcp] UST Manifest 自动发现失败，动态 UST 工具未注册：",
      error instanceof Error ? error.message : "未知错误");
  }

  // Master 工具按 OpenAPI 动态加载；UST 工具独立注册，UST 未安装不影响 SUI Master 工具。
  await masterCatalog.refresh();

  function createServer(): McpServer {
    const server = new McpServer({
      name: "sui-mcp",
      version: "0.2.0"
    });
    masterCatalog.register(server);
    ustCatalog.register(server);
    return server;
  }

  void serveStdio(createServer, {
    onerror: (error) => console.error("[sui-mcp] MCP STDIO 错误：", error)
  });
  console.error("[sui-mcp] STDIO MCP 服务已启动。");
}

main().catch((error: unknown) => {
  console.error("[sui-mcp] 启动失败：", error instanceof Error ? error.message : "未知错误");
  process.exitCode = 1;
});
