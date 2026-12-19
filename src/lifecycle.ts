// React Native glue with no import of "react-native": pass AppState and Linking in, so the
// package stays zero-dependency and works under Expo, bare RN and tests alike.
import type { Attrs } from "./index.js";

/** What the glue needs from a client; every `Bivrotha<E>` fits. */
export interface ClientLike {
  /** Remote feature switch (sdk-config `features`); a client without it has every feature on. */
  feature?(name: string): boolean;
  track(name: string, attrs?: Attrs): Promise<void>;
  screen(name: string, attrs?: Attrs): Promise<void>;
  flush(): Promise<void>;
  resume(): Promise<void>;
  setOnline(online: boolean): void;
  /** Sent on events as `context.network.type`. */
  setNetworkType?(type: string | null | undefined): void;
  /** Sent on the session's events as `context.campaign`. */
  setCampaign?(attrs: Attrs): void;
}

/** First-party handoff (MK-80) as `createFirstPartyHandoff` returns it: redeems a link's `bv_h`. */
export interface LinkRedeemer {
  redeemFromUrl(url: string | null | undefined): Promise<unknown>;
}

export interface AppStateLike {
  currentState?: string | null;
  addEventListener(type: "change", fn: (state: string) => void): { remove(): void };
}

export interface LinkingLike {
  getInitialURL(): Promise<string | null>;
  addEventListener(type: "url", fn: (e: { url: string }) => void): { remove(): void };
}

/** A connectivity module: calls back on every change and returns its unsubscribe function. */
export interface NetInfoLike {
  addEventListener(
    fn: (s: {
      isConnected: boolean | null;
      isInternetReachable?: boolean | null;
      /** "wifi", "cellular", "ethernet", "none", "unknown" ... */
      type?: string;
    }) => void,
  ): () => void;
}

const CAMPAIGN = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

/**
 * Campaign attribution from a deep link or universal link: utm_* plus the link's
 * scheme+host+path (the rest of the query and the fragment are dropped, so tokens in links are
 * never sent). Ad click ids are deliberately not captured: the edge only accepts them from a
 * page URL under advertising consent, which this SDK does not collect.
 */
export function attributionFromUrl(url: string): Attrs {
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^?#]*)(?:\?([^#]*))?/i.exec(url.trim());
  if (!m) return {};
  const out: Attrs = { link: m[1] };
  for (const pair of (m[2] ?? "").split("&")) {
    if (!pair) continue;
    const i = pair.indexOf("=");
    let k = "";
    let v = "";
    try {
      k = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, " ")).toLowerCase();
      v = i < 0 ? "" : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, " "));
    } catch {
      continue; // malformed escape: skip the pair, keep the rest
    }
    if (!v) continue;
    if (CAMPAIGN.includes(k)) out[k] = v;
  }
  return out;
}

/**
 * Records the device push token so journeys can reach this install; sent only after consent. The
 * install is also marked reachable by push (trait `contact.push_token_present`, which an audience's
 * `reachable` push rule reads): `null` clears it, for a user who switched notifications off or a
 * token that was revoked.
 */
export function setPushToken(
  client: ClientLike,
  token: string | null,
  provider: "apns" | "fcm" | "expo",
): Promise<void> {
  if (!on(client, "pushToken")) return Promise.resolve(); // switched off in the remote config
  const send = async () => {
    if (token) await client.track("$push_token", { provider, token });
    await client.track("identify", { "contact.push_token_present": token !== null && token !== "" });
  };
  return send();
}

/** A feature is on unless the remote config switched it off (or the client cannot say). */
const on = (client: ClientLike, name: string): boolean => client.feature?.(name) !== false;
const when = (client: ClientLike, name: string, run: () => Promise<void>): Promise<void> =>
  on(client, name) ? run() : Promise.resolve();

/**
 * Wires app lifecycle, deep links and connectivity:
 * - `app_opened` on start (with `cold: true`) and on every return to foreground; a return also
 *   re-reads the remote config and flushes (client.resume()),
 * - `app_backgrounded` and a flush when the app leaves the foreground,
 * - `deep_link_opened` with campaign attribution for the launch URL and every later link,
 * - with `handoff` (createFirstPartyHandoff): a link's `bv_h` token joins this app's anonymous id to
 *   the sender's property (the person has to have agreed to personalization here),
 * - with `NetInfo`: nothing is sent and no retry is used up while the device is offline, and the
 *   queue is flushed the moment it is back online (client.setOnline()).
 * Returns a function that removes every listener.
 */
export function attachLifecycle(
  client: ClientLike,
  rn: {
    AppState: AppStateLike;
    Linking?: LinkingLike;
    NetInfo?: NetInfoLike;
    /** Redeems the `bv_h` token of every link that opens the app (initial and later). */
    handoff?: LinkRedeemer;
  },
): () => void {
  let last = rn.AppState.currentState ?? "active";
  // `lifecycle` off stops the events, not the config refresh and flush a return to the foreground
  // makes: the switch must be able to come back on.
  if (on(client, "lifecycle")) void client.track("app_opened", { cold: true });
  const subs = [
    rn.AppState.addEventListener("change", (next) => {
      if (next === "active" && last !== "active")
        void when(client, "lifecycle", () => client.track("app_opened", { cold: false })).then(() =>
          client.resume(),
        );
      else if (next !== "active" && last === "active") {
        void when(client, "lifecycle", () => client.track("app_backgrounded")).then(() =>
          client.flush(),
        );
      }
      last = next;
    }),
  ];
  if (rn.Linking) {
    const opened = (url: string | null) => {
      // a failed redeem never breaks the link: the person still lands where the link points
      if (url && rn.handoff) void rn.handoff.redeemFromUrl(url).catch(() => {});
      if (!url || !on(client, "deepLinks")) return;
      const attrs = attributionFromUrl(url);
      client.setCampaign?.(attrs); // before the event, so it carries the campaign it reports
      void client.track("deep_link_opened", attrs);
    };
    rn.Linking.getInitialURL().then(opened, () => {});
    subs.push(rn.Linking.addEventListener("url", (e) => opened(e.url)));
  }
  if (rn.NetInfo) {
    // null = not known yet: treated as online, the send itself finds out
    const remove = rn.NetInfo.addEventListener((s) => {
      client.setNetworkType?.(s.type);
      client.setOnline(s.isConnected !== false && s.isInternetReachable !== false);
    });
    subs.push({ remove });
  }
  return () => {
    for (const s of subs) s.remove();
  };
}

/**
 * Screen tracking for React Navigation: pass to NavigationContainer as
 * `onStateChange={screenTracker(client, navigationRef)}`. Emits screen_view on each route change.
 */
export function screenTracker(
  client: ClientLike,
  ref: { getCurrentRoute(): { name: string } | undefined },
): () => void {
  let prev: string | undefined;
  return () => {
    const name = ref.getCurrentRoute()?.name;
    if (name && name !== prev) {
      prev = name;
      void client.screen(name);
    }
  };
}

/**
 * The route template of a file-based router's segments (Expo Router `useSegments()`): group
 * segments such as "(tabs)" are dropped and the rest joined, so `["(tabs)", "listing", "[id]"]`
 * is "/listing/[id]". Pass the segments, never the resolved path: a screen named "/listing/123"
 * is one screen per listing and unusable in reports.
 */
export function routeTemplate(segments: readonly string[]): string {
  const parts = segments.filter((s) => s !== "" && !/^\(.*\)$/.test(s));
  return `/${parts.join("/")}`;
}

/**
 * Screen tracking for a file-based router: call the returned function with the current segments
 * on every change (`useEffect(() => track(segments), [segments])`). Emits screen_view with the
 * route template, once per change.
 */
export function segmentScreenTracker(client: ClientLike): (segments: readonly string[]) => void {
  let prev: string | undefined;
  return (segments) => {
    const name = routeTemplate(segments);
    if (name === prev) return;
    prev = name;
    void client.screen(name);
  };
}
