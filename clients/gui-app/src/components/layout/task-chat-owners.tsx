import {
  memo,
  useCallback,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useHoldTaskChats } from "@/hooks/chats/use-hold-task-chats";
import {
  getEpicSessionController,
  type EpicSessionTabSnapshot,
} from "@/lib/registries/epic-session-controller";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { HeaderTab } from "@/stores/tabs/types";

/**
 * Holds the chats each open task has a use for ({@link useHoldTaskChats}) once
 * per task, on screen or not, since a task's marks show while another is in
 * front. It reads through the session one of the task's tabs already has, and
 * opens none: a parked task has none, so nothing is read for it.
 */
export function TaskChatOwners(props: {
  readonly tabs: ReadonlyArray<HeaderTab>;
}): ReactNode {
  const { tabs } = props;
  const tabIdsByTask = useMemo(() => {
    const byTask = new Map<string, string[]>();
    for (const tab of tabs) {
      if (tab.kind !== "epic") continue;
      const tabIds = byTask.get(tab.epicId);
      if (tabIds === undefined) byTask.set(tab.epicId, [tab.id]);
      else tabIds.push(tab.id);
    }
    return byTask;
  }, [tabs]);
  return [...tabIdsByTask].map(([epicId, tabIds]) => (
    <TaskChatOwner key={epicId} epicId={epicId} tabIds={tabIds} />
  ));
}

function TaskChatOwner(props: {
  readonly epicId: string;
  readonly tabIds: ReadonlyArray<string>;
}): ReactNode {
  const { epicId, tabIds } = props;
  const controller = getEpicSessionController();
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  // Any of the tabs: every tab of a task shares its session.
  const snapshot = useSyncExternalStore(
    subscribe,
    (): EpicSessionTabSnapshot | null =>
      tabIds
        .map((tabId) => controller.readTabSnapshot(epicId, tabId))
        .find(({ handle }) => handle !== null) ?? null,
  );
  if (snapshot === null || snapshot.handle === null) return null;
  return (
    <EpicSessionContext value={snapshot.handle}>
      <EpicSessionHostClientContext value={snapshot.sessionHostClient}>
        <HeldTaskChats handle={snapshot.handle} />
      </EpicSessionHostClientContext>
    </EpicSessionContext>
  );
}

/** Its own component, so what it follows re-renders nothing else. */
const HeldTaskChats = memo(function HeldTaskChats(props: {
  readonly handle: OpenEpicStoreHandle;
}): ReactNode {
  useHoldTaskChats(props.handle);
  return null;
});
