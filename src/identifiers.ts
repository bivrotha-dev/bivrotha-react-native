// Identifier helpers (shared vectors: sdk/conformance.d/dx-sdk-helpers.json, run by every SDK).
// Import from "@bivrotha/react-native/identifiers".

/** Lower-cased, trimmed address; for gmail.com and googlemail.com also without dots and `+tag`. null when it is not an address. */
export function normalizeEmail(raw: string): string | null {
  const s = String(raw).trim().toLowerCase();
  const at = s.indexOf("@");
  if (at < 1 || at !== s.lastIndexOf("@") || /\s/.test(s)) return null;
  let local = s.slice(0, at);
  let domain = s.slice(at + 1);
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) return null;
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.split("+")[0]?.replaceAll(".", "") ?? "";
    domain = "gmail.com";
    if (!local) return null;
  }
  return `${local}@${domain}`;
}

/**
 * E.164 (`+14155552671`) or null. A number without `+` or `00` needs `defaultCallingCode` (digits, e.g.
 * "44"); its one leading 0 is dropped, except for code 1.
 */
export function normalizePhone(raw: string, defaultCallingCode?: string): string | null {
  const s = String(raw).trim();
  if (!/^\+?[\d\s().-]*$/.test(s)) return null;
  let digits = s.replace(/\D/g, "");
  if (s.startsWith("+")) {
    /* digits are the full number */
  } else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (defaultCallingCode && /^\d{1,3}$/.test(defaultCallingCode))
    digits = defaultCallingCode + (defaultCallingCode === "1" ? digits : digits.replace(/^0/, ""));
  else return null;
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

/** Plain SHA-256 (lower-case hex): Hermes has no `crypto.subtle`, so the hash is computed here. */
export function sha256Hex(bytes: Uint8Array): string {
  const K = new Uint32Array(64);
  for (let i = 0, n = 2; i < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (prime) K[i++] = Math.floor((n ** (1 / 3) % 1) * 2 ** 32);
  }
  const H = new Uint32Array(8);
  for (let i = 0, n = 2; i < 8; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (prime) H[i++] = Math.floor((n ** 0.5 % 1) * 2 ** 32);
  }
  const len = bytes.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((len * 8) / 2 ** 32));
  view.setUint32(padded.length - 4, (len * 8) >>> 0);
  const w = new Uint32Array(64);
  const rr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < padded.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15] as number;
      const b = w[i - 2] as number;
      w[i] =
        ((w[i - 16] as number) +
          (rr(a, 7) ^ rr(a, 18) ^ (a >>> 3)) +
          (w[i - 7] as number) +
          (rr(b, 17) ^ rr(b, 19) ^ (b >>> 10))) >>>
        0;
    }
    let [a, b, c, d, e, f, g, h] = H as unknown as number[] as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i++) {
      const t1 =
        (h +
          (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) +
          ((e & f) ^ (~e & g)) +
          (K[i] as number) +
          (w[i] as number)) >>>
        0;
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => {
      H[i] = ((H[i] as number) + v) >>> 0;
    });
  }
  return [...H].map((x) => x.toString(16).padStart(8, "0")).join("");
}

/** SHA-256 (lower-case hex) of the normalized email or phone, the form ad platforms match on; null when it does not normalize. */
export async function hashIdentifier(
  kind: "email" | "phone",
  raw: string,
  defaultCallingCode?: string,
): Promise<string | null> {
  const v = kind === "email" ? normalizeEmail(raw) : normalizePhone(raw, defaultCallingCode);
  return v === null ? null : sha256Hex(new TextEncoder().encode(v));
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A key is secret by its whole segments (split on camelCase, `_`, `-`, `.`), never by a substring:
// `max_tokens`, `token_count`, `tokenizer` and `passwordless_enabled` are not.
const SECRET_WORDS = new Set([
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "secret",
  "ssn",
  "cvv",
  "cvc",
  "authorization",
]);
const SECRET_JOINED = new Set([
  "apikey",
  "accesskey",
  "privatekey",
  "secretkey",
  "cardnumber",
  "cardnum",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authtoken",
  "apitoken",
  "bearertoken",
  "sessiontoken",
  "csrftoken",
]);
const segments = (k: string) =>
  k
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
const secretKey = (k: string) => {
  const s = segments(k);
  return (
    (s.length === 1 && s[0] === "token") ||
    s.some(
      (w, i) =>
        SECRET_WORDS.has(w) ||
        SECRET_JOINED.has(w) ||
        (i > 0 && SECRET_JOINED.has((s[i - 1] ?? "") + w)),
    )
  );
};

/** `scrubPii` options: keys (any case, exact) that are always or never redacted; `deny` wins. */
export interface ScrubOptions {
  allow?: string[] | undefined;
  deny?: string[] | undefined;
}

/** A copy of event properties with secret keys (see `ScrubOptions`) set to "[redacted]" and email addresses in text to "[email]". */
export function scrubPii<T>(value: T, o: ScrubOptions = {}): T {
  const allow = new Set((o.allow ?? []).map((k) => k.toLowerCase()));
  const deny = new Set((o.deny ?? []).map((k) => k.toLowerCase()));
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.replace(EMAIL, "[email]");
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => {
          const l = k.toLowerCase();
          return [k, deny.has(l) || (!allow.has(l) && secretKey(k)) ? "[redacted]" : walk(x)];
        }),
      );
    return v;
  };
  return walk(value) as T;
}
