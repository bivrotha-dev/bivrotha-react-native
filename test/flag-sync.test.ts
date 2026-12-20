import { describe, expect, it } from "vitest";
import conformance from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Flag, type Storage, type WireEvent } from "../src/index";

const mem = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};
const quiet = { error() {}, warn() {}, info() {}, debug() {} };

/** A client on a fake edge that serves `flags` and records every event sent. */
function client(flags: Flag[], o: { bootstrap?: Flag[] | Record<string, string> } = {}) {
  const sent: WireEvent[] = [];
  const urls: string[] = [];
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    urls.push(String(u));
    if (String(u).includes("/v1/flags")) return new Response(JSON.stringify({ flags }));
    if (String(u).includes("/v1/sdk-config")) return new Response("{}");
    sent.push(...(JSON.parse(String(init?.body)) as { events: WireEvent[] }).events);
    return new Response("{}", { status: 202 });
  };
  const c = new Bivrotha({
    propertyKey: "bvp_x",
    storage: mem(),
    fetch: f,
    logger: quiet,
    ...(o.bootstrap ? { bootstrap: { flags: o.bootstrap } } : {}),
  });
  return { c, sent, urls };
}

describe("shared conformance: flagSync", () => {
  type Case = {
    name: string;
    flags: Flag[];
    consent: string[];
    flag: string;
    fallback?: string;
    ready: boolean;
    reads?: number;
    expect: { variant: string; exposures: number };
  };
  const cases = (conformance as unknown as { flagSync: { cases: Case[] } }).flagSync.cases;
  it.each(cases)("$name", async (k) => {
    const { c, sent } = client(k.flags, k.ready ? { bootstrap: k.flags } : {});
    if (k.consent.includes("analytics")) await c.setConsent("granted");
    if (k.consent.includes("personalization")) await c.setPersonalization(true);
    let got = "";
    for (let i = 0; i < (k.reads ?? 1); i++)
      got = c.flagSync(k.flag, k.fallback ? { fallback: k.fallback } : {});
    expect(got).toBe(k.expect.variant);
    await c.flush();
    expect(sent.filter((e) => e.eventName === "$exposure")).toHaveLength(k.expect.exposures);
  });
});

describe("react-native bootstrap (DX-25)", () => {
  const hero: Flag = {
    key: "hero",
    enabled: true,
    default_variant: "control",
    variants: [{ key: "b", weight: 1 }],
  };

  it("a bootstrapped rule set answers at once with no request, and flagsReady is true", async () => {
    const { c, urls } = client([hero], { bootstrap: [hero] });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    expect(c.flagsReady()).toBe(true);
    expect(c.flagSync("hero")).toBe("b");
    // the seed answers at once; the first variant() load then replaces it with the live document
    expect(urls.filter((u) => u.includes("/v1/flags"))).toHaveLength(0);
    expect(await c.variant("hero")).toBe("b");
  });

  it("a variants map is served until a rule set is loaded, then the document decides", async () => {
    const { c } = client([{ ...hero, variants: [{ key: "c", weight: 1 }] }], {
      bootstrap: { hero: "b" },
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    expect(c.flagsReady()).toBe(false);
    expect(c.flagSync("hero")).toBe("b");
    await c.variant("hero");
    expect(c.flagsReady()).toBe(true);
    expect(c.flagSync("hero")).toBe("c");
  });

  it("without personalization the fallback wins over the bootstrap", async () => {
    const { c } = client([hero], { bootstrap: { hero: "b" } });
    await c.setConsent("granted");
    expect(c.flagSync("hero", { fallback: "off" })).toBe("off");
  });
});
