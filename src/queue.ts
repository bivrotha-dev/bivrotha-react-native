// The offline queue: append-only chunks, so tracking an event rewrites one small chunk and a tiny
// index however long the queue is.
//   bvr_qi        {"h": head chunk, "t": tail chunk, "n": events held}
//   bvr_q:<seq>   JSON array of at most `batchSize` events (and at most CHUNK_BYTES)
// A batch is exactly the head chunk; it is removed after the edge answers. Chunks h..t exist, except
// that the tail may be missing (empty). Every method is called one at a time by the client.
import type { WireEvent } from "./index.js";
import type { Storage } from "./storage.js";

export const INDEX_KEY = "bvr_qi";
/** The single-value queue of releases before 0.5.0; read once, split into chunks, then removed. */
export const LEGACY_KEY = "bvr_q";
export const chunkKey = (seq: number): string => `bvr_q:${seq}`;
/** A chunk is closed before it passes this size: a batch stays under the edge's 256 KiB limit. */
export const CHUNK_BYTES = 240 * 1024;

/** UTF-8 length of a string without encoding it. */
export function byteLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) {
      n += 4; // surrogate pair
      i++;
    } else n += 3;
  }
  return n;
}

interface Index {
  h: number;
  t: number;
  n: number;
}
interface Chunk {
  events: WireEvent[];
  bytes: number;
  /** The key holds a value (even one that does not parse). */
  present: boolean;
}

export type QueueProblem = "queue_overflow" | "queue_corrupt";

/** The head chunk as handed to the sender. `gen` changes when the queue is cleared. */
export interface Batch {
  seq: number;
  gen: number;
  events: WireEvent[];
}

export class Queue {
  #s: Storage;
  #batchSize: () => number;
  #report: (kind: QueueProblem, events: number) => void;
  #gen = 0;
  #migrated = false;

  constructor(
    storage: Storage,
    batchSize: () => number,
    report: (kind: QueueProblem, events: number) => void,
  ) {
    this.#s = storage;
    this.#batchSize = batchSize;
    this.#report = report;
  }

  /** Appends events, drops the oldest whole chunks past `maxQueue`, returns the number held. */
  async push(events: WireEvent[], maxQueue: number): Promise<number> {
    const i = await this.#index();
    if (events.length === 0) return i.n;
    const size = Math.max(1, this.#batchSize());
    let cur = await this.#read(i.t, true);
    let dirty = false;
    for (const e of events) {
      const b = byteLength(JSON.stringify(e)) + 1;
      if (cur.events.length > 0 && (cur.events.length >= size || cur.bytes + b > CHUNK_BYTES)) {
        if (dirty) await this.#write(i.t, cur.events);
        i.t++;
        cur = { events: [], bytes: 2, present: false };
      }
      cur.events.push(e);
      cur.bytes += b;
      dirty = true;
      i.n++;
    }
    let dropped = 0;
    while (i.n > maxQueue && i.h < i.t) {
      const head = await this.#read(i.h);
      if (head.present) await this.#s.removeItem(chunkKey(i.h));
      i.h++;
      i.n -= head.events.length;
      dropped += head.events.length;
    }
    if (i.h === i.t) {
      // one chunk left: its length is the exact count; trim it when maxQueue is below a chunk
      const over = cur.events.length - Math.max(1, maxQueue);
      if (over > 0) {
        cur.events.splice(0, over);
        dropped += over;
      }
      i.n = cur.events.length;
    }
    await this.#write(i.t, cur.events);
    await this.#saveIndex(i);
    if (dropped > 0) this.#report("queue_overflow", dropped);
    return i.n;
  }

  /**
   * The oldest chunk that holds events, or null when the queue is empty. The chunk is sealed
   * (later events go to a new chunk), so what is sent is exactly what drop() removes. A chunk that
   * does not parse is removed and reported; the chunks after it are kept.
   */
  async head(): Promise<Batch | null> {
    const i = await this.#index();
    let changed = false;
    for (;;) {
      const c = await this.#read(i.h, true);
      if (c.events.length > 0) {
        if (i.h === i.t) {
          i.t++;
          changed = true;
        }
        if (changed) await this.#saveIndex(i);
        return { seq: i.h, gen: this.#gen, events: c.events };
      }
      if (c.present) await this.#s.removeItem(chunkKey(i.h));
      if (i.h === i.t) {
        if (i.n !== 0 || changed) await this.#saveIndex({ ...i, n: 0 });
        return null;
      }
      i.h++;
      changed = true;
    }
  }

  /** Events held (queued and not yet answered). */
  async size(): Promise<number> {
    return (await this.#index()).n;
  }

  /** Removes the chunk head() returned; a no-op when it was cleared or overflowed meanwhile. */
  async drop(b: Batch): Promise<void> {
    if (b.gen !== this.#gen) return;
    const i = await this.#index();
    if (i.h !== b.seq) return;
    await this.#s.removeItem(chunkKey(b.seq));
    i.h++;
    if (i.t < i.h) i.t = i.h;
    i.n = Math.max(0, i.n - b.events.length);
    await this.#saveIndex(i);
  }

  /** Removes the index, every chunk and a legacy queue. */
  async clear(): Promise<void> {
    this.#gen++;
    this.#migrated = true;
    const i = await this.#readIndex();
    if (i) {
      for (let seq = i.h; seq <= i.t; seq++) await this.#s.removeItem(chunkKey(seq));
    }
    await this.#s.removeItem(INDEX_KEY);
    await this.#s.removeItem(LEGACY_KEY);
  }

  async #readIndex(): Promise<Index | null> {
    const raw = await this.#s.getItem(INDEX_KEY);
    if (raw === null) return null;
    try {
      const j = JSON.parse(raw) as Partial<Index> | null;
      const ok = (v: unknown): v is number =>
        typeof v === "number" && Number.isInteger(v) && v >= 0;
      if (j && ok(j.h) && ok(j.t) && ok(j.n) && j.h <= j.t) return { h: j.h, t: j.t, n: j.n };
    } catch {
      // falls through
    }
    // An index that does not parse leaves its chunks unreachable (storage has no key listing):
    // report it and start a new queue. Stores write one key atomically, so this needs a damaged
    // store.
    this.#report("queue_corrupt", 0);
    return null;
  }

  async #index(): Promise<Index> {
    const i = (await this.#readIndex()) ?? { h: 0, t: 0, n: 0 };
    if (this.#migrated) return i;
    this.#migrated = true;
    const legacy = await this.#s.getItem(LEGACY_KEY);
    if (legacy === null) return i;
    let old: WireEvent[] = [];
    try {
      const j = JSON.parse(legacy) as unknown;
      if (!Array.isArray(j)) throw new Error("not an array");
      old = j as WireEvent[];
    } catch {
      this.#report("queue_corrupt", 0);
    }
    if (old.length > 0) {
      // the tail chunk may be in use by this release already: old events go to chunks of their own
      const size = Math.max(1, this.#batchSize());
      let seq = (await this.#read(i.t)).present ? i.t : i.t - 1;
      for (let at = 0; at < old.length; at += size) {
        seq++;
        await this.#write(seq, old.slice(at, at + size));
      }
      i.t = seq;
      i.n += old.length;
      await this.#saveIndex(i);
    }
    await this.#s.removeItem(LEGACY_KEY);
    return i;
  }

  async #saveIndex(i: Index): Promise<void> {
    await this.#s.setItem(INDEX_KEY, JSON.stringify({ h: i.h, t: i.t, n: i.n }));
  }

  async #read(seq: number, report = false): Promise<Chunk> {
    const raw = await this.#s.getItem(chunkKey(seq));
    if (raw === null) return { events: [], bytes: 2, present: false };
    try {
      const j = JSON.parse(raw) as unknown;
      if (Array.isArray(j))
        return { events: j as WireEvent[], bytes: byteLength(raw), present: true };
    } catch {
      // falls through
    }
    if (report) this.#report("queue_corrupt", 0);
    return { events: [], bytes: 2, present: true };
  }

  async #write(seq: number, events: WireEvent[]): Promise<void> {
    await this.#s.setItem(chunkKey(seq), JSON.stringify(events));
  }
}
