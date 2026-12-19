# @bivrotha/react-native

Consent-first event collection for React Native and Expo apps. Zero runtime dependencies, compiled
JavaScript with TypeScript types, an offline disk queue with scheduled sends and backoff retry, the
dashboard's remote rules (sampling, deny lists, redaction, kill switch), app lifecycle and screen
events, deep-link attribution, push-token capture, feature flags, profile features and
recommendations.

## Install

```sh
npm install @bivrotha/react-native @react-native-async-storage/async-storage
```

Expo: add the config plugin to `app.json`. It merges the App Store privacy manifest entries for the
data this SDK sends and exposes your key as `Constants.expoConfig.extra.bivrotha`.

```json
{ "expo": { "plugins": [["@bivrotha/react-native", { "propertyKey": "pk_live_..." }]] } }
```

## Quick start

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, Linking } from "react-native";
import { Bivrotha, attachLifecycle, screenTracker, setPushToken } from "@bivrotha/react-native";

export const bvr = new Bivrotha({
  propertyKey: "pk_live_...",
  storage: AsyncStorage,
  locale: "en-GB",
});

attachLifecycle(bvr, { AppState, Linking }); // app_opened, app_backgrounded (+ flush), deep_link_opened
// With a connectivity module nothing is sent while offline and the queue leaves the moment the
// device is back online:
//   import NetInfo from "@react-native-community/netinfo";
//   attachLifecycle(bvr, { AppState, Linking, NetInfo });

// From your consent screen (or the ATT / UMP result):
await bvr.setConsent("granted"); // "denied" drops events; revoking purges the disk queue
await bvr.setPersonalization(true); // needed for flags, features and recommendations

await bvr.track("listing_viewed", { listingId: "l_1" });
await bvr.identify("acct_123");
await setPushToken(bvr, fcmToken, "fcm");
```

React Navigation screen tracking:

```tsx
const nav = useNavigationContainerRef();
<NavigationContainer ref={nav} onStateChange={screenTracker(bvr, nav)}>
  …
</NavigationContainer>;
```

## Personalization

```ts
const variant = await bvr.variant("checkout_v2", { fallback: "control" }); // local evaluation, one $exposure event
const interests = await bvr.features(["interest.*"]); // { "interest.shoes": 0.7, ... }
const ranked = await bvr.recommend({ candidateIds: ["l_1", "l_2", "l_3"], limit: 2 });
// The one recommend body (docs/recommendations.md). Non-personal until personalization is on.
const recs = await bvr.recommendations({ slot: "home" });
// recs.recId goes on recommendation_shown / clicked; items carry id, score, reason, fields
// recs.removed: candidates left out ({ id, reason }); failures throw BivrothaError (.status, .code)
// lookalike / lookalikeScore send the visitor token (setVisitorToken) as X-Bivrotha-Visitor
```

All three fail closed (fallback, `{}`, `[]`) with no network call unless analytics consent is
`granted` **and** personalization is on. Flags are read once from `GET /v1/flags` and evaluated on
the device with the same FNV-1a bucketing as the engine, so a user sees the same variant everywhere.

## Behaviour

| State             | Memory                  | Disk                                                                                          | Network                                                 |
| ----------------- | ----------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `unknown` (start) | up to `maxQueue` events | nothing                                                                                       | nothing                                                 |
| `granted`         | –                       | queue (`bvr_qi`, `bvr_q:<n>`), install id (`bvr_aid`), remote config (`bvr_cfg`), see Storage | `POST /v1/batch?k=<key>` in batches of `batchSize` (20) |
| `denied`          | dropped                 | purged                                                                                        | one `consent.revoke` notice if previously granted       |

### When a batch is sent

Events wait on disk and leave in batches. A batch, full or partial, is sent when any of these
happens, and at no other time:

1. **The batch is full**: the queue reaches `batchSize` events (default 20).
2. **The flush interval passes**: `flushIntervalMs` (default 5000 ms) after the first unsent event.
   One one-shot timer, never an interval: an idle app schedules nothing. `0` turns the timer off.
3. **Consent is granted**: events held in memory are written to disk and sent.
4. **The app goes to the background** (`attachLifecycle`).
5. **The app returns to the foreground** (`attachLifecycle`), after re-reading the remote config.
6. **Connectivity comes back** (`attachLifecycle` with a connectivity module, or `setOnline(true)`).
7. **You call `flush()`**.
8. **A backoff retry is due** after a failed send.

Delivery is at least once: a batch leaves the disk queue only after a 2xx or a permanent 4xx. Event
ids are UUIDv7 and dedupe on the edge.

| Answer                                 | What happens                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2xx                                    | the batch is removed                                                                                                                                                                                                                                                                                                            |
| 408, 429, 5xx                          | kept; retried after an exponential backoff with full jitter (up to 1 s, 2 s, 4 s ... capped at 60 s), or after the edge's `Retry-After` when that is longer. After `retry.maxRetries` (10) such answers in a row for one batch it is dropped and `onError` gets `{ kind: "send", events, status }`. `maxRetries: 0` never drops |
| no answer (offline, DNS, timeout)      | kept; retried with the same backoff. Does **not** count toward `maxRetries`, so a long flight loses nothing                                                                                                                                                                                                                     |
| other 4xx (bad event, `413 too_large`) | the batch can never be accepted: it is removed and `onError` gets `{ kind: "send", events, status, code }` with the edge's `error` code                                                                                                                                                                                         |

Every request is aborted after `requestTimeoutMs` (default 10000). While a connectivity module
reports the device offline (`setOnline(false)`), no timer runs and no request is made; without one,
the backoff alone paces the retries. Deep links contribute only `utm_*` parameters and the link
path; other query parameters (tokens, emails) are never sent.

## Remote config on mobile

The SDK reads the property's remote config (`GET /v1/sdk-config`, edited in the dashboard or with
`PUT /api/v1/sdk-config`) when consent is first granted and on every return to the foreground
(`attachLifecycle`), and applies it to every event at `track()`, in this order, the same as the
browser SDK:

1. `enabled: false`, or this SDK's version in `disabledSdkVersions` (exact or prefix): the kill
   switch. Nothing is tracked, and the queue is purged.
2. `disabledEvents`, `allowEvents`, `denyEvents` (globs): the event is dropped.
3. `sampling.default` and `sampling.events.<name>` (0..1): sticky per anonymous id. `consent.*`
   events are never sampled out. The `sampleRate` option is the default when the config has none.
4. `redact`: attribute paths removed before the event is stored (`email`, `user.email`,
   `items.*.note`; `*` is any one key).
5. `beforeSend(event)`: your own last word; return the event, a changed copy, or `null` to drop it.

`batch.size`, `batch.intervalMs` and `maxAccountsPerDevice` override the options of the same
meaning. `endpoint` overrides the edge base URL: that is how a property is moved to a regional
host, so there is nothing to configure in the app (unless you set `proxy`, which always wins). The
`purposes` map is read and kept in `config`; this release does not apply it.

The last config is cached on the device (`bvr_cfg`, only while consent is granted), so the kill
switch and redaction hold on a cold start and without a network. A config request has the same
timeout as every other request; when it fails, `onError` gets `{ kind: "config" }` and the cached
rules stay in force. Events tracked before consent are held in memory and meet the rules at the
moment consent is granted. Rules apply when an event is tracked: an event already on disk is not
re-checked, except that the kill switch purges the queue. `remoteConfig: false` turns all of this
off; `refreshConfig()` still works on demand.

The rules are pinned by vectors shared with the browser SDK (`mobile.rules` in
`testdata/conformance.json`): one config drops and redacts the same events on the web and in the
app.

## Typed events

```ts
type Events = {
  listing_viewed: { listingId: string };
  app_ping: { n?: number };
};
const bvr = new Bivrotha<Events>({ propertyKey: "pk_live_...", storage: AsyncStorage });

await bvr.track("listing_viewed", { listingId: "l_1" });
await bvr.track("app_ping"); // attributes are optional when every field is
await bvr.track("listing_viewd", { listingId: "l_1" }); // does not compile
```

Without a type argument any name and any attributes are accepted, as before.

## Storage

The queue is append-only chunks, so tracking an event costs the same whether 1 or 500 events are
waiting: one small chunk and a tiny index are rewritten, nothing else is read.

| Key         | Holds                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------- |
| `bvr_qi`    | queue index `{"h": head chunk, "t": tail chunk, "n": events held}`                       |
| `bvr_q:<n>` | one chunk: a JSON array of at most `batchSize` events. A batch is exactly the head chunk |
| `bvr_aid`   | anonymous install id                                                                     |
| `bvr_cfg`   | last remote config                                                                       |
| `bvr_pz`    | personalization purpose granted                                                          |
| `bvr_acc`   | accounts seen on this device (shared-device cap)                                         |

Nothing is written before consent, and revoking consent removes every key.

Bounds:

- **Per event**: `maxEventBytes` (default 12288 bytes of JSON). A larger event is dropped at
  `track()` and `onError` gets `{ kind: "too_large", events: 1 }`. This keeps a batch of 20 under
  the edge's 256 KiB request limit and a chunk under about 240 KiB (a chunk is also closed early if
  it would pass that size, whatever `batchSize` is).
- **In total**: `maxQueue` events (default 500), so at most `maxQueue x maxEventBytes`: about 6 MB
  in the worst case with the defaults, typically under 500 KB.
- **On overflow** the oldest whole chunk (up to `batchSize` events) is removed and `onError` gets
  `{ kind: "queue_overflow", events }`. The newest events are kept.
- **A chunk that cannot be read** (a damaged store) is skipped and reported as
  `{ kind: "queue_corrupt" }`; the other chunks are still delivered.

Upgrading from a release before 0.5.0: the old single-value queue (`bvr_q`) is read once on the
first start, split into chunks and delivered; the old key is then removed. Downgrading afterwards
loses the events that are queued in the new layout at that moment.

Storage adapters. `storage` is any object with `getItem`, `setItem` and `removeItem` returning
promises; you pass the instance in, so this package depends on none of these libraries:

| Library                                     | `storage:`                                                |
| ------------------------------------------- | --------------------------------------------------------- |
| `@react-native-async-storage/async-storage` | `AsyncStorage` (already the right shape)                  |
| `react-native-mmkv`                         | `mmkvStorage(new MMKV())`                                 |
| `expo-sqlite`                               | `sqliteStorage(await SQLite.openDatabaseAsync("bvr.db"))` |
| your own store                              | an object with the three methods                          |

`mmkvStorage` takes anything with `getString`, `set` and `delete` (or `remove`). `sqliteStorage`
takes anything with `runAsync`, `getFirstAsync` and `execAsync`, and keeps everything in one table,
`bvr_kv(k TEXT PRIMARY KEY, v TEXT NOT NULL)`, which it creates on first use.

## API

| Member                                                                                                             | Purpose                                                                     |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `new Bivrotha<Events>({ propertyKey, storage, ...options })`                                                       | client; options below                                                       |
| `setConsent(s)`, `consent`                                                                                         | analytics consent: `"unknown" \| "granted" \| "denied"`                     |
| `setPersonalization(on)`, `personalization`                                                                        | personalization purpose (persisted while granted)                           |
| `track(name, attrs?)`, `screen(name, attrs?)`, `identify(accountId)`, `reset()`, `flush()`                         | collection                                                                  |
| `setOnline(online)`, `resume()`, `destroy()`                                                                       | connectivity input; foreground (config + flush); stop timer and sends       |
| `alias(previousId)`, `group(id, traits?)`                                                                          | alias and group (`$group_id` on later events)                               |
| `refreshConfig()`, `config`                                                                                        | `GET /v1/sdk-config` now; the config in force (see Remote config on mobile) |
| `profile({ include?, keys?, explain? })`                                                                           | `GET /v1/profiles/{subject}` (personalization consent)                      |
| `preferences.get()`, `.set(values)`, `.clear()`                                                                    | `/v1/profiles/{subject}/preferences` (analytics consent)                    |
| `messages.list({ limit })`, `messages.markRead(ids)`                                                               | `/v1/profiles/{subject}/messages[/read]`                                    | in-app journey messages; analytics consent is enough |
| `maxAccountsPerDevice` option (default 3)                                                                          | shared devices: past the cap, a fresh anonymous id                          |
| `variant(key, { segments?, fallback? })`, `refreshFlags()`                                                         | feature flags                                                               |
| `features(globs)`, `recommendations(body)`, `recommend({ candidateIds, limit? })`                                  | profile and recommendations (the one recommend body)                        |
| `attachLifecycle(client, { AppState, Linking?, NetInfo? })`, `screenTracker`, `setPushToken`, `attributionFromUrl` | React Native glue                                                           |
| `mmkvStorage(store)`, `sqliteStorage(db)`                                                                          | storage adapters (see Storage)                                              |
| `uuidv7`, `bucket`, `evaluate`, `globMatch`, `rejectReason`, `redact`, `parseConfig`, `proxyEndpoint`              | pure helpers (exported for tests)                                           |

Options (the names and meanings of the browser SDK, `@bivrotha/sdk`):

| Option                                   | Default                                                    | Meaning                                                                                                                                |
| ---------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `propertyKey`                            | required                                                   | public property key                                                                                                                    |
| `storage`                                | required                                                   | where the queue and ids live (see Storage)                                                                                             |
| `endpoint`                               | `https://edge.bivrotha.com`                                | edge base URL; a remote `endpoint` (regional host) overrides it                                                                        |
| `proxy`                                  | –                                                          | first-party base URL (https); replaces `endpoint` and the remote `endpoint`                                                            |
| `batchSize`                              | 20                                                         | events per request and per stored chunk; remote `batch.size` overrides                                                                 |
| `flushIntervalMs`                        | 5000                                                       | delay before a partial batch is sent; 0 = no timer; remote `batch.intervalMs` overrides                                                |
| `maxQueue`                               | 500                                                        | events held; oldest dropped first                                                                                                      |
| `maxEventBytes`                          | 12288                                                      | largest serialized event; a larger one is dropped and reported                                                                         |
| `retry`                                  | `{ maxRetries: 10, baseDelayMs: 1000, maxDelayMs: 60000 }` | backoff for 408, 429, 5xx; `maxRetries: 0` never drops a batch                                                                         |
| `requestTimeoutMs`                       | 10000                                                      | every request is aborted after this long                                                                                               |
| `sampleRate`                             | 1                                                          | 0..1 share of installs whose events are sent; a remote `sampling.default` overrides                                                    |
| `sessionTimeoutMs`                       | 1800000 (30 min)                                           | inactivity after which events get a new `$session_id`; a cold start is always a new session                                            |
| `remoteConfig`                           | `true`                                                     | read the remote config at the first grant and on every foreground                                                                      |
| `beforeSend`                             | –                                                          | `(event) => event \| null`: edit or drop each event, after the remote rules                                                            |
| `onError`                                | –                                                          | `({ kind, error, events?, status?, code? })`; kinds: `send`, `config`, `flags`, `hook`, `too_large`, `queue_overflow`, `queue_corrupt` |
| `debug`, `logger`                        | `"warn"`, `console`                                        | `true` or a level (`silent`, `error`, `warn`, `info`, `debug`); your own logger                                                        |
| `maxAccountsPerDevice`                   | 3                                                          | shared devices: past the cap, a fresh anonymous id; remote value overrides                                                             |
| `visitorToken`, `locale`, `fetch`, `now` | –                                                          | visitor token for profile reads; `context.locale`; test seams                                                                          |

A property on a regional host needs nothing in the app: the remote `endpoint` carries the host and
the SDK applies it.

## Typed events and flags

```sh
npm i -D @bivrotha/cli && npx bivrotha login   # once
npx bivrotha generate --live --format ts-augment --register=@bivrotha/react-native --out src
npx bivrotha generate flags --live --property <id> --register=@bivrotha/react-native --out src
```

The two files merge your tracking plan and flags into `Register` of this package. After that
`track("sigup")` is a compile error, an event with a required field needs its attributes, and
`variant` and `value` check flag keys, variants and value types. Without the files any event name
and flag key compile, as before.

## Compatibility and support

- Feature support across every SDK: [SDK support matrix](https://github.com/bivrotha-dev/bivrotha-react-native/blob/main/SUPPORT-MATRIX.md). Every SDK runs the one shared conformance file (`sdk/conformance.json`, `testdata/conformance.json` in this repo): consent gating, batching, scheduled flush and backoff retry (cases tagged `requires: ["timer"]`), remote rules, UUIDv7 ids, purposes.
- Versioning: semver. Before 1.0 a minor release may change the API and says so in `CHANGELOG.md`; see the [stability promise](https://github.com/bivrotha-dev/bivrotha-react-native/blob/main/STABILITY.md).
- This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
