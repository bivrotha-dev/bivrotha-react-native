// Request hooks and the client request id (DX-18, DX-92): the same type names as @bivrotha/sdk and
// @bivrotha/node. `op` is the name of the edge route (a key of ROUTES: `batch`, `recommend`, ...).

import { ROUTES } from "./routes.gen.js";

/** One request about to be made. */
export interface RequestInfo {
  op: string;
  method: string;
  url: string;
  path: string;
  /** 0-based: 0 is the first try of this call, 1 the first retry. */
  attempt: number;
  /** The id sent as `X-Request-Id`. */
  requestId: string;
  /** Body size in bytes, when there is a body. */
  bytes?: number;
  client?: "edge" | "admin";
  idempotencyKey?: string;
}

/** The answer to a request (status 0 on a network error or timeout). */
export type ResponseInfo = RequestInfo & {
  status: number;
  durationMs: number;
  ok: boolean;
  /** The client will send this request again (a retryable failure with tries left). */
  willRetry: boolean;
  error?: unknown;
};

let table: [string, RegExp][] | undefined;
/** The ROUTES key of an edge request path (`batch`, `recommend`, `profileFeatures`...); the path itself when none matches. */
export function opOf(path: string): string {
  const p = path.split("?")[0] ?? path;
  table ??= (Object.entries(ROUTES) as [string, string][])
    // a literal route before a templated one that could also match it
    .sort((a, b) => Number(a[1].includes("{")) - Number(b[1].includes("{")))
    .map(([k, t]): [string, RegExp] => [
      k,
      new RegExp(`^${t.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[^/]+")}$`),
    ]);
  return table.find(([, re]) => re.test(p))?.[0] ?? p;
}

/** Ids this client sent, by the response they came back with: `toError` falls back to them. */
export const sentIds = new WeakMap<Response, string>();
