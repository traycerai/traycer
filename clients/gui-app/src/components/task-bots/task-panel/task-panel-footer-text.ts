import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useTaskThreadFilter,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";

/** The line under a view's list that says what the list holds; null for none. */
export function useTaskPanelFooterText(
  tabId: string,
  view: TaskPanelView,
): string | null {
  const threadFilter = useTaskThreadFilter(tabId);
  // The phone shows one tile, so nothing opens beside the chat there.
  const oneTile = useIsMobileViewport();
  return footerText(view, threadFilter === "mine", oneTile);
}

function footerText(
  view: TaskPanelView,
  myThreads: boolean,
  oneTile: boolean,
): string | null {
  switch (view) {
    case "artifacts":
      return oneTile
        ? "What the bots made in this task. Choose one to open it."
        : "What the bots made in this task. Click one to open it beside the chat.";
    case "threads":
      return myThreads
        ? "Threads you follow."
        : "Every thread in this task, followed or not.";
    case "open":
      return "Terminals, browsers and simulators in this task.";
    case "bots":
    case "agents":
    case "changes":
    case "files":
    case "comments":
    case "sharing":
      return null;
  }
}
