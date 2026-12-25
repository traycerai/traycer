import { useLayoutEffect, type ReactNode } from "react";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { holdEpicSession } from "@/lib/epics/epic-parking-open-tabs";
import { EpicSessionProvider } from "@/providers/epic-session-provider";

/**
 * Holds a task open for a window over Settings, as the task's tab would, for
 * as long as it is drawn. `holderId` must be unique across windows.
 */
export function HeldTaskSession(props: {
  readonly taskId: string;
  readonly holderId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { taskId, holderId } = props;
  useLayoutEffect(() => {
    const release = holdEpicSession(taskId, holderId);
    setEpicSurfaceVisibility(taskId, holderId, true);
    return () => {
      setEpicSurfaceVisibility(taskId, holderId, false);
      release();
    };
  }, [taskId, holderId]);
  return (
    <EpicSessionProvider epicId={taskId} tabId={holderId}>
      <EpicViewTabContext.Provider value={holderId}>
        {props.children}
      </EpicViewTabContext.Provider>
    </EpicSessionProvider>
  );
}
