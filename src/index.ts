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
import { UstToolCatalog } from "./ust/ust-tool-catalog.js";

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
  const ustCatalog = new UstToolCatalog();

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
