import type { ReactNode } from "react";
import { useKeyedSource } from "./keyed-source";
import {
  useOpenTaskAncestries,
  useTaskNeedsYouCounts,
} from "./task-needs-you-counts";
import { TaskNeedsYouCountsContext } from "./task-needs-you-reading";

/**
 * Counts the needs-you conversations of `epicIds`' tasks once, for every row
 * below that reads its number through `useTaskNeedsYouReading`.
 */
export function TaskNeedsYouCountsScope(props: {
  readonly epicIds: ReadonlyArray<string>;
  readonly children: ReactNode;
}): ReactNode {
  const counts = useTaskNeedsYouCounts(useOpenTaskAncestries(props.epicIds));
  const source = useKeyedSource(counts);
  return (
    <TaskNeedsYouCountsContext value={source}>
      {props.children}
    </TaskNeedsYouCountsContext>
  );
}
