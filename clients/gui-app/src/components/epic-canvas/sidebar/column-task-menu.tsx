import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pencil, UserPlus } from "lucide-react";
import { TaskPanelMoreMenu } from "@/components/task-bots/task-panel/task-panel";
import { useTaskPanelViewReachable } from "@/components/task-bots/task-panel/task-panel-open";
import { useHeaderTabTitle } from "@/components/layout/tabs/header-tab-presentation";
import { TaskPinDropdownItem } from "@/components/layout/tabs/tab-strip-context-menu";
import { useTaskPinDispatch } from "@/components/layout/tabs/tab-strip-controller";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { usePendingSetPinnedEpicIds } from "@/hooks/epic/use-epic-set-pinned-mutation";
import {
  useEpicTaskPinnedStates,
  useRetryUnansweredTaskPinReading,
  type TaskPinnedState,
} from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { HeaderTab } from "@/stores/tabs/types";
import { useHeaderTabForRef } from "@/stores/tabs/use-header-tabs";

/** The task title's inline rename, as the menu starts it. */
export interface ColumnTaskRename {
  readonly start: () => void;
  readonly busy: boolean;
}

interface PinRequest {
  readonly epicId: string;
  readonly pinned: boolean;
  readonly displayName: string;
  readonly reading: TaskPinnedState | null;
}

const NO_READINGS: ReadonlyMap<string, TaskPinnedState> = new Map();

/** The task's menu at the head of the column, led by the task's own rows. */
export function ColumnTaskMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  /** `null` where the title is not drawn, or not the person's to change. */
  readonly rename: ColumnTaskRename | null;
}): ReactNode {
  const { epicId, tabId, rename } = props;
  const [pinRequest, setPinRequest] = useState<PinRequest | null>(null);
  return (
    <>
      <TaskPanelMoreMenu
        epicId={epicId}
        tabId={tabId}
        renderTaskItems={(afterClose) => (
          <>
            {rename === null ? null : (
              <DropdownMenuItem
                data-testid="task-panel-more-rename"
                disabled={rename.busy}
                onSelect={() => afterClose(rename.start)}
              >
                <Pencil className="size-4" />
                Rename
              </DropdownMenuItem>
            )}
            <ShareTaskItem tabId={tabId} />
            <PinTaskItem tabId={tabId} onRequest={setPinRequest} />
          </>
        )}
      />
      {pinRequest === null ? null : <TaskPinRequest request={pinRequest} />}
    </>
  );
}

/** Sends a pin pressed in the menu, which its toast, with Undo, outlives. */
function TaskPinRequest(props: { readonly request: PinRequest }): ReactNode {
  const { request } = props;
  const onSetTaskPinned = useTaskPinDispatch(NO_READINGS);
  const sent = useRef<PinRequest | null>(null);
  useEffect(() => {
    if (sent.current === request) return;
    sent.current = request;
    onSetTaskPinned(
      request.epicId,
      request.pinned,
      request.displayName,
      request.reading,
    );
  }, [onSetTaskPinned, request]);
  return null;
}

/** Opens the Sharing panel; absent while the person has it switched off. */
function ShareTaskItem(props: { readonly tabId: string }): ReactNode {
  if (!useTaskPanelViewReachable("sharing")) return null;
  return (
    <DropdownMenuItem
      data-testid="task-panel-more-share"
      onSelect={() => {
        useLeftPanelStore
          .getState()
          .setActivePanelIdAndExpand(props.tabId, "sharing");
      }}
    >
      <UserPlus className="size-4" />
      Share…
    </DropdownMenuItem>
  );
}

function PinTaskItem(props: {
  readonly tabId: string;
  readonly onRequest: (request: PinRequest) => void;
}): ReactNode {
  const tab = useHeaderTabForRef({ kind: "epic", id: props.tabId });
  if (tab?.kind !== "epic") return null;
  return <PinTabTaskItem tab={tab} onRequest={props.onRequest} />;
}

/** Mounted with the open menu, so a closed one asks no host for the pin. */
function PinTabTaskItem(props: {
  readonly tab: Extract<HeaderTab, { kind: "epic" }>;
  readonly onRequest: (request: PinRequest) => void;
}): ReactNode {
  const { tab, onRequest } = props;
  const { epicId } = tab;
  const { displayName } = useHeaderTabTitle(tab);
  const epicIds = useMemo(() => [epicId], [epicId]);
  const reading = useEpicTaskPinnedStates(epicIds).get(epicId) ?? null;
  const pending = usePendingSetPinnedEpicIds().has(epicId);
  const retryUnanswered = useRetryUnansweredTaskPinReading(epicIds);
  useEffect(() => {
    retryUnanswered(epicId);
  }, [epicId, retryUnanswered]);
  return (
    <TaskPinDropdownItem
      tab={tab}
      reading={reading}
      pending={pending}
      onSetPinned={(pinned, addressed) =>
        onRequest({ epicId, pinned, displayName, reading: addressed })
      }
    />
  );
}
