import { useSetActivityGroupOpen } from "@/stores/chats/activity-group-open-store-context";
import type { ActivityLine } from "./outside-activity";
import { conversationId } from "./outside-fold-open";

/** A transcript without a live session can only read the messages in the copy. */
export function useOpenActivityTab(): (
  line: ActivityLine,
  filter: "answered" | "unanswered" | "all",
) => void {
  const setOpen = useSetActivityGroupOpen();
  return (line, filter) => {
    for (const group of line.conversations) {
      if (filter === "all" || group[filter] > 0)
        setOpen(conversationId(line.id, group.id), true);
    }
  };
}

export function usePublishActivityLines(
  _instanceId: string,
  _lines: ReadonlyMap<string, ActivityLine>,
): void {}
