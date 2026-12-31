import test from "node:test";
import assert from "node:assert/strict";
import { isHighRisk } from "../dist/openapi/master-tool-catalog.js";

function operation(method, path, operationId, summary = "") {
  return {
    identity: method.toUpperCase() + " " + path,
    path,
    method,
    operationId,
    summary,
    tags: [],
    status: "eligible",
    operation: {}
  };
}

function document(path) {
  return { openapi: "3.1.0", info: { title: "test", version: "1" }, paths: { [path]: {} } };
}

test("requires confirmation for ordinary Master mutations even without risk keywords", () => {
  for (const item of [
    operation("post", "/api/user/save", "createUser", "创建用户"),
    operation("post", "/api/provider/save", "saveProvider", "保存服务商"),
    operation("put", "/api/user/update", "updateUser", "编辑用户"),
    operation("post", "/api/user/grant-entitlement", "grantUserEntitlement", "管理员赠送商品权益")
  ]) {
    assert.equal(isHighRisk(item, document(item.path)), true, item.operationId);
  }
});

test("keeps the explicitly read-only S-UI query out of write confirmation", () => {
  const item = operation("post", "/api/sui/{serverId}/query", "querySuiOnVps", "查询指定 VPS 的 S-UI 配置");
  assert.equal(isHighRisk(item, document(item.path)), false);
});

test("continues to confirm destructive S-UI execution and sensitive GET requests", () => {
  const mutation = operation("post", "/api/sui/{serverId}/execute", "executeSuiOnVps");
  assert.equal(isHighRisk(mutation, document(mutation.path)), true);

  const sensitiveGet = operation("get", "/api/user/token", "getUserToken");
  assert.equal(isHighRisk(sensitiveGet, document(sensitiveGet.path)), true);
});

test("ordinary GET queries do not require write confirmation", () => {
  const item = operation("get", "/api/user/list", "listUsers", "分页查询用户");
  assert.equal(isHighRisk(item, document(item.path)), false);
});
