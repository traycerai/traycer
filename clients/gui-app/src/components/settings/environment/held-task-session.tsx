import { useLayoutEffect, type ReactNode } from "react";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { useEpicParked } from "@/lib/epics/epic-parking";
import { holdEpicSession } from "@/lib/epics/epic-parking-open-tabs";
import { EpicSessionGate } from "@/providers/epic-session-gate";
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
        <EpicSessionGate fallback={null}>
          <TaskChatsRead taskId={taskId} />
        </EpicSessionGate>
        {props.children}
      </EpicViewTabContext.Provider>
    </EpicSessionProvider>
  );
}

/**
 * Keeps the task's chats read, as the task's own page does. A task that has no
 * page here would otherwise never learn which bots it has.
 */
function TaskChatsRead({ taskId }: { readonly taskId: string }): ReactNode {
  return useEpicParked(taskId) ? null : <TaskChatsReader taskId={taskId} />;
}

function TaskChatsReader({ taskId }: { readonly taskId: string }): ReactNode {
  useEpicSyncChatRecords(taskId);
  return null;
}
