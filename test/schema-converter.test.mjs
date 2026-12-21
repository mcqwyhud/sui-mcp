import test from "node:test";
import assert from "node:assert/strict";
import { convertOpenApiSchema, resolveOpenApiLocalReference, UnsupportedOpenApiSchemaError } from "../dist/openapi/schema-converter.js";

test("resolves escaped JSON Pointer segments", () => {
  const document = { components: { schemas: { "A/B~C": { type: "string" } } } };
  assert.deepEqual(resolveOpenApiLocalReference(document, "#/components/schemas/A~1B~0C"), { type: "string" });
  assert.equal(convertOpenApiSchema({ $ref: "#/components/schemas/A~1B~0C" }, document).safeParse("ok").success, true);
});

test("enforces required properties and preserves additional properties", () => {
  const schema = convertOpenApiSchema({ type: "object", required: ["name"], properties: { name: { type: "string", minLength: 2 } } }, {});
  assert.equal(schema.safeParse({}).success, false);
  assert.equal(schema.safeParse({ name: "ok", extension: 1 }).success, true);
  assert.equal(schema.safeParse({ name: "x" }).success, false);
});

test("rejects unsupported oneOf instead of weakening the schema", () => {
  assert.throws(() => convertOpenApiSchema({ oneOf: [{ type: "string" }, { type: "number" }] }, {}), UnsupportedOpenApiSchemaError);
});

test("rejects cyclic local references", () => {
  const document = { components: { schemas: { A: { $ref: "#/components/schemas/A" } } } };
  assert.throws(() => convertOpenApiSchema({ $ref: "#/components/schemas/A" }, document), /循环 Schema 引用/);
});
