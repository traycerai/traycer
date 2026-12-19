import { createContext, useContext, useSyncExternalStore } from "react";
import type { NeedsYouItem } from "@/stores/notifications/needs-you-items";
import type { KeyedSource } from "./keyed-source";

const NO_ITEMS: ReadonlyArray<NeedsYouItem> = [];

/** What the strip reads from its one needs-you read, split by where it draws. */
export interface StripNeedsYou {
  /** The prompts by task, for the rows nested under each task. */
  readonly byEpic: ReadonlyMap<string, ReadonlyArray<NeedsYouItem>>;
  /** The prompts whose task has no row in the strip: Needs you rows of their own. */
  readonly rowless: ReadonlyArray<NeedsYouItem>;
}

export const NO_STRIP_NEEDS_YOU: StripNeedsYou = {
  byEpic: new Map(),
  rowless: NO_ITEMS,
};

export const StripNeedsYouContext = createContext(NO_STRIP_NEEDS_YOU);

/** The same prompts by task, which each task's group reads its own entry of. */
export const StripTaskNeedsYouContext = createContext<KeyedSource<
  ReadonlyArray<NeedsYouItem>
> | null>(null);

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * One task's waiting prompts; none for a tab that is not a task. A task's
 * group re-renders only when its own prompts change.
 */
export function useStripTaskNeedsYou(
  epicId: string | null,
): ReadonlyArray<NeedsYouItem> {
  const source = useContext(StripTaskNeedsYouContext);
  return useSyncExternalStore(
    source?.subscribe ?? NO_SUBSCRIPTION,
    () =>
      source === null || epicId === null
        ? NO_ITEMS
        : (source.get(epicId) ?? NO_ITEMS),
    () => NO_ITEMS,
  );
}
