import assert from "node:assert/strict";
import test from "node:test";
import { allowRequest, isForeignRequest } from "../src/lib/turn-access";
import { GET } from "../src/app/api/turn/route";

test("limits each client per minute without affecting others", () => {
  for (let i = 0; i < 20; i++) assert.equal(allowRequest("a", 1_000), true);
  assert.equal(allowRequest("a", 1_000), false);
  assert.equal(allowRequest("b", 1_000), true);
  assert.equal(allowRequest("a", 61_001), true);
});

test("refuses other sites but accepts the site itself and the desktop main process", () => {
  const foreign = (headers: Record<string, string>) => isForeignRequest(new Headers({ host: "lumen.example", ...headers }));
  assert.equal(foreign({}), false);
  assert.equal(foreign({ origin: "https://lumen.example", "sec-fetch-site": "same-origin" }), false);
  assert.equal(foreign({ origin: "https://evil.example" }), true);
  assert.equal(foreign({ origin: "null" }), true);
  assert.equal(foreign({ "sec-fetch-site": "cross-site" }), true);
});

test("the route enforces both rules and never lets credentials be cached", async () => {
  const get = (headers: Record<string, string>) => GET(new Request("https://lumen.example/api/turn", { headers }));
  assert.equal((await get({ origin: "https://evil.example" })).status, 403);
  const ok = await get({ "x-forwarded-for": "9.9.9.9" });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  for (let i = 0; i < 19; i++) await get({ "x-forwarded-for": "9.9.9.9" });
  assert.equal((await get({ "x-forwarded-for": "9.9.9.9" })).status, 429);
});
