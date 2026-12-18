import { useCallback } from "react";
import { toast } from "sonner";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  epicPinDispatchAdmitted,
  useEpicSetPinned,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useHostClient } from "@/lib/host";
import type { ClosedPinnedUnpinInput } from "./pinned-task-row";

/** The task a `epic.listPinned` entry names: an epic, or a phase. */
export function listTaskIdOf(task: ListTaskLight): string {
  return task.epic?.light?.id ?? task.phase?.light?.id ?? "";
}

/**
 * The computer an unpin of a pinned task is sent to: the peer that answered
 * `epic.listPinned`, for a local pin and whenever a pool is configured, and
 * otherwise none (the app-wide host).
 */
export function pinnedRowHostId(
  isLocal: boolean,
  pinnedPeerId: string | null,
): string | null {
  return isLocal || readProcessHostRpcTierPlan().pool !== null
    ? pinnedPeerId
    : null;
}

/**
 * Unpins a pinned task that is not open here and confirms it in a toast with
 * Undo. Held by something that stays mounted (the task list, the close
 * bridge), so the mutation observer is still subscribed when the write
 * succeeds after the row that asked for it has gone.
 */
export function useUnpinPinnedTask(): (input: ClosedPinnedUnpinInput) => void {
  const hostClient = useHostClient();
  const { mutate: setEpicPinned } = useEpicSetPinned();
  return useCallback(
    (input) => {
      const variables = {
        epicId: input.epicId,
        pinned: false,
        isLocalHome: input.isLocalHome,
        hostId: input.dispatchHostId,
      };
      if (!epicPinDispatchAdmitted(variables, hostClient.getActiveHostId())) {
        return;
      }
      setEpicPinned(variables, {
        onSuccess: () => {
          toast.success(`Unpinned “${input.title}”`, {
            action: {
              label: "Undo",
              onClick: () => {
                const undo = {
                  epicId: input.epicId,
                  pinned: true,
                  isLocalHome: input.isLocalHome,
                  hostId: input.dispatchHostId,
                };
                if (
                  !epicPinDispatchAdmitted(undo, hostClient.getActiveHostId())
                ) {
                  return;
                }
                setEpicPinned(undo);
              },
            },
          });
        },
      });
    },
    [hostClient, setEpicPinned],
  );
}
