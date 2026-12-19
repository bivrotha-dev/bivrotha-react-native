import { describe, expect, it } from "vitest";
import { APP_HEADER, appId, withAppId } from "../src/app-id";

describe("app id header (EV-70)", () => {
  const record = () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f: typeof fetch = async (u, init) => {
      calls.push({ url: String(u), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(null, { status: 202 });
    };
    return { calls, f };
  };

  it("adds X-Bivrotha-App to every request and keeps the request's own headers", async () => {
    const { calls, f } = record();
    const g = withAppId(f, "com.example.app");
    await g("https://e/v1/batch?k=pk", {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    await g("https://e/v1/sdk-config?k=pk");
    expect(calls.map((c) => c.headers)).toEqual([
      { "content-type": "application/json", [APP_HEADER]: "com.example.app" },
      { [APP_HEADER]: "com.example.app" },
    ]);
  });

  it("without an id the fetch is left as it is", () => {
    const { f } = record();
    expect(appId()).toBeUndefined(); // no native module in this runtime
    expect(withAppId(f)).toBe(f);
    expect(withAppId(f, "")).toBe(f);
  });
});
