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

test("legacy and malformed tool IDs are rejected rather than routed to legacy commands", () => {
  for (const toolId of ["purchase", "resource.renew", "../purchase", "--help", ""]) {
    assert.throws(() => ustCliArgsForTool(toolId));
  }
});
