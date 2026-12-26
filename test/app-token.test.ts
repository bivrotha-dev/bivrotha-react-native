import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { APP_TOKEN_HEADER } from "../src/app-token";
import { Bivrotha, type Storage } from "../src/index";

const store = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};
const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * An edge in mode `attested`: it answers the challenge and the token routes and accepts a batch
 * only with the token it last issued (`valid`).
 */
function edge(opts: { ttlMs?: number; refuseToken?: number } = {}) {
  const calls: { path: string; headers: Record<string, string>; body?: unknown }[] = [];
  let issued = 0;
  let valid = "";
  const f: typeof fetch = async (u, init) => {
    const url = new URL(String(u));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      path: url.pathname,
      headers,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    if (url.pathname.endsWith("/sdk-config")) return new Response("{}");
    if (url.pathname === "/v1/app-tokens/challenge")
      return new Response(JSON.stringify({ challenge: `ch${calls.length}` }));
    if (url.pathname === "/v1/app-tokens") {
      issued++;
      if (issued === opts.refuseToken)
        return new Response(JSON.stringify({ error: "attestation_invalid" }), { status: 403 });
      valid = `bvat_1.${issued}`;
      return new Response(
        JSON.stringify({ token: valid, expiresAt: iso(Date.now() + (opts.ttlMs ?? 3_600_000)) }),
      );
    }
    const sent = headers[APP_TOKEN_HEADER];
    if (!sent)
      return new Response(JSON.stringify({ error: "app_token_required" }), { status: 401 });
    if (sent !== valid)
      return new Response(JSON.stringify({ error: "app_token_invalid" }), { status: 403 });
    return new Response("{}", { status: 202 });
  };
  return { calls, f, expire: () => (valid = "") };
}

const attestor = () => {
  const seen: string[] = [];
  return {
    seen,
    attest: async (challenge: string) => {
      seen.push(challenge);
      return { platform: "ios" as const, attestation: "AAEC", keyId: `k${seen.length}` };
    },
  };
};

const client = (e: ReturnType<typeof edge>, a: ReturnType<typeof attestor>) =>
  new Bivrotha({
    recordConsent: false, // this test does not read the consent write (CS-27)
    propertyKey: "bvp_x",
    storage: store(),
    fetch: e.f,
    endpoint: "https://e",
    appId: "com.example.app",
    attest: a.attest,
    logger: quiet,
    remoteConfig: false,
  });

const batches = (e: ReturnType<typeof edge>) => e.calls.filter((c) => c.path === "/v1/batch");

describe("app attestation (CS-80)", () => {
  it("exchanges the platform proof for a token once and sends it with the app id", async () => {
    const e = edge();
    const a = attestor();
    const c = client(e, a);
    await c.setConsent("granted");
    await c.track("one");
    await c.flush();
    await c.track("two");
    await c.flush();
    expect(a.seen).toHaveLength(1); // cached for the second batch
    const token = e.calls.find((x) => x.path === "/v1/app-tokens");
    expect(token?.body).toMatchObject({
      platform: "ios",
      attestation: "AAEC",
      keyId: "k1",
      challenge: a.seen[0],
    });
    expect(batches(e)).toHaveLength(2);
    for (const b of batches(e)) {
      expect(b.headers[APP_TOKEN_HEADER]).toBe("bvat_1.1");
      expect(b.headers["X-Bivrotha-App"]).toBe("com.example.app");
    }
    // the exchange itself carries the app id and no token
    for (const x of e.calls.filter((y) => y.path.startsWith("/v1/app-tokens"))) {
      expect(x.headers["X-Bivrotha-App"]).toBe("com.example.app");
      expect(x.headers[APP_TOKEN_HEADER]).toBeUndefined();
    }
  });

  it("reports a failed attestation and still sends, so the edge's refusal is the answer", async () => {
    const e = edge({ refuseToken: 1 });
    const a = attestor();
    const errors: string[] = [];
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "bvp_x",
      storage: store(),
      fetch: e.f,
      endpoint: "https://e",
      appId: "com.example.app",
      attest: a.attest,
      logger: quiet,
      remoteConfig: false,
      onError: (err) => errors.push(err.kind),
    });
    await c.setConsent("granted");
    await c.track("one");
    await c.flush();
    expect(errors).toContain("attest");
    expect(batches(e)[0]?.headers[APP_TOKEN_HEADER]).toBeUndefined();
  });

  it("without the option nothing is exchanged and no token is sent", async () => {
    const e = edge();
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "bvp_x",
      storage: store(),
      fetch: e.f,
      endpoint: "https://e",
      logger: quiet,
      remoteConfig: false,
    });
    await c.setConsent("granted");
    await c.track("one");
    await c.flush();
    expect(e.calls.some((x) => x.path.startsWith("/v1/app-tokens"))).toBe(false);
    expect(batches(e)[0]?.headers[APP_TOKEN_HEADER]).toBeUndefined();
    expect(batches(e)[0]?.headers["X-Bivrotha-App"]).toBeUndefined(); // no app id known in this runtime
  });
});

type Case = {
  name: string;
  appId: string;
  ttlSeconds?: number;
  steps: { do: string; name?: string; state?: "granted" | "denied" }[];
  expect: {
    exchanges: number;
    tokens: string[];
    appHeader: string;
    exchangeRequests?: Record<string, unknown>[];
  };
};

describe("conformance: appTokens", () => {
  const cases = (whole as unknown as { appTokens: { cases: Case[] } }).appTokens.cases;
  for (const c of cases)
    it(c.name, async () => {
      const e = edge({ ttlMs: (c.ttlSeconds ?? 3600) * 1000 });
      const a = attestor();
      const client = new Bivrotha({
        recordConsent: false, // this test does not read the consent write (CS-27)
        propertyKey: "bvp_x",
        storage: store(),
        fetch: e.f,
        endpoint: "https://e",
        appId: c.appId,
        attest: a.attest,
        logger: quiet,
        remoteConfig: false,
      });
      for (const s of c.steps) {
        if (s.do === "consent") await client.setConsent(s.state ?? "granted");
        else if (s.do === "track") await client.track(s.name ?? "a");
        else if (s.do === "flush") await client.flush();
        else if (s.do === "expire") e.expire();
      }
      expect(a.seen).toHaveLength(c.expect.exchanges);
      expect(batches(e).map((b) => b.headers[APP_TOKEN_HEADER])).toEqual(c.expect.tokens);
      for (const x of e.calls) expect(x.headers["X-Bivrotha-App"]).toBe(c.expect.appHeader);
      const sent = e.calls.filter((x) => x.path === "/v1/app-tokens").map((x) => x.body);
      for (const [i, want] of (c.expect.exchangeRequests ?? []).entries())
        expect(sent[i]).toMatchObject({ ...want, challenge: a.seen[i] });
    });
});
