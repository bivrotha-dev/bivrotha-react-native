import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "../src/index";

const storage = () => {
  const m = new Map<string, string>();
  return {
    getItem: async (k: string) => m.get(k) ?? null,
    setItem: async (k: string, v: string) => void m.set(k, v),
    removeItem: async (k: string) => void m.delete(k),
  };
};
const logger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() });
const make = (propertyKey: string, l = logger()) =>
  new Bivrotha({ propertyKey, storage: storage(), logger: l, remoteConfig: false });

// Same vectors as sdk/conformance.json `credentialPrefix`, client = browser.
describe("credential prefix (DX-11)", () => {
  it.each(["bvk_x", "bvpat_x"])("refuses %s with secret_key_in_client", (key) => {
    expect(() => make(key)).toThrowError(expect.objectContaining({ code: "secret_key_in_client" }));
  });

  it("never prints the key", () => {
    const l = logger();
    try {
      make("bvk_topsecret", l);
    } catch (e) {
      expect((e as Error).message).not.toContain("topsecret");
    }
    expect(JSON.stringify(l.warn.mock.calls)).not.toContain("topsecret");
  });

  it("warns once for another prefix and still initialises", () => {
    const l = logger();
    expect(make("pk_live_x", l)).toBeDefined();
    expect(l.warn).toHaveBeenCalledTimes(1);
    expect(l.warn).toHaveBeenCalledWith("[bivrotha]", "propertyKey should start with bvp_");
  });

  it("does not warn for a bvp_ key", () => {
    const l = logger();
    make("bvp_x", l);
    expect(l.warn).not.toHaveBeenCalled();
  });
});
