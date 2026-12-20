import { describe, expect, it } from "vitest";
import {
  type AppStateLike,
  attachLifecycle,
  attributionFromUrl,
  Bivrotha,
  evaluate,
  type Flag,
  globMatch,
  type Storage,
  screenTracker,
  setPushToken,
  uuidv7,
} from "../src/index";

const mem = (m = new Map<string, string>()): Storage & { m: Map<string, string> } => ({
  m,
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

type Call = { url: string; method: string; body?: unknown };

/** Attributes without the session id every event carries. */
const noSession = ({ $session_id: _session, ...rest }: Record<string, unknown>) => rest;

function edge(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    const url = String(u);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    const path = new URL(url).pathname;
    const hit = Object.entries(routes).find(([p]) => path === p || path.endsWith(p));
    return new Response(JSON.stringify(hit?.[1] ?? {}), { status: hit ? 200 : 202 });
  };
  return { calls, f };
}

const FLAG: Flag = {
  key: "checkout",
  enabled: true,
  default_variant: "control",
  variants: [{ key: "treatment", weight: 1 }],
};

describe("personalization surface", () => {
  it("fails closed with no network call until both consents are given", async () => {
    const e = edge({ "/v1/flags": { flags: [FLAG] } });
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      endpoint: "https://e",
      remoteConfig: false, // the config read is the one request consent alone allows
    });
    expect(await c.variant("checkout")).toBe("control");
    expect(await c.features(["*"])).toEqual({});
    expect(await c.recommend({ candidateIds: ["a"] })).toEqual([]);
    await c.setConsent("granted");
    expect(await c.variant("checkout", { fallback: "off" })).toBe("off");
    // consent alone reads the rules (a `necessary` flag needs no personalization, AJ-67); nothing is sent
    expect(e.calls.filter((x) => x.method !== "GET")).toHaveLength(0);
    expect(e.calls.every((x) => new URL(x.url).pathname === "/v1/flags")).toBe(true);
  });

  it("evaluates flags locally and tracks one $exposure", async () => {
    const e = edge({ "/v1/flags": { flags: [FLAG] } });
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      endpoint: "https://e",
      batchSize: 1,
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    expect(await c.variant("checkout")).toBe("treatment");
    expect(await c.variant("checkout")).toBe("treatment");
    expect(await c.variant("missing", { fallback: "x" })).toBe("x");
    expect(e.calls.filter((x) => x.url.includes("/v1/flags"))).toHaveLength(1);
    const exposures = e.calls
      .filter((x) => x.url.includes("/v1/batch"))
      .flatMap((x) => (x.body as { events: { eventName: string }[] }).events)
      .filter((ev) => ev.eventName === "$exposure");
    expect(exposures).toHaveLength(1);
  });

  it("exposure: false reads without an event; exposed() sends one with the rule id (AJ-71)", async () => {
    const e = edge({ "/v1/flags": { flags: [FLAG] } });
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      endpoint: "https://e",
      batchSize: 1,
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    const sent = () =>
      e.calls
        .filter((x) => x.url.includes("/v1/batch"))
        .flatMap((x) => (x.body as { events: { eventName: string; attributes: object }[] }).events)
        .filter((ev) => ev.eventName === "$exposure");
    expect(await c.variant("checkout", { exposure: false })).toBe("treatment");
    expect(sent()).toHaveLength(0);
    expect(await c.exposed("checkout")).toBe(true);
    expect(await c.exposed("checkout")).toBe(false);
    expect(await c.exposed("missing")).toBe(false);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.attributes).toMatchObject({
      flag: "checkout",
      variant: "treatment",
      rule_id: "fallthrough",
    });
  });

  it("serves rule variants and typed values (ruleset v2)", async () => {
    const flag = {
      ...FLAG,
      key: "limit",
      type: "number" as const,
      default_variant: "low",
      rollout_pct: 0,
      variants: [
        { key: "low", weight: 1, value: 10 },
        { key: "high", weight: 1, value: 20 },
      ],
      rules: [{ conditions: [{ attr: "trait.plan", op: "eq", value: "pro" }], variant: "high" }],
    };
    const e = edge({ "/v1/flags": { environment: "prod", flags: [flag] } });
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      endpoint: "https://e",
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    expect(await c.variant("limit", { traits: { plan: "pro" } })).toBe("high");
    expect(await c.value("limit", 0, { traits: { plan: "pro" } })).toBe(20);
    expect(await c.value("limit", 0)).toBe(10);
    expect(await c.value("limit", "x")).toBe("x");
    expect(await c.value("missing", 5)).toBe(5);
  });

  it("flag read failure returns the fallback", async () => {
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      endpoint: "https://e",
      fetch: async () => new Response("", { status: 500 }),
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    expect(await c.variant("checkout", { fallback: "safe" })).toBe("safe");
  });

  it("features filter by glob and default missing values to 0", async () => {
    const e = edge({
      "/features": {
        features: [
          { key: "affinity:commerce.footwear", value: 0.7 },
          { key: "affinity:commerce.bags" },
          { key: "ltv" },
        ],
      },
    });
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      endpoint: "https://e",
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    await c.identify("acct-1");
    expect(await c.features(["affinity:*"])).toEqual({
      "affinity:commerce.footwear": 0.7,
      "affinity:commerce.bags": 0,
    });
    expect(e.calls.at(-1)?.url).toBe(
      "https://e/v1/profiles/acct-1/features?k=pk&purpose=personalization&keys=affinity%3A*",
    );
  });

  it("recommend posts the browser SDK body and maps items", async () => {
    const e = edge({ "/v1/recommend": { items: [{ itemId: "b", score: 2 }, { itemId: "a" }] } });
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      endpoint: "https://e",
    });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    expect(await c.recommend({ candidateIds: ["a", "b"], limit: 2 })).toEqual([
      { id: "b", score: 2 },
      { id: "a", score: 0 },
    ]);
    expect(e.calls.at(-1)?.body).toEqual({
      timeoutMs: 250,
      subject: c.anonymousId,
      candidateIds: ["a", "b"],
      limit: 2,
    });
  });

  it("recommendations sends the one body, non-personal without personalization", async () => {
    const e = edge({
      "/v1/recommend": {
        recId: "r1",
        strategy: "trending",
        items: [{ id: "x", score: 3, reason: { code: "trending" }, title: "Shoe" }],
      },
    });
    const c = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: e.f,
      endpoint: "https://e",
    });
    expect((await c.recommendations({ slot: "home" })).items).toEqual([]);
    expect(e.calls).toEqual([]); // no consent: nothing sent
    await c.setConsent("granted");
    const out = await c.recommendations({
      catalog: "shop",
      strategy: "similar",
      itemId: "s1",
      limit: 4,
    });
    expect(out).toEqual({
      recId: "r1",
      strategy: "trending",
      items: [{ id: "x", score: 3, reason: { code: "trending" }, fields: { title: "Shoe" } }],
    });
    // no subject: the answer is the same for everyone, so it is a GET with a query (RC-78)
    const last = e.calls.at(-1);
    expect(last?.method).toBe("GET");
    expect(last?.body).toBeUndefined();
    expect(Object.fromEntries(new URL(last?.url ?? "").searchParams)).toEqual({
      k: "pk",
      catalog: "shop",
      strategy: "similar",
      itemId: "s1",
      limit: "4",
    });
  });

  it("recommendations is a POST with a subject or options a query cannot carry, and names its client", async () => {
    const seen: { method?: string | undefined; client?: string | undefined }[] = [];
    const f: typeof fetch = async (_u, init) => {
      const h = init?.headers as Record<string, string> | undefined;
      if (String(_u).includes("/v1/sdk-config")) return new Response("{}");
      seen.push({ method: init?.method, client: h?.["x-bivrotha-client"] });
      return new Response("{}");
    };
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      endpoint: "https://e",
      recordConsent: false,
    });
    await c.setConsent("granted");
    await c.recommendations({ slot: "home" });
    await c.recommendations({ seenIds: ["a"] });
    await c.recommendations({ filters: { attributes: { color: "red" } } });
    await c.setPersonalization(true);
    await c.recommendations({ slot: "home" });
    expect(seen.map((x) => x.method)).toEqual(["GET", "POST", "POST", "POST"]);
    for (const x of seen) expect(x.client).toMatch(/^react-native\/\d/);
  });

  it("personalization survives restart and is purged on revoke", async () => {
    const s = mem();
    const e = edge({});
    const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
    await c2.setConsent("granted");
    expect(c2.personalization).toBe(true);
    await c2.setConsent("denied");
    expect(c2.personalization).toBe(false);
    expect(s.m.has("bvr_pz")).toBe(false);
  });

  it("evaluate respects audience and rollout", () => {
    expect(evaluate({ ...FLAG, audience: "vip" }, "u1").variant).toBe("control");
    expect(evaluate({ ...FLAG, audience: "vip" }, "u1", ["vip"]).variant).toBe("treatment");
    expect(evaluate({ ...FLAG, rollout_pct: 0 }, "u1").exposure).toBe(false);
    expect(evaluate({ ...FLAG, enabled: false }, "u1").variant).toBe("control");
  });

  it("globMatch escapes regex characters", () => {
    expect(globMatch("a.b*", "a.bc")).toBe(true);
    expect(globMatch("a.b*", "axbc")).toBe(false);
  });

  it("uuidv7 has the version and variant bits and the timestamp prefix", () => {
    const id = uuidv7(0x0123456789ab);
    expect(id).toMatch(/^01234567-89ab-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("lifecycle", () => {
  function fakeAppState() {
    let fn: ((s: string) => void) | undefined;
    const a: AppStateLike & { emit(s: string): void; removed: boolean } = {
      currentState: "active",
      removed: false,
      addEventListener: (_t, f) => {
        fn = f;
        return {
          remove: () => {
            a.removed = true;
          },
        };
      },
      emit: (s) => fn?.(s),
    };
    return a;
  }

  it("tracks open, background (with flush), foreground and deep links", async () => {
    const e = edge({});
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f });
    await c.setConsent("granted");
    const app = fakeAppState();
    let urlFn: ((e: { url: string }) => void) | undefined;
    const detach = attachLifecycle(c, {
      AppState: app,
      Linking: {
        getInitialURL: async () => "myapp://product/1?utm_source=mail&token=secret",
        addEventListener: (_t, f) => {
          urlFn = f;
          return { remove() {} };
        },
      },
    });
    await new Promise((r) => setTimeout(r, 0));
    app.emit("background");
    await new Promise((r) => setTimeout(r, 0));
    app.emit("active");
    urlFn?.({ url: "https://shop.example/p?utm_campaign=x" });
    await c.flush();
    const events = e.calls
      .filter((x) => x.url.includes("/v1/batch"))
      .flatMap(
        (x) =>
          (x.body as { events: { eventName: string; attributes: Record<string, unknown> }[] })
            .events,
      );
    const names = events.map((x) => x.eventName);
    expect(names).toEqual([
      "app_opened",
      "deep_link_opened",
      "app_backgrounded",
      "app_opened",
      "deep_link_opened",
    ]);
    expect(noSession(events[1]?.attributes ?? {})).toEqual({
      link: "myapp://product/1",
      utm_source: "mail",
    });
    expect(JSON.stringify(events)).not.toContain("secret");
    detach();
    expect(app.removed).toBe(true);
  });

  it("attributionFromUrl ignores junk and malformed escapes", () => {
    expect(attributionFromUrl("not a url")).toEqual({});
    expect(attributionFromUrl("app://x?utm_medium=%E0%A4%A&utm_source=a+b#frag")).toEqual({
      link: "app://x",
      utm_source: "a b",
    });
  });

  it("screenTracker emits once per route change with the previous screen", async () => {
    const e = edge({});
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, remoteConfig: false });
    await c.setConsent("granted");
    let route = "Home";
    const onChange = screenTracker(c, { getCurrentRoute: () => ({ name: route }) });
    onChange();
    onChange();
    route = "Cart";
    onChange();
    await new Promise((r) => setTimeout(r, 0));
    await setPushToken(c, "tok", "fcm");
    await c.flush();
    const events = e.calls.flatMap(
      (x) =>
        (x.body as { events: { eventName: string; attributes: Record<string, unknown> }[] }).events,
    );
    expect(events.map((x) => noSession(x.attributes))).toEqual([
      { screen: "Home" },
      { screen: "Cart", from: "Home" },
      { provider: "fcm", token: "tok" },
      { "contact.push_token_present": true },
    ]);
  });
});

describe("expo config plugin", () => {
  // the plugin is CommonJS: Node exposes module.exports as the default export
  const load = async () =>
    (await import("../app.plugin.js")).default as unknown as (
      c: Record<string, unknown>,
      p?: Record<string, unknown>,
    ) => { ios: { privacyManifests: Record<string, unknown> }; extra: Record<string, unknown> };

  it("adds privacy manifest entries without duplicating existing ones", async () => {
    const plugin = await load();
    const once = plugin({ name: "app" }, { propertyKey: "pk_1" });
    const twice = plugin(once, { propertyKey: "pk_1" });
    const types = twice.ios.privacyManifests.NSPrivacyCollectedDataTypes as {
      NSPrivacyCollectedDataType: string;
    }[];
    expect(types.map((t) => t.NSPrivacyCollectedDataType)).toEqual([
      "NSPrivacyCollectedDataTypeUserID",
      "NSPrivacyCollectedDataTypeProductInteraction",
      "NSPrivacyCollectedDataTypeDeviceID",
    ]);
    expect(twice.ios.privacyManifests.NSPrivacyTracking).toBe(false);
    expect(twice.extra.bivrotha).toEqual({ propertyKey: "pk_1", app: { name: "app" } });
  });

  it("writes the app's name, version, build and bundle id for context.app (EV-48)", async () => {
    const plugin = await load();
    const ios = plugin({
      name: "Shop",
      version: "2.4.1",
      ios: { buildNumber: "311", bundleIdentifier: "com.example.shop" },
    });
    expect(ios.extra.bivrotha).toEqual({
      app: { name: "Shop", version: "2.4.1", build: "311", namespace: "com.example.shop" },
    });
    const android = plugin({
      version: "2.4.1",
      android: { versionCode: 42, package: "com.example.shop" },
    });
    expect(android.extra.bivrotha).toEqual({
      app: { version: "2.4.1", build: "42", namespace: "com.example.shop" },
    });
    expect(plugin({}).extra.bivrotha).toEqual({});
  });

  it("keeps an app's own tracking declaration", async () => {
    const plugin = await load();
    const out = plugin({ ios: { privacyManifests: { NSPrivacyTracking: true } } });
    expect(out.ios.privacyManifests.NSPrivacyTracking).toBe(true);
  });

  it("rejects a non-string property key", async () => {
    const plugin = await load();
    expect(() => plugin({}, { propertyKey: 1 })).toThrow(/propertyKey/);
  });
});
