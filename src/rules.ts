// Remote-config rules, identical to the browser SDK (sdk/js/src/core/rules.ts). Both run the
// `mobile.rules` vectors of sdk/conformance.json, so a rule drops or redacts the same events
// on the web and in an app.

/** The guidance for one SDK in `RemoteConfig.sdkVersions`. */
export interface SdkVersionGuidance {
  minSupported?: string;
  recommended?: string;
  /** Shown next to the log line. */
  message?: string;
}

export type SdkStatusName = "ok" | "update_recommended" | "below_min_supported";

/** What `sdkStatus()` returns: this SDK against the version guidance of the remote config. */
export interface SdkStatus {
  name: string;
  version: string;
  status: SdkStatusName;
  minSupported: string | null;
  recommended: string | null;
}

/** Per-property document served by `GET /v1/sdk-config?k=` and edited via `PUT /api/v1/sdk-config`. */
export interface RemoteConfig {
  /**
   * The region policy of the caller, added by the edge per request (read-only: a saved document with
   * it is refused, 422 consent_is_derived). country, subdivision, policyRegion, mode (opt_in|opt_out),
   * defaultPurposes, honorGpc, gpcRemoves, honorDnt, dntRemoves. This SDK stays fail-closed: it does not apply it.
   */
  consent?: Record<string, unknown>;
  /** Kill switch: false stops all collection for the property. */
  enabled?: boolean;
  /** Events never sent (kill switch per event). Supports `*` globs. */
  disabledEvents?: string[];
  /** SDK versions that must not collect: exact ("0.2.0") or prefix ("0.1"). */
  disabledSdkVersions?: string[];
  /** If set, only these events are sent (globs). */
  allowEvents?: string[];
  /** Events dropped (globs). */
  denyEvents?: string[];
  /** Sampling: `default` rate and per-event overrides (0..1, sticky per anonymous id). */
  sampling?: { default?: number; events?: Record<string, number> };
  /** Attribute keys removed before sending; dotted paths, `*` matches one segment. */
  redact?: string[];
  /** Overrides the `batchSize` and `flushIntervalMs` options. */
  batch?: { size?: number; intervalMs?: number };
  /**
   * Version guidance per SDK name (`provenance.sdk`, here `bivrotha-react-native`). Below
   * `minSupported` the SDK warns once per process (`sdk_below_min_supported`), below `recommended`
   * it logs one line (`sdk_update_recommended`); neither stops sending. See `sdkStatus()`.
   */
  sdkVersions?: Record<string, SdkVersionGuidance>;
  /** Overrides the edge endpoint (for example a regional host). Ignored when `proxy` is set. */
  endpoint?: string;
  /** Event glob to the purpose it needs. Parsed and cached; this release does not apply it. */
  purposes?: Record<string, string>;
  /** Overrides the `maxAccountsPerDevice` option. */
  maxAccountsPerDevice?: number;
  /** The property's session timeout in seconds (event policy, 60 to 86400). Absent: 1800. */
  sessionTimeoutSeconds?: number;
  /** The consent notice version in force for the property (CS-Q7): record consent under it. */
  consent?: { currentNotice?: string };
  /**
   * Feature switches (lifecycle, screens, deepLinks, pushToken, flags, messages, recommendations).
   * `false` turns a feature off without a store release; a missing key leaves it on.
   */
  features?: Record<string, boolean>;
  /** Browser-only keys; carried as received. */
  autocapture?: unknown;
  plugins?: unknown;
  slots?: unknown;
  sdk?: unknown;
  flagsStream?: unknown;
  [k: string]: unknown;
}

/** 'affinity:*' style glob: '*' matches any run of characters. */
export function globMatch(pattern: string, s: string): boolean {
  const re = pattern
    .split("*")
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${re}$`).test(s);
}

export const matchAny = (patterns: string[] | undefined, s: string): boolean =>
  !!patterns?.some((p) => globMatch(p, s));

/** Stable 0..1 bucket (FNV-1a 32) so sampling is sticky per anonymous id and event. */
export function unit(...parts: string[]): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join("\u0000")) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h / 2 ** 32;
}

/** True if `version` is listed exactly or under a listed prefix ("0.1" kills 0.1.x). */
export const versionKilled = (version: string, list: string[] | undefined): boolean =>
  !!list?.some((v) => version === v || version.startsWith(`${v}.`));

/** Removes dotted attribute paths; '*' matches any one key at that level. Returns a copy. */
export function redact(
  attrs: Record<string, unknown>,
  paths: string[] | undefined,
): Record<string, unknown> {
  if (!paths?.length) return attrs;
  // JSON round trip: attributes are sent as JSON anyway and may hold functions.
  const out = JSON.parse(JSON.stringify(attrs)) as Record<string, unknown>;
  for (const p of paths) strip(out, p.split("."));
  return out;
}

function strip(obj: unknown, parts: string[]): void {
  if (!obj || typeof obj !== "object") return;
  const [head, ...rest] = parts;
  if (head === undefined) return;
  const rec = obj as Record<string, unknown>;
  for (const k of head === "*" ? Object.keys(rec) : [head]) {
    if (!(k in rec)) continue;
    if (rest.length === 0) Reflect.deleteProperty(rec, k);
    else strip(rec[k], rest);
  }
}

/**
 * Why an event must not be sent under this config, or null to send it.
 * Order: property kill, SDK version kill, event kill, allow list, deny list, sampling.
 */
export function rejectReason(
  cfg: RemoteConfig,
  name: string,
  sdkVersion: string,
  visitor: string,
  localRate = 1,
): string | null {
  if (cfg.enabled === false) return "property_disabled";
  if (versionKilled(sdkVersion, cfg.disabledSdkVersions)) return "sdk_version_disabled";
  if (matchAny(cfg.disabledEvents, name)) return "event_disabled";
  if (cfg.allowEvents?.length && !matchAny(cfg.allowEvents, name)) return "not_allowed";
  if (matchAny(cfg.denyEvents, name)) return "denied";
  // Consent events are never sampled out: they change what may be stored.
  if (name.startsWith("consent.")) return null;
  const per = cfg.sampling?.events?.[name];
  // Per-event rates bucket by id+event; the default rate keeps one install's whole stream together.
  if (per !== undefined) return per < 1 && unit(visitor, name) >= per ? "sampled" : null;
  const rate = cfg.sampling?.default ?? localRate;
  return rate < 1 && unit(visitor) >= rate ? "sampled" : null;
}

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

const LISTS = ["disabledEvents", "disabledSdkVersions", "allowEvents", "denyEvents", "redact"];

/**
 * A config document as received (network or cache) with every key this SDK applies checked for
 * its type; a key of the wrong type is left out, so a bad document can never make track() throw.
 */
export function parseConfig(doc: unknown): RemoteConfig {
  if (!isObj(doc)) return {};
  const {
    enabled,
    endpoint,
    maxAccountsPerDevice,
    sessionTimeoutSeconds,
    sampling,
    batch,
    purposes,
    features,
    sdkVersions,
    ...rest
  } = doc;
  const out: RemoteConfig = {};
  for (const [k, v] of Object.entries(rest)) {
    if (!LISTS.includes(k)) out[k] = v;
    else if (Array.isArray(v)) out[k] = strings(v);
  }
  if (typeof enabled === "boolean") out.enabled = enabled;
  if (typeof endpoint === "string" && /^https?:\/\//i.test(endpoint)) out.endpoint = endpoint;
  const cap = num(maxAccountsPerDevice);
  if (cap !== undefined) out.maxAccountsPerDevice = cap;
  const st = num(sessionTimeoutSeconds);
  if (st !== undefined && st >= 60 && st <= 86_400) out.sessionTimeoutSeconds = Math.floor(st);
  if (isObj(sampling)) {
    const events: Record<string, number> = {};
    for (const [name, v] of Object.entries(isObj(sampling.events) ? sampling.events : {})) {
      const r = num(v);
      if (r !== undefined) events[name] = r;
    }
    const def = num(sampling.default);
    out.sampling = def === undefined ? { events } : { default: def, events };
  }
  if (isObj(batch)) {
    const size = num(batch.size);
    const intervalMs = num(batch.intervalMs);
    out.batch = {};
    if (size !== undefined && size >= 1) out.batch.size = Math.floor(size);
    if (intervalMs !== undefined && intervalMs >= 0) out.batch.intervalMs = intervalMs;
  }
  if (isObj(features)) {
    out.features = {};
    for (const [name, on] of Object.entries(features))
      if (typeof on === "boolean") out.features[name] = on;
  }
  if (isObj(sdkVersions)) {
    out.sdkVersions = {};
    for (const [name, g] of Object.entries(sdkVersions)) {
      if (!isObj(g)) continue;
      const e: SdkVersionGuidance = {};
      for (const k of ["minSupported", "recommended", "message"] as const)
        if (typeof g[k] === "string") e[k] = g[k];
      out.sdkVersions[name] = e;
    }
  }
  if (isObj(purposes)) {
    out.purposes = {};
    for (const [glob, p] of Object.entries(purposes))
      if (typeof p === "string") out.purposes[glob] = p;
  }
  return out;
}

// ---- version guidance (DX-56) ----

export const STABILITY_URL = "https://bivrotha.com/docs/sdk-stability";

const triple = (v: string): number[] => {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : [0, 0, 0];
};

/** Orders two semver strings (-1, 0, 1) by number; a prerelease sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const x = triple(a);
  const y = triple(b);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] as number) - (y[i] as number);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return a.includes("-") === b.includes("-") ? 0 : a.includes("-") ? -1 : 1;
}

/** This SDK's standing against `sdkVersions[name]`; `ok` when the config has no entry for it. */
export function sdkStatusOf(cfg: RemoteConfig, name: string, version: string): SdkStatus {
  const g = cfg.sdkVersions?.[name];
  const minSupported = g?.minSupported ?? null;
  const recommended = g?.recommended ?? null;
  let status: SdkStatusName = "ok";
  if (minSupported && compareVersions(version, minSupported) < 0) status = "below_min_supported";
  else if (recommended && compareVersions(version, recommended) < 0) status = "update_recommended";
  return { name, version, status, minSupported, recommended };
}

/** Codes already logged by this process: one line per code however often the config reloads. */
const told = new Set<string>();

/** Forgets what was logged (tests). */
export const resetSdkVersionNotices = (): void => told.clear();

/** The line a status calls for, or undefined (`ok`, or already told). Marks it as told. */
export function sdkVersionNotice(
  cfg: RemoteConfig,
  st: SdkStatus,
): { level: "warn" | "info"; line: string } | undefined {
  if (st.status === "ok") return undefined;
  const below = st.status === "below_min_supported";
  const code = below ? "sdk_below_min_supported" : "sdk_update_recommended";
  if (told.has(code)) return undefined;
  told.add(code);
  const message = cfg.sdkVersions?.[st.name]?.message;
  const need = below
    ? `is older than the oldest supported version ${st.minSupported}`
    : `is older than the recommended version ${st.recommended}`;
  return {
    level: below ? "warn" : "info",
    line: `${code}: ${st.name} ${st.version} ${need}.${message ? ` ${message}` : ""} ${STABILITY_URL}`,
  };
}
