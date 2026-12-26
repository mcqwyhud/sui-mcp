import { createInterface } from "node:readline/promises";
import { emitKeypressEvents } from "node:readline";
import { loadMasterRegistryConfig } from "../config/master-config.js";
import { MasterRegistry } from "../registry/master-registry.js";
import { AuthManager } from "../auth/auth-manager.js";
import { KeyringCredentialStore } from "./keyring-credential-store.js";

function readUsername(prompt: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  return terminal.question(prompt).finally(() => terminal.close());
}

function readHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new Error("密码必须在本机交互式终端中录入，不能通过管道或 AI 对话传递");
  }

  return new Promise((resolve, reject) => {
    let value = "";
    const input = process.stdin;
    const onKeypress = (character: string, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === "c") {
        finish(new Error("用户取消凭证录入"));
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        finish();
        return;
      }
      if (key.name === "backspace") {
        value = value.slice(0, -1);
        return;
      }
      if (character && !key.ctrl && character !== "\u0000") {
        value += character;
      }
    };

    const finish = (error?: Error) => {
      input.off("keypress", onKeypress);
      input.setRawMode(false);
      input.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    emitKeypressEvents(input);
    process.stdout.write(prompt);
    input.setRawMode(true);
    input.on("keypress", onKeypress);
    input.resume();
  });
}

/** 本地安全凭证录入入口；密码不进入 MCP stdin/stdout 协议或 AI 对话。 */
export async function runCredentialCommand(args: readonly string[], configPath?: string): Promise<boolean> {
  if (args.length === 0 || args[0] !== "credentials") return false;
  if (args[1] !== "set") {
    throw new Error("用法：sui-mcp credentials set <master-id>");
  }
  const masterId = args[2];
  if (!masterId) throw new Error("用法：sui-mcp credentials set <master-id>");

  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new Error("凭证录入必须在本机交互式终端执行，不能通过 AI 对话或管道传递密码");
  }
  const config = await loadMasterRegistryConfig(configPath);
  const registry = new MasterRegistry(config);
  const master = registry.get(masterId);
  if (!master) throw new Error("Master 不存在或未启用：" + masterId);
  if (master.credentialRef !== "keyring:master/" + master.id) {
    throw new Error(
      "为确保不同 Master 的管理员凭证相互隔离，请将 credentialRef 设置为 keyring:master/" + master.id
    );
  }

  const username = (await readUsername("Master 管理员用户名：")).trim();
  if (!username) throw new Error("管理员用户名不能为空");
  const password = await readHidden("Master 管理员密码（输入不会显示）：");
  if (!password) throw new Error("管理员密码不能为空");

  const credential = Object.freeze({ kind: "password" as const, username, password });
  const store = new KeyringCredentialStore();
  const auth = new AuthManager(registry, store);

  // 必须先由 Master 验证登录成功，再覆盖系统密钥库中的旧凭证。
  await auth.authenticateWithCredential(masterId, credential);
  await store.set(master.credentialRef, credential);

  console.error("Master「" + master.name + "」管理员凭证已验证并保存到系统密钥库。");
  return true;
}
