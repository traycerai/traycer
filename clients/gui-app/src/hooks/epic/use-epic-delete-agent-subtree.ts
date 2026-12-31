import { useRef } from "react";
import type { DeleteChatResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useEpicDeleteChatInBatch } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { agentSubtreeDeleteIds } from "@/lib/epic-tree-cascade";
import {
  agentSubtreeDeleteBlockedReason,
  hasChatThatStaysUnder,
  agentSubtreeDeleteTargets,
  isDeleteTargetSandboxAway,
} from "@/lib/epics/agent-subtree-delete";
import { prepareAgentDelete } from "@/lib/epics/prepare-agent-delete";
import { epicMutationKeys } from "@/lib/query-keys";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  pressEndedError,
  sendOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * A caller's own check before each delete, against the task as it is then:
 * why the delete must stop before `remainingIds` (the chats not deleted yet,
 * in order), or `null` to go on.
 */
export type SubtreeDeleteRecheck = (
  state: OpenEpicState,
  remainingIds: readonly string[],
) => string | null;

interface SubtreeDeleteInput {
  readonly nodeId: string;
  readonly confirmedIds: readonly string[];
  readonly recheck: SubtreeDeleteRecheck | null;
  /** Filled in as each delete goes through. */
  readonly deletedIds: Set<string>;
}

/** What a subtree delete did. */
export interface SubtreeDeleteResult {
  /** Every chat was deleted. */
  readonly complete: boolean;
  /**
   * The chats whose delete its host took, also when the run stopped
   * partway: confirmed, or accepted and not confirmed yet.
   */
  readonly deletedIds: ReadonlySet<string>;
  /** Why it stopped; null when it didn't, or when another run is going. */
  readonly error: Error | null;
}

const DELETE_METHOD = "epic.deleteChat";
const DELETE_UNCONFIRMED = "Couldn't confirm deletion.";

/**
 * Whether another computer deleted the chat for `hostId`, and not for one it
 * has moved to, which still has to take the delete.
 */
function deletedForOwner(
  response: DeleteChatResponse,
  hostId: string | null,
): boolean {
  return response.deleted && (response.ownerHostId ?? hostId) === hostId;
}

function failDeletion(write: WritePress, message: string): never {
  if (writePressEnded(write))
    throw pressEndedError(write, DELETE_METHOD, message, null);
  throw new Error(message);
}

/**
 * Reuse the single-agent mutations and bookkeeping in child-before-parent order.
 * The dialog renders one progress error; members suppress individual error toasts.
 * Each delete waits for the one before it, and goes out only on the sign-in
 * the person pressed on.
 */
export function useEpicDeleteAgentSubtree() {
  const handle = useOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const deleteChat = useEpicDeleteChatInBatch();
  const running = useRef(false);
  const press = useWritePress();
  const mutation = usePressCapturedMutation<
    void,
    Error,
    SubtreeDeleteInput,
    WritePress
  >(press, {
    mutationKey: epicMutationKeys.deleteAgentSubtree(),
    retry: false,
    mutationFn: (input, write) =>
      failedOnPress(write, DELETE_METHOD, DELETE_UNCONFIRMED, () =>
        deleteSubtreeOnPress(input, write),
      ),
  });
  async function deleteSubtreeOnPress(
    { nodeId, confirmedIds, recheck, deletedIds }: SubtreeDeleteInput,
    write: WritePress,
  ): Promise<void> {
    const state = handle.store.getState();
    const ids = agentSubtreeDeleteIds(state.tree, nodeId);
    const confirmed = new Set(confirmedIds);
    if (ids.length !== confirmed.size || ids.some((id) => !confirmed.has(id))) {
      throw new Error(
        "The nested agents changed. Review the updated count and try again.",
      );
    }
    const blockedReason = agentSubtreeDeleteBlockedReason(
      { state, epicId: handle.epicId, sessionHostId },
      ids,
    );
    if (blockedReason !== null) throw new Error(blockedReason);
    const targets = agentSubtreeDeleteTargets(state, ids, sessionHostId);
    let deletedCount = 0;
    for (const target of targets) {
      // A member can start working or lose its route while an earlier delete waits.
      const now = handle.store.getState();
      const remaining = ids.slice(deletedCount);
      const reason =
        agentSubtreeDeleteBlockedReason(
          { state: now, epicId: handle.epicId, sessionHostId },
          remaining,
        ) ??
        (recheck === null ? null : recheck(now, remaining)) ??
        // A chat moved under it while an earlier delete waited stays: its
        // parent is not deleted from under it. Last, so a caller's own
        // reason for the same change is the one said.
        (hasChatThatStaysUnder(now, target.id, deletedIds)
          ? `“${target.name}” has a chat under it that isn't being deleted.`
          : null);
      if (reason !== null) {
        failDeletion(
          write,
          `Deleted ${deletedCount} of ${targets.length} agents; stopped at “${target.name}”: ${reason}`,
        );
      }
      // Read before the delete goes out: a sandbox that wakes meanwhile did
      // not take this one itself.
      const sandboxAway = isDeleteTargetSandboxAway(target);
      const rollback = prepareAgentDelete(target.id);
      const progress = `Deleted ${deletedCount} of ${targets.length} agents; stopped at “${target.name}”: `;
      // Results are dependent: never delete a parent after a child's refusal.
      const response = await failedOnPress(
        write,
        DELETE_METHOD,
        `${progress}${DELETE_UNCONFIRMED}`,
        () =>
          sendOnPress(
            write,
            DELETE_METHOD,
            `${progress}${DELETE_UNCONFIRMED}`,
            () =>
              deleteChat.mutateAsync({
                epicId: handle.epicId,
                chatId: target.id,
                hostId: target.hostId,
              }),
          ),
      ).catch((error: unknown) => {
        rollback();
        // The press's own failure, in the dialog's words for it.
        if (error instanceof SettingsSaveSignInEndedError)
          throw pressEndedError(
            write,
            DELETE_METHOD,
            `${progress}${DELETE_UNCONFIRMED}`,
            error.answer,
          );
        const reason =
          error instanceof Error ? error.message : DELETE_UNCONFIRMED;
        throw new Error(`${progress}${reason}`);
      });
      if (
        response.outcome === "requested" &&
        !(sandboxAway && deletedForOwner(response, target.hostId))
      ) {
        if (response.deleted) deletedIds.add(target.id);
        else rollback();
        failDeletion(
          write,
          `${progress}Deletion was requested on its host and is not confirmed yet.`,
        );
      }
      if (!response.deleted) {
        rollback();
        failDeletion(write, `${progress}Deletion was refused.`);
      }
      deletedCount += 1;
      deletedIds.add(target.id);
    }
  }
  const deleteSubtree = (
    nodeId: string,
    confirmedIds: readonly string[],
    recheck: SubtreeDeleteRecheck | null,
  ): Promise<SubtreeDeleteResult> => {
    const deletedIds = new Set<string>();
    if (running.current)
      return Promise.resolve({ complete: false, deletedIds, error: null });
    running.current = true;
    return mutation
      .mutateAsync({ nodeId, confirmedIds, recheck, deletedIds })
      .then(
        () => ({ complete: true, deletedIds, error: null }),
        (error: Error) => ({ complete: false, deletedIds, error }),
      )
      .finally(() => {
        running.current = false;
      });
  };
  return { mutation, deleteSubtree };
}
