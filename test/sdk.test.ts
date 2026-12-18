import { expect, it } from "vitest";
import whole from "../../conformance.json" with { type: "json" };
import vectors from "../../flags-v2-vectors.json" with { type: "json" };
import {
  Bivrotha,
  bucket,
  type Decision,
  type EvalContext,
  evaluateWith,
  type Flag,
  type Storage,
} from "../src/index";

const mem = (m = new Map<string, string>()): Storage & { m: Map<string, string> } => ({
  m,
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

function edge(status = 200) {
  const got: { url: string; body: { events: Record<string, unknown>[] } }[] = [];
  const f: typeof fetch = async (u, init) => {
    got.push({ url: String(u), body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status });
  };
  return { got, f };
}

it("sends nothing before consent is set, then flushes with wire shape", async () => {
  const s = mem();
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f, endpoint: "https://e/" });
  await c.track("a");
  await c.flush();
  expect(e.got).toHaveLength(0);
  expect(s.m.size).toBe(0);
  await c.setConsent("granted");
  expect(e.got).toHaveLength(1);
  expect(e.got[0]?.url).toBe("https://e/v1/batch?k=pk");
  const ev = e.got[0]?.body.events[0] as Record<string, never>;
  expect(ev.eventName).toBe("a");
  expect(ev.provenance).toMatchObject({ sdk: "bivrotha-react-native" });
});

it("denied drops events", async () => {
  const s = mem();
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c.setConsent("denied");
  await c.track("a");
  await c.setConsent("granted");
  expect(e.got).toHaveLength(0);
});

it("disk queue survives restart", async () => {
  const s = mem();
  const down: typeof fetch = async () => {
    throw new Error("offline");
  };
  const c1 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: down });
  await c1.setConsent("granted");
  await c1.track("a");
  await c1.track("b");
  const e = edge();
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c2.setConsent("granted");
  expect(e.got[0]?.body.events.map((x) => x.eventName)).toEqual(["a", "b"]);
  expect(JSON.parse(s.m.get("bvr_q") ?? "x")).toEqual([]);
});

it("keeps queue on 5xx, drops on 4xx", async () => {
  const s = mem();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(503).f });
  await c.setConsent("granted");
  await c.track("a");
  await c.flush();
  expect(JSON.parse(s.m.get("bvr_q") ?? "[]")).toHaveLength(1);
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(400).f });
  await c2.setConsent("granted");
  expect(JSON.parse(s.m.get("bvr_q") ?? "[]")).toHaveLength(0);
});

it("revoke purges storage and notifies", async () => {
  const s = mem();
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(503).f });
  await c.setConsent("granted");
  await c.track("a");
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c2.setConsent("granted");
  await c2.track("b");
  await c2.setConsent("denied");
  expect(s.m.has("bvr_q")).toBe(false);
  expect(s.m.has("bvr_aid")).toBe(false);
  expect(e.got.at(-1)?.body.events[0]?.eventName).toBe("consent.revoke");
});

it("identify scopes later events to the account", async () => {
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f });
  await c.setConsent("granted");
  await c.identify("acct-1");
  await c.flush();
  const ev = e.got[0]?.body.events[0] as Record<string, Record<string, string>>;
  expect(ev?.subject?.accountId).toBe("acct-1");
  expect(ev?.subject?.propertyIdScoped).toMatch(/^[0-9a-f-]{36}$/);
});

// The mobile section of the one conformance file, shared with every mobile SDK: sdk/conformance.json
type Step = { do: string; name?: string; state?: string; times?: number };
const shared = whole.mobile as unknown as {
  invariants: { eventId: string; purpose: string; schemaVersion: number };
  bucket: { salt: string; flag: string; subject: string; value: string }[];
  cases: {
    name: string;
    steps: Step[];
    expect: {
      sent?: string[][];
      sentCounts?: number[];
      path?: string;
      storageEmpty?: boolean;
      queueEmpty?: boolean;
    };
  }[];
};

it.each(shared.cases)("conformance: $name", async ({ steps, expect: want }) => {
  const s = mem();
  const sent: { url: string; events: Record<string, unknown>[] }[] = [];
  let net = "ok";
  const f: typeof fetch = async (u, init) => {
    if (net === "offline") throw new Error("offline");
    if (net === "503") return new Response("", { status: 503 });
    const body = JSON.parse(String(init?.body)) as { events: Record<string, unknown>[] };
    sent.push({ url: String(u), events: body.events });
    return new Response("{}", { status: 200 });
  };
  const mk = () => new Bivrotha({ propertyKey: "pk", storage: s, fetch: f, endpoint: "https://e" });
  let c = mk();
  for (const st of steps) {
    if (st.do === "track")
      for (let i = 0; i < (st.times ?? 1); i++) await c.track(st.name as string);
    else if (st.do === "flush") await c.flush();
    else if (st.do === "consent") await c.setConsent(st.state as "granted" | "denied");
    else if (st.do === "net") net = st.state as string;
    else if (st.do === "restart") c = mk();
    else throw new Error(`unknown step ${st.do}`);
  }
  if (want.sent) expect(sent.map((x) => x.events.map((e) => e.eventName))).toEqual(want.sent);
  if (want.sentCounts) expect(sent.map((x) => x.events.length)).toEqual(want.sentCounts);
  if (want.path) expect(sent[0]?.url).toBe(`https://e${want.path}`);
  if (want.storageEmpty) expect(s.m.size).toBe(0);
  if (want.queueEmpty) expect(JSON.parse(s.m.get("bvr_q") ?? "[]")).toEqual([]);
  const inv = shared.invariants;
  for (const e of sent.flatMap((x) => x.events)) {
    expect(e.eventId).toMatch(new RegExp(inv.eventId));
    expect(e.purposes).toContain(inv.purpose);
    expect(e.schemaVersion).toBe(inv.schemaVersion);
  }
});

it.each(shared.bucket)(
  "conformance: bucket($salt, $flag, $subject)",
  ({ salt, flag, subject, value }) => {
    expect(bucket(salt, flag, subject).toFixed(12)).toBe(value);
  },
);

// Flags ruleset v2, shared with the engine and every SDK: sdk/flags-v2-vectors.json
const v2 = vectors as unknown as {
  bucket: { salt: string; flag: string; subject: string; value: string }[];
  flags: Flag[];
  cases: { name: string; flag: string; ctx: EvalContext; expect: Decision }[];
};
it.each(v2.bucket)("flags v2: bucket($salt, $flag, $subject)", (b) => {
  expect(bucket(b.salt, b.flag, b.subject).toFixed(12)).toBe(b.value);
});
it.each(v2.cases)("flags v2: $name", (c) => {
  expect(evaluateWith(v2.flags.find((f) => f.key === c.flag) as Flag, c.ctx)).toEqual(c.expect);
});

it("alias, group ($group_id), kill switch, account cap, profile and preferences", async () => {
  const s = mem();
  const calls: { url: string; method: string; body?: string | undefined }[] = [];
  let cfg: Record<string, unknown> = { maxAccountsPerDevice: 2 };
  const f: typeof fetch = async (u, init) => {
    const url = String(u);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
    if (url.includes("/v1/sdk-config")) return new Response(JSON.stringify(cfg));
    if (url.includes("/preferences")) return new Response('{"values":{"tone":"short"}}');
    if (url.includes("/v1/profiles/")) return new Response('{"known":true}');
    return new Response("{}");
  };
  const c = new Bivrotha({
    propertyKey: "pk",
    storage: s,
    fetch: f,
    endpoint: "https://e",
    batchSize: 1,
  });
  await c.setConsent("granted");
  await c.refreshConfig();
  const first = c.anonymousId;
  await c.alias("old-anon");
  await c.group("acme", { plan: "pro" });
  await c.identify("a1");
  await c.identify("a2");
  expect(c.anonymousId).toBe(first);
  await c.identify("a3"); // third account on a cap of 2: fresh anonymous id
  expect(c.anonymousId).not.toBe(first);
  const sent = calls
    .filter((x) => x.url.includes("/v1/batch"))
    .map((x) => JSON.parse(x.body ?? "{}"));
  const ev = sent.flatMap((b) => b.events) as {
    eventName: string;
    attributes: Record<string, unknown>;
  }[];
  expect(ev.find((e) => e.eventName === "alias")?.attributes.previousId).toBe("old-anon");
  expect(ev.find((e) => e.eventName === "identify")?.attributes.$group_id).toBe("acme");
  expect(await c.profile()).toBeNull(); // no personalization yet
  await c.setPersonalization(true);
  expect(await c.profile({ explain: true })).toEqual({ known: true });
  expect(calls.at(-1)?.url).toContain("explain=1");
  expect(await c.preferences.set({ tone: "short" })).toEqual({ values: { tone: "short" } });
  expect(calls.at(-1)?.method).toBe("PUT");
  cfg = { enabled: false };
  await c.refreshConfig();
  const n = calls.length;
  await c.track("x");
  await c.flush();
  expect(calls.length).toBe(n);
});

type LookalikeCase = {
  name: string;
  call: { op: string; seed?: string; context?: Record<string, unknown>; options?: object };
  request?: unknown;
  response?: unknown;
  result?: unknown;
  error?: boolean;
};
it.each((whole as unknown as { lookalike: { cases: LookalikeCase[] } }).lookalike.cases)(
  "conformance lookalike: $name",
  async (c) => {
    const seen: unknown[] = [];
    const f: typeof fetch = async (u, init) => {
      seen.push({
        method: init?.method,
        path: new URL(String(u)).pathname,
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify(c.response ?? {}));
    };
    const bv = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: f, endpoint: "https://e" });
    const run = () =>
      c.call.op === "lookalike"
        ? bv.lookalike(c.call.context, c.call.options)
        : bv.lookalikeScore(c.call.seed ?? "", c.call.options);
    // publishable keys never name a known user: the SDK refuses accountId before any request
    const known = JSON.stringify(c.call.options ?? {}).includes('"accountId"');
    if (c.error || known) {
      await expect(run()).rejects.toThrow();
      expect(seen).toEqual([]);
      return;
    }
    expect(await run()).toEqual(c.result);
    expect(seen).toEqual([c.request]);
  },
);
