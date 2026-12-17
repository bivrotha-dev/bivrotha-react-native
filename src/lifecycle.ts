// React Native glue with no import of "react-native": pass AppState and Linking in, so the
// package stays zero-dependency and works under Expo, bare RN and tests alike.
import type { Attrs, Bivrotha } from "./index";

export interface AppStateLike {
  currentState?: string | null;
  addEventListener(type: "change", fn: (state: string) => void): { remove(): void };
}

export interface LinkingLike {
  getInitialURL(): Promise<string | null>;
  addEventListener(type: "url", fn: (e: { url: string }) => void): { remove(): void };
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

/** Records the device push token so journeys can reach this install; sent only after consent. */
export function setPushToken(
  client: Bivrotha,
  token: string,
  provider: "apns" | "fcm" | "expo",
): Promise<void> {
  return client.track("$push_token", { provider, token });
}

/**
 * Wires app lifecycle and deep links:
 * - `app_opened` on start (with `cold: true`) and on every return to foreground,
 * - `app_backgrounded` and a flush when the app leaves the foreground,
 * - `deep_link_opened` with campaign attribution for the launch URL and every later link.
 * Returns a function that removes every listener.
 */
export function attachLifecycle(
  client: Bivrotha,
  rn: { AppState: AppStateLike; Linking?: LinkingLike },
): () => void {
  let last = rn.AppState.currentState ?? "active";
  void client.track("app_opened", { cold: true });
  const subs = [
    rn.AppState.addEventListener("change", (next) => {
      if (next === "active" && last !== "active") void client.track("app_opened", { cold: false });
      else if (next !== "active" && last === "active") {
        void client.track("app_backgrounded").then(() => client.flush());
      }
      last = next;
    }),
  ];
  if (rn.Linking) {
    const opened = (url: string | null) => {
      if (url) void client.track("deep_link_opened", attributionFromUrl(url));
    };
    rn.Linking.getInitialURL().then(opened, () => {});
    subs.push(rn.Linking.addEventListener("url", (e) => opened(e.url)));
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
  client: Bivrotha,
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
