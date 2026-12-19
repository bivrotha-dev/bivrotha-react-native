// The app identifier header (EV-70). A public source lists the app ids it accepts; the edge lets a
// request with no Origin (every request an app makes) through when X-Bivrotha-App is one of them.
// It is a filter against stray clients, not a secret: any client can send the header.

export const APP_HEADER = "X-Bivrotha-App";

// The bundler provides require; an absent optional module throws inside the try and is skipped.
declare const require: (module: string) => unknown;

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/**
 * The app's bundle id (iOS) or package name (Android), read from a module the app already has:
 * expo-application, else react-native-device-info. undefined when neither is installed; pass
 * `appId` in the options then.
 */
export function appId(): string | undefined {
  try {
    const id = text((require("expo-application") as { applicationId?: unknown }).applicationId);
    if (id) return id;
  } catch {
    // not installed
  }
  try {
    const info = require("react-native-device-info") as {
      getBundleId?: () => unknown;
      default?: { getBundleId?: () => unknown };
    };
    const id = text((info.getBundleId ?? info.default?.getBundleId)?.());
    if (id) return id;
  } catch {
    // not installed
  }
  return undefined;
}

/**
 * `f` with the app id on every request. With no id given the app's own is looked up; when there
 * is none, `f` is returned as it is. The client sends plain-object headers, which is what is merged.
 */
export function withAppId(f: typeof fetch, id: string | undefined = appId()): typeof fetch {
  if (!id) return f;
  return (input, init) =>
    f(input, {
      ...init,
      headers: { ...(init?.headers as Record<string, string> | undefined), [APP_HEADER]: id },
    });
}
