import type { ComputerClient, Task } from "../../../client";
import { useNavigator, useStage } from "../../shell/navigator";
import { Browser } from "./Browser";
import { BrowserList } from "./BrowserList";
import { openBrowser, openNewBrowser } from "./open";

export { openBrowser, openHostLink, openNewBrowser } from "./open";
export type { BrowserTarget } from "./open";

/** The task's Browsers tab. */
export function BrowsersPanel({
  computer,
  task,
}: {
  computer: ComputerClient;
  task: Task;
}) {
  const navigator = useNavigator();
  const target = { computer, taskId: task.id };
  return (
    <BrowserList
      {...target}
      current={null}
      onOpen={(tab, title) =>
        openBrowser(navigator, title, { ...target, ...tab })
      }
      onNew={(hostId) => openNewBrowser(navigator, { ...target, hostId }, null)}
    />
  );
}

/**
 * One browser session, on the tab an agent is using. For `pushRoot`: a sheet
 * would take the page's drags. `hostId` null is the computer in use.
 */
export function BrowserScreen({
  taskId,
  sessionId,
  hostId,
}: {
  taskId: string;
  sessionId: string;
  hostId: string | null;
}) {
  const stage = useStage();
  return (
    <Browser
      computer={stage.computer}
      taskId={taskId}
      first={{ hostId: hostId ?? stage.hostId, sessionId, tabId: null }}
    />
  );
}
