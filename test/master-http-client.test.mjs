import test from "node:test";
import assert from "node:assert/strict";
import { MasterHttpClient } from "../dist/http/master-http-client.js";

function setup(fetcher) {
  const registry = { get(id) { return id === "primary" ? { id, baseUrl: "https://master.example/sui" } : undefined; } };
  const auth = {
    calls: 0, recoveries: 0,
    async getAccessToken() { this.calls += 1; return "old-token"; },
    async recoverAfterUnauthorized() { this.recoveries += 1; return "new-token"; }
  };
  return { client: new MasterHttpClient(registry, auth, fetcher), auth };
}

test("preserves a configured base path and serializes query values", async () => {
  let requested;
  const { client } = setup(async url => {
    requested = new URL(url);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  });
  await client.request("primary", { method: "GET", path: "/api/items", query: { tag: ["a", "b"] } });
  assert.equal(requested.pathname, "/sui/api/items");
  assert.deepEqual(requested.searchParams.getAll("tag"), ["a", "b"]);
});

test("does not refresh or retry a 403 response", async () => {
  const { client, auth } = setup(async () => new Response("{}", { status: 403 }));
  const response = await client.request("primary", { method: "GET", path: "/api/items" });
  assert.equal(response.status, 403);
  assert.equal(auth.recoveries, 0);
});

test("recovers once after 401 and replays the original request once", async () => {
  let calls = 0;
  const { client, auth } = setup(async (_url, init) => {
    calls += 1;
    assert.match(init.headers.Authorization, calls === 1 ? /old-token/ : /new-token/);
    return new Response("{}", { status: calls === 1 ? 401 : 200 });
  });
  const response = await client.request("primary", { method: "GET", path: "/api/items" });
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  assert.equal(auth.recoveries, 1);
});

test("rejects path traversal before making an authenticated request", async () => {
  const { client, auth } = setup(async () => new Response("{}", { status: 200 }));
  await assert.rejects(client.request("primary", { method: "GET", path: "/api/items/%252e%252e/admin" }), /路径无效/);
  assert.equal(auth.calls, 0);
});
