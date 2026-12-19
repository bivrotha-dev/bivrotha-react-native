// App-to-web and web-to-app handoff: the app asks the edge for a token for a link it opens, and
// redeems the token of a link that opened it. The calls and bodies are the browser SDK's
// (conformance.json `handoff`); an app has no Origin, so its app id (X-Bivrotha-App) stands in.
import { ROUTES } from "./routes.gen.js";
import type { Storage } from "./storage.js";

/** localStorage key of the browser SDK, the AsyncStorage key here: the Network ID of this visitor. */
export const NID_KEY = "bv_nid";
/** The query parameter that carries the token on a link. */
export const DEFAULT_PARAM = "_bvh";

export interface HandoffContext {
  /** Edge base URL without a trailing slash. */
  base: string;
  propertyKey: string;
  /** The anonymous id while analytics is granted, else undefined (nothing is issued or redeemed). */
  subject(): string | undefined;
  /** Headers every call carries (the app id header). */
  headers(): Record<string, string>;
  fetch: typeof fetch;
  /** Where the Network ID is kept after a redeem. */
  storage?: Storage;
  /** The app's CMP purpose consents (TCF purposes 1 to 10); without it stored consent is the proof. */
  tcfPurposes?: () => Promise<boolean[] | undefined>;
  param?: string;
}

export interface HandoffRedeemed {
  networkId: string;
  /** True when the token came from a property of your own org. */
  sameOrg: boolean;
  /** Only when sameOrg. */
  sourcePropertyId?: string;
  /** The anonymous id the visitor had on the source property; only when sameOrg. */
  subject?: string;
}

export function createHandoff(c: HandoffContext) {
  const param = c.param || DEFAULT_PARAM;
  const url = (route: string) => `${c.base}${route}?k=${encodeURIComponent(c.propertyKey)}`;
  const post = async (route: string, body: Record<string, unknown>) => {
    const tcf = await c.tcfPurposes?.();
    return c.fetch(url(route), {
      method: "POST",
      headers: { "content-type": "application/json", ...c.headers() },
      body: JSON.stringify(tcf ? { ...body, tcf_purposes: tcf } : body),
    });
  };
  return {
    /**
     * `forUrl` with a handoff token added, for a link the app opens in the browser or another app.
     * Returns `forUrl` unchanged when there is no consent, the edge refuses (the host is not a
     * property with handoff on, no consent proof) or does not answer, so a link always works.
     */
    async handoffToken(forUrl: string): Promise<string> {
      const subject = c.subject();
      let target: URL;
      try {
        target = new URL(forUrl);
      } catch {
        return forUrl;
      }
      if (!subject || (target.protocol !== "https:" && target.protocol !== "http:")) return forUrl;
      try {
        const res = await post(ROUTES.handoffIssue, { subject, audience: target.origin });
        if (!res.ok) return forUrl;
        const j = (await res.json()) as { token?: unknown };
        if (typeof j.token !== "string") return forUrl;
        target.searchParams.set(param, j.token);
        return target.href;
      } catch {
        return forUrl;
      }
    },
    /**
     * Redeems the token of a link that opened the app (null when `url` carries none, there is no
     * consent, or the edge refuses it). The Network ID is stored under `bv_nid` when a storage is set.
     */
    async redeemHandoff(url: string): Promise<HandoffRedeemed | null> {
      const subject = c.subject();
      let token: string | null;
      try {
        token = new URL(url).searchParams.get(param);
      } catch {
        return null;
      }
      if (!token || !subject) return null;
      try {
        const res = await post(ROUTES.handoffRedeem, { token, subject });
        if (!res.ok) return null;
        const j = (await res.json()) as {
          network_id?: unknown;
          same_org?: unknown;
          source_property_id?: unknown;
          subject?: unknown;
        };
        if (typeof j.network_id !== "string") return null;
        await c.storage?.setItem(NID_KEY, j.network_id);
        return {
          networkId: j.network_id,
          sameOrg: j.same_org === true,
          ...(typeof j.source_property_id === "string"
            ? { sourcePropertyId: j.source_property_id }
            : {}),
          ...(typeof j.subject === "string" ? { subject: j.subject } : {}),
        };
      } catch {
        return null;
      }
    },
  };
}
