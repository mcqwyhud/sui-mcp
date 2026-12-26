import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, chmod, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getDefaultConfigPath, initializeConfigFile, loadMasterRegistryConfig } from "../dist/config/master-config.js";
import { resolveCliArguments, runManagementCommand } from "../dist/config/cli.js";

async function temporaryDirectory() {
  return mkdtemp(path.join(os.tmpdir(), "sui-mcp-config-"));
}

test("init creates a private config with default runtime values", async () => {
  const directory = await temporaryDirectory();
  const configPath = path.join(directory, "masters.json");
  try {
    await initializeConfigFile(configPath);
    const config = await loadMasterRegistryConfig(configPath);
    assert.equal(config.runtime.transport, "stdio");
    assert.equal(config.runtime.http.host, "127.0.0.1");
    assert.equal(config.runtime.http.port, 3000);
    assert.deepEqual(config.masters, []);
    await runManagementCommand(["config", "set", "runtime.ust.configPath", path.join(directory, "ust.yaml")], configPath);
    assert.equal((await loadMasterRegistryConfig(configPath)).runtime.ust.configPath, path.join(directory, "ust.yaml"));
    if (process.platform !== "win32") {
      assert.equal((await stat(configPath)).mode & 0o077, 0);
    }
    await assert.rejects(initializeConfigFile(configPath), /配置文件已存在/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy master-only config receives runtime defaults", async () => {
  const directory = await temporaryDirectory();
  const configPath = path.join(directory, "masters.json");
  try {
    await writeFile(configPath, JSON.stringify({ schemaVersion: 1, masters: [] }), { mode: 0o600 });
    if (process.platform !== "win32") await chmod(configPath, 0o600);
    const config = await loadMasterRegistryConfig(configPath);
    assert.equal(config.runtime.transport, "stdio");
    assert.equal(config.runtime.http.port, 3000);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CLI config set validates before replacing the authoritative file", async () => {
  const directory = await temporaryDirectory();
  const configPath = path.join(directory, "masters.json");
  try {
    await initializeConfigFile(configPath);
    const parsed = resolveCliArguments(["start", "--config", configPath]);
    assert.equal(parsed.configPath, configPath);
    assert.deepEqual(parsed.args, ["start"]);

    await runManagementCommand(["config", "set", "runtime.transport", "http"], configPath);
    assert.equal((await loadMasterRegistryConfig(configPath)).runtime.transport, "http");

    const original = await readFile(configPath, "utf8");
    await assert.rejects(
      runManagementCommand(["config", "set", "runtime.http.port", "0"], configPath),
      /配置文件校验失败/
    );
    assert.equal(await readFile(configPath, "utf8"), original);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy SUI_MCP_CONFIG is ignored when resolving the default path", () => {
  const previous = process.env.SUI_MCP_CONFIG;
  try {
    process.env.SUI_MCP_CONFIG = path.join(os.tmpdir(), "legacy-sui-mcp-config.json");
    const expectedBase = process.platform === "win32" && process.env.APPDATA
      ? path.join(process.env.APPDATA, "sui-mcp", "masters.json")
      : path.join(process.env.XDG_CONFIG_HOME ? path.resolve(process.env.XDG_CONFIG_HOME) : path.join(os.homedir(), ".config"), "sui-mcp", "masters.json");
    assert.equal(getDefaultConfigPath(), expectedBase);
  } finally {
    if (previous === undefined) delete process.env.SUI_MCP_CONFIG;
    else process.env.SUI_MCP_CONFIG = previous;
  }
});
