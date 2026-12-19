import type { Preferences, PreferencesCleared } from "./edge-types.gen.js";

/** Channels a topic is switched per (MK-89). */
export type TopicChannel = "email" | "sms" | "push" | "in_app" | "chat";

export interface Topic {
  key: string;
  label: string;
  description: string;
  defaults: Partial<Record<TopicChannel, boolean>>;
  required: boolean;
}
export interface TopicList {
  topics: Topic[];
  channels: TopicChannel[];
}
export interface PreferenceConsent {
  source?: string;
  note?: string;
  noticeVersion?: string;
}
export interface PreferenceOptions {
  group?: string;
  consent?: PreferenceConsent;
}

export interface PreferencesExtContext {
  /** Edge base URL without a trailing slash. */
  base: string;
  propertyKey: string;
  subject(): string;
  headers(): Record<string, string>;
  fetch: typeof fetch;
}

/**
 * Group-scoped preferences (MK-12), topics and pause (MK-89) for the app's user. The same calls and
 * bodies as the browser SDK (conformance.json `groupPreferences`).
 */
export function createPreferencesExt(c: PreferencesExtContext) {
  const url = (group?: string) =>
    `${c.base}/v1/profiles/${encodeURIComponent(c.subject())}/preferences?k=${encodeURIComponent(c.propertyKey)}${
      group ? `&group=${encodeURIComponent(group)}` : ""
    }`;
  async function call<T = Preferences>(
    method: string,
    o: PreferenceOptions,
    body?: unknown,
  ): Promise<T> {
    const res = await c.fetch(url(o.group), {
      method,
      headers: body ? { "content-type": "application/json", ...c.headers() } : c.headers(),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error(`preferences: status ${res.status}`);
    return (await res.json()) as T;
  }
  const set = (values: Record<string, unknown>, o: PreferenceOptions = {}) =>
    call("PUT", o, { values, ...(o.consent ? { consent: o.consent } : {}) });
  return {
    get: (o: PreferenceOptions = {}) => call("GET", o),
    set,
    clear: (o: PreferenceOptions = {}) => call<PreferencesCleared>("DELETE", o),
    async topics(): Promise<TopicList> {
      const res = await c.fetch(
        `${c.base}/v1/preferences/topics?k=${encodeURIComponent(c.propertyKey)}`,
        { headers: c.headers() },
      );
      if (!res.ok) throw new Error(`preferences: status ${res.status}`);
      const j = (await res.json()) as Partial<TopicList>;
      return { topics: j.topics ?? [], channels: j.channels ?? [] };
    },
    setTopic: (topic: string, channel: TopicChannel, on: boolean | null) =>
      set({ topics: { [topic]: { [channel]: on } } }),
    pause: (until: Date | string) =>
      set({ paused_until: typeof until === "string" ? until : until.toISOString() }),
    resume: () => set({ paused_until: null }),
  };
}
