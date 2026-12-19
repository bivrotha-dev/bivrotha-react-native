import { ROUTES } from "./routes.gen";

// Zero-dependency mobile client. React Native supplies fetch; persistence is any
// AsyncStorage-shaped object (pass @react-native-async-storage/async-storage or similar).
// App lifecycle, screens, deep links and push tokens live in ./lifecycle (pass RN modules in).
export type ConsentStatus = "granted" | "denied" | "unknown";
export type Attrs = Record<string, unknown>;
/** Event name to its attributes, e.g. generated from the tracking plan. */
export type EventMap = Record<string, Attrs>;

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
/** The attributes argument of `track`: required when the event has a required field. */
export type TrackArgs<A> = Partial<A> extends A ? [attrs?: A] : [attrs: A];

export interface Storage {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
}

export interface Options {
  propertyKey: string;
  /**
   * Visitor token (PRO-6) your server minted for this app's anonymous id (POST /v1/visitor-tokens);
   * sent as X-Bivrotha-Visitor on profile, preference and feature reads. See setVisitorToken().
   */
  visitorToken?: string;
  endpoint?: string;
  storage: Storage;
  batchSize?: number;
  maxQueue?: number;
  locale?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /**
   * Shared-device protection (ID-4): at most this many accounts are linked to one anonymous id.
   * An account beyond the cap gets a fresh anonymous id first. 0 = no cap. Default 3; a remote
   * `maxAccountsPerDevice` in GET /v1/sdk-config wins.
   */
  maxAccountsPerDevice?: number;
}

/** GET ${ROUTES.sdkConfig}. `enabled: false` is the kill switch. */
export interface RemoteConfig {
  enabled?: boolean;
  maxAccountsPerDevice?: number;
  [k: string]: unknown;
}

export interface WireEvent {
  eventId: string;
  eventName: string;
  schemaVersion: number;
  occurredAt: string;
  subject: { propertyIdScoped: string; accountId?: string };
  purposes: string[];
  context: { locale?: string; timezone?: string };
  attributes: Attrs;
  provenance: { sdk: string; sdkVersion: string };
}

export type FlagValueType = "string" | "boolean" | "number" | "json";
export interface Variant {
  key: string;
  weight: number;
  /** Typed payload; absent = the variant key. */
  value?: unknown;
}
export interface Condition {
  /** `audience`, `environment`, `subject` or `trait.<name>` */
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
}
export interface Decision {
  variant: string;
  value: unknown;
  /** True only for a random assignment: one `$exposure` event is due. */
  exposure: boolean;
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
}

export interface FlagOpts {
  segments?: string[];
  /** Person attributes for `trait.<name>` rule conditions. */
  traits?: Record<string, unknown>;
  fallback?: string;
}
export interface RecItem {
  id: string;
  score: number;
  /** "Because you viewed X": `code` (trending, similar, ...), `text`, anchor `itemId`. */
  reason?: { code?: string; text?: string; itemId?: string };
  /** Provenance of the reason: first_party, profile_interests or catalog. */
  source?: "first_party" | "profile_interests" | "catalog";
  asOf?: string;
  /** Catalog fields as returned (title, url, image, price, currency, ...), when any. */
  fields?: Record<string, unknown>;
}

/** The one recommend body (docs/recommendations.md). Every field is optional. */
export interface RecommendRequest {
  slot?: string;
  catalog?: string;
  strategy?: string;
  itemId?: string;
  segmentId?: string;
  candidateIds?: string[];
  /** Re-rank with attributes: brand, size, category, price (number or {amount, currency}) and any other attribute. */
  candidates?: Array<{
    id: string;
    brand?: string;
    size?: string | number;
    category?: string;
    price?: number | { amount: number; currency?: string };
    currency?: string;
    [attr: string]: unknown;
  }>;
  seenIds?: string[];
  /** Sent as-is: see docs/recommendations.md section 6. */
  filters?: Record<string, unknown>;
  rules?: Record<string, unknown>;
  limit?: number;
  purpose?: string;
  fields?: string[];
}

/** The recommend response. Send `recId` with recommendation_shown / clicked / converted. */
export interface Recommendations {
  recId?: string;
  strategy?: string;
  fallback?: string;
  items: RecItem[];
  /** Candidates the edge left out, and why (re-rank mode). */
  removed?: RemovedItem[];
}

/** A candidate the edge left out of a recommendation. */
export interface RemovedItem {
  id: string;
  reason: "seen" | "viewed" | "purchased" | "hidden" | "excluded" | "filtered" | (string & {});
}

type RawItem = { id?: string; itemId?: string; score?: number; reason?: RecItem["reason"] };

export function toRecItem(raw: RawItem & Record<string, unknown>): RecItem | null {
  const { id, itemId, score, reason, ...rest } = raw;
  const key = id ?? itemId;
  if (typeof key !== "string") return null;
  const out: RecItem = { id: key, score: score ?? 0 }; // protojson omits zero doubles
  if (reason) out.reason = reason;
  if (Object.keys(rest).length) out.fields = rest;
  return out;
}

export const SDK_VERSION = "0.4.0";
const QKEY = "bvr_q";
const AKEY = "bvr_aid";
const PKEY = "bvr_pz";
const ACKEY = "bvr_acc";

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
      return !missing;
    case "not_exists":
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
  const decide = (variant: string, exposure: boolean): Decision => ({
    variant,
    value: variantValue(flag, variant),
    exposure,
  });
  const def = decide(flag.default_variant, false);
  const total = flag.variants.reduce((s, v) => s + v.weight, 0);
  const subject = ctx.subject;
  if (!ctx.personalization || !flag.enabled || total === 0 || !subject) return def;
  const envs = flag.environments ?? [];
  if (envs.length && !(ctx.environment && envs.includes(ctx.environment))) return def;
  if (ctx.now !== undefined) {
    const start = flag.start_at ? Date.parse(flag.start_at) : Number.NaN;
    const end = flag.end_at ? Date.parse(flag.end_at) : Number.NaN;
    if (ctx.now < start || ctx.now >= end) return def; // NaN compares false: no bound
  }
  const split = (pct: number): Decision => {
    if (bucket("rollout", flag.key, subject) * 100 >= Math.min(100, Math.max(0, pct))) return def;
    let at = bucket("variant", flag.key, subject) * total;
    for (const v of flag.variants) {
      if (at < v.weight) return decide(v.key, true);
      at -= v.weight;
    }
    return def;
  };
  for (const r of flag.rules ?? []) {
    if ((r.conditions ?? []).every((c) => matches(c, ctx)))
      return r.variant !== undefined ? decide(r.variant, false) : split(r.rollout_pct ?? 100);
  }
  if (flag.audience && !(ctx.segments ?? []).includes(flag.audience)) return def;
  return split(flag.rollout_pct ?? 100);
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

/** 'interest.*' style glob: '*' matches any run of characters. */
export function globMatch(pattern: string, s: string): boolean {
  const re = pattern
    .split("*")
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${re}$`).test(s);
}

/**
 * Consent starts "unknown": events wait in memory only, nothing touches disk or network.
 * "denied" drops events; "granted" persists the queue to storage and sends batches.
 * Pass the ATT / Play consent result straight to setConsent.
 * Flags, profile features and recommendations additionally need the personalization
 * purpose (setPersonalization(true)); without it they fail closed with no network call.
 */
/** A non-2xx edge answer. `code` is the body's `error` (server_only, visitor_token_invalid, network_not_enabled, ...). */
export class BivrothaError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "BivrothaError";
  }
}

async function failed(res: Response, what: string): Promise<never> {
  const body = await res.json().catch(() => undefined);
  const code = (body as { error?: unknown } | undefined)?.error;
  throw new BivrothaError(
    `${what}: status ${res.status}`,
    res.status,
    typeof code === "string" ? code : undefined,
    body,
  );
}

export class Bivrotha {
  #o: Options;
  #endpoint: string;
  #status: ConsentStatus = "unknown";
  #personalization = false;
  #mem: WireEvent[] = [];
  #anon = uuidv7();
  #accountId: string | undefined;
  #visitorToken: string | undefined;
  #screen: string | undefined;
  #flushing: Promise<void> | undefined;
  #chain: Promise<unknown> = Promise.resolve();
  #flags: Promise<Record<string, Flag>> | undefined;
  #env: string | undefined;
  #exposed = new Set<string>();
  #groupId: string | undefined;
  #cfg: RemoteConfig = {};

  constructor(o: Options) {
    this.#o = o;
    this.#endpoint = (o.endpoint ?? "https://edge.bivrotha.com").replace(/\/$/, "");
  }

  get consent(): ConsentStatus {
    return this.#status;
  }

  get personalization(): boolean {
    return this.#personalization;
  }

  /** The pseudonymous id events are scoped to (stable once consent is granted). */
  get anonymousId(): string {
    return this.#anon;
  }

  async setConsent(s: ConsentStatus): Promise<void> {
    const was = this.#status;
    this.#status = s;
    if (s === "granted" && was !== "granted") {
      const saved = await this.#o.storage.getItem(AKEY);
      if (saved) this.#anon = saved;
      else await this.#o.storage.setItem(AKEY, this.#anon);
      this.#personalization ||= (await this.#o.storage.getItem(PKEY)) === "1";
      const pending = this.#mem;
      this.#mem = [];
      await this.#serial(async () => this.#save([...(await this.#load()), ...pending]));
      await this.flush();
    } else if (s !== "granted" && was === "granted") {
      this.#mem = [];
      this.#personalization = false;
      this.#flags = undefined;
      await this.#o.storage.removeItem(QKEY);
      await this.#o.storage.removeItem(AKEY);
      await this.#o.storage.removeItem(PKEY);
      await this.#o.storage.removeItem(ACKEY);
      // revoke notice carries no profile data and is never stored
      await this.#post([this.#make("consent.revoke", {})]).catch(() => {});
    }
    if (s === "denied") this.#mem = [];
  }

  /** Grants or withdraws the personalization purpose (flags, features, recommendations). */
  async setPersonalization(on: boolean): Promise<void> {
    this.#personalization = on;
    if (!on) this.#flags = undefined;
    if (this.#status === "granted") {
      if (on) await this.#o.storage.setItem(PKEY, "1");
      else await this.#o.storage.removeItem(PKEY);
    }
  }

  /** Typed by `Register["events"]` when the app declares it; any name and attributes otherwise. */
  track<K extends keyof RegisteredEvents & string>(
    name: K,
    ...args: TrackArgs<RegisteredEvents[K]>
  ): Promise<void>;
  async track(name: string, attrs: Attrs = {}): Promise<void> {
    if (this.#status === "denied") return;
    if (this.#cfg.enabled === false) return; // remote kill switch: not even held
    const e = this.#make(name, attrs);
    const max = this.#o.maxQueue ?? 500;
    if (this.#status === "unknown") {
      this.#mem = [...this.#mem, e].slice(-max);
      return;
    }
    const n = await this.#serial(async () => {
      const q = [...(await this.#load()), e].slice(-max);
      await this.#save(q);
      return q.length;
    });
    if (n >= (this.#o.batchSize ?? 20)) await this.flush();
  }

  /** Records a screen view (attributes.screen, plus the previous screen as attributes.from). */
  async screen(name: string, attrs: Attrs = {}): Promise<void> {
    const from = this.#screen;
    this.#screen = name;
    await this.track(
      "screen_view",
      from ? { screen: name, from, ...attrs } : { screen: name, ...attrs },
    );
  }

  async identify(accountId: string): Promise<void> {
    if (accountId !== this.#accountId) await this.#deviceAccount(accountId);
    this.#accountId = accountId;
    await this.track("identify");
  }

  /** Accounts linked to this device; past the cap the device gets a fresh anonymous id (ID-4). */
  async #deviceAccount(id: string): Promise<void> {
    const granted = this.#status === "granted";
    let list: string[] = [];
    try {
      const saved = granted ? JSON.parse((await this.#o.storage.getItem(ACKEY)) ?? "[]") : [];
      if (Array.isArray(saved)) list = saved.filter((x): x is string => typeof x === "string");
    } catch {
      // corrupt: start over
    }
    if (list.includes(id)) return;
    const cap = this.#cfg.maxAccountsPerDevice ?? this.#o.maxAccountsPerDevice ?? 3;
    if (cap > 0 && list.length >= cap) {
      this.#anon = uuidv7();
      this.#flags = undefined;
      this.#exposed.clear();
      if (granted) await this.#o.storage.setItem(AKEY, this.#anon);
      list = list.slice(list.length - cap + 1); // forget the oldest so the list stays at the cap
    }
    list.push(id);
    if (granted) await this.#o.storage.setItem(ACKEY, JSON.stringify(list));
  }

  /** Links a previous id (for example the pre-login anonymous id) to the current subject. */
  async alias(previousId: string): Promise<void> {
    await this.track("alias", { previousId });
  }

  /** Associates the user with a group (company, store, team); later events carry `$group_id`. */
  async group(id: string, traits: Attrs = {}): Promise<void> {
    this.#groupId = id;
    await this.track("group", { ...traits, groupId: id });
  }

  /**
   * Fetches the property's remote SDK config (GET /v1/sdk-config). `enabled: false` is the kill
   * switch: the queue is purged and nothing is tracked until a later config re-enables it.
   */
  async refreshConfig(): Promise<RemoteConfig> {
    const j = (await this.#get(
      `${ROUTES.sdkConfig}?k=${encodeURIComponent(this.#o.propertyKey)}`,
    )) as RemoteConfig;
    this.#cfg = j && typeof j === "object" ? j : {};
    if (this.#cfg.enabled === false) {
      this.#mem = [];
      await this.#serial(() => this.#o.storage.removeItem(QKEY));
    }
    return this.#cfg;
  }

  /** The last remote config fetched by refreshConfig(). */
  get config(): RemoteConfig {
    return this.#cfg;
  }

  async reset(): Promise<void> {
    this.#accountId = undefined;
    this.#groupId = undefined;
    this.#anon = uuidv7();
    this.#mem = [];
    this.#flags = undefined;
    this.#exposed.clear();
    await this.#o.storage.removeItem(QKEY);
    if (this.#status === "granted") await this.#o.storage.setItem(AKEY, this.#anon);
  }

  /** Sends queued batches until empty or a transient failure; at-least-once, eventId dedupes. */
  /** Sends the queue; a caller during a send waits for it, then sends what it queued since. */
  async flush(): Promise<void> {
    if (this.#status !== "granted") return;
    while (this.#flushing) await this.#flushing;
    this.#flushing = this.#drain().finally(() => {
      this.#flushing = undefined;
    });
    return this.#flushing;
  }

  async #drain(): Promise<void> {
    for (;;) {
      const q = await this.#serial(() => this.#load()); // after every track() already queued
      if (q.length === 0) return;
      const batch = q.slice(0, this.#o.batchSize ?? 20);
      let res: Response;
      try {
        res = await this.#post(batch);
      } catch {
        return; // offline: keep on disk, retry on next flush
      }
      const permanent =
        res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
      if (!res.ok && !permanent) return;
      await this.#serial(async () => this.#save((await this.#load()).slice(batch.length)));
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

  /**
   * Flag decision for `key`, evaluated locally (ruleset v2: ordered rules, typed values, schedule,
   * environment). Bucketed by the account id once identified, so the variant follows the person
   * across devices (FLG-3). Fails closed to `fallback` without personalization consent.
   */
  async decision(key: string, opts: FlagOpts = {}): Promise<Decision> {
    const fallback = opts.fallback ?? "control";
    const miss: Decision = { variant: fallback, value: fallback, exposure: false };
    if (!this.#canPersonalize()) return miss;
    let flags: Record<string, Flag>;
    try {
      flags = await this.#loadFlags();
    } catch {
      return miss; // a flag read must never crash the app
    }
    const flag = flags[key];
    if (!flag) return miss;
    const subject = this.subjectId();
    const d = evaluateWith(flag, {
      subject,
      personalization: true,
      segments: opts.segments,
      traits: opts.traits,
      environment: this.#env,
      now: Date.now(),
    });
    const seen = `${key}\u0000${d.variant}\u0000${subject}`;
    if (d.exposure && !this.#exposed.has(seen)) {
      this.#exposed.add(seen);
      await this.track("$exposure", { flag: key, variant: d.variant });
    }
    return d;
  }

  /** Variant key for `key`; see decision(). Key and variant are checked against `Register["flags"]`. */
  variant<K extends FlagKey>(
    key: K,
    opts?: Omit<FlagOpts, "fallback"> & { fallback?: FlagVariant<K> },
  ): Promise<FlagVariant<K>>;
  async variant(key: string, opts: FlagOpts = {}): Promise<string> {
    return (await this.decision(key, opts)).variant;
  }

  /**
   * Typed value (FLG-5): `fallback` without consent, for an unknown flag or another type. With
   * `Register["flags"]` the key is checked and the value type comes from the flag.
   */
  value<K extends DeclaredFlagKey>(
    key: K,
    fallback: FlagValue<K>,
    opts?: Omit<FlagOpts, "fallback">,
  ): Promise<FlagValue<K>>;
  value<T>(key: UndeclaredFlagKey, fallback: T, opts?: Omit<FlagOpts, "fallback">): Promise<T>;
  async value<T>(key: string, fallback: T, opts: Omit<FlagOpts, "fallback"> = {}): Promise<T> {
    const miss = "\u0000miss";
    const d = await this.decision(key, { ...opts, fallback: miss });
    const v = d.variant === miss ? undefined : d.value;
    if (v === undefined || v === null) return fallback;
    if (fallback === null || fallback === undefined) return v as T;
    const same = Array.isArray(fallback) ? Array.isArray(v) : typeof v === typeof fallback;
    return same ? (v as T) : fallback;
  }

  /** Re-reads the flag document on the next variant() call. */
  refreshFlags(): void {
    this.#flags = undefined;
  }

  #loadFlags(): Promise<Record<string, Flag>> {
    this.#flags ??= this.#get(`${ROUTES.flags}?k=${encodeURIComponent(this.#o.propertyKey)}`)
      .then((j) => {
        const doc = j as { environment?: string; flags?: Flag[] };
        this.#env = doc.environment;
        return Object.fromEntries((doc.flags ?? []).map((f) => [f.key, f]));
      })
      .catch((e: unknown) => {
        this.#flags = undefined;
        throw e;
      });
    return this.#flags;
  }

  /** Profile features matching any glob (e.g. "interest.*"); {} without personalization consent. */
  async features(patterns: string[]): Promise<Record<string, number>> {
    if (!this.#canPersonalize()) return {};
    // Edge filters by repeated `keys` (exact or glob); the local match below is a safety net.
    const q = [
      `k=${encodeURIComponent(this.#o.propertyKey)}`,
      "purpose=personalization",
      ...patterns.map((p) => `keys=${encodeURIComponent(p)}`),
    ].join("&");
    const j = (await this.#get(
      `/v1/profiles/${encodeURIComponent(this.subjectId())}/features?${q}`,
    )) as { features?: { key: string; value?: number }[] };
    const out: Record<string, number> = {};
    // protojson omits zero-valued doubles
    for (const f of j.features ?? [])
      if (patterns.some((p) => globMatch(p, f.key))) out[f.key] = f.value ?? 0;
    return out;
  }

  /**
   * The one recommend body (docs/recommendations.md). Without consent nothing is sent and the result
   * is empty; with consent but no personalization the subject is left out, so the edge answers
   * non-personally (trending, then popular).
   */
  async recommendations(q: RecommendRequest = {}): Promise<Recommendations> {
    if (this.#status !== "granted") return { fallback: "no_consent", items: [] };
    const body: Record<string, unknown> = { ...q };
    if (this.#personalization) body.subject = this.subjectId();
    for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
    const res = await (this.#o.fetch ?? fetch)(
      `${this.#endpoint}${ROUTES.recommend}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) return failed(res, "recommend");
    const j = (await res.json()) as Omit<Recommendations, "items"> & {
      items?: (RawItem & Record<string, unknown>)[];
    };
    const items = (j.items ?? []).map(toRecItem).filter((i): i is RecItem => i !== null);
    const out: Recommendations = { items };
    if (j.recId) out.recId = j.recId;
    if (j.strategy) out.strategy = j.strategy;
    if (j.fallback) out.fallback = j.fallback;
    if (j.removed) out.removed = j.removed;
    return out;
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
      scope?: "site" | "network" | "auto";
      outcomes?: string[];
      explain?: boolean;
    } = {},
  ): Promise<Record<string, unknown>> {
    return this.#postJson(ROUTES.lookalike, { ...o, context }, "lookalike");
  }

  /** Similarity to a seed (segment, audience, list, `best_customers`): `{ score, percentile }`. */
  async lookalikeScore(
    seed: string,
    o: {
      subject?: { anonymousId?: string; accountId?: string } | null;
      context?: Record<string, unknown> | null;
    } = {},
  ): Promise<Record<string, unknown>> {
    if (!seed) throw new Error("lookalikeScore: seed is required");
    return this.#postJson(ROUTES.lookalikeScore, { seed, ...o }, "lookalikeScore");
  }

  async #postJson(route: string, fields: Record<string, unknown>, what: string) {
    const body = Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null));
    const res = await (this.#o.fetch ?? fetch)(
      `${this.#endpoint}${route}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...this.#visitorHeaders() },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) return failed(res, what);
    return (await res.json()) as Record<string, unknown>;
  }

  /** Re-ranks candidate item ids for this user (`candidateIds` mode); [] without personalization. */
  async recommend(o: { candidateIds: string[]; limit?: number }): Promise<RecItem[]> {
    if (!this.#canPersonalize()) return [];
    return (await this.recommendations({ candidateIds: o.candidateIds, limit: o.limit ?? 6 }))
      .items;
  }

  /**
   * The user's profile document (GET /v1/profiles/{subject}); only granted purposes, never
   * identifiers. Null without personalization consent.
   */
  async profile(
    o: { include?: string[]; keys?: string[]; explain?: boolean } = {},
  ): Promise<Record<string, unknown> | null> {
    if (!this.#canPersonalize()) return null;
    const q = [`k=${encodeURIComponent(this.#o.propertyKey)}`, "purpose=personalization"];
    if (o.include?.length) q.push(`include=${encodeURIComponent(o.include.join(","))}`);
    if (o.keys?.length) q.push(`keys=${encodeURIComponent(o.keys.join(","))}`);
    if (o.explain) q.push("explain=1");
    return (await this.#get(
      `/v1/profiles/${encodeURIComponent(this.subjectId())}?${q.join("&")}`,
    )) as Record<string, unknown>;
  }

  /**
   * The user's stated preferences. A person can always see, set and clear what they told us, so
   * only analytics consent (a stable id) is needed, not personalization. `set` with null clears
   * one key. Null before consent.
   */
  readonly preferences = {
    get: () => this.#prefs("GET"),
    set: (values: Record<string, unknown>) => this.#prefs("PUT", { values }),
    clear: () => this.#prefs("DELETE"),
  };

  /**
   * Native in-app channel: journey messages sent to "in_app" wait here for the app to show them.
   * Sending already required the journey's consent purpose, so reading needs only consent (a
   * stable id). `list` is newest first; `markRead` returns how many changed.
   */
  readonly messages = {
    list: async (o: { limit?: number } = {}): Promise<Record<string, unknown>[]> => {
      if (this.#status !== "granted") return [];
      const lim = o.limit ? `&limit=${o.limit}` : "";
      const j = (await this.#get(
        `${this.#msgPath()}?k=${encodeURIComponent(this.#o.propertyKey)}${lim}`,
      )) as { messages?: Record<string, unknown>[] };
      return j.messages ?? [];
    },
    markRead: async (ids: string[]): Promise<number> => {
      if (this.#status !== "granted" || ids.length === 0) return 0;
      const res = await (this.#o.fetch ?? fetch)(
        `${this.#endpoint}${this.#msgPath()}/read?k=${encodeURIComponent(this.#o.propertyKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...this.#visitorHeaders() },
          body: JSON.stringify({ ids: ids.slice(0, 100) }),
        },
      );
      if (!res.ok) throw new Error(`messages: status ${res.status}`);
      return ((await res.json()) as { read?: number }).read ?? 0;
    },
  };

  #msgPath(): string {
    return ROUTES.messages.replace("{subject}", encodeURIComponent(this.subjectId()));
  }

  async #prefs(method: string, body?: unknown): Promise<Record<string, unknown> | null> {
    if (this.#status !== "granted") return null;
    const path = `/v1/profiles/${encodeURIComponent(this.subjectId())}/preferences`;
    const res = await (this.#o.fetch ?? fetch)(
      `${this.#endpoint}${path}?k=${encodeURIComponent(this.#o.propertyKey)}`,
      body
        ? {
            method,
            headers: { "content-type": "application/json", ...this.#visitorHeaders() },
            body: JSON.stringify(body),
          }
        : { method, headers: this.#visitorHeaders() },
    );
    if (!res.ok) throw new Error(`preferences: status ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  /**
   * Sets the visitor token your server minted for `anonymousId` (POST /v1/visitor-tokens). The edge
   * refuses profile, preference and feature calls from a public key without one.
   */
  setVisitorToken(token: string | undefined): void {
    this.#visitorToken = token;
  }

  #visitorHeaders(): Record<string, string> {
    const t = this.#visitorToken ?? this.#o.visitorToken;
    return t ? { "X-Bivrotha-Visitor": t } : {};
  }

  /** The id the edge knows this user by: the account id once identified, else the anonymous id. */
  subjectId(): string {
    return this.#accountId ?? this.#anon;
  }

  async #get(path: string): Promise<unknown> {
    const res = await (this.#o.fetch ?? fetch)(`${this.#endpoint}${path}`, {
      headers: this.#visitorHeaders(),
    });
    if (!res.ok) throw new Error(`${path.split("?")[0]}: status ${res.status}`);
    return res.json();
  }

  #post(events: WireEvent[]): Promise<Response> {
    const f = this.#o.fetch ?? fetch;
    return f(`${this.#endpoint}${ROUTES.batch}?k=${encodeURIComponent(this.#o.propertyKey)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events }),
    });
  }

  async #load(): Promise<WireEvent[]> {
    try {
      return JSON.parse((await this.#o.storage.getItem(QKEY)) ?? "[]") as WireEvent[];
    } catch {
      return [];
    }
  }

  async #save(q: WireEvent[]): Promise<void> {
    await this.#o.storage.setItem(QKEY, JSON.stringify(q));
  }

  #make(eventName: string, attributes: Attrs): WireEvent {
    const now = this.#o.now?.() ?? Date.now();
    // context is a closed proto message on the edge: unknown keys reject the whole event
    const context: WireEvent["context"] = {};
    if (this.#o.locale) context.locale = this.#o.locale;
    const tz = Intl.DateTimeFormat?.().resolvedOptions?.().timeZone;
    if (tz) context.timezone = tz;
    return {
      eventId: uuidv7(now),
      eventName,
      schemaVersion: 1,
      occurredAt: new Date(now).toISOString(),
      subject: this.#accountId
        ? { propertyIdScoped: this.#anon, accountId: this.#accountId }
        : { propertyIdScoped: this.#anon },
      // the edge rejects events without a purpose; events only leave after analytics consent
      purposes: ["PURPOSE_ANALYTICS"],
      context,
      attributes:
        this.#groupId !== undefined &&
        eventName !== "consent.revoke" &&
        !("$group_id" in attributes)
          ? { ...attributes, $group_id: this.#groupId }
          : attributes,
      provenance: { sdk: "bivrotha-react-native", sdkVersion: SDK_VERSION },
    };
  }
}

export type { AppStateLike, LinkingLike } from "./lifecycle";
export { attachLifecycle, attributionFromUrl, screenTracker, setPushToken } from "./lifecycle";
