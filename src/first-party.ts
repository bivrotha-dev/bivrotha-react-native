// First-party handoff (MK-80): one person, several properties of one organisation. The app asks the
// edge for a token for a property of the same organisation (`kind: first_party`), puts it on the
// link it opens as `bv_h`, and redeems the token of a universal link or deep link that opened it.
// No TCF purposes and no handoff switch; the join is made only when the person has agreed to
// personalization on the destination. Not the Network-ID handoff of ./handoff.ts.
import type { HandoffContext } from "./handoff.js";
import { ROUTES } from "./routes.gen.js";

/** The query parameter that carries the token on a link. */
export const FIRST_PARTY_PARAM = "bv_h";

export interface FirstPartyRedeemed {
  /** True when the two ids were joined; false when no personalization consent here. */
  linked: boolean;
  sourcePropertyId?: string;
}

/** The same context as `createHandoff` (the TCF and storage fields are not used). */
export function createFirstPartyHandoff(c: HandoffContext) {
  const param = FIRST_PARTY_PARAM;
  const post = async (route: string, body: Record<string, unknown>) => {
    const res = await c.fetch(`${c.base}${route}?k=${encodeURIComponent(c.propertyKey)}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...c.headers() },
      body: JSON.stringify(body),
    });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  };
  return {
    /**
     * `url` with a first-party token for `audienceProperty` (a property id of your organisation)
     * added as `bv_h`. Unchanged when there is no consent, the property belongs to another
     * organisation (403 not_same_org) or the edge does not answer, so a link always works.
     */
    async handoffUrl(url: string, audienceProperty: string): Promise<string> {
      const subject = c.subject();
      if (!subject) return url;
      try {
        const j = await post(ROUTES.handoffIssue, {
          kind: "first_party",
          subject,
          audienceProperty,
        });
        if (typeof j?.token !== "string") return url;
        const u = new URL(url);
        u.searchParams.set(param, j.token);
        return u.href;
      } catch {
        return url;
      }
    },
    /**
     * Redeems the token a link carried (an initial URL or a `url` event). Null when the link has
     * none, there is no consent for the anonymous id, or the edge refuses it (replay, expired).
     */
    async redeemFromUrl(url: string | null | undefined): Promise<FirstPartyRedeemed | null> {
      const subject = c.subject();
      if (!url || !subject) return null;
      let token: string | null;
      try {
        token = new URL(url).searchParams.get(param);
      } catch {
        return null;
      }
      if (!token) return null;
      try {
        const j = await post(ROUTES.handoffRedeem, { token, subject });
        if (typeof j?.linked !== "boolean") return null;
        return {
          linked: j.linked,
          ...(typeof j.sourcePropertyId === "string"
            ? { sourcePropertyId: j.sourcePropertyId }
            : {}),
        };
      } catch {
        return null;
      }
    },
  };
}
