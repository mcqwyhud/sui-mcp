#!/usr/bin/env node

import express from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  createMcpExpressApp,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  requireBearerAuth
} from "@modelcontextprotocol/express";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer, OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import type { AuthInfo, McpRequestContext, OAuthMetadata } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createDefaultConfig, loadMasterRegistryConfig } from "./config/master-config.js";
import { resolveCliArguments, runManagementCommand } from "./config/cli.js";
import { MasterRegistry } from "./registry/master-registry.js";
import { AuthManager } from "./auth/auth-manager.js";
import { SystemCredentialStore } from "./credentials/keyring-credential-store.js";
import { runCredentialCommand } from "./credentials/credential-cli.js";
import { MasterHttpClient } from "./http/master-http-client.js";
import type { McpOAuthConfig } from "./http/master-http-client.js";
import { MasterToolCatalog } from "./openapi/master-tool-catalog.js";
import { UstCliClient, UstToolCatalog } from "./ust/ust-tool-catalog.js";

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function loadRegistry(): Promise<MasterRegistry> {
  try {
    return new MasterRegistry(await loadMasterRegistryConfig());
  } catch (error) {
    if (!isMissingFile(error)) throw error;
    console.error("[sui-mcp] 尚未找到 Master 配置文件。请先配置 masters.json。");
    return new MasterRegistry(createDefaultConfig());
  }
}

function oauthBasicAuth(clientId: string, clientSecret: string): string {
  const formEncode = (value: string) => new URLSearchParams({ value }).toString().slice("value=".length);
  return "Basic " + Buffer.from(formEncode(clientId) + ":" + formEncode(clientSecret)).toString("base64");
}

function parseScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean);
  return [];
}

async function startHttpServer(
  createServer: (context?: McpRequestContext) => McpServer,
  oauthConfig: McpOAuthConfig,
  masterId: string,
  runtime: import("./config/master-config.js").RuntimeConfig
): Promise<void> {
  const issuer = oauthConfig.issuer.trim();
  const clientId = oauthConfig.clientId.trim();
  const clientSecret = oauthConfig.clientSecret;
  const resourceValue = oauthConfig.resourceUrl.trim();
  if (!issuer || !clientId || !clientSecret || !resourceValue || !masterId) {
    throw new Error("HTTP OAuth 配置不完整：请检查总控 OIDC Issuer、MCP Client 凭据、MCP Resource URL 及 Master 绑定。");
  }
  const issuerBase = issuer.endsWith("/") ? issuer : issuer + "/";
  const resourceUrl = new URL(resourceValue);
  const metadataUrl = new URL(".well-known/oauth-authorization-server", issuerBase);
  let oauthMetadata: OAuthMetadata;
  try {
    const response = await fetch(metadataUrl, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error("HTTP " + response.status);
    oauthMetadata = await response.json() as OAuthMetadata;
    if (oauthMetadata.issuer !== issuer.replace(/\/$/, "")) throw new Error("issuer 不匹配");
  } catch {
    throw new Error("无法读取总控 OAuth Authorization Server Metadata，请检查总控返回的 OIDC Issuer 和网络连通性。");
  }

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token): Promise<AuthInfo> {
      const form = new URLSearchParams({ token, token_type_hint: "access_token" });
      let response: Response;
      try {
        response = await fetch(new URL("oauth2/introspect", issuerBase), {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            Authorization: oauthBasicAuth(clientId, clientSecret)
          },
          body: form.toString(),
          redirect: "error",
          signal: AbortSignal.timeout(10_000)
        });
      } catch {
        throw new OAuthError(OAuthErrorCode.InvalidToken, "Token validation unavailable");
      }
      if (!response.ok) throw new OAuthError(OAuthErrorCode.InvalidToken, "Token validation failed");
      let claims: unknown;
      try { claims = await response.json() as unknown; }
      catch { throw new OAuthError(OAuthErrorCode.InvalidToken, "Invalid token response"); }
      if (typeof claims !== "object" || claims === null || Array.isArray(claims)) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, "Invalid token response");
      }
      const data = claims as Record<string, unknown>;
      const audiences = typeof data.aud === "string" ? [data.aud]
        : Array.isArray(data.aud) ? data.aud.filter((item): item is string => typeof item === "string") : [];
      const sub = typeof data.sub === "string" ? data.sub : "";
      const adminId = typeof data.admin_id === "string" ? data.admin_id : sub;
      const exp = typeof data.exp === "number" ? data.exp : 0;
      const scopes = parseScopes(data.scope);
      if (data.active !== true || !sub || !adminId || !exp || exp <= Math.floor(Date.now() / 1000)
        || !audiences.includes(resourceValue)) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, "Invalid or inactive token");
      }
      return {
        token,
        clientId: typeof data.client_id === "string" ? data.client_id : clientId,
        scopes,
        expiresAt: exp,
        resource: resourceUrl,
        extra: { sub, adminId, masterId }
      };
    }
  };

  const auth = requireBearerAuth({
    verifier,
    requiredScopes: ["mcp"],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl),
    expectedResource: resourceUrl
  });
  const host = runtime.http.host;
  const port = runtime.http.port;
  const allowedHosts = [...runtime.http.allowedHosts];
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("配置文件 runtime.http.port 无效。");
  if (host !== "127.0.0.1" && host !== "localhost" && allowedHosts.length === 0) {
    throw new Error("非回环 HTTP 监听必须在配置文件 runtime.http.allowedHosts 中设置 Host allowlist，拒绝启动无 Host 限制的服务。");
  }

  const app = createMcpExpressApp({ host, ...(allowedHosts.length ? { allowedHosts } : {}) });
  app.use(express.json({ limit: "1mb" }));
  app.use(mcpAuthMetadataRouter({ oauthMetadata, resourceServerUrl: resourceUrl }));
  const nodeHandler = toNodeHandler(createMcpHandler(createServer));
  app.all("/mcp", auth, (req, res) => void nodeHandler(req, res, req.body));
  await new Promise<void>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      console.error("[sui-mcp] Streamable HTTP OAuth 服务已启动：" + resourceValue);
      resolve();
    });
    server.on("error", reject);
  });
}

async function main(): Promise<void> {
  const cli = resolveCliArguments(process.argv.slice(2));
  if (await runManagementCommand(cli.args, cli.configPath)) return;
  if (cli.args[0] === "credentials") {
    if (await runCredentialCommand(cli.args, cli.configPath)) return;
  }
  const config = await loadMasterRegistryConfig(cli.configPath).catch(async (error) => {
    if (!isMissingFile(error)) throw error;
    return { schemaVersion: 1 as const, masters: [], runtime: createDefaultConfig().runtime };
  });
  const registry = new MasterRegistry(config);
  const runtime = config.runtime;
  // Installers place sibling applications at <parent>/sui-mcp and <parent>/ust.
  const siblingUstDir = path.resolve(process.cwd(), "..", "ust");
  const siblingUstBinary = path.join(siblingUstDir, process.platform === "win32" ? "ust.exe" : "ust");
  const ustRuntime = Object.freeze({
    ...runtime.ust,
    ...(!runtime.ust.binaryPath && existsSync(siblingUstBinary) ? { binaryPath: siblingUstBinary } : {}),
    ...(!runtime.ust.configPath && existsSync(path.join(siblingUstDir, "ust.yaml"))
      ? { configPath: path.join(siblingUstDir, "ust.yaml") } : {})
  });
  const credentials = new SystemCredentialStore();
  const auth = new AuthManager(registry, credentials);
  const transport = runtime.transport;
  const enabledMasters = registry.listEnabled();
  const configuredOAuthMasterId = runtime.oauthMasterId;
  const oauthMasterId = configuredOAuthMasterId || (enabledMasters.length === 1 ? enabledMasters[0]?.id : undefined);
  let oauthConfig: McpOAuthConfig | undefined;
  if (transport === "http" || transport === "both") {
    if (!oauthMasterId) {
      throw new Error("HTTP OAuth 模式无法确定身份总控；多总控环境请在 runtime.oauthMasterId 中指定 Master ID。");
    }
    const bootstrapClient = new MasterHttpClient(registry, auth);
    const credentialResponse = await bootstrapClient.request(oauthMasterId, {
      method: "GET",
      path: "/api/ai-platform/mcp-credentials"
    });
    if (credentialResponse.status !== 200 || typeof credentialResponse.body !== "object"
      || credentialResponse.body === null || Array.isArray(credentialResponse.body)) {
      throw new Error("无法从总控读取 MCP OAuth 配置；请检查管理员凭证及 read:mcp-credentials 权限。");
    }
    const envelope = credentialResponse.body as { code?: unknown; data?: unknown };
    if (envelope.code !== 200 || typeof envelope.data !== "object"
      || envelope.data === null || Array.isArray(envelope.data)) {
      throw new Error("总控返回的 MCP OAuth 配置响应无效；请检查 read:mcp-credentials 权限及 AI 平台配置。");
    }
    const data = envelope.data as Record<string, unknown>;
    if (typeof data.issuer !== "string" || !data.issuer.trim()
      || typeof data.clientId !== "string" || !data.clientId.trim()
      || typeof data.clientSecret !== "string" || !data.clientSecret
      || typeof data.resourceUrl !== "string" || !data.resourceUrl.trim()) {
      throw new Error("总控 MCP OAuth 配置不完整：必须配置 OIDC Issuer、MCP Client ID、MCP Client Secret 和 MCP Resource URL。");
    }
    oauthConfig = Object.freeze({
      issuer: data.issuer.trim(),
      clientId: data.clientId.trim(),
      clientSecret: data.clientSecret,
      resourceUrl: data.resourceUrl.trim()
    });
    console.error("[sui-mcp] 已通过总控管理员凭证安全读取 MCP OAuth 配置。");
  }
  const http = new MasterHttpClient(registry, auth, fetch, oauthConfig);
  const masterCatalog = new MasterToolCatalog(registry, http);
  const configuredUstMasterId = runtime.ustMasterId;
  const ustMasterId = configuredUstMasterId || (enabledMasters.length === 1 ? enabledMasters[0]?.id : undefined);

  const authorizeUst = async (permissionCode: string, subjectToken?: string): Promise<boolean> => {
    if (!ustMasterId) throw new Error("UST 权限校验未配置唯一总控。请在 runtime.ustMasterId 中指定 Master ID。");
    if (subjectToken && oauthMasterId !== ustMasterId) {
      throw new Error("当前 OAuth 管理员身份与 UST 授权总控不匹配，拒绝执行。");
    }
    const response = await http.request(ustMasterId, {
      method: "POST",
      path: "/api/auth/check-permission",
      body: { permissionCode }
    }, subjectToken);
    if (response.status === 401) throw new Error("总控管理员认证失败，UST 调用已拒绝。");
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

  const ustCli = new UstCliClient(ustRuntime.binaryPath, undefined, authorizeUst, ustRuntime.configPath);
  const ustCatalog = new UstToolCatalog(ustCli, oauthMasterId);
  try {
    await ustCatalog.discover();
  } catch (error) {
    console.error("[sui-mcp] UST Manifest 自动发现失败，动态 UST 工具未注册：",
      error instanceof Error ? error.message : "未知错误");
  }

  await masterCatalog.refresh();
  function createServer(context?: McpRequestContext): McpServer {
    const authInfo = context?.authInfo;
    const server = new McpServer({ name: "sui-mcp", version: "0.3.0" });
    masterCatalog.register(server, authInfo);
    ustCatalog.register(server, authInfo);
    return server;
  }

  if (transport === "stdio" || transport === "both") {
    void serveStdio(createServer, {
      onerror: (error) => console.error("[sui-mcp] MCP STDIO 错误：", error)
    });
    console.error("[sui-mcp] STDIO MCP 服务已启动。");
  }
  if (transport === "http" || transport === "both") {
    if (!oauthConfig || !oauthMasterId) throw new Error("HTTP OAuth 配置同步失败。");
    await startHttpServer(createServer, oauthConfig, oauthMasterId, runtime);
  }
}

main().catch((error: unknown) => {
  console.error("[sui-mcp] 启动失败：", error instanceof Error ? error.message : "未知错误");
  process.exitCode = 1;
});
