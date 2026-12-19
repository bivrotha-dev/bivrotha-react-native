// Storage the client persists to. Any AsyncStorage-shaped object works as is; the two adapters
// below wrap a synchronous key-value store and an async SQL database. Instances are passed in,
// so this package imports no native module.

export interface Storage {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
}

/** A synchronous key-value store; the removal is `delete` in older releases, `remove` in newer. */
export interface KeyValueLike {
  getString(k: string): string | undefined;
  set(k: string, v: string): void;
  delete?(k: string): unknown;
  remove?(k: string): unknown;
}

/** Wraps a synchronous key-value store instance as `Storage`. */
export function mmkvStorage(mmkv: KeyValueLike): Storage {
  return {
    getItem: async (k) => mmkv.getString(k) ?? null,
    setItem: async (k, v) => {
      mmkv.set(k, v);
    },
    removeItem: async (k) => {
      if (mmkv.remove) mmkv.remove(k);
      else mmkv.delete?.(k);
    },
  };
}

/** An async SQL database handle (run, first row, exec). */
export interface SqlDatabaseLike {
  runAsync(sql: string, ...params: string[]): Promise<unknown>;
  getFirstAsync<T>(sql: string, ...params: string[]): Promise<T | null>;
  execAsync(sql: string): Promise<void>;
}

/** Wraps an open SQL database as `Storage`, in one table `bvr_kv(k, v)` it creates on first use. */
export function sqliteStorage(db: SqlDatabaseLike): Storage {
  let ready: Promise<void> | undefined;
  const init = (): Promise<void> => {
    ready ??= db
      .execAsync("CREATE TABLE IF NOT EXISTS bvr_kv (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL)")
      .catch((e: unknown) => {
        ready = undefined; // try again on the next call
        throw e;
      });
    return ready;
  };
  return {
    getItem: async (k) => {
      await init();
      const row = await db.getFirstAsync<{ v: string }>("SELECT v FROM bvr_kv WHERE k = ?", k);
      return row?.v ?? null;
    },
    setItem: async (k, v) => {
      await init();
      await db.runAsync("INSERT OR REPLACE INTO bvr_kv (k, v) VALUES (?, ?)", k, v);
    },
    removeItem: async (k) => {
      await init();
      await db.runAsync("DELETE FROM bvr_kv WHERE k = ?", k);
    },
  };
}
