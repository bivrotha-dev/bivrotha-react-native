// App attestation for native apps (CS-80). A property in write mode `attested` refuses calls that
// carry no X-Bivrotha-App-Token. The token comes from POST /v1/app-tokens after the platform vouched
// for the install: challenge -> platform attestation -> token, cached until shortly before it ends.
// The platform step is the app's: it holds the key, so it is handed in as an `attestor`.

import { ROUTES } from "./routes.gen.js";

export const APP_TOKEN_HEADER = "X-Bivrotha-App-Token";

/** What the platform produced over the challenge. */
export interface AppAttestation {
  platform: "ios" | "android";
  /** ios: the base64 attestation object of a key generated for this attestation. android: the integrity token. */
  attestation: string;
  /** ios: the base64 key id. */
  keyId?: string;
}

/**
 * Asks the platform to attest the install over `challenge` (ios: generate a key, then attest it with
 * the challenge's hash; android: request an integrity token with the challenge as its nonce).
 */
export type AppAttestor = (challenge: string) => Promise<AppAttestation>;

const CHALLENGE = ROUTES.appChallenge;
const TOKEN = ROUTES.appTokens;

/** True for the two routes that hand out tokens: they are called without one. */
export const isAppTokenRoute = (url: string): boolean => url.includes(`${TOKEN}`);

export class AppTokens {
  #cur: { token: string; expiresAt: number } | undefined;
  #pending: Promise<string | undefined> | undefined;

  constructor(
    private readonly o: {
      base: () => string;
      /** The property's public key (sent as ?k=, like every other call of a client). */
      key: string;
      /** One request to the edge, with the app id header and without a token. */
      send: (url: string, init: RequestInit) => Promise<Response>;
      attestor: AppAttestor;
      now: () => number;
      /** Told why a token could not be had; the call then goes out without one. */
      report: (e: unknown) => void;
    },
  ) {}

  /** A token valid for at least a minute, or undefined when none could be had. One exchange at a time. */
  token(): Promise<string | undefined> {
    const c = this.#cur;
    if (c && c.expiresAt - this.o.now() > 60_000) return Promise.resolve(c.token);
    this.#pending ??= this.#exchange().finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  /** Forgets the token (the edge refused it): the next token() asks for a new one. */
  drop(): void {
    this.#cur = undefined;
  }

  async #exchange(): Promise<string | undefined> {
    try {
      const base = this.o.base();
      const k = `?k=${encodeURIComponent(this.o.key)}`;
      const ch = await this.o.send(`${base}${CHALLENGE}${k}`, {});
      if (!ch.ok) throw new Error(`${CHALLENGE}: status ${ch.status}`);
      const { challenge } = (await ch.json()) as { challenge: string };
      const proof = await this.o.attestor(challenge);
      const res = await this.o.send(`${base}${TOKEN}${k}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...proof, challenge }),
      });
      if (!res.ok) throw new Error(`${TOKEN}: status ${res.status}`);
      const out = (await res.json()) as { token: string; expiresAt: string };
      this.#cur = { token: out.token, expiresAt: Date.parse(out.expiresAt) };
      return out.token;
    } catch (e) {
      this.o.report(e);
      return undefined;
    }
  }
}
