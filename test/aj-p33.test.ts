import { describe, expect, it } from "vitest";
import { Bivrotha, type Flag, FLAGS_USAGE_FLUSH_MS, FLAGS_USAGE_MAX_ROWS } from "../src/index";

const flag: Flag = {
  key: "usage_me",
  enabled: true,
  default_variant: "control",
  variants: [{ key: "control", weight: 1 }],
};
const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: async (k: string) => m.get(k) ?? null,
    setItem: async (k: string, v: string) => void m.set(k, v),
    removeItem: async (k: string) => void m.delete(k),
  };
};

function client() {
  const posts: unknown[] = [];
  const f: typeof fetch = async (u, init) => {
    const url = String(u);
    if (url.includes("/v1/flags/usage")) {
      posts.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 202 });
    }
    if (url.includes("/v1/flags")) return new Response(JSON.stringify({ flags: [flag] }));
    if (url.includes("/v1/sdk-config")) return new Response("{}");
    return new Response("{}", { status: 202 });
  };
  const c = new Bivrotha({ propertyKey: "bvp_x", storage: mem(), fetch: f, logger: quiet });
  return { c, posts };
}

describe("flag usage counters (AJ-75)", () => {
  it("send at most once a minute, 500 rows a request", () => {
    expect(FLAGS_USAGE_FLUSH_MS).toBe(60_000);
    expect(FLAGS_USAGE_MAX_ROWS).toBe(500);
  });

  it("counts served variants while analytics is granted and sends them", async () => {
    const { c, posts } = client();
    await c.setConsent("granted");
    await c.setPersonalization(true);
    await c.variant("usage_me");
    await c.variant("usage_me");
    await c.flushFlagUsage();
    expect(posts).toEqual([{ counts: [{ key: "usage_me", variant: "control", n: 2 }] }]);
  });

  it("counts nothing before analytics consent", async () => {
    const { c, posts } = client();
    await c.variant("usage_me");
    await c.flushFlagUsage();
    expect(posts).toEqual([]);
  });
});
