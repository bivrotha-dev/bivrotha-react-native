// Zero-dependency mobile client. React Native supplies fetch; persistence is any
// AsyncStorage-shaped object (pass @react-native-async-storage/async-storage or similar).
export type ConsentStatus = "granted" | "denied" | "unknown";
export type Attrs = Record<string, unknown>;

export interface Storage {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
}

export interface Options {
  propertyKey: string;
  endpoint?: string;
  storage: Storage;
  batchSize?: number;
  maxQueue?: number;
  locale?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

interface WireEvent {
  eventId: string;
  eventName: string;
  schemaVersion: number;
  occurredAt: string;
  subject: { propertyIdScoped: string; accountId?: string };
  context: { locale?: string };
  attributes: Attrs;
  provenance: { sdk: string; sdkVersion: string };
}

const SDK_VERSION = "0.1.0";
const QKEY = "bvr_q";
const AKEY = "bvr_aid";

export function uuidv7(now = Date.now()): string {
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  let t = now;
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256;
    t = Math.floor(t / 256);
  }
  b[6] = ((b[6] as number) & 0x0f) | 0x70;
  b[8] = ((b[8] as number) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Consent starts "unknown": events wait in memory only, nothing touches disk or network.
 * "denied" drops events; "granted" persists the queue to storage and sends batches.
 * Pass the ATT / Play consent result straight to setConsent.
 */
export class Bivrotha {
  #o: Options;
  #endpoint: string;
  #status: ConsentStatus = "unknown";
  #mem: WireEvent[] = [];
  #anon = uuidv7();
  #accountId: string | undefined;
  #sending = false;

  constructor(o: Options) {
    this.#o = o;
    this.#endpoint = (o.endpoint ?? "https://edge.bivrotha.net").replace(/\/$/, "");
  }

  get consent(): ConsentStatus {
    return this.#status;
  }

  async setConsent(s: ConsentStatus): Promise<void> {
    const was = this.#status;
    this.#status = s;
    if (s === "granted" && was !== "granted") {
      const saved = await this.#o.storage.getItem(AKEY);
      if (saved) this.#anon = saved;
      else await this.#o.storage.setItem(AKEY, this.#anon);
      const disk = await this.#load();
      await this.#save([...disk, ...this.#mem]);
      this.#mem = [];
      await this.flush();
    } else if (s !== "granted" && was === "granted") {
      this.#mem = [];
      await this.#o.storage.removeItem(QKEY);
      await this.#o.storage.removeItem(AKEY);
      // revoke notice carries no profile data and is never stored
      await this.#post([this.#make("consent.revoke", {})]).catch(() => {});
    }
    if (s === "denied") this.#mem = [];
  }

  async track(name: string, attrs: Attrs = {}): Promise<void> {
    if (this.#status === "denied") return;
    const e = this.#make(name, attrs);
    const max = this.#o.maxQueue ?? 500;
    if (this.#status === "unknown") {
      this.#mem = [...this.#mem, e].slice(-max);
      return;
    }
    await this.#save([...(await this.#load()), e].slice(-max));
    if ((await this.#load()).length >= (this.#o.batchSize ?? 20)) await this.flush();
  }

  async identify(accountId: string): Promise<void> {
    this.#accountId = accountId;
    await this.track("identify");
  }

  async reset(): Promise<void> {
    this.#accountId = undefined;
    this.#anon = uuidv7();
    this.#mem = [];
    await this.#o.storage.removeItem(QKEY);
    if (this.#status === "granted") await this.#o.storage.setItem(AKEY, this.#anon);
  }

  /** Sends queued batches until empty or a transient failure; at-least-once, eventId dedupes. */
  async flush(): Promise<void> {
    if (this.#status !== "granted" || this.#sending) return;
    this.#sending = true;
    try {
      for (;;) {
        const q = await this.#load();
        if (q.length === 0) return;
        const batch = q.slice(0, this.#o.batchSize ?? 20);
        let res: Response;
        try {
          res = await this.#post(batch);
        } catch {
          return; // offline: keep on disk, retry on next flush
        }
        const permanent =
          res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        if (!res.ok && !permanent) return;
        await this.#save((await this.#load()).slice(batch.length));
      }
    } finally {
      this.#sending = false;
    }
  }

  #post(events: WireEvent[]): Promise<Response> {
    const f = this.#o.fetch ?? fetch;
    return f(`${this.#endpoint}/v1/batch?k=${encodeURIComponent(this.#o.propertyKey)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events }),
    });
  }

  async #load(): Promise<WireEvent[]> {
    try {
      return JSON.parse((await this.#o.storage.getItem(QKEY)) ?? "[]") as WireEvent[];
    } catch {
      return [];
    }
  }

  async #save(q: WireEvent[]): Promise<void> {
    await this.#o.storage.setItem(QKEY, JSON.stringify(q));
  }

  #make(eventName: string, attributes: Attrs): WireEvent {
    const now = this.#o.now?.() ?? Date.now();
    return {
      eventId: uuidv7(now),
      eventName,
      schemaVersion: 1,
      occurredAt: new Date(now).toISOString(),
      subject: this.#accountId
        ? { propertyIdScoped: this.#anon, accountId: this.#accountId }
        : { propertyIdScoped: this.#anon },
      context: this.#o.locale ? { locale: this.#o.locale } : {},
      attributes,
      provenance: { sdk: "bivrotha-react-native", sdkVersion: SDK_VERSION },
    };
  }
}
