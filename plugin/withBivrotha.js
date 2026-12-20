// Expo config plugin (no @expo/config-plugins dependency: it only edits the plain app config).
// app.json: "plugins": [["@bivrotha/react-native", { "propertyKey": "bvp_...", "endpoint": "https://edge.example.com" }]]
// - merges the App Store privacy manifest entries for the data this SDK sends (ios.privacyManifests),
// - exposes propertyKey/endpoint to JS as Constants.expoConfig.extra.bivrotha,
// - writes the app's name, version, build number and bundle id to extra.bivrotha.app, which the SDK
//   reads for context.app and for app_installed / app_updated when expo-application is not there.

const COLLECTED = [
  // pseudonymous install id and account id, linked to the user, not used for tracking (ATT sense)
  [
    "NSPrivacyCollectedDataTypeUserID",
    [
      "NSPrivacyCollectedDataTypePurposeAnalytics",
      "NSPrivacyCollectedDataTypePurposeAppFunctionality",
    ],
  ],
  ["NSPrivacyCollectedDataTypeProductInteraction", ["NSPrivacyCollectedDataTypePurposeAnalytics"]],
  ["NSPrivacyCollectedDataTypeDeviceID", ["NSPrivacyCollectedDataTypePurposeAppFunctionality"]], // push token
];

function privacyManifest(existing) {
  const m = { ...(existing || {}) };
  const types = [...(m.NSPrivacyCollectedDataTypes || [])];
  for (const [type, purposes] of COLLECTED) {
    const at = types.findIndex((t) => t.NSPrivacyCollectedDataType === type);
    if (at < 0) {
      types.push({
        NSPrivacyCollectedDataType: type,
        NSPrivacyCollectedDataTypeLinked: true,
        NSPrivacyCollectedDataTypeTracking: false,
        NSPrivacyCollectedDataTypePurposes: purposes,
      });
    } else {
      const cur = types[at];
      const merged = [...new Set([...(cur.NSPrivacyCollectedDataTypePurposes || []), ...purposes])];
      types[at] = { ...cur, NSPrivacyCollectedDataTypePurposes: merged };
    }
  }
  m.NSPrivacyCollectedDataTypes = types;
  if (m.NSPrivacyTracking === undefined) m.NSPrivacyTracking = false;
  return m;
}

/** What the app config says about the app: name, version, build number (iOS) or version code and id. */
function appInfo(config) {
  const ios = config.ios || {};
  const android = config.android || {};
  const build = ios.buildNumber ?? android.versionCode;
  return {
    ...(config.name ? { name: String(config.name) } : {}),
    ...(config.version ? { version: String(config.version) } : {}),
    ...(build !== undefined && build !== null ? { build: String(build) } : {}),
    ...(ios.bundleIdentifier || android.package
      ? { namespace: String(ios.bundleIdentifier || android.package) }
      : {}),
  };
}

function withBivrotha(config, props) {
  const p = props || {};
  if (p.propertyKey !== undefined && typeof p.propertyKey !== "string") {
    throw new Error("@bivrotha/react-native: propertyKey must be a string");
  }
  const ios = { ...(config.ios || {}) };
  ios.privacyManifests = privacyManifest(ios.privacyManifests);
  const extra = { ...(config.extra || {}) };
  extra.bivrotha = {
    ...(extra.bivrotha || {}),
    ...(p.propertyKey ? { propertyKey: p.propertyKey } : {}),
    ...(p.endpoint ? { endpoint: p.endpoint } : {}),
    ...(Object.keys(appInfo(config)).length ? { app: appInfo(config) } : {}),
  };
  return { ...config, ios, extra };
}

module.exports = withBivrotha;
module.exports.privacyManifest = privacyManifest;
module.exports.appInfo = appInfo;
