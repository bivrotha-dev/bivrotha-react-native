// Automatic app life-cycle events (EV-48): `new Bivrotha(...)` finds React Native (AppState,
// Linking, Platform) and the app's own version and wires attachLifecycle, so a fresh install sends
// app_installed and a cold app_opened with no app code. `autoLifecycle: false` turns it off; an
// explicit attachLifecycle call replaces the automatic wiring.
import type { HostInfo } from "./index.js";
import {
  type AppStateLike,
  attachLifecycle,
  type ClientLike,
  type LinkingLike,
} from "./lifecycle.js";
import type { Storage } from "./storage.js";

// The bundler provides require; a module the app does not have throws inside the try and is skipped.
declare const require: ((module: string) => unknown) | undefined;

/** The parts of `react-native` the wiring uses. */
export interface NativeModules {
  AppState: AppStateLike;
  Linking?: LinkingLike;
  Platform?: { OS?: string; Version?: string | number; isPad?: boolean };
}

/** What the bundle says about the app. */
export interface AppVersion {
  name?: string;
  version?: string;
  build?: string;
  namespace?: string;
}

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : typeof v === "number" ? String(v) : undefined;

const load = (name: string): Record<string, unknown> | undefined => {
  if (typeof require !== "function") return undefined;
  try {
    const m = require(name);
    return m && typeof m === "object" ? (m as Record<string, unknown>) : undefined;
  } catch {
    return undefined; // not installed
  }
};

/** AppState, Linking and Platform of the app's own react-native; undefined outside React Native. */
export function loadNative(): NativeModules | undefined {
  const m = load("react-native");
  const state = m?.AppState as AppStateLike | undefined;
  if (!state || typeof state.addEventListener !== "function") return undefined;
  return {
    AppState: state,
    ...(m?.Linking ? { Linking: m.Linking as LinkingLike } : {}),
    ...(m?.Platform ? { Platform: m.Platform as NonNullable<NativeModules["Platform"]> } : {}),
  };
}

/**
 * The app's name, version, build and bundle id, from a module the app already has: expo-application,
 * react-native-device-info, else what the Expo config plugin wrote at build time
 * (`expo-constants` `expoConfig.extra.bivrotha.app`). Members no module knows are left out.
 */
export function loadAppVersion(): AppVersion {
  const out: AppVersion = {};
  const set = (k: keyof AppVersion, v: unknown) => {
    const t = text(v);
    if (t && out[k] === undefined) out[k] = t;
  };
  const app = load("expo-application");
  if (app) {
    set("name", app.applicationName);
    set("version", app.nativeApplicationVersion);
    set("build", app.nativeBuildVersion);
    set("namespace", app.applicationId);
  }
  const info = load("react-native-device-info");
  if (info) {
    const d = (info.default ?? info) as Record<string, unknown>;
    const call = (f: string): unknown => {
      try {
        return typeof d[f] === "function" ? (d[f] as () => unknown)() : undefined;
      } catch {
        return undefined;
      }
    };
    set("name", call("getApplicationName"));
    set("version", call("getVersion"));
    set("build", call("getBuildNumber"));
    set("namespace", call("getBundleId"));
  }
  const c = load("expo-constants");
  const expo = (c?.default ?? c) as
    | { expoConfig?: { extra?: { bivrotha?: { app?: unknown } } } }
    | undefined;
  const cfg = expo?.expoConfig?.extra?.bivrotha?.app;
  if (cfg && typeof cfg === "object") {
    for (const k of ["name", "version", "build", "namespace"] as const)
      set(k, (cfg as Record<string, unknown>)[k]);
  }
  return out;
}

/**
 * The host info the typed context is built from: what the app gave, completed from the bundle and
 * `Platform`. Members the app gave win. undefined when there is no platform to say the OS.
 */
export function hostFrom(
  given: HostInfo | undefined,
  app: AppVersion,
  platform: NativeModules["Platform"],
): HostInfo | undefined {
  const os = given?.os ?? platform?.OS;
  if (!os) return given;
  const host: HostInfo = { ...given, os };
  const osVersion = text(platform?.Version);
  if (host.osVersion === undefined && osVersion) host.osVersion = osVersion;
  if (host.isTablet === undefined && platform?.isPad === true) host.isTablet = true;
  if (host.appName === undefined && app.name) host.appName = app.name;
  if (host.appVersion === undefined && app.version) host.appVersion = app.version;
  if (host.appBuild === undefined && app.build) host.appBuild = app.build;
  if (host.appNamespace === undefined && app.namespace) host.appNamespace = app.namespace;
  return host;
}

/** The storage keys of the last version and build seen. */
export const VERSION_KEYS = { version: "bvr_app_ver", build: "bvr_app_build" } as const;
const VKEY = VERSION_KEYS.version;
const BKEY = VERSION_KEYS.build;

/** The client's consent, when it can say (`Bivrotha` can). */
type Consenting = ClientLike & { consent?: string };

/** Versions seen in this run that are not stored yet (consent was not granted when they were). */
const pending = new WeakMap<ClientLike, { version: string; build: string }>();

/**
 * First start of this install -> app_installed; a different version or build than the last start ->
 * app_updated {previous_version, previous_build}. The version and build are kept in `storage` once
 * the person has consented to storage; before that they are held in memory and written by
 * `storeVersion` (called when the app returns to the foreground). Resolves what was sent.
 */
export async function trackInstallOrUpdate(
  client: Consenting,
  storage: Storage,
  app: AppVersion,
): Promise<"installed" | "updated" | undefined> {
  const version = app.version ?? "";
  const build = app.build ?? "";
  if (!version && !build) return undefined; // nothing to compare: say nothing
  const [lastVersion, lastBuild] = [await storage.getItem(VKEY), await storage.getItem(BKEY)];
  let sent: "installed" | "updated" | undefined;
  if (lastVersion === null && lastBuild === null) {
    await client.track("app_installed");
    sent = "installed";
  } else if ((lastVersion ?? "") !== version || (lastBuild ?? "") !== build) {
    const attrs: Record<string, string> = {};
    if (lastVersion) attrs.previous_version = lastVersion;
    if (lastBuild) attrs.previous_build = lastBuild;
    await client.track("app_updated", attrs);
    sent = "updated";
  }
  pending.set(client, { version, build });
  await storeVersion(client, storage);
  return sent;
}

/** Writes the version seen at start once consent is granted. */
export async function storeVersion(client: Consenting, storage: Storage): Promise<void> {
  const p = pending.get(client);
  if (!p || client.consent !== "granted") return;
  pending.delete(client);
  await storage.setItem(VKEY, p.version);
  await storage.setItem(BKEY, p.build);
}

/**
 * Starts the automatic wiring: install/update detection, then attachLifecycle with AppState and
 * Linking. A return to the foreground also stores a version that was waiting for consent.
 * Returns the function that removes the listeners.
 */
export async function startAutoLifecycle(
  client: Consenting,
  storage: Storage,
  rn: NativeModules,
  app: AppVersion,
): Promise<() => void> {
  await trackInstallOrUpdate(client, storage, app);
  // one subscription, so attachLifecycle's remover (or its replacement by the app's own call) ends it
  const AppState: AppStateLike = {
    ...(rn.AppState.currentState !== undefined ? { currentState: rn.AppState.currentState } : {}),
    addEventListener: (type, fn) =>
      rn.AppState.addEventListener(type, (s) => {
        if (s === "active") void storeVersion(client, storage).catch(() => {});
        fn(s);
      }),
  };
  return attachLifecycle(client, { AppState, ...(rn.Linking ? { Linking: rn.Linking } : {}) });
}
