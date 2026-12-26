// The mobile cases of the `wrongRegion` section of sdk/conformance.json (CS-56).
import { expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type SdkError, type Storage } from "../src/index";

type Case = {
  name: string;
  scopes: string[];
  response: { status: number; body: unknown };
  steps: { do: string; name?: string }[];
  expect: { requests: number; status: string; region?: string; endpoint?: string };
};
const cases = (whole as unknown as { wrongRegion: { cases: Case[] } }).wrongRegion.cases.filter(
  (c) => c.scopes.includes("mobile"),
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
  it(`wrongRegion: ${c.name}`, async () => {
    let requests = 0;
    const f: typeof fetch = async (u) => {
      // the consent record (PUT /v1/consent/self) is not one of the batches the cases count
      if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
      requests++;
      return new Response(JSON.stringify(c.response.body), { status: c.response.status });
    };
    const errors: SdkError[] = [];
    const bv = new Bivrotha({
      propertyKey: "pk",
      storage: storage(),
      fetch: f,
      remoteConfig: false,
      onError: (e) => errors.push(e),
    });
    await bv.setConsent("granted");
    for (const s of c.steps) {
      if (s.do === "track") await bv.track(s.name ?? "e");
      else if (s.do === "flush") await bv.flush();
      else throw new Error(`unknown step ${s.do}`);
    }
    expect(requests).toBe(c.expect.requests);
    expect(bv.status()).toBe(c.expect.status);
    if (c.expect.status === "wrong_region") {
      expect(bv.wrongRegion()).toMatchObject({
        region: c.expect.region,
        edgeRegion: "us",
        endpoint: c.expect.endpoint,
      });
      const halts = errors.filter((e) => e.kind === "wrong_region");
      expect(halts).toHaveLength(1); // once, never one per refused batch
      expect(halts[0]).toMatchObject({ region: "eu", endpoint: "https://edge-eu.bivrotha.com" });
    } else expect(bv.wrongRegion()).toBeUndefined();
    bv.destroy();
  });
}
