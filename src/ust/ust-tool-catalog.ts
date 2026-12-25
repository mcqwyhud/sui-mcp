import { spawn } from "node:child_process";
import { z } from "zod";
import { acceptedContent, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";

const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_INPUT = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

type PermissionAuthorizer = (permissionCode: string) => Promise<boolean>;

export class UstCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UstCliError";
  }
}

export class UstCliClient {
  readonly #command: string;
  readonly #timeoutMs: number;
  readonly #authorize: PermissionAuthorizer;

  constructor(
    command = process.env.UST_BIN?.trim() || "ust",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    authorize: PermissionAuthorizer = async () => false
  ) {
    this.#command = command;
    this.#timeoutMs = timeoutMs;
    this.#authorize = authorize;
  }

  async #requirePermission(permissionCode: string): Promise<void> {
    let allowed = false;
    try {
      allowed = await this.#authorize(permissionCode);
    } catch {
      throw new UstCliError("无法向总控完成权限校验；为安全起见，本次 UST 调用未执行。");
    }
    if (!allowed) {
      throw new UstCliError("总控拒绝或未配置此操作权限（" + permissionCode + "），UST 未执行。");
    }
  }

  async version(): Promise<string> {
    await this.#requirePermission("ust:status");
    const output = await this.#run(["version"]);
    return output.trim();
  }

  async listProviders(): Promise<unknown> {
    await this.#requirePermission("ust:providers.list");
    return this.#json(["providers", "list"]);
  }

  async listCapabilities(): Promise<unknown> {
    await this.#requirePermission("ust:capabilities.list");
    return this.#json(["capabilities", "list"]);
  }

  async call(toolId: string, input: unknown): Promise<unknown> {
    await this.#requirePermission("ust:" + toolId);
    const json = JSON.stringify(input ?? {});
    if (Buffer.byteLength(json, "utf8") > MAX_INPUT) {
      throw new UstCliError("UST 输入超过 1 MiB 限制。");
    }
    const args = toolId === "purchase"
      ? ["purchase", "-"]
      : toolId === "resource.renew"
        ? ["renew", "-"]
        : ["tool", toolId, "-"];
    return this.#json(args, json);
  }

  async #json(args: string[], stdin?: string): Promise<unknown> {
    const output = await this.#run(args, stdin);
    try {
      return JSON.parse(output) as unknown;
    } catch {
      throw new UstCliError("UST 返回的不是有效 JSON。");
    }
  }

  async #run(args: string[], stdin?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.#command, args, {
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env }
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outputBytes = 0;
      let settled = false;
      const finish = (error?: Error, output = "") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(output);
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(new UstCliError("UST 执行超时（" + this.#timeoutMs + " ms）。写操作结果可能未知，请先查询状态，不要直接重试。"));
      }, this.#timeoutMs);

      child.on("error", (error) => {
        finish(new UstCliError("无法启动 UST CLI。请安装 UST 并确认 PATH 或 UST_BIN 配置。原因：" + error.message));
      });
      child.stdout.on("data", (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > MAX_OUTPUT) {
          child.kill();
          finish(new UstCliError("UST 输出超过 8 MiB 限制。"));
          return;
        }
        stdout.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (Buffer.concat(stderr).length < 32 * 1024) stderr.push(chunk);
      });
      child.on("close", (code) => {
        if (settled) return;
        const out = Buffer.concat(stdout).toString("utf8");
        if (code !== 0) {
          const detail = Buffer.concat(stderr).toString("utf8").trim().slice(0, 4000);
          finish(new UstCliError("UST 执行失败（退出码 " + String(code) + "）" + (detail ? "：" + detail : "")));
          return;
        }
        finish(undefined, out);
      });
      if (stdin !== undefined) child.stdin.end(stdin);
      else child.stdin.end();
    });
  }
}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function failure(error: unknown) {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: error instanceof Error ? error.message : "UST 调用失败。"
    }]
  };
}

const objectInput = z.record(z.string(), z.unknown());

function redactUstInput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactUstInput);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /(pass(?:word)?|passwd|pwd|token|secret|credential|authorization|cookie|api.?key|private.?key|access.?key)/i.test(key)
      ? "[已隐藏]"
      : redactUstInput(item)
  ]));
}

function requireWriteConfirmation(extra: any, operation: string, preview: unknown): true | ReturnType<typeof inputRequired> | ReturnType<typeof failure> {
  const schema = z.object({ confirm: z.boolean().meta({ title: "确认执行" }) });
  const prior = inputResponse(extra.mcpReq.inputResponses, "ust_write_confirmation");
  if (prior.kind === "elicit" && prior.action !== "accept") {
    return failure(new Error("用户取消或拒绝确认，" + operation + "未执行。"));
  }
  const accepted = acceptedContent(extra.mcpReq.inputResponses, "ust_write_confirmation", schema);
  if (accepted?.confirm === true) return true;
  if (prior.kind === "elicit" && prior.action === "accept") {
    return failure(new Error("用户未勾选确认，" + operation + "未执行。"));
  }
  return inputRequired({
    inputRequests: {
      ust_write_confirmation: inputRequired.elicit({
        message: "UST 高影响操作确认\n操作：" + operation
          + "\n请求参数：\n" + JSON.stringify(redactUstInput(preview), null, 2)
          + "\n\n只有在你明确同意执行此操作时才选择确认。",
        requestedSchema: schema
      })
    }
  });
}


export class UstToolCatalog {
  readonly #cli: UstCliClient;

  constructor(cli = new UstCliClient()) {
    this.#cli = cli;
  }

  register(server: McpServer): void {
    server.registerTool("ust_status", {
      title: "检查 UST 工具状态",
      description: "检查 UST CLI 是否已安装并可执行。UST 由 MCP 以子进程按需调用，不启动常驻服务。",
      inputSchema: z.object({})
    }, async () => {
      try {
        return result({ version: await this.#cli.version(), status: "ready" });
      } catch (error) {
        return failure(error);
      }
    });

    server.registerTool("ust_list_providers", {
      title: "列出 UST 全部供应商",
      description: "读取 UST 当前配置的所有供应商及其已配置操作。新增供应商无需修改 SUI-MCP。",
      inputSchema: z.object({})
    }, async () => {
      try { return result(await this.#cli.listProviders()); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_list_capabilities", {
      title: "列出 UST 服务能力类别",
      description: "读取 UST config/capabilities 中定义的全部服务能力，不限 VPS；例如计算、网络、代理、域名等类别由 UST 配置决定。",
      inputSchema: z.object({})
    }, async () => {
      try { return result(await this.#cli.listCapabilities()); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_purchase", {
      title: "通过 UST 采购服务",
      description: "调用 UST purchase 业务工具采购任意已配置类别的服务。可采购 VPS、域名、住宅 IP 或其他服务。执行前必须由用户明确确认；请提供稳定的 idempotency_key。采购超时或结果未知时先调用 ust_purchase_status 查询，不要直接重试。",
      inputSchema: z.object({ request: objectInput })
    }, async ({ request }, extra) => {
      const confirmation = requireWriteConfirmation(extra, "采购", request);
      if (confirmation !== true) return confirmation;
      try { return result(await this.#cli.call("purchase", request)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_purchase_status", {
      title: "查询 UST 采购状态",
      description: "按幂等键查询采购状态，尤其用于处理超时、result_unknown 或不确定的采购结果。",
      inputSchema: z.object({ idempotency_key: z.string().min(1) })
    }, async (input) => {
      try { return result(await this.#cli.call("purchase.get", input)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_get_resource", {
      title: "查询 UST 资源",
      description: "按供应商 ID 和资源 ID 查询任意类别的资源。",
      inputSchema: z.object({ provider_id: z.string().min(1), resource_id: z.string().min(1) })
    }, async (input) => {
      try { return result(await this.#cli.call("resource.get", input)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_renew_resource", {
      title: "续费 UST 资源",
      description: "续费任意已配置续费工作流的资源。执行前必须由用户明确确认，并提供稳定的 idempotency_key。结果未知时先查询续费状态，不要直接重试。",
      inputSchema: z.object({ request: objectInput })
    }, async ({ request }, extra) => {
      const confirmation = requireWriteConfirmation(extra, "续费", request);
      if (confirmation !== true) return confirmation;
      try { return result(await this.#cli.call("resource.renew", request)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_renew_status", {
      title: "查询 UST 续费状态",
      description: "按幂等键查询续费状态。",
      inputSchema: z.object({ idempotency_key: z.string().min(1) })
    }, async (input) => {
      try { return result(await this.#cli.call("resource.renew.get", input)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_release_resource", {
      title: "释放 UST 资源",
      description: "释放或删除指定资源。该操作不可逆；执行前必须由用户明确确认，并提供精确 provider_id、resource_id 和 idempotency_key。结果未知时先查询释放状态，不要直接重试。",
      inputSchema: z.object({ request: objectInput })
    }, async ({ request }, extra) => {
      const confirmation = requireWriteConfirmation(extra, "释放资源（不可逆）", request);
      if (confirmation !== true) return confirmation;
      try { return result(await this.#cli.call("resource.release", request)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_release_status", {
      title: "查询 UST 释放状态",
      description: "按幂等键查询资源释放状态。",
      inputSchema: z.object({ idempotency_key: z.string().min(1) })
    }, async (input) => {
      try { return result(await this.#cli.call("resource.release.get", input)); }
      catch (error) { return failure(error); }
    });

    server.registerTool("ust_provider_call", {
      title: "调用 UST 供应商只读工作流",
      description: "调用指定供应商已配置的任意只读 workflow，例如 list、discover、balance、status 或其他自定义操作。UST 会校验工作流 effect=read；写工作流不能通过此入口执行。操作名以供应商 workflows 目录中的 YAML 文件名为准，不含扩展名。",
      inputSchema: z.object({
        provider_id: z.string().min(1),
        operation: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/),
        input: objectInput.optional()
      })
    }, async (input) => {
      try { return result(await this.#cli.call("provider.call", input)); }
      catch (error) { return failure(error); }
    });
  }
}
