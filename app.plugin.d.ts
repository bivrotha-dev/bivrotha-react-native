// Types for the Expo config plugin (CommonJS at runtime; Expo require()s it).
type Config = Record<string, unknown> & {
  ios?: Record<string, unknown>;
  extra?: Record<string, unknown>;
};
declare const withBivrotha: (
  config: Config,
  props?: { propertyKey?: string; endpoint?: string },
) => Config & {
  ios: { privacyManifests: Record<string, unknown> };
  extra: Record<string, unknown>;
};
export default withBivrotha;
