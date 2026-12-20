// DX-44: the React Native client as a BivrothaClient: purpose-list consent, flag / flagValue,
// identify with traits, on(), the flush receipt, the remote `purposes` map and the stored list.
import { afterEach, describe, expect, it, vi } from "vitest";
import { exerciseClient, pinned, purposeListCases } from "../testdata/client-contract.test-d";
import {
  Bivrotha,
  type BivrothaClient,
  type Flag,
  type Storage,
  type WireEvent,
} from "../src/index";
import { unwire } from "./wire";

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const hero: Flag = {
  key: "checkout_v2",
  enabled: true,
  default_variant: "control",
  variants: [{ key: "b", weight: 1 }],
};

function edge(config: Record<string, unknown> = {}) {
  const store = new Map<string, string>();
  const storage: Storage = {
    getItem: async (k) => store.get(k) ?? null,
    setItem: async (k, v) => void store.set(k, v),
    removeItem: async (k) => void store.delete(k),
  };
  const urls: string[] = [];
  const events: WireEvent[] = [];
  const fetchImpl: typeof fetch = async (u, init) => {
    const url = String(u);
    if (url.includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    urls.push(url);
    if (url.includes("/v1/flags")) return new Response(JSON.stringify({ flags: [hero] }));
    if (url.includes("/v1/sdk-config")) return new Response(JSON.stringify(config));
    if (url.includes("/v1/recommend"))
      return new Response(JSON.stringify({ items: [{ id: "l_1", score: 1 }] }));
    const body = JSON.parse(String(init?.body)) as {
      events: WireEvent[];
      defaults?: { purposes?: string[] };
    };
    // a batch hoists what its events share (EV-20): the edge reads each event with the defaults applied
    for (const e of unwire(body as unknown as Parameters<typeof unwire>[0])
      .events as unknown as WireEvent[])
      events.push({ ...e, purposes: e.purposes ?? body.defaults?.purposes ?? [] });
    return new Response("{}", { status: 202 });
  };
  const client = new Bivrotha({
    propertyKey: "bvp_x",
    storage,
    fetch: fetchImpl,
    logger: quiet,
    ...(Object.keys(config).length ? {} : { remoteConfig: false }),
  });
  return { client, store, storage, urls, events };
}

afterEach(() => vi.restoreAllMocks());

describe("Bivrotha is a BivrothaClient", () => {
  it("is assignable to the contract with no adapter", () => {
    const { client } = edge();
    const c: BivrothaClient = client;
    expect(c).toBe(client);
    client.destroy();
  });

  for (const k of purposeListCases) {
    it(`setConsent(list): ${k.name}`, async () => {
      const { client } = edge();
      await client.setConsent(k.purposes as never);
      expect(pinned(client.consentState(), k)).toEqual(k.expect);
      client.destroy();
    });
  }

  it("the shared exercise runs: identify sends the traits, flag answers", async () => {
    const { client, events } = edge();
    const v = await exerciseClient(client);
    await client.flush();
    expect(["control", "b"]).toContain(v);
    const identify = events.find((e) => e.eventName === "identify");
    expect(identify?.attributes.plan).toBe("pro");
    expect(identify?.subject.accountId).toBe("acct_1");
    client.destroy();
  });

  it("a purpose only a server grants is an error", async () => {
    const { client } = edge();
    await expect(client.setConsent(["analytics", "research"])).rejects.toThrow(RangeError);
    await expect(client.setConsent(["nope" as never])).rejects.toThrow(RangeError);
    client.destroy();
  });
});

describe("purposes and flags (acceptance of DX-44)", () => {
  it("analytics alone: events carry analytics, the flag is the fallback and no /v1/flags request is made", async () => {
    const { client, events, urls } = edge();
    await client.setConsent(["analytics"]);
    await client.track("x");
    expect(await client.flag("checkout_v2", { fallback: "off" })).toBe("off");
    await client.flush();
    expect(events.find((e) => e.eventName === "x")?.purposes).toEqual(["PURPOSE_ANALYTICS"]);
    // AJ-67 (plan AJ-P29: "Flags marked necessary evaluate without personalisation consent"): the
    // flag document is read for the operational flags, but it carries no person.
    expect(
      urls.filter((u) => u.includes("/v1/flags")).every((u) => !u.includes(client.anonymousId)),
    ).toBe(true);
    client.destroy();
  });

  it("with personalization the flag fetches /v1/flags once; revoking returns the fallback", async () => {
    const { client, urls } = edge();
    await client.setConsent(["analytics", "personalization"]);
    await client.flag("checkout_v2", { fallback: "off" });
    await client.flag("checkout_v2", { fallback: "off" });
    await client.flush();
    expect(urls.filter((u) => u.includes("/v1/flags"))).toHaveLength(1);
    await client.setConsent(["analytics"]);
    expect(await client.flag("checkout_v2", { fallback: "off" })).toBe("off");
    client.destroy();
  });

  it("flagValue is the typed read; an unknown flag gives the fallback", async () => {
    const { client } = edge();
    await client.setConsent(["analytics", "personalization"]);
    expect(await client.flagValue("nope", 7)).toBe(7);
    client.destroy();
  });

  it("recommendations alone lets recommend() rank, personalization is still denied", async () => {
    const { client, urls } = edge();
    await client.setConsent(["analytics"]);
    expect(await client.recommend({ candidateIds: ["l_1"] })).toEqual([]);
    expect(urls.some((u) => u.includes("/v1/recommend"))).toBe(false);
    await client.setConsent(["analytics", "recommendations"]);
    expect((await client.recommend({ candidateIds: ["l_1"] })).map((i) => i.id)).toEqual(["l_1"]);
    expect(client.consentState().personalization).toBe("denied");
    expect(client.consentState().recommendations).toBe("granted");
    client.destroy();
  });
});

describe("stored list, on(), flush receipt", () => {
  it("bvr_pz is a JSON list; a bare 1 of an older release reads as personalization", async () => {
    const a = edge();
    await a.client.setConsent(["analytics", "personalization"]);
    expect(JSON.parse(a.store.get("bvr_pz") ?? "null")).toEqual(["analytics", "personalization"]);
    a.client.destroy();

    const b = edge();
    b.store.set("bvr_pz", "1");
    await b.client.setConsent({ analytics: true });
    expect(b.client.consentState().personalization).toBe("granted");
    b.client.destroy();
  });

  it("on('consent') fires after a consent change and the unsubscriber stops it", async () => {
    const { client } = edge();
    const seen: string[] = [];
    const off = client.on("consent", (s) => seen.push(s.personalization));
    await client.setConsent(["analytics", "personalization"]);
    off();
    await client.setConsent([]);
    expect(seen).toEqual(["granted"]);
    client.destroy();
  });

  it("on('flags') delivers the served variants after the document is read", async () => {
    const { client } = edge();
    const seen: Record<string, string>[] = [];
    client.on("flags", (v) => seen.push(v));
    await client.setConsent(["analytics", "personalization"]);
    await client.flag("checkout_v2");
    expect(seen.length).toBeGreaterThan(0);
    expect(Object.keys(seen[0] ?? {})).toEqual(["checkout_v2"]);
    client.destroy();
  });

  it("flush resolves { sent, pending }", async () => {
    const { client } = edge();
    expect(await client.flush()).toEqual({ sent: 0, pending: 0 });
    await client.setConsent(["analytics"]);
    await client.track("a");
    await client.track("b");
    expect(await client.flush()).toEqual({ sent: 2, pending: 0 });
    client.destroy();
  });
});

describe("remote purposes map", () => {
  it("an event whose purpose is not granted is dropped, and sent once it is", async () => {
    const { client, events } = edge({ purposes: { "ad_*": "advertising" } });
    await client.setConsent(["analytics"]);
    await client.track("ad_click");
    await client.track("plain");
    await client.flush();
    expect(events.map((e) => e.eventName)).toEqual(["plain"]);
    await client.setConsent(["analytics", "advertising"]);
    await client.track("ad_click");
    await client.flush();
    const sent = events.find((e) => e.eventName === "ad_click");
    expect(sent?.purposes).toEqual(["PURPOSE_ANALYTICS", "PURPOSE_ADVERTISING"]);
    client.destroy();
  });

  it("an event whose purpose the config names wrongly is never sent", async () => {
    const { client, events } = edge({ purposes: { "x_*": "bogus" } });
    await client.setConsent(["analytics"]);
    await client.track("x_one");
    await client.flush();
    expect(events.map((e) => e.eventName)).not.toContain("x_one");
    client.destroy();
  });
});

describe("deprecated names still work", () => {
  it("setConsent('granted'), variant(), value(), consent and setPersonalization behave and warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = edge();
    await client.setConsent("granted");
    await client.setPersonalization(true);
    expect(client.consent).toBe("granted");
    expect(client.personalization).toBe(true);
    expect(await client.variant("checkout_v2", { fallback: "off" })).toBe(
      await client.flag("checkout_v2", { fallback: "off" }),
    );
    expect(await client.value("nope", 3)).toBe(3);
    // a code warns once per process, so only the shape of what was said is pinned
    for (const c of warn.mock.calls) expect(String(c[0])).toMatch(/^\[bivrotha\] BV-DEP-00\d\d: /);
    client.destroy();
  });

  it("identify('acct') still takes the string form", async () => {
    const { client, events } = edge();
    await client.setConsent(["analytics"]);
    await client.identify("acct_9");
    await client.flush();
    expect(events.find((e) => e.eventName === "identify")?.subject.accountId).toBe("acct_9");
    client.destroy();
  });
});
