import test from "node:test";
import assert from "node:assert/strict";
import { fetchTurnServers } from "../electron/turn";

test("asks the deployed site for relay servers", async (t) => {
  const servers = [{ urls: "turn:relay.example", username: "u", credential: "c" }];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "https://lumen.example/api/turn");
    return Response.json({ iceServers: servers });
  });
  assert.deepEqual(await fetchTurnServers("https://lumen.example"), servers);
});

test("returns nothing, instead of failing the room, on errors", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  assert.deepEqual(await fetchTurnServers("https://lumen.example"), []);
  mock.mock.mockImplementation(async () => new Response("", { status: 429 }));
  assert.deepEqual(await fetchTurnServers("https://lumen.example"), []);
  mock.mock.mockImplementation(async () => Response.json(null));
  assert.deepEqual(await fetchTurnServers("https://lumen.example"), []);
});
