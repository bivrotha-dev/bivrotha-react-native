import { describe, expect, it } from "vitest";
import { Bivrotha, type Storage, type WireEvent } from "../src/index";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

// CS-12 (stored consent), CS-14 (reset) and CS-27 (per-purpose consent recorded on the edge).

const mem = (m = new Map<string, string>()): Storage & { m: Map<string, string> } => ({
  m,
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});
const quiet = { error() {}, warn() {}, info() {}, debug() {} };

type Call = {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: Json;
};

/** A fake edge that records every call in order; `answer` may replace an answer. */
function edge(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const f: typeof fetch = async (u, init) => {
    const url = new URL(String(u));
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    if (call.path === "/v1/sdk-config") return new Response("{}");
    return answer(call) ?? new Response("{}", { status: 202 });
  };
  const batches = () => calls.filter((c) => c.path === "/v1/batch");
  const self = () => calls.filter((c) => c.path === "/v1/consent/self");
  return { calls, f, batches, self };
}

const client = (e: ReturnType<typeof edge>, extra: Record<string, unknown> = {}) =>
  new Bivrotha({
    propertyKey: "bvp_t",
    storage: mem(),
    fetch: e.f,
    endpoint: "https://e",
    remoteConfig: false,
    logger: quiet,
    ...extra,
  });

describe("per-purpose consent (CS-27)", () => {
  it("setConsent writes the answer with the public key before the first batch", async () => {
    const e = edge();
    const c = client(e);
    await c.track("a");
    await c.setConsent({ analytics: true, advertising: false }, { noticeVersion: "app-3" });
    await c.flush();
    const order = e.calls.map((x) => `${x.method} ${x.path}`);
    expect(order.indexOf("PUT /v1/consent/self")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("PUT /v1/consent/self")).toBeLessThan(order.indexOf("POST /v1/batch"));
    const put = e.self()[0];
    expect(put?.query.get("k")).toBe("bvp_t");
    expect(put?.body).toEqual({
      subject: c.anonymousId,
      purposes: { analytics: true, advertising: false },
      noticeVersion: "app-3",
    });
    c.destroy();
  });

  it("each event carries the purposes granted so far", async () => {
    const e = edge();
    const c = client(e);
    await c.setConsent({ analytics: true });
    await c.track("one");
    await c.setConsent({ personalization: true, advertising: true, measurement: false });
    await c.track("two");
    await c.flush();
    const events = e.batches().flatMap((b) => b.body.events as WireEvent[]);
    expect(events.find((x) => x.eventName === "one")?.purposes).toEqual(["PURPOSE_ANALYTICS"]);
    expect(events.find((x) => x.eventName === "two")?.purposes).toEqual([
      "PURPOSE_ANALYTICS",
      "PURPOSE_PERSONALIZATION",
      "PURPOSE_ADVERTISING",
    ]);
    expect(c.consentState()).toEqual({
      analytics: "granted",
      personalization: "granted",
      advertising: "granted",
      measurement: "denied",
    });
    c.destroy();
  });

  it("a purpose moved to false is written as false; every purpose false is DELETE and a purge", async () => {
    const e = edge();
    const s = mem();
    const c = client(e, { storage: s });
    await c.setConsent({ analytics: true, personalization: true });
    await c.track("a");
    await c.setConsent({ personalization: false });
    expect(e.self().at(-1)?.method).toBe("PUT");
    expect(e.self().at(-1)?.body.purposes).toEqual({ personalization: false });
    expect(c.consent).toBe("granted");
    await c.setConsent({
      analytics: false,
      personalization: false,
      advertising: false,
      measurement: false,
    });
    expect(e.self().at(-1)).toMatchObject({ method: "DELETE", body: { subject: c.anonymousId } });
    expect([...s.m.keys()]).toEqual([]); // queue, ids and the config cache are gone
    expect(c.consent).toBe("denied");
    const names = e
      .batches()
      .flatMap((b) => (b.body.events as WireEvent[]).map((x) => x.eventName));
    expect(names).not.toContain("consent.revoke");
    c.destroy();
  });

  it("the old setConsent('granted' | 'denied') is {analytics:true} and every purpose false", async () => {
    const e = edge();
    const c = client(e);
    await c.setConsent("granted");
    expect(e.self()[0]?.body.purposes).toEqual({ analytics: true });
    await c.setConsent("denied");
    expect(e.self()[1]).toMatchObject({ method: "DELETE" });
    c.destroy();
  });

  it("setPersonalization is setConsent({ personalization }) once analytics is granted", async () => {
    const e = edge();
    const c = client(e);
    await c.setPersonalization(true); // not granted yet: local only, nothing written
    expect(e.self()).toHaveLength(0);
    await c.setConsent("granted");
    expect(e.self()[0]?.body.purposes).toEqual({ analytics: true, personalization: true });
    await c.setPersonalization(false);
    expect(e.self().at(-1)?.body.purposes).toEqual({ personalization: false });
    c.destroy();
  });

  it("an unknown purpose or a non-boolean is an error", async () => {
    const c = client(edge());
    await expect(c.setConsent({ research: true } as never)).rejects.toThrow(RangeError);
    await expect(c.setConsent({ analytics: "yes" } as never)).rejects.toThrow(RangeError);
    c.destroy();
  });

  it("a write the edge refuses for good is reported once and does not hold the batch", async () => {
    const errors: string[] = [];
    const e = edge((c) =>
      c.path === "/v1/consent/self"
        ? new Response(JSON.stringify({ error: "visitor_token_required" }), { status: 401 })
        : undefined,
    );
    const c = client(e, { onError: (x: { kind: string }) => errors.push(x.kind) });
    await c.setConsent({ analytics: true });
    await c.track("a");
    await c.flush();
    expect(errors).toEqual(["consent"]);
    expect(e.batches()).toHaveLength(1);
    c.destroy();
  });

  it("a write that fails offline is repeated before the batch, once the edge answers", async () => {
    let down = true;
    const e = edge((c) =>
      down && c.path === "/v1/consent/self" ? new Response("", { status: 503 }) : undefined,
    );
    const c = client(e, { retry: { baseDelayMs: 1, maxDelayMs: 2 } });
    await c.setConsent({ analytics: true });
    await c.track("a");
    expect(e.batches()).toHaveLength(0); // the batch waits for the answer
    down = false;
    await c.flush();
    expect(e.self().length).toBeGreaterThanOrEqual(2);
    expect(e.batches()).toHaveLength(1);
    c.destroy();
  });

  it("recordConsent: false keeps the old behaviour: no write, a consent.revoke event", async () => {
    const e = edge();
    const c = client(e, { recordConsent: false });
    await c.setConsent({ analytics: true });
    await c.track("a");
    await c.flush();
    await c.setConsent({
      analytics: false,
      personalization: false,
      advertising: false,
      measurement: false,
    });
    expect(e.self()).toHaveLength(0);
    const names = e
      .batches()
      .flatMap((b) => (b.body.events as WireEvent[]).map((x) => x.eventName));
    expect(names).toContain("consent.revoke");
    c.destroy();
  });

  it("the state the app already holds (the consent option) is not written to the edge", async () => {
    const e = edge();
    const c = client(e, { consent: "granted" });
    await c.ready();
    await c.track("a");
    await c.flush();
    expect(e.self()).toHaveLength(0);
    expect(c.consent).toBe("granted");
    c.destroy();
  });
});

describe("stored consent (CS-12)", () => {
  const doc = (consent: object) => (c: Call) =>
    c.path.startsWith("/v1/profiles/") ? new Response(JSON.stringify({ consent })) : undefined;

  it("syncConsent applies what the document grants; nothing is written back", async () => {
    const e = edge(
      doc({ purposes: ["analytics", "personalization_site"], denied: ["advertising"] }),
    );
    const c = client(e, { visitorToken: "tok" });
    await c.syncConsent();
    const read = e.calls.find((x) => x.path.startsWith("/v1/profiles/"));
    expect(read?.path).toBe(`/v1/profiles/${c.anonymousId}`);
    expect(read?.query.get("sections")).toBe("consent");
    expect(read?.headers["X-Bivrotha-Visitor"]).toBe("tok");
    expect(c.consentState()).toEqual({
      analytics: "granted",
      personalization: "granted",
      advertising: "denied",
      measurement: "unknown",
    });
    expect(e.self()).toHaveLength(0);
    c.destroy();
  });

  it("a local denial always wins; a stored denial reaches the device", async () => {
    const e = edge(doc({ purposes: ["analytics"], denied: [] }));
    const c = client(e);
    await c.setConsent({ analytics: false });
    await c.syncConsent();
    expect(c.consent).toBe("denied");
    c.destroy();
    const e2 = edge(doc({ purposes: [], denied: ["analytics"] }));
    const d = client(e2);
    await d.setConsent({ analytics: true });
    await d.syncConsent();
    expect(d.consent).toBe("denied");
    d.destroy();
  });

  it("a document that cannot be read leaves what was known", async () => {
    const e = edge((c) =>
      c.path.startsWith("/v1/profiles/") ? new Response("", { status: 503 }) : undefined,
    );
    const c = client(e);
    await c.setConsent({ analytics: true });
    await c.syncConsent();
    expect(c.consent).toBe("granted");
    c.destroy();
  });

  it("identify calls it when the storedConsent option is on, and opens the held events", async () => {
    const e = edge(doc({ purposes: ["analytics"], denied: [] }));
    const c = client(e, { storedConsent: true });
    await c.identify("u9"); // held in memory while consent is unknown, sent once the document grants
    expect(c.consent).toBe("granted");
    await c.flush();
    const names = e
      .batches()
      .flatMap((b) => (b.body.events as WireEvent[]).map((x) => x.eventName));
    expect(names).toContain("identify");
    expect(e.self()).toHaveLength(0);
    c.destroy();
  });
});

describe("reset on a shared device (CS-14)", () => {
  it("reset() puts consent back to unknown, removes the stored ids and sends nothing for the next person", async () => {
    const e = edge();
    const s = mem();
    const c = client(e, { storage: s, visitorToken: "old" });
    await c.setConsent({ analytics: true, personalization: true });
    await c.track("a");
    await c.flush();
    const old = c.anonymousId;
    const before = e.batches().length;
    await c.reset();
    expect(c.anonymousId).not.toBe(old);
    expect(c.consent).toBe("unknown");
    expect(c.consentState()).toEqual({
      analytics: "unknown",
      personalization: "unknown",
      advertising: "unknown",
      measurement: "unknown",
    });
    expect(s.m.get("bvr_aid")).toBeUndefined();
    expect(s.m.get("bvr_pz")).toBeUndefined();
    // the old person's visitor token is gone from later reads
    const revoke = e.calls.find((x) => x.path === "/v1/visitor-tokens/revoke");
    expect(revoke?.headers["X-Bivrotha-Visitor"]).toBe("old");
    await c.track("b");
    await c.flush();
    expect(e.batches()).toHaveLength(before); // nothing is sent until consent is set again
    await c.setConsent({ analytics: true });
    await c.flush();
    expect(e.batches().length).toBeGreaterThan(before);
    const put = e.self().at(-1);
    expect(put?.body.subject).toBe(c.anonymousId); // the new id, never the old one
    c.destroy();
  });
});
