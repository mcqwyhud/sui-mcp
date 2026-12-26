import test from "node:test";
import assert from "node:assert/strict";
import { ensureJsonResponsesSupported } from "../dist/openapi/master-tool-catalog.js";

function operationWithMedia(mediaType, mediaDefinition) {
  return {
    identity: "GET /api/example",
    path: "/api/example",
    method: "get",
    operation: {
      responses: {
        "200": {
          description: "Example response",
          content: { [mediaType]: mediaDefinition }
        }
      }
    }
  };
}

const document = { openapi: "3.1.0", info: {}, paths: {} };
const objectSchema = {
  type: "object",
  properties: { success: { type: "boolean" } }
};

test("accepts application/json responses", () => {
  assert.doesNotThrow(() =>
    ensureJsonResponsesSupported(document, operationWithMedia("application/json", { schema: objectSchema }))
  );
});

test("accepts schema-backed */* response media declarations", () => {
  assert.doesNotThrow(() =>
    ensureJsonResponsesSupported(document, operationWithMedia("*/*", { schema: objectSchema }))
  );
});

test("accepts schema-backed type/* response media declarations", () => {
  assert.doesNotThrow(() =>
    ensureJsonResponsesSupported(document, operationWithMedia("application/*", { schema: objectSchema }))
  );
});

test("rejects wildcard response media declarations without a schema", () => {
  assert.throws(
    () => ensureJsonResponsesSupported(document, operationWithMedia("*/*", {})),
    /通配响应媒体类型缺少 schema/
  );
});

test("continues to reject non-JSON, non-wildcard response media types", () => {
  assert.throws(
    () => ensureJsonResponsesSupported(document, operationWithMedia("text/plain", { schema: { type: "string" } })),
    /响应媒体类型暂不支持/
  );
});

test("continues to reject binary response schemas under wildcard media declarations", () => {
  assert.throws(
    () => ensureJsonResponsesSupported(document, operationWithMedia("*/*", {
      schema: { type: "string", format: "binary" }
    })),
    /响应 Schema 包含 binary 数据/
  );
});
