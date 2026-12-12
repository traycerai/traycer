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
  return footerText(view, threadFilter === "mine");
}

function footerText(view: TaskPanelView, myThreads: boolean): string | null {
  switch (view) {
    case "threads":
      return myThreads
        ? "Threads you follow."
        : "Every thread in this task, followed or not.";
    case "open":
      return "Terminals, browsers and simulators in this task.";
    case "bots":
    case "agents":
    case "artifacts":
    case "changes":
    case "files":
    case "comments":
    case "sharing":
      return null;
  }
}
