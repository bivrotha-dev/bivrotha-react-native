# Changelog

All notable changes to this SDK. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [semver](https://semver.org/) (see STABILITY.md).

## [Unreleased]

### Added

- `Register`: a generated file (`bivrotha generate --live --format ts-augment
  --register=@bivrotha/react-native`, `bivrotha generate flags`) types `track` (event names and
  attributes) and `variant` / `value` (flag keys, variants, value types) with no type parameter.
  New types `Register`, `RegisteredEvents`, `RegisteredFlags`, `EventMap`, `FlagKey`,
  `FlagVariant`, `FlagValue`, `TrackArgs`. Without the file any name compiles, as before.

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
