import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AnyEvents,
  Attrs,
  Bivrotha,
  EventMap,
  RecItem,
  Recommendations,
  RecommendRequest,
  RegisteredEvents,
} from "./index.js";

/**
 * One recommend answer and its feedback events, without React: `load()` fetches, `reportShown()`
 * sends `recommendation_shown` once per `recId`, `reportClicked(itemId)` sends
 * `recommendation_clicked`. `useRecommendations` wraps it; use it directly from any other UI layer.
 */
export class RecommendationFeed<E extends EventMap = RegisteredEvents> {
  items: RecItem[] = [];
  recId: string | undefined;
  strategy: string | undefined;
  variant: string | undefined;
  /** The catalog the answer was read from (RC-28): sent on its events so they count in that catalog. */
  catalog: string | undefined;
  /** The request's `slot` (the recommend response carries none). */
  slot: string | undefined;
  fallback: string | undefined;
  personalized: boolean | undefined;
  #shown = new Set<string>();

  constructor(
    private readonly client: Bivrotha<E>,
    private readonly request: RecommendRequest,
  ) {
    this.slot = request.slot;
  }

  async load(): Promise<void> {
    const r: Recommendations = await this.client.recommendations(this.request);
    this.items = r.items;
    this.recId = r.recId;
    this.strategy = r.strategy;
    this.variant = r.variant;
    this.catalog = r.catalog;
    this.fallback = r.fallback;
    this.personalized = r.personalized;
  }

  /** recId, slot, strategy and variant: the fields every recommendation_* event carries. */
  #feedback(): Attrs {
    return {
      recId: this.recId,
      slot: this.slot,
      strategy: this.strategy,
      variant: this.variant,
      catalog: this.catalog,
    };
  }

  #send(name: string, attrs: Attrs): void {
    // The SDK drops events itself without consent; a failed send never reaches the UI.
    void (this.client as unknown as Bivrotha<AnyEvents>).track(name, attrs).catch(() => {});
  }

  /**
   * Sends `recommendation_shown` for the items (default: all of them), once per `recId`. Meant for
   * `FlatList`'s `onViewableItemsChanged` (with `itemVisiblePercentThreshold: 50` in its
   * `viewabilityConfig`): call it from the callback; calls after the first are ignored.
   */
  reportShown(itemIds?: string[]): void {
    if (!this.recId || !this.items.length || this.#shown.has(this.recId)) return;
    this.#shown.add(this.recId);
    this.#send("recommendation_shown", {
      ...this.#feedback(),
      itemIds: itemIds ?? this.items.map((i) => i.id),
    });
  }

  /** Sends `recommendation_clicked` for an item of this answer. */
  reportClicked(itemId: string): void {
    if (!this.recId) return;
    this.#send("recommendation_clicked", { ...this.#feedback(), itemId });
  }
}

export interface UseRecommendations {
  items: RecItem[];
  recId: string | undefined;
  strategy: string | undefined;
  variant: string | undefined;
  /** Why the list is not personal, when it is not (`no_consent`, `cold_start`, ...). */
  fallback: string | undefined;
  personalized: boolean | undefined;
  loading: boolean;
  error: Error | undefined;
  reportShown(itemIds?: string[]): void;
  reportClicked(itemId: string): void;
}

const EMPTY: Omit<UseRecommendations, "reportShown" | "reportClicked"> = {
  items: [],
  recId: undefined,
  strategy: undefined,
  variant: undefined,
  fallback: undefined,
  personalized: undefined,
  loading: true,
  error: undefined,
};

/**
 * Recommendations for a screen: `const { items, loading, reportShown, reportClicked } =
 * useRecommendations({ slot: "home" }, bivrotha)`. Fetches again when the request or client
 * changes. No native component is shipped: render `items` with your own card.
 */
export function useRecommendations<E extends EventMap = RegisteredEvents>(
  request: RecommendRequest,
  client: Bivrotha<E>,
): UseRecommendations {
  const [state, setState] = useState(EMPTY);
  const feed = useRef<RecommendationFeed<E> | undefined>(undefined);
  const key = JSON.stringify(request);

  useEffect(() => {
    let live = true;
    const f = new RecommendationFeed(client, JSON.parse(key) as RecommendRequest);
    feed.current = f;
    setState(EMPTY);
    f.load().then(
      () =>
        live &&
        setState({
          items: f.items,
          recId: f.recId,
          strategy: f.strategy,
          variant: f.variant,
          fallback: f.fallback,
          personalized: f.personalized,
          loading: false,
          error: undefined,
        }),
      (e: unknown) =>
        live &&
        setState({
          ...EMPTY,
          loading: false,
          error: e instanceof Error ? e : new Error(String(e)),
        }),
    );
    return () => {
      live = false;
    };
  }, [client, key]);

  const reportShown = useCallback((itemIds?: string[]) => feed.current?.reportShown(itemIds), []);
  const reportClicked = useCallback((itemId: string) => feed.current?.reportClicked(itemId), []);
  return { ...state, reportShown, reportClicked };
}
