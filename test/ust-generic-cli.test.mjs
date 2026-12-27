import test from "node:test";
import assert from "node:assert/strict";
import { ustCliArgsForTool } from "../dist/ust/ust-tool-catalog.js";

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
