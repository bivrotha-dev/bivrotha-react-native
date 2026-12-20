/**
 * Flags SDK level 3 for the React Native evaluator (AJ-70, AJ-73, AJ-Q9): `bucket_by:
 * "group:<kind>"`, the operators `semver_gte`, `semver_lt`, `semver_eq`, `before` and `after`, the
 * `min_sdk` marker, and the age rule that revalidates an old flag document (`flagsMaxAgeMs`).
 *
 * Pure and dependency free. `evaluateLevel3` runs the level 2 evaluator of `index.ts` (passed in,
 * so there is no import cycle) on a flag whose level 3 parts were resolved first, which keeps one
 * hash and one rule order. The shared vectors (sdk/flags-v2-vectors.json, section `v4`) pin it.
 */
import type { Condition, Decision, EvalContext, Flag } from "./index";

/** The flags SDK level of this evaluator: 3 plus `prerequisites` and `exclusion` (AJ-74). */
export const FLAGS_SDK_LEVEL = 4;
/** Default and floor of `flagsMaxAgeMs`: the HTTP cache already holds a document for 30 s. */
export const FLAGS_MAX_AGE_MS = 30_000;
export const FLAGS_MAX_AGE_MIN_MS = 5_000;

/** The evaluation context of level 3: level 2 plus the person's group ids by kind. */
export type Level3Context = EvalContext & { groups?: Record<string, string> | undefined };
/** A flag as the edge serves it at level 3. */
export type Level3Flag = Flag & { min_sdk?: number };

const LEVEL3_OPS = new Set(["semver_gte", "semver_lt", "semver_eq", "before", "after"]);

/** `3.10.0`, `v3.2`, `1.2.3-rc.1+b5`: up to three integers, a suffix ignored; anything else null. */
export function parseSemver(s: unknown): [number, number, number] | null {
  if (typeof s !== "string") return null;
  const core = (s.replace(/^[vV]/, "").split(/[-+]/, 1)[0] ?? "").split(".");
  if (core.length > 3 || !core.every((p) => /^\d+$/.test(p))) return null;
  const n = core.map(Number);
  if (!n.every(Number.isSafeInteger)) return null;
  return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0];
}

function compareSemver(a: unknown, b: unknown): number | null {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++)
    if (x[i] !== y[i]) return (x[i] as number) < (y[i] as number) ? -1 : 1;
  return 0;
}

const RELATIVE = /^([+-])(\d+)([smhdw])$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;
const UNIT_MS = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 } as const;

/** A time as Unix ms: RFC 3339 or a number of ms; a condition value may be `-30d` (needs `now`). */
function timeMs(v: unknown, now: number | undefined, relative: boolean): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const r = relative ? RELATIVE.exec(v) : null;
  if (r) {
    if (now === undefined) return null;
    const ms = Number(r[2]) * UNIT_MS[r[3] as keyof typeof UNIT_MS];
    return now + (r[1] === "-" ? -ms : ms);
  }
  if (!RFC3339.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

/** One level 3 condition against the context; a missing or mistyped attribute never matches. */
export function matchesLevel3(c: Condition, ctx: Level3Context): boolean {
  let actual: unknown;
  if (c.attr === "environment") actual = ctx.environment;
  else if (c.attr === "subject") actual = ctx.subject ?? "";
  else if (c.attr.startsWith("trait.")) actual = ctx.traits?.[c.attr.slice(6)];
  else if (c.attr.startsWith("preference.")) actual = ctx.preferences?.[c.attr.slice(11)];
  if (actual === undefined || actual === null) return false;
  if (c.op === "before" || c.op === "after") {
    const a = timeMs(actual, ctx.now, false);
    const w = timeMs(c.value, ctx.now, true);
    if (a === null || w === null) return false;
    return c.op === "before" ? a < w : a > w;
  }
  const s = compareSemver(actual, c.value);
  if (s === null) return false;
  return c.op === "semver_gte" ? s >= 0 : c.op === "semver_lt" ? s < 0 : s === 0;
}

/**
 * Evaluates `flag` at level 3 with the level 2 evaluator `base`. A flag above this level serves its
 * default; a group flag hashes on the group id of its kind (no id: no split, fixed rules still
 * decide); a level 3 condition becomes an always true or always false one before `base` runs.
 */
export function evaluateLevel3(
  base: (flag: Flag, ctx: EvalContext) => Decision,
  flag: Level3Flag,
  ctx: Level3Context,
): Decision {
  if ((flag.min_sdk ?? 0) > FLAGS_SDK_LEVEL) return base({ ...flag, enabled: false }, ctx);
  let f: Flag = flag;
  let c: EvalContext = ctx;
  if (flag.bucket_by?.startsWith("group:")) {
    const id = ctx.groups?.[flag.bucket_by.slice(6)];
    f = { ...f, bucket_by: "first_seen_id" };
    if (id) c = { ...c, bucket_id: id };
    else
      f = {
        ...f,
        rollout_pct: 0,
        ...(f.rules && {
          rules: f.rules.map((r) => (r.variant === undefined ? { ...r, rollout_pct: 0 } : r)),
        }),
      };
  }
  if (f.rules?.some((r) => r.conditions?.some((x) => LEVEL3_OPS.has(x.op)))) {
    f = {
      ...f,
      rules: f.rules.map((r) => ({
        ...r,
        ...(r.conditions && {
          conditions: r.conditions.map((x) =>
            LEVEL3_OPS.has(x.op)
              ? { attr: "subject", op: matchesLevel3(x, ctx) ? "exists" : "not_exists" }
              : x,
          ),
        }),
      })),
    };
  }
  return base(f, c);
}

/** A flag that must serve `variant` before another flag's rules run (AJ-74). */
export interface Prerequisite {
  flag: string;
  variant: string;
}
/** The slice [lo, hi) of percent of an exclusion group a flag owns (AJ-74). */
export interface Exclusion {
  group: string;
  lo: number;
  hi: number;
}
/** A flag as the edge serves it at level 4: level 3 plus prerequisites and an exclusion range. */
export type Level4Flag = Level3Flag & {
  prerequisites?: Prerequisite[] | undefined;
  exclusion?: Exclusion | undefined;
};
/** How many flags deep a chain of prerequisites is followed; a longer chain is not met. */
export const MAX_PREREQUISITE_DEPTH = 5;
export type Level4Set =
  | Record<string, Level4Flag>
  | ReadonlyMap<string, Level4Flag>
  | readonly Level4Flag[];

const findFlag = (flags: Level4Set, key: string): Level4Flag | undefined => {
  if (flags instanceof Map) return flags.get(key);
  if (Array.isArray(flags)) return (flags as readonly Level4Flag[]).find((f) => f.key === key);
  return (flags as Record<string, Level4Flag>)[key];
};

/**
 * Evaluates the flag `key` of `flags` at level 4 (AJ-74); undefined when it is not there. Each
 * prerequisite is evaluated for the same context (no exposure of its own) and must serve the listed
 * variant, else the flag serves its default; a flag with an exclusion range is assigned only when
 * `bucket("layer", group, bucket id) * 100` is inside [lo, hi). A missing prerequisite or a chain
 * deeper than MAX_PREREQUISITE_DEPTH is not met. `bucket` is the FNV hash of `index.ts`, passed in
 * like `base` so this file imports nothing at run time.
 */
export function evaluateIn(
  base: (flag: Flag, ctx: EvalContext) => Decision,
  bucket: (salt: string, flag: string, subject: string) => number,
  flags: Level4Set,
  key: string,
  ctx: Level3Context,
): Decision | undefined {
  const at = (flag: Level4Flag, depth: number): Decision => {
    const def = () => base({ ...flag, enabled: false }, ctx);
    if ((flag.min_sdk ?? 0) > FLAGS_SDK_LEVEL) return def();
    const met = (p: Prerequisite) => {
      const other = depth < MAX_PREREQUISITE_DEPTH ? findFlag(flags, p.flag) : undefined;
      return !!other && at(other, depth + 1).variant === p.variant;
    };
    if (!(flag.prerequisites ?? []).every(met)) return def();
    const x = flag.exclusion;
    if (x) {
      const by = flag.bucket_by ?? "subject";
      const id = by.startsWith("group:")
        ? ctx.groups?.[by.slice(6)]
        : by === "subject"
          ? ctx.subject
          : ctx.bucket_id || ctx.subject;
      const p = id ? bucket("layer", x.group, id) * 100 : Number.NaN;
      if (!(p >= x.lo && p < x.hi)) return def();
    }
    return evaluateLevel3(base, flag, ctx);
  };
  const flag = findFlag(flags, key);
  return flag ? at(flag, 0) : undefined;
}

/** The group id and kind a decision of `flag` was bucketed on, for the `$exposure` attributes. */
export function groupOf(
  flag: Flag,
  groups: Record<string, string> | undefined,
): { group_kind: string; group_id: string } | undefined {
  const kind = flag.bucket_by?.startsWith("group:") ? flag.bucket_by.slice(6) : undefined;
  const id = kind ? groups?.[kind] : undefined;
  return kind && id ? { group_kind: kind, group_id: id } : undefined;
}

/**
 * When to revalidate the held flag document (AJ-Q9): `due(now)` is true once the document is
 * older than the max age (default 30 s, at least 5 s, 0 = never), with no revalidation running.
 * Call `start()` before the request and `done(now)` when it ends, whatever the outcome (a failed
 * request counts as a check: it is retried after one more max age). An instance nobody evaluates
 * on makes no request: nothing here runs on a timer.
 */
export class FlagsAge {
  #at = 0;
  #running = false;
  constructor(private readonly maxAge: () => number | undefined = () => undefined) {}

  /** The document was fetched or confirmed current at `now` (Unix ms). */
  fetched(now: number): void {
    this.#at = now;
  }
  /** Forget the document (consent withdrawn, subject reset). */
  clear(): void {
    this.#at = 0;
  }
  due(now: number): boolean {
    const v = this.maxAge() ?? FLAGS_MAX_AGE_MS;
    const age = v > 0 ? Math.max(FLAGS_MAX_AGE_MIN_MS, v) : 0;
    return age > 0 && !this.#running && this.#at > 0 && now - this.#at > age;
  }
  start(): void {
    this.#running = true;
  }
  done(now: number): void {
    this.#running = false;
    this.#at = now;
  }
}
