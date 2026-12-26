import { expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";

// The shared cases (sdk/conformance.d/ev-p7.json) for visitorTokenProvider (EV-23).
type Answer = number | { status: number; error: string };
type Case = {
  name: string;
  sdks?: string[];
  provider: string[] | null;
  responses: Answer[];
  writes?: number;
  expect: {
    requests: number;
    visitorHeaders: (string | null)[];
    providerCalls: number;
    providerArgIsAnonymousId?: boolean;
    queued: number;
  };
};
const cases = (whole as unknown as { writeProof: { cases: Case[] } }).writeProof.cases.filter(
  (c) => !c.sdks || c.sdks.includes("react-native"),
);

const storage = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

for (const c of cases) {
  it(`write proof: ${c.name}`, async () => {
    let n = 0;
    let accept = false;
    const batches: (string | null)[] = [];
    const f: typeof fetch = async (u, init) => {
      if (!String(u).includes("/v1/batch")) return new Response("{}", { status: 200 });
      const h = (init?.headers ?? {}) as Record<string, string>;
      batches.push(h["X-Bivrotha-Visitor"] ?? null);
      const a = accept ? 202 : (c.responses[n++] ?? 202);
      return typeof a === "number"
        ? new Response("{}", { status: a })
        : new Response(JSON.stringify({ error: a.error, retryable: false }), { status: a.status });
    };
    let calls = 0;
    const args: string[] = [];
    const bv = new Bivrotha({
      propertyKey: "pk",
      storage: storage(),
      fetch: f,
      endpoint: "https://e/",
      ...(c.provider
        ? {
            visitorTokenProvider: async (id: string) => {
              args.push(id);
              return c.provider?.[calls++] ?? "v1.99999999999.extra";
            },
          }
        : {}),
    });
    await bv.setConsent("granted");
    for (let i = 0; i < (c.writes ?? 1); i++) {
      await bv.track("a");
      await bv.flush();
    }
    expect(batches.length).toBe(c.expect.requests);
    expect(batches).toEqual(c.expect.visitorHeaders);
    expect(calls).toBe(c.expect.providerCalls);
    if (c.expect.providerArgIsAnonymousId) expect(args).toEqual([bv.anonymousId]);
    accept = true;
    await bv.flush();
    expect(batches.length - c.expect.requests).toBe(c.expect.queued);
    bv.destroy();
  });
}
