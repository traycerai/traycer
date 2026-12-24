import { LISTED_KINDS } from "@/stores/tabs/fixed-system-tabs";
import {
  flattenStripItemRefs,
  tabRefKey,
  type StripItem,
} from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";

/** The assistant's open tabs that Tracy's fixed row draws. */
export interface AssistantTabs {
  /** The strip items they are in, which a strip's rows leave out. */
  readonly itemIds: ReadonlySet<string>;
  readonly tabs: ReadonlyArray<HeaderTab>;
}

const NO_ASSISTANT_TABS: AssistantTabs = { itemIds: new Set(), tabs: [] };

/**
 * The open tabs of `assistantTaskId`, but for one in a split with a task or a
 * draft: that split has a row among the tabs, which draws both.
 */
export function assistantTabsOf(
  items: ReadonlyArray<StripItem>,
  tabs: ReadonlyArray<HeaderTab>,
  assistantTaskId: string | null,
): AssistantTabs {
  const byKey = new Map(
    tabs.flatMap((tab) =>
      tab.kind === "epic" && tab.epicId === assistantTaskId
        ? [[tabRefKey(tab), tab] as const]
        : [],
    ),
  );
  if (byKey.size === 0) return NO_ASSISTANT_TABS;
  const held = items.flatMap((item) => {
    const refs = flattenStripItemRefs(item);
    const own = refs.flatMap((ref) => byKey.get(tabRefKey(ref)) ?? []);
    const listsAnother = refs.some(
      (ref) => LISTED_KINDS.has(ref.kind) && !byKey.has(tabRefKey(ref)),
    );
    return own.length === 0 || listsAnother ? [] : [{ itemId: item.id, own }];
  });
  return {
    itemIds: new Set(held.map(({ itemId }) => itemId)),
    tabs: held.flatMap(({ own }) => own),
  };
}
