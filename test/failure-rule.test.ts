import { afterEach, expect, it, vi } from "vitest";
import { Bivrotha, type SdkError, type Storage } from "../src/index";

afterEach(() => vi.useRealTimers());

const mem = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};
const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const errorBody = (status: number, error: string) =>
  new Response(JSON.stringify({ error, requestId: "req_1" }), { status });

async function mk(
  answer: (init?: RequestInit) => Promise<Response>,
  o: { throwOnError?: boolean; recommendTimeoutMs?: number } = {},
) {
  const bodies: unknown[] = [];
  const errors: SdkError[] = [];
  const f = vi.fn<typeof fetch>(async (u, init) => {
    if (!new URL(String(u)).pathname.endsWith("/v1/recommend")) return new Response("{}");
    bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined);
    return answer(init);
  });
  const c = new Bivrotha({
    propertyKey: "pk",
    storage: mem(),
    fetch: f,
    endpoint: "https://e",
    logger: quiet,
    remoteConfig: false,
    onError: (e) => errors.push(e),
    ...o,
  });
  await c.setConsent("granted");
  await c.setPersonalization(true);
  return { c, f, bodies, errors };
}

it("a 503 resolves an empty list with fallback unavailable, after one request", async () => {
  const m = await mk(async () => errorBody(503, "recommend_unavailable"));
  const r = await m.c.recommendations({ slot: "home" });
  expect(r).toMatchObject({
    items: [],
    fallback: "unavailable",
    personalized: false,
    error: { status: 503, code: "recommend_unavailable" },
  });
  expect(m.bodies).toHaveLength(1);
  expect(m.errors.map((e) => e.kind)).toEqual(["recommend"]);
});

it("a 429 resolves the same way", async () => {
  const m = await mk(async () => errorBody(429, "rate_limited"));
  expect((await m.c.recommendations({ slot: "home" })).error?.status).toBe(429);
  expect(m.bodies).toHaveLength(1);
});

it("a fetch that never answers resolves after the timeout with code timeout", async () => {
  const m = await mk(() => new Promise<Response>(() => {}));
  vi.useFakeTimers();
  const p = m.c.recommendations({ slot: "home", timeoutMs: 100 });
  await vi.advanceTimersByTimeAsync(101);
  const r = await p;
  expect(r.fallback).toBe("unavailable");
  expect(r.error).toEqual({ status: 0, code: "timeout" });
  expect(m.bodies).toHaveLength(1);
});

for (const [status, code] of [
  [400, "invalid_request"],
  [401, "unauthorized"],
  [403, "server_only"],
  [404, "unknown_slot"],
  [413, "too_large"],
  [421, "wrong_region"],
] as const) {
  it(`a ${status} throws`, async () => {
    const m = await mk(async () => errorBody(status, code));
    await expect(m.c.recommendations({ slot: "home" })).rejects.toMatchObject({ status, code });
  });
}

it("throwOnError restores throwing, per client and per call", async () => {
  const m = await mk(async () => errorBody(503, "recommend_unavailable"), { throwOnError: true });
  await expect(m.c.recommendations({ slot: "home" })).rejects.toMatchObject({ status: 503 });
  expect((await m.c.recommendations({ slot: "home", throwOnError: false })).fallback).toBe(
    "unavailable",
  );
  const soft = await mk(async () => errorBody(503, "recommend_unavailable"));
  await expect(
    soft.c.recommendations({ slot: "home", throwOnError: true }),
  ).rejects.toMatchObject({ status: 503 });
});

it("the request carries the timeout less 50 ms: 300 by default, then the client's, then the call's", async () => {
  const ok = async () => new Response(JSON.stringify({ items: [] }));
  const a = await mk(ok);
  await a.c.recommendations({ slot: "home" });
  expect(a.bodies.at(-1)).toMatchObject({ timeoutMs: 250 });
  const b = await mk(ok, { recommendTimeoutMs: 1000 });
  await b.c.recommendations({ slot: "home" });
  expect(b.bodies.at(-1)).toMatchObject({ timeoutMs: 950 });
  await b.c.recommendations({ slot: "home", timeoutMs: 2000 });
  expect(b.bodies.at(-1)).toMatchObject({ timeoutMs: 1950 });
  expect(b.bodies.at(-1)).not.toHaveProperty("throwOnError");
});
