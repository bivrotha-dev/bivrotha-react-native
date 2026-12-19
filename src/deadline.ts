// Edge read deadlines (OP-63): ?timeoutMs=, the app's own abort 50 ms after it, and the timing and
// fallback the edge reports.

/** The edge's `Server-Timing: edge;dur=<ms>, engine;dur=<ms>` as numbers. */
export interface ServerTiming {
  edgeMs: number;
  engineMs: number;
}

/** What a read says about how it was served; `fallback: "deadline"` is an empty answer, not "no data". */
export interface ReadMeta {
  fallback?: "deadline";
  serverTiming?: ServerTiming;
}

/** Throws a RangeError for a timeoutMs the edge would refuse (an integer, 20..3000). */
export function checkTimeoutMs(ms: number | undefined): void {
  if (ms !== undefined && (!Number.isInteger(ms) || ms < 20 || ms > 3000))
    throw new RangeError("timeoutMs must be an integer from 20 to 3000");
}

/** Fallback and Server-Timing of a response. */
export function readMeta(res: Response): ReadMeta {
  const t = res.headers.get("server-timing") ?? "";
  const n = (k: string) => Number(new RegExp(`${k};dur=([\\d.]+)`).exec(t)?.[1]);
  const edgeMs = n("edge");
  const engineMs = n("engine");
  return {
    ...(res.headers.get("x-bivrotha-fallback") === "deadline"
      ? { fallback: "deadline" as const }
      : {}),
    ...(edgeMs >= 0 && engineMs >= 0 ? { serverTiming: { edgeMs, engineMs } } : {}),
  };
}

/** `&timeoutMs=<ms>` for a query that already has parameters; empty without a timeout. */
export const timeoutQuery = (ms: number | undefined): string =>
  ms === undefined ? "" : `&timeoutMs=${ms}`;
