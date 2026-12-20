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

/**
 * The one purpose vocabulary (spec CON-1), short names; a device answers for some of them
 * (`ConsentPurposeName`, `recommendations`).
 * @since unreleased
 */
export type Purpose =
  | "personalization"
  | "analytics"
  | "advertising"
  | "recommendations"
  | "measurement"
  | "research"
  | "security"
  | "clean_room"
  | "messaging"
  | "ai_assist"
  | "ai_improvement";

const PURPOSE_ALIASES: Record<string, Purpose> = {
  personalisation: "personalization",
  personalize: "personalization",
  necessary: "security",
  ads: "advertising",
  marketing: "advertising",
  recommendation: "recommendations",
  cleanroom: "clean_room",
  ai: "ai_assist",
  ai_training: "ai_improvement",
};
const ALL_PURPOSES: readonly Purpose[] = [
  "personalization",
  "analytics",
  "advertising",
  "recommendations",
  "measurement",
  "research",
  "security",
  "clean_room",
  "messaging",
  "ai_assist",
  "ai_improvement",
];

/** Short name for any accepted spelling (`PURPOSE_ADS`, `ads`, `Clean-Room`); undefined when unknown. */
export function canonicalPurpose(s: string): Purpose | undefined {
  const n = s
    .trim()
    .toLowerCase()
    .replace(/^purpose_/, "")
    .replaceAll("-", "_");
  const name = PURPOSE_ALIASES[n] ?? n;
  return ALL_PURPOSES.find((p) => p === name);
}

/**
 * A purpose list as the per-purpose answer (DX-44): the four purposes a device answers for are true
 * when listed and false otherwise (`[]` withdraws everything), and `recommendations` is kept apart
 * because it has no switch of its own on the edge. `security` is strictly necessary and always on.
 * A purpose only a server grants (`research`, `clean_room`, `messaging`, `ai_assist`,
 * `ai_improvement`) or a mistyped name is an error, not a silent no-op.
 */
export function answerFromPurposes(list: readonly string[]): {
  answer: ConsentAnswer;
  recommendations: boolean;
} {
  const held = new Set<Purpose>();
  for (const name of list) {
    const p = canonicalPurpose(String(name));
    if (!p) throw new RangeError(`setConsent: unknown purpose "${String(name)}"`);
    if (
      p === "research" ||
      p === "clean_room" ||
      p === "messaging" ||
      p === "ai_assist" ||
      p === "ai_improvement"
    )
      throw new RangeError(`setConsent: "${p}" can only be granted from a server`);
    held.add(p);
  }
  return {
    answer: {
      analytics: held.has("analytics"),
      personalization: held.has("personalization"),
      advertising: held.has("advertising"),
      measurement: held.has("measurement"),
    },
    recommendations: held.has("recommendations"),
  };
}

export interface StoredExtras {
  personalization: boolean;
  recommendations: boolean;
}

/** What the install stored under `bvr_pz`: a JSON list of purposes, or the single "1" of older releases (personalization). */
export function storedExtras(raw: string | null): StoredExtras {
  if (raw === "1") return { personalization: true, recommendations: false };
  try {
    const j = raw === null ? null : (JSON.parse(raw) as unknown);
    const list = Array.isArray(j) ? j.map((x) => canonicalPurpose(String(x))) : [];
    return {
      personalization: list.includes("personalization"),
      recommendations: list.includes("recommendations"),
    };
  } catch {
    return { personalization: false, recommendations: false }; // corrupt: nothing granted
  }
}

/**
 * The purpose an event name needs, from the remote config `purposes` map (first matching glob
 * wins), `analytics` when no glob matches. Undefined when the map names an unknown purpose: the
 * event is never sent.
 */
export function eventPurpose(
  map: Record<string, string> | undefined,
  name: string,
  match: (glob: string, name: string) => boolean,
): Purpose | undefined {
  for (const [glob, p] of Object.entries(map ?? {}))
    if (match(glob, name)) return canonicalPurpose(p);
  return "analytics";
}
