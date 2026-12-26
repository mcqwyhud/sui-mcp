import test from "node:test";
import assert from "node:assert/strict";
import { UstCliClient } from "../dist/ust/ust-tool-catalog.js";

test("checks the exact Master permission before starting UST", async () => {
  const checked = [];
  const cli = new UstCliClient("command-that-must-not-run", 1000, async (permission) => {
    checked.push(permission);
    return false;
  });

  await assert.rejects(cli.call("resource.release", {
    provider_id: "provider-a",
    resource_id: "resource-a"
  }, undefined, "destructive"), /总控拒绝或未配置此操作权限/);
  assert.deepEqual(checked, ["ust:destructive"]);
});

test("fails closed when the Master permission service is unavailable", async () => {
  const cli = new UstCliClient("command-that-must-not-run", 1000, async () => {
    throw new Error("network failure");
  });

  await assert.rejects(cli.listProviders(), /无法向总控完成权限校验/);
});
