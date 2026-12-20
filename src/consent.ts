// Per-purpose consent of the mobile client (CS-27) and the consent stored for the person (CS-12).
// Pure helpers; the client in index.ts owns the state and the requests.

/** A consent status; anything but "granted" sends nothing for that purpose. */
export type PurposeStatus = "granted" | "denied" | "unknown";

/** The purposes a device can answer for itself (first-party; the network scopes are a server's). */
export type ConsentPurposeName = "analytics" | "personalization" | "advertising" | "measurement";

export const CONSENT_PURPOSES: readonly ConsentPurposeName[] = [
  "analytics",
  "personalization",
  "advertising",
  "measurement",
];

/** The person's answer: purpose to granted. A purpose left out is not touched. */
export type ConsentAnswer = { [P in ConsentPurposeName]?: boolean };

/** Sent with the answer and stored with it. */
export interface ConsentOptions {
  /** The notice the person answered (default `sdk`). */
  noticeVersion?: string;
  /** Where the person answered: `US`, `US-CA`, `CA-QC`. */
  region?: string;
}

/** The consent section of the visitor's profile document (browser form). */
export interface StoredConsent {
  purposes?: string[];
  denied?: string[];
}

/** What is waiting to be written to the edge: PUT of purposes, or DELETE of everything. */
export interface PendingConsent {
  withdraw: boolean;
  purposes: ConsentAnswer;
  options: ConsentOptions;
}

/** The old single switch as an answer: granted is analytics, denied is every purpose false. */
export function legacyAnswer(s: PurposeStatus): ConsentAnswer | undefined {
  if (s === "granted") return { analytics: true };
  if (s === "denied")
    return { analytics: false, personalization: false, advertising: false, measurement: false };
  return undefined;
}

/** Only the known purposes with a boolean value; a mistyped name is an error, not a silent no-op. */
export function cleanAnswer(a: ConsentAnswer): ConsentAnswer {
  const out: ConsentAnswer = {};
  for (const [k, v] of Object.entries(a)) {
    if (!(CONSENT_PURPOSES as readonly string[]).includes(k))
      throw new RangeError(
        `setConsent: unknown purpose "${k}" (use ${CONSENT_PURPOSES.join(", ")})`,
      );
    if (typeof v !== "boolean") throw new RangeError(`setConsent: ${k} must be true or false`);
    out[k as ConsentPurposeName] = v;
  }
  return out;
}

/** Every purpose answered, all false: the person withdrew, which is DELETE /v1/consent/self. */
export const isWithdrawal = (a: ConsentAnswer): boolean =>
  CONSENT_PURPOSES.every((p) => a[p] === false);

/** A new answer on top of one still waiting: a withdrawal replaces it, answers merge. */
export function mergePending(
  prev: PendingConsent | undefined,
  answer: ConsentAnswer,
  options: ConsentOptions,
): PendingConsent {
  if (isWithdrawal(answer)) return { withdraw: true, purposes: {}, options };
  if (!prev || prev.withdraw) return { withdraw: false, purposes: { ...answer }, options };
  return {
    withdraw: false,
    purposes: { ...prev.purposes, ...answer },
    options: { ...prev.options, ...options },
  };
}

/** The request body of a pending write for the device `subject`. */
export function selfBody(subject: string, p: PendingConsent): Record<string, unknown> {
  if (p.withdraw) return { subject };
  return {
    subject,
    purposes: p.purposes,
    ...(p.options.noticeVersion ? { noticeVersion: p.options.noticeVersion } : {}),
    ...(p.options.region ? { region: p.options.region } : {}),
  };
}

/** The purposes an event of this client carries: analytics always, plus each other granted one. */
export function wirePurposes(state: Record<ConsentPurposeName, PurposeStatus>): string[] {
  return ["analytics", "personalization", "advertising", "measurement"]
    .filter((p) => p === "analytics" || state[p as ConsentPurposeName] === "granted")
    .map((p) => `PURPOSE_${p.toUpperCase()}`);
}

/**
 * The status of one purpose in the stored consent: the document lists scopes (`personalization_site`
 * stands for personalization); a denial wins over a grant, anything else is unknown.
 */
export function storedStatus(doc: StoredConsent, p: ConsentPurposeName): PurposeStatus {
  const covers = (name: string) => {
    const n = name.toLowerCase().replace(/^purpose_/, "");
    const site =
      p === "personalization" && (n === "personalization_site" || n === "recommendations");
    return n === p || site;
  };
  if ((doc.denied ?? []).some(covers)) return "denied";
  if ((doc.purposes ?? []).some(covers)) return "granted";
  return "unknown";
}
