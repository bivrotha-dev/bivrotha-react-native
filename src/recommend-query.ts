/** The filters GET /v1/recommend reads (RC-78); any other filter, and any non-scalar value, needs POST. */
const GET_FILTERS = [
  "categories",
  "brands",
  "owners",
  "priceMin",
  "priceMax",
  "currency",
  "locale",
  "inStock",
];

/**
 * The query string of GET /v1/recommend for a request with no subject, or undefined when only the
 * POST body can carry it (candidates, seenIds, rules, weights, purpose, personalWeight, a filter the
 * query has no name for, a list value with a comma in it).
 */
export function recommendQuery(req: Record<string, unknown>): string | undefined {
  const { slot, catalog, strategy, itemId, segmentId, limit, fields, filters, ...rest } = req;
  if (Object.values(rest).some((v) => v !== undefined)) return undefined;
  const q: string[] = [];
  const set = (name: string, v: unknown): boolean => {
    if (v === undefined || v === null) return true;
    const list = Array.isArray(v) ? v : [v];
    if (list.some((x) => typeof x === "object" || String(x).includes(","))) return false;
    q.push(`${encodeURIComponent(name)}=${encodeURIComponent(list.join(","))}`);
    return true;
  };
  const plain = { slot, catalog, strategy, itemId, segmentId, limit, fields };
  for (const [name, v] of Object.entries(plain)) if (!set(name, v)) return undefined;
  for (const [name, v] of Object.entries((filters ?? {}) as Record<string, unknown>))
    if (!GET_FILTERS.includes(name) || !set(name, v)) return undefined;
  return q.join("&");
}
