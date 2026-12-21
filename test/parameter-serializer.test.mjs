import test from "node:test";
import assert from "node:assert/strict";
import { serializeOpenApiParameters, UnsupportedParameterSerializationError } from "../dist/openapi/parameter-serializer.js";

test("serializes path simple and label parameters", () => {
  const result = serializeOpenApiParameters("/api/items/{id}/{labels}", [
    { name: "id", in: "path", required: true, schema: { type: "string" } },
    { name: "labels", in: "path", style: "label", explode: false, schema: { type: "array" } }
  ], { "path.id": "a/b", "path.labels": ["one", "two"] });
  assert.equal(result.path, "/api/items/a%2Fb/.one,two");
});

test("serializes exploded form arrays as repeated query parameters", () => {
  const result = serializeOpenApiParameters("/api/items", [{ name: "tag", in: "query", style: "form", explode: true }], { "query.tag": ["a", "b"] });
  assert.deepEqual(result.query, { tag: ["a", "b"] });
});

test("rejects security-sensitive headers and undeclared inputs", () => {
  assert.throws(() => serializeOpenApiParameters("/api/items", [{ name: "Authorization", in: "header" }], { "header.Authorization": "Bearer unsafe" }), UnsupportedParameterSerializationError);
  assert.throws(() => serializeOpenApiParameters("/api/items", [{ name: "X-Forwarded-For", in: "header" }], { "header.X-Forwarded-For": "127.0.0.1" }), UnsupportedParameterSerializationError);
  assert.throws(() => serializeOpenApiParameters("/api/items", [], { unexpected: true }), /未声明的 Tool 输入字段/);
});

test("rejects missing required path parameters", () => {
  assert.throws(() => serializeOpenApiParameters("/api/items/{id}", [{ name: "id", in: "path", required: true }], {}), /缺少必填参数/);
});
