import test from "node:test";
import assert from "node:assert/strict";
import { formatUstResourceDiscoveryResult, ustCliArgsForTool } from "../dist/ust/ust-tool-catalog.js";

test("all discovered UST tools use the generic CLI entry point", () => {
  for (const toolId of [
    "provider.call",
    "provider.execute",
    "provider.destroy",
    "provider.workflow",
    "provider.workflow.execute",
    "provider.workflow.destroy",
    "provider.workflow.get"
  ]) {
    assert.deepEqual(ustCliArgsForTool(toolId), ["tool", toolId, "-"]);
  }
});

test("legacy-looking IDs still use the generic tool command", () => {
  assert.deepEqual(ustCliArgsForTool("purchase"), ["tool", "purchase", "-"]);
  assert.deepEqual(ustCliArgsForTool("resource.renew"), ["tool", "resource.renew", "-"]);
});

test("malformed tool IDs are rejected", () => {
  for (const toolId of ["../purchase", "--help", ""]) {
    assert.throws(() => ustCliArgsForTool(toolId));
  }
});


test("UST unified resource results are returned as compact decoded records", () => {
  const raw = {
    request_id: "req-1",
    data: [{
      编号: "static-ip",
      类型: "proxy",
      名称: "静态住宅 IP",
      规格定义: [{
        编号: "region",
        名称: "地区",
        选项: [{ 值: "US", 名称: "美国" }]
      }],
      数据列定义: [
        { 编号: "purchase_unit", 名称: "计价单位", 选项: [
          { 值: "per_proxy_per_selected_term", 编码: 0, 名称: "代理／周期" }
        ] },
        { 编号: "price_role", 名称: "价格角色", 选项: [
          { 值: "supplier_purchase_cost", 编码: 0, 名称: "供应商采购成本" }
        ] },
        { 编号: "price", 名称: "价格" },
        { 编号: "status", 名称: "状态", 选项: [{ 值: "active", 名称: "启用" }] }
      ],
      数据: [[0, 0, 0, 4.8, "active"]]
    }]
  };
  // A mismatched row width must remain untouched rather than being partially transformed.
  raw.data[0].数据 = [[0, 0, 4.8]];
  assert.equal(formatUstResourceDiscoveryResult(raw), raw);
  raw.data[0].数据 = [[0, 0, 0, 4.8, "active"], [0, 99, 0, 5.2, "active"]];

  const formatted = formatUstResourceDiscoveryResult(raw);
  assert.equal(formatted.request_id, "req-1");
  const collection = formatted.data[0];
  assert.equal(collection.记录数, 2);
  assert.deepEqual(collection.记录[0].规格.region, { 名称: "美国", 值: "US" });
  assert.deepEqual(collection.记录[0].数据.purchase_unit, {
    编码: 0, 值: "per_proxy_per_selected_term", 名称: "代理／周期"
  });
  assert.deepEqual(collection.记录[0].数据.price_role, {
    编码: 0, 值: "supplier_purchase_cost", 名称: "供应商采购成本"
  });
  assert.equal(collection.记录[0].数据.price, 4.8);
  assert.deepEqual(collection.记录[0].数据.status, { 值: "active", 名称: "启用" });
  assert.equal(collection.记录[1].数据.purchase_unit, 99, "unknown integer codes stay unchanged");
  assert.equal(collection.记录[1].数据.price_role.值, "supplier_purchase_cost");
  assert.equal(collection.记录[1].数据.price, 5.2);
  assert.equal("规格定义" in collection, false);
  assert.equal("数据列定义" in collection, false);
});

test("non-unified UST responses are preserved unchanged", () => {
  const raw = { status: "ok", items: [1, 2, 3] };
  assert.equal(formatUstResourceDiscoveryResult(raw), raw);
});
