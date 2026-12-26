import { describe, expect, it, vi } from "vitest";
import suite from "../testdata/conformance.json";
import { createFirstPartyHandoff } from "../src/first-party";
import { attachLifecycle } from "../src/lifecycle";

function ctx(subject: string | undefined, status = 200, body: unknown = {}) {
  const seen: { path: string; body: Record<string, unknown>; headers: Record<string, string> }[] =
    [];
  return {
    seen,
    c: {
      base: "https://edge.example",
      propertyKey: "bvp_k",
      subject: () => subject,
      headers: () => ({ "X-Bivrotha-App": "com.example.app" }),
      fetch: (async (u: string, init: RequestInit) => {
        seen.push({
          path: new URL(u).pathname,
          body: JSON.parse(String(init.body)),
          headers: init.headers as Record<string, string>,
        });
        return new Response(JSON.stringify(body), { status });
      }) as unknown as typeof fetch,
    },
  };
}

describe("first-party handoff (MK-80)", () => {
  it("adds a first_party token to the link, with the app id", async () => {
    const { c, seen } = ctx("anon_a", 200, { token: "t1" });
    const h = createFirstPartyHandoff(c);
    expect(await h.handoffUrl("https://shop.example/cart?x=1", "prop-b")).toBe(
      "https://shop.example/cart?x=1&bv_h=t1",
    );
    expect(seen[0]?.path).toBe("/v1/handoff/issue");
    expect(seen[0]?.body).toEqual({
      kind: "first_party",
      subject: "anon_a",
      audienceProperty: "prop-b",
    });
    expect(seen[0]?.headers["X-Bivrotha-App"]).toBe("com.example.app");
  });

  it("leaves the link as it is without consent or on a refusal", async () => {
    const off = ctx(undefined);
    expect(await createFirstPartyHandoff(off.c).handoffUrl("https://a.example/", "b")).toBe(
      "https://a.example/",
    );
    expect(off.seen).toHaveLength(0);
    const no = ctx("anon_a", 403, { error: "not_same_org" });
    expect(await createFirstPartyHandoff(no.c).handoffUrl("https://a.example/", "b")).toBe(
      "https://a.example/",
    );
  });

  it("redeems the bv_h of a link and ignores links with none", async () => {
    const { c, seen } = ctx("anon_b", 200, { linked: true, sourcePropertyId: "prop-a" });
    const h = createFirstPartyHandoff(c);
    expect(await h.redeemFromUrl("https://shop.example/p?bv_h=tok")).toEqual({
      linked: true,
      sourcePropertyId: "prop-a",
    });
    expect(seen[0]?.body).toEqual({ token: "tok", subject: "anon_b" });
    expect(await h.redeemFromUrl("https://shop.example/p")).toBeNull();
    expect(await h.redeemFromUrl(null)).toBeNull();
    expect(await h.redeemFromUrl("not a url")).toBeNull();
    expect(seen).toHaveLength(1);
  });

  it("attachLifecycle redeems the launch link and later links", async () => {
    const redeemFromUrl = vi.fn(async () => null);
    let onUrl: (e: { url: string }) => void = () => {};
    const client = {
      track: async () => {},
      screen: async () => {},
      flush: async () => {},
      resume: async () => {},
      setOnline: () => {},
    };
    attachLifecycle(client, {
      AppState: { addEventListener: () => ({ remove() {} }) },
      Linking: {
        getInitialURL: async () => "https://shop.example/?bv_h=one",
        addEventListener: (_t, fn) => {
          onUrl = fn;
          return { remove() {} };
        },
      },
      handoff: { redeemFromUrl },
    });
    await Promise.resolve();
    await Promise.resolve();
    onUrl({ url: "https://shop.example/?bv_h=two" });
    expect(redeemFromUrl).toHaveBeenCalledWith("https://shop.example/?bv_h=one");
    expect(redeemFromUrl).toHaveBeenCalledWith("https://shop.example/?bv_h=two");
  });
});

type Case = {
  name: string;
  subject: string | null;
  call: { op: "handoffUrl" | "redeemFromUrl"; url: string; audienceProperty?: string };
  answer: { status: number; body: unknown };
  expect: {
    request: { method: string; path: string; body?: Record<string, unknown> } | null;
    result: unknown;
  };
};

describe("first-party handoff conformance (MK-80)", () => {
  const cases = (suite as unknown as { firstPartyHandoff: { cases: Case[] } }).firstPartyHandoff
    .cases;
  for (const k of cases) {
    it(k.name, async () => {
      const { c, seen } = ctx(k.subject ?? undefined, k.answer.status, k.answer.body);
      const h = createFirstPartyHandoff(c);
      const got =
        k.call.op === "handoffUrl"
          ? await h.handoffUrl(k.call.url, k.call.audienceProperty ?? "")
          : await h.redeemFromUrl(k.call.url);
      expect(got).toEqual(k.expect.result);
      if (!k.expect.request) return expect(seen).toHaveLength(0);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe(k.expect.request.path);
      expect(seen[0]?.body).toMatchObject(k.expect.request.body ?? {});
    });
  }
});
