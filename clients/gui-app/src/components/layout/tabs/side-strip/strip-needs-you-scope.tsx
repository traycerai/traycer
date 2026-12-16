import { useMemo, type ReactNode } from "react";
import { shallow } from "zustand/shallow";
import { useSampleScene } from "@/components/sample-workspace/sample-scene-context";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import {
  groupNeedsYouByEpic,
  useNeedsYouItems,
} from "@/stores/notifications/needs-you-items";
import {
  stripEpicIdsOf,
  stripItemTabsOf,
  type StripItemsSource,
} from "./strip-item-tabs";
import {
  NO_STRIP_NEEDS_YOU,
  StripNeedsYouContext,
  type StripNeedsYou,
} from "./strip-needs-you-context";

/**
 * The prompts waiting on the person, read once for the whole strip: grouped
 * by task for each task's own row, and the rest, whose task has no row in the
 * strip, as the Needs you rows of their own, so nothing shows twice. Read in
 * every view, since the Needs you task count counts a task with no row too.
 * Empty under the layout editor's sample scene, where the person's own
 * prompts are never read (B1).
 */
export function StripNeedsYouScope(props: {
  readonly controller: StripItemsSource;
  readonly children: ReactNode;
}): ReactNode {
  const { headerItemIds, layoutItems, groups, customizations, tabs } =
    props.controller;
  const items = useNeedsYouItems("all");
  const sample = useSampleScene();
  const byEpic = useMemo(() => groupNeedsYouByEpic(items), [items]);
  const derivedRowless = useMemo(() => {
    const epicIds = stripEpicIdsOf(
      stripItemTabsOf({
        headerItemIds,
        layoutItems,
        groups,
        customizations,
        tabs,
      }),
    );
    const nested = new Set(
      [...epicIds].flatMap((epicId) => byEpic.get(epicId) ?? []),
    );
    return items.filter((item) => !nested.has(item));
  }, [items, byEpic, headerItemIds, layoutItems, groups, customizations, tabs]);
  const rowless = useStableValue(derivedRowless, shallow);
  // Every row reads this value, so it keeps its identity until a prompt or a
  // task's row moves, though any tab's change rebuilds the strip's items.
  const value = useMemo(
    (): StripNeedsYou => (sample ? NO_STRIP_NEEDS_YOU : { byEpic, rowless }),
    [sample, byEpic, rowless],
  );
  return (
    <StripNeedsYouContext.Provider value={value}>
      {props.children}
    </StripNeedsYouContext.Provider>
  );
}
