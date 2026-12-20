// The `keys` of a preferences read (PF-71): 1..50 preference keys, each a name or an aspect key
// (`domain.field`). Same rule as sdk/js/src/preference-keys.ts; each package ships on its own.
const PREFERENCE_KEY = /^[a-z][a-z0-9_]{0,63}(\.[a-z][a-z0-9_]{0,63})?$/;

/** The keys as a comma list without repeats. Throws a RangeError naming the problem. */
export function preferenceKeysParam(keys: readonly string[]): string {
  if (keys.length < 1 || keys.length > 50)
    throw new RangeError("preferences.get: keys takes 1..50 keys");
  const bad = keys.find((k) => !PREFERENCE_KEY.test(k));
  if (bad !== undefined)
    throw new RangeError(
      `preferences.get: ${JSON.stringify(bad)} is not a preference key (a name, or an aspect key such as commerce.favorite_brands)`,
    );
  return [...new Set(keys)].join(",");
}

/** One entry of the `sizes` preference (PF-72): a size in one garment domain. At most 100 entries, none twice. */
export interface SizeEntry {
  /** shoes (or footwear), tops, bottoms, dresses or outerwear. */
  domain: "shoes" | "footwear" | "tops" | "bottoms" | "dresses" | "outerwear";
  /** The size as written in its system: `10.5`, `44.5`, `M`. 1 to 32 characters. */
  value: string;
  /** us, uk, eu, fr, it, jp, au, intl, alpha, cm, in or mondopoint; without one the catalog's or org's system is assumed. */
  system?: string;
  /** Which table of the domain the value is read in; the men's table (dresses: the women's) when left out. */
  scale?: "mens" | "womens" | "kids" | "unisex";
  /** Kept with the entry, not compared. */
  width?: string;
  length?: string;
}
