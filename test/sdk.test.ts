import { afterEach, describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import vectors from "../testdata/flags-v2-vectors.json" with { type: "json" };
import {
  type Actor,
  type AppStateLike,
  attachLifecycle,
  attributionFromUrl,
  Bivrotha,
  BivrothaError,
  backgroundFlush,
  bucket,
  type Decision,
  type EvalContext,
  evaluateWith,
  type Flag,
  mmkvStorage,
  type RemoteConfig,
  redact,
  rejectReason,
  routeTracker,
  type SdkError,
  type Storage,
  sqliteStorage,
  toRecItem,
  type WireEvent,
} from "../src/index";
import { unwire } from "./wire";

type Mem = Storage & { m: Map<string, string>; reads: string[]; writes: string[] };
/** In-memory storage that records the keys it reads and writes. */
const mem = (m = new Map<string, string>()): Mem => {
  const s: Mem = {
    m,
    reads: [],
    writes: [],
    getItem: async (k) => {
      s.reads.push(k);
      return m.get(k) ?? null;
    },
    setItem: async (k, v) => {
      s.writes.push(k);
      m.set(k, v);
    },
    removeItem: async (k) => void m.delete(k),
  };
  return s;
};

/** Events on disk, oldest first: the chunks from the index's head to its tail. */
function queued(m: Map<string, string>): { eventName: string }[] {
  const i = JSON.parse(m.get("bvr_qi") ?? '{"h":0,"t":-1}') as { h: number; t: number };
  const out: { eventName: string }[] = [];
  for (let seq = i.h; seq <= i.t; seq++) out.push(...JSON.parse(m.get(`bvr_q:${seq}`) ?? "[]"));
  return out;
}
const chunkKeys = (m: Map<string, string>) => [...m.keys()].filter((k) => k.startsWith("bvr_q:"));

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
// not a batch: the remote config read and the consent write (CS-27) both answer {} and are not recorded
const isConfig = (u: unknown) =>
  String(u).includes("/v1/sdk-config") || String(u).includes("/v1/consent/self");

/** A recording edge: batches answer `status`; the remote config is `cfg` and is not recorded. */
function edge(status = 200, cfg: RemoteConfig = {}) {
  const got: { url: string; body: { events: WireEvent[] } }[] = [];
  const self: { method?: string | undefined; body: unknown }[] = []; // PUT and DELETE /v1/consent/self
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) {
      self.push({ method: init?.method, body: JSON.parse(String(init?.body)) });
      return new Response("{}", { status: 202 });
    }
    if (isConfig(u)) return new Response(JSON.stringify(cfg));
    got.push({ url: String(u), body: unwire(JSON.parse(String(init?.body))) });
    return new Response("{}", { status });
  };
  return { got, self, f };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
  const ev = e.got[0]?.body.events[0];
  expect(ev?.eventName).toBe("a");
  expect(ev?.provenance).toMatchObject({ sdk: "bivrotha-react-native" });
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
  const c1 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: down, logger: quiet });
  await c1.setConsent("granted");
  await c1.track("a");
  await c1.track("b");
  c1.destroy();
  const e = edge();
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c2.setConsent("granted");
  expect(e.got[0]?.body.events.map((x) => x.eventName)).toEqual(["a", "b"]);
  expect(queued(s.m)).toEqual([]);
  expect(chunkKeys(s.m)).toEqual([]);
});

it("keeps queue on 5xx, drops on 4xx", async () => {
  const s = mem();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(503).f, logger: quiet });
  await c.setConsent("granted");
  await c.track("a");
  await c.flush();
  c.destroy();
  expect(queued(s.m)).toHaveLength(1);
  const errors: SdkError[] = [];
  const c2 = new Bivrotha({
    propertyKey: "pk",
    storage: s,
    logger: quiet,
    onError: (e) => errors.push(e),
    fetch: async (u) =>
      isConfig(u) || String(u).includes("/v1/consent/self")
        ? new Response("{}")
        : new Response('{"error":"invalid_event"}', { status: 400 }),
  });
  await c2.setConsent("granted");
  expect(queued(s.m)).toHaveLength(0);
  // a permanent 4xx is reported with the status and the edge's error code, not dropped silently
  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatchObject({ kind: "send", events: 1, status: 400, code: "invalid_event" });
  expect(errors[0]?.error).toBeInstanceOf(BivrothaError);
});

it("revoke purges storage and notifies", async () => {
  const s = mem();
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(503).f, logger: quiet });
  await c.setConsent("granted");
  await c.track("a");
  c.destroy();
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c2.setConsent("granted");
  await c2.track("b");
  await c2.setConsent("denied");
  expect([...s.m.keys()]).toEqual([]); // queue index, chunks, config cache, ids: all gone
  // the withdrawal is DELETE /v1/consent/self (CS-27), not a consent.revoke event
  expect(e.self.at(-1)).toMatchObject({ method: "DELETE" });
  expect(e.got.flatMap((x) => x.body.events).map((x) => x.eventName)).not.toContain(
    "consent.revoke",
  );
});

it("withdrawing personalization tells the edge that purpose only and keeps the queue (CS-35)", async () => {
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, logger: quiet });
  await c.setConsent("granted");
  await c.setPersonalization(true);
  await c.setPersonalization(false);
  // with recordConsent (the default) the denial is written to /v1/consent/self, no notice event
  expect(e.self.at(-1)).toMatchObject({
    method: "PUT",
    body: { purposes: { personalization: false } },
  });
  expect(e.got.flatMap((x) => x.body.events).map((x) => x.eventName)).not.toContain(
    "consent.revoke",
  );
  expect(c.consent).toBe("granted");
});

it("without recordConsent a partial withdrawal is a consent.revoke notice for that purpose (CS-35)", async () => {
  const e = edge();
  const c = new Bivrotha({
    propertyKey: "pk",
    storage: mem(),
    fetch: e.f,
    logger: quiet,
    recordConsent: false,
  });
  await c.setConsent("granted");
  await c.setPersonalization(true);
  await c.setPersonalization(false);
  const notice = e.got.flatMap((x) => x.body.events).find((x) => x.eventName === "consent.revoke");
  expect(notice?.attributes.purposes).toEqual(["personalization"]);
  expect(c.consent).toBe("granted");
  e.got.length = 0;
  await c.setPersonalization(false); // already off: nothing to tell
  expect(e.got).toEqual([]);
});

it("identify scopes later events to the account", async () => {
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f });
  await c.setConsent("granted");
  await c.identify("acct-1");
  await c.flush();
  const ev = e.got[0]?.body.events[0];
  expect(ev?.subject.accountId).toBe("acct-1");
  expect(ev?.subject.propertyIdScoped).toMatch(/^[0-9a-f-]{36}$/);
});

// The mobile section of the one conformance file, shared with every mobile SDK: sdk/conformance.json
type Step = {
  do: string;
  name?: string;
  state?: string;
  times?: number;
  ms?: number;
  actor?: Actor;
  consent?: string[];
};
type RuleVector = {
  name: string;
  config: RemoteConfig;
  sdkVersion: string;
  visitor: string;
  sampleRate?: number;
  events: { name: string; attributes?: Record<string, unknown> }[];
  expect: { name: string; attributes: Record<string, unknown> }[];
};
const shared = whole.mobile as unknown as {
  invariants: { eventId: string; purpose: string; schemaVersion: number | null };
  bucket: { salt: string; flag: string; subject: string; value: string }[];
  rules: RuleVector[];
  cases: {
    name: string;
    requires?: string[];
    sdks?: string[];
    steps: Step[];
    expect: {
      sent?: string[][];
      sentCounts?: number[];
      path?: string;
      storageEmpty?: boolean;
      queueEmpty?: boolean;
      errors?: string[];
      /** Groups of event names: one `context.sessionId` inside a group, a different one per group. */
      sessions?: string[][];
      actors?: Record<string, Actor | null>;
      /** Every batch carries a batch-level `sentAt` (RFC 3339). */
      batchSentAt?: boolean;
      /** Every event's batch was sent at least this many ms after the event happened. */
      sentAfterOccurredMs?: number;
      /** EV-20: the wire body of the first batch has these keys in `defaults`; its events omit these keys. */
      wire?: { defaults?: string[]; eventsOmit?: string[] };
    };
  }[];
};

type Wire = {
  events: Record<string, unknown>[];
  defaults?: Record<string, unknown>;
  sentAt?: string;
};
/** The long form of a batch body: what the edge makes of `defaults` plus each event (EV-20). */
function longForm(body: Wire): Record<string, unknown>[] {
  const merged = new Set(["context", "subject", "provenance"]);
  return body.events.map((e) => {
    const out = { ...e };
    for (const [k, v] of Object.entries(body.defaults ?? {})) {
      if (!(k in out)) out[k] = v;
      else if (merged.has(k)) out[k] = { ...(v as object), ...(out[k] as object) };
    }
    return out;
  });
}

/** What this runner can do; a case that `requires` anything else is skipped. */
const ABILITIES = ["timer", "actor", "session", "background-flush"];
const runnable = shared.cases.filter((c) => (c.requires ?? []).every((r) => ABILITIES.includes(r)));

it("runs every shared mobile case, the timer cases included", () => {
  expect(runnable).toHaveLength(shared.cases.length);
  const timed = shared.cases.filter((c) => c.requires?.includes("timer"));
  expect(timed.length).toBeGreaterThanOrEqual(4);
});

it.each(runnable)("conformance: $name", async ({ steps, expect: want, sdks }) => {
  vi.useFakeTimers();
  const s = mem();
  const sent: { url: string; events: Record<string, unknown>[]; wire: Wire }[] = [];
  const errors: string[] = [];
  let net = "ok";
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    if (net === "offline") throw new Error("offline");
    if (isConfig(u)) return new Response("{}");
    if (net === "503") return new Response("", { status: 503 });
    const body = JSON.parse(String(init?.body)) as Wire;
    sent.push({ url: String(u), events: longForm(body), wire: body });
    return new Response("{}", { status: 200 });
  };
  const mk = () =>
    new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: f,
      endpoint: "https://e",
      logger: quiet,
      // the shared cases describe the revoke notice; a case written for this SDK means the consent write
      // (a case that expects nothing sent after a withdrawal means the consent write, not a notice event)
      recordConsent:
        sdks?.includes("react-native") === true ||
        !JSON.stringify(want.sent ?? []).includes("revoke"),
      // the failed config read while offline is not part of the shared expectations
      onError: (e) => void (e.kind !== "config" && errors.push(e.kind)),
    });
  let c = mk();
  for (const st of steps) {
    if (st.do === "track")
      for (let i = 0; i < (st.times ?? 1); i++)
        await c.track(st.name as string, {}, st.actor ? { actor: st.actor } : undefined);
    else if (st.do === "flush") await c.flush();
    else if (st.do === "consent") await c.setConsent(st.state as "granted" | "denied");
    else if (st.do === "net") net = st.state as string;
    else if (st.do === "reset") await c.reset();
    else if (st.do === "backgroundFlush")
      await backgroundFlush(c, { consent: async () => (st.consent ?? []) as never });
    else if (st.do === "restart") {
      c.destroy();
      c = mk();
    } else if (st.do === "advance") {
      // a day or more is a clock jump (the device sat idle): stepping 400 days through the retry timer takes minutes
      const ms = st.ms as number;
      if (ms >= 86_400_000) vi.setSystemTime(Date.now() + ms);
      else await vi.advanceTimersByTimeAsync(ms);
    } else throw new Error(`unknown step ${st.do}`);
  }
  c.destroy();
  if (want.sent) expect(sent.map((x) => x.events.map((e) => e.eventName))).toEqual(want.sent);
  if (want.sentCounts) expect(sent.map((x) => x.events.length)).toEqual(want.sentCounts);
  if (want.path) expect(sent[0]?.url).toBe(`https://e${want.path}`);
  if (want.storageEmpty) expect(s.m.size).toBe(0);
  if (want.queueEmpty) {
    expect(queued(s.m)).toEqual([]);
    expect(chunkKeys(s.m)).toEqual([]);
  }
  if (want.errors) expect(errors).toEqual(want.errors);
  if (want.sessions) {
    const all = sent.flatMap((x) => x.events);
    const idOf = (name: string) =>
      (all.find((e) => e.eventName === name)?.context as { sessionId?: string } | undefined)
        ?.sessionId;
    const ids = want.sessions.map((names) => {
      const own = new Set(names.map(idOf));
      expect(own.size).toBe(1);
      expect([...own][0]).toMatch(/^[0-9a-f-]{36}$/);
      return [...own][0];
    });
    expect(new Set(ids).size).toBe(ids.length);
  }
  for (const [name, actor] of Object.entries(want.actors ?? {}))
    expect(sent.flatMap((x) => x.events).find((e) => e.eventName === name)?.actor ?? null).toEqual(
      actor,
    );
  if (want.batchSentAt) {
    expect(sent.length).toBeGreaterThan(0);
    for (const b of sent)
      expect(Number.isNaN(Date.parse(String(b.wire.sentAt ?? b.wire.defaults?.sentAt)))).toBe(
        false,
      );
  }
  if (want.sentAfterOccurredMs !== undefined) {
    expect(sent.length).toBeGreaterThan(0);
    for (const b of sent)
      for (const e of b.events)
        expect(
          Date.parse(String(b.wire.sentAt ?? b.wire.defaults?.sentAt)) -
            Date.parse(String(e.occurredAt)),
        ).toBeGreaterThanOrEqual(want.sentAfterOccurredMs);
  }
  if (want.wire) {
    const wire = sent[0]?.wire;
    for (const k of want.wire.defaults ?? []) expect(wire?.defaults).toHaveProperty(k);
    for (const k of want.wire.eventsOmit ?? [])
      for (const e of wire?.events ?? []) expect(e).not.toHaveProperty(k);
  }
  const inv = shared.invariants;
  for (const e of sent.flatMap((x) => x.events)) {
    expect(e.eventId).toMatch(new RegExp(inv.eventId));
    expect(e.purposes).toContain(inv.purpose);
    // null: the field is left off unless the app pins a version (EV-56)
    expect(e.schemaVersion ?? null).toBe(inv.schemaVersion);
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
  const d = evaluateWith(v2.flags.find((f) => f.key === c.flag) as Flag, c.ctx);
  expect({ ...d, rule_id: undefined }).toEqual({ ...c.expect, rule_id: undefined });
});

// v3 (AJ-67 purpose, AJ-68 bucket_by and bucket_id, AJ-69 preference.<key>)
const v3 = (vectors as unknown as { v3: { flags: Flag[]; cases: typeof v2.cases } }).v3;
it.each(v3.cases)("flags v3: $name", (c) => {
  const d = evaluateWith(v3.flags.find((f) => f.key === c.flag) as Flag, c.ctx);
  expect({ ...d, rule_id: undefined }).toEqual({ ...c.expect, rule_id: undefined });
});

it("serves a necessary flag without consent and keeps a first_seen_id variant across identify", async () => {
  const two = [
    { key: "control", weight: 50 },
    { key: "b", weight: 50 },
  ];
  const flags: Flag[] = [
    {
      key: "rel",
      enabled: true,
      default_variant: "control",
      purpose: "necessary",
      variants: two,
    },
    {
      key: "fsi",
      enabled: true,
      default_variant: "control",
      bucket_by: "first_seen_id",
      variants: two,
    },
  ];
  const batches: WireEvent[] = [];
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    if (String(u).includes("/v1/flags")) return new Response(JSON.stringify({ flags }));
    if (isConfig(u)) return new Response("{}");
    batches.push(...(JSON.parse(String(init?.body)) as { events: WireEvent[] }).events);
    return new Response("{}");
  };
  const s = mem();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: f, logger: quiet });
  // no consent at all: a necessary flag still serves a fixed id's variant; nothing is stored or sent
  // ids differ early: FNV-1a moves the high bits little when only the last byte changes
  const ids = await Promise.all(
    Array.from({ length: 40 }, (_, i) => c.variant("rel", { bucketId: `${i}-visitor` })),
  );
  expect(new Set(ids)).toEqual(new Set(["control", "b"]));
  expect(await c.variant("rel")).toBe("control"); // no id: only fixed rules decide
  expect(await c.variant("fsi")).toBe("control"); // a personalization flag fails closed
  expect(s.m.size).toBe(0);
  expect(batches).toHaveLength(0);
  // with consent: the first id is kept, and identify does not move the bucket
  await c.setConsent("granted");
  await c.setPersonalization(true);
  expect(s.m.get("bvr_fid")).toBe(c.anonymousId);
  const before = await c.variant("fsi");
  await c.identify("account-9");
  expect(await c.variant("fsi")).toBe(before);
  expect(s.m.get("bvr_fid")).toBe(c.anonymousId);
  await c.reset();
  // CS-14: the next person starts with nothing: unknown, no stored ids, nothing sent
  expect(c.consent).toBe("unknown");
  expect(s.m.get("bvr_fid")).toBeUndefined();
  expect(s.m.get("bvr_aid")).toBeUndefined();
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
  // PF-7: read your own write
  await c.profile({ afterEvent: "e1", waitMs: 800 });
  expect(calls.at(-1)?.url).toContain("afterEvent=e1&waitMs=800");
  await expect(c.profile({ afterEvent: "e1", waitMs: 2001 })).rejects.toThrow(RangeError);
  expect(await c.preferences.set({ tone: "short" })).toEqual({ values: { tone: "short" } });
  expect(calls.at(-1)?.method).toBe("PUT");
  await c.preferences.clear({ source: "inferred" });
  expect(calls.at(-1)?.method).toBe("DELETE");
  expect(calls.at(-1)?.url).toContain("&source=inferred");
  cfg = { enabled: false };
  await c.refreshConfig();
  const n = calls.length;
  await c.track("x");
  await c.flush();
  expect(calls.length).toBe(n);
});

type LookalikeCase = {
  name: string;
  call: {
    op: string;
    seed?: string;
    context?: Record<string, unknown>;
    options?: object;
    body?: object;
  };
  request?: { method: string; path: string; body: unknown; headers?: Record<string, string> };
  response?: unknown;
  result?: unknown;
  status?: number;
  visitorToken?: string;
  error?: boolean | { status: number; code: string };
};
it.each((whole as unknown as { lookalike: { cases: LookalikeCase[] } }).lookalike.cases)(
  "conformance lookalike: $name",
  async (c) => {
    const seen: unknown[] = [];
    let headers: Record<string, string> = {};
    const f: typeof fetch = async (u, init) => {
      headers = init?.headers as Record<string, string>;
      seen.push({
        method: init?.method,
        path: new URL(String(u)).pathname,
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify(c.response ?? {}), { status: c.status ?? 200 });
    };
    const bv = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      endpoint: "https://e",
      ...(c.visitorToken ? { visitorToken: c.visitorToken } : {}),
    });
    const run = () =>
      c.call.op === "lookalike"
        ? bv.lookalike(c.call.context, c.call.options)
        : bv.lookalikeScore(c.call.seed ?? "", c.call.options);
    if (typeof c.error === "object") {
      await expect(run()).rejects.toMatchObject({ status: c.error.status, code: c.error.code });
      expect(seen.length).toBe(1);
      return;
    }
    if (c.error) {
      await expect(run()).rejects.toThrow();
      expect(seen).toEqual([]);
      return;
    }
    expect(await run()).toEqual(c.result);
    const { headers: want, ...req } = c.request ?? { method: "", path: "", body: null };
    expect(seen).toEqual([req]);
    for (const [k, v] of Object.entries(want ?? {})) expect(headers[k]).toBe(v);
  },
);

it.each((whole as unknown as { recommend: { cases: LookalikeCase[] } }).recommend.cases)(
  "conformance recommend: $name",
  async (c) => {
    const seen: unknown[] = [];
    const f: typeof fetch = async (u, init) => {
      if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
      seen.push({
        method: init?.method,
        path: new URL(String(u)).pathname,
        // RC-77: the SDK adds its own deadline to the body; the shared cases compare the rest
        body: (({ timeoutMs: _t, ...b }) => b)(JSON.parse(String(init?.body))),
      });
      return new Response(JSON.stringify(c.response ?? {}));
    };
    const bv = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      endpoint: "https://e",
      remoteConfig: false,
    });
    await bv.setConsent("granted");
    const r = await bv.recommendations(c.call.body as never);
    const want = c.result as { items: { id: string }[] } & Record<string, unknown>;
    expect(r.recId).toBe(want.recId);
    expect(r.items.map((i) => i.id)).toEqual(want.items.map((i) => i.id));
    expect(r.removed).toEqual(want.removed);
    for (const k of ["strategy", "variant", "fallback", "personalized"] as const)
      expect(r[k], k).toEqual(want[k]);
    expect(seen).toEqual([c.request]);
  },
);

// RC-78: no subject and options a query can carry is GET /v1/recommend; anything else stays a POST.
it.each((whole as unknown as { recommendGet: { cases: LookalikeCase[] } }).recommendGet.cases)(
  "conformance recommendGet: $name",
  async (c) => {
    const seen: unknown[] = [];
    const f: typeof fetch = async (u, init) => {
      if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
      const url = new URL(String(u));
      url.searchParams.delete("k");
      seen.push({
        method: init?.method,
        path: url.pathname,
        // the edge's deadline rides in a POST body (RC-79); the shared case does not name it
        ...(init?.body === undefined
          ? {}
          : { body: (({ timeoutMs: _t, ...b }) => b)(JSON.parse(String(init.body))) }),
        ...(url.search ? { query: Object.fromEntries(url.searchParams) } : {}),
      });
      return new Response(JSON.stringify(c.response ?? {}));
    };
    const bv = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      endpoint: "https://e",
      remoteConfig: false,
    });
    await bv.setConsent("granted");
    const r = await bv.recommendations(c.call.body as never);
    const want = c.result as { items: { id: string }[] } & Record<string, unknown>;
    expect(r.recId).toBe(want.recId);
    expect(r.items.map((i) => i.id)).toEqual(want.items.map((i) => i.id));
    expect(seen).toEqual([c.request]);
  },
);

// RC-79: one rule for failures. One attempt; 429, 5xx, timeout and network failure resolve an empty
// list with fallback "unavailable"; 400, 401, 403, 404, 413 and 421 throw; throwOnError throws all.
type FailureCase = {
  name: string;
  call: {
    op: "recommend";
    body: Record<string, unknown>;
    options?: { throwOnError?: boolean; clientThrowOnError?: boolean };
  };
  request: { method: string; path: string; body: unknown };
  response: { status?: number; body?: unknown; networkError?: boolean; hang?: boolean };
  result?: Record<string, unknown>;
  error?: { status: number; code: string };
  sentTimeoutMs?: number;
};
it.each(
  (whole as unknown as { recommendFailure: { cases: FailureCase[] } }).recommendFailure.cases,
)("conformance recommendFailure: $name", async (c) => {
  const seen: { method?: string | undefined; path: string; body: Record<string, unknown> }[] = [];
  const r = c.response;
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    seen.push({
      method: init?.method,
      path: new URL(String(u)).pathname,
      body: JSON.parse(String(init?.body)),
    });
    if (r.networkError) throw new TypeError("network request failed");
    if (r.hang) return new Promise<Response>(() => {});
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  };
  const bv = new Bivrotha({
    propertyKey: "pk",
    storage: mem(),
    fetch: f,
    endpoint: "https://e",
    remoteConfig: false,
    logger: quiet,
    ...(c.call.options?.clientThrowOnError ? { throwOnError: true } : {}),
  });
  await bv.setConsent("granted");
  await bv.setPersonalization(true);
  const { subject: _s, ...body } = c.call.body;
  const o = c.call.options?.throwOnError;
  const run = () =>
    bv.recommendations({ ...body, ...(o === undefined ? {} : { throwOnError: o }) } as never);
  if (c.error) {
    await expect(run()).rejects.toMatchObject(c.error);
  } else {
    const got = (await run()) as unknown as Record<string, unknown>;
    const want = c.result as Record<string, unknown>;
    for (const [k, v] of Object.entries(want)) expect(got[k], k).toEqual(v);
  }
  expect(seen).toHaveLength(1);
  const { timeoutMs, ...sent } = seen[0]?.body ?? {};
  // the app sends its own subject (the anonymous id); the shared body names the one a server sends
  const { subject: _x, ...wantBody } = c.request.body as Record<string, unknown>;
  const { subject: _y, ...gotBody } = sent;
  expect({ method: seen[0]?.method, path: seen[0]?.path, body: gotBody }).toEqual({
    ...c.request,
    body: wantBody,
  });
  if (c.sentTimeoutMs !== undefined) expect(timeoutMs).toBe(c.sentTimeoutMs);
});

// ---- DX-45: scheduled flush, backoff retry, request timeout, connectivity ----

describe("scheduled flush and retry", () => {
  const names = (got: { body: { events: WireEvent[] } }[]) =>
    got.map((x) => x.body.events.map((e) => e.eventName));

  it("sends a partial batch flushIntervalMs after its first event, with one timer", async () => {
    vi.useFakeTimers();
    const e = edge();
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f });
    await c.setConsent("granted");
    await c.track("a");
    await vi.advanceTimersByTimeAsync(3000);
    await c.track("b"); // does not restart the timer
    await c.track("c");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(e.got).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(names(e.got)).toEqual([["a", "b", "c"]]);
    expect(vi.getTimerCount()).toBe(0); // idle: nothing scheduled
  });

  it("flushIntervalMs 0 turns the timer off; remote batch.intervalMs overrides it", async () => {
    vi.useFakeTimers();
    const e = edge();
    const off = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      flushIntervalMs: 0,
    });
    await off.setConsent("granted");
    await off.track("a");
    expect(vi.getTimerCount()).toBe(0);
    await off.flush();
    expect(names(e.got)).toEqual([["a"]]);

    const r = edge(200, { batch: { intervalMs: 250, size: 2 } });
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: r.f, flushIntervalMs: 0 });
    await c.setConsent("granted");
    await c.track("a");
    await vi.advanceTimersByTimeAsync(250);
    expect(names(r.got)).toEqual([["a"]]);
    await c.track("b");
    await c.track("c"); // remote batch.size 2: sent when the second event arrives
    expect(names(r.got)).toEqual([["a"], ["b", "c"]]);
  });

  it("backs off 1 s, 2 s, 4 s ... capped at 60 s, then drops after maxRetries", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1); // no jitter: the full delay every time
    const s = mem();
    const at: number[] = [];
    const errors: SdkError[] = [];
    const t0 = Date.now();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      logger: quiet,
      onError: (e) => errors.push(e),
      fetch: async (u) => {
        if (isConfig(u)) return new Response("{}");
        at.push(Date.now() - t0);
        return new Response("", { status: 503 });
      },
    });
    await c.setConsent("granted");
    await c.track("a");
    await vi.advanceTimersByTimeAsync(600_000);
    // first attempt when the flush timer fires, then the backoff
    expect(at).toEqual([5000, 6000, 8000, 12000, 20000, 36000, 68000, 128000, 188000, 248000]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ kind: "send", events: 1, status: 503 });
    expect(queued(s.m)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("maxRetries 0 never drops; Retry-After is honoured when longer than the backoff", async () => {
    vi.useFakeTimers();
    const s = mem();
    let n = 0;
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      logger: quiet,
      retry: { maxRetries: 0, baseDelayMs: 10, maxDelayMs: 100 },
      onError: (e) => errors.push(e),
      fetch: async (u) => {
        if (isConfig(u)) return new Response("{}");
        n++;
        return new Response("", { status: 429, headers: { "retry-after": "30" } });
      },
    });
    await c.setConsent("granted");
    await c.track("a");
    await c.flush();
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(n).toBe(1); // the backoff alone (at most 10 ms) would have retried long ago
    await vi.advanceTimersByTimeAsync(1);
    expect(n).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000 * 20);
    expect(n).toBeGreaterThan(12);
    expect(errors).toEqual([]);
    expect(queued(s.m)).toHaveLength(1);
    c.destroy();
  });

  it("drops at once an answer whose body says retryable false, even a 500 (DX-81)", async () => {
    vi.useFakeTimers();
    const s = mem();
    let n = 0;
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      logger: quiet,
      onError: (e) => errors.push(e),
      fetch: async (u) => {
        if (isConfig(u)) return new Response("{}");
        n++;
        return new Response(JSON.stringify({ error: "internal", retryable: false }), {
          status: 500,
        });
      },
    });
    await c.setConsent("granted");
    await c.track("a");
    await c.flush();
    expect(n).toBe(1);
    expect(errors[0]).toMatchObject({ kind: "send", events: 1, status: 500 });
    expect(queued(s.m)).toEqual([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(n).toBe(1);
    c.destroy();
  });

  it("waits the body's retryAfter, which beats a shorter Retry-After header (DX-81)", async () => {
    vi.useFakeTimers();
    let n = 0;
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      logger: quiet,
      retry: { maxRetries: 0, baseDelayMs: 10, maxDelayMs: 100 },
      fetch: async (u) => {
        if (isConfig(u)) return new Response("{}");
        n++;
        return new Response(
          JSON.stringify({ error: "rate_limited", retryable: true, retryAfter: 20 }),
          { status: 429, headers: { "retry-after": "2" } },
        );
      },
    });
    await c.setConsent("granted");
    await c.track("a");
    await c.flush();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(n).toBe(2);
    c.destroy();
  });

  it("aborts a request after requestTimeoutMs and keeps the batch", async () => {
    vi.useFakeTimers();
    const s = mem();
    let aborted = 0;
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      logger: quiet,
      remoteConfig: false,
      requestTimeoutMs: 700,
      fetch: (u, init) =>
        isConfig(u)
          ? Promise.resolve(new Response("{}"))
          : new Promise((_ok, fail) => {
              init?.signal?.addEventListener("abort", () => {
                aborted++;
                fail(new Error("aborted"));
              });
            }),
    });
    await c.setConsent("granted");
    await c.track("a");
    const sending = c.flush();
    await vi.advanceTimersByTimeAsync(699);
    expect(aborted).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await sending;
    expect(aborted).toBe(1);
    expect(queued(s.m)).toHaveLength(1);
    c.destroy();
  });

  it("offline: no timer, no request, no drop; back online flushes at once", async () => {
    vi.useFakeTimers();
    const s = mem();
    const e = edge();
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: e.f,
      onError: (x) => errors.push(x),
    });
    await c.setConsent("granted");
    const app: AppStateLike = { currentState: "active", addEventListener: () => ({ remove() {} }) };
    let net: ((st: { isConnected: boolean | null }) => void) | undefined;
    let unsubscribed = false;
    const detach = attachLifecycle(c, {
      AppState: app,
      NetInfo: {
        addEventListener: (fn) => {
          net = fn;
          return () => {
            unsubscribed = true;
          };
        },
      },
    });
    await c.flush(); // app_opened
    expect(names(e.got)).toEqual([["app_opened"]]);
    net?.({ isConnected: false });
    await c.track("a");
    await c.track("b");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);
    await c.flush(); // even a manual flush waits for the network
    expect(e.got).toHaveLength(1);
    expect(queued(s.m)).toHaveLength(2);
    net?.({ isConnected: null }); // unknown counts as online
    await vi.advanceTimersByTimeAsync(0);
    expect(names(e.got)).toEqual([["app_opened"], ["a", "b"]]);
    expect(errors).toEqual([]);
    detach();
    expect(unsubscribed).toBe(true);
  });

  it("returning to the foreground re-reads the config and flushes", async () => {
    const calls: string[] = [];
    const sent: string[][] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: async (u, init) => {
        if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
        calls.push(new URL(String(u)).pathname);
        if (isConfig(u)) return new Response("{}");
        const body = JSON.parse(String(init?.body)) as { events: WireEvent[] };
        sent.push(body.events.map((e) => e.eventName));
        return new Response("{}");
      },
    });
    await c.setConsent("granted");
    let change: ((s: string) => void) | undefined;
    attachLifecycle(c, {
      AppState: {
        currentState: "background",
        addEventListener: (_t, fn) => {
          change = fn;
          return { remove() {} };
        },
      },
    });
    await new Promise((r) => setTimeout(r, 0));
    calls.length = 0;
    change?.("active");
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(["/v1/sdk-config", "/v1/batch"]);
    expect(sent).toEqual([["app_opened", "app_opened"]]);
    c.destroy();
  });

  it("destroy stops the timer and all sending; reset clears the queue", async () => {
    vi.useFakeTimers();
    const s = mem();
    const e = edge();
    const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
    await c.setConsent("granted");
    await c.track("a");
    await c.reset();
    expect(vi.getTimerCount()).toBe(0);
    expect(queued(s.m)).toEqual([]);
    await c.setConsent("granted"); // reset left consent unknown: the next person decides
    await c.track("b");
    c.destroy();
    expect(vi.getTimerCount()).toBe(0);
    await c.flush();
    await c.track("c");
    expect(e.got).toHaveLength(0);
    expect(queued(s.m).map((x) => x.eventName)).toEqual(["b"]); // kept for the next client
  });
});

// ---- DX-43: browser option names and remote-config rules ----

describe("remote rules and options", () => {
  it.each(shared.rules)("conformance rules: $name", (v) => {
    const got = v.events
      .filter((e) => !rejectReason(v.config, e.name, v.sdkVersion, v.visitor, v.sampleRate ?? 1))
      .map((e) => ({ name: e.name, attributes: redact(e.attributes ?? {}, v.config.redact) }));
    expect(got).toEqual(v.expect);
  });

  it("applies deny lists, sampling and redaction, then the kill switch on foreground", async () => {
    const s = mem();
    let cfg: RemoteConfig = {
      redact: ["email"],
      denyEvents: ["debug_*"],
      sampling: { events: { scroll: 0 } },
    };
    const sent: WireEvent[] = [];
    let batches = 0;
    const f: typeof fetch = async (u, init) => {
      if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
      if (isConfig(u)) return new Response(JSON.stringify(cfg));
      batches++;
      sent.push(...(JSON.parse(String(init?.body)) as { events: WireEvent[] }).events);
      return new Response("{}");
    };
    const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: f });
    await c.track("held_before_consent", { email: "x@y.z" }); // rules reach these at the grant
    await c.setConsent("granted");
    await c.track("listing_viewed", { email: "a@b.c", listingId: "l_1" });
    await c.track("debug_x");
    await c.track("scroll");
    await c.flush();
    expect(sent.map((e) => e.eventName)).toEqual(["held_before_consent", "listing_viewed"]);
    expect(sent[0]?.attributes).not.toHaveProperty("email");
    expect(sent[1]?.attributes).toMatchObject({ listingId: "l_1" });
    expect(sent[1]?.attributes).not.toHaveProperty("email");
    expect(JSON.parse(s.m.get("bvr_cfg") ?? "{}")).toEqual(cfg);

    const before = batches;
    cfg = { enabled: false };
    await c.track("queued");
    await c.resume(); // what attachLifecycle calls on app_opened
    await c.track("anything");
    await c.flush();
    expect(batches).toBe(before); // no POST /v1/batch leaves the device
    expect(queued(s.m)).toEqual([]);
    c.destroy();

    // cold start with no network: the cached kill switch still holds
    const c2 = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      logger: quiet,
      fetch: async () => {
        throw new Error("offline");
      },
    });
    await c2.setConsent("granted");
    expect(c2.config.enabled).toBe(false);
    await c2.track("x");
    expect(queued(s.m)).toEqual([]);
  });

  it("the cached redaction holds on an offline cold start", async () => {
    const s = mem();
    const f = edge(200, { redact: ["a.*.b"] }).f;
    const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: f });
    await c.setConsent("granted");
    c.destroy();
    const c2 = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      logger: quiet,
      fetch: async () => {
        throw new Error("offline");
      },
    });
    await c2.setConsent("granted");
    await c2.track("e", { a: { x: { b: 1, keep: 2 } } });
    c2.destroy();
    expect((queued(s.m)[0] as WireEvent).attributes).toMatchObject({ a: { x: { keep: 2 } } });
    expect(JSON.stringify(queued(s.m))).not.toContain('"b"');
  });

  it("a config of the wrong shape never makes track() throw", async () => {
    const bad = { denyEvents: "debug_*", redact: 7, sampling: [], batch: "x", endpoint: 5 };
    const e = edge(200, bad as unknown as RemoteConfig);
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f });
    await c.setConsent("granted");
    await c.track("debug_x", { email: "kept" });
    await c.flush();
    expect(e.got[0]?.url).toBe("https://edge.bivrotha.com/v1/batch?k=pk");
    expect(e.got[0]?.body.events[0]?.attributes).toMatchObject({ email: "kept" });
  });

  it("remote endpoint moves sends to the regional host; proxy wins over both", async () => {
    const urls: string[] = [];
    const f: typeof fetch = async (u) => {
      if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
      urls.push(String(u));
      return new Response(isConfig(u) ? '{"endpoint":"https://eu.edge.test/"}' : "{}");
    };
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: f, endpoint: "https://e" });
    await c.setConsent("granted");
    await c.track("a");
    await c.flush();
    expect(urls).toEqual(["https://e/v1/sdk-config?k=pk", "https://eu.edge.test/v1/batch?k=pk"]);

    urls.length = 0;
    const p = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      endpoint: "https://e",
      proxy: "https://shop.example/bv/",
    });
    await p.setConsent("granted");
    await p.track("a");
    await p.flush();
    expect(urls).toEqual([
      "https://shop.example/bv/v1/sdk-config?k=pk",
      "https://shop.example/bv/v1/batch?k=pk",
    ]);
    const insecure = { propertyKey: "pk", storage: mem(), proxy: "http://x.test" };
    expect(() => new Bivrotha(insecure)).toThrow(/https/);
  });

  it("beforeSend edits or drops; a throwing hook drops the event and reports it", async () => {
    const e = edge();
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      logger: quiet,
      remoteConfig: false,
      onError: (x) => errors.push(x),
      beforeSend: (ev) => {
        if (ev.eventName === "drop") return null;
        if (ev.eventName === "boom") throw new Error("hook failed");
        return { ...ev, attributes: { ...ev.attributes, seen: true } };
      },
    });
    await c.setConsent("granted");
    await c.track("keep");
    await c.track("drop");
    await c.track("boom");
    await c.flush();
    const events = e.got.flatMap((x) => x.body.events);
    expect(events.map((x) => x.eventName)).toEqual(["keep"]);
    expect(events[0]?.attributes).toMatchObject({ seen: true });
    expect(errors.map((x) => x.kind)).toEqual(["hook"]);
  });

  it("an onError that throws does not break tracking", async () => {
    const e = edge();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      logger: quiet,
      remoteConfig: false,
      onError: () => {
        throw new Error("handler bug");
      },
    });
    await c.setConsent("granted");
    await c.track("big", { x: "y".repeat(20_000) });
    await c.track("ok");
    await c.flush();
    expect(e.got.flatMap((x) => x.body.events).map((x) => x.eventName)).toEqual(["ok"]);
  });

  it("sampleRate 0 sends nothing but consent events; the default sends everything", async () => {
    const e = edge();
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, sampleRate: 0 });
    await c.setConsent("granted");
    await c.track("a");
    await c.track("consent.update");
    await c.flush();
    expect(e.got.flatMap((x) => x.body.events).map((x) => x.eventName)).toEqual(["consent.update"]);
  });

  it("events carry a session id that changes after sessionTimeoutMs of inactivity", async () => {
    let now = 1_700_000_000_000;
    const e = edge();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      remoteConfig: false,
      sessionTimeoutMs: 1000,
      now: () => now,
    });
    await c.setConsent("granted");
    await c.track("a");
    now += 900;
    await c.track("b");
    now += 1001;
    await c.track("c");
    await c.flush();
    await c.setConsent("denied");
    const events = e.got.flatMap((x) => x.body.events);
    const [a, b, d, revoke] = events.map((x) => x.attributes.$session_id);
    expect(events.map((x) => x.eventName)).toEqual(["a", "b", "c"]);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).toBe(a);
    expect(d).not.toBe(a);
    expect(revoke).toBeUndefined();
  });

  it("debug and logger: silent logs nothing, debug logs dropped events", async () => {
    const lines: string[] = [];
    const logger = {
      error: (...a: unknown[]) => void lines.push(`error ${a.join(" ")}`),
      warn: (...a: unknown[]) => void lines.push(`warn ${a.join(" ")}`),
      info: (...a: unknown[]) => void lines.push(`info ${a.join(" ")}`),
      debug: (...a: unknown[]) => void lines.push(`debug ${a.join(" ")}`),
    };
    const cfg = { denyEvents: ["x"] };
    const base = { propertyKey: "pk", fetch: edge(200, cfg).f, logger };
    const loud = new Bivrotha({ ...base, storage: mem(), debug: true });
    await loud.setConsent("granted");
    await loud.track("x");
    expect(lines).toContain("debug [bivrotha] dropped x denied");
    lines.length = 0;
    const silent = new Bivrotha({ ...base, storage: mem(), debug: "silent" });
    await silent.setConsent("granted");
    await silent.track("x");
    await silent.track("big", { x: "y".repeat(20_000) });
    expect(lines).toEqual([]);
  });

  it("typed events: names and attributes are checked at compile time", async () => {
    type Events = { listing_viewed: { listingId: string }; app_ping: { n?: number } };
    const e = edge();
    const c = new Bivrotha<Events>({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      logger: quiet,
      remoteConfig: false,
    });
    await c.setConsent("granted");
    await c.track("listing_viewed", { listingId: "l_1" });
    await c.track("app_ping");
    await c.track("app_ping", { n: 1 });
    // @ts-expect-error unknown event name
    await c.track("listing_viewd", { listingId: "l_1" });
    // @ts-expect-error required attributes missing
    await c.track("listing_viewed");
    // @ts-expect-error wrong attribute type
    await c.track("listing_viewed", { listingId: 1 });
    // a typed client fits the React Native glue
    const detach = attachLifecycle(c, {
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    });
    detach();
    await c.flush();
    expect(e.got.flatMap((x) => x.body.events)).toHaveLength(7);
  });
});

// ---- DX-46: chunked queue, byte bounds, storage adapters ----

/** A synchronous key-value store, as wrapped by mmkvStorage. */
function fakeKeyValue() {
  const m = new Map<string, string>();
  const kv = {
    getString: (k: string) => m.get(k),
    set: (k: string, v: string) => void m.set(k, v),
    delete: (k: string) => void m.delete(k),
  };
  return { m, storage: mmkvStorage(kv) };
}

/** An async SQL database, as wrapped by sqliteStorage: understands exactly its four statements. */
function fakeSql() {
  const m = new Map<string, string>();
  let table = false;
  const need = () => {
    if (!table) throw new Error("no such table: bvr_kv");
  };
  const db = {
    execAsync: async (sql: string) => {
      if (!sql.startsWith("CREATE TABLE IF NOT EXISTS bvr_kv")) throw new Error(sql);
      table = true;
    },
    runAsync: async (sql: string, ...p: string[]) => {
      need();
      if (sql.startsWith("INSERT OR REPLACE INTO bvr_kv")) m.set(p[0] as string, p[1] as string);
      else if (sql.startsWith("DELETE FROM bvr_kv")) m.delete(p[0] as string);
      else throw new Error(sql);
    },
    getFirstAsync: async <T>(sql: string, ...p: string[]): Promise<T | null> => {
      need();
      if (!sql.startsWith("SELECT v FROM bvr_kv")) throw new Error(sql);
      const v = m.get(p[0] as string);
      return v === undefined ? null : ({ v } as T);
    },
  };
  return { m, storage: sqliteStorage(db) };
}

const down: typeof fetch = async () => {
  throw new Error("offline");
};

describe("queue storage", () => {
  it("a track() on a 400-event queue writes two keys and reads only the tail chunk", async () => {
    const s = mem();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: down,
      logger: quiet,
      remoteConfig: false,
    });
    await c.setConsent("granted");
    c.setOnline(false);
    for (let i = 0; i < 400; i++) await c.track("e", { i });
    expect(chunkKeys(s.m)).toHaveLength(20);
    expect(JSON.parse(s.m.get("bvr_qi") ?? "{}")).toEqual({ h: 0, t: 19, n: 400 });
    s.reads.length = 0;
    s.writes.length = 0;
    await c.track("e", { i: 400 }); // the tail is full: a new chunk
    expect(s.writes.sort()).toEqual(["bvr_q:20", "bvr_qi"]);
    expect(s.reads.sort()).toEqual(["bvr_q:19", "bvr_qi"]);
    s.reads.length = 0;
    s.writes.length = 0;
    await c.track("e", { i: 401 }); // appended to the tail
    expect(s.writes.sort()).toEqual(["bvr_q:20", "bvr_qi"]);
    expect(s.reads.sort()).toEqual(["bvr_q:20", "bvr_qi"]);
    expect((s.m.get("bvr_q:20") ?? "").length).toBeLessThan(2000);
  });

  it("overflow past maxQueue removes whole head chunks and reports them", async () => {
    const s = mem();
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: down,
      logger: quiet,
      remoteConfig: false,
      maxQueue: 50,
      batchSize: 10,
      onError: (e) => errors.push(e),
    });
    await c.setConsent("granted");
    c.setOnline(false);
    for (let i = 0; i < 51; i++) await c.track(`e${i}`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ kind: "queue_overflow", events: 10 });
    expect(queued(s.m).map((e) => e.eventName)).toEqual(
      Array.from({ length: 41 }, (_, i) => `e${i + 10}`),
    );
    expect(s.m.has("bvr_q:0")).toBe(false);
  });

  it("a failed features read is reported and thrown; a failed recommend is reported and resolves empty", async () => {
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: down,
      logger: quiet,
      remoteConfig: false,
      onError: (x) => errors.push(x),
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    await expect(c.features(["affinity:*"])).rejects.toBeDefined();
    expect(await c.recommendations()).toMatchObject({
      items: [],
      fallback: "unavailable",
      personalized: false,
      error: { status: 0, code: "network_error" },
    });
    expect(await c.recommend({ candidateIds: ["a"] })).toEqual([]);
    expect(errors.map((x) => x.kind)).toEqual(["features", "recommend", "recommend"]);
    await expect(c.recommendations({ throwOnError: true })).rejects.toBeDefined();
  });

  it("an event over maxEventBytes is dropped at track() and reported as too_large", async () => {
    const s = mem();
    const e = edge();
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: e.f,
      logger: quiet,
      remoteConfig: false,
      onError: (x) => errors.push(x),
    });
    await c.track("big_before_consent", { blob: "x".repeat(20 * 1024) });
    await c.setConsent("granted");
    await c.track("big", { blob: "x".repeat(20 * 1024) });
    await c.track("multibyte", { blob: "\u00e9".repeat(7000) }); // 7000 characters, 14000 bytes
    await c.track("fits", { blob: "x".repeat(11_000) });
    await c.flush();
    expect(errors.map((x) => [x.kind, x.events])).toEqual([
      ["too_large", 1],
      ["too_large", 1],
      ["too_large", 1],
    ]);
    expect(e.got.flatMap((x) => x.body.events).map((x) => x.eventName)).toEqual(["fits"]);
    const custom = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      remoteConfig: false,
      maxEventBytes: 64 * 1024,
    });
    await custom.setConsent("granted");
    await custom.track("big", { blob: "x".repeat(20 * 1024) });
    await custom.flush();
    expect(e.got.at(-1)?.body.events[0]?.eventName).toBe("big");
  });

  it("a chunk that does not parse loses only that chunk, and says so", async () => {
    const s = mem();
    const e = edge();
    const errors: SdkError[] = [];
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: e.f,
      logger: quiet,
      remoteConfig: false,
      onError: (x) => errors.push(x),
    });
    await c.setConsent("granted");
    c.setOnline(false);
    for (let i = 0; i < 45; i++) await c.track(`e${i}`);
    s.m.set("bvr_q:1", '[{"eventName":"e20"'); // a torn write
    c.setOnline(true);
    await c.flush();
    const sent = e.got.flatMap((x) => x.body.events).map((x) => x.eventName);
    expect(sent).toEqual([
      ...Array.from({ length: 20 }, (_, i) => `e${i}`),
      ...Array.from({ length: 5 }, (_, i) => `e${i + 40}`),
    ]);
    expect(errors.map((x) => x.kind)).toEqual(["queue_corrupt"]);
    expect(chunkKeys(s.m)).toEqual([]);
  });

  it("events tracked during a send are not lost when the batch is acknowledged", async () => {
    const s = mem();
    const sent: string[][] = [];
    let release: (() => void) | undefined;
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      remoteConfig: false,
      fetch: async (_u, init) => {
        if (String(_u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
        const body = JSON.parse(String(init?.body)) as { events: WireEvent[] };
        sent.push(body.events.map((e) => e.eventName));
        if (sent.length === 1)
          await new Promise<void>((r) => {
            release = r;
          });
        return new Response("{}");
      },
    });
    await c.setConsent("granted");
    await c.track("a");
    const first = c.flush();
    await new Promise((r) => setTimeout(r, 0));
    await c.track("b"); // while "a" is on the wire
    release?.();
    await first;
    await c.flush();
    expect(sent).toEqual([["a"], ["b"]]);
    expect(queued(s.m)).toEqual([]);
  });

  describe.each([
    [
      "an AsyncStorage-shaped object",
      () => {
        const storage = mem();
        return { m: storage.m, storage: storage as Storage };
      },
    ],
    ["mmkvStorage over a key-value store", () => fakeKeyValue()],
    ["sqliteStorage over a SQL database", () => fakeSql()],
  ] as const)("%s", (_name, make) => {
    const client = (storage: Storage, f: typeof fetch) =>
      new Bivrotha({ propertyKey: "pk", storage, fetch: f, logger: quiet, remoteConfig: false });

    it("500 events queued offline are all delivered once, in order, after a restart", async () => {
      const { m, storage } = make();
      const c1 = client(storage, down);
      await c1.setConsent("granted");
      c1.setOnline(false);
      for (let i = 0; i < 500; i++) await c1.track(`e${i}`, { pad: "x".repeat(1000) });
      c1.destroy();
      expect(chunkKeys(m)).toHaveLength(25);
      expect(m.has("bvr_qi")).toBe(true);
      for (const k of chunkKeys(m)) expect((m.get(k) ?? "").length).toBeLessThan(30_000);
      const e = edge();
      const c2 = client(storage, e.f);
      await c2.setConsent("granted");
      expect(e.got.map((x) => x.body.events.length)).toEqual(Array.from({ length: 25 }, () => 20));
      const all = e.got.flatMap((x) => x.body.events);
      expect(all.map((x) => x.eventName)).toEqual(Array.from({ length: 500 }, (_, i) => `e${i}`));
      expect(new Set(all.map((x) => x.eventId)).size).toBe(500);
      expect(chunkKeys(m)).toEqual([]);
    });

    it("a queue from an older release (bvr_q) is delivered and the old key removed", async () => {
      const { m, storage } = make();
      // a queued event always carries occurredAt; without it the age check would drop it
      const at = new Date().toISOString();
      const old = Array.from({ length: 45 }, (_, i) => ({ eventName: `old${i}`, occurredAt: at }));
      await storage.setItem("bvr_q", JSON.stringify(old));
      const e = edge();
      const c = client(storage, e.f);
      await c.setConsent("granted");
      expect(e.got.map((x) => x.body.events.length)).toEqual([20, 20, 5]);
      expect(e.got.flatMap((x) => x.body.events).map((x) => x.eventName)).toEqual(
        old.map((x) => x.eventName),
      );
      expect(m.has("bvr_q")).toBe(false);
    });

    it("revoke, and the kill switch, leave no queue keys behind", async () => {
      const { m, storage } = make();
      const c = client(storage, down);
      await c.setConsent("granted");
      c.setOnline(false);
      await c.setPersonalization(true);
      await c.identify("acct-1");
      for (let i = 0; i < 45; i++) await c.track("e");
      expect(chunkKeys(m).length).toBeGreaterThan(1);
      await c.setConsent("denied");
      expect([...m.keys()].filter((k) => k.startsWith("bvr_"))).toEqual([]);

      const killed = new Bivrotha({
        propertyKey: "pk",
        storage,
        logger: quiet,
        fetch: async (u) => new Response(isConfig(u) ? '{"enabled":false}' : "", { status: 200 }),
      });
      await storage.setItem("bvr_q", '[{"eventName":"old"}]');
      await killed.setConsent("granted");
      expect([...m.keys()].filter((k) => k.startsWith("bvr_q"))).toEqual([]);
    });
  });
});

it("toRecItem keeps relevance and the blend scores as typed fields, not catalog fields", () => {
  const item = toRecItem({
    id: "a",
    score: 0.7,
    relevance: 0.4,
    scores: { caller: 1, personal: 0 },
    reason: { code: "candidate", text: "Selected for you" },
    title: "Boots",
  });
  expect(item).toEqual({
    id: "a",
    score: 0.7,
    relevance: 0.4,
    scores: { caller: 1, personal: 0 },
    reason: { code: "candidate", text: "Selected for you" },
    fields: { title: "Boots" },
  });
});

describe("typed context and session (EV-21, EV-22)", () => {
  const host = {
    os: "ios",
    osVersion: "19.1",
    deviceModel: "iPhone17,2",
    appName: "buyer",
    appVersion: "3.2.0",
    appBuild: "412",
    appNamespace: "com.example.buyer",
    installSource: "store",
  };
  const sentOf = async (c: Bivrotha) => {
    await c.flush();
    return c;
  };

  it("sends app, os, device, surface, screen and network from the host's constants", async () => {
    const e = edge();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      remoteConfig: false,
      host,
    });
    await c.setConsent("granted");
    c.setNetworkType("wifi");
    await c.screen("Checkout");
    await c.track("tap");
    await sentOf(c);
    const [view, tap] = e.got.flatMap((x) => x.body.events);
    expect(view?.context).toMatchObject({
      surface: "app",
      app: {
        name: "buyer",
        version: "3.2.0",
        build: "412",
        namespace: "com.example.buyer",
        installSource: "store",
      },
      os: { name: "iOS", version: "19.1" },
      device: { model: "iPhone17,2", type: "mobile" },
      screen: { name: "Checkout" },
      network: { type: "wifi" },
    });
    expect(tap?.context.screen).toEqual({ name: "Checkout" }); // stamped on the following events
  });

  it("sends the session id in context, the $session_id attribute too, and none on revoke", async () => {
    const e = edge();
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, remoteConfig: false });
    await c.setConsent("granted");
    await c.track("a");
    await c.flush();
    await c.setConsent("denied");
    const [a, revoke] = e.got.flatMap((x) => x.body.events);
    expect(a?.context.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(a?.attributes.$session_id).toBe(a?.context.sessionId);
    expect(revoke?.context.sessionId).toBeUndefined();
  });

  it("uses the host's own session id when one is handed in", async () => {
    const e = edge();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      remoteConfig: false,
      sessionId: () => "host-7",
    });
    await c.setConsent("granted");
    await c.track("a");
    await c.flush();
    expect(e.got[0]?.body.events[0]?.context.sessionId).toBe("host-7");
  });

  it("rolls the session on the property's timeout from the remote config", async () => {
    let now = 1_700_000_000_000;
    const e = edge(200, { sessionTimeoutSeconds: 60 });
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      now: () => now,
    });
    await c.setConsent("granted");
    await c.track("a");
    now += 30_000;
    await c.track("b");
    now += 70_000; // past 60 s, far inside the 30 min default
    await c.track("c");
    await c.flush();
    const [a, b, d] = e.got.flatMap((x) => x.body.events).map((x) => x.context.sessionId);
    expect(b).toBe(a);
    expect(d).not.toBe(a);
  });

  it("a deep link's utm parameters become context.campaign for the session", async () => {
    const e = edge();
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, remoteConfig: false });
    await c.setConsent("granted");
    c.setCampaign(attributionFromUrl("shop://item/9?utm_source=News&utm_campaign=spring&token=x"));
    await c.track("a");
    await c.flush();
    expect(e.got[0]?.body.events[0]?.context.campaign).toEqual({ source: "News", name: "spring" });
  });

  it("the lifecycle glue passes NetInfo's connection type and the link's campaign on", async () => {
    const calls: string[] = [];
    const client = {
      track: async (n: string) => void calls.push(`track ${n}`),
      screen: async () => {},
      flush: async () => {},
      resume: async () => {},
      setOnline: (o: boolean) => void calls.push(`online ${o}`),
      setNetworkType: (t: string | null | undefined) => void calls.push(`net ${t}`),
      setCampaign: (a: Record<string, unknown>) => void calls.push(`campaign ${a.utm_source}`),
    };
    let netFn: ((s: { isConnected: boolean | null; type?: string }) => void) | undefined;
    const off = attachLifecycle(client, {
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
      Linking: {
        getInitialURL: async () => "shop://x?utm_source=mail",
        addEventListener: () => ({ remove() {} }),
      },
      NetInfo: {
        addEventListener: (fn) => {
          netFn = fn;
          return () => {};
        },
      },
    });
    netFn?.({ isConnected: true, type: "cellular" });
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toContain("net cellular");
    expect(calls.indexOf("campaign mail")).toBeLessThan(calls.indexOf("track deep_link_opened"));
    off();
  });
});

// EV-21, EV-22: the typedContext section of the one conformance file (browser and mobile SDKs).
type TypedContextCase = {
  name: string;
  sdks?: string[];
  init?: Record<string, unknown>;
  steps: { do: string; name?: string; state?: string }[];
  expect: { sent?: string[][]; sessionId?: string; context?: Record<string, unknown> };
};
const typedContextCases = (
  whole as unknown as { typedContext: { cases: TypedContextCase[] } }
).typedContext.cases.filter((c) => !c.sdks || c.sdks.includes("react-native"));
it.each(typedContextCases)("conformance typedContext: $name", async (c) => {
  const e = edge();
  const bv = new Bivrotha({
    propertyKey: "pk",
    storage: mem(),
    fetch: e.f,
    remoteConfig: false,
    ...(c.init as object),
    // the shared case gives the host's session id as a string; the option is a function
    ...(typeof (c.init as { sessionId?: unknown })?.sessionId === "string"
      ? { sessionId: () => String((c.init as { sessionId: string }).sessionId) }
      : {}),
  });
  for (const s of c.steps) {
    if (s.do === "consent") await bv.setConsent(s.state as "granted" | "denied");
    else if (s.do === "track") await bv.track(s.name ?? "e");
    else if (s.do === "flush") await bv.flush();
    else throw new Error(`unknown step ${s.do}`);
  }
  await bv.flush();
  const events = e.got.flatMap((x) => x.body.events);
  if (c.expect.sent)
    expect(e.got.map((x) => x.body.events.map((v) => v.eventName))).toEqual(c.expect.sent);
  expect(events.length).toBeGreaterThan(0);
  for (const v of events) if (c.expect.context) expect(v.context).toMatchObject(c.expect.context);
  if (c.expect.sessionId === "same") {
    expect(new Set(events.map((v) => v.context.sessionId)).size).toBe(1);
    expect(String(events[0]?.context.sessionId)).toMatch(/^[0-9a-f-]{36}$/);
  } else if (c.expect.sessionId) {
    for (const v of events) expect(v.context.sessionId).toBe(c.expect.sessionId);
  }
});

it("an event names its group: the track option wins over the groupId option", async () => {
  const { got, f } = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: f, groupId: "store-a" });
  await c.setConsent("granted");
  await c.track("item_viewed");
  await c.track("item_viewed", {}, { groupId: "store-b" });
  await c.flush();
  const sent = got.flatMap((g) => g.body.events).filter((e) => !e.eventName.startsWith("$"));
  expect(sent.map((e) => e.groupId)).toEqual(["store-a", "store-b"]);
  const none = edge();
  const d = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: none.f });
  await d.setConsent("granted");
  await d.track("item_viewed");
  await d.flush();
  expect(none.got[0]?.body.events[0]).not.toHaveProperty("groupId");
});

describe("actor (F-P10)", () => {
  it("the client's actor is the default and a call's replaces it; none means a person", async () => {
    const e = edge();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      flushIntervalMs: 0,
      actor: { kind: "automation", id: "rule_1" },
    });
    await c.setConsent("granted");
    await c.track("a");
    await c.track("b", {}, { actor: { kind: "agent", id: "agt_1", onBehalfOf: "acct_1" } });
    await c.identify("acct_1", { actor: { kind: "staff", id: "st_9" } });
    await c.group("g1", {}, { actor: { kind: "system" } });
    await c.flush();
    const [a, b, i, g] = e.got.flatMap((x) => x.body.events);
    expect(a?.actor).toEqual({ kind: "automation", id: "rule_1" });
    expect(b?.actor).toEqual({ kind: "agent", id: "agt_1", onBehalfOf: "acct_1" });
    expect(i?.actor).toEqual({ kind: "staff", id: "st_9" });
    expect(g?.actor).toEqual({ kind: "system" });

    const plain = edge();
    const p = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: plain.f,
      flushIntervalMs: 0,
    });
    await p.setConsent("granted");
    await p.track("a");
    await p.flush();
    expect(plain.got[0]?.body.events[0]?.actor).toBeUndefined();
  });
});

describe("dedupeKey (EV-18)", () => {
  it("travels in the envelope of the event that sets it and no other", async () => {
    const e = edge();
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, flushIntervalMs: 0 });
    await c.setConsent("granted");
    await c.track("purchase", {}, { dedupeKey: "order:o-1" });
    await c.track("purchase");
    await c.flush();
    const [a, b] = e.got.flatMap((x) => x.body.events);
    expect(a?.dedupeKey).toBe("order:o-1");
    expect(b && "dedupeKey" in b).toBe(false);
  });
});

// DX-3: the region option picks the host from the generated REGIONS table; an explicit endpoint wins.
type RegionCase = {
  name: string;
  region: "us" | "eu" | "uk" | "apac";
  baseUrl: string | null;
  host: string;
  requires?: string[];
};
it.each(
  (whole as unknown as { regions: { cases: RegionCase[] } }).regions.cases.filter(
    (c) => !c.requires?.length,
  ),
)("conformance regions: $name", async (c) => {
  const e = edge();
  const cl = new Bivrotha({
    propertyKey: "pk",
    storage: mem(),
    fetch: e.f,
    region: c.region,
    ...(c.baseUrl ? { endpoint: c.baseUrl } : {}),
  });
  await cl.setConsent("granted");
  await cl.track("a");
  await cl.flush();
  expect(e.got.length).toBeGreaterThan(0);
  for (const g of e.got) expect(new URL(g.url).host).toBe(c.host);
});

describe("routeTracker (DX-48)", () => {
  const log = () => {
    const seen: [string, Attrs | undefined][] = [];
    const client = {
      screen: async (n: string, a?: Attrs) => void seen.push([n, a]),
    } as unknown as Parameters<typeof routeTracker>[0];
    return { seen, track: routeTracker(client) };
  };
  type Attrs = Record<string, unknown>;

  it("names the screen by route pattern, with the path and without query or fragment", () => {
    const { seen, track } = log();
    track("/listing/42?ref=a#top", ["(tabs)", "listing", "[id]"]);
    track("/listing/43", ["(tabs)", "listing", "[id]"]);
    expect(seen).toEqual([
      ["(tabs)/listing/[id]", { path: "/listing/42" }],
      ["(tabs)/listing/[id]", { path: "/listing/43" }],
    ]);
  });

  it("emits once per change and falls back to the pathname without segments", () => {
    const { seen, track } = log();
    track("/about");
    track("/about?x=1");
    track("/about");
    track("/");
    expect(seen).toEqual([
      ["/about", { path: "/about" }],
      ["/", { path: "/" }],
    ]);
  });
});

describe("sessions persist while consent is granted (DX-48)", () => {
  const edgeOk = (): typeof fetch => async (u) =>
    new Response("{}", { status: String(u).includes("/v1/consent/self") ? 202 : 200 });
  const make = (s: Storage, now: () => number, extra = {}) =>
    new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: edgeOk(),
      remoteConfig: false,
      logger: quiet,
      now,
      ...extra,
    });

  it("sessionId() is the id events carry, stored under bvr_sid only after consent", async () => {
    const s = mem();
    let now = 1_700_000_000_000;
    const c = make(s, () => now);
    await c.track("before");
    expect(s.m.has("bvr_sid")).toBe(false);
    await c.setConsent(["analytics"]);
    await c.track("a");
    const id = c.sessionId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(s.m.get("bvr_sid") as string)).toEqual({ id, at: now });
    now += 1000;
    await c.track("b");
    expect(c.sessionId()).toBe(id);
    c.destroy();
  });

  it("a restart inside the timeout keeps the session, one after it starts a new one", async () => {
    const s = mem();
    let now = 1_700_000_000_000;
    const a = make(s, () => now);
    await a.setConsent(["analytics"]);
    await a.track("a");
    const id = a.sessionId();
    a.destroy();
    now += 29 * 60_000;
    const b = make(s, () => now);
    await b.setConsent(["analytics"]);
    await b.track("b");
    expect(b.sessionId()).toBe(id);
    b.destroy();
    now += 31 * 60_000;
    const c = make(s, () => now);
    await c.setConsent(["analytics"]);
    await c.track("c");
    expect(c.sessionId()).not.toBe(id);
    c.destroy();
  });

  it("reset() and a withdrawal remove the stored session", async () => {
    const s = mem();
    const c = make(s, () => 1_700_000_000_000);
    await c.setConsent(["analytics"]);
    await c.track("a");
    expect(s.m.has("bvr_sid")).toBe(true);
    await c.setConsent([]);
    expect(s.m.has("bvr_sid")).toBe(false);
    await c.setConsent(["analytics"]);
    await c.track("b");
    expect(s.m.has("bvr_sid")).toBe(true);
    await c.reset();
    expect(s.m.has("bvr_sid")).toBe(false);
    c.destroy();
  });
});

describe("backgroundFlush (DX-50)", () => {
  type Sent = { url: string; events: WireEvent[] };
  /** A fake edge: `net` decides the batch answer; the consent write is always accepted. */
  const edgeFor = (mode: { net: "ok" | "offline" | "hang" }) => {
    const sent: Sent[] = [];
    const f: typeof fetch = async (u, init) => {
      const url = String(u);
      if (url.includes("/v1/consent/self")) return new Response("{}", { status: 202 });
      if (mode.net === "offline") throw new Error("offline");
      if (mode.net === "hang") return new Promise<Response>(() => {});
      sent.push({
        url,
        events: (JSON.parse(String(init?.body)) as { events: WireEvent[] }).events,
      });
      return new Response("{}", { status: 200 });
    };
    return { sent, f };
  };
  const build = (s: Storage, f: typeof fetch, extra = {}) =>
    new Bivrotha({
      propertyKey: "pk",
      storage: s,
      fetch: f,
      remoteConfig: false,
      logger: quiet,
      flushIntervalMs: 0,
      ...extra,
    });
  /** The app ran, queued offline and was swiped away: what is left is on storage. */
  async function queuedOffline(s: Storage, names: string[]) {
    const e = edgeFor({ net: "offline" });
    const app = build(s, e.f);
    await app.setConsent(["analytics"]);
    for (const n of names) await app.track(n);
    app.destroy();
  }

  it("sends the batch a closed app left, once", async () => {
    const s = mem();
    await queuedOffline(s, ["purchase_completed"]);
    const e = edgeFor({ net: "ok" });
    const r = await backgroundFlush(build(s, e.f), { consent: async () => ["analytics"] });
    expect(r).toEqual({ sent: 1, pending: 0, consent: "granted" });
    expect(e.sent.flatMap((x) => x.events.map((v) => v.eventName))).toEqual(["purchase_completed"]);
  });

  it("denied consent sends no event and leaves no bvr_* queue key", async () => {
    const s = mem();
    await queuedOffline(s, ["a", "b"]);
    const e = edgeFor({ net: "ok" });
    const bg = build(s, e.f, { recordConsent: false });
    const r = await backgroundFlush(bg, { consent: async () => "denied" });
    expect(r).toEqual({ sent: 0, pending: 0, consent: "not_granted" });
    expect(e.sent.flatMap((x) => x.events.map((v) => v.eventName))).toEqual(["consent.revoke"]);
    expect([...s.m.keys()].filter((k) => k.startsWith("bvr_"))).toEqual([]);
  });

  it("a purpose withdrawn since queueing is not sent", async () => {
    const s = mem();
    const offline = edgeFor({ net: "offline" });
    const app = build(s, offline.f);
    await app.setConsent(["analytics", "personalization"]);
    await app.track("viewed");
    app.destroy();
    const e = edgeFor({ net: "ok" });
    const r = await backgroundFlush(build(s, e.f), { consent: async () => ["analytics"] });
    expect(r.sent).toBe(0);
    expect(e.sent).toEqual([]);
  });

  it("a hanging send resolves at timeoutMs with the queue intact", async () => {
    const s = mem();
    await queuedOffline(s, ["a"]);
    const e = edgeFor({ net: "hang" });
    const r = await backgroundFlush(build(s, e.f), {
      consent: async () => ["analytics"],
      timeoutMs: 50,
    });
    expect(r.sent).toBe(0);
    expect(r.pending).toBeGreaterThan(0);
    expect(r.consent).toBe("granted");
    expect([...s.m.keys()].some((k) => k.startsWith("bvr_q"))).toBe(true);
  });

  it("throws a TypeError without a consent source", async () => {
    const e = edgeFor({ net: "ok" });
    const c = build(mem(), e.f);
    await expect(backgroundFlush(c, {} as never)).rejects.toThrow(TypeError);
  });

  it("attachLifecycle brackets the background flush with beginBackgroundTask", async () => {
    const e = edgeFor({ net: "ok" });
    const c = build(mem(), e.f);
    await c.setConsent(["analytics"]);
    const listeners: ((s: string) => void)[] = [];
    const calls: string[] = [];
    const off = attachLifecycle(c, {
      AppState: {
        currentState: "active",
        addEventListener: (_t, fn) => {
          listeners.push(fn);
          return { remove() {} };
        },
      },
      beginBackgroundTask: () => {
        calls.push("begin");
        return () => calls.push("end");
      },
    });
    listeners[0]?.("background");
    await vi.waitFor(() => expect(calls).toEqual(["begin", "end"]));
    off();
    c.destroy();
  });
});
