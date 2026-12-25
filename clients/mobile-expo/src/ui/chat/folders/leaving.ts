import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import {
  droppedRunDirectoriesFromDraft,
  type OwnerTeardownSnapshot,
  snapshotOwnerTeardown,
  worktreeDraftCommitsRebind,
  worktreesLeftByQueueEdit,
} from "@/lib/worktree/owner-teardown-snapshot";
import { seededWorktreeIntentForDisplay } from "@/stores/chats/chat-session-store";
import {
  queuedRowWorktreeIntentAfterEdit,
  queueEditWorktreeIntent,
} from "@/stores/chats/queue-edit-custody";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import { type FolderPlace, folderKey } from "./state";

/** What stops when the chat leaves these folders, read live at the press. */
function held(
  { session, hostId, chat }: FolderPlace,
  directories: readonly string[],
): OwnerTeardownSnapshot {
  const state = session.store.getState();
  return snapshotOwnerTeardown({
    ownerRef: {
      epicId: session.epicId,
      ownerKind: "chat",
      ownerId: session.chatId,
    },
    ownerLabel: chat.title,
    // Changing folders leaves a running turn where it started.
    hasActiveTurn: false,
    // A shell on another computer holds nothing in this one's folders.
    shells: state.managedCommands
      .filter((command) => (command.hostId ?? hostId) === hostId)
      .map((command) => ({
        id: command.id,
        description: command.description,
        command: command.command,
        cwd: command.cwd,
        live:
          command.status.state === "running" ||
          command.status.state === "interrupted",
      })),
    droppedRunDirectories: directories,
    queuedMessageCount: state.queue.items.length,
    backgroundItemCount: state.backgroundItems?.length ?? 0,
  });
}

export function heldByFolder(
  place: FolderPlace,
  binding: WorktreeBinding | null,
  path: string,
): OwnerTeardownSnapshot {
  return held(
    place,
    droppedRunDirectoriesFromDraft({
      binding,
      draft: null,
      removedWorkspacePaths: [path],
    }),
  );
}

const NOBODY: readonly WorktreeBusyHolder[] = [];

/** What sending, or saving the edit, stops because it changes folders. */
export function heldBySend(place: FolderPlace): readonly WorktreeBusyHolder[] {
  const state = place.session.store.getState();
  const binding = state.worktreeBinding;
  const staged = readStagedWorktreeIntent(folderKey(place));
  if (place.edit === null) {
    const draft = { binding, draft: staged };
    return worktreeDraftCommitsRebind(draft)
      ? held(
          place,
          droppedRunDirectoriesFromDraft({
            ...draft,
            removedWorkspacePaths: [],
          }),
        ).holders
      : NOBODY;
  }
  const { queueItemId } = place.edit;
  const row = state.queue.items.find(
    (item) => item.queueItemId === queueItemId,
  );
  if (row?.kind !== "prompt") return NOBODY;
  const own = row.worktreeIntent ?? null;
  const changes =
    state.queuedWorktreeIntentProtocolSupported === true &&
    queueEditWorktreeIntent(staged, own, {
      owed:
        seededWorktreeIntentForDisplay(state.messageDelivery, binding)
          ?.intent ?? null,
      binding,
    }) !== null;
  const left = changes
    ? worktreesLeftByQueueEdit({
        binding,
        editedIntent: queuedRowWorktreeIntentAfterEdit(own, staged),
      })
    : [];
  return left.length === 0 ? NOBODY : held(place, left).holders;
}
