import { describe, expect, it } from "vitest";
import { Bivrotha, type Storage, type WireEvent } from "../src/index";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});
const quiet = { error() {}, warn() {}, info() {}, debug() {} };

function app(role?: string) {
  const events: WireEvent[] = [];
  const calls: { url: string; method: string; body: unknown }[] = [];
  const f: typeof fetch = async (u, init) => {
    const url = String(u);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.includes("/v1/events") || url.includes("/v1/batch")) {
      events.push(...(body.events ?? [body]));
      return new Response("{}", { status: 202 });
    }
    calls.push({ url, method, body });
    return new Response(
      JSON.stringify({ wearers: [{ id: "mia", label: "Mia", relation: "child" }] }),
    );
  };
  const bv = new Bivrotha({
    recordConsent: false, // this test does not read the consent write (CS-27)
    propertyKey: "pk",
    storage: mem(),
    fetch: f,
    batchSize: 1,
    remoteConfig: false,
    logger: quiet,
    ...(role ? { role } : {}),
  });
  return { bv, events, calls };
}

describe("event context and wearers (PF-18, PF-19, PF-20)", () => {
  it("sends the role, forSelf, recipient and wearer in context", async () => {
    const { bv, events } = app("buyer");
    await bv.setConsent("granted");
    await bv.track("item_viewed", { item_id: "i1" });
    bv.setRole("seller");
    await bv.track("listing_created", {}, { forSelf: false, recipient: "children", wearer: "mia" });
    await bv.track("x", {}, { role: "staff", forSelf: true });
    bv.setRole();
    await bv.track("y");
    const [a, b, c, d] = events;
    expect(a?.context).toMatchObject({ role: "buyer" });
    expect(a?.context.forSelf).toBeUndefined();
    expect(b?.context).toMatchObject({
      role: "seller",
      forSelf: false,
      recipient: "children",
      wearer: "mia",
    });
    expect(c?.context).toMatchObject({ role: "staff", forSelf: true });
    expect(d?.context.role).toBe("buyer"); // clearing falls back to the role option
  });

  it("wearers list, set and remove use the one-wearer routes, and need consent", async () => {
    const { bv, calls } = app();
    expect(await bv.wearers.list()).toEqual([]);
    expect(calls).toHaveLength(0);
    await bv.setConsent("granted");
    expect(await bv.wearers.list()).toEqual([{ id: "mia", label: "Mia", relation: "child" }]);
    await bv.wearers.set("mia", {
      label: "Mia",
      relation: "child",
      sizes: { "footwear.size_kids": ["3Y"] },
    });
    await bv.wearers.remove("mia");
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT", "DELETE"]);
    expect(calls[1]?.url).toContain("/wearers/mia?k=pk");
    expect(calls[1]?.body).toEqual({
      label: "Mia",
      relation: "child",
      sizes: { "footwear.size_kids": ["3Y"] },
    });
  });
});
