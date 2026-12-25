import { useCallback } from "react";
import { replaceEqualDeep, useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  pressedSignInEnded,
  useHandOverFromClient,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import type { HostRpcRegistry } from "@/lib/host";
import {
  endKeptSave,
  keepSave,
  type KeptChange,
  type KeptSave,
  type KeptSaves,
} from "@/lib/environment/kept-saves";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { toastSaveNotPickedUp } from "@/lib/host/host-write-notice";
import { hostQueryKeys } from "@/lib/query-keys";
import { onReadAfterNow, readNow } from "@/lib/query/read-after-now";

/** The longest a saved value is drawn without the computer having it. */
const KEPT_LIMIT_MS = 30_000;

export interface SavedOnComputer {
  /** Named for `hostId`: it stays that computer's when the page moves on. */
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly environmentId: string;
  /** Its sign-in hands the save over, and is told how that went. */
  readonly pressed: PressedCloudSave;
}

export type KeepSave<List> = (
  saved: SavedOnComputer,
  change: KeptChange<List>,
) => void;

/**
 * Hands a save the service took to the computer whose list the page draws, and
 * draws the saved value over that list until a read begun after the computer
 * said it applied it. Nothing waits for the computer. One that didn't apply it,
 * or took too long, shows what it has, and the person is told.
 */
export function useKeepSave<List>(kept: KeptSaves<List>): KeepSave<List> {
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const handOver = useHandOverFromClient();
  return useCallback(
    ({ client, hostId, environmentId, pressed }, { row, show, alsoRead }) => {
      if (pressedSignInEnded(pressed)) return;
      const save: KeptSave<List> = { hostId, viewerId, row, show };
      const read = (method: keyof HostRpcRegistry & string): Promise<void> =>
        queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            readServingTierHostId(method, hostId, null, null),
            method,
          ),
        });
      const readAgain = (): Promise<void> => {
        for (const method of alsoRead)
          if (method !== kept.method) void read(method);
        return read(kept.method);
      };
      // Whether the list answered in time to a read begun after now, whoever
      // starts it: the computer reports an applied save as a new revision, and
      // that cancels a read already out and starts another.
      const listAnswered = async (limit: Promise<false>): Promise<boolean> => {
        const answer = Promise.withResolvers<true>();
        const { queryHash } = queryClient.defaultQueryOptions({
          queryKey: kept.listKey(hostId),
        });
        const stop = onReadAfterNow({
          queryClient,
          queryHash,
          onAnswer: () => answer.resolve(true),
        });
        readNow({ queryClient, queryHash, refetch: () => void readAgain() });
        return Promise.race([answer.promise, limit]).finally(stop);
      };
      const lacksSave = (): boolean => {
        const list = queryClient.getQueryData<List>(kept.listKey(hostId));
        return (
          list === undefined || replaceEqualDeep(list, show(list)) !== list
        );
      };
      const follow = async (): Promise<void> => {
        const outOfTime = new Promise<false>((resolve) => {
          setTimeout(() => resolve(false), KEPT_LIMIT_MS);
        });
        const applied = await Promise.race([
          handOver(client, environmentId),
          outOfTime,
        ]);
        const answered = applied && (await listAnswered(outOfTime));
        const ended = endKeptSave(kept, save);
        if (answered) return;
        await readAgain();
        // The computer said it has the save: only its list is late.
        if (applied) return;
        // A later save of the setting speaks for itself.
        if (!ended || !lacksSave()) return;
        if (!pressedSignInEnded(pressed) || pressed.notice.shows())
          toastSaveNotPickedUp(client.getActiveHost()?.label ?? null, hostId);
      };
      keepSave(kept, save);
      void follow();
    },
    [handOver, kept, queryClient, viewerId],
  );
}

/** A computer's own answer, with the saves it may not have yet. */
export function useWithKeptSaves<List>(
  kept: KeptSaves<List>,
  hostId: string | null,
): (list: List) => List {
  const viewerId = useCloudChatViewerId();
  const saves = useStore(kept.store);
  return useCallback(
    (list) =>
      saves
        .filter((save) => save.hostId === hostId && save.viewerId === viewerId)
        .reduce((drawn, save) => save.show(drawn), list),
    [hostId, saves, viewerId],
  );
}

/** Whether the computer may not have a save of `row` yet. */
export function useIsKept<List>(
  kept: KeptSaves<List>,
  hostId: string | null,
): (row: string) => boolean {
  const viewerId = useCloudChatViewerId();
  const saves = useStore(kept.store);
  return (row) =>
    saves.some(
      (save) =>
        save.hostId === hostId &&
        save.viewerId === viewerId &&
        save.row === row,
    );
}
