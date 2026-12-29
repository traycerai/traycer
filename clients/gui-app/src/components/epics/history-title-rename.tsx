import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { createContext, useCallback, useContext, useRef } from "react";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { useEpicUpdateTitle } from "@/hooks/epic/use-epic-title-mutation";
import {
  readRegisteredTaskTitleBusy,
  runDirectTaskTitleWrite,
  useRegisteredTaskTitleBusy,
} from "@/hooks/epic/use-write-field-busy";
import { useInlineRename } from "@/hooks/ui/use-inline-rename";
import type { HistoryActionScope } from "@/lib/history-composition/history-row-peer";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";

export interface HistoryTitleRenameRoute {
  readonly scope: HistoryActionScope;
  readonly resolveRequester: (
    scope: HistoryActionScope,
    item: HistoryItem,
  ) => HostRequester<HostRpcRegistry> | null;
}

export const HistoryTitleRenameContext =
  createContext<HistoryTitleRenameRoute | null>(null);

/**
 * Saves a row's new title. An edit starts with `begin`, and is dropped if the
 * account or the computer the list was read from has changed by its `commit`.
 */
export function useHistoryTitleCommit(item: HistoryItem) {
  const route = useContext(HistoryTitleRenameContext);
  const draftScope = useRef<HistoryActionScope | null>(null);
  const { mutateAsync: renameEpicTitle } = useEpicUpdateTitle();
  const epicId = item.epicId;
  const commit = useCallback(
    (title: string) => {
      const scope = draftScope.current;
      draftScope.current = null;
      if (route === null || scope === null || item.taskType === "phase") return;
      // An edit opened before a move started still commits on blur or Enter.
      if (useTaskMoveDialogStore.getState().frozenTasks.has(epicId)) return;
      // A draft can outlive cloud write permission. Local-home rows need no cloud capability.
      if (
        item.isLocalHome !== true &&
        !authorizesCloudCapability(useAuthStore.getState().status)
      ) {
        return;
      }
      const requester = route.resolveRequester(scope, item);
      if (requester === null) return;
      void runDirectTaskTitleWrite(epicId, () =>
        renameEpicTitle({
          requester,
          epicDelta: { id: epicId, title, updatedAt: Date.now() },
        }),
      ).catch(() => undefined);
    },
    [epicId, item, renameEpicTitle, route],
  );
  return {
    begin: () => {
      draftScope.current = route?.scope ?? null;
    },
    commit,
  };
}

export function useHistoryTitleRename(item: HistoryItem, canEdit: boolean) {
  const { begin, commit } = useHistoryTitleCommit(item);
  const epicId = item.epicId;
  const titleBusy = useRegisteredTaskTitleBusy(epicId);
  const { startEditing, ...rename } = useInlineRename({
    value: item.title,
    canEdit,
    isBlocked: () => readRegisteredTaskTitleBusy(epicId),
    onCommit: commit,
  });
  return {
    ...rename,
    titleBusy,
    startEditing: () => {
      if (rename.isEditing) return;
      begin();
      startEditing();
    },
  };
}
