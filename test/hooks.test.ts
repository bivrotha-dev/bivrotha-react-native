// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { Bivrotha, RecommendationFeed, type Storage, useRecommendations } from "../src/index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mem = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

const answer = {
  recId: "r1",
  strategy: "similar",
  slot: "home",
  variant: "b",
  fallback: "cold_start",
  personalized: false,
  items: [
    { id: "a", score: 1, title: "A" },
    { id: "b", score: 0.5 },
  ],
};

/** A client on a fake edge that answers /v1/recommend with `body`; consent is granted. */
async function client(body: unknown = answer) {
  const f: typeof fetch = async (u) => {
    const recommend = new URL(String(u)).pathname.endsWith("/v1/recommend");
    return new Response(recommend ? JSON.stringify(body) : "{}");
  };
  const bv = new Bivrotha({
    recordConsent: false, // this test does not read the consent write (CS-27)
    propertyKey: "pk",
    storage: mem(),
    fetch: f,
    endpoint: "https://e",
    remoteConfig: false,
  });
  await bv.setConsent("granted");
  return { bv };
}

describe("RecommendationFeed", () => {
  it("loads the answer and sends recommendation_shown once per recId", async () => {
    const { bv } = await client();
    const track = vi.spyOn(bv, "track").mockResolvedValue();
    const feed = new RecommendationFeed(bv, { slot: "home" });
    feed.reportShown(); // nothing loaded yet
    expect(track).not.toHaveBeenCalled();
    await feed.load();
    expect(feed.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(feed.fallback).toBe("cold_start");
    expect(feed.personalized).toBe(false);
    feed.reportShown();
    feed.reportShown(["a"]);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("recommendation_shown", {
      recId: "r1",
      slot: "home",
      strategy: "similar",
      variant: "b",
      itemIds: ["a", "b"],
    });
  });

  it("sends recommendation_clicked with the answer's recId", async () => {
    const { bv } = await client();
    const track = vi.spyOn(bv, "track").mockResolvedValue();
    const feed = new RecommendationFeed(bv, { slot: "home" });
    await feed.load();
    feed.reportClicked("b");
    feed.reportClicked("b"); // every click counts
    expect(track).toHaveBeenCalledTimes(2);
    expect(track).toHaveBeenCalledWith("recommendation_clicked", {
      recId: "r1",
      slot: "home",
      strategy: "similar",
      variant: "b",
      itemId: "b",
    });
  });

  it("puts the answer's catalog on recommendation_shown and recommendation_clicked (RC-28)", async () => {
    const { bv } = await client({ ...answer, catalog: "shop" });
    const track = vi.spyOn(bv, "track").mockResolvedValue();
    const feed = new RecommendationFeed(bv, { slot: "home" });
    await feed.load();
    expect(feed.catalog).toBe("shop");
    feed.reportShown();
    feed.reportClicked("b");
    expect(track).toHaveBeenCalledWith(
      "recommendation_shown",
      expect.objectContaining({ catalog: "shop", itemIds: ["a", "b"] }),
    );
    expect(track).toHaveBeenCalledWith(
      "recommendation_clicked",
      expect.objectContaining({ catalog: "shop", itemId: "b" }),
    );
  });

  it("sends nothing without a recId (no consent: empty answer)", async () => {
    const { bv } = await client({ items: [] });
    const track = vi.spyOn(bv, "track").mockResolvedValue();
    const feed = new RecommendationFeed(bv, { slot: "home" });
    await feed.load();
    feed.reportShown();
    feed.reportClicked("a");
    expect(track).not.toHaveBeenCalled();
  });

  it("a send that rejects never reaches the caller", async () => {
    const { bv } = await client();
    vi.spyOn(bv, "track").mockRejectedValue(new Error("offline"));
    const feed = new RecommendationFeed(bv, { slot: "home" });
    await feed.load();
    expect(() => feed.reportShown()).not.toThrow();
    await Promise.resolve();
  });
});

describe("useRecommendations", () => {
  it("returns the items, then reportShown fires once per recId", async () => {
    const { bv } = await client();
    const track = vi.spyOn(bv, "track").mockResolvedValue();
    let seen: ReturnType<typeof useRecommendations> | undefined;
    // biome-ignore lint/correctness/noComponentHookFactories: test probe captures this test's locals
    function Probe() {
      seen = useRecommendations({ slot: "home" }, bv);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {});
    expect(seen?.loading).toBe(false);
    expect(seen?.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(seen?.recId).toBe("r1");
    expect(seen?.error).toBeUndefined();
    seen?.reportShown();
    seen?.reportShown();
    seen?.reportClicked("a");
    expect(track.mock.calls.map((c) => c[0])).toEqual([
      "recommendation_shown",
      "recommendation_clicked",
    ]);
    await act(async () => root.unmount());
  });

  it("reports a failed request as error and no items", async () => {
    const bv = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      // a 5xx resolves an empty list (RC-79); a 4xx is a mistake in the integration and throws
      fetch: async () => new Response("{}", { status: 400 }),
      endpoint: "https://e",
      remoteConfig: false,
    });
    await bv.setConsent("granted");
    let seen: ReturnType<typeof useRecommendations> | undefined;
    // biome-ignore lint/correctness/noComponentHookFactories: test probe captures this test's locals
    function Probe() {
      seen = useRecommendations({ slot: "home" }, bv);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {});
    expect(seen?.loading).toBe(false);
    expect(seen?.items).toEqual([]);
    expect(seen?.error).toBeInstanceOf(Error);
    await act(async () => root.unmount());
  });
});
