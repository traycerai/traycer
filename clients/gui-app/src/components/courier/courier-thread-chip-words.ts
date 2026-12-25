import { threadPreviewTitle } from "@/lib/bots-in-tasks/thread-title";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * What a thread's chip says of it, `newestLine` being the first line of its
 * newest message with the mentions in it named.
 */
export function threadChipWords(
  thread: ChatProjection,
  newestLine: string,
): { readonly title: string; readonly newest: string } {
  return {
    title: displayTitle(thread.title, "thread"),
    newest: threadPreviewTitle(newestLine),
  };
}
