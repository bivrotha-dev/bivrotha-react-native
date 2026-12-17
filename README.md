# @bivrotha/react-native

React Native and Expo client for Bivrotha: consent-gated events with a persisted offline queue. Zero dependencies; bring your own storage.

## Install

```
npm install @bivrotha/react-native @react-native-async-storage/async-storage
```

0.1.0 publishes TypeScript source (`src/index.ts`). Metro transpiles it in Expo and most React Native setups; other bundlers must be configured to compile it.

## Known issue in 0.1.0

Events are built without a `purposes` field and the edge rejects them with `400 invalid_envelope` ([K7](https://bivrotha.com/docs/known-issues#k7)). The consent handling below is correct; until a release lists the fix in the changelog, send events through your backend (see the [React Native quickstart](https://bivrotha.com/docs/quickstarts/react-native) for the pattern).

## Usage

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Bivrotha } from "@bivrotha/react-native";

export const bv = new Bivrotha({ propertyKey: "bvp_...", storage: AsyncStorage, locale: "en-GB" });

await bv.track("app_open", { source: "push" });
await bv.setConsent("granted");   // "granted" | "denied" | "unknown"
await bv.identify("u_123");
await bv.flush();                 // e.g. when AppState goes to background
await bv.reset();                 // on sign-out
```

| Option | Default | Meaning |
|---|---|---|
| `propertyKey` | required | `bvp_...` |
| `storage` | required | Any `getItem/setItem/removeItem` async storage |
| `endpoint` | `https://edge.bivrotha.com` | Edge or your proxy |
| `batchSize` | 20 | Events per request |
| `maxQueue` | 500 | Oldest dropped beyond this |
| `locale` | none | Sent as `context.locale` |
| `fetch`, `now` | globals | Inject for tests |

## Consent lifecycle

- Starts `unknown`: events wait in memory only; nothing touches disk or network.
- `denied`: queued events are dropped.
- `granted`: the queue is persisted (it survives restarts) and sent in batches to `https://edge.bivrotha.com/v1/batch?k=<key>`.
- Leaving `granted`: storage and the anonymous id are purged, and only a `consent.revoke` notice is sent.

Feed your consent screen's result (and the platform's tracking-permission result) into `setConsent`. The public `bvp_` key needs no verified domain from a native app.

## Documentation

- [React Native quickstart](https://bivrotha.com/docs/quickstarts/react-native)
- [Purposes and consent](https://bivrotha.com/docs/concepts/purposes)
- [SDK matrix](https://bivrotha.com/docs/sdks)
- [Known issues](https://bivrotha.com/docs/known-issues)
- Changelog: https://bivrotha.com/docs/changelog

## License

Apache-2.0.

This repository is a read-only mirror of the package in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
