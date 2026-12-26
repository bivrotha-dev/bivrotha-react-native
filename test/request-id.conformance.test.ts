// The mobile cases of the `requestId` section of sdk/conformance.json (DX-92).
import { expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import {
  Bivrotha,
  type BivrothaError,
  type ResponseInfo,
  type SdkError,
  type Storage,
} from "../src/index";

type Case = {
  name: string;
  scope: string;
  options: { requestId?: string };
  answer: { status: number; headers: Record<string, string>; body: unknown };
  expect: {
    wire: "header";
    sent: string;
    error?: { requestId: string };
    response?: { status: number; requestId: string };
  };
};
const cases = (whole as unknown as { requestId: { cases: Case[] } }).requestId.cases.filter(
  (c) => c.scope === "mobile",
);

const SAFE = /^[A-Za-z0-9._:-]{8,128}$/;
const storage = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

for (const c of cases) {
  it(`requestId: ${c.name}`, async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const f: typeof fetch = async (u, init) => {
      if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
      seen.push({ url: String(u), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify(c.answer.body), {
        status: c.answer.status,
        headers: c.answer.headers,
      });
    };
    const errors: SdkError[] = [];
    const responses: ResponseInfo[] = [];
    const fixed = c.options.requestId;
    const bv = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "bvp_conf",
      storage: storage(),
      fetch: f,
      endpoint: "https://e/",
      remoteConfig: false,
      onError: (e) => errors.push(e),
      onResponse: (r) => responses.push(r),
      ...(fixed ? { requestId: () => fixed } : {}),
    });
    await bv.setConsent("granted");
    await bv.track("a");
    await bv.flush();

    const first = seen[0];
    expect(new URL(first?.url ?? "https://x").searchParams.get("rid")).toBeNull();
    const id = first?.headers["X-Request-Id"];
    if (c.expect.sent === "generated") expect(id).toMatch(SAFE);
    else expect(id).toBe(c.expect.sent);
    if (c.expect.error) {
      expect(errors[0]?.requestId).toBe(c.expect.error.requestId);
      expect((errors[0]?.error as BivrothaError)?.requestId).toBe(c.expect.error.requestId);
    } else if (!c.expect.response || c.expect.response.status < 400) {
      // a rejected batch (status >= 400) reaches onError as well as onResponse; the case only pins the response
      expect(errors).toHaveLength(0);
    }
    if (c.expect.response) {
      expect(responses[0]).toMatchObject(c.expect.response);
      expect(responses[0]?.durationMs).toBeGreaterThanOrEqual(0);
    }
  });
}
