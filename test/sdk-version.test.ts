import { beforeEach, describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, SDK_VERSION, type Storage } from "../src/index";
import { compareVersions, resetSdkVersionNotices } from "../src/rules";

type Case = {
  name: string;
  config: { sdkVersions?: Record<string, unknown> };
  reloads: number;
  expect: {
    status: { status: string; minSupported: string | null; recommended: string | null };
    logs: number;
    codes: string[];
  };
};
const cases = (whole as unknown as { sdkVersions: { cases: Case[] } }).sdkVersions.cases;
const NAME = "bivrotha-react-native";

const storage = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

const serve =
  (doc: unknown): typeof fetch =>
  async () =>
    new Response(JSON.stringify(doc), { status: 200, headers: { etag: '"1"' } });

describe("version guidance (DX-56)", () => {
  beforeEach(() => resetSdkVersionNotices());

  it("compares by number", () => {
    expect(compareVersions("0.9.0", "0.10.0")).toBe(-1);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
  });

  for (const c of cases) {
    it(c.name, async () => {
      const fill = (v: unknown) =>
        JSON.parse(JSON.stringify(v).replaceAll("$self", NAME).replaceAll("$own", SDK_VERSION));
      const doc = fill(c.config);
      const out: string[] = [];
      const logger = {
        error: () => {},
        debug: () => {},
        warn: (...a: unknown[]) => void out.push(a.join(" ")),
        info: (...a: unknown[]) => void out.push(a.join(" ")),
      };
      const bv = new Bivrotha({
        propertyKey: "bvp_t",
        storage: storage(),
        fetch: serve(doc),
        endpoint: "https://e/",
        logger,
      });
      for (let i = 0; i < c.reloads; i++) await bv.refreshConfig();
      expect(out).toHaveLength(c.expect.logs);
      for (const code of c.expect.codes) expect(out.join("\n")).toContain(code);
      const st = bv.sdkStatus();
      expect(st).toMatchObject({ name: NAME, version: SDK_VERSION, ...fill(c.expect.status) });
    });
  }

  it("an SDK below the minimum warns once, says why, and keeps sending", async () => {
    const out: string[] = [];
    const sent: string[] = [];
    const f: typeof fetch = async (u) => {
      if (String(u).includes("/v1/sdk-config"))
        return new Response(
          JSON.stringify({
            sdkVersions: { [NAME]: { minSupported: "99.0.0", message: "Please update" } },
          }),
        );
      sent.push(String(u));
      return new Response("{}", { status: 202 });
    };
    const bv = new Bivrotha({
      propertyKey: "bvp_t",
      storage: storage(),
      fetch: f,
      endpoint: "https://e/",
      logger: {
        error: () => {},
        debug: () => {},
        info: () => {},
        warn: (...a: unknown[]) => void out.push(a.join(" ")),
      },
    });
    expect(bv.sdkStatus().status).toBe("ok");
    await bv.refreshConfig();
    await bv.refreshConfig();
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("sdk_below_min_supported");
    expect(out[0]).toContain("Please update");
    expect(out[0]).toContain("https://bivrotha.com/docs/sdk-stability");
    expect(bv.sdkStatus()).toEqual({
      name: NAME,
      version: SDK_VERSION,
      status: "below_min_supported",
      minSupported: "99.0.0",
      recommended: null,
    });
    await bv.setConsent("granted");
    await bv.track("a");
    await bv.flush();
    expect(sent.some((u) => u.includes("/v1/batch") || u.includes("/v1/events"))).toBe(true);
  });
});
