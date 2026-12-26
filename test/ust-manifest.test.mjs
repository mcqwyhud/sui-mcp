import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseUstManifest, ustJsonSchemaToZod, ustPermissionCodeForTool, resolveUstCommand, sanitizeUstDiagnostic } from "../dist/ust/ust-tool-catalog.js";

const baseTool = {
  id: "resource.release",
  description: "Release a resource.",
  effect: "destructive",
  inputSchema: {
    type: "object",
    properties: {
      provider_id: { type: "string", minLength: 1 },
      resource_ids: {
        type: "array",
        items: { type: "string", minLength: 1 },
        minItems: 1,
        maxItems: 20,
        uniqueItems: true
      },
      idempotency_key: { type: "string", minLength: 1 }
    },
    required: ["provider_id", "resource_ids", "idempotency_key"],
    additionalProperties: false
  }
};

test("parses versioned UST manifest and preserves tool effects", () => {
  const manifest = parseUstManifest({ schemaVersion: 1, tools: [baseTool] });
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.tools.length, 1);
  assert.equal(manifest.tools[0].effect, "destructive");
});

test("accepts the reserved admin effect and rejects unknown effects", () => {
  const adminManifest = parseUstManifest({
    schemaVersion: 1,
    tools: [{ ...baseTool, id: "system.configure", effect: "admin" }]
  });
  assert.equal(adminManifest.tools[0].effect, "admin");
  assert.throws(() => parseUstManifest({
    schemaVersion: 1,
    tools: [{ ...baseTool, effect: "unknown" }]
  }), /无效工具定义/);
});

test("rejects duplicate IDs and unsupported manifest versions", () => {
  assert.throws(() => parseUstManifest({ schemaVersion: 2, tools: [baseTool] }), /schemaVersion/);
  assert.throws(() => parseUstManifest({ schemaVersion: 1, tools: [baseTool, baseTool] }), /重复工具 ID/);
});

test("manifest schema enforces required fields, strict objects and unique arrays", () => {
  const schema = ustJsonSchemaToZod(baseTool.inputSchema);
  assert.equal(schema.safeParse({
    provider_id: "provider-a",
    resource_ids: ["resource-a", "resource-b"],
    idempotency_key: "request-1"
  }).success, true);
  assert.equal(schema.safeParse({
    provider_id: "provider-a",
    resource_ids: ["resource-a", "resource-a"],
    idempotency_key: "request-1"
  }).success, false);
  assert.equal(schema.safeParse({
    provider_id: "provider-a",
    resource_ids: ["resource-a"],
    idempotency_key: "request-1",
    extra: true
  }).success, false);
  assert.equal(schema.safeParse({
    provider_id: "provider-a",
    resource_ids: [],
    idempotency_key: "request-1"
  }).success, false);
});

test("manifest schema enforces const values and numeric bounds", () => {
  const schema = ustJsonSchemaToZod({
    type: "object",
    properties: {
      unit: { type: "string", const: "day" },
      count: { type: "integer", minimum: 1, maximum: 360 }
    },
    required: ["unit", "count"],
    additionalProperties: false
  });
  assert.equal(schema.safeParse({ unit: "day", count: 30 }).success, true);
  assert.equal(schema.safeParse({ unit: "month", count: 30 }).success, false);
  assert.equal(schema.safeParse({ unit: "day", count: 361 }).success, false);
});

test("maps discovered tool effects to the four fixed Master risk tiers", () => {
  assert.equal(ustPermissionCodeForTool("resource.get", "read"), "ust:read");
  assert.equal(ustPermissionCodeForTool("resource.renew.batch", "write"), "ust:write");
  assert.equal(ustPermissionCodeForTool("resource.release", "destructive"), "ust:destructive");
  assert.equal(ustPermissionCodeForTool("system.configure", "admin"), "ust:admin");
  assert.throws(() => ustPermissionCodeForTool("unknown"), /缺少 UST 工具风险等级/);
});

test("preserves minProperties and fails closed on unsupported JSON Schema keywords", () => {
  const schema = ustJsonSchemaToZod({
    type: "object",
    properties: {},
    minProperties: 1,
    additionalProperties: true
  });
  assert.equal(schema.safeParse({}).success, false);
  assert.equal(schema.safeParse({ key: "value" }).success, true);
  assert.throws(() => ustJsonSchemaToZod({
    type: "number",
    multipleOf: 5
  }), /multipleOf/);
  assert.throws(() => ustJsonSchemaToZod({
    type: "object",
    properties: {},
    required: ["missing"]
  }), /required 字段未在 properties 中声明/);
});

test("rejects manifest IDs that collide after MCP name normalization", () => {
  const makeTool = (id) => ({ ...baseTool, id });
  assert.throws(() => parseUstManifest({
    schemaVersion: 1,
    tools: [makeTool("resource.renew"), makeTool("resource_renew")]
  }), /名称冲突/);
  assert.throws(() => parseUstManifest({
    schemaVersion: 1,
    tools: [makeTool("a".repeat(65))]
  }), /无效工具定义/);
});

test("automatically discovers UST beside the MCP working directory", () => {
  const directory = mkdtempSync(join(tmpdir(), "sui-mcp-ust-"));
  try {
    const binary = join(directory, "ust");
    writeFileSync(binary, "");
    assert.equal(resolveUstCommand(undefined, directory, "linux"), resolve(directory, "ust"));
    assert.equal(resolveUstCommand("./custom-ust", directory, "linux"), "./custom-ust");
    assert.equal(resolveUstCommand(undefined, directory, "win32"), "ust");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("sanitizes local UST diagnostics while preserving actionable error details", () => {
  const safe = sanitizeUstDiagnostic(
    "\\u001b[31mprovider returned HTTP status 401\\u001b[0m\\nBearer abc.def.secret token=topsecret api_key:anothersecret"
  );
  assert.match(safe, /provider returned HTTP status 401/);
  assert.match(safe, /Bearer \\[已隐藏\\]/);
  assert.doesNotMatch(safe, /abc\\.def\\.secret|topsecret|anothersecret/);
});

test("limits UST diagnostic output", () => {
  assert.equal(sanitizeUstDiagnostic("x".repeat(20000)).length, 16 * 1024);
});
