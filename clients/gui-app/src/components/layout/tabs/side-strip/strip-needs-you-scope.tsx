import { useMemo, useState, type ReactNode } from "react";
import { shallow } from "zustand/shallow";
import { useSampleScene } from "@/components/sample-workspace/sample-scene-context";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import {
  groupNeedsYouByEpic,
  useNeedsYouItems,
  type NeedsYouItem,
} from "@/stores/notifications/needs-you-items";
import { useNeedsYouItemsStillWaiting } from "@/stores/task-bots/needs-you-prompts";
import { useMobileStripForm } from "../mobile-strip-form-context";
import { stabilizerOf, useKeyedSource } from "./keyed-source";
import {
  stripEpicIdsOf,
  stripItemTabsOf,
  type StripItemsSource,
} from "./strip-item-tabs";
import {
  NO_STRIP_NEEDS_YOU,
  StripNeedsYouContext,
  StripTaskNeedsYouContext,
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
  const { headerItemIds, layoutItems, tabs } = props.controller;
  // On the phone a request a live session answers for is gone, as from its
  // row's pill, so its nested row and its pill agree.
  const items = useNeedsYouItemsStillWaiting(
    useNeedsYouItems("all"),
    useMobileStripForm() !== null,
  );
  const sample = useSampleScene();
  // Each task's prompts keep their identity while unchanged, so only a task
  // whose prompts changed re-renders its group.
  const [stabilize] = useState(() =>
    stabilizerOf<ReadonlyArray<NeedsYouItem>>(shallow),
  );
  const byEpic = useMemo(
    () => stabilize(groupNeedsYouByEpic(items)),
    [stabilize, items],
  );
  const derivedRowless = useMemo(() => {
    const epicIds = stripEpicIdsOf(
      stripItemTabsOf({ headerItemIds, layoutItems, tabs }),
    );
    const nested = new Set(
      [...epicIds].flatMap((epicId) => byEpic.get(epicId) ?? []),
    );
    return items.filter((item) => !nested.has(item));
  }, [items, byEpic, headerItemIds, layoutItems, tabs]);
  const rowless = useStableValue(derivedRowless, shallow);
  // Every row reads this value, so it keeps its identity until a prompt or a
  // task's row moves, though any tab's change rebuilds the strip's items.
  const value = useMemo(
    (): StripNeedsYou => (sample ? NO_STRIP_NEEDS_YOU : { byEpic, rowless }),
    [sample, byEpic, rowless],
  );
  const source = useKeyedSource(value.byEpic);
  return (
    <StripNeedsYouContext.Provider value={value}>
      <StripTaskNeedsYouContext value={source}>
        {props.children}
      </StripTaskNeedsYouContext>
    </StripNeedsYouContext.Provider>
  );
}
