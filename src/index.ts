import { APP_HEADER, appId as hostAppId } from "./app-id.js";
import { APP_TOKEN_HEADER, type AppAttestor, AppTokens, isAppTokenRoute } from "./app-token.js";
import { hostFrom, loadAppVersion, loadNative, startAutoLifecycle } from "./auto-lifecycle.js";
import { toWireBatch } from "./batch.js";
import type { BivrothaClient } from "./client.gen.js";
import {
  answerFromPurposes,
  type ConsentAnswer,
  type ConsentOptions,
  type ConsentPurposeName,
  cleanAnswer,
  eventPurpose,
  legacyAnswer,
  mergePending,
  type PendingConsent,
  type Purpose,
  type PurposeStatus,
  type StoredConsent,
  selfBody,
  storedExtras,
  storedStatus,
  wirePurposes,
} from "./consent.js";
import {
  checkTimeoutMs,
  type ReadMeta,
  readMeta,
  type ServerTiming,
  timeoutQuery,
} from "./deadline.js";
import { warnDeprecated } from "./deprecation.js";
import type {
  LookalikeResponse,
  LookalikeScoreResponse,
  Preferences,
  PreferencesCleared,
  Profile,
} from "./edge-types.gen.js";
import { createFirstPartyHandoff } from "./first-party.js";
import { type GroupClient, groupClient } from "./group.js";
import type { ClientLike } from "./lifecycle.js";
import { preferenceKeysParam } from "./preference-keys.js";
import { type Batch, byteLength, Queue } from "./queue.js";
import { MAX_QUOTA_REST_MS, MIN_QUOTA_REST_MS, quotaStopOf } from "./quota.js";
import { recommendQuery } from "./recommend-query.js";
import { opOf, type RequestInfo, type ResponseInfo, sentIds } from "./request-hooks.js";
import { REGIONS, ROUTES } from "./routes.gen.js";
import {
  globMatch,
  parseConfig,
  type RemoteConfig,
  redact,
  rejectReason,
  type SdkStatus,
  sdkStatusOf,
  sdkVersionNotice,
  versionKilled,
} from "./rules.js";
import type { Storage } from "./storage.js";
import {
  type SuggestionConvertedProps,
  type SuggestionEditedProps,
  type SuggestionProps,
  type SuggestionRejectedProps,
  suggestionAttrs,
} from "./suggestions.js";
import { type TouchInput, touchAttrs } from "./touch.js";
import { eventTraceparent } from "./trace.js";

export type { RequestInfo, ResponseInfo } from "./request-hooks.js";

/** POST /v1/subscriptions (IN-21). */
const SUBSCRIPTIONS_ROUTE = "/v1/subscriptions";

// Zero-dependency mobile client. React Native supplies fetch; persistence is any
// AsyncStorage-shaped object (see ./storage for the adapters); the queue layout is in ./queue.
// App lifecycle, screens, deep links and push tokens live in ./lifecycle (pass RN modules in).
export type { ReadMeta, ServerTiming } from "./deadline.js";
export type ConsentStatus = "granted" | "denied" | "unknown";
export type { BivrothaClient } from "./client.gen.js";
export type {
  ConsentAnswer,
  ConsentOptions,
  ConsentPurposeName,
  Purpose,
  StoredConsent,
} from "./consent.js";
export type {
  SuggestionConvertedProps,
  SuggestionEditedProps,
  SuggestionProps,
  SuggestionRejectedProps,
  SuggestionRejectReason,
} from "./suggestions.js";

/** PUT and DELETE: a device records its own person's answer with the public key (CS-27). */
const CONSENT_SELF = "/v1/consent/self";
/** `status()`: `wrong_region` once the edge refused the property as pinned to another region. */
export type ClientStatus = "ok" | "wrong_region";
/** The body of a `421 wrong_region` answer. */
export interface WrongRegion {
  /** The region the property is pinned to: set it as the `region` option. */
  region: string;
  /** The region of the edge that refused it. */
  edgeRegion: string;
  /** The pinned region's edge base URL. Informational: the SDK never follows it. */
  endpoint: string;
}
export type Attrs = Record<string, unknown>;

/**
 * An entry of `not_interested` or `category` that looks like a node but is neither a network node
 * (dotted) nor `private/<kind>/<value>`. The write still succeeds; `suggestion` is the dotted form
 * when swapping `/` for `.` names a listed node.
 */
export type PreferenceWarning = {
  code: "unknown_interest_node";
  key: string;
  value: string;
  message?: string;
  suggestion?: string;
};
/** A list was longer than its cap: `dropped` entries went (the oldest of a PATCH, the tail of a PUT). */
export type TruncatedWarning = { code: "truncated"; key: string; cap: number; dropped: number };
/**
 * One element of a list preference (PF-75): a plain value, or the value with its own strength
 * (`weight` 0..1, default 1), an `expiresAt` in the future, a `note` (200 characters) and the
 * `addedAt` it was added.
 */
export type PreferenceEntry =
  | string
  | {
      value: string;
      weight?: number;
      expiresAt?: string | Date;
      addedAt?: string | Date;
      note?: string;
    };
/** The answer to a preference write: the stored preferences and any warnings. */
export type PreferenceWrite = Preferences & {
  warnings?: Array<PreferenceWarning | TruncatedWarning>;
};
/** Read results, generated from the edge OpenAPI (tools/sdk-gen). */
export type {
  LookalikeIndexBuilding,
  LookalikeInsufficientSupport,
  LookalikeNoConsent,
  LookalikeOk,
  LookalikeResponse,
  LookalikeScoreIndexBuilding,
  LookalikeScoreInsufficientSupport,
  LookalikeScoreNoConsent,
  LookalikeScoreOk,
  LookalikeScoreResponse,
  Preference,
  Preferences,
  PreferencesCleared,
  Profile,
} from "./edge-types.gen.js";
/** What `preferences.get` and a write answer (the OpenAPI schema `Preferences`). */
export type PreferencesDocument = Preferences;
/** One page of the user's hide list (`hidden_items`). */
export interface HiddenItemsPage {
  count: number;
  items: Array<{ itemId: string; addedAt: string; expiresAt: string | null }>;
  nextCursor: string | null;
}

/**
 * The one place an app declares its tracking plan and flags. Empty here; a generated file merges
 * into it (`bivrotha generate --live --format ts-augment --register=@bivrotha/react-native`,
 * `bivrotha generate flags --register=@bivrotha/react-native`), after which `track`, `variant` and `value`
 * are typed with no type parameter.
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled by declaration merging in the app
export interface Register {}
/** The event map of `Register`, or any name with any properties when the app declares none. */
export type RegisteredEvents = Register extends { events: infer E extends EventMap } ? E : EventMap;
/**
 * The traits of `Register` (the trait plan), or any attributes when the app declares none. Names
 * starting with `$` (`$set`, `$inc` ...) are operators and are never checked.
 */
export type RegisteredTraits = Register extends { traits: infer T extends object }
  ? T & { [operator: `$${string}`]: unknown }
  : Attrs;
/** What a flag resolves to: its variant keys and the type of its value. */
export interface FlagShape {
  variant: string;
  value: unknown;
}
/** The flags of `Register`, or any key when the app declares none. */
export type RegisteredFlags = Register extends { flags: infer F } ? F : Record<string, FlagShape>;
/** A flag key: the keys of `Register["flags"]`, or any string. */
export type FlagKey = keyof RegisteredFlags & string;
/** Flag keys the app declared; `never` without `Register["flags"]`. */
export type DeclaredFlagKey = Register extends { flags: infer F } ? keyof F & string : never;
/** Any key while the app declares no flags; `never` once it does, so every key is checked. */
export type UndeclaredFlagKey = Register extends { flags: unknown } ? never : string;
type VariantOf<F> = F extends { variant: infer V extends string } ? V : string;
type ValueOf<F> = F extends { value: infer V } ? V : unknown;
/** The variant keys of flag `K`. */
export type FlagVariant<K extends FlagKey> = VariantOf<RegisteredFlags[K]>;
/** The value type of flag `K`. */
export type FlagValue<K extends FlagKey> = ValueOf<RegisteredFlags[K]>;

/**
 * Map of event name to its attribute shape (for example generated from the tracking plan). Used as
 * `new Bivrotha<MyEvents>(...)` so a wrong event name or field fails at compile time; without a
 * type argument the events of `Register` apply, else any name and attributes.
 */
export type EventMap = Record<string, Attrs>;
/** Loose map used when no event map is given: any name, any attributes. */
export type AnyEvents = Record<string, Attrs>;
/** Who caused an event. An event with no actor is by a person. */
export type ActorKind = "person" | "staff" | "system" | "automation" | "agent";
export interface Actor {
  kind: ActorKind;
  /** The actor's own id (a staff member, an agent); at most 128 bytes. */
  id?: string;
  /** The account or profile the actor acted for. */
  onBehalfOf?: string;
}
/** Per-call options of `track`, `identify` and `group`. */
export interface SendOptions {
  /** Who caused this event, in place of the client's `actor` option. */
  actor?: Actor;
}
/** A trait value an operator takes: a string up to 1024 characters, a number or a boolean. */
export type TraitScalar = string | number | boolean;
/**
 * Trait operators (EV-74) of `identify` and `traits`. Within one call they apply after the plain
 * traits, in the order setOnce, inc, append, remove, unset; one key may be named by one operator.
 * Each applies once per event id, so a retry never counts twice.
 */
export interface TraitOps {
  /** Set a trait only when it has no value yet. */
  setOnce?: Record<string, TraitScalar | TraitScalar[]>;
  /** Add a number to a trait (a missing trait counts as 0). */
  inc?: Record<string, number>;
  /** Add values to a list trait, as a set (up to 100 values). */
  append?: Record<string, TraitScalar | TraitScalar[]>;
  /** Take values out of a list trait. */
  remove?: Record<string, TraitScalar | TraitScalar[]>;
  /** Remove traits (the same as sending null for each). */
  unset?: string[];
  /**
   * Who the write is for (EV-76). `"org"` (default): the value is the person's, read from any
   * property. `"property"`: it belongs to this property; other properties and the org-wide read
   * never show it. A property keeps one value per trait key.
   * @since unreleased
   */
  scope?: TraitScope;
}

/**
 * Who a trait write is for; see {@link TraitOps.scope}.
 * @since unreleased
 */
export type TraitScope = "org" | "property";
/** Per-call options of `identify` and `traits`: the send options plus the trait operators. */
export interface IdentifyOptions extends SendOptions, TraitOps {}
/** Whom an event was for when not the person themselves (`context.recipient`). */
export type Recipient =
  | "partner"
  | "children"
  | "parents"
  | "friends"
  | "colleagues"
  | "pets"
  | "clients";

/** How a wearer relates to the person; `self` is the person, every other value is someone else. */
export type WearerRelation = "self" | "child" | "partner" | "parent" | "friend" | "pet" | "other";

/** A named sub-profile of the person with its own sizes (PF-20). */
export interface Wearer {
  id: string;
  label: string;
  relation: WearerRelation;
  /** Aspect key -> sizes, e.g. `{ "footwear.size_kids": ["3Y"] }`. */
  sizes?: Record<string, string[]>;
  /** 7 to 730; default 120 for a child, 365 otherwise. */
  halfLifeDays?: number;
  /** Set by the server when the sizes last changed. */
  updatedAt?: string;
  /** 0.5^(age/halfLifeDays) since `updatedAt`. */
  confidence?: number;
  /** True when `confidence` is below 0.25. */
  stale?: boolean;
}

/** What `wearers.set` takes. */
export type WearerInput = Pick<Wearer, "label" | "relation" | "sizes" | "halfLifeDays">;

/** Filters of a saved search: an item must fit every one that is given (MK-43). */
export interface SearchFilters {
  /** The item's category or one above it, `Women > Coats`. */
  category?: string;
  /** Any of these (up to 20). */
  brand?: string | string[];
  size?: string | string[];
  condition?: string | string[];
  price_min?: number;
  price_max?: number;
  /** Three capital letters; required with a price bound. */
  currency?: string;
  owner?: string;
  attributes?: Record<string, string | number | boolean>;
}

/** What `searches.save` takes: a text or at least one filter. */
export interface SavedSearchInput {
  catalog?: string;
  /** Words an item's title, brand and category contain (simple token matching). */
  query?: string;
  filters?: SearchFilters;
  /** `instant` (default), `daily` (one digest) or `never` (kept as an interest, no alert). */
  alerts?: "instant" | "daily" | "never";
}

/** A saved search as the server stores it. */
export interface SavedSearch {
  id: string;
  catalog: string;
  query: string | null;
  filters: SearchFilters;
  alerts: "instant" | "daily" | "never";
  createdAt: string;
  updatedAt: string;
  lastMatchedAt: string | null;
}

/** Per-call options of `track`. */
export interface TrackOptions extends SendOptions {
  /** The capacity the person acted in (`context.role`): seller, buyer, staff. Overrides `setRole` and the `role` option. */
  role?: string;
  /** false: the event is about someone else; it builds no size or body interest for the person (PF-19). */
  forSelf?: boolean;
  /** Whom it was for (`context.recipient`). */
  recipient?: Recipient;
  /** The id of one of the person's wearers (`context.wearer`): the event builds that wearer's sizes. */
  wearer?: string;
  /**
   * The group (store, team, account) this event is about, 1-256 characters; overrides the
   * `groupId` option. It is a label: it does not add the person to the group.
   */
  groupId?: string;
  /**
   * Every group this event is about, one per kind: `{ store: "981", business: "12" }` (at most 8
   * kinds). Merged over the `groups` option and `setGroupContext`, per kind. A label: it adds no
   * membership.
   */
  groups?: Record<string, string>;
  /**
   * Major version of your registered schema for this event to validate against (EV-56). Omit or 0:
   * the latest active version. Overrides `Options.schemaVersions` for this call.
   */
  schemaVersion?: number;
  /**
   * One fact, one event whichever system reports it (EV-18): the first event of the property with
   * this key and event name is stored, later ones come back `duplicate` with reason `dedupe_key`,
   * whatever their eventId. 1 to 256 characters.
   */
  dedupeKey?: string;
  /** Where this event happened (`context.surface`), in place of the host's (`app` on a phone). */
  surface?: string;
}
/** Arguments of `track` checked against the event map; attributes are optional when all fields are. */
export type TrackArgs<E extends EventMap> = {
  [K in keyof E & string]: Partial<E[K]> extends E[K]
    ? [name: K, attrs?: E[K], opts?: TrackOptions]
    : [name: K, attrs: E[K], opts?: TrackOptions];
}[keyof E & string];

export type LogLevel = "silent" | "error" | "warn" | "info" | "debug";

export interface Logger {
  error(...a: unknown[]): void;
  warn(...a: unknown[]): void;
  info(...a: unknown[]): void;
  debug(...a: unknown[]): void;
}

/** An unread in-app message a journey sent to the install (the app renders `template`). */
export interface InAppMessage {
  id: string;
  journeyId: string;
  step: string;
  template: string;
  createdAt: string;
  /** What the send step carried; `{}` when none. */
  data?: Record<string, unknown>;
  /** 0 to 100, higher first (default 50); the list is already in this order. */
  priority?: number;
  /** When the message stops being listed (ISO time). */
  expiresAt?: string;
  /** Journeys that enrol once per object (an `enrolKey`): the object this message is about, e.g. an item id. */
  enrolKey?: string;
  /**
   * The recommend answers `data` carries, by data key: `{recId, strategy, slot?}`. Report a click on
   * one of its items with `recommendation_clicked {recId, slot, itemId}` so the journey's stats count it.
   */
  recommendations?: Record<string, { recId: string; strategy: string; slot?: string }>;
  /** Journeys with a split step: the arm this person is in (the latest split on the path), so the app can render the variant. */
  arm?: string;
  /** Only `true`, and only on a message made by a journey test send: badge it, it is not a real send. */
  test?: boolean;
}

export interface RetryPolicy {
  /** Consecutive 408, 429 or 5xx answers for one batch before it is dropped. Default 10; 0 = never. */
  maxRetries?: number;
  /** First backoff in ms (doubles each failure, full jitter). Default 1000. */
  baseDelayMs?: number;
  /** Backoff ceiling in ms. Default 60000. */
  maxDelayMs?: number;
}

/** What `onError` receives. */
export interface SdkError {
  /** send, config, flags, features, recommend, hook, too_large, queue_overflow, queue_corrupt or wrong_region */
  kind: string;
  error: unknown;
  /** Number of events affected, when known. */
  events?: number;
  /** HTTP status of a rejected or dropped batch. */
  status?: number;
  /** The edge's `error` code of a rejected batch (for example `too_large`). */
  code?: string;
  /** `wrong_region`: the region the property's data is pinned to (use it as the `region` option). */
  region?: string;
  /** `wrong_region`: that region's edge base URL. */
  endpoint?: string;
  /** The request id of the failed call: the edge's answer, else the id this client sent. */
  requestId?: string;
}

/** What the host app's native modules know about the app and the device. */
export interface HostInfo {
  /** `Platform.OS`: "ios" or "android" (the app sends surface "app" whatever the OS; `os` says which). */
  os: string;
  /** `Platform.Version`, as text. */
  osVersion?: string;
  /** Device model, for example "iPhone17,2". */
  deviceModel?: string;
  /** "tablet" when the host reports a tablet (`Platform.isPad`, a device-info module); else mobile. */
  isTablet?: boolean;
  /** App display name, version, build number and bundle or package id. */
  appName?: string;
  appVersion?: string;
  appBuild?: string;
  appNamespace?: string;
  /** Where the install came from, for example "store" or "sideload". */
  installSource?: string;
}

/** The connection type of the typed context (`context.network.type`). */
export type NetworkType = "wifi" | "cellular" | "ethernet" | "offline" | "other";

/** The `GET /v1/flags` body: what a server passes as `bootstrap.flags` (`flagsDocument()` of the Node SDK). */
export interface FlagsDocument {
  flags: Flag[];
  environment?: string;
  /** What the server decided for this install; served by `flagSync` until a rule set is held. */
  variants?: Record<string, string>;
}

export interface Options {
  propertyKey: string;
  /** How long `recommendations()` waits unless the call sets `timeoutMs`, in ms. Default 300 (RC-79). */
  recommendTimeoutMs?: number;
  /** `true` makes `recommendations()` throw on a 429, a 5xx, a timeout and a network error instead of resolving an empty list. */
  throwOnError?: boolean;
  /**
   * Flags the server already knows (DX-25), so the first read needs no request: the rule set
   * (evaluated here, with correct `$exposure` events) or a `{ key: variant }` map, served by
   * `flagSync` until the live document arrives. Served only while personalization is granted.
   */
  bootstrap?: { flags?: Flag[] | FlagsDocument | Record<string, string> };
  /** The group every event is about unless `track` names another. Sent as the event's `groupId`. */
  groupId?: string;
  /** The groups every event is about, one per kind, unless a call or `setGroupContext` says otherwise (EV-91). */
  groups?: Record<string, string>;
  /**
   * A group-bound read token your server minted (POST /v1/group-tokens, MK-8) for the group
   * `groupId` names. It is the credential of `groupReads` only: that group's relationship,
   * audience, analytics and recommend routes and nothing else. Needs `groupId`.
   */
  groupToken?: string;
  /**
   * Who causes the events of this client, for an app that runs on behalf of staff, a system or an
   * agent; leave it unset for events by the people using the app. A call's `options.actor` wins.
   */
  actor?: Actor;
  /**
   * Schema major each event is validated against, e.g. `{ purchase: 2 }` (EV-56): pin an app
   * version to the schema it was built for. Events not listed, and 0, use the latest active
   * version; the field is then left off the event.
   */
  schemaVersions?: { readonly [event: string]: number };
  /**
   * Visitor token (PRO-6) your server minted for this app's anonymous id (POST /v1/visitor-tokens);
   * sent as X-Bivrotha-Visitor on profile, preference and feature reads. See setVisitorToken().
   */
  visitorToken?: string;
  /**
   * The app's bundle id (iOS) or package name (Android), sent as X-Bivrotha-App on every request:
   * the edge refuses a public-key call with no Origin unless the app is registered on the property
   * (PUT /properties/{id}/app-clients). Default: read from expo-application or react-native-device-info.
   */
  appId?: string;
  /**
   * App attestation, for a property in write mode `attested`: asks the platform to vouch for this
   * install (iOS App Attest, Android Play Integrity) over the edge's challenge. The SDK exchanges
   * the proof for an app token (POST /v1/app-tokens), caches it, sends it as X-Bivrotha-App-Token
   * and gets a new one when the edge answers 401 `app_token_required` or 403 `app_token_invalid`.
   * An iOS attestor must generate a new key for each call: a key is attested once.
   */
  attest?: AppAttestor;
  /**
   * Write proof (EV-23): returns the visitor token your backend minted for this anonymous id
   * (POST /v1/visitor-tokens, after your own login session or the platform's app attestation).
   * Called when the app has no token, when it has expired, and once after the edge answers
   * 401 visitor_token_required or 403 visitor_token_invalid, after which the batch is sent again
   * once; the events stay in the offline queue meanwhile. Sent as X-Bivrotha-Visitor on every
   * write. Needed when the property's writeProof is `visitor_token`, which is how an app that
   * sends no Origin header proves where its events come from. After a device reset (a new
   * anonymous id) it is called again.
   */
  visitorTokenProvider?: (anonymousId: string) => string | Promise<string>;
  /**
   * Identity proof (IN-71): returns your identity provider's signed token (a JWT) for the signed-in
   * person, or an empty string when nobody is. Asked before every batch send and sent as
   * X-Bivrotha-Identity (the last token also goes on profile, preference and feature reads); the edge
   * checks it against the issuers registered for the property and takes accountId from its claim, so
   * the account id is proven, not claimed. A token that does not verify keeps the events in the
   * offline queue until a valid one is returned.
   * @since unreleased
   */
  identityToken?: () => string | Promise<string>;
  /**
   * Test mode: every edge call carries `X-Bivrotha-Test: 1`. The edge validates and answers as
   * usual but keeps the events out of profiles, audiences, destinations, billing and the network;
   * reads return real data. Init option only (no environment variable on a device).
   */
  test?: boolean;
  /**
   * Called when the edge refuses the visitor token as expired or revoked (403 `visitor_token_invalid`
   * or `visitor_token_revoked`): mint a new one on your server and return it. The SDK keeps it (as
   * setVisitorToken does) and retries the call once. Return undefined, or the same token, to give up.
   */
  onVisitorTokenExpired?: () => Promise<string | undefined> | string | undefined;
  /** Edge base URL. Default https://edge.bivrotha.com. A remote `endpoint` (regional host) wins. */
  endpoint?: string;
  /** Regional edge host (`edge-<region>.bivrotha.com`). `endpoint`, a remote `endpoint` and `proxy` win. */
  region?: Region;
  /** First-party proxy base URL (https). Replaces `endpoint` and the remote `endpoint`. */
  proxy?: string;
  storage: Storage;
  /** Events per request and per stored chunk. Default 20. Remote `batch.size` overrides. */
  batchSize?: number;
  /** Max events held (memory before consent, disk after); oldest dropped first. Default 500. */
  maxQueue?: number;
  /**
   * Largest serialized event in bytes; a larger one is dropped at track() and reported to
   * `onError` as `too_large`. Default 12288: a batch of 20 stays under the edge's 256 KiB limit.
   */
  maxEventBytes?: number;
  /**
   * Delay before a partial batch is sent, counted from its first event. Default 5000 ms; 0 = no
   * timer (batches still leave when full, on flush() and on lifecycle events). Remote
   * `batch.intervalMs` overrides.
   */
  flushIntervalMs?: number;
  retry?: RetryPolicy;
  /** Abort any request after this many ms. Default 10000. */
  requestTimeoutMs?: number;
  /** 0..1 share of installs whose events are sent (sticky per anonymous id). Default 1. */
  sampleRate?: number;
  /**
   * Inactivity after which events get a new `context.sessionId`. Default 30 min. The property's
   * `sessionTimeoutSeconds` (event policy, served in the remote config) overrides it, so the app
   * rolls its ids on the rule the engine counts sessions by (EV-22).
   */
  sessionTimeoutMs?: number;
  /**
   * Hand in the host app's own session id (an app shell's, a replay tool's). The SDK then makes
   * none, rolls none and sends the id as `context.sessionId`.
   */
  sessionId?: () => string;
  /** The capacity this person acts in on every event (`context.role`); change it with `setRole`. */
  role?: string;
  /**
   * What the host app's native constants module says about the app and the device (EV-21), read
   * from `Platform`, a package-info module or the Expo constants. Every member is optional; what
   * is given is sent as `context.app`, `os`, `device` and `surface`.
   */
  host?: HostInfo;
  /**
   * Sends the app life-cycle events by itself (EV-48): `app_installed` on the first start of an
   * install, `app_updated` when the version or build changed, `app_opened` on start (cold) and on
   * every return to the foreground, `app_backgrounded`, and `deep_link_opened` for links that open
   * the app. It finds AppState and Linking in `react-native` and fills `context.app` (and, when
   * `host` is not given, `os` and `device`) from the app's bundle (expo-application,
   * react-native-device-info or the Expo config plugin). Default true; false leaves all of it to
   * your own `attachLifecycle` call. Outside React Native (tests, Node) it does nothing.
   */
  autoLifecycle?: boolean;
  /** true = "debug". Default "warn" (errors and warnings only). */
  debug?: boolean | LogLevel;
  /** Custom logger; default console. */
  logger?: Logger;
  /**
   * Edit or drop each event before it is queued. Return the event (possibly changed) to keep it,
   * or null to drop it. Runs after remote-config rules and redaction.
   */
  beforeSend?: (event: WireEvent) => WireEvent | null;
  /** Told about every failure the SDK handles for you: never throws into your code. */
  onError?: (err: SdkError) => void;
  /**
   * Fetch the remote config (GET /v1/sdk-config) when consent is first granted and on every
   * return to the foreground (attachLifecycle). Default true.
   */
  remoteConfig?: boolean;
  locale?: string;
  /** The fetch every request goes through (a test double, an instrumented fetch). Default: the global fetch. */
  fetch?: typeof fetch;
  /** Called before each request. A throwing hook is reported to `onError` as kind `hook`. */
  onRequest?: (r: RequestInfo) => void;
  /** Called after each answer (status 0 on a network error), once per attempt. */
  onResponse?: (r: ResponseInfo) => void;
  /**
   * Makes the id sent as `X-Request-Id` on every call (default: a UUIDv7). The edge keeps a safe id:
   * 8-128 of A-Z a-z 0-9 . _ : -
   */
  requestId?: () => string;
  now?: () => number;
  /**
   * Shared-device protection (ID-4): at most this many accounts are linked to one anonymous id.
   * An account beyond the cap gets a fresh anonymous id first. 0 = no cap. Default 3; a remote
   * `maxAccountsPerDevice` in GET /v1/sdk-config wins.
   */
  maxAccountsPerDevice?: number;
  /**
   * Returns the W3C `traceparent` (`00-<trace id>-<parent id>-<flags>`) to attach to the event
   * being tracked, for example from your tracer's active span, or undefined for none. Called once
   * per event. An invalid value is not sent.
   */
  traceparent?: () => string | undefined;
  /**
   * `true` attaches the traceparent of the active OpenTelemetry span (through the global the
   * OpenTelemetry API registers; no dependency on it) to every event that has no `traceparent` of
   * its own. Off by default: the app sends no trace id unless you ask.
   */
  propagateTrace?: boolean;
  /**
   * The consent state the app already holds (read from its own consent store). The client starts
   * in it: `track()` calls made right after the constructor wait for it to be applied, so there is
   * no race with an `await setConsent()`. The SDK never asks the OS for a permission.
   */
  consent?: ConsentStatus;
  /** Whether the personalization purpose is already granted (see `consent`). Default false. */
  personalization?: boolean;
  /**
   * Write the person's answer to the edge when `setConsent` changes it (CS-27): `PUT
   * /v1/consent/self` with the public key before the first batch (so it is not dropped for lack of
   * stored consent), `DELETE /v1/consent/self` on a withdrawal instead of the `consent.revoke`
   * event. The answer is an unverified receipt (source `sdk`) and only first-party purposes can be
   * granted. Set false when your own server records consent (`PUT /v1/consent/{subject}`); the old
   * `consent.revoke` event is then sent as before. Default true.
   */
  recordConsent?: boolean;
  /**
   * Use the consent stored for the signed-in person (CS-12): `identify()` and `resume()` call
   * `syncConsent()`, which reads the visitor's profile document and applies what it grants and
   * denies. A local denial always wins. Needs `visitorToken` once the person is known. Default false.
   */
  storedConsent?: boolean;
  /**
   * Oldest event, in ms, still sent. Default 395 days, the edge's own limit
   * (`maxBackfillAgeSeconds` of GET /v1/limits): an event older than 30 days is taken on the
   * edge's backfill lane (not billed), one older than 395 days is dropped at flush (the edge
   * refuses it as `max_age`) and counted in `droppedExpired`.
   */
  maxEventAgeMs?: number;
}

export interface WireEvent {
  eventId: string;
  eventName: string;
  /** Left off unless pinned (`Options.schemaVersions` or the `track` option). */
  schemaVersion?: number;
  /** The `dedupeKey` track option (EV-18); the edge reads and removes it. */
  dedupeKey?: string;
  occurredAt: string;
  subject: { propertyIdScoped: string; accountId?: string };
  purposes: string[];
  context: {
    locale?: string;
    timezone?: string;
    surface?: string;
    sessionId?: string;
    app?: {
      name?: string;
      version?: string;
      build?: string;
      namespace?: string;
      installSource?: string;
    };
    os?: { name?: string; version?: string };
    device?: { model?: string; type?: "mobile" | "tablet" };
    screen?: { name: string };
    campaign?: { source?: string; medium?: string; name?: string; term?: string; content?: string };
    network?: { type: NetworkType };
    role?: string;
    forSelf?: boolean;
    recipient?: Recipient;
    wearer?: string;
  };
  /** The group the event is about (`track` option or the `groupId` option). */
  groupId?: string;
  /** The groups the event is about, by kind (EV-91). */
  groups?: Record<string, string>;
  attributes: Attrs;
  /** Trait operators of an identify or traits event (EV-74), as the edge reads them. */
  $setOnce?: Record<string, unknown>;
  $inc?: Record<string, number>;
  $append?: Record<string, unknown>;
  $remove?: Record<string, unknown>;
  $unset?: string[];
  /** Set to "property" by `{ scope: "property" }` (EV-76); the edge keeps the value for this property only. */
  scope?: "property";
  /**
   * Your sequence number for this event within one subject (EV-26): a non-negative whole number
   * that grows with each event you send for that subject. When two writes of one trait carry one,
   * the higher wins whatever their `occurredAt`. Never set by the SDK; a `beforeSend` hook can add it.
   */
  seq?: number;
  provenance: { sdk: string; sdkVersion: string };
  /** W3C trace context of the request the event happened in; kept beside the receipt, not in the event. */
  traceparent?: string;
  actor?: Actor;
}

export type FlagValueType = "string" | "boolean" | "number" | "json";
export interface Variant {
  key: string;
  weight: number;
  /** Typed payload; absent = the variant key. */
  value?: unknown;
}
export interface Condition {
  /** `audience`, `environment`, `subject`, `trait.<name>` or `preference.<key>` */
  attr: string;
  op: string;
  value?: unknown;
}
export interface Rule {
  id?: string;
  conditions?: Condition[];
  variant?: string;
  rollout_pct?: number;
}
/** Flags ruleset v2 (docs/flags.md); mirrors engine/crates/experiment `Flag`. */
export interface Flag {
  key: string;
  enabled: boolean;
  default_variant: string;
  variants: Variant[];
  audience?: string | null;
  rollout_pct?: number;
  type?: FlagValueType;
  rules?: Rule[];
  environments?: string[] | null;
  start_at?: string | null;
  end_at?: string | null;
  /**
   * Exposure epoch (AJ-83): raised each time an experiment on the flag starts or resumes. It is part
   * of the exposure memory's key, so a new epoch sends each exposure again. Absent: 0.
   */
  epoch?: number;
  /**
   * `personalization` (default) or `necessary` (AJ-67): an operational flag, evaluated without the
   * personalization purpose; it cannot target by audience or prediction score.
   */
  purpose?: "personalization" | "necessary";
  /** What the bucket is hashed on (AJ-68): `subject` (default), `first_seen_id` or `group:<kind>`. */
  bucket_by?: string;
}
export interface Decision {
  variant: string;
  value: unknown;
  /** True only for a random assignment: one `$exposure` event is due. */
  exposure: boolean;
  /**
   * What decided (AJ-71): the matched rule's `id` (`rule_<n>` for a rule saved without one, n
   * counting from 0) or `fallthrough`; absent when the default was served before any rule applied.
   * Sent in `$exposure` as `rule_id`.
   */
  rule_id?: string;
}
export interface EvalContext {
  /** Account id once known (sticky across devices), else the anonymous id. */
  subject?: string | undefined;
  /** Whether the personalization purpose is granted. */
  personalization: boolean;
  segments?: string[] | undefined;
  traits?: Record<string, unknown> | undefined;
  environment?: string | undefined;
  /** Unix ms for the schedule check; omitted = skip it. */
  now?: number | undefined;
  /** Stated preferences for `preference.<key>` conditions (AJ-69). */
  preferences?: Record<string, unknown> | undefined;
  /** The id a flag with `bucket_by` other than `subject` is hashed on (AJ-68); empty = `subject`. */
  bucket_id?: string | undefined;
}

export interface FlagOpts {
  /**
   * Send the `$exposure` event for a random assignment (default true). `false` reads the variant
   * without recording that the person saw it; call `exposed(key)` where it is shown.
   */
  exposure?: boolean;
  segments?: string[];
  /** Person attributes for `trait.<name>` rule conditions. */
  traits?: Record<string, unknown>;
  /** Stated preferences for `preference.<key>` rule conditions. */
  preferences?: Record<string, unknown>;
  /**
   * The id to bucket on (AJ-67/68). Without it: the account id, else the anonymous id once consent
   * is granted, else none (fixed-variant rules and the kill switch still apply).
   */
  bucketId?: string;
  fallback?: string;
}
export interface RecItem {
  id: string;
  /** Orders items within one answer; use `relevance` for thresholds. */
  score: number;
  /** The strategy's own score on 0..1 before any rule; comparable across requests for one strategy. */
  relevance?: number;
  /** Re-rank with `personalWeight` or `candidates[].score`: the two sides of the blend, each 0..1. */
  scores?: { caller: number; personal: number; query?: number };
  /** "Because you viewed X": `code` (trending, similar, ...), `text`, anchor `itemId`. */
  reason?: {
    code?: RecommendReasonCode;
    text?: string;
    itemId?: string;
    matched?: string[];
    /** `followed_owner`: what the person follows that this item came from. */
    target?: { type: "seller" | "store" | "owner" | "brand" | "category"; id: string };
    /** The item `itemId` names, ready to show (RC-74): title, image and url are in the request's locale. */
    anchor?: { id: string; title?: string; image?: string; url?: string };
    /** What a stated preference or an interest matched on (`brand`, `size`, `category`) and its value (`Nike`). */
    field?: string;
    value?: string;
    /** `followed_owner`: the owner of this item that the subject follows. */
    owner?: string;
    /** `back_in_stock` and `price_dropped`: how the person touched the item (the strongest wins). */
    interaction?: "offered" | "saved" | "viewed";
    /** The level of the signal behind this item (RC-60): the item itself, its productKey or its cluster. */
    level?: "item" | "product" | "cluster" | "group";
  };
  /** The stated preference keys that lifted this item (a preference rule matched). */
  preferences?: string[];
  /** `true` on an item `rules.explore` added; its `reason.code` is `exploration`. */
  exploration?: boolean;
  /** `true` on an item `topUp` added from a fallback strategy; its `reason.code` says which. */
  fallback?: boolean;
  /** `true` on an item placed by `sponsored` (RC-69): show the Sponsored label. */
  sponsored?: boolean;
  /** Blended answers: the component (strategy) that supplied this item. */
  strategy?: string;
  /** Provenance of the reason: first_party, profile_interests, request_context or catalog. */
  source?: "first_party" | "profile_interests" | "catalog" | "request_context";
  asOf?: string;
  /** Catalog fields as returned (title, url, image, price, currency, ...), when any. */
  fields?: Record<string, unknown> & {
    /** The item's usual price in its currency, as sent or computed (with `fields: ["referencePrice"]`). */
    referencePrice?: number;
    /** price / referencePrice; below 1 is under the usual price (with `fields: ["priceVsReference"]`). */
    priceVsReference?: number;
    /** With `filters.displayCurrency`: the price in it, rounded to its minor unit, indicative (see `fxAsOf`), and its currency. */
    displayPrice?: number;
    displayCurrency?: string;
    /** With `price`: when the price last fell, and how many percent under `previousPrice` it is (one decimal). */
    priceDroppedAt?: string;
    dropPercent?: number;
    /** With `filters.channels` (and, when `fields` is set, `fields: ["offer"]`): the listing that matched, the first channel of your list the item is on, then the lowest price. Read it for the price and link of that channel: the item's own price and url may be another channel's. */
    offer?: RecommendOffer;
    /** With `fields: ["offers"]`: every listing of the item. */
    offers?: RecommendOffer[];
    productKey?: string;
  };
}

/** A strategy `fallbacks` may name: none reads the person's own data. */
export type RecommendFallback =
  | "trending"
  | "popular"
  | "newest"
  | "popular_in_segment"
  | "back_in_stock"
  | "price_dropped";

/**
 * The body of `recommendBatch` (RC-48): the person is stated once (this SDK adds the subject),
 * `requests` holds one to ten rails. A rail is a recommend body without `purpose`, `seenIds`,
 * `context` and `consent`, which the batch states once.
 */
export interface RecommendBatchRequest {
  purpose?: string;
  /** Item ids left out of every rail. */
  seenIds?: string[];
  context?: RecommendRequest["context"];
  consent?: RecommendRequest["consent"];
  /** `true`: the rails run in order and an item appears only in the first rail that picks it. */
  dedupe?: boolean;
  requests: Array<Omit<RecommendRequest, "purpose" | "seenIds" | "context" | "consent">>;
}

/** A rail that failed on its own (for example `unknown_slot`); the other rails answered. */
export interface RecommendBatchError {
  error: string;
  message: string;
  fields: Array<{ path: string; rule: string }>;
  docs?: string;
  retryable?: boolean;
}

/** The answer of `recommendBatch`: one entry per rail, in order. */
export interface RecommendBatchResponse {
  /** `true` when any rail read the person's own data. */
  personalized: boolean;
  results: Array<Recommendations | RecommendBatchError>;
}

/** A rule for one stated preference key (MK-42): off ignores it, lift multiplies a matching item's score by 1 + weight, filter drops an item that carries the field and does not match. */
export interface RecommendPreferenceRule {
  mode: "off" | "lift" | "filter";
  /** Lift only, 0 to 5, default 0.5 (x1.5). */
  weight?: number;
}

/** The intent of one conversation (MK-94), for one call: it overrides the stored preferences, applies without consent and is stored only when `persist` is true. */
export interface RecommendSession {
  /** Replaces the stored brand preference for this call. At most 20. */
  brands?: string[];
  /** Taxonomy nodes or categories asked for. At most 20. */
  categories?: string[];
  /** Replaces the stored size preference for this call. At most 20. */
  sizes?: string[];
  /** A hard filter: nothing outside the range is returned. */
  priceMin?: number;
  priceMax?: number;
  /** ISO 4217; required with a price when the catalog holds more than one currency. */
  currency?: string;
  /** Left out of the answer; at most 100 each. */
  avoid?: { brands?: string[]; categories?: string[]; ids?: string[] };
  /** Items the conversation is about: similar, viewed_together and bought_together rank around them. */
  anchors?: string[];
  /** Also record what the session named as inferred preferences. Server credentials only, so the device SDK never sets it. */
  persist?: boolean;
  /** Who the preferences are recorded as, for example `agent:shop`. */
  actor?: string;
  /** Confidence recorded with persisted preferences, default 0.6. */
  confidence?: number;
}

/**
 * Every `reason.code`: a closed list (a new strategy adds a value, an additive change). Translate
 * from the code, not from `reason.text`. `interests` is for_you's code, `interest` the re-rank's.
 */
export type RecommendReasonCode =
  | "interests"
  | "viewed_together"
  | "bought_together"
  | "similar"
  | "trending"
  | "popular"
  | "popular_in_segment"
  | "new_for_you"
  | "recently_viewed"
  | "back_in_stock"
  | "price_dropped"
  | "newest"
  | "recently_updated"
  | "lookalike"
  | "pinned"
  | "candidate"
  | "stated_preference"
  | "interest"
  | "followed_owner"
  | "ending_soon"
  | "upcoming"
  | "more_from_owner"
  | "exploration"
  | "sponsored"
  | "bundle_with"
  | "good_price"
  | "visually_similar"
  | "session"
  | "complements"
  | "query_match"
  | "saved_search"
  | "lookalike_attributes"
  | "popular_elsewhere";

/** A catalog field `fields` may select; `price` brings `previousPrice` and `currency` with it. */
export type RecommendField =
  | "title"
  | "url"
  | "image"
  | "price"
  | "previousPrice"
  | "currency"
  | "brand"
  | "category"
  | "attributes"
  | "available"
  | "stock"
  | "owner"
  | "locale"
  | "updatedAt"
  | "listedAt"
  | "description"
  | "condition"
  | "conditionNote"
  | "size"
  | "sizeSystem"
  | "color"
  | "material"
  | "department"
  | "gender"
  | "groupId"
  | "images"
  | "imageWidth"
  | "imageHeight"
  | "availableFrom"
  | "availableUntil"
  | "kind"
  | "authenticity"
  | "riskScore"
  | "ownerStatus"
  | "ownerRating"
  | "referencePrice"
  | "priceVsReference"
  | "offers"
  | "offer";

/** The bounds of a rule `range`: at least one; numbers, or times (RFC 3339 text or unix seconds) on createdAt, updatedAt and restockedAt. */
export interface RecommendRuleRange {
  gte?: number | string;
  gt?: number | string;
  lte?: number | string;
  lt?: number | string;
}

/** A boost or bury entry: `value`, `values`, `range` or `decay` on `field` (or `preference`, naming a stated list), with a `weight`. */
export interface RecommendRule {
  field: string;
  value?: string;
  values?: string[];
  range?: RecommendRuleRange;
  /** createdAt, updatedAt or restockedAt: a half-life from `1h` to `365d` (units h, d, w). */
  decay?: string;
  /** With price, previousPrice or referencePrice: ISO 4217; other currencies never match. */
  currency?: string;
  preference?: string;
  weight?: number;
  op?: "eq" | "lt" | "lte" | "gt" | "gte";
}

/** The `rules` of a recommend request. */
export interface RecommendRules {
  pin?: string[];
  boost?: RecommendRule[];
  bury?: RecommendRule[];
  /** One rule or a list of up to 5, all enforced together (RC-55). */
  diversity?:
    | { field: string; max?: number; minGap?: number }
    | Array<{ field: string; max?: number; minGap?: number }>;
  countOwnerInteractions?: boolean;
  perSubjectDailyCap?: number;
  /** `groupId` (default): one item per variation group; `none`: every member (RC-29). */
  collapse?: "groupId" | "none";
  /** That share (0 to 0.5) of the list is catalog items the strategy did not rank, flagged `exploration` (RC-Q4). */
  explore?: { share: number };
  /** RC-62: for_you and new_for_you: how much the person's recent items lift items that look like them, per vector space (0 to 1, default 0.3). */
  vectorBlend?: number;
  /** RC-67: for_you, new_for_you and re-rank: how much the events of the current visit (`context.events`) add to the stored taste, 0 to 1 (default 0.6; 0 turns the visit off). */
  sessionBlend?: number;
  /** RC-63, `complements`: the weights (0 to 1; 0 turns a term off) of the score: price 0.2, style 0.2, owner 0.1, coBuy 0.15. */
  complements?: { weights?: { price?: number; style?: number; owner?: number; coBuy?: number } };
  /** Shown too often without a click: demote or leave out (needs the org's impression memory). */
  fatigue?: { after: number; withinDays: number; weight?: number; exclude?: boolean };
  /** How much the price and condition the person tends to pick lift an item (0 to 1; defaults 0.4 and 0.2; 0 turns a part off). */
  affinity?: { price?: number; condition?: number };
  /** The weight of the stated brand and size (0 to 5, default 0.5); `perField` lifts brand and size separately. */
  statedPreference?: { weight?: number; perField?: boolean };
  /** `false` keeps the network's interests out of the ranking. Sending `rules` replaces the slot's rules, so repeat it. */
  networkInterests?: boolean;
}
/** Answered with every item whatever `fields` selects. */
export type RecommendAlwaysField =
  | "id"
  | "itemId"
  | "score"
  | "relevance"
  | "scores"
  | "reason"
  | "source"
  | "asOf";

/** What a person can follow (`preferences.follow`); each kind is one stored list. */
export type FollowKind = "owner" | "brand" | "category";
const FOLLOW_KEYS: Record<FollowKind, string> = {
  owner: "followed_owners",
  brand: "followed_brands",
  category: "followed_categories",
};
function followKey(kind: FollowKind): string {
  const k = FOLLOW_KEYS[kind];
  if (!k) throw new TypeError("follow: kind must be owner, brand or category");
  return k;
}

/** A number range for an attribute match: at least one bound. */
export interface RecommendRange {
  gte?: number;
  gt?: number;
  lte?: number;
  lt?: number;
}

/** A comparison on one attribute (MK-107): every part given must hold. The names riskScore, ownerRating, authenticity, kind, price and stock read the item's own field. */
export interface RecommendComparison {
  eq?: string | number | boolean;
  ne?: string | number | boolean;
  in?: Array<string | number | boolean>;
  /** true: the item has the attribute; false: it has not. */
  known?: boolean;
  gte?: number;
  gt?: number;
  lte?: number;
  lt?: number;
}
/** One value of `filters.attributes`: a scalar (equal), a list of up to 100 (any of) or a number range. */
export type RecommendAttributeMatch =
  | string
  | number
  | boolean
  | Array<string | number | boolean>
  | RecommendRange
  | RecommendComparison;

/** One listing of an item on a channel (MK-72): its own link, price and availability. Not the buyer's price offer of the offer_* events. */
export interface RecommendOffer {
  /** The channel slug the customer chose, for example own-shop. */
  channel: string;
  /** The listing's own id on the channel. */
  externalId?: string;
  url?: string;
  price?: number;
  currency?: string;
  available: boolean;
  listedAt?: string;
}
/** The filters of a recommend request (docs/recommendations.md, "Every filter, and how it matches"). */
export interface RecommendFilters {
  /** Keep items with a listing (offer) on one of these channels, at most 20, and with `inStock` (the default) an available one; an item with no offers never matches. Each item then carries `offer`, the matching listing. */
  channels?: string[];
  priceMin?: number;
  priceMax?: number;
  /** Keep items priced at least this share of their `referencePrice` (0.8 = at most 20% under). An item with no reference price does not pass. */
  priceVsReferenceMin?: number;
  /** Keep items priced at most this share of their `referencePrice` (0.8 = at least 20% under). */
  priceVsReferenceMax?: number;
  /** Restrict: keep only items priced in this currency; nothing is converted. Not with `displayCurrency`. */
  currency?: string;
  /** Convert: the buyer's ISO 4217 currency. `priceMin` and `priceMax` are amounts in it; items in any currency stay candidates and carry `displayPrice`. A currency without an exchange rate answers 400. Not with `currency`. */
  displayCurrency?: string;
  /** `price_dropped`: keep items whose price fell by at least this percent of the pre-drop price (0 to 100). */
  minDropPercent?: number;
  /** How recent the change must be, in days (1 to 365): `price_dropped` (default 30), `back_in_stock` and `new_for_you` (default 14). */
  withinDays?: number;
  /** A category also covers the ones below it: `Shoes` matches `Shoes > Running`, not `Shoestring`. */
  categories?: string[];
  brands?: string[];
  owners?: string[];
  locale?: string;
  /** Per attribute: a value, a list (any of) or a range `{gte, gt, lte, lt}`. */
  attributes?: Record<string, RecommendAttributeMatch>;
  /** Drops an item whose attribute matches any entry. */
  excludeAttributes?: Record<string, RecommendAttributeMatch>;
  excludeOwners?: string[];
  excludeBrands?: string[];
  excludeCategories?: string[];
  /** RFC 3339: only items listed at or after it. */
  createdSince?: string;
  /** `true`: only items with an image; `false`: only items without. */
  hasImage?: boolean;
  inStock?: boolean;
  /** `bundle_with`: how many items the bundle needs (1 to 100); the answer's `bundle.missing` says how many the owner is short, and the default limit rises to it. */
  minItems?: number;
  excludeSeen?: boolean;
  /** Default true. `false` lets an anchor that also ranks stay in `viewed_together` and `bought_together`. */
  excludeAnchors?: boolean;
  excludePurchased?: boolean;
  excludeIds?: string[];
  /**
   * Keep only items the person viewed, saved or made an offer on within `seenWithinDays`. Needs
   * consent: with no subject or no consent the answer is empty (`fallback` `no_subject` or
   * `no_consent`) and `fallbacks` defaults to `[]`. Allowed with `back_in_stock`, `price_dropped`,
   * `newest`, `popular` and `trending`.
   */
  interactedOnly?: ("viewed" | "saved" | "offered")[];
  /** How far back a view, save or offer counts (1 to 365, default 30). */
  seenWithinDays?: number;
  /** How far back a purchase counts for `excludePurchased` (1 to 400, default 365). */
  purchasedWithinDays?: number;
  /** Keep items of these sale kinds (MK-48): fixed, auction, drop, group_buy, show. */
  kinds?: Array<"fixed" | "auction" | "drop" | "group_buy" | "show">;
  /** The window of the `ending_soon` strategy in hours, 1 to 720 (default 72). */
  endsWithinHours?: number;
  /** The window of the `upcoming` and `upcoming_for_you` strategies in hours, 1 to 720 (default 168). */
  startsWithinHours?: number;
  /** Return items whose authenticity is `flagged` too (MK-107); by default they are left out of every answer. */
  includeFlagged?: boolean;
  knownOnly?: boolean;
  strict?: boolean;
}

/** The one recommend body (docs/recommendations.md). Every field is optional. */
export interface RecommendRequest {
  /**
   * The language of `reason.text`: a BCP 47 tag (en, es, fr, de, it, pt, nl, ja ship; `pt-BR` reads as
   * `pt`, anything else as `en`). The texts are the org's explanation templates (MK-98). Without it
   * the default English texts are returned. It also picks the item's `translations`: the exact tag, else the language (`es-MX` reads `es`), else the item's own title, url and image; the item's `locale` then names the tag served. `filters.locale` does the same when this is not sent.
   */
  locale?: string;
  slot?: string;
  catalog?: string;
  /** for_you, similar, bought_together, viewed_together, trending, new_for_you, recently_viewed,
   * popular_in_segment, back_in_stock, price_dropped, popular, newest, recently_updated, lookalike, from_followed, ending_soon (items whose availableUntil is within 72 hours, soonest first), more_from_owner, bundle_with, visually_similar (items whose vector is closest to the anchor's or to `vector`; kebab case accepted), for_query (text search over `query`, widened by taxonomy), saved_search_matches (new items that matched the subject's saved searches: `since` RFC 3339, `savedSearchIds`; the answer's `nextSince` is the next `since`; reasons `saved_search`, `query_match`). */
  strategy?: string;
  /**
   * The first request and session (referrer, utm {source, medium, campaign}, userAgent,
   * landingUrl, landingCategory, landingItemId, landingOwner, localHour 0-23, events). The lookalike
   * strategy requires it for a visitor with no subject; for_you, new_for_you and a re-rank read
   * `events` as the current visit (RC-67); every other strategy ignores it. When you send none and
   * the person allows personalization, the last 20 item events of this app session (kept in
   * memory) are sent as `context.events`. An invalid value answers 400 by field path.
   */
  context?: Record<string, unknown>;
  /** Lookalike strategy only: the banner state, `{ purposes: ["personalization_site"] }`. Never grants network use or the request purpose. */
  consent?: { purposes: string[] };
  itemId?: string;
  /** Anchor items (at most 50), each an id or `{id, weight}`; replace `itemId` (sending both is a 400 naming `itemId`). */
  itemIds?: Array<string | { id: string; weight?: number }>;
  /** `bundle_with`: the items in the cart, besides or instead of `itemId` (at most 100). The bundle is of the owner of `itemId`, else the owner most of them share. They are left out of the answer. */
  cartItemIds?: string[];
  segmentId?: string;
  /** Where the answer is shown (MK-86): the word of `context.surface`, for example `app`. */
  surface?: string;
  candidateIds?: string[];
  /** Re-rank with attributes: brand, size, category, price (number or {amount, currency}) and any other attribute. */
  candidates?: Array<{
    id: string;
    brand?: string;
    size?: string | number;
    category?: string;
    price?: number | { amount: number; currency?: string };
    currency?: string;
    /** Your own score for the candidate (any scale, higher is better): the caller side of `personalWeight`. */
    score?: number;
    /** Re-rank: this candidate's item vector in the catalog's declared space, for an id the catalog does not store. Never stored. */
    vector?: number[];
    [attr: string]: unknown;
  }>;
  seenIds?: string[];
  /** Rank for one of the person's wearers (PF-20): its sizes stand in for the person's own. */
  wearer?: string;
  /** Sent as-is: see docs/recommendations.md, "Every filter, and how it matches" (`knownOnly` drops ids the catalog does not hold; `interactedOnly`, `seenWithinDays` and `purchasedWithinDays` choose whose history counts). */
  filters?: RecommendFilters | Record<string, unknown>;
  /**
   * Paid candidates placed at fixed 1-based positions among the organic items (RC-69):
   * `{candidates: [{id, bid?}], positions, minRelevance?, max?}`. Placed items have `sponsored: true` and
   * reason code `sponsored`: show the label. A slot may store positions, minRelevance and max.
   */
  sponsored?: {
    candidates?: Array<{ id: string; bid?: number }>;
    positions?: number[];
    minRelevance?: number;
    max?: number;
  };
  /**
   * RC-61: tunes the `similar` strategy. `weights` are -1 to 5 per field (taxonomy, category, brand,
   * owner, price, attributes, department, gender, size, condition, color, material, or
   * `attributes.<key>`; a negative weight is a penalty); a field you leave out keeps its default.
   * `mustMatch` lists fields a candidate must share with the anchor (a size is compared through the size
   * conversion table); a field the anchor lacks is void and comes back in `similarityIgnored`.
   * `priceScale` (default 2) is the price ratio at which the price match reaches 0. A slot may store it.
   */
  similarity?: {
    weights?: Record<string, number>;
    mustMatch?: string[];
    priceScale?: number;
  };
  /**
   * Re-rank mode (needs `candidateIds` or `candidates`): blend your order with the personal ranking,
   * `(1 - w) * caller + w * personal`. 0 keeps your order (by `candidates[].score`, else by position),
   * 1 is the personal order with candidates that have no signal after it. The answer's strategy is
   * `blend` and each item carries `scores`.
   */
  personalWeight?: number;
  /**
   * What the person searched for (at most 256 characters). With `candidateIds` or `candidates` the
   * re-rank is query-aware: taste counts fully only on items that match the query, and each item's
   * `scores.query` says how well it matched. Without candidates the catalog rows whose title, brand
   * or category match the text are the candidates (strategy `for_query`, `personalWeight` defaults
   * to 0.5 with the text rank as the caller side). Token matching only: no typo tolerance, no
   * synonyms. The text is used for this read only and is not stored.
   */
  query?: string;
  /** Your id of this search: echoed on the answer, and sent as `searchId` on the `searched`,
   * `recommendation_shown` and `recommendation_clicked` events of the search. */
  searchId?: string;
  /**
   * `saved_search_matches` (RC-73): only items that matched a saved search after this time (RFC 3339;
   * default 14 days ago). Send the answer's `nextSince` to read what is new since. Not with another strategy.
   */
  since?: string;
  /** `saved_search_matches`: read only these saved searches (at most 50 ids); default all of the person's. */
  savedSearchIds?: string[];
  /** Skip this many ranked items before `limit` (0 to 900); with `query`, `candidateIds` or `candidates`. */
  offset?: number;
  /**
   * Whose interests from the profile the ranking reads (MK-6): `"buy"` (default, the person's
   * taste), `"sell"` or `"source"`. What a seller lists never raises a buyer's brand affinity.
   */
  interestContext?: "buy" | "sell" | "source";
  /**
   * Item-vector blend (MK-40; needs a declared vector space on the catalog). `vector` (0..1) is the
   * weight of vector similarity: `similar` scores `w * similarity + (1 - w) * catalog score`
   * (default 0.7), `for_you` adds `w * similarity` to the taste score (default 0.3). 0 ignores the
   * vectors. A slot's weights apply unless you set them here.
   */
  weights?: {
    vector?: number;
    /** RC-62: per declared vector space, 0 to 1: how much `similar` adds that space's cosine to the anchor (default 0). */
    vectors?: Record<string, number>;
  };
  /** RC-62, `visually_similar`: rank against this instead of the anchor's stored vector: `values` (exactly the space's dimension; search by photo) or `text` (a computed space; search by words). `space` defaults to `image`, else the catalog's first. */
  vector?: { space?: string; values?: number[]; text?: string };
  /** Stay inside one catalog owner (a store): candidates and popularity come from that owner only. */
  scope?: { owner: string };
  /** Rules per stated preference key, on top of the slot's; a key here overrides the slot's. */
  preferences?: Record<string, RecommendPreferenceRule>;
  /** The intent of this conversation, for this call only. */
  session?: RecommendSession;
  /** 1 to 100; up to 1000 in re-rank mode (`candidateIds` or `candidates`). */
  limit?: number;
  /**
   * The non-personal strategies tried, in order, when the requested one finds nothing (RC-51):
   * `trending`, `popular`, `newest`, `popular_in_segment` (needs `segmentId`), `back_in_stock`,
   * `price_dropped`; at most 5. Absent: the slot's `fallbacks`, else trending, popular, newest.
   * `[]`: none; the answer is then empty and `fallback` says why.
   */
  fallbacks?: RecommendFallback[];
  /** Fewer items than this (0 to `limit`) answers an empty list with `fallback: "below_min"` and `available`. */
  minItems?: number;
  /** `true` fills a list shorter than `limit` from `fallbacks`; each added item has `fallback: true`. The answer's `toppedUp` counts them. */
  topUp?: boolean;
  /**
   * `true` stores the whole ranked list (up to 1000 items) for 30 minutes after its last read and
   * answers `nextCursor` (RC-50); send it as `cursor` for the next page, or use `recommendationPages`.
   * Not with `candidateIds`, `candidates` or `query`. A slot can store a default.
   */
  paging?: boolean;
  /** The `nextCursor` of an earlier paged answer: the next `limit` items of the same list. Only `limit` and `fields` may accompany it; an expired list answers 410 `cursor_expired`. */
  cursor?: string;
  /**
   * Blend 2 to 5 strategies into one list (RC-58), interleaved by `share`; the answer's strategy is
   * `mix`, `mix` on the answer says how many items each component served and each item's `strategy`
   * names its component. Not with `strategy`, `candidateIds`, `candidates`, `query`, `offset` or
   * `personalWeight`. A slot can store a default.
   */
  mix?: RecommendMixEntry[];
  purpose?: string;
  /**
   * Catalog fields to return per item (at most 32; an unknown name answers 400 naming `fields[n]`).
   * `price` brings `previousPrice` and `currency`; `available` comes with `price`, `stock` or when
   * named; `updatedAt` only when named. `RecommendAlwaysField` names are always returned.
   */
  fields?: Array<RecommendField | RecommendAlwaysField>;
  /**
   * How long this call waits, in ms (20..60000; default `recommendTimeoutMs`, 300). One attempt, no
   * retry. The request asks the edge to answer 50 ms sooner, so a slow engine gives the non-personal
   * list with `fallback: "deadline"` and `personalized: false` before the app gives up.
   */
  timeoutMs?: number;
  /**
   * `true` throws when the call fails. By default a 429, a 5xx, a timeout and a network error
   * resolve an empty list with `fallback: "unavailable"` and `error`, and `onError` is told
   * (kind `recommend`); a 400, 401, 403, 404, 413 or 421 always throws.
   */
  throwOnError?: boolean;
}

/** One component of a `mix`: the shares are relative and normalised to sum to 1. */
export interface RecommendMixEntry {
  strategy: string;
  /** Greater than 0. */
  share: number;
  /** Anchor item of this component alone. */
  itemId?: string;
  /** Anchor items of this component alone (at most 50). */
  itemIds?: string[];
  /** Segment of this component alone (popular_in_segment). */
  segmentId?: string;
}

/** What one component of a blended answer served. */
export interface RecommendMixServed {
  strategy: string;
  share: number;
  served: number;
  /** Why it served nothing: `no_subject`, `no_consent`, `cold_start`, `unknown_item` ... */
  fallback?: string;
}

/** The recommend response. Send `recId` with recommendation_shown / clicked / converted. */
export interface Recommendations {
  recId?: string;
  strategy?: string;
  /** The experiment arm that produced the list, when the slot runs an experiment. */
  variant?: string;
  /** The experiment flag the slot is bound to. */
  flagKey?: string;
  /**
   * True when the person was really assigned the arm (consent, rollout and audience held). Send
   * `$exposure {flag: flagKey, variant}` once per answer when it is true, also for an answer with
   * no items (strategy `none`, a holdout arm) and render nothing for an empty list: the experiment
   * readout then compares a list with no list.
   */
  exposed?: boolean;
  /** Why the list is not personal: no_subject, no_consent, cold_start, unknown_item, engine_unavailable, empty_catalog, or why the answer is not the slot's own ranking, for example `empty_scope` (the owner holds no items). */
  fallback?: "empty_scope" | "below_min" | "deadline" | "unavailable" | (string & {});
  /** With `fallback: "unavailable"`: what failed. `status` 0 is a timeout (`timeout`) or no network (`network_error`). */
  error?: { status: number; code: string };
  /** The edge's own timing of this call, to subtract from your measured round trip. */
  serverTiming?: ServerTiming;
  /** `topUp`: how many items were added from the fallbacks (each has `fallback: true`). */
  toppedUp?: number;
  /** `fallback: "below_min"`: how many items were found (the list is empty). */
  available?: number;
  /** `bundle_with`: the owner every item is from and how full the bundle is. */
  bundle?: {
    owner: string;
    anchorCount: number;
    minItems: number;
    missing: number;
    available: number;
  };
  /** Paged answers (RC-50): the cursor of the next page (send it as `cursor`); absent on the last page. */
  nextCursor?: string;
  /** The level of the signal behind the first item (RC-60); absent for strategies with no co-signals. */
  signalLevel?: "item" | "product" | "cluster" | "group";
  /** The catalog the answer was read from (RC-28); put it on the item events of its items. */
  catalog?: string;
  /** Blended answers (RC-58): how many items each component served. */
  mix?: RecommendMixServed[];
  /** `sponsored` sent (RC-69): candidates requested, eligible and placed, and why the others were dropped. */
  sponsored?: {
    requested: number;
    eligible: number;
    placed: number;
    dropped: Array<{
      id: string;
      reason: "unknown_item" | "filtered" | "hidden" | "below_relevance" | "no_position";
    }>;
  };
  /** What the slot's exposure rule did (RC-55): owners or brands held back for their share, and how many items exploration added. */
  exposure?: { field: "owner" | "brand"; capped: string[]; explored: number };
  /** `similar` with `similarity.mustMatch`: the fields the anchor lacks, which filtered nothing (RC-61). */
  similarityIgnored?: string[];
  /** `fatigue_inactive`: `rules.fatigue` did nothing (no impression memory, no consent). */
  warnings?: Array<"fatigue_inactive" | (string & {})>;
  /** False when the list was built without the person's profile (no consent, or no signal). */
  personalized?: boolean;
  /** The request's scope, echoed. */
  scope?: { owner: string };
  /** True when the request's `session` shaped the answer, with or without consent. */
  sessionApplied?: boolean;
  /** `session.persist`: the preference keys written, or why none were. */
  persisted?: { keys?: string[]; error?: string };
  /** The request's `searchId`. */
  searchId?: string;
  /** Query and re-rank modes: candidates kept after the filters, before `offset` and `limit`. */
  total?: number;
  /** `saved_search_matches`: send it as `since` for the next read; absent without consent. */
  nextSince?: string;
  /** The wearer the ranking used (PF-20) and how fresh its sizes are, 0..1. */
  wearer?: string;
  wearerConfidence?: number;
  /** `true` when the network's interests took part in the ranking (RC-Q9). */
  networkInterests?: boolean;
  /** With `filters.displayCurrency`: when the exchange rates behind each item's `displayPrice` were last refreshed (RFC 3339). Each item's `displayPrice`, `displayCurrency`, `priceDroppedAt` and `dropPercent` are in its `fields`. */
  fxAsOf?: string;
  items: RecItem[];
  /** Candidates the edge left out, and why (re-rank mode). */
  removed?: RemovedItem[];
}

/**
 * Attributes of `recommendation_shown` (RC-82). `recId` is the recId of the recommend answer; the
 * edge reads it as the vocabulary's `recommendation_id` (the snake_case names `recommendation_id`,
 * `item_ids` and `viewed_item_ids` are accepted too). Send `itemIds` in the order shown.
 * `viewedItemIds` is the part of the list that was at least half visible; a later
 * `recommendation_shown` with the same `recId` and only `viewedItemIds` adds the ones that came
 * into view afterwards.
 */
export interface RecommendationShownProps {
  recId: string;
  slot?: string;
  strategy?: string;
  variant?: string;
  itemIds?: string[];
  viewedItemIds?: string[];
  /** The sponsored items of the list (RC-69), kept out of `itemIds` so the report counts them as their own line. */
  sponsoredItemIds?: string[];
  /** The items of `itemIds` with `exploration: true` (RC-55): the exposure report counts them as explored. */
  exploredItemIds?: string[];
  /** The `searchId` of the search that produced the list (RC-72). */
  searchId?: string;
  /** The catalog the props' item ids belong to (RC-28): from the answer's `catalog`; send it when two catalogs share ids. */
  catalog?: string;
}

/**
 * Attributes of `recommendation_clicked` (RC-82). `position` is the 0-based rank of the item in
 * the answer; when it is left out it is worked out from the shown list.
 */
export interface RecommendationClickedProps {
  recId: string;
  itemId: string;
  slot?: string;
  strategy?: string;
  variant?: string;
  position?: number;
  /** `true` when the item was a sponsored placement (RC-69). */
  sponsored?: boolean;
  /** The `searchId` of the search that produced the list (RC-72). */
  searchId?: string;
  /** The catalog the props' item ids belong to (RC-28): from the answer's `catalog`; send it when two catalogs share ids. */
  catalog?: string;
}

/**
 * Attributes of `recommendation_dismissed` (RC-68): the person said "not interested". Scope `item`
 * (default) adds the item to their `not_interested` list, `brand` its brand to `hidden_brands`.
 * It needs no consent: it is the person's own choice.
 *
 * @since unreleased
 */
export interface RecommendationDismissedProps {
  recId: string;
  itemId: string;
  slot?: string;
  strategy?: string;
  variant?: string;
  scope?: "item" | "brand";
}

/** A candidate the edge left out of a recommendation. */
export interface RemovedItem {
  id: string;
  reason:
    | "seen"
    | "viewed"
    | "purchased"
    | "hidden"
    | "excluded"
    | "unavailable"
    | "unknown"
    | "diversity"
    | "avoided"
    | "over_budget"
    | "preference"
    | "not_live"
    | "owner_inactive"
    | "flagged"
    | "not_entitled"
    | "collapsed"
    | "fatigued"
    | "filtered"
    | (string & {});
}

type RawItem = {
  id?: string;
  itemId?: string;
  score?: number;
  relevance?: number;
  scores?: RecItem["scores"];
  reason?: RecItem["reason"];
  preferences?: string[];
};

export function toRecItem(raw: RawItem & Record<string, unknown>): RecItem | null {
  const { id, itemId, score, relevance, scores, reason, preferences, fallback, strategy, ...rest } =
    raw;
  const key = id ?? itemId;
  if (typeof key !== "string") return null;
  const out: RecItem = { id: key, score: score ?? 0 }; // protojson omits zero doubles
  if (relevance !== undefined) out.relevance = relevance;
  if (scores) out.scores = scores;
  if (reason) out.reason = reason;
  if (preferences) out.preferences = preferences;
  if (fallback === true) out.fallback = true;
  if (typeof strategy === "string") out.strategy = strategy;
  if (Object.keys(rest).length) out.fields = rest;
  return out;
}

/** The recommend answer of one rail as `recommendations()` returns it. */
function toRecommendations(
  j: Omit<Recommendations, "items"> & { items?: (RawItem & Record<string, unknown>)[] },
): Recommendations {
  const items = (j.items ?? []).map(toRecItem).filter((i): i is RecItem => i !== null);
  const out: Recommendations = { items };
  if (j.recId) out.recId = j.recId;
  if (j.strategy) out.strategy = j.strategy;
  if (j.variant) out.variant = j.variant;
  if (j.flagKey) out.flagKey = j.flagKey;
  if (typeof j.exposed === "boolean") out.exposed = j.exposed;
  if (j.fallback) out.fallback = j.fallback;
  if (typeof j.personalized === "boolean") out.personalized = j.personalized;
  if (j.wearer) out.wearer = j.wearer;
  if (typeof j.wearerConfidence === "number") out.wearerConfidence = j.wearerConfidence;
  if (typeof j.networkInterests === "boolean") out.networkInterests = j.networkInterests;
  if (typeof j.fxAsOf === "string") out.fxAsOf = j.fxAsOf;
  if (j.removed) out.removed = j.removed;
  if (j.scope) out.scope = j.scope;
  if (j.sessionApplied !== undefined) out.sessionApplied = j.sessionApplied;
  if (j.persisted) out.persisted = j.persisted;
  if (j.searchId) out.searchId = j.searchId;
  if (typeof j.total === "number") out.total = j.total;
  if (j.nextSince) out.nextSince = j.nextSince;
  if (typeof j.toppedUp === "number") out.toppedUp = j.toppedUp;
  if (typeof j.available === "number") out.available = j.available;
  if (j.nextCursor) out.nextCursor = j.nextCursor;
  if (j.signalLevel) out.signalLevel = j.signalLevel;
  if (j.catalog) out.catalog = j.catalog;
  if (j.mix) out.mix = j.mix;
  if (j.exposure) out.exposure = j.exposure;
  return out;
}

export const SDK_VERSION = "0.5.0";

/** recommendations()' own timeout when neither the call nor the client sets one (RC-79). */
const RECOMMEND_TIMEOUT_MS = 300;
/** `provenance.sdk` of every event this SDK builds. */
const SDK_NAME = "bivrotha-react-native";
const DEFAULT_ENDPOINT = "https://edge.bivrotha.com";
/**
 * What `flush` takes.
 * @since unreleased
 */
export interface FlushOptions {
  /**
   * A failed send schedules no retry: for a run that must end (an OS background task).
   * @since unreleased
   */
  once?: boolean;
  /**
   * Stop waiting after this many ms; the send itself goes on and what did not leave stays queued.
   * @since unreleased
   */
  timeoutMs?: number;
}
/** A region of the generated REGIONS table (sdk/surface.json "regions"). */
export type Region = keyof typeof REGIONS;
const CKEY = "bvr_cfg";
const AKEY = "bvr_aid";
/** The first anonymous id this install saw (AJ-68): never overwritten by identify. */
const FKEY = "bvr_fid";
const PKEY = "bvr_pz";
/** The session `{ id, at }` (DX-48): written only while consent is granted, so a restart inside the timeout keeps it. */
const SKEY = "bvr_sid";
const ACKEY = "bvr_acc";
/**
 * How often the flag usage counters are sent at most (AJ-75).
 * @since unreleased
 */
export const FLAGS_USAGE_FLUSH_MS = 60_000;
/**
 * The most counters one usage request carries.
 * @since unreleased
 */
export const FLAGS_USAGE_MAX_ROWS = 500;
/** The edge refuses an event older than this (`max_age`); GET /v1/limits `maxBackfillAgeSeconds`. Older than 30 days goes on its backfill lane. */
const DEFAULT_MAX_AGE_MS = 395 * 24 * 60 * 60 * 1000;
/** A screen name that holds a UUID or a run of 6+ digits is a resolved path, not a template. */
const RESOLVED_SCREEN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{6,}/i;
declare const __DEV__: boolean | undefined;

function rand16(): Uint8Array {
  const b = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?(a: Uint8Array): Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  return b;
}

/** UUIDv7: the edge rejects any other event id version. */
export function uuidv7(now = Date.now()): string {
  const b = rand16();
  let t = now;
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256;
    t = Math.floor(t / 256);
  }
  b[6] = ((b[6] as number) & 0x0f) | 0x70;
  b[8] = ((b[8] as number) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const MASK = (1n << 64n) - 1n;

// Hermes before RN 0.74 has no TextEncoder; encodeURIComponent's %XX escapes are the UTF-8 bytes.
function utf8(s: string): number[] {
  const out: number[] = [];
  for (const part of encodeURIComponent(s).split(/(%[0-9A-F]{2})/)) {
    if (part.startsWith("%")) out.push(Number.parseInt(part.slice(1), 16));
    else for (const ch of part) out.push(ch.charCodeAt(0));
  }
  return out;
}

/** FNV-1a 64, identical to engine/crates/experiment `bucket` and the browser SDK. */
export function bucket(salt: string, flag: string, subject: string): number {
  let h = 0xcbf29ce484222325n;
  for (const p of [salt, flag, subject]) {
    for (const b of [...utf8(p), 0xff]) h = ((h ^ BigInt(b)) * 0x100000001b3n) & MASK;
  }
  return Number(h >> 11n) / 2 ** 53;
}

const variantValue = (f: Flag, key: string): unknown =>
  f.variants.find((v) => v.key === key)?.value ?? key;

/** One targeting condition; a missing attribute only satisfies the negative operators. */
export function matches(c: Condition, ctx: EvalContext): boolean {
  let actual: unknown;
  if (c.attr === "audience") actual = ctx.segments ?? [];
  else if (c.attr === "environment") actual = ctx.environment;
  else if (c.attr === "subject") actual = ctx.subject ?? "";
  else if (c.attr.startsWith("trait.")) actual = ctx.traits?.[c.attr.slice(6)];
  else if (c.attr.startsWith("preference.")) actual = ctx.preferences?.[c.attr.slice(11)];
  const missing = actual === undefined || actual === null;
  const list = Array.isArray(c.value) ? c.value : [c.value];
  const anyIn = (a: unknown) =>
    Array.isArray(a) ? a.some((x) => list.includes(x)) : list.includes(a);
  const cmp = (a: unknown): number | null => {
    const w = c.value;
    if (typeof a === "number" && typeof w === "number") return a === w ? 0 : a < w ? -1 : 1;
    if (typeof a === "string" && typeof w === "string") return a === w ? 0 : a < w ? -1 : 1;
    return null;
  };
  switch (c.op) {
    case "exists":
    case "known":
      return !missing;
    case "not_exists":
    case "unknown":
      return missing;
    case "not_in":
    case "neq":
      return missing || !anyIn(actual);
  }
  if (missing) return false;
  const o = cmp(actual);
  switch (c.op) {
    case "in":
    case "eq":
      return anyIn(actual);
    case "gt":
      return o !== null && o > 0;
    case "gte":
      return o !== null && o >= 0;
    case "lt":
      return o !== null && o < 0;
    case "lte":
      return o !== null && o <= 0;
    case "contains":
      if (typeof actual !== "string") return Array.isArray(actual) && actual.includes(c.value);
      return typeof c.value === "string" && actual.includes(c.value);
    default:
      return false;
  }
}

/** Pure local evaluation of ruleset v2; mirrors the engine so server and SDK agree. */
export function evaluateWith(flag: Flag, ctx: EvalContext): Decision {
  const decide = (variant: string, exposure: boolean, rule_id?: string): Decision => ({
    variant,
    value: variantValue(flag, variant),
    exposure,
    ...(rule_id !== undefined && { rule_id }),
  });
  const def = decide(flag.default_variant, false);
  const total = flag.variants.reduce((s, v) => s + v.weight, 0);
  const necessary = flag.purpose === "necessary";
  if (!flag.enabled || total === 0) return def;
  if (!necessary && (!ctx.personalization || !ctx.subject)) return def;
  // The hash input: the subject, or the stable id of the flag's bucket_by.
  const hashId =
    (flag.bucket_by ?? "subject") === "subject" ? ctx.subject : ctx.bucket_id || ctx.subject;
  const envs = flag.environments ?? [];
  if (envs.length && !(ctx.environment && envs.includes(ctx.environment))) return def;
  if (ctx.now !== undefined) {
    const start = flag.start_at ? Date.parse(flag.start_at) : Number.NaN;
    const end = flag.end_at ? Date.parse(flag.end_at) : Number.NaN;
    if (ctx.now < start || ctx.now >= end) return def; // NaN compares false: no bound
  }
  const split = (pct: number, rule: string): Decision => {
    if (!hashId || bucket("rollout", flag.key, hashId) * 100 >= Math.min(100, Math.max(0, pct)))
      return def;
    let at = bucket("variant", flag.key, hashId) * total;
    for (const v of flag.variants) {
      if (at < v.weight) return decide(v.key, true, rule);
      at -= v.weight;
    }
    return def;
  };
  for (const [i, r] of (flag.rules ?? []).entries()) {
    if ((r.conditions ?? []).every((c) => matches(c, ctx))) {
      const id = r.id ?? `rule_${i}`;
      return r.variant !== undefined
        ? decide(r.variant, false, id)
        : split(r.rollout_pct ?? 100, id);
    }
  }
  if (flag.audience && !(ctx.segments ?? []).includes(flag.audience)) return def;
  return split(flag.rollout_pct ?? 100, "fallthrough");
}

/** v1 signature kept for callers; `more` adds traits, environment and clock (ruleset v2). */
export function evaluate(
  flag: Flag,
  subject: string,
  segments: string[] = [],
  more: Omit<EvalContext, "subject" | "segments" | "personalization"> = {},
): Decision {
  return evaluateWith(flag, { ...more, subject, segments, personalization: true });
}

/** First-party proxy base URL: https only (http for localhost), without a trailing slash. */
export function proxyEndpoint(base: string): string {
  if (!/^(https:\/\/[^/]|http:\/\/localhost(?=[:/]|$))/i.test(base))
    throw new Error("bivrotha: proxy base must be https");
  return base.replace(/\/+$/, "");
}

const LEVELS: LogLevel[] = ["silent", "error", "warn", "info", "debug"];

function makeLogger(o: Options): Logger {
  const max = LEVELS.indexOf(o.debug === true ? "debug" : o.debug || "warn");
  const sink = o.logger ?? console;
  const at =
    (level: "error" | "warn" | "info" | "debug") =>
    (...a: unknown[]): void => {
      if (LEVELS.indexOf(level) <= max) sink[level]("[bivrotha]", ...a);
    };
  return { error: at("error"), warn: at("warn"), info: at("info"), debug: at("debug") };
}

/** ms the edge asked us to wait (Retry-After in seconds or as a date); 0 when absent. */
function retryAfterMs(res: Response, now: number): number {
  const v = res.headers.get("retry-after");
  if (!v) return 0;
  const s = Number(v);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(v) - now;
  return Number.isNaN(ms) ? 0 : Math.max(ms, 0);
}

/** The next step an error names (DX-91): a CLI command, the call that fixes it, the docs page. */
export interface Fix {
  cli?: string;
  api?: { method: string; path: string; headers?: Record<string, string>; body?: object };
  docs: string;
}

/**
 * Consent starts "unknown": events wait in memory only, nothing touches disk or network.
 * "denied" drops events; "granted" persists the queue to storage and sends batches.
 * Pass the ATT / Play consent result straight to setConsent.
 * Flags, profile features and recommendations additionally need the personalization
 * purpose (setPersonalization(true)); without it they fail closed with no network call.
 */
/**
 * A non-2xx edge answer. `code` is the body's `error` (server_only, visitor_token_invalid,
 * network_not_enabled, ...); `retryable` and `retryAfter` are the body's own answer (DX-81) and
 * `fix` its next step when the code has one (DX-91).
 */
export class BivrothaError extends Error {
  /** Whether the same request can succeed later: the body's `retryable`, else true for 408, 429, 5xx. */
  readonly retryable: boolean;
  /** Seconds to wait before a retry: the body's `retryAfter`, else the Retry-After header. */
  readonly retryAfter?: number;
  /** The body's next step: the call, command or page that fixes the error (DX-91). */
  readonly fix?: Fix;
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly body?: unknown,
    waitSeconds = 0,
    /** The id of the failed call: the body's `requestId`, else the X-Request-Id answer header, else the id sent. */
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "BivrothaError";
    const b = body as { retryable?: unknown; retryAfter?: unknown; fix?: Fix } | undefined;
    if (typeof b?.fix?.docs === "string") this.fix = b.fix;
    const bodyRetryable = typeof b?.retryable === "boolean" ? b.retryable : undefined;
    this.retryable = bodyRetryable ?? (status === 408 || status === 429 || status >= 500);
    const wait = [b?.retryAfter, waitSeconds].find((n) => typeof n === "number" && n > 0);
    if (wait !== undefined) this.retryAfter = wait as number;
  }
}

async function toError(res: Response, what: string): Promise<BivrothaError> {
  const body = await res.json().catch(() => undefined);
  const code = (body as { error?: unknown } | undefined)?.error;
  const rid = [(body as { requestId?: unknown } | undefined)?.requestId]
    .concat(res.headers?.get?.("x-request-id"), sentIds.get(res))
    .find((x) => typeof x === "string" && x);
  return new BivrothaError(
    `${what}: status ${res.status}`,
    res.status,
    typeof code === "string" ? code : undefined,
    body,
    retryAfterMs(res, Date.now()) / 1000,
    rid as string | undefined,
  );
}

/** 401 visitor_token_required or 403 visitor_token_invalid: the write proof (EV-23) was refused. */
const needsProof = (e: BivrothaError): boolean =>
  e.code === "visitor_token_required" || e.code === "visitor_token_invalid";

/** 401 identity_token_invalid or identity_token_required: the identity token (IN-71) was refused. */
const needsIdentity = (e: BivrothaError): boolean =>
  e.code === "identity_token_invalid" || e.code === "identity_token_required";

/** A visitor token is "v1.<expiry seconds>.<mac>": one that has expired is asked for again. */
const tokenExpired = (t: string): boolean =>
  Number(/^v1\.(\d+)\./.exec(t)?.[1] ?? Number.POSITIVE_INFINITY) * 1000 < Date.now() + 30_000;

async function failed(res: Response, what: string): Promise<never> {
  throw await toError(res, what);
}

/** The purposes other than analytics, all unknown. */
const unknownPurposes = (): Record<
  "advertising" | "measurement" | "personalization",
  PurposeStatus
> => ({
  advertising: "unknown",
  measurement: "unknown",
  personalization: "unknown",
});

/**
 * What `on` delivers, by event (`BivrothaClient`).
 * @since unreleased
 */
export interface ClientEvents {
  /** The answer per purpose, as `consentState()` returns it. */
  consent: Record<ConsentPurposeName, ConsentStatus> & { recommendations?: ConsentStatus };
  /** The variant of every flag served to this install now. */
  flags: Record<string, string>;
  /** The profile features, read again after a consent change. */
  profile: Record<string, number>;
}

/**
 * The client of a React Native or Expo app. It is a `BivrothaClient`, the same contract the
 * browser and Node clients have, so the hooks of `@bivrotha/react/client` (`useFlag(key)`,
 * `useFlagValue`, `useProfile`, `useRecommendations`, `useConsent`) work with it:
 * `<BivrothaProvider client={bvr}>`.
 */
/** The track() event names that stand for an event of the current visit (RC-67). */
const VISIT_TYPES: Record<string, string> = {
  item_viewed: "viewed",
  product_viewed: "viewed",
  view_item: "viewed",
  item_added: "added_to_cart",
  add_to_cart: "added_to_cart",
  item_saved: "saved",
  offer_made: "offer_made",
  search: "searched",
  searched: "searched",
};

export class Bivrotha<E extends EventMap = RegisteredEvents> implements BivrothaClient<E> {
  #o: Options;
  #log: Logger;
  #queue: Queue;
  #retry: Required<RetryPolicy>;
  #proxy: string | undefined;
  #status: ConsentStatus = "unknown";
  #personalization = false;
  /** The `recommendations` purpose, kept on this device only (the edge has no switch for it). */
  #recs = false;
  /** The item events of this visit (RC-67): the last 20 track() saw, in memory only, sent by recommend() as `context.events`. */
  #visit: { type: string; itemId?: string; query?: string }[] = [];
  /** Listeners of `on()`, by event. */
  #subs: { [K in keyof ClientEvents]: Set<(v: unknown) => void> } = {
    consent: new Set(),
    flags: new Set(),
    profile: new Set(),
  };
  /** Events the edge has accepted since the client was created (`flush()` reports the difference). */
  #sent = 0;
  /** The other purposes of the answer (analytics is `#status`, personalization `#personalization`). */
  #purposes = unknownPurposes();
  /** An answer waiting to be written to the edge (retried with the queue). */
  #pendingConsent: PendingConsent | undefined;
  #sendingConsent: Promise<boolean> | undefined;
  /** Consecutive retryable failures of the consent write: counted toward retry.maxRetries. */
  #consentFailures = 0;
  /** A visitor token given as an option belongs to the person it was minted for: reset() drops it. */
  #tokenDropped = false;
  #mem: WireEvent[] = [];
  #anon = uuidv7();
  #fid: string | undefined;
  #accountId: string | undefined;
  #visitorToken: string | undefined;
  /** The identity token identityToken returned last (IN-71). */
  #identity: string | undefined;
  #appId: string | undefined;
  #appTokens: AppTokens | undefined;
  /** The token visitorTokenProvider returned for the current anonymous id (EV-23). */
  #writeToken: string | undefined;
  #screen: string | undefined;
  #flushing: Promise<void> | undefined;
  #chain: Promise<unknown> = Promise.resolve();
  #flags: Promise<Record<string, Flag>> | undefined;
  /** The rule set in memory (bootstrap or last load), for `flagSync`. */
  #flagsNow: Record<string, Flag> | undefined;
  /** Variants the server decided, served by `flagSync` while no rule set is held. */
  #bootVariants: Record<string, string> | undefined;
  #env: string | undefined;
  #exposed = new Set<string>();
  /** Served-variant counts (AJ-75): `flag\0variant` -> n, kept only while analytics is granted. */
  #usage = new Map<string, number>();
  #usageTimer: ReturnType<typeof setTimeout> | undefined;
  #groupId: string | undefined;
  #groupContext: { groupId?: string; groups?: Record<string, string> } = {};
  #role: string | undefined;
  #cfg: RemoteConfig = {};
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Consecutive failed sends of any kind: sets the backoff delay. */
  #attempt = 0;
  /** Consecutive 408/429/5xx answers for the head batch: counted toward retry.maxRetries. */
  #failures = 0;
  #online = true;
  #destroyed = false;
  #session = { id: "", at: 0 };
  /** `session.at` as last written to storage: the write is repeated once a minute, not on every event. */
  #sessionSaved = 0;
  /** A `flush({ once })` is running: a failed send schedules no retry. */
  #once = false;
  #networkType: NetworkType | undefined;
  #campaign: NonNullable<WireEvent["context"]["campaign"]> | undefined;
  /** Applies `Options.consent` (storage reads); every call that needs the consent state awaits it. */
  #init: Promise<void> = Promise.resolve();
  #maxAgeMs: number;
  #droppedExpired = 0;
  /** Set by the first 421 wrong_region: the client has stopped for this run of the app (CS-56). */
  #halted: WrongRegion | undefined;
  /**
   * The accounts identified on this device, in order, kept in memory so the cap holds while
   * consent is not granted and nothing may be stored (EV-Q18). With consent granted the stored
   * list is the one that counts and this mirrors it.
   */
  #accounts: string[] = [];

  /** The reads a `groupToken` allows, for the group `groupId` names; undefined without a token. */
  readonly groupReads: GroupClient | undefined;

  constructor(o: Options) {
    if (o.groupToken && !o.groupId)
      throw new BivrothaError(
        "groupToken needs groupId, the group it is bound to",
        0,
        "group_token_group",
      );
    const native = o.autoLifecycle === false ? undefined : loadNative();
    const app = native ? loadAppVersion() : {};
    const host = native ? hostFrom(o.host, app, native.Platform) : undefined;
    this.#o = host ? { ...o, host } : o;
    this.#log = makeLogger(o);
    // Credential kind by prefix (DX-11): never print the key.
    if (o.propertyKey.startsWith("bvk_") || o.propertyKey.startsWith("bvpat_"))
      throw new BivrothaError(
        "a secret key was passed to a client SDK; use the public bvp_ key and rotate this secret",
        0,
        "secret_key_in_client",
      );
    if (!o.propertyKey.startsWith("bvp_")) this.#log.warn("propertyKey should start with bvp_");
    this.#retry = { maxRetries: 10, baseDelayMs: 1000, maxDelayMs: 60_000, ...o.retry };
    this.#proxy = o.proxy === undefined ? undefined : proxyEndpoint(o.proxy);
    const edgeHost = this.#proxy ?? o.endpoint;
    this.groupReads = o.groupToken
      ? groupClient({
          token: o.groupToken,
          group: o.groupId ?? "",
          ...(edgeHost ? { host: edgeHost } : {}),
          ...(o.fetch ? { fetch: o.fetch } : {}),
        })
      : undefined;
    this.#maxAgeMs = o.maxEventAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.#appId = o.appId || hostAppId();
    if (o.attest)
      this.#appTokens = new AppTokens({
        base: () => this.#base(),
        key: o.propertyKey,
        send: (url, init) => this.#send(url, init),
        attestor: o.attest,
        now: () => o.now?.() ?? Date.now(),
        report: (e) => this.#report("attest", e),
      });
    this.#personalization = o.personalization === true;
    this.#seedFlags(o.bootstrap?.flags);
    this.#queue = new Queue(
      o.storage,
      () => this.#batchSize(),
      (kind, events) =>
        this.#report(
          kind,
          new Error(kind === "queue_overflow" ? "queue full: oldest events dropped" : kind),
          events,
        ),
    );
    if (o.consent !== undefined && o.consent !== "unknown") {
      // the state the app already holds: applied, never written to the edge
      this.#init = this.#applyConsent(o.consent, legacyAnswer(o.consent), {}, false).catch(
        (e: unknown) => this.#report("send", e),
      );
    }
    if (native) {
      const given = this.#o.host;
      startAutoLifecycle(this as unknown as ClientLike, o.storage, native, {
        ...app,
        ...(given?.appVersion ? { version: given.appVersion } : {}),
        ...(given?.appBuild ? { build: given.appBuild } : {}),
      }).catch((e: unknown) => this.#report("send", e));
    }
  }

  #seedFlags(b: NonNullable<Options["bootstrap"]>["flags"]): void {
    if (!b) return;
    const isDoc = Array.isArray(b) || Array.isArray((b as FlagsDocument).flags);
    if (!isDoc) {
      this.#bootVariants = b as Record<string, string>;
      return;
    }
    const doc: FlagsDocument = Array.isArray(b) ? { flags: b } : (b as FlagsDocument);
    this.#env = doc.environment;
    this.#bootVariants = doc.variants;
    this.#flagsNow = Object.fromEntries(doc.flags.map((f) => [f.key, f]));
    // #flags stays unset: the first load replaces this seed with the live document.
  }

  /** Resolves once the consent state given in the options has been applied (at once without it). */
  ready(): Promise<void> {
    return this.#init;
  }

  /** Events the edge has accepted since this client was created (`flush()` reports the difference). */
  get accepted(): number {
    return this.#sent;
  }

  /** Events dropped at flush because they were older than the edge accepts. */
  get droppedExpired(): number {
    return this.#droppedExpired;
  }

  /**
   * Whether a feature is on: false only when the remote config (sdk-config `features`) switched it
   * off. Lifecycle, screens, deepLinks, pushToken, flags, messages and recommendations are read here.
   */
  feature(name: string): boolean {
    return this.#cfg.features?.[name] !== false;
  }

  /** Edge base URL: the proxy, else the remote `endpoint` (regional host), else the option. */
  #base(): string {
    if (this.#proxy !== undefined) return this.#proxy;
    const region = this.#o.region ? REGIONS[this.#o.region] : undefined;
    return (this.#cfg.endpoint ?? this.#o.endpoint ?? region ?? DEFAULT_ENDPOINT).replace(
      /\/$/,
      "",
    );
  }

  #batchSize(): number {
    const n = Math.floor(this.#cfg.batch?.size ?? this.#o.batchSize ?? 20);
    return n >= 1 ? n : 20;
  }

  #report(kind: string, error: unknown, events?: number): void {
    this.#log.warn(kind, error);
    const err: SdkError = { kind, error };
    if (events) err.events = events;
    if (error instanceof BivrothaError) {
      err.status = error.status;
      if (error.code !== undefined) err.code = error.code;
    }
    const rid = (error as { requestId?: unknown } | null | undefined)?.requestId;
    if (typeof rid === "string" && rid) err.requestId = rid;
    try {
      this.#o.onError?.(err);
    } catch (e) {
      this.#log.error("onError threw", e);
    }
  }

  /**
   * @deprecated BV-DEP-0019: use `consentState().analytics`.
   */
  get consent(): ConsentStatus {
    return this.#status;
  }

  /**
   * `"wrong_region"` once the edge answered `421 wrong_region` (the property's data is pinned to
   * another region): the queue is purged and track, identify and flush do nothing until the app
   * restarts with `region` set to `wrongRegion().region`. `"ok"` otherwise.
   */
  status(): ClientStatus {
    return this.#halted ? "wrong_region" : "ok";
  }

  /** Where the property's data lives, once `status()` is `"wrong_region"`. */
  wrongRegion(): WrongRegion | undefined {
    return this.#halted;
  }

  /** The first 421 wrong_region stops the client: nothing held, nothing sent, one onError. */
  async #halt(e: BivrothaError): Promise<void> {
    if (this.#halted) return;
    const b = (e.body ?? {}) as Partial<WrongRegion>;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const halted = {
      region: str(b.region),
      edgeRegion: str(b.edgeRegion),
      endpoint: str(b.endpoint),
    };
    this.#halted = halted;
    this.#mem = [];
    this.#disarm();
    await this.#serial(() => this.#queue.clear());
    this.#log.warn(`wrong_region: this property's data lives in "${halted.region}"`);
    try {
      this.#o.onError?.({
        kind: "wrong_region",
        error: e,
        status: 421,
        code: "wrong_region",
        region: halted.region,
        endpoint: halted.endpoint,
      });
    } catch (err) {
      this.#log.error("onError threw", err);
    }
  }

  /**
   * @deprecated BV-DEP-0020: use `consentState().personalization === "granted"`.
   */
  get personalization(): boolean {
    return this.#personalization;
  }

  /** The pseudonymous id events are scoped to (stable once consent is granted). */
  get anonymousId(): string {
    return this.#anon;
  }

  /**
   * First-party handoff (MK-80) for this client: `handoffUrl(url, audienceProperty)` adds a token
   * to a link to another property of your organisation, `redeemFromUrl(url)` redeems the `bv_h`
   * of a link that opened the app (pass it to `attachLifecycle` as `handoff` to do so for every
   * link). Nothing is sent unless consent is granted.
   */
  firstPartyHandoff(): ReturnType<typeof createFirstPartyHandoff> {
    return createFirstPartyHandoff({
      base: this.#base(),
      propertyKey: this.#o.propertyKey,
      subject: () => (this.#status === "granted" ? this.#anon : undefined),
      headers: () => ({}),
      fetch: (u, init) => this.#fetch(String(u), init),
    });
  }

  /**
   * The person's answer, per purpose (CS-27): `{ analytics?, personalization?, advertising?,
   * measurement? }`, true or false; a purpose left out is not touched. `analytics: true` opens the
   * queue, as before. The answer is written to the edge before the first batch (`PUT
   * /v1/consent/self`, an unverified receipt with source `sdk`; see `recordConsent`) and a
   * purpose moved to false is written as false; every purpose false is a withdrawal
   * (`DELETE /v1/consent/self`) and purges what is stored here. Each event carries the purposes
   * granted so far. Only first-party purposes can be granted from a device.
   */
  setConsent(answer: ConsentAnswer, options?: ConsentOptions): Promise<void>;
  /**
   * The purposes the person granted, the same call as the browser's `setConsent(purposes)`
   * (`BivrothaClient`, DX-44): exactly these are granted and every other one is denied, so `[]` is a
   * withdrawal. `["analytics", "personalization"]` opens the queue and flags; `recommendations`
   * lets `recommend()` rank for this person without flags. A purpose only a server grants is an error.
   */
  setConsent(purposes: readonly Purpose[], options?: ConsentOptions): Promise<void>;
  /**
   * @deprecated BV-DEP-0022: the single switch; `"granted"` is `{ analytics: true }`, `"denied"` is
   * every purpose false, `"unknown"` leaves the edge alone. Pass the purposes granted instead.
   */
  setConsent(status: ConsentStatus): Promise<void>;
  async setConsent(
    arg: ConsentStatus | ConsentAnswer | readonly Purpose[],
    options: ConsentOptions = {},
  ): Promise<void> {
    if (typeof arg === "string") {
      warnDeprecated("BV-DEP-0022", "setConsent(status)", "0.6.0", "0.8.0", "setConsent(purposes)");
      return this.#applyConsent(arg, legacyAnswer(arg), options, true);
    }
    if (Array.isArray(arg)) {
      const { answer, recommendations } = answerFromPurposes(arg as readonly Purpose[]);
      this.#recs = recommendations && answer.analytics === true;
      return this.#applyConsent(answer.analytics ? "granted" : "denied", answer, options, true);
    }
    const answer = cleanAnswer(arg as ConsentAnswer);
    const analytics = answer.analytics;
    const status = analytics === undefined ? this.#status : analytics ? "granted" : "denied";
    return this.#applyConsent(status, answer, options, true);
  }

  /** The answer per purpose as this client holds it: granted, denied or unknown. */
  consentState(): Record<ConsentPurposeName, ConsentStatus> & { recommendations?: ConsentStatus } {
    return {
      analytics: this.#status,
      personalization: this.#personalization ? "granted" : this.#purposes.personalization,
      advertising: this.#purposes.advertising,
      measurement: this.#purposes.measurement,
      // only once a purpose list granted it: the four-purpose answer stays as it was
      ...(this.#recs ? { recommendations: "granted" as const } : {}),
    };
  }

  /**
   * Subscribes to live changes (`BivrothaClient`): `"consent"` after every consent change,
   * `"flags"` after the flag document is read, `"profile"` after a consent change (the features are
   * read again). Returns the unsubscriber.
   */
  on<K extends keyof ClientEvents>(event: K, fn: (value: ClientEvents[K]) => void): () => void {
    const set = this.#subs[event];
    const f = fn as (v: unknown) => void;
    set.add(f);
    return () => {
      set.delete(f);
    };
  }

  #emit<K extends keyof ClientEvents>(event: K, value: ClientEvents[K]): void {
    for (const f of [...this.#subs[event]]) {
      try {
        f(value);
      } catch (e) {
        this.#log.error(`on("${event}") listener threw`, e);
      }
    }
  }

  /**
   * Applies `status` to analytics and `answer` to the other purposes. `record` writes the change
   * to the edge (setConsent does; the state the app already holds, and what the stored consent
   * says, are applied without writing).
   */
  async #applyConsent(
    s: ConsentStatus,
    answer: ConsentAnswer | undefined,
    options: ConsentOptions,
    record: boolean,
  ): Promise<void> {
    const was = this.#status;
    const held = this.consentState();
    this.#status = s;
    // A denial on a client that has not seen the grant (a background task builds a new client on
    // the stored queue) still purges what this install stored, under the id it stored it for.
    let wasStored = false;
    if (s === "denied" && was !== "granted") {
      const saved = await this.#o.storage.getItem(AKEY);
      if (saved) {
        this.#anon = saved;
        wasStored = true;
      }
    }
    if (answer) {
      for (const p of ["advertising", "measurement", "personalization"] as const) {
        const v = answer[p];
        if (v !== undefined) this.#purposes[p] = v ? "granted" : "denied";
      }
      if (answer.personalization !== undefined) this.#personalization = answer.personalization;
    }
    if (record && answer && Object.keys(answer).length > 0 && this.#o.recordConsent !== false)
      this.#pendingConsent = mergePending(this.#pendingConsent, answer, options);
    if (s === "granted" && was !== "granted") {
      const saved = await this.#o.storage.getItem(AKEY);
      if (saved) this.#anon = saved;
      else await this.#o.storage.setItem(AKEY, this.#anon);
      await this.#restoreSession();
      this.#fid = (await this.#o.storage.getItem(FKEY)) ?? undefined;
      if (!this.#fid) {
        this.#fid = this.#anon;
        await this.#o.storage.setItem(FKEY, this.#fid);
      }
      const stored = storedExtras(await this.#o.storage.getItem(PKEY));
      // a purpose list given with this grant is the whole answer: what was stored does not widen it
      if (answer?.personalization === undefined) {
        this.#personalization ||= stored.personalization;
        this.#recs ||= stored.recommendations;
      }
      // The last known config first, so the kill switch and redaction hold offline and on a cold
      // start; then the current one (a failure is reported and the cached rules stay).
      try {
        const cached = await this.#o.storage.getItem(CKEY);
        if (cached) await this.#applyConfig(parseConfig(JSON.parse(cached)), false);
      } catch {
        // corrupt cache: wait for the network copy
      }
      if (this.#o.remoteConfig !== false) await this.refreshConfig().catch(() => {});
      // Events held before consent meet the rules now that the config is known.
      const pending: WireEvent[] = [];
      for (const held of this.#mem) {
        // made under a throwaway id when this install already has one on disk
        const subject = { ...held.subject, propertyIdScoped: this.#anon };
        const e = this.#admit({ ...held, subject });
        if (e) pending.push(e);
      }
      this.#mem = [];
      await this.#serial(() => this.#queue.push(pending, this.#o.maxQueue ?? 500));
      await this.#flush(); // the answer goes first (drain), so the first batch is not dropped
    } else if (s !== "granted" && (was === "granted" || wasStored)) {
      this.#mem = [];
      this.#session = { id: "", at: 0 };
      await this.#o.storage.removeItem(SKEY);
      this.#accounts = []; // the list of accounts on this device goes with the stored one
      this.#personalization = false;
      this.#recs = false;
      if (s === "unknown") this.#purposes = unknownPurposes();
      this.#flags = undefined;
      this.#disarm();
      this.#attempt = 0;
      this.#failures = 0;
      await this.#serial(() => this.#queue.clear());
      await this.#o.storage.removeItem(CKEY);
      await this.#o.storage.removeItem(AKEY);
      await this.#o.storage.removeItem(FKEY);
      this.#fid = undefined;
      await this.#o.storage.removeItem(PKEY);
      await this.#o.storage.removeItem(ACKEY);
      // Revoke notice: carries no profile data and is never stored. With recordConsent the
      // withdrawal is DELETE /v1/consent/self (below), which the edge applies for real.
      if (this.#o.recordConsent === false)
        await this.#post([this.#make("consent.revoke", {})]).catch(() => {});
    }
    if (s === "denied") this.#mem = [];
    if (s === "granted" && answer?.personalization !== undefined) await this.#saveExtras();
    if (answer?.personalization === false) this.#flags = undefined;
    // CS-35: one purpose withdrawn while analytics stays granted. With recordConsent the denial is
    // the PUT /v1/consent/self above; without it the edge is told by a consent.revoke notice naming
    // just that purpose. Queued events carry the analytics purpose only: nothing to drop.
    if (record && this.#o.recordConsent === false && s === "granted" && was === "granted") {
      const now = this.consentState();
      const withdrawn = (["advertising", "measurement", "personalization"] as const).filter(
        (p) => held[p] === "granted" && now[p] === "denied",
      );
      if (withdrawn.length)
        await this.#post([this.#make("consent.revoke", { purposes: withdrawn })]).catch(() => {});
    }
    if (this.#pendingConsent) await this.#sendConsent().catch(() => false);
    this.#announceConsent();
  }

  /** `bvr_pz`: the purposes beyond analytics this install holds, as a JSON list (a bare "1" of older releases reads as personalization). */
  async #saveExtras(): Promise<void> {
    if (!this.#personalization && !this.#recs) {
      await this.#o.storage.removeItem(PKEY);
      return;
    }
    const list = [
      "analytics",
      ...(this.#personalization ? ["personalization"] : []),
      ...(this.#recs ? ["recommendations"] : []),
    ];
    await this.#o.storage.setItem(PKEY, JSON.stringify(list));
  }

  /** Tells the `on("consent")` listeners, and reads the profile again for the `on("profile")` ones. */
  #announceConsent(): void {
    this.#emit("consent", this.consentState());
    if (this.#subs.profile.size > 0)
      this.features(["*"]).then(
        (f) => this.#emit("profile", f),
        () => {}, // a failed read is already reported to onError
      );
  }

  /**
   * Writes the waiting answer to the edge. True when nothing is waiting any more (written, or
   * refused for good and reported); false when it must be retried (offline, 408, 429, 5xx). One
   * write at a time; a later call waits for the one running.
   */
  #sendConsent(): Promise<boolean> {
    if (!this.#pendingConsent) return Promise.resolve(true);
    this.#sendingConsent ??= this.#writeConsent().finally(() => {
      this.#sendingConsent = undefined;
    });
    return this.#sendingConsent;
  }

  async #writeConsent(): Promise<boolean> {
    const p = this.#pendingConsent;
    if (!p || this.#halted || this.#destroyed) return true;
    const body = { ...p, purposes: { ...p.purposes } };
    // a granted analytics answer carries the personalization this install already holds
    const carry = p.purposes.analytics === true && body.purposes.personalization === undefined;
    if (!p.withdraw && carry && this.#personalization) body.purposes.personalization = true;
    let res: Response;
    try {
      res = await this.#fetch(
        `${this.#base()}${CONSENT_SELF}?k=${encodeURIComponent(this.#o.propertyKey)}`,
        {
          method: p.withdraw ? "DELETE" : "PUT",
          headers: { "content-type": "application/json", ...this.#visitorHeaders() },
          body: JSON.stringify(selfBody(this.#anon, body)),
        },
        this.#failures,
      );
    } catch (e) {
      this.#log.info("consent write failed, will retry", e);
      return false;
    }
    if (res.ok) {
      if (this.#pendingConsent === p) this.#pendingConsent = undefined;
      return true;
    }
    const err = await toError(res, "consent");
    if (res.status === 421 && err.code === "wrong_region") {
      await this.#halt(err);
      return true;
    }
    const permanent = res.status >= 400 && !err.retryable;
    const max = this.#retry.maxRetries;
    if (!permanent && (max <= 0 || ++this.#consentFailures < max)) {
      this.#log.info(`consent write failed (status ${res.status}), will retry`);
      return false;
    }
    // refused for good (a server-only scope, a visitor token the edge refuses) or out of retries
    this.#consentFailures = 0;
    if (this.#pendingConsent === p) this.#pendingConsent = undefined;
    this.#report("consent", err);
    return true;
  }

  /**
   * Applies the consent stored for the signed-in person (CS-12): reads the visitor's profile
   * document (needs `visitorToken` once the person is known) and takes what it grants and denies.
   * A local denial always wins; a stored denial reaches this device. Nothing is written back.
   * `identify()` and `resume()` call it when the `storedConsent` option is on.
   */
  async syncConsent(): Promise<void> {
    await this.#init;
    if (this.#destroyed || this.#halted) return;
    const subject = this.#anon;
    let res: Response;
    try {
      const path = ROUTES.profile.replace("{subject}", encodeURIComponent(subject));
      const k = encodeURIComponent(this.#o.propertyKey);
      res = await this.#fetch(`${this.#base()}${path}?k=${k}&sections=consent`, {
        headers: this.#visitorHeaders(),
      });
    } catch {
      return; // offline: what was known stays
    }
    if (!res.ok) return;
    const doc = ((await res.json().catch(() => ({}))) as { consent?: StoredConsent }).consent;
    if (!doc || subject !== this.#anon) return; // reset() ran while the document was on its way
    const have = this.consentState();
    const answer: ConsentAnswer = {};
    for (const p of ["analytics", "personalization", "advertising", "measurement"] as const) {
      const stored = storedStatus(doc, p);
      if (stored === "denied" && have[p] !== "denied") answer[p] = false;
      else if (stored === "granted" && have[p] === "unknown") answer[p] = true;
    }
    if (Object.keys(answer).length === 0) return;
    const analytics = answer.analytics;
    await this.#applyConsent(
      analytics === undefined ? this.#status : analytics ? "granted" : "denied",
      answer,
      {},
      false,
    );
  }

  /**
   * Grants or withdraws the personalization purpose (flags, features, recommendations).
   * The same as `setConsent({ personalization: on })`; while analytics consent is not
   * granted it only sets the local switch and writes nothing to the edge.
   *
   * @deprecated BV-DEP-0021: use `setConsent(purposes)` with `personalization` in the list or out of it.
   */
  async setPersonalization(on: boolean): Promise<void> {
    warnDeprecated(
      "BV-DEP-0021",
      "setPersonalization(on)",
      "0.6.0",
      "0.8.0",
      "setConsent(purposes)",
    );
    if (this.#status === "granted")
      return this.#applyConsent("granted", { personalization: on }, {}, true);
    this.#personalization = on;
    this.#purposes.personalization = on ? "granted" : "denied";
    if (!on) this.#flags = undefined;
  }

  /**
   * Records an event. With an event map (`new Bivrotha<MyEvents>(...)`) the name and attributes are
   * checked at compile time. A partial batch is sent `flushIntervalMs` after its first event.
   * Called as `async track(name, attrs?, opts?)`; the generic form is the `BivrothaClient` one.
   */
  async track<K extends keyof E & string>(
    name: K,
    ...rest: Partial<E[K]> extends E[K]
      ? [attrs?: E[K], opts?: TrackOptions]
      : [attrs: E[K], opts?: TrackOptions]
  ): Promise<void> {
    const [attrs, opts] = rest as unknown as [Attrs?, TrackOptions?];
    await this.#track(name, attrs ?? {}, opts);
  }

  /**
   * Records a touch of a declared touch type (MK-53): a `touch` event naming the type and the id of a
   * partner, a code or a creator link. Attribution credits it like a marketing touch for the type's
   * lookback. Throws a TypeError on a bad type or an id over 256 characters.
   */
  async touch(type: string, id: string, input?: TouchInput, opts?: TrackOptions): Promise<void> {
    await this.#track("touch", touchAttrs(type, id, input) as Attrs, opts);
  }

  async #track(
    name: string,
    attrs: Attrs = {},
    to?: TrackOptions & IdentifyOptions,
  ): Promise<void> {
    if (to?.scope !== undefined && to.scope !== "org" && to.scope !== "property")
      throw new RangeError(`${name}: scope is "org" or "property"`);
    await this.#init;
    if (this.#status === "denied" || this.#destroyed || this.#halted) return;
    if (this.#cfg.enabled === false) return; // remote kill switch: not even held
    this.#noteVisit(name, attrs);
    const made = this.#make(name, attrs, to);
    if (!this.#fits(made)) return;
    const max = this.#o.maxQueue ?? 500;
    if (this.#status === "unknown") {
      // the remote rules are fetched only after consent: setConsent applies them to these events
      this.#mem = [...this.#mem, made].slice(-max);
      return;
    }
    const e = this.#admit(made);
    if (!e) return;
    const n = await this.#serial(() => this.#queue.push([e], max));
    // #flush, not flush(): the public one also counts what is pending, one more read of the queue index
    if (n >= this.#batchSize()) await this.#flush();
    else this.#arm();
  }

  /** Keeps the event in the visit when it is an item event and the person allows personalization (RC-67). */
  #noteVisit(name: string, attrs: Attrs): void {
    if (!(this.#personalization || this.#recs)) {
      this.#visit = [];
      return;
    }
    const type = VISIT_TYPES[name];
    if (!type) return;
    const pick = (...keys: string[]) => {
      for (const k of keys) {
        const v = (attrs as Record<string, unknown>)[k];
        if (typeof v === "string" && v !== "") return v.slice(0, 256);
      }
      return undefined;
    };
    const value =
      type === "searched"
        ? pick("query", "q", "search_term")
        : pick("item_id", "itemId", "product_id", "productId");
    if (value === undefined) return;
    const e = type === "searched" ? { type, query: value } : { type, itemId: value };
    this.#visit = [...this.#visit, e].slice(-20);
  }

  /** False (and reported as `too_large`) when the serialized event is over `maxEventBytes`. */
  #fits(e: WireEvent): boolean {
    const max = this.#o.maxEventBytes ?? 12_288;
    const bytes = byteLength(JSON.stringify(e));
    if (bytes <= max) return true;
    this.#report(
      "too_large",
      new Error(`${e.eventName}: ${bytes} bytes is over maxEventBytes (${max})`),
      1,
    );
    return false;
  }

  /**
   * Remote rules, redaction and beforeSend, in the browser SDK's order: kill switches, event
   * lists, sampling, redaction, the purpose the event name needs, then the hook. Null = the event is
   * not sent. The remote `purposes` map says which purpose a name needs (default `analytics`); the
   * event is dropped unless the person granted it, and an event that names an unknown purpose is
   * never sent.
   */
  #admit(e: WireEvent): WireEvent | null {
    const why = rejectReason(
      this.#cfg,
      e.eventName,
      SDK_VERSION,
      this.#anon,
      this.#o.sampleRate ?? 1,
    );
    if (why) {
      this.#log.debug("dropped", e.eventName, why);
      return null;
    }
    const need = eventPurpose(this.#cfg.purposes, e.eventName, globMatch);
    if (!need || !this.#granted(need)) {
      this.#log.debug("dropped", e.eventName, "no_consent");
      return null;
    }
    const ev: WireEvent = { ...e, attributes: redact(e.attributes, this.#cfg.redact) };
    if (!this.#o.beforeSend) return ev;
    let out: WireEvent | null;
    try {
      out = this.#o.beforeSend(ev);
    } catch (err) {
      this.#report("hook", err, 1);
      return null; // a failing hook must not leak an event it meant to scrub
    }
    return out && this.#fits(out) ? out : null;
  }

  /** Records a screen view (attributes.screen, plus the previous screen as attributes.from). */
  async screen(name: string, attrs: Attrs = {}): Promise<void> {
    await this.#init;
    if (!this.feature("screens")) return;
    const from = this.#screen;
    this.#screen = name;
    const extra: Attrs = { ...attrs };
    if (RESOLVED_SCREEN.test(name)) {
      // still sent, so nothing is lost, but marked: a screen per user or per item is unusable in reports
      extra.screen_unresolved = true;
      if (typeof __DEV__ !== "undefined" && __DEV__)
        this.#log.warn(
          `screen "${name}" looks like a resolved path; name the route template instead (for example "/listing/[id]", see routeTemplate())`,
        );
    }
    await this.#track(
      "screen_view",
      from ? { screen: name, from, ...extra } : { screen: name, ...extra },
    );
  }

  /**
   * Ties the install to an account. `traits` are sent as the identify event's attributes, like the
   * browser's; the options may carry the trait operators (EV-74).
   */
  identify(
    ids: { accountId: string },
    traits?: RegisteredTraits,
    options?: IdentifyOptions,
  ): Promise<void>;
  /**
   * @deprecated BV-DEP-0023: the account id as a string; pass `{ accountId }` and the traits.
   */
  identify(accountId: string, options?: IdentifyOptions): Promise<void>;
  async identify(
    who: string | { accountId: string },
    b?: Attrs | IdentifyOptions,
    c?: IdentifyOptions,
  ): Promise<void> {
    let accountId: string;
    let traits: Attrs = {};
    let options: IdentifyOptions | undefined;
    if (typeof who === "string") {
      warnDeprecated(
        "BV-DEP-0023",
        "identify(accountId)",
        "0.6.0",
        "0.8.0",
        "identify({ accountId })",
      );
      accountId = who;
      options = b as IdentifyOptions | undefined;
    } else {
      accountId = who.accountId;
      traits = (b as Attrs | undefined) ?? {};
      options = c;
    }
    if (accountId !== this.#accountId) await this.#deviceAccount(accountId);
    this.#accountId = accountId;
    await this.#track("identify", traits, options);
    if (this.#o.storedConsent) await this.syncConsent();
  }

  /**
   * Sets traits on the person's profile (EV-74). A `null` value removes a trait; the options may
   * carry the trait operators: `traits({ plan: "pro" }, { inc: { app_opens: 1 } })`. A trait is
   * last-write-wins by when the event happened.
   */
  async traits(values: RegisteredTraits, options?: IdentifyOptions): Promise<void> {
    await this.#track("traits", values, options);
  }

  /**
   * Accounts linked to this device; past the cap the device gets a fresh anonymous id (ID-4). The
   * list is stored while consent is granted; otherwise it is kept in memory only, so the cap also
   * holds for the session while the status is unknown or denied.
   */
  async #deviceAccount(id: string): Promise<void> {
    const granted = this.#status === "granted";
    let list: string[] = this.#accounts;
    if (granted) {
      try {
        const raw = await this.#o.storage.getItem(ACKEY);
        const saved = raw === null ? list : JSON.parse(raw);
        list = Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string") : [];
      } catch {
        list = []; // corrupt: start over
      }
    }
    if (list.includes(id)) return;
    const cap = this.#cfg.maxAccountsPerDevice ?? this.#o.maxAccountsPerDevice ?? 3;
    if (cap > 0 && list.length >= cap) {
      this.#anon = uuidv7();
      this.#writeToken = undefined;
      this.#flags = undefined;
      this.#exposed.clear();
      if (granted) await this.#o.storage.setItem(AKEY, this.#anon);
      list = list.slice(list.length - cap + 1); // forget the oldest so the list stays at the cap
    }
    list = [...list, id];
    this.#accounts = list;
    if (granted) await this.#o.storage.setItem(ACKEY, JSON.stringify(list));
  }

  /** Links a previous id (for example the pre-login anonymous id) to the current subject. */
  async alias(previousId: string): Promise<void> {
    await this.#track("alias", { previousId });
  }

  /**
   * Associates the user with a group (company, store, team); later events carry `$group_id`. The
   * traits become the group's traits only when sent from a server SDK; from an app they stay on
   * the event.
   */
  async group(id: string, traits: Attrs = {}, options?: SendOptions): Promise<void> {
    this.#groupId = id;
    await this.#track("group", { ...traits, groupId: id }, options);
  }

  /**
   * Fetches the property's remote SDK config (GET /v1/sdk-config) and applies it: event lists,
   * sampling, redaction, batch size and interval, endpoint. `enabled: false` is the kill switch:
   * the queue is purged and nothing is tracked until a later config re-enables it. Called for you
   * at the first consent grant and on every return to the foreground unless `remoteConfig: false`.
   * A failure is reported to `onError` (kind `config`) and rethrown; the last config stays.
   */
  async refreshConfig(): Promise<RemoteConfig> {
    if (this.#halted) return this.#cfg;
    try {
      const doc = await this.#get(
        `${ROUTES.sdkConfig}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      );
      await this.#applyConfig(parseConfig(doc), true);
    } catch (e) {
      if (e instanceof BivrothaError && e.status === 421 && e.code === "wrong_region") {
        await this.#halt(e);
        return this.#cfg;
      }
      this.#report("config", e);
      throw e;
    }
    return this.#cfg;
  }

  /** Makes a config current; a fresh one is cached (bvr_cfg) while consent is granted. */
  async #applyConfig(next: RemoteConfig, fresh: boolean): Promise<void> {
    this.#cfg = next;
    this.#log.debug("config", next);
    if (fresh) this.#noteVersion(next);
    const granted = this.#status === "granted";
    if (fresh && granted) await this.#o.storage.setItem(CKEY, JSON.stringify(next));
    // kill switch (whole property, or this SDK version): nothing is held either
    if (next.enabled === false || versionKilled(SDK_VERSION, next.disabledSdkVersions)) {
      this.#mem = [];
      this.#disarm();
      if (granted) await this.#serial(() => this.#queue.clear());
    }
  }

  /** One warning or info line per process when this SDK is behind the guidance (DX-56). */
  #noteVersion(cfg: RemoteConfig): void {
    if (this.#o.debug === "silent") return;
    const n = sdkVersionNotice(cfg, sdkStatusOf(cfg, SDK_NAME, SDK_VERSION));
    if (!n) return;
    // not through the level filter: at the default level the one line is still shown
    (this.#o.logger ?? console)[n.level]("[bivrotha]", n.line);
  }

  /**
   * This SDK against the version guidance of the remote config (`sdkVersions`): `ok`,
   * `update_recommended` or `below_min_supported`, with the limits. `ok` until the config has
   * loaded. The SDK itself only logs once and keeps sending.
   */
  sdkStatus(): SdkStatus {
    return sdkStatusOf(this.#cfg, SDK_NAME, SDK_VERSION);
  }

  /** The remote config in force: the last one fetched, or the cached one after a cold start. */
  get config(): RemoteConfig {
    return this.#cfg;
  }

  /** Sets (no argument: clears) the role sent as `context.role` on later events. */
  setRole(role?: string): void {
    this.#role = role || undefined;
  }

  /**
   * Sets (no argument: clears) the groups every later event is about: `groupId` and `groups` (one
   * per kind). A call's own `groupId` / `groups` win, per kind; the context wins over the options.
   * It sends no event and `reset()` keeps it: it describes the app, not the person.
   */
  setGroupContext(ctx?: { groupId?: string; groups?: Record<string, string> }): void {
    this.#groupContext = ctx ? { ...ctx } : {};
  }

  async reset(): Promise<void> {
    // CS-79: the old anonymous id's visitor tokens stop working. Fire and forget: reset never waits
    // on the network, and the token expires on its own if this call is lost.
    const vt = this.#token();
    if (vt && this.#status === "granted") {
      const url = `${this.#base()}${ROUTES.visitorTokensRevoke}`;
      this.#send(`${url}?k=${encodeURIComponent(this.#o.propertyKey)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Bivrotha-Visitor": vt },
        body: JSON.stringify({ subject: this.#anon }),
      }).catch(() => {});
    }
    this.#identity = undefined; // the next person's token is asked for
    this.#visitorToken = undefined;
    this.#tokenDropped = true; // the option's token was the old person's
    this.#accountId = undefined;
    this.#groupId = undefined;
    this.#role = undefined;
    this.#anon = uuidv7();
    this.#writeToken = undefined;
    this.#mem = [];
    this.#flags = undefined;
    this.#exposed.clear();
    this.#session = { id: "", at: 0 };
    this.#sessionSaved = 0;
    this.#campaign = undefined;
    this.#disarm();
    this.#attempt = 0;
    this.#failures = 0;
    // CS-14: the next person starts with nothing. The consent state goes back to unknown (so
    // nothing is sent until setConsent is called again) and what was stored for the old person is
    // removed: queue, anonymous id, first id and the personalization switch. The old id keeps its
    // receipts on the edge and is never read for the new one. The list of accounts on this device
    // stays (the shared-device cap).
    this.#status = "unknown";
    this.#personalization = false;
    this.#recs = false;
    this.#purposes = unknownPurposes();
    this.#pendingConsent = undefined;
    this.#consentFailures = 0;
    this.#fid = undefined;
    await this.#serial(() => this.#queue.clear());
    await this.#o.storage.removeItem(AKEY);
    await this.#o.storage.removeItem(FKEY);
    await this.#o.storage.removeItem(PKEY);
    await this.#o.storage.removeItem(SKEY);
  }

  /**
   * Connectivity input (attachLifecycle feeds it when given a connectivity module). While offline
   * no timer runs and nothing is sent, so no retry is used up; coming back online resets the
   * backoff and flushes at once.
   */
  setOnline(online: boolean): void {
    const was = this.#online;
    this.#online = online;
    if (!online) this.#disarm();
    else if (!was) {
      this.#attempt = 0;
      this.#flushSoon();
    }
  }

  /**
   * Call when the app returns to the foreground (attachLifecycle does): re-reads the remote
   * config unless `remoteConfig: false`, then flushes.
   */
  async resume(): Promise<void> {
    if (this.#o.storedConsent && !this.#destroyed) await this.syncConsent();
    if (this.#status !== "granted" || this.#destroyed) return;
    if (this.#o.remoteConfig !== false && this.#online) await this.refreshConfig().catch(() => {});
    await this.flush();
  }

  /** Stops the flush timer and all sending. Queued events stay on disk for the next client. */
  destroy(): void {
    this.#destroyed = true;
    this.#disarm();
  }

  /** One one-shot timer at most, never an interval: an idle app schedules nothing. */
  #schedule(ms: number): void {
    if (this.#timer !== undefined || this.#destroyed || !this.#online) return;
    // setTimeout takes a signed 32-bit delay; a longer one would fire at once
    this.#timer = setTimeout(
      () => {
        this.#timer = undefined;
        this.#flushSoon();
      },
      Math.min(ms, 2_147_483_647),
    );
  }

  /** Arms the partial-batch timer: flushIntervalMs after the first unsent event. */
  #arm(): void {
    const ms = this.#cfg.batch?.intervalMs ?? this.#o.flushIntervalMs ?? 5000;
    if (ms > 0) this.#schedule(ms);
  }

  #disarm(): void {
    if (this.#timer === undefined) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** A flush nobody awaits (timer, connectivity): a failure is reported, never left unhandled. */
  #flushSoon(): void {
    // an answer still waiting (a withdrawal made offline) goes out whatever the consent status is
    if (this.#pendingConsent) void this.#sendConsent().catch(() => false);
    this.flush().catch((e: unknown) => this.#report("send", e));
  }

  /** Next attempt after exponential backoff with full jitter; `atLeast` is the Retry-After. */
  #backoff(atLeast = 0): void {
    if (this.#once) return;
    this.#attempt++;
    const grown = this.#retry.baseDelayMs * 2 ** (this.#attempt - 1);
    this.#schedule(Math.max(atLeast, Math.random() * Math.min(this.#retry.maxDelayMs, grown)));
  }

  /**
   * Sends the queue, one stored chunk per request; at-least-once, eventId dedupes. A caller during
   * a send waits for it, then sends what was queued since. Nothing is sent while offline
   * (setOnline(false)). An answer whose body says `retryable` (else a 408, 429 or 5xx) is retried with
   * backoff, at least `retryAfter` seconds later; see `retry`.
   */
  async flush(o?: FlushOptions): Promise<{ sent: number; pending: number }> {
    await this.#init;
    const before = this.#sent;
    if (o?.once) this.#once = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = this.#flush();
    if (o?.timeoutMs !== undefined) {
      const expired = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, o.timeoutMs);
      });
      run.catch(() => {});
      try {
        await Promise.race([run, expired]);
      } finally {
        clearTimeout(timer);
      }
    } else await run;
    if (o?.once) {
      // a send still in flight finishes without scheduling a retry; the next flush starts clean
      this.#disarm();
      this.#attempt = 0;
      const open = this.#flushing;
      if (open) {
        void open
          .catch(() => {})
          .finally(() => {
            this.#once = false;
          });
      } else this.#once = false;
    }
    // `sent`: events the edge accepted during this call; `pending`: events still queued on the device
    return { sent: this.#sent - before, pending: await this.#serial(() => this.#queue.size()) };
  }

  /** flush() without waiting for the constructor's consent (setConsent itself runs it). */
  async #flush(): Promise<void> {
    if (this.#status !== "granted" || this.#destroyed || this.#halted) return;
    while (this.#flushing) await this.#flushing;
    this.#disarm();
    this.#flushing = this.#drain().finally(() => {
      this.#flushing = undefined;
    });
    return this.#flushing;
  }

  async #drain(): Promise<void> {
    for (;;) {
      if (this.#status !== "granted" || this.#destroyed || this.#halted || !this.#online) return;
      // the answer reaches the edge before the first batch (CS-27); a retryable failure waits
      if (!(await this.#sendConsent())) return this.#backoff();
      if (this.#status !== "granted" || this.#destroyed || this.#halted) return;
      // after every track() already queued
      const batch: Batch | null = await this.#serial(() => this.#queue.head());
      if (!batch) return;
      // The edge refuses events older than its max age as `max_age`, a permanent 4xx: send the
      // rest, and count these once the batch leaves the queue (a failed send keeps it, and they
      // would be counted again).
      const now = this.#o.now?.() ?? Date.now();
      const aged = batch.events.filter((e) => now - Date.parse(e.occurredAt) <= this.#maxAgeMs);
      const stale = batch.events.length - aged.length;
      // an event queued under a purpose that has been withdrawn since is never sent (DX-50)
      const live = wirePurposes(this.consentState());
      const fresh = aged.filter((e) => (e.purposes ?? []).every((p) => live.includes(p)));
      const done = async (): Promise<void> => {
        await this.#serial(() => this.#queue.drop(batch));
        this.#droppedExpired += stale;
        this.#attempt = 0;
        this.#failures = 0;
      };
      if (fresh.length === 0) {
        await done();
        continue;
      }
      let res: Response;
      try {
        res = await this.#post(fresh);
      } catch (e) {
        // offline or timed out: kept on disk, and not counted toward retry.maxRetries
        this.#log.info("send failed, will retry", e);
        this.#backoff();
        return;
      }
      if (res.ok) {
        this.#sent += fresh.length;
        await done();
        continue;
      }
      let rejected = await toError(res, "batch rejected");
      if (res.status === 421 && rejected.code === "wrong_region") {
        await this.#halt(rejected); // not retried, not repeated: the queue is purged
        return;
      }
      if (needsProof(rejected) && this.#o.visitorTokenProvider) {
        // the property asks for write proof and ours is missing, expired or for another id: a new
        // token, and the same batch once more
        try {
          res = await this.#post(fresh, true);
        } catch (e) {
          this.#log.info("send failed, will retry", e);
          this.#backoff();
          return;
        }
        if (res.ok) {
          this.#sent += fresh.length;
          await done();
          continue;
        }
        rejected = await toError(res, "batch rejected");
      }
      // 429 quota_exceeded (OP-45): the plan's quota is used up until resetsAt; sending sooner cannot
      // work and dropping loses the events, so the batch stays on disk and rests until the reset
      const quota = quotaStopOf(rejected);
      if (quota) {
        this.#log.info("quota used up, resting", quota);
        const until = quota.resetsAt ? Date.parse(quota.resetsAt) - Date.now() : 0;
        const rest = Number.isFinite(until) ? until : 0;
        return this.#backoff(Math.min(MAX_QUOTA_REST_MS, Math.max(MIN_QUOTA_REST_MS, rest)));
      }
      // a refused proof is fixed by the app (a token), not by this batch: it stays queued
      const identityRefused = needsIdentity(rejected) && !!this.#o.identityToken;
      if (res.status >= 400 && !rejected.retryable && !needsProof(rejected) && !identityRefused) {
        // never accepted however often it is sent (the body says so; else a 4xx other than
        // 408/429): dropped, and said so
        this.#report("send", rejected, batch.events.length);
        await done();
        continue;
      }
      this.#failures++;
      if (this.#retry.maxRetries > 0 && this.#failures >= this.#retry.maxRetries) {
        const err = new BivrothaError(
          `batch dropped after ${this.#failures} failed sends: status ${res.status}`,
          res.status,
        );
        this.#report("send", err, batch.events.length);
        await done();
        continue;
      }
      this.#log.info(`send failed (status ${res.status}), will retry`);
      this.#backoff((rejected.retryAfter ?? 0) * 1000);
      return;
    }
  }

  /** Runs queue read-modify-write steps one at a time, so concurrent track() calls never lose events. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(fn, fn);
    this.#chain = run.catch(() => {});
    return run;
  }

  #canPersonalize(): boolean {
    return this.#status === "granted" && this.#personalization;
  }

  /** Whether the person granted `p`; `recommendations` is granted by itself or with personalization. */
  #granted(p: Purpose): boolean {
    const state = this.consentState();
    if (p === "analytics") return state.analytics === "granted";
    if (p === "recommendations")
      return this.#status === "granted" && (this.#recs || this.#personalization);
    if (p === "personalization" || p === "advertising" || p === "measurement")
      return state[p] === "granted";
    return false; // research, security, clean_room, messaging, ai_assist, ai_improvement: a device cannot grant them
  }

  /**
   * Flag decision for `key`, evaluated locally (ruleset v2: ordered rules, typed values, schedule,
   * environment). Bucketed by the account id once identified, so the variant follows the person
   * across devices (FLG-3), or by the first id the install saw with `bucket_by: first_seen_id`
   * (AJ-68). Fails closed to `fallback` without personalization consent, except for a flag whose
   * purpose is `necessary` (AJ-67).
   */
  async decision(key: string, opts: FlagOpts = {}): Promise<Decision> {
    return (await this.#evaluate(key, opts, opts.exposure !== false)).decision;
  }

  /**
   * Records the exposure of `key` now (AJ-71): the person has just been shown the variant. Pair it
   * with `variant(key, { exposure: false })` read earlier. Re-evaluates locally and sends one
   * `$exposure` when the decision is a random assignment, once per flag, variant and subject for
   * this install's session, with the consent checks of `variant()`. Resolves true when it was sent.
   */
  async exposed(key: string, opts: Omit<FlagOpts, "exposure"> = {}): Promise<boolean> {
    // the decision was counted when the variant was read: showing it is not a second evaluation
    return (await this.#evaluate(key, opts, true, false)).sent;
  }

  async #evaluate(
    key: string,
    opts: FlagOpts,
    expose: boolean,
    count = true,
  ): Promise<{ decision: Decision; sent: boolean }> {
    const fallback = opts.fallback ?? "control";
    const none = { decision: { variant: fallback, value: fallback, exposure: false }, sent: false };
    await this.#init;
    if (!this.feature("flags")) return none;
    let flags: Record<string, Flag>;
    try {
      flags = await this.#loadFlags();
    } catch (e) {
      this.#report("flags", e);
      return none; // a flag read must never crash the app
    }
    const out = this.#decideFlag(flags[key], key, opts, expose, count);
    if (!out) return none;
    if (out.exposure) await this.#track("$exposure", out.exposure);
    return { decision: out.d, sent: out.exposure !== undefined };
  }

  /**
   * The decision for one flag, or null when it cannot be served to this install. `exposure` is the
   * `$exposure` payload when `expose` is set and a random assignment is due one: once per flag,
   * variant and subject.
   */
  #decideFlag(
    flag: Flag | undefined,
    key: string,
    opts: FlagOpts,
    expose: boolean,
    count = true,
  ): { d: Decision; exposure?: Record<string, unknown> } | null {
    if (!flag) return null;
    // A `necessary` flag is operational: it needs no personalization consent (AJ-67). With no id
    // only its fixed-variant rules and the kill switch decide; no id is created or stored for it.
    const necessary = flag.purpose === "necessary";
    const personalization = this.#canPersonalize();
    if (!necessary && !personalization) return null;
    const held = this.#status === "granted" ? this.#anon : undefined;
    const subject = opts.bucketId ?? this.#accountId ?? held;
    const d = evaluateWith(flag, {
      subject,
      personalization,
      segments: opts.segments,
      traits: opts.traits,
      preferences: opts.preferences,
      bucket_id: opts.bucketId ?? this.#fid,
      environment: this.#env,
      now: Date.now(),
    });
    if (count) this.#countUsage(key, d.variant);
    const by = flag.bucket_by ?? "subject";
    const bucketId = by === "subject" ? subject : opts.bucketId || this.#fid || subject;
    const seen = `${key}\u0000${d.variant}\u0000${bucketId}\u0000${flag.epoch ?? 0}`;
    // a necessary flag's exposure still needs analytics consent (the SDK's consent status)
    let exposure: Record<string, unknown> | undefined;
    if (expose && d.exposure && subject && this.#status === "granted" && !this.#exposed.has(seen)) {
      this.#exposed.add(seen);
      exposure = {
        flag: key,
        variant: d.variant,
        ...(d.rule_id !== undefined && { rule_id: d.rule_id }),
        ...(by.startsWith("group:") &&
          !!bucketId && {
            group_kind: by.slice(6),
            group_id: bucketId,
          }),
      };
    }
    return exposure ? { d, exposure } : { d };
  }

  /**
   * `variant()` without waiting (DX-25): from the rule set already in memory (`bootstrap.flags`
   * or an earlier read), else from the variants the server decided, else `fallback` (default
   * "control"), which is also what it returns without personalization consent. Starts loading the
   * rule set when none is held; read again after `flagsReady()`.
   */
  flagSync<K extends FlagKey>(
    key: K,
    opts?: Omit<FlagOpts, "fallback"> & { fallback?: FlagVariant<K> },
  ): FlagVariant<K>;
  flagSync(key: string, opts: FlagOpts = {}): string {
    const fallback = opts.fallback ?? "control";
    if (this.#destroyed || !this.feature("flags")) return fallback;
    if (!this.#flagsNow) {
      if (this.#canPersonalize()) this.#loadFlags().catch((e: unknown) => this.#report("flags", e));
      return (this.#canPersonalize() ? this.#bootVariants?.[key] : undefined) ?? fallback;
    }
    const out = this.#decideFlag(this.#flagsNow[key], key, opts, opts.exposure !== false);
    if (!out) return fallback;
    if (out.exposure)
      this.#track("$exposure", out.exposure).catch((e: unknown) => this.#report("send", e));
    return out.d.variant;
  }

  /** True once a rule set is held in memory, so `flagSync` answers from it. */
  flagsReady(): boolean {
    return this.#flagsNow !== undefined;
  }

  /** Variant key for `key`; see decision(). Key and variant are checked against `Register["flags"]`. */
  flag<K extends FlagKey>(
    key: K,
    opts?: Omit<FlagOpts, "fallback"> & { fallback?: FlagVariant<K> },
  ): Promise<FlagVariant<K>>;
  async flag(key: string, opts: FlagOpts = {}): Promise<string> {
    return (await this.decision(key, opts)).variant;
  }

  /**
   * @deprecated BV-DEP-0017: use `flag(key, opts)`.
   */
  variant<K extends FlagKey>(
    key: K,
    opts?: Omit<FlagOpts, "fallback"> & { fallback?: FlagVariant<K> },
  ): Promise<FlagVariant<K>>;
  async variant(key: string, opts: FlagOpts = {}): Promise<string> {
    warnDeprecated("BV-DEP-0017", "variant", "0.6.0", "0.8.0", "flag");
    return this.flag(key, opts);
  }

  /**
   * @deprecated BV-DEP-0018: use `flagValue(key, fallback, opts)`.
   */
  value<K extends DeclaredFlagKey>(
    key: K,
    fallback: FlagValue<K>,
    opts?: Omit<FlagOpts, "fallback">,
  ): Promise<FlagValue<K>>;
  value<T>(key: UndeclaredFlagKey, fallback: T, opts?: Omit<FlagOpts, "fallback">): Promise<T>;
  async value<T>(key: string, fallback: T, opts: Omit<FlagOpts, "fallback"> = {}): Promise<T> {
    warnDeprecated("BV-DEP-0018", "value", "0.6.0", "0.8.0", "flagValue");
    return this.flagValue(key, fallback, opts);
  }

  /**
   * Typed value (FLG-5): `fallback` without consent, for an unknown flag or another type. With
   * `Register["flags"]` the key is checked and the value type comes from the flag.
   */
  flagValue<K extends DeclaredFlagKey>(
    key: K,
    fallback: FlagValue<K>,
    opts?: Omit<FlagOpts, "fallback">,
  ): Promise<FlagValue<K>>;
  flagValue<T>(key: UndeclaredFlagKey, fallback: T, opts?: Omit<FlagOpts, "fallback">): Promise<T>;
  async flagValue<T>(key: string, fallback: T, opts: Omit<FlagOpts, "fallback"> = {}): Promise<T> {
    const miss = "\u0000miss";
    const d = await this.decision(key, { ...opts, fallback: miss });
    const v = d.variant === miss ? undefined : d.value;
    if (v === undefined || v === null) return fallback;
    if (fallback === null || fallback === undefined) return v as T;
    const same = Array.isArray(fallback) ? Array.isArray(v) : typeof v === typeof fallback;
    return same ? (v as T) : fallback;
  }

  /** Counts one served decision; the first count of a minute starts the timer that sends them. */
  #countUsage(key: string, variant: string): void {
    if (this.#status !== "granted") return;
    const k = `${key}\u0000${variant}`;
    this.#usage.set(k, (this.#usage.get(k) ?? 0) + 1);
    this.#usageTimer ??= setTimeout(() => void this.flushFlagUsage(), FLAGS_USAGE_FLUSH_MS);
  }

  /**
   * Sends the counted flag decisions now (AJ-75): per flag and variant, no person, at most
   * FLAGS_USAGE_MAX_ROWS rows a request, and only while analytics is granted. Runs at most once a
   * minute on its own; a failed send drops that batch.
   */
  async flushFlagUsage(): Promise<void> {
    if (this.#usageTimer) clearTimeout(this.#usageTimer);
    this.#usageTimer = undefined;
    const rows = [...this.#usage].map(([k, n]) => {
      const [key = "", variant = ""] = k.split("\u0000");
      return { key, variant, n };
    });
    this.#usage.clear();
    if (this.#status !== "granted") return;
    for (let i = 0; i < rows.length; i += FLAGS_USAGE_MAX_ROWS) {
      try {
        await this.#fetch(
          `${this.#base()}${ROUTES.flagsUsage}?k=${encodeURIComponent(this.#o.propertyKey)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json", ...this.#visitorHeaders() },
            body: JSON.stringify({ counts: rows.slice(i, i + FLAGS_USAGE_MAX_ROWS) }),
          },
        );
      } catch (e) {
        this.#report("flags", e);
      }
    }
  }

  /** The variant of every flag in the held document that can be served to this install; no exposure, no usage count. */
  #variants(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, flag] of Object.entries(this.#flagsNow ?? {})) {
      const r = this.#decideFlag(flag, key, { exposure: false }, false, false);
      if (r) out[key] = r.d.variant;
    }
    return out;
  }

  /** Re-reads the flag document on the next flag() call. */
  refreshFlags(): void {
    this.#flags = undefined;
  }

  #loadFlags(): Promise<Record<string, Flag>> {
    this.#flags ??= this.#get(`${ROUTES.flags}?k=${encodeURIComponent(this.#o.propertyKey)}`)
      .then((j) => {
        const doc = j as { environment?: string; flags?: Flag[] };
        this.#env = doc.environment;
        this.#flagsNow = Object.fromEntries((doc.flags ?? []).map((f) => [f.key, f]));
        if (this.#subs.flags.size > 0) this.#emit("flags", this.#variants());
        return this.#flagsNow;
      })
      .catch((e: unknown) => {
        this.#flags = undefined;
        throw e;
      });
    return this.#flags;
  }

  /** Profile features matching any glob (e.g. "affinity:*"); {} without personalization consent. */
  async features(
    patterns: string[],
    opts: {
      /** Edge deadline in ms (20..3000): past it the map is empty and `onMeta` gets `fallback: "deadline"`. */
      timeoutMs?: number;
      /** Called with `fallback` and `serverTiming` of the answer; the map itself stays a plain map. */
      onMeta?: (meta: ReadMeta) => void;
    } = {},
  ): Promise<Record<string, number>> {
    checkTimeoutMs(opts.timeoutMs);
    if (!this.#canPersonalize()) return {};
    // Edge filters by repeated `keys` (exact or glob); the local match below is a safety net.
    const q = [
      `k=${encodeURIComponent(this.#o.propertyKey)}`,
      "purpose=personalization",
      ...patterns.map((p) => `keys=${encodeURIComponent(p)}`),
    ].join("&");
    let j: { features?: { key: string; value?: number }[] };
    const meta: ReadMeta = {};
    const path = `/v1/profiles/${encodeURIComponent(this.subjectId())}/features?${q}`;
    try {
      j = (await this.#get(path + timeoutQuery(opts.timeoutMs), opts.timeoutMs, meta)) as typeof j;
    } catch (e) {
      this.#report("features", e);
      throw e;
    }
    const out: Record<string, number> = {};
    // protojson omits zero-valued doubles
    for (const f of j.features ?? [])
      if (patterns.some((p) => globMatch(p, f.key))) out[f.key] = f.value ?? 0;
    opts.onMeta?.(meta);
    return out;
  }

  /**
   * The one recommend body (docs/recommendations.md). Without consent nothing is sent and the result
   * is empty; with consent but no personalization the subject is left out, so the edge answers
   * non-personally (trending, then popular).
   */
  async recommendations(q: RecommendRequest = {}): Promise<Recommendations> {
    const { timeoutMs, throwOnError, ...rest } = q;
    const wait = timeoutMs ?? this.#o.recommendTimeoutMs ?? RECOMMEND_TIMEOUT_MS;
    if (!Number.isInteger(wait) || wait < 20 || wait > 60_000)
      throw new RangeError("timeoutMs must be an integer from 20 to 60000");
    const strict = throwOnError ?? this.#o.throwOnError === true;
    await this.#init;
    if (this.#status !== "granted") {
      return { fallback: "no_consent", personalized: false, items: [] };
    }
    if (!this.feature("recommendations")) {
      return { fallback: "feature_disabled", personalized: false, items: [] };
    }
    const body: Record<string, unknown> = { ...rest };
    // a cursor continues its list: the person is the one it was issued for
    if ((this.#personalization || this.#recs) && !rest.cursor) body.subject = this.subjectId();
    // RC-67: the events of this visit rank for_you, new_for_you and a re-rank with no wait for the
    // profile; a context of the caller's own replaces them
    if (this.#personalization || this.#recs) {
      if (body.context === undefined && this.#visit.length > 0)
        body.context = { events: this.#visit.map((e) => ({ ...e })) };
    } else this.#visit = [];
    for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
    // the edge answers 50 ms before the app gives up, so a slow engine still gives the non-personal list
    const edgeMs = wait - 50 >= 20 ? Math.min(wait - 50, 5000) : undefined;
    let j: Omit<Recommendations, "items"> & { items?: (RawItem & Record<string, unknown>)[] };
    const mark = { "x-bivrotha-client": `react-native/${SDK_VERSION}` };
    const url = `${this.#base()}${ROUTES.recommend}?k=${encodeURIComponent(this.#o.propertyKey)}`;
    // no subject without a deadline: the answer is the same for everyone, so a GET the edge and the OS
    // may cache (RC-78); with timeoutMs it is a POST (timeoutMs rides in the body)
    const query =
      body.subject === undefined && timeoutMs === undefined ? recommendQuery(body) : undefined;
    if (query === undefined && edgeMs !== undefined) body.timeoutMs = edgeMs;
    let serverTiming: ReadMeta["serverTiming"];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // One attempt, no retry. The race also ends a fetch that ignores its abort signal.
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new BivrothaError(`recommend: no answer within ${wait} ms`, 0, "timeout")),
          wait,
        );
      });
      const call = async (): Promise<typeof j> => {
        const abortAt = Math.max(wait - 50, 1);
        const res = await (query === undefined
          ? this.#fetch(
              url,
              {
                method: "POST",
                headers: { "content-type": "application/json", ...mark },
                body: JSON.stringify(body),
              },
              0,
              abortAt,
            )
          : this.#fetch(
              query ? `${url}&${query}` : url,
              { method: "GET", headers: mark },
              0,
              abortAt,
            ));
        if (!res.ok) return await failed(res, "recommend");
        serverTiming = readMeta(res).serverTiming;
        return (await res.json()) as typeof j;
      };
      const attempt = call();
      attempt.catch(() => {});
      j = await Promise.race([attempt, expired]);
    } catch (e) {
      this.#report("recommend", e);
      // 400, 401, 403, 404, 413 and 421 are mistakes in the integration: always thrown
      const status = e instanceof BivrothaError ? e.status : 0;
      const outage = status === 0 || status === 408 || status === 429 || status >= 500;
      if (strict || !outage) throw e;
      const fallbackCode = status === 0 ? "network_error" : `http_${status}`;
      const code = e instanceof BivrothaError && e.code ? e.code : fallbackCode;
      return { items: [], fallback: "unavailable", personalized: false, error: { status, code } };
    } finally {
      clearTimeout(timer);
    }
    const out = toRecommendations(j);
    if (serverTiming) out.serverTiming = serverTiming;
    return out;
  }

  /**
   * Pages through one ranked list (RC-50): sends `q` with `paging: true`, then each page's
   * `nextCursor` (with `limit` and `fields`), and yields every page until the last. `limit` (1 to
   * 100) is the page size, so a list reaches up to 1000 items.
   */
  async *recommendationPages(
    q: Omit<RecommendRequest, "paging" | "cursor"> = {},
  ): AsyncGenerator<Recommendations, void, undefined> {
    let page = await this.recommendations({ ...q, paging: true });
    yield page;
    while (page.nextCursor) {
      const next: RecommendRequest = { cursor: page.nextCursor };
      if (q.limit !== undefined) next.limit = q.limit;
      if (q.fields !== undefined) next.fields = q.fields;
      page = await this.recommendations(next);
      yield page;
    }
  }

  /**
   * Several rails in one call (RC-48, POST /v1/recommend/batch): one to ten `requests`, one lookup.
   * `results` has one entry per rail, in order: the rail's answer, or `{ error, message, fields }`
   * when that rail alone was refused, so one bad rail does not fail the screen. Without consent
   * nothing is sent and every rail is empty; with consent but no personalization the subject is
   * left out and the rails answer non-personally.
   */
  async recommendBatch(q: RecommendBatchRequest): Promise<RecommendBatchResponse> {
    await this.#init;
    const none = (fallback: string): RecommendBatchResponse => ({
      personalized: false,
      results: q.requests.map(() => ({ fallback, personalized: false, items: [] })),
    });
    if (this.#status !== "granted") return none("no_consent");
    if (!this.feature("recommendations")) return none("feature_disabled");
    const body: Record<string, unknown> = { ...q };
    if (this.#personalization) body.subject = this.subjectId();
    for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
    let j: { personalized?: boolean; results?: Record<string, unknown>[] };
    try {
      const res = await this.#fetch(
        `${this.#base()}${ROUTES.recommendBatch}?k=${encodeURIComponent(this.#o.propertyKey)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-bivrotha-client": `react-native/${SDK_VERSION}`,
          },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) return await failed(res, "recommend");
      j = (await res.json()) as typeof j;
    } catch (e) {
      this.#report("recommend", e);
      throw e;
    }
    return {
      personalized: j.personalized === true,
      results: (j.results ?? []).map((r) =>
        "error" in r ? (r as unknown as RecommendBatchError) : toRecommendations(r as never),
      ),
    };
  }

  /**
   * What users like this one went on to do (POST /v1/lookalike, docs/lookalikes.md): aggregates
   * over >= 50 similar past users, never ids. Nothing is attached for you: pass `subject` and the
   * consent state yourself; without them it is an anonymous, context-only query. An app holds a
   * publishable key: a known account (accountId) needs the visitor token (setVisitorToken), else the
   * edge answers 403 `server_only` (BivrothaError).
   */
  async lookalike(
    context?: Record<string, unknown>,
    o: {
      subject?: { anonymousId?: string; accountId?: string } | null;
      consent?: { purposes: string[] } | null;
      /** `site` (default), `network` or `auto` (site first, network when the site has too little support). */
      scope?: "site" | "network" | "auto";
      outcomes?: string[];
      explain?: boolean;
      /** Edge deadline in ms (20..3000): past it the answer is `{status: "deadline", fallback: "deadline"}`. */
      timeoutMs?: number;
    } = {},
  ): Promise<LookalikeResponse & ReadMeta> {
    const { timeoutMs, ...rest } = o;
    checkTimeoutMs(timeoutMs);
    return this.#postJson<LookalikeResponse & ReadMeta>(
      ROUTES.lookalike,
      { ...rest, context },
      "lookalike",
      timeoutMs,
    );
  }

  /** Similarity to a seed (segment, audience, list, `best_customers`): `{ status, score, percentile }`. Seeds with an exclude group (RC-102) also answer `similarity` and `excludeSimilarity`; the score is their difference. */
  async lookalikeScore(
    seed: string,
    o: {
      subject?: { anonymousId?: string; accountId?: string } | null;
      context?: Record<string, unknown> | null;
      /** Also answer `explain` (the closest dimensions) and `explainValues`. */
      explain?: boolean;
    } = {},
  ): Promise<LookalikeScoreResponse> {
    if (!seed) throw new Error("lookalikeScore: seed is required");
    return this.#postJson<LookalikeScoreResponse>(
      ROUTES.lookalikeScore,
      { seed, ...o },
      "lookalikeScore",
    );
  }

  async #postJson<T>(
    route: string,
    fields: Record<string, unknown>,
    what: string,
    timeoutMs?: number,
  ): Promise<T> {
    const body = Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null));
    const k = encodeURIComponent(this.#o.propertyKey);
    const res = await this.#fetch(
      `${this.#base()}${route}?k=${k}${timeoutQuery(timeoutMs)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...this.#visitorHeaders() },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );
    if (!res.ok) return failed(res, what);
    return { ...((await res.json()) as Record<string, unknown>), ...readMeta(res) } as T;
  }

  /**
   * "Not interested" (RC-68): records `recommendation_dismissed`. The item (scope `item`, default) or
   * its brand (scope `brand`) goes to the person's `not_interested` / `hidden_brands` list and is not
   * recommended again; it needs no consent. Remove the card from your own UI.
   */
  async dismissRecommendation(p: RecommendationDismissedProps): Promise<void> {
    await this.#track("recommendation_dismissed", { ...p });
  }

  /**
   * Feedback on generated suggestions (MK-93): a draft, a price or a reply your app wrote for the
   * user. Send `shown` when it is displayed, one of `accepted`, `edited` or `rejected` for what they
   * did, and `converted` when it led to an outcome, all with the same `suggestionId`. Send what
   * changed (`fields`, `editDistance`), never the text.
   *
   * @since unreleased
   */
  get suggestions() {
    const send = (event: string) => async (p: SuggestionProps) => {
      await this.#track(event, suggestionAttrs(p) as Attrs);
    };
    return {
      shown: send("suggestion_shown"),
      accepted: send("suggestion_accepted"),
      edited: send("suggestion_edited") as (p: SuggestionEditedProps) => Promise<void>,
      rejected: send("suggestion_rejected") as (p: SuggestionRejectedProps) => Promise<void>,
      converted: send("suggestion_converted") as (p: SuggestionConvertedProps) => Promise<void>,
    };
  }

  /** Re-ranks candidate item ids for this user (`candidateIds` mode); [] without personalization (or the `recommendations` purpose). */
  async recommend(o: {
    candidateIds?: string[];
    limit?: number;
    surface?: string;
    seenIds?: string[];
  }): Promise<RecItem[]> {
    if (!this.#granted("recommendations")) return [];
    return (
      await this.recommendations({
        limit: o.limit ?? 6,
        ...(o.candidateIds ? { candidateIds: o.candidateIds } : {}),
        ...(o.surface ? { surface: o.surface } : {}),
        ...(o.seenIds ? { seenIds: o.seenIds } : {}),
      })
    ).items;
  }

  /**
   * The user's profile document (GET /v1/profiles/{subject}); only granted purposes, never
   * identifiers. Null without personalization consent. `afterEvent` (an event id) makes the read wait
   * up to `waitMs` (0..2000, default 500) until that event is processed, so a screen can show what
   * the user just did; the answer carries `consistent` (PF-7).
   */
  async profile(
    o: {
      /** Sections to return; `computed.meta` adds `computedMeta` (the type, window and first and last event of each computed trait). */
      include?: string[];
      keys?: string[];
      /** `"display"`: one sentence per value (`reasonText`) and no evidence, safe to show to the person (MK-98). */
      explain?: boolean | "display";
      /** With `explain: "display"`: the language of `reasonText` (BCP 47; en, es, fr, de, it, pt, nl, ja; default en). */
      locale?: string;
      /** With `explain: true`: also `reasonText` and `reasonKind` on each explained value, in this locale (PF-103). */
      explainLocale?: string;
      /** With the interests section: drop network interests whose newest signal is older than this bucket (PF-36). */
      networkRecency?: "7d" | "30d" | "90d";
      /**
       * Read one installed set of computed traits (MK-92), for example `"listing_priors"`: the
       * `computed` section and only the traits named `<set>_*`.
       * @since unreleased
       */
      set?: string;
      /** "merged" (default), or "property": only what this property's own events built. */
      scope?: "merged" | "property";
      /** Edge deadline in ms (20..3000): past it the answer is `{known: false, fallback: "deadline"}`. */
      timeoutMs?: number;
      /** Wait up to waitMs (0..2000, default 500) until this event is processed (PF-7). */
      afterEvent?: string;
      waitMs?: number;
      /** Read each trait as one property holds it: "self", or a property id (EV-76). */
      property?: string;
      /** Which interests to list: "buy" (default), "sell", "source" or "all". */
      interestContext?: "buy" | "sell" | "source" | "all";
      /** 0..1: leave out every value held below this confidence now, after decay (PF-121). */
      minConfidence?: number;
    } = {},
  ): Promise<(Profile & ReadMeta) | null> {
    checkTimeoutMs(o.timeoutMs);
    if (!this.#canPersonalize()) return null;
    if (o.scope !== undefined && o.scope !== "merged" && o.scope !== "property")
      throw new RangeError('profile: scope is "merged" or "property"');
    if (
      o.interestContext !== undefined &&
      !["buy", "sell", "source", "all"].includes(o.interestContext)
    )
      throw new RangeError('profile: interestContext is "buy", "sell", "source" or "all"');
    const q = [`k=${encodeURIComponent(this.#o.propertyKey)}`, "purpose=personalization"];
    if (o.interestContext) q.push(`interestContext=${o.interestContext}`);
    if (o.minConfidence !== undefined) {
      if (!(o.minConfidence >= 0 && o.minConfidence <= 1))
        throw new RangeError("profile: minConfidence is a number 0..1");
      q.push(`minConfidence=${o.minConfidence}`);
    }
    if (o.include?.length) q.push(`include=${encodeURIComponent(o.include.join(","))}`);
    if (o.keys?.length) q.push(`keys=${encodeURIComponent(o.keys.join(","))}`);
    if (o.explain) q.push(`explain=${o.explain === "display" ? "display" : "1"}`);
    if (o.locale) q.push(`locale=${encodeURIComponent(o.locale)}`);
    if (o.explainLocale) q.push(`explainLocale=${encodeURIComponent(o.explainLocale)}`);
    if (o.networkRecency) {
      if (!["7d", "30d", "90d"].includes(o.networkRecency))
        throw new RangeError('profile: networkRecency is "7d", "30d" or "90d"');
      q.push(`networkRecency=${o.networkRecency}`);
    }
    if (o.set !== undefined) {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(o.set))
        throw new RangeError("profile: set is a set name such as listing_priors");
      q.push(`set=${o.set}`);
    }
    if (o.scope) q.push(`scope=${o.scope}`);
    if (o.afterEvent) {
      q.push(`afterEvent=${encodeURIComponent(o.afterEvent)}`);
      if (o.waitMs !== undefined) {
        if (!Number.isInteger(o.waitMs) || o.waitMs < 0 || o.waitMs > 2000)
          throw new RangeError("profile: waitMs is an integer 0..2000");
        q.push(`waitMs=${o.waitMs}`);
      }
    }
    if (o.property !== undefined) {
      if (typeof o.property !== "string" || !o.property.trim() || /\s/.test(o.property))
        throw new RangeError('profile: property is "self" or a property id');
      q.push(`property=${encodeURIComponent(o.property)}`);
    }
    const meta: ReadMeta = {};
    const path = `/v1/profiles/${encodeURIComponent(this.subjectId())}?${q.join("&")}`;
    const doc = (await this.#get(path + timeoutQuery(o.timeoutMs), o.timeoutMs, meta)) as Profile;
    // at the deadline the edge answers {profile: null, fallback: "deadline"}: an unknown person, marked
    return (meta.fallback ? { known: false, ...meta } : { ...doc, ...meta }) as Profile & ReadMeta;
  }

  /**
   * The aspects worth asking this user next, ranked by what the answer would add to the profile
   * (PF-119). Null without personalization consent; `consent: "missing"` answers no questions.
   * Write the answer with `preferences.set({ [key]: value })`: the key is an aspect a person can
   * state, so the answer is stored as one stated record (PF-71).
   */
  async nextQuestions(
    o: {
      domain?: string | string[];
      set?: string;
      exclude?: string[];
      limit?: number;
      timeoutMs?: number;
    } = {},
  ): Promise<(NextQuestions & ReadMeta) | null> {
    checkTimeoutMs(o.timeoutMs);
    if (!this.#canPersonalize()) return null;
    const q = [`k=${encodeURIComponent(this.#o.propertyKey)}`, "purpose=personalization"];
    const list = (name: string, v: string | string[], max: number) => {
      const a = Array.isArray(v) ? v : [v];
      if (a.length > max || a.some((x) => !x || x.includes(",")))
        throw new RangeError(`nextQuestions: ${name} takes 1..${max} names, no comma`);
      q.push(`${name}=${encodeURIComponent(a.join(","))}`);
    };
    if (o.domain !== undefined) list("domain", o.domain, 50);
    if (o.set !== undefined) q.push(`set=${encodeURIComponent(o.set)}`);
    if (o.exclude?.length) list("exclude", o.exclude, 100);
    if (o.limit !== undefined) {
      if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > 20)
        throw new RangeError("nextQuestions: limit is an integer 1..20");
      q.push(`limit=${o.limit}`);
    }
    const meta: ReadMeta = {};
    const path = `${ROUTES.profileNextQuestions.replace("{subject}", encodeURIComponent(this.subjectId()))}?${q.join("&")}`;
    const doc = (await this.#get(
      path + timeoutQuery(o.timeoutMs),
      o.timeoutMs,
      meta,
    )) as NextQuestions;
    return { ...doc, ...meta };
  }

  /**
   * The user's stated preferences. A person can always see, set and clear what they told us, so
   * only analytics consent (a stable id) is needed, not personalization. `set` with null clears
   * one key. Null before consent.
   *
   * A key is a name or an aspect key (`domain.field`) the person can state (PF-71): `brand` and
   * `commerce.favorite_brands` are one entry, stored under the short name, and every entry of a read
   * carries its `aspect`. `get({ keys })` reads only those entries, by either name.
   */
  readonly preferences = {
    get: async (o: { keys?: string[] } = {}): Promise<Preferences | null> => {
      const q =
        o.keys === undefined ? "" : `&keys=${encodeURIComponent(preferenceKeysParam(o.keys))}`;
      return this.#prefs("GET", undefined, q);
    },
    set: (values: Record<string, unknown>): Promise<Preferences | null> =>
      this.#prefs("PUT", { values }),
    /**
     * Clears what the person told us (`stated`, the default), or `source`: `inferred`, `network`,
     * `all`, or a list such as `inferred,network`. `aspect: "<key>"` removes one entry of the
     * `aspects` preference, back to "let the data decide" (PF-122).
     */
    clear: (o: { source?: string; aspect?: string } = {}): Promise<PreferencesCleared | null> =>
      this.#prefs<PreferencesCleared>(
        "DELETE",
        undefined,
        o.aspect
          ? `&aspect=${encodeURIComponent(o.aspect)}`
          : o.source
            ? `&source=${encodeURIComponent(o.source)}`
            : "",
      ),
    /**
     * Adds entries to a list preference without sending the whole list (PF-73). An entry may carry
     * its own `weight`, `expiresAt` and `note`; `ttlDays` is how long a `hidden_items` entry
     * without `expiresAt` lasts (default 90). A list past its cap loses its oldest entries and the
     * answer's `warnings` says so.
     */
    add: (
      key: string,
      entries: PreferenceEntry | PreferenceEntry[],
      o: { ttlDays?: number } = {},
    ) =>
      this.#prefs("PATCH", {
        add: {
          [key]: (Array.isArray(entries) ? entries : [entries]).map((e) =>
            typeof e === "string"
              ? e
              : {
                  ...e,
                  ...(e.expiresAt instanceof Date ? { expiresAt: e.expiresAt.toISOString() } : {}),
                  ...(e.addedAt instanceof Date ? { addedAt: e.addedAt.toISOString() } : {}),
                },
          ),
        },
        ...(o.ttlDays ? { ttlDays: o.ttlDays } : {}),
      }) as Promise<PreferenceWrite | null>,
    /** Removes values from a list preference. */
    remove: (key: string, values: string | string[]) =>
      this.#prefs("PATCH", {
        remove: { [key]: Array.isArray(values) ? values : [values] },
      }) as Promise<PreferenceWrite | null>,
    /** Hides items: recommendations never show them to this user (`hidden_items`). */
    hide: (ids: string | string[], o: { ttlDays?: number } = {}) =>
      this.preferences.add("hidden_items", ids, o),
    /** Recommendations never show items of these owners (sellers, authors; `hidden_owners`, up to 5,000). */
    hideOwner: (owners: string | string[]) => this.preferences.add("hidden_owners", owners),
    /**
     * Follows owners, brands or categories (`followed_owners`, `followed_brands`, `followed_categories`,
     * up to 5,000 each): `from_followed` and a recommend rule with `preference` read them with consent.
     */
    follow: (kind: FollowKind, ids: string | string[]) =>
      this.preferences.add(followKey(kind), ids),
    /** Stops following: removes the values from the list `follow` wrote. */
    unfollow: (kind: FollowKind, ids: string | string[]) =>
      this.preferences.remove(followKey(kind), ids),
    /** A page of the hide list, newest first; `cursor` is the previous page's `nextCursor`. */
    hiddenItems: (o: { cursor?: string; limit?: number } = {}) =>
      this.#prefs(
        "GET",
        undefined,
        (o.cursor ? `&cursor=${encodeURIComponent(o.cursor)}` : "") +
          (o.limit ? `&limit=${o.limit}` : ""),
        "/hidden-items",
      ) as Promise<HiddenItemsPage | null>,
  };

  /**
   * The person's wearers (PF-20): named sub-profiles with their own sizes. Like preferences they
   * need only analytics consent (a stable id). `list` is [] and `set`/`remove` resolve null before
   * consent.
   */
  readonly wearers = {
    list: async (): Promise<Wearer[]> =>
      ((await this.#wearer("GET")) as { wearers?: Wearer[] } | null)?.wearers ?? [],
    set: (id: string, wearer: WearerInput) => this.#wearer("PUT", id, wearer),
    remove: (id: string) => this.#wearer("DELETE", id),
  };

  async #wearer(
    method: string,
    id?: string,
    body?: WearerInput,
  ): Promise<Record<string, unknown> | null> {
    if (this.#status !== "granted") return null;
    const path =
      ROUTES.profileWearers.replace("{subject}", encodeURIComponent(this.subjectId())) +
      (id ? `/${encodeURIComponent(id)}` : "");
    const res = await this.#fetch(
      `${this.#base()}${path}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      body
        ? {
            method,
            headers: { "content-type": "application/json", ...this.#visitorHeaders() },
            body: JSON.stringify(body),
          }
        : { method, headers: this.#visitorHeaders() },
    );
    if (!res.ok) throw new Error(`wearers: status ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  /**
   * The person's saved searches (MK-43): standing queries that alert them to new and back-in-stock
   * items. Like preferences they need only analytics consent (a stable id); the alerts need consent
   * for recommendations or personalization. `list` is [] and `save`/`remove` resolve null before consent.
   */
  readonly searches = {
    list: async (): Promise<SavedSearch[]> =>
      ((await this.#search("GET")) as { queries?: SavedSearch[] } | null)?.queries ?? [],
    save: (id: string, search: SavedSearchInput) => this.#search("PUT", id, search),
    remove: (id: string) => this.#search("DELETE", id),
  };

  async #search(
    method: string,
    id?: string,
    body?: SavedSearchInput,
  ): Promise<Record<string, unknown> | null> {
    if (this.#status !== "granted") return null;
    const path =
      "/v1/profiles/{subject}/standing-queries".replace(
        "{subject}",
        encodeURIComponent(this.subjectId()),
      ) + (id ? `/${encodeURIComponent(id)}` : "");
    const res = await this.#fetch(
      `${this.#base()}${path}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      body
        ? {
            method,
            headers: { "content-type": "application/json", ...this.#visitorHeaders() },
            body: JSON.stringify(body),
          }
        : { method, headers: this.#visitorHeaders() },
    );
    if (!res.ok) throw new Error(`searches: status ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  /**
   * Native in-app channel: journey messages sent to "in_app" wait here for the app to show them.
   * Sending already required the journey's consent purpose, so reading needs only consent (a
   * stable id). `list` is newest first; `markRead` returns how many changed.
   */
  readonly messages = {
    list: async (o: { limit?: number } = {}): Promise<InAppMessage[]> => {
      await this.#init;
      if (this.#status !== "granted" || !this.feature("messages")) return [];
      const lim = o.limit ? `&limit=${o.limit}` : "";
      const j = (await this.#get(
        `${this.#msgPath()}?k=${encodeURIComponent(this.#o.propertyKey)}${lim}`,
      )) as { messages?: InAppMessage[] };
      return j.messages ?? [];
    },
    markRead: async (ids: string[]): Promise<number> => {
      await this.#init;
      if (this.#status !== "granted" || ids.length === 0 || !this.feature("messages")) return 0;
      const res = await this.#fetch(
        `${this.#base()}${this.#msgPath()}/read?k=${encodeURIComponent(this.#o.propertyKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...this.#visitorHeaders() },
          body: JSON.stringify({ ids: ids.slice(0, 100) }),
        },
      );
      if (!res.ok) return failed(res, "messages");
      return ((await res.json()) as { read?: number }).read ?? 0;
    },
    /** Unread messages, for a badge; 0 without consent. */
    count: async (): Promise<number> => {
      await this.#init;
      if (this.#status !== "granted" || !this.feature("messages")) return 0;
      const j = (await this.#get(
        `${this.#msgPath()}/count?k=${encodeURIComponent(this.#o.propertyKey)}`,
      )) as { unread?: number };
      return j.unread ?? 0;
    },
    /**
     * Records `shown` (stays unread), `clicked` or `dismissed` (both read it); each is counted once per
     * message and reaches the journey's stats. Returns how many changed.
     */
    track: async (ids: string[], outcome: "shown" | "clicked" | "dismissed"): Promise<number> => {
      await this.#init;
      if (this.#status !== "granted" || ids.length === 0 || !this.feature("messages")) return 0;
      const res = await this.#fetch(
        `${this.#base()}${this.#msgPath()}/read?k=${encodeURIComponent(this.#o.propertyKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...this.#visitorHeaders() },
          body: JSON.stringify({ ids: ids.slice(0, 100), outcome }),
        },
      );
      if (!res.ok) return failed(res, "messages");
      return ((await res.json()) as { read?: number }).read ?? 0;
    },
  };

  /**
   * Sets whether email, SMS or push may still be used to message this app user (POST
   * /v1/subscriptions, IN-21). It lands on every id of the person; messaging destinations skip a
   * channel that is not subscribed. No grant is needed: stopping messages is always allowed.
   */
  async setSubscription(
    channel: "email" | "sms" | "push",
    state: "subscribed" | "unsubscribed",
    reason?: string,
  ): Promise<{ channel: string; state: string }> {
    await this.#init;
    const res = await this.#fetch(
      `${this.#base()}${SUBSCRIPTIONS_ROUTE}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...this.#visitorHeaders() },
        body: JSON.stringify({
          subject: this.subjectId(),
          channel,
          state,
          ...(reason ? { reason } : {}),
        }),
      },
    );
    if (!res.ok) throw new Error(`subscriptions: status ${res.status}`);
    return (await res.json()) as { channel: string; state: string };
  }

  #msgPath(): string {
    return ROUTES.messages.replace("{subject}", encodeURIComponent(this.subjectId()));
  }

  async #prefs<T = Preferences>(
    method: string,
    body?: unknown,
    query = "",
    suffix = "",
  ): Promise<T | null> {
    if (this.#status !== "granted") return null;
    const path = `/v1/profiles/${encodeURIComponent(this.subjectId())}/preferences${suffix}`;
    const res = await this.#fetch(
      `${this.#base()}${path}?k=${encodeURIComponent(this.#o.propertyKey)}${query}`,
      body
        ? {
            method,
            headers: { "content-type": "application/json", ...this.#visitorHeaders() },
            body: JSON.stringify(body),
          }
        : { method, headers: this.#visitorHeaders() },
    );
    if (!res.ok) return failed(res, "preferences");
    return (await res.json()) as T;
  }

  /**
   * Sets the visitor token your server minted for `anonymousId` (POST /v1/visitor-tokens). The edge
   * refuses profile, preference and feature calls from a public key without one.
   */
  setVisitorToken(token: string | undefined): void {
    this.#visitorToken = token;
  }

  /** The visitor token in force: the one set, else the option (until reset() drops it). */
  #token(): string | undefined {
    return this.#visitorToken ?? (this.#tokenDropped ? undefined : this.#o.visitorToken);
  }

  #visitorHeaders(): Record<string, string> {
    const t = this.#token();
    return {
      ...(t ? { "X-Bivrotha-Visitor": t } : {}),
      ...(this.#identity ? { "X-Bivrotha-Identity": this.#identity } : {}),
    };
  }

  /** The identity header (IN-71): asks identityToken for the person's token now; a failure sends none. */
  async #identityHeader(): Promise<Record<string, string>> {
    const provider = this.#o.identityToken;
    if (!provider) return {};
    try {
      this.#identity = (await provider()) || undefined;
    } catch (e) {
      this.#identity = undefined;
      this.#report("identityToken", e);
    }
    return this.#identity ? { "X-Bivrotha-Identity": this.#identity } : {};
  }

  /** The id the edge knows this user by: the account id once identified, else the anonymous id. */
  subjectId(): string {
    return this.#accountId ?? this.#anon;
  }

  async #get(path: string, timeoutMs?: number, meta?: ReadMeta): Promise<unknown> {
    const res = await this.#fetch(
      `${this.#base()}${path}`,
      { headers: this.#visitorHeaders() },
      0,
      timeoutMs,
    );
    if (!res.ok) return failed(res, path.split("?")[0] ?? path);
    if (meta) Object.assign(meta, readMeta(res));
    return res.json();
  }

  /**
   * `sentAt` is the device clock now, stamped here when the batch leaves and never when an event
   * was queued: the edge moves each event's occurredAt by (its clock - sentAt), so an event held
   * offline for a week keeps its time and a wrong device clock is corrected.
   */
  async #post(events: WireEvent[], renew = false): Promise<Response> {
    const sentAt = new Date(this.#o.now?.() ?? Date.now()).toISOString();
    return this.#fetch(
      `${this.#base()}${ROUTES.batch}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(await this.#writeProof(renew)),
          ...(await this.#identityHeader()),
        },
        // the fields every event of the batch share go once in `defaults`, with one sentAt (EV-20)
        body: JSON.stringify(toWireBatch(events, sentAt)),
      },
      this.#failures,
    );
  }

  /**
   * The write-proof header (EV-23): the token visitorTokenProvider returned for this anonymous id
   * (asked for when there is none, when it has expired and when `renew`), else the static
   * visitor token, else nothing.
   */
  async #writeProof(renew: boolean): Promise<Record<string, string>> {
    const provider = this.#o.visitorTokenProvider;
    if (provider && (renew || !this.#writeToken || tokenExpired(this.#writeToken))) {
      try {
        this.#writeToken = (await provider(this.#anon)) || undefined;
      } catch (e) {
        this.#writeToken = undefined;
        this.#report("visitorTokenProvider", e);
      }
    }
    const t =
      (provider ? this.#writeToken : undefined) ?? this.#visitorToken ?? this.#o.visitorToken;
    return t ? { "X-Bivrotha-Visitor": t } : {};
  }

  /**
   * Every request goes through here. A visitor token the edge calls expired or revoked is
   * replaced once through onVisitorTokenExpired and the call retried.
   */
  async #fetch(
    url: string,
    init: RequestInit = {},
    attempt = 0,
    timeoutMs?: number,
  ): Promise<Response> {
    const tokens = this.#appTokens;
    if (!tokens || isAppTokenRoute(url)) return this.#fetchVisitor(url, init, attempt, timeoutMs);
    const sent = await this.#withAppToken(init, await tokens.token());
    const res = await this.#fetchVisitor(url, sent, attempt, timeoutMs);
    if (!(await this.#appTokenRefused(res))) return res;
    tokens.drop(); // refused: expired, or issued for another app; ask for a new one, once
    const fresh = await tokens.token();
    return fresh
      ? this.#fetchVisitor(url, await this.#withAppToken(init, fresh), attempt, timeoutMs)
      : res;
  }

  #withAppToken(init: RequestInit, token: string | undefined): RequestInit {
    if (!token) return init;
    return {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        [APP_TOKEN_HEADER]: token,
      },
    };
  }

  /** True when the edge refused the call for its app token (401 app_token_required, 403 app_token_invalid). */
  async #appTokenRefused(res: Response): Promise<boolean> {
    if (res.status !== 401 && res.status !== 403) return false;
    const code = await res
      .clone()
      .json()
      .then(
        (b: { error?: string }) => b.error,
        () => undefined,
      );
    return code === "app_token_required" || code === "app_token_invalid";
  }

  /** A request with the visitor token handling: one that the edge calls expired is replaced once. */
  async #fetchVisitor(
    url: string,
    init: RequestInit = {},
    attempt = 0,
    timeoutMs?: number,
  ): Promise<Response> {
    const res = await this.#send(url, init, attempt, timeoutMs);
    const headers = init.headers as Record<string, string> | undefined;
    const old = headers?.["X-Bivrotha-Visitor"];
    if (res.status !== 403 || !old || !this.#o.onVisitorTokenExpired) return res;
    const code = await res
      .clone()
      .json()
      .then(
        (b: { error?: string }) => b.error,
        () => undefined,
      );
    if (code !== "visitor_token_invalid" && code !== "visitor_token_revoked") return res;
    let fresh: string | undefined;
    try {
      fresh = await this.#o.onVisitorTokenExpired();
    } catch (e) {
      this.#report("visitorToken", e);
    }
    if (!fresh || fresh === old) return res;
    this.#visitorToken = fresh;
    return this.#send(
      url,
      { ...init, headers: { ...headers, "X-Bivrotha-Visitor": fresh } },
      attempt,
      timeoutMs,
    );
  }

  /**
   * One request: aborted after requestTimeoutMs, stamped with a request id (`X-Request-Id`) and
   * reported to onRequest / onResponse. `attempt` is 0 for a first try.
   */
  async #send(
    url: string,
    init: RequestInit = {},
    attempt = 0,
    timeoutMs?: number,
  ): Promise<Response> {
    const ctl = new AbortController();
    // a call with its own `timeoutMs` is aborted 50 ms after it (the edge answers its deadline fallback inside that)
    const t = setTimeout(
      () => ctl.abort(),
      timeoutMs === undefined ? (this.#o.requestTimeoutMs ?? 10_000) : timeoutMs + 50,
    );
    let id: string;
    try {
      id = (this.#o.requestId ?? uuidv7)();
    } catch {
      id = uuidv7();
    }
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
      "X-Request-Id": id,
      ...(this.#appId ? { [APP_HEADER]: this.#appId } : {}),
      ...(this.#o.test ? { "x-bivrotha-test": "1" } : {}),
    };
    const method = init.method ?? "GET";
    let path = url;
    try {
      path = new URL(url).pathname;
    } catch {
      // a relative endpoint: the url is the path
    }
    const info: RequestInfo = {
      op: opOf(path),
      method,
      url,
      path,
      attempt,
      requestId: id,
      client: "edge",
      ...(typeof init.body === "string" ? { bytes: byteLength(init.body) } : {}),
    };
    this.#hook(this.#o.onRequest, info);
    const t0 = Date.now();
    const answer = (status: number, requestId: string, error?: unknown): ResponseInfo => ({
      ...info,
      requestId,
      status,
      durationMs: Date.now() - t0,
      ok: status >= 200 && status < 300,
      // only the batch is retried by the client itself
      willRetry:
        info.op === "batch" &&
        (status === 0 || status === 408 || status === 429 || status >= 500) &&
        (this.#retry.maxRetries <= 0 || attempt + 1 < this.#retry.maxRetries),
      ...(error === undefined ? {} : { error }),
    });
    try {
      const res = await (this.#o.fetch ?? fetch)(url, { ...init, headers, signal: ctl.signal });
      sentIds.set(res, id);
      this.#hook(this.#o.onResponse, answer(res.status, res.headers?.get?.("x-request-id") || id));
      return res;
    } catch (e) {
      if (e && typeof e === "object") Object.assign(e, { requestId: id });
      this.#hook(this.#o.onResponse, answer(0, id, e));
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  #hook<T>(f: ((r: T) => void) | undefined, r: T): void {
    try {
      f?.(r);
    } catch (e) {
      this.#report("hook", e);
    }
  }

  /**
   * The session id events carry: the host app's own when `sessionId` is given, else a new one after
   * the property's timeout (remote config) or `sessionTimeoutMs` without an event.
   */
  #sessionId(now: number): string {
    if (this.#o.sessionId) return this.#o.sessionId();
    if (now - this.#session.at > this.#sessionTimeout()) {
      // a link opened at launch sets the campaign before the first session exists: keep it for that one
      if (this.#session.id) this.#campaign = undefined;
      this.#session = { id: uuidv7(now), at: now };
      this.#sessionSaved = 0;
    }
    this.#session.at = now;
    if (this.#status === "granted" && now - this.#sessionSaved >= 60_000) {
      this.#sessionSaved = now;
      this.#o.storage.setItem(SKEY, JSON.stringify(this.#session)).catch(() => {});
    }
    return this.#session.id;
  }

  #sessionTimeout(): number {
    return this.#cfg.sessionTimeoutSeconds
      ? this.#cfg.sessionTimeoutSeconds * 1000
      : (this.#o.sessionTimeoutMs ?? 30 * 60_000);
  }

  /** On grant: the stored session carries on when its last event is within the timeout. */
  async #restoreSession(): Promise<void> {
    if (this.#o.sessionId || this.#session.id) return;
    try {
      const raw = await this.#o.storage.getItem(SKEY);
      const v = raw ? (JSON.parse(raw) as { id?: unknown; at?: unknown }) : undefined;
      const now = this.#o.now?.() ?? Date.now();
      if (
        v &&
        typeof v.id === "string" &&
        typeof v.at === "number" &&
        v.at <= now &&
        now - v.at < this.#sessionTimeout()
      ) {
        this.#session = { id: v.id, at: v.at };
        this.#sessionSaved = v.at;
      }
    } catch {
      // corrupt: a new session starts
    }
  }

  /** The id the next event carries: the host app's own, else the current session's (empty before the first event). */
  sessionId(): string {
    return this.#o.sessionId ? this.#o.sessionId() : this.#session.id;
  }

  /** The connection type events carry as `context.network.type` (NetInfo's `type`, mapped). */
  setNetworkType(type: string | null | undefined): void {
    this.#networkType = networkTypeOf(type);
  }

  /**
   * The campaign of a deep link or install referrer (the utm_* of `attributionFromUrl`), sent as
   * `context.campaign` on the events of the session. A later link replaces it.
   */
  setCampaign(attrs: Attrs): void {
    const field = (k: string) =>
      typeof attrs[k] === "string" ? String(attrs[k]).slice(0, 128) : "";
    const c: NonNullable<WireEvent["context"]["campaign"]> = {};
    const map = {
      source: "utm_source",
      medium: "utm_medium",
      name: "utm_campaign",
      term: "utm_term",
      content: "utm_content",
    } as const;
    for (const [to, from] of Object.entries(map) as [keyof typeof map, string][]) {
      const v = field(from);
      if (v) c[to] = v;
    }
    if (Object.keys(c).length) this.#campaign = c;
  }

  #make(eventName: string, attributes: Attrs, to?: TrackOptions & IdentifyOptions): WireEvent {
    const pin = to?.schemaVersion ?? this.#o.schemaVersions?.[eventName];
    const now = this.#o.now?.() ?? Date.now();
    // context is a closed proto message on the edge: unknown keys reject the whole event
    const context: WireEvent["context"] = {};
    if (this.#o.locale) context.locale = this.#o.locale;
    // a runtime without Intl (some Hermes builds) just sends no timezone
    let tz: string | undefined;
    if (typeof Intl !== "undefined") tz = Intl.DateTimeFormat?.().resolvedOptions?.().timeZone;
    if (tz) context.timezone = tz;
    Object.assign(context, hostContext(this.#o.host));
    if (to?.surface) context.surface = to.surface;
    if (this.#networkType) context.network = { type: this.#networkType };
    // the revoke notice carries no profile data: no session, no group
    const extra: Attrs = {};
    if (eventName !== "consent.revoke") {
      // an explicit `$session_id` attribute (an older caller's) still names the session
      const sid = typeof attributes.$session_id === "string" ? attributes.$session_id : undefined;
      context.sessionId = sid ?? this.#sessionId(now);
      if (!("$session_id" in attributes)) extra.$session_id = context.sessionId;
      if (this.#screen) context.screen = { name: this.#screen };
      if (this.#campaign) context.campaign = this.#campaign;
      const role = to?.role ?? this.#role ?? this.#o.role;
      if (role) context.role = role;
      if (to?.forSelf !== undefined) context.forSelf = to.forSelf;
      if (to?.recipient) context.recipient = to.recipient;
      if (to?.wearer) context.wearer = to.wearer;
      if (this.#groupId !== undefined && !("$group_id" in attributes))
        extra.$group_id = this.#groupId;
    }
    const traceparent = eventTraceparent(this.#o);
    // per call, then setGroupContext, then the option
    const groupId = to?.groupId ?? this.#groupContext.groupId ?? this.#o.groupId;
    const groups = { ...this.#o.groups, ...this.#groupContext.groups, ...to?.groups };
    return {
      eventId: uuidv7(now),
      eventName,
      ...(pin !== undefined && Number.isInteger(pin) && pin > 0 ? { schemaVersion: pin } : {}),
      ...(to?.dedupeKey ? { dedupeKey: to.dedupeKey } : {}),
      occurredAt: new Date(now).toISOString(),
      subject: this.#accountId
        ? { propertyIdScoped: this.#anon, accountId: this.#accountId }
        : { propertyIdScoped: this.#anon },
      // the edge rejects events without a purpose; events only leave after analytics consent.
      // Analytics always, plus each other purpose granted so far (CS-27).
      purposes: wirePurposes(this.consentState()),
      context,
      ...(groupId ? { groupId } : {}),
      ...(Object.keys(groups).length ? { groups } : {}),
      attributes: { ...attributes, ...extra },
      ...(to?.setOnce ? { $setOnce: to.setOnce } : {}),
      ...(to?.inc ? { $inc: to.inc } : {}),
      ...(to?.append ? { $append: to.append } : {}),
      ...(to?.remove ? { $remove: to.remove } : {}),
      ...(to?.unset ? { $unset: to.unset } : {}),
      ...(to?.scope === "property" ? { scope: "property" as const } : {}),
      provenance: { sdk: SDK_NAME, sdkVersion: SDK_VERSION },
      ...(traceparent ? { traceparent } : {}),
      // the revoke notice carries no actor
      ...(eventName !== "consent.revoke" && (to?.actor ?? this.#o.actor)
        ? { actor: to?.actor ?? this.#o.actor }
        : {}),
    };
  }
}

/** `Platform.OS` and friends as the typed context (`surface`, `app`, `os`, `device`). */
function hostContext(h: HostInfo | undefined): Partial<WireEvent["context"]> {
  if (!h) return {};
  const out: Partial<WireEvent["context"]> = {
    surface: "app",
  };
  const app = {
    ...(h.appName ? { name: h.appName } : {}),
    ...(h.appVersion ? { version: h.appVersion } : {}),
    ...(h.appBuild ? { build: h.appBuild } : {}),
    ...(h.appNamespace ? { namespace: h.appNamespace } : {}),
    ...(h.installSource ? { installSource: h.installSource } : {}),
  };
  if (Object.keys(app).length) out.app = app;
  const osName = h.os === "ios" ? "iOS" : h.os === "android" ? "Android" : h.os;
  out.os = { name: osName, ...(h.osVersion ? { version: h.osVersion } : {}) };
  out.device = {
    ...(h.deviceModel ? { model: h.deviceModel } : {}),
    type: h.isTablet ? "tablet" : "mobile",
  };
  return out;
}

/** NetInfo's connection `type` as `context.network.type`; undefined for not known yet. */
function networkTypeOf(t: string | null | undefined): NetworkType | undefined {
  switch (t) {
    case "wifi":
    case "cellular":
    case "ethernet":
      return t;
    case "none":
      return "offline";
    case undefined:
    case null:
    case "unknown":
      return undefined;
    default:
      return "other";
  }
}

export type { AppAttestation, AppAttestor } from "./app-token.js";
export type { FirstPartyRedeemed } from "./first-party.js";
export { createFirstPartyHandoff, FIRST_PARTY_PARAM } from "./first-party.js";
export * from "./group.js";
export type { UseRecommendations } from "./hooks.js";
export { RecommendationFeed, useRecommendations } from "./hooks.js";
export type {
  AppStateLike,
  BackgroundClientLike,
  BackgroundFlushResult,
  ClientLike,
  LinkingLike,
  LinkRedeemer,
  NetInfoLike,
} from "./lifecycle.js";
export {
  attachLifecycle,
  attributionFromUrl,
  backgroundFlush,
  pushOpened,
  pushReceived,
  routeTemplate,
  routeTracker,
  screenTracker,
  segmentScreenTracker,
  setPushToken,
} from "./lifecycle.js";
export { PROFILE_LIMIT_RULE, profileLimitsOf } from "./profile-limits.js";
export {
  type DisputeInput,
  type DisputeKind,
  disputeClosedAttrs,
  disputeOpenedAttrs,
  RETURN_EVENTS,
  RETURN_REASONS,
  type ReturnedLine,
  type ReturnOutcome,
  type ReturnReason,
  type ReturnRequestedInput,
  type ReturnResolvedInput,
  returnRequestedAttrs,
  returnResolvedAttrs,
} from "./returns.js";
export type { RiskFlagAction, RiskFlagInput } from "./risk-flag.js";
export { RISK_FLAG_EVENTS, riskFlagAttrs } from "./risk-flag.js";
export type { RemoteConfig } from "./rules.js";
export {
  globMatch,
  parseConfig,
  redact,
  rejectReason,
  type SdkStatus,
  type SdkVersionGuidance,
  unit,
  versionKilled,
} from "./rules.js";
export type { KeyValueLike, SqlDatabaseLike, Storage } from "./storage.js";
export { mmkvStorage, sqliteStorage } from "./storage.js";
export { TOUCH_ID_MAX, type TouchInput, touchAttrs } from "./touch.js";

/** One aspect worth asking the user next (PF-119). */
export interface NextQuestion {
  key: string;
  domain: string;
  label: string;
  type: string;
  /** The allowed answers of an enum aspect; null for the other types. */
  values: string[] | null;
  /** What the answer would add to the profile; larger asks first. */
  score: number;
  /** The aspects the answer would help fill in, strongest first (at most 5). */
  unlocks: string[];
  reason: "unknown" | "low_confidence";
}

/** What `nextQuestions` returns. */
export interface NextQuestions {
  subject: string;
  known: boolean;
  consent: "stored" | "assumed" | "missing";
  questions: NextQuestion[];
}
