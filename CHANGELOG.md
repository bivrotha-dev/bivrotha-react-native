# Changelog

All notable changes to this SDK. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [semver](https://semver.org/) (see STABILITY.md).

## [Unreleased]

### Removed

- **Breaking.** Feature flags and experiments: `flag`, `flagValue`, `decision`, `exposed`, `flagSync`, `flagsReady`, `refreshFlags`, `flushFlagUsage`, the deprecated `variant` and `value`, `on("flags", fn)`, the `bootstrap` option, `bucket`, `evaluate`, `evaluateWith`, `matches` and their types. Migration: read flags with your flag provider's SDK; `$exposure` can still be sent with `track`.

## [0.5.0] - 2026-12-22

The deprecation-notice period and the release-candidate week were waived for this pre-1.0 release; see Migration.

### Added

- `@bivrotha/react-native/identifiers`: `normalizeEmail`, `normalizePhone`, `hashIdentifier` (own SHA-256, no `crypto.subtle` needed) and `scrubPii`.
- Prediction names (PF-90): an entry of `profile.predictions` carries `trait` (`predicted.<model>`, what audiences and flag rules read) and `aspect` (the standard aspect the model fills, or null).
- Flag rules: the `known` and `unknown` condition operators (MK-20) match like `exists` and `not_exists`; the shared vectors pin them.
- `riskFlagAttrs(action, key, input)` and `RISK_FLAG_EVENTS` (MK-102, MK-P56) build the attributes and name the events of a risk flag move (`set`, `corroborate`, `clear`), in the shape the browser and Node SDKs share. The app never sends them on its own.
- The current visit (RC-67): `recommendations()` sends the last 20 item events `track()` saw (kept in memory) as `context.events`, only while the person allows personalization and never over a `context` of your own; `rules.sessionBlend`, reason code `session` and source `request_context`. The lookalike `context` takes `landingCategory`, `landingItemId` and `landingOwner` (RC-98) and the events `saved`, `offer_made`, `followed_owner` and `filtered` (RC-99).
- Exposure epoch (AJ-83): a flag's `epoch` (raised each time an experiment on it starts or resumes) is part of the exposure memory's key, so a new epoch sends each `$exposure` again.
- Vector search (RC-62): `recommend` takes the strategy `visually_similar` (reason code `visually_similar`), `vector` (`{ space?, values?, text? }`: search by photo or by words), `weights.vectors` and `rules.vectorBlend`; the answer's `fallback` may be `no_vector`.
- Touch events (MK-53): `bv.touch(type, id, { campaign, meta })` records a touch of a declared touch type (a partner, a referral or affiliate code, a creator link) that attribution credits for the type's lookback; `touchAttrs` builds the attributes and `TOUCH_ID_MAX` (256) is the longest id.
- Profile read option `networkRecency` (`7d`, `30d`, `90d`) drops network interests whose newest signal is older (PF-36).
- Sessions that survive a restart (DX-48): while consent is granted the session `{ id, at }` is stored under `bvr_sid`; a restart inside `sessionTimeoutMs` (or the property's `sessionTimeoutSeconds`) keeps the id, `reset()` and a withdrawal remove it. `bv.sessionId()` reads the current id. `routeTracker(client)(pathname, segments?)` for any file-based router: `client.screen(segments.join("/"), { path })`, once per change. `@bivrotha/react/client` gets `useScreenTracking(pathname, segments?, attrs?)`.
- Stated platform support (DX-49, DX-Q9): optional `peerDependencies` (`react-native >=0.70.0`, `expo >=47.0.0`, `react >=18.0.0`, `@react-native-async-storage/async-storage >=1.17.0`), `engines.react-native` is `>=0.70.0`, the tested Expo SDK table in the README comes from `compat.json`, and `test/hermes-smoke.mjs` runs the package with no `crypto`, `TextEncoder` or `Intl`. The client no longer needs a global `Intl` to build an event.
- Background delivery (DX-50): `backgroundFlush(client, { consent, timeoutMs? })` re-checks the app's consent, sends once with no retry scheduled, and resolves `{ sent, pending, consent }`. `flush({ once, timeoutMs })` and `bv.accepted` back it. `attachLifecycle` takes `beginBackgroundTask` around the flush on the way to the background. An event queued under a purpose that is no longer granted is dropped when the queue is sent. A purpose list given with the first grant is the whole answer: the stored personalization no longer widens it. A denial on a client that has not seen the grant (a background task) purges what the install stored.

- In-app messages carry `recommendations` (MK-88): per `data` key the `{recId, strategy, slot?}` of the recommend answer the journey send resolved, so a click can be reported with its `recId`.
- Paging and blending (RC-50, RC-58): `recommendations` takes `paging`, `cursor` and `mix` (`RecommendMixEntry`); the answer carries `nextCursor` and `mix` (`RecommendMixServed`) and each item its `strategy`. `recommendationPages(q)` yields every page of one ranked list by following `nextCursor`.

- `recommend()` filters document `interactedOnly`, `seenWithinDays` and `purchasedWithinDays` (RC-59); they are sent as given.
- One client interface (DX-44): `Bivrotha implements BivrothaClient`, the contract the browser and Node clients share (types only, `src/client.gen.ts`). New: `flag(key, opts)` and `flagValue(key, fallback, opts)` (the names of `variant` and `value`), `identify({ accountId }, traits?)` (the traits are the identify event's attributes), `on("consent" | "flags" | "profile", fn)`, `setConsent(purposes)` (a purpose list: exactly these are granted and every other one denied, `[]` is a withdrawal; `recommendations` lets `recommend()` rank without flags), and `flush()` resolves `{ sent, pending }`. The remote config `purposes` map is applied: an event is dropped unless the person granted the purpose its name needs (default `analytics`). The grant is stored under `bvr_pz` as a JSON list (an older `"1"` reads as personalization). Hooks: `@bivrotha/react/client` works with this client (`<BivrothaProvider client={bv}>`). Types `BivrothaClient`, `ClientEvents`, `Purpose`.

- App life-cycle events (EV-48): the client sends `app_installed`, `app_updated`, `app_opened` and `app_backgrounded` by itself after consent (`autoLifecycle: false` turns it off), fills `context.app` and `context.os` from the bundle, and exports `pushReceived` and `pushOpened`; `trackPushOpened` carries `campaign_id`. The config plugin writes `extra.bivrotha.app`.
- `explainLocale` on `profile` (PF-103): with `explain: true`, each explained value also carries `reasonText` and `reasonKind` in that locale.
- Property scope (EV-76): `identify` and `traits` take `scope: "property"` (the value belongs to this property only), and `profile({ property: "self" })` reads each trait as this property holds it.
- Per-purpose consent (CS-27): `setConsent({ analytics, personalization, advertising, measurement }, { noticeVersion, region })`, `consentState()`, and the `recordConsent` option. The answer is written with `PUT /v1/consent/self` (public key) before the first batch; every purpose false is `DELETE /v1/consent/self`, not a `consent.revoke` event. Each event carries the purposes granted so far. The string form `setConsent("granted" | "denied")` still works (`{ analytics: true }` or every purpose false); `setPersonalization(on)` is `setConsent({ personalization: on })`. Types `ConsentAnswer`, `ConsentOptions`, `ConsentPurposeName`.
- `syncConsent()` and the `storedConsent` option (CS-12): `identify()` and `resume()` read the signed-in person's stored consent and apply it; a local denial wins.
- `RemoteConfig.consent.currentNotice` (CS-Q7): the consent notice version in force for the property, served in the remote config; record consent under it.
- `setPersonalization(false)` after it was on sends a `consent.revoke` notice for `personalization` (CS-35); the edge applies a `consent.revoke` notice as a real revoke of this anonymous id.
- `flags-level3`: `evaluateIn(base, bucket, flags, key, ctx)` (flags level 4, AJ-74): `prerequisites` (other flags of the document must serve a listed variant to the same person, no exposure of their own) and `exclusion` (the range of an exclusion group a flag owns); a missing prerequisite, a cycle or a chain deeper than `MAX_PREREQUISITE_DEPTH` is not met and the flag serves its default. `FLAGS_SDK_LEVEL` is 4. Types `Level4Flag`, `Level4Set`, `Prerequisite`, `Exclusion`.
- Flag usage (AJ-75): while analytics consent is granted the client counts the flag variants it serves and sends the counts, with no subject and no attribute, to `POST /v1/flags/usage` at most once a minute; `flushFlagUsage()` sends them now. `FLAGS_USAGE_FLUSH_MS`, `FLAGS_USAGE_MAX_ROWS`.
- The surface of a phone or tablet app is `app` (it was `ios`, `android` or `other`; `context.os` says which). `surface` is any valid word: `track(name, attrs, { surface })` and `recommend({ surface })` take it per call (MK-86).
- Version guidance: after the remote config loads the SDK compares its version with `sdkVersions["bivrotha-react-native"]` and logs one `sdk_below_min_supported` warning or one `sdk_update_recommended` line per process; sending is never stopped. `bv.sdkStatus()` returns `{ name, version, status, minSupported, recommended }`. `RemoteConfig.sdkVersions`; types `SdkStatus` and `SdkVersionGuidance`.
- `flags-level3`: `evaluateLevel3` (group buckets, `semver_gte`, `semver_lt`, `semver_eq`, `before`, `after` and `min_sdk` on top of the flag evaluator), `groupOf`, `parseSemver`, `FLAGS_SDK_LEVEL` and `FlagsAge` (the `flagsMaxAgeMs` clock: default 30000, at least 5000, 0 = never).
- `421 wrong_region` stops the client (CS-56): the queue is purged, `track`, `identify` and `flush` do nothing, `status()` answers `"wrong_region"`, `wrongRegion()` answers `{ region, edgeRegion, endpoint }` and `onError` is called once with `kind: "wrong_region"`, `region` and `endpoint`; the halt lasts until the app restarts. The SDK never follows `endpoint`; set `region`. New types `ClientStatus` and `WrongRegion`; `SdkError` has `region` and `endpoint`.
- `bootstrap: { flags }` option, `flagSync(key, opts)` and `flagsReady()` (DX-25): a rule set or a
  `{ key: variant }` map from the server answers the first read with no request; the rule set is
  evaluated locally with one `$exposure`. Fails closed without personalization consent. New type
  `FlagsDocument`.
- Options `onRequest`, `onResponse` and `requestId` (DX-18, DX-92): every request carries an
  `X-Request-Id` (default a UUIDv7) and reports to the hooks; `BivrothaError.requestId` and `onError`'s
  `requestId` carry the body's id, else the answer header's, else the one sent. Types `RequestInfo`
  and `ResponseInfo`.
- Native apps and the public key (CS-80): every request carries `X-Bivrotha-App` (option `appId`,
  default read from expo-application or react-native-device-info). Option `attest` takes a function
  that has the platform vouch for the install (iOS App Attest, Android Play Integrity) over the
  edge's challenge; the SDK swaps the proof for an app token (`POST /v1/app-tokens`), keeps it until
  a minute before it ends, sends it as `X-Bivrotha-App-Token` and gets a new one when the edge
  answers `app_token_required` or `app_token_invalid`. New types `AppAttestor` and `AppAttestation`.
- `recommendations()` sends `GET /v1/recommend` when it sends no subject (personalization off) and every option fits a query; anything else stays a `POST`. Every recommend call sends `X-Bivrotha-Client: react-native/<version>`. Exports `recommendQuery`.
- `track(name, attrs, { dedupeKey })` (EV-18): one fact, one event whichever system reports it. The key travels in the event envelope; the first event with it is stored and later ones come back `duplicate` (reason `dedupe_key`).
- `@bivrotha/react-native/aspects/<domain>`: the same per-domain aspect types as `@bivrotha/sdk/aspects/<domain>` (type-only; this package keeps its own copy), and `aspects/index` with `AspectValues`.
- `preferences.add(key, entries, {ttlDays})`, `preferences.remove`, `preferences.hide(ids)` and `preferences.hiddenItems({cursor, limit})` (PF-73, PF-75), with the types `PreferenceEntry`, `TruncatedWarning` and `HiddenItemsPage`.
- `routeTemplate(segments)` and `segmentScreenTracker(client)`: Expo Router screens by route template.
  A resolved-looking screen name is marked `screen_unresolved` and warned about in `__DEV__`.
- Remote `features` switches (`lifecycle`, `deepLinks`, `screens`, `pushToken`, `flags`,
  `recommendations`, `messages`) and `feature(name)`.
- Options `consent`, `personalization` (start state) and `maxEventAgeMs`; `ready()`;
  `droppedExpired`.
- Every batch carries `sentAt`, stamped when it is sent.
- `useRecommendations(request)` (React hook): `{ items, recId, loading, error, reportShown(),
  reportClicked(itemId) }`. `reportShown` is for `FlatList`'s `onViewableItemsChanged` and sends
  `recommendation_shown` once per `recId`. No native UI is shipped: your own card is the template.
- `Recommendations` carries `variant` and `personalized`.
- `Register`: a generated file (`bivrotha generate --live --format ts-augment
  --register=@bivrotha/react-native`, `bivrotha generate flags`) types `track` (event names and
  attributes) and `variant` / `value` (flag keys, variants, value types) with no type parameter.
  New types `Register`, `RegisteredEvents`, `RegisteredFlags`, `EventMap`, `FlagKey`,
  `FlagVariant`, `FlagValue`, `TrackArgs`. Without the file any name compiles, as before.
- An ES module build (`dist/esm`) next to the CommonJS one: `exports` gains `import` and `require`
  conditions and the package a `module` field. Metro keeps resolving the CommonJS file, so apps do
  not change; Node ESM (`import("@bivrotha/react-native")`) and bundlers can now take the ES build.
- Source maps (with sources) for both builds.
- Push tokens on the profile (IN-31): `setPushToken(client, token, provider, options?)` takes `deviceId`, `platform`, `appId` and `subscribed` (type `PushTokenOptions`); provider `expo` is sent as the relay provider (`$push_token` with `provider: "relay"`, `relay: "expo"`). `setPushSubscribed(client, bool)` switches the registered token off or on, `setPushToken(client, null, ...)` now also switches the last token off, and `trackPushOpened(client, payload)` reports `push_opened` with the message, journey and step ids Bivrotha put in the notification data. The token is kept in `push_tokens` (it is no longer an event row).
- Scheduled flush: a partial batch is sent `flushIntervalMs` (default 5000 ms, `0` = off) after its
  first event, with one one-shot timer. The README lists every moment a batch is sent.
- Backoff retry: 408, 429 and 5xx are retried with exponential backoff and full jitter (`retry`:
  `maxRetries` 10, `baseDelayMs` 1000, `maxDelayMs` 60000), honouring `Retry-After`. A send that
  gets no answer (offline, timeout) is retried too and does not count toward `maxRetries`.
- `requestTimeoutMs` (default 10000): every request is aborted after it.
- Connectivity input: `attachLifecycle(client, { AppState, Linking?, NetInfo? })` and
  `client.setOnline(online)`. Offline, nothing is sent and no timer runs; back online, the queue is
  flushed at once. Returning to the foreground re-reads the remote config and flushes
  (`client.resume()`). `client.destroy()` stops the timer and all sending.
- The browser SDK's options: `sampleRate`, `debug`, `logger`, `beforeSend`, `onError`,
  `sessionTimeoutMs` (events now carry `$session_id`), `remoteConfig`, `proxy`.
- Remote rules from `GET /v1/sdk-config`, fetched at the first consent grant and on every
  foreground, cached under `bvr_cfg`: `disabledSdkVersions`, `disabledEvents`, `allowEvents`,
  `denyEvents`, `sampling`, `redact`, `batch.size`, `batch.intervalMs`, `endpoint`. `RemoteConfig`
  has the browser SDK's shape. Exported: `rejectReason`, `redact`, `parseConfig`, `unit`,
  `versionKilled`, `proxyEndpoint`.
- Typed events: `new Bivrotha<MyEvents>(...)` checks event names and attributes at compile time.
- `maxEventBytes` (default 12288): a larger event is dropped at `track()` and reported.
- Storage adapters `mmkvStorage(store)` and `sqliteStorage(db)`; AsyncStorage works as before.

### Deprecated

- BV-DEP-0017 to BV-DEP-0023 (removed in 0.7.0): `variant()` (use `flag()`), `value()` (use `flagValue()`), the `consent` and `personalization` getters (use `consentState()`), `setPersonalization(on)` and `setConsent("granted" | "denied")` (use `setConsent(purposes)`), and `identify("id")` (use `identify({ accountId })`). Each warns once per process.

### Changed

- Behaviour change (CS-14): `reset()` puts consent back to `unknown` and deletes the persisted status, anonymous id and personalization switch, and drops a static `visitorToken` option. Nothing is sent after `reset()` until `setConsent` is called again, so a shared device never sends as the next person under the previous one's consent. Show your consent screen after sign-out.
- `recommendations()` follows one rule for failures (RC-79). One attempt, its own timeout (`timeoutMs` 20 to 60000, else the new option `recommendTimeoutMs`, default 300 ms). A 429, a 5xx, a timeout and a network error no longer throw: the call resolves an empty list with `fallback: "unavailable"` and `error: { status, code }`, and `onError` is told (kind `recommend`). A 400, 401, 403, 404, 413 and 421 still throw. `throwOnError: true` (option or per call) restores throwing. The request carries `timeoutMs` 50 ms shorter than the SDK's own. `recommend(candidateIds)` returns `[]` for an outage. Behaviour change: a caller that relied on the exception sets `throwOnError`.

- A secret key (`bvk_`) or management token (`bvpat_`) passed as the property key is refused with the error code `secret_key_in_client`; a key that does not start with `bvp_` logs one warning, `propertyKey should start with bvp_`. The key is never printed. Docs and examples spell the keys `bvp_...` (public), `bvk_...` (secret) and `bvpat_...` (management).
- Feature-key examples use `features(["affinity:*", "intent"])` and a result like `{ "affinity:commerce.fashion": 0.7, intent: 2 }` instead of `interest.*`, which the edge never served. Glob rule: `*` matches any run of characters, including `/`, `.` and `:`.
- The offline queue is stored as append-only chunks (`bvr_qi` and `bvr_q:<n>`) instead of one value
  (`bvr_q`): tracking an event rewrites one small chunk whatever the queue length. A queue from an
  older release is delivered on the first start and the old key removed. After a downgrade, events
  queued in the new layout are not read by the older release.
- The remote config is now read automatically, so deny lists, sampling and redaction set in the
  dashboard take effect in the app. Set `remoteConfig: false` to keep the old behaviour.
- A batch that answers 408, 429 or 5xx ten times in a row is dropped and reported to `onError`
  (it used to wait for ever). `retry: { maxRetries: 0 }` keeps the old behaviour.
- A batch the edge rejects for good (4xx) is reported to `onError` with the status and the edge's
  `error` code (it used to be removed silently).
- Past `maxQueue` the oldest whole chunk (up to `batchSize` events) is dropped and reported, where
  one event at a time was dropped silently.
- `refreshConfig()` reports a failure to `onError` (kind `config`) before rethrowing it.
- Events tracked before consent on an install that already has an anonymous id now carry that id.

### Migration

- After `reset()`, call `setConsent` again: consent goes back to `unknown` and nothing is sent until you do.
- `recommendations()` no longer throws on 429, 5xx, timeout or network error: check `fallback === "unavailable"`, or set `throwOnError: true`.
- The dashboard's remote config now applies in the app; set `remoteConfig: false` to keep the old behaviour.
- Replace `variant()` with `flag()`, `value()` with `flagValue()`, the `consent` and `personalization` getters with `consentState()`, and `setPersonalization(on)` / `setConsent(status)` with `setConsent(purposes)`. The old forms work until 0.7.0.

## [0.4.0] - 2026-12-18

### Added

- Lookalikes: `lookalike(context, options)` (`POST /v1/lookalike`) and `lookalikeScore(seed)`
  (`POST /v1/lookalike/score`). Answers are aggregates over at least 50 neighbours; see
  docs/lookalikes.md. Both send the visitor token
  (`X-Bivrotha-Visitor`); a known user (`accountId`) needs it, else the edge answers 403 `server_only`.
- `BivrothaError` (`status`, `code`, `body`) for lookalike, lookalikeScore and recommendations failures.
- `Recommendations.removed` (`RemovedItem[]`): candidates the edge left out, and why.

## [0.3.0] - 2026-12-18

### Added

- `alias`, `group` (`$group_id` on later events), `refreshConfig` / `config` with the remote kill switch, `profile`, `preferences.get/set/clear`, and `maxAccountsPerDevice` (shared-device cap, default 3).
- `recommendations(body)` sends the one recommend body and returns `{recId, strategy, fallback, items}`; items carry `reason` and catalog `fields`.
- Flags ruleset v2: `decision`, `value` and `traits` on `variant` (typed values, ordered rules, environments, schedules); `evaluateWith`, `matches`. Rule-served variants are now returned (they were replaced by the default). Exposure is deduped per flag, variant and subject. Pinned to the engine by `sdk/flags-v2-vectors.json`.

### Changed

- `recommend(candidateIds)` sends `subject` (not `subjectId`) and the edge's default purpose. The new body call works with consent but without personalization: it sends no subject and gets a non-personal answer (trending, then popular).

## [0.2.0] - 2026-12-17

### Added

- Compiled CommonJS output and `.d.ts` types in `dist/` (0.1.0 shipped raw TypeScript, which broke apps that do not transpile dependencies).
- Expo config plugin (`app.plugin.js`): privacy manifest entries and `extra.bivrotha`.
- `attachLifecycle` (app_opened, app_backgrounded + flush, deep_link_opened), `screenTracker` for React Navigation, `screen()`, `setPushToken`, `attributionFromUrl`.
- `setPersonalization`, `variant` (local flag evaluation with one `$exposure`), `features`, `recommend`, `refreshFlags`, `subjectId()`.
- `context.timezone`.

### Changed

- `package.json` no longer sets `"type": "module"`; entry points are `dist/index.js` and `app.plugin.js`.

### Fixed

- Events now carry `purposes: ["PURPOSE_ANALYTICS"]`. Without it the edge rejected every event with `400 invalid_envelope`, and because 4xx is permanent the queue dropped them: 0.1.0 delivered nothing.
- Concurrent `track()` calls could lose events (unserialised read-modify-write of the stored queue).

## [0.1.0]

First release.
