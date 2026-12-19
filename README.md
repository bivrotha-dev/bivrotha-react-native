# @bivrotha/react-native

Consent-first event collection for React Native and Expo apps. Zero runtime dependencies, compiled
JavaScript with TypeScript types, an offline disk queue, app lifecycle and screen events, deep-link
attribution, push-token capture, feature flags, profile features and recommendations.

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

| State             | Memory                  | Disk                                    | Network                                                 |
| ----------------- | ----------------------- | --------------------------------------- | ------------------------------------------------------- |
| `unknown` (start) | up to `maxQueue` events | nothing                                 | nothing                                                 |
| `granted`         | –                       | queue (`bvr_q`), install id (`bvr_aid`) | `POST /v1/batch?k=<key>` in batches of `batchSize` (20) |
| `denied`          | dropped                 | purged                                  | one `consent.revoke` notice if previously granted       |

Delivery is at least once: a batch leaves the disk queue only after a 2xx or a permanent 4xx; 408,
429, 5xx and offline keep it for the next `flush()`. Event ids are UUIDv7 and dedupe on the edge.
Deep links contribute only `utm_*` parameters and the link path; other query parameters (tokens,
emails) are never sent.

## API

| Member                                                                                            | Purpose                                                   |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `new Bivrotha({ propertyKey, storage, endpoint?, batchSize?, maxQueue?, locale?, fetch?, now? })` | client                                                    |
| `setConsent(s)`, `consent`                                                                        | analytics consent: `"unknown" \| "granted" \| "denied"`   |
| `setPersonalization(on)`, `personalization`                                                       | personalization purpose (persisted while granted)         |
| `track(name, attrs?)`, `screen(name, attrs?)`, `identify(accountId)`, `reset()`, `flush()`        | collection                                                |
| `alias(previousId)`, `group(id, traits?)`                                                         | alias and group (`$group_id` on later events)             |
| `refreshConfig()`, `config`                                                                       | `GET /v1/sdk-config`; `enabled: false` is the kill switch |
| `profile({ include?, keys?, explain? })`                                                          | `GET /v1/profiles/{subject}` (personalization consent)    |
| `preferences.get()`, `.set(values)`, `.clear()`                                                   | `/v1/profiles/{subject}/preferences` (analytics consent)  |
| `messages.list({ limit })`, `messages.markRead(ids)`                                              | `/v1/profiles/{subject}/messages[/read]`                  | in-app journey messages; analytics consent is enough |
| `maxAccountsPerDevice` option (default 3)                                                         | shared devices: past the cap, a fresh anonymous id        |
| `variant(key, { segments?, fallback? })`, `refreshFlags()`                                        | feature flags                                             |
| `features(globs)`, `recommendations(body)`, `recommend({ candidateIds, limit? })`                 | profile and recommendations (the one recommend body)      |
| `attachLifecycle`, `screenTracker`, `setPushToken`, `attributionFromUrl`                          | React Native glue                                         |
| `uuidv7`, `bucket`, `evaluate`, `globMatch`                                                       | pure helpers (exported for tests)                         |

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

- Feature support across every SDK: [SDK support matrix](https://bivrotha.com/docs/sdk-support-matrix). Every SDK runs the one shared conformance file (`sdk/conformance.json`, `testdata/conformance.json` in this repo): consent gating, batching, retries, UUIDv7 ids, purposes.
- Versioning: semver. Before 1.0 a minor release may change the API and says so in `CHANGELOG.md`; see the [stability promise](https://bivrotha.com/docs/sdk-stability).
- This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
