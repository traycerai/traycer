import { useCallback, useMemo } from "react";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HistoryTitleRenameRoute } from "@/components/epics/history-title-rename";
import {
  useHistorySelection,
  type HistorySelection,
  type HistorySelectionInput,
} from "@/components/epics/use-history-selection";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  useEpicSetPinned,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { resolveHistoryTitleRequester } from "@/lib/epic-title-requester";
import {
  historyRowEvidence,
  historyRowPeerId,
  type HistoryActionScope,
} from "@/lib/history-composition/history-row-peer";
import { useHostBinding } from "@/lib/host/runtime";
import { useServingPeerHostId } from "@/lib/host/serving-decision";

export interface HistoryRowActions extends HistorySelection {
  /** Provided to the rows as `HistoryTitleRenameContext`. */
  readonly renameRoute: HistoryTitleRenameRoute;
  readonly setPinned: (epicId: string, pinned: boolean) => void;
  readonly pendingSetPinnedEpicIds: ReadonlySet<string>;
}

/**
 * Everything a list of History's tasks can do to them: `useHistorySelection`'s
 * selection, delete and sweep, with rename and pin beside them. Each is sent to
 * the computer that serves the row it was asked on.
 */
export function useHistoryRowActions(
  input: Omit<HistorySelectionInput, "poolConfigured" | "deletePeerId">,
): HistoryRowActions {
  const { items } = input;
  const { currentUserId, hostId } = input.history;
  const poolConfigured = readProcessHostRpcTierPlan().pool !== null;
  const servingPeerId = useServingPeerHostId();
  const selection = useHistorySelection({
    ...input,
    poolConfigured,
    deletePeerId: poolConfigured ? servingPeerId : null,
  });
  const { matchesHistoryScope } = selection;
  const historyBinding = useHostBinding();
  const renameRoute = useMemo(
    () => ({
      scope: {
        userId: currentUserId,
        peerId: servingPeerId,
        listPeerId: hostId,
      },
      resolveRequester: (scope: HistoryActionScope, item: HistoryItem) => {
        if (!matchesHistoryScope(scope)) return null;
        return resolveHistoryTitleRequester(
          historyBinding,
          scope,
          historyRowEvidence(item),
        );
      },
    }),
    [currentUserId, historyBinding, hostId, matchesHistoryScope, servingPeerId],
  );
  const setPinnedMutation = useEpicSetPinned();
  const sendPinned = setPinnedMutation.mutate;
  const pendingSetPinnedEpicIds = usePendingSetPinnedEpicIds();
  const setPinned = useCallback(
    (epicId: string, pinned: boolean) => {
      const item = items.find((row) => row.epicId === epicId);
      if (
        poolConfigured &&
        (item === undefined ||
          !matchesHistoryScope({
            userId: currentUserId,
            peerId: servingPeerId,
            listPeerId: hostId,
          }))
      )
        return;
      const row = item === undefined ? undefined : historyRowEvidence(item);
      const rowPeerId = historyRowPeerId(hostId, servingPeerId, row, false);
      if (poolConfigured && rowPeerId === null) return;
      sendPinned({
        epicId,
        pinned,
        isLocalHome: row?.home === "local",
        hostId: poolConfigured ? rowPeerId : null,
      });
    },
    [
      currentUserId,
      hostId,
      items,
      matchesHistoryScope,
      poolConfigured,
      sendPinned,
      servingPeerId,
    ],
  );
  return { ...selection, renameRoute, setPinned, pendingSetPinnedEpicIds };
}
