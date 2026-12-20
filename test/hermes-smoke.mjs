// The Hermes floor on plain Node (DX-Q9): loads the built package with no crypto, no TextEncoder and
// no Intl, and runs consent -> track -> flush against a stub fetch. Covers the fallbacks a React
// Native 0.70 runtime needs (Math.random ids, no UTF-8 encoder, no time zone) without an emulator.
// Run after `npm run build`: node test/hermes-smoke.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Bivrotha } = require("../dist/index.js");

for (const name of ["crypto", "TextEncoder", "TextDecoder", "Intl"]) {
  delete globalThis[name];
  assert.equal(globalThis[name], undefined, `${name} is still defined`);
}

const store = new Map();
const storage = {
  getItem: async (k) => store.get(k) ?? null,
  setItem: async (k, v) => void store.set(k, v),
  removeItem: async (k) => void store.delete(k),
};
const batches = [];
// a plain object, not a Response: the runtime under test has no web-platform classes to lean on
const answer = (status, body = "{}") => ({
  ok: status < 300,
  status,
  headers: { get: () => null },
  json: async () => JSON.parse(body),
  text: async () => body,
});
const fetchStub = async (url, init) => {
  if (String(url).includes("/v1/batch")) batches.push(JSON.parse(init.body));
  return answer(200);
};

const bv = new Bivrotha({
  propertyKey: "bvp_smoke",
  storage,
  fetch: fetchStub,
  endpoint: "https://edge.invalid",
  remoteConfig: false,
});
await bv.setConsent(["analytics"]);
await bv.track("smoke_event", { n: 1 });
const r = await bv.flush();

const events = batches.flatMap((b) => b.events);
assert.equal(r.pending, 0);
assert.ok(
  events.some((e) => e.eventName === "smoke_event"),
  "the event was not sent",
);
for (const e of events) {
  assert.match(
    e.eventId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    "event id is not a UUIDv7",
  );
  assert.equal(e.context?.timezone, undefined);
}
console.log("hermes-smoke: ok");
