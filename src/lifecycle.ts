// React Native glue with no import of "react-native": pass AppState and Linking in, so the
// package stays zero-dependency and works under Expo, bare RN and tests alike.
import type { Attrs, ConsentStatus, FlushOptions, Purpose } from "./index.js";

/** What the glue needs from a client; every `Bivrotha<E>` fits. */
export interface ClientLike {
  /** Remote feature switch (sdk-config `features`); a client without it has every feature on. */
  feature?(name: string): boolean;
  // `opts` (TrackOptions) is open so a typed client, whose track takes the event map, fits
  track(name: string, attrs?: Attrs, opts?: unknown): Promise<void>;
  screen(name: string, attrs?: Attrs): Promise<void>;
  flush(o?: FlushOptions): Promise<unknown>;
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

/** The push services a token can come from; `expo` is a hosted relay with its own token format. */
export type PushProvider = "apns" | "fcm" | "expo";

/** What else the app knows about the install the token belongs to; every field is optional. */
export interface PushTokenOptions {
  /** Identifies the install; a new token with the same device id replaces the old one. */
  deviceId?: string;
  platform?: "ios" | "android" | "web" | (string & {});
  /** The app's id on the push service (bundle id or package name). */
  appId?: string;
  /** False registers the token as switched off (the person turned notifications off). */
  subscribed?: boolean;
}

/** The token each client registered last, so setPushSubscribed needs no token again. */
const registered = new WeakMap<
  ClientLike,
  { token: string; provider: PushProvider; options: PushTokenOptions }
>();

/** The `$push_token` attributes: `expo` is sent as provider `relay` with `relay: "expo"`. */
function tokenAttrs(token: string, provider: PushProvider, o: PushTokenOptions): Attrs {
  const a: Attrs =
    provider === "expo" ? { provider: "relay", token, relay: "expo" } : { provider, token };
  if (o.deviceId) a.device_id = o.deviceId;
  if (o.platform) a.platform = o.platform;
  if (o.appId) a.app_id = o.appId;
  if (o.subscribed !== undefined) a.subscribed = o.subscribed;
  return a;
}

/**
 * Records the device push token so journeys can reach this install; sent only after consent. The
 * token is kept on the person's profile (`GET /profiles/{id}/push-tokens` lists it, masked) and
 * push destinations send to it. The install is also marked reachable by push (trait
 * `contact.push_token_present`, which an audience's `reachable` push rule reads): `null` clears it,
 * for a user who switched notifications off or a token that was revoked, and switches the token
 * last registered off too. Call it again whenever the platform hands the app a new token.
 */
export function setPushToken(
  client: ClientLike,
  token: string | null,
  provider: PushProvider,
  options: PushTokenOptions = {},
): Promise<void> {
  if (!on(client, "pushToken")) return Promise.resolve(); // switched off in the remote config
  const send = async () => {
    if (token) {
      registered.set(client, { token, provider, options });
      await client.track("$push_token", tokenAttrs(token, provider, options));
    } else {
      const last = registered.get(client);
      registered.delete(client);
      if (last) {
        const off = { ...last.options, subscribed: false };
        await client.track("$push_token", tokenAttrs(last.token, last.provider, off));
      }
    }
    await client.track("identify", {
      "contact.push_token_present": token !== null && token !== "" && options.subscribed !== false,
    });
  };
  return send();
}

/**
 * Tells Bivrotha whether the person allows notifications on this install, for the token last given
 * to `setPushToken`: false stops push sends to this device (the token is kept), true turns them on
 * again. Nothing is sent when no token was registered yet.
 */
export function setPushSubscribed(client: ClientLike, subscribed: boolean): Promise<void> {
  const last = registered.get(client);
  if (!last || !on(client, "pushToken")) return Promise.resolve();
  last.options = { ...last.options, subscribed };
  return (async () => {
    await client.track("$push_token", tokenAttrs(last.token, last.provider, last.options));
    await client.track("identify", { "contact.push_token_present": subscribed });
  })();
}

/** A notification, its response or just its data: whatever carries the data Bivrotha attached. */
export type PushPayload = Record<string, unknown> | null | undefined;

/** The data object of a notification in the shapes the push libraries hand over. */
function pushData(p: PushPayload): Record<string, unknown> | undefined {
  const isObj = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  const queue: unknown[] = [p];
  for (let i = 0; i < queue.length && i < 8; i++) {
    const v = queue[i];
    if (!isObj(v)) continue;
    if (typeof v.bivrotha_message_id === "string") return v;
    // only objects are queued, so the depth limit counts real nesting, not the keys a level lacks
    queue.push(
      ...[v.data, v.userInfo, v.response, v.notification, v.request, v.content].filter(isObj),
    );
  }
  return undefined;
}

/** The ids Bivrotha attached to a notification, as the attributes the push events carry. */
function pushAttrs(d: Record<string, unknown>): Attrs {
  const s = (k: string) => (typeof d[k] === "string" && d[k] ? (d[k] as string) : undefined);
  const attrs: Attrs = { message_id: d.bivrotha_message_id as string };
  if (s("campaign_id")) attrs.campaign_id = s("campaign_id");
  if (s("journey_id")) attrs.journey_id = s("journey_id");
  return attrs;
}

/**
 * Reports that the person opened a push notification: `push_opened` with the message, journey and
 * step ids Bivrotha put in the notification's data. Pass what your push library gives you when the
 * notification is tapped (the notification, its response or its data). Resolves false, sending
 * nothing, for a notification that Bivrotha did not send.
 */
export async function trackPushOpened(client: ClientLike, payload: PushPayload): Promise<boolean> {
  const d = pushData(payload);
  if (!d || !on(client, "pushToken")) return false;
  const attrs = pushAttrs(d);
  if (typeof d.step === "string" && d.step) attrs.step = d.step;
  await client.track("push_opened", attrs);
  return true;
}

/**
 * Reports that a notification reached the device: `push_received` with the message, campaign and
 * journey ids Bivrotha put in the notification's data (`channel: "push"`). Call it from the
 * foreground-notification and background-data handlers of your push library. Resolves false,
 * sending nothing, for a notification that Bivrotha did not send.
 */
export async function pushReceived(client: ClientLike, payload: PushPayload): Promise<boolean> {
  const d = pushData(payload);
  if (!d || !on(client, "pushToken")) return false;
  await client.track("push_received", { ...pushAttrs(d), channel: "push" });
  return true;
}

/**
 * Reports that the person opened the app from a notification: `push_opened` with the message,
 * campaign and journey ids, and `action` when the person pressed one of its buttons, then
 * `app_opened` with `from: "push"`. Resolves false, sending nothing, for a notification that
 * Bivrotha did not send.
 */
export async function pushOpened(
  client: ClientLike,
  payload: PushPayload,
  action?: string,
): Promise<boolean> {
  const d = pushData(payload);
  if (!d || !on(client, "pushToken")) return false;
  const attrs = pushAttrs(d);
  if (action) attrs.action = action;
  await client.track("push_opened", attrs);
  await when(client, "lifecycle", () => client.track("app_opened", { from: "push" }));
  return true;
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
 * Returns a function that removes every listener. A client has one wiring: a second call (the app's
 * own, after the automatic one `new Bivrotha()` makes, see `autoLifecycle`) replaces the first and
 * does not repeat the cold `app_opened`.
 */
export function attachLifecycle(
  client: ClientLike,
  rn: {
    AppState: AppStateLike;
    Linking?: LinkingLike;
    NetInfo?: NetInfoLike;
    /** Redeems the `bv_h` token of every link that opens the app (initial and later). */
    handoff?: LinkRedeemer;
    /**
     * Called when the app leaves the foreground, before the flush; returns the function to call
     * when the flush is over. Wire it to the OS's "finish this work" call (iOS
     * `beginBackgroundTask`, an Android foreground-service or wake-lock window) so the send is
     * not cut off when the app is suspended.
     */
    beginBackgroundTask?: () => () => void;
  },
): () => void {
  let last = rn.AppState.currentState ?? "active";
  attached.get(client)?.();
  // `lifecycle` off stops the events, not the config refresh and flush a return to the foreground
  // makes: the switch must be able to come back on.
  if (on(client, "lifecycle") && !coldOpened.has(client)) {
    coldOpened.add(client);
    void client.track("app_opened", { cold: true });
  }
  const subs = [
    rn.AppState.addEventListener("change", (next) => {
      if (next === "active" && last !== "active")
        void when(client, "lifecycle", () => client.track("app_opened", { cold: false })).then(() =>
          client.resume(),
        );
      else if (next !== "active" && last === "active") {
        let end: (() => void) | undefined;
        try {
          end = rn.beginBackgroundTask?.();
        } catch {
          // a failing hook never stops the flush
        }
        void when(client, "lifecycle", () => client.track("app_backgrounded"))
          .then(() => client.flush())
          .catch(() => {})
          .finally(() => {
            try {
              end?.();
            } catch {
              // nothing to do: the OS ends the task by itself
            }
          });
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
  const remove = () => {
    for (const s of subs) s.remove();
    if (attached.get(client) === remove) attached.delete(client);
  };
  attached.set(client, remove);
  return remove;
}

/** The wiring each client has now, and the clients that already sent their cold app_opened. */
const attached = new WeakMap<ClientLike, () => void>();
const coldOpened = new WeakSet<ClientLike>();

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

/**
 * @since unreleased
 *
 * Screen tracking for a file-based router without importing it: call the returned function with the
 * router's `pathname` (and its `segments`, when it has them) on every change. Emits
 * `client.screen(name, { path })` once per change: `name` is the route pattern (`segments` joined
 * with "/", for example `(tabs)/listing/[id]`, so ids do not make one screen per item), else the
 * pathname; `path` is the pathname without query or fragment.
 */
export function routeTracker(
  client: ClientLike,
): (pathname: string, segments?: readonly string[]) => void {
  let prev: string | undefined;
  return (pathname, segments) => {
    const path = pathname.split(/[?#]/, 1)[0] ?? "";
    const name = segments?.length ? segments.join("/") : path;
    // the key holds the path too: /listing/42 -> /listing/43 is a new view of the same pattern
    const key = `${name}\u0000${path}`;
    if (!name || key === prev) return;
    prev = key;
    void client.screen(name, { path });
  };
}

/**
 * What `backgroundFlush` needs from a client; every `Bivrotha<E>` fits.
 * @since unreleased
 */
export interface BackgroundClientLike {
  /** Events the edge has accepted since the client was created. */
  readonly accepted: number;
  setConsent(purposes: readonly Purpose[]): Promise<void>;
  flush(o?: FlushOptions): Promise<{ sent: number; pending: number }>;
}

/** @since unreleased */
export interface BackgroundFlushResult {
  /** Events the edge accepted during this run. */
  sent: number;
  /** Events still queued on the device (a task reports no data / retry to the OS from this). */
  pending: number;
  /** What the app's consent source said: nothing was sent unless `granted`. */
  consent: "granted" | "not_granted";
}

/**
 * Flushes the queue from an OS background task (iOS background fetch / processing, an Android
 * headless task, any scheduler that starts the JS runtime without the UI). The task builds the
 * client on the same storage as the app and calls this with the app's own consent source: the
 * answer is applied first (`client.setConsent`), so a withdrawal since the events were queued
 * purges the stored queue and sends one `consent.revoke` notice instead of the events. The send
 * runs once (no retry is scheduled) and stops waiting after `timeoutMs` (default 20000, under the
 * usual 30 s budget of a task); what did not leave stays queued for the next foreground flush.
 * `consent` is required: without it there would be a path that sends on stale consent.
 * @since unreleased
 */
export async function backgroundFlush(
  client: BackgroundClientLike,
  o: {
    consent: () => Promise<readonly Purpose[] | ConsentStatus>;
    timeoutMs?: number;
  },
): Promise<BackgroundFlushResult> {
  if (typeof o?.consent !== "function")
    throw new TypeError("backgroundFlush: `consent` (the app's own consent source) is required");
  const timeoutMs = o.timeoutMs ?? 20_000;
  const before = client.accepted;
  const answer = await o.consent();
  // a status is the older spelling of a purpose list: "granted" is analytics, anything else none
  const purposes: readonly Purpose[] =
    typeof answer === "string" ? (answer === "granted" ? ["analytics"] : []) : answer;
  const granted = purposes.includes("analytics");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const run = (async () => {
    await client.setConsent(purposes);
    return client.flush({ once: true, timeoutMs });
  })();
  run.catch(() => {});
  let done: Awaited<typeof run> | null;
  try {
    done = await Promise.race([run, expired]);
  } finally {
    clearTimeout(timer);
  }
  // out of time: the send goes on in the background; report what is on the device now
  const r = done ?? (await client.flush({ once: true, timeoutMs: 1 }));
  // counted from before the consent was applied: granting it sends the queue itself
  const sent = client.accepted - before;
  return { sent, pending: r.pending, consent: granted ? "granted" : "not_granted" };
}
