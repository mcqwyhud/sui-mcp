import test from "node:test";
import assert from "node:assert/strict";
import { OpenApiOperationScanner } from "../dist/openapi/openapi-operation-scanner.js";

test("generates stable distinct IDs for missing and duplicate operationIds", () => {
  const scanner = new OpenApiOperationScanner();
  const document = { openapi: "3.1.0", info: { title: "test", version: "1" }, paths: {
    "/api/a": { get: { operationId: "duplicate" } },
    "/api/b": { get: { operationId: "duplicate" } },
    "/api/c": { post: {} }
  } };
  const first = scanner.scan(document);
  const second = scanner.scan(document);
  assert.deepEqual(first.map(item => item.operationId), second.map(item => item.operationId));
  assert.equal(new Set(first.map(item => item.operationId)).size, 3);
});

test("keeps intentionally excluded and unimplemented operations out of tools", () => {
  const result = new OpenApiOperationScanner().scan({ openapi: "3.1.0", info: { title: "test", version: "1" }, paths: {
    "/api/payment-config": { get: { operationId: "paymentConfig" } },
    "/api/system-config/get": { get: { operationId: "getSystemConfig" } },
    "/api/ai-platform/mcp-credentials": { get: { operationId: "getAiPlatformMcpCredentials" } },
    "/api/users": { post: { operationId: "assignUserRoles" } },
    "/api/nodes": { get: { operationId: "listNodes" } }
  } });
  assert.deepEqual(result.map(item => item.status), ["excluded", "excluded", "excluded", "skipped", "eligible"]);
  assert.match(result[1].reason, /暂不接入/);
  assert.match(result[2].reason, /暂不接入/);
});
