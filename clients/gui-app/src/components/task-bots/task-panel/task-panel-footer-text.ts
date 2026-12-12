import { useListedTask } from "@/components/task-bots/listed-task";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useTaskThreadFilter,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";

/** The line under a view's list that says what the list holds; null for none. */
export function useTaskPanelFooterText(
  epicId: string,
  tabId: string,
  view: TaskPanelView,
): string | null {
  const threadFilter = useTaskThreadFilter(tabId);
  const factory = useListedTask(epicId).row?.kind === "factory";
  // The phone shows one tile, so nothing opens beside the chat there.
  const oneTile = useIsMobileViewport();
  return footerText(view, threadFilter === "mine", factory, oneTile);
}

function footerText(
  view: TaskPanelView,
  myThreads: boolean,
  factory: boolean,
  oneTile: boolean,
): string | null {
  switch (view) {
    case "artifacts":
      return oneTile
        ? "What the bots made in this task. Choose one to open it."
        : "What the bots made in this task. Click one to open it beside the chat.";
    case "skills":
      return `What every bot in this ${factory ? "factory" : "task"} knows how to do. ${oneTile ? "Choose" : "Click"} one to read or change it.`;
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
