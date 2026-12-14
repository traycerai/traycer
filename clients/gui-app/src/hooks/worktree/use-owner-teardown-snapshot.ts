import { useCallback } from "react";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import {
  peekChatSessionForTile,
  useChatTileSession,
} from "@/components/chat/chat-tile-session-context";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  snapshotOwnerTeardown,
  type OwnerTeardownShell,
  type OwnerTeardownSnapshot,
} from "@/lib/worktree/owner-teardown-snapshot";

export type OwnerTeardownSnapshotArgs = {
  readonly epicId: string;
  readonly hostId: string;
  readonly ownerKind: WorktreeBindingOwnerKind;
  readonly ownerId: string;
  readonly ownerLabel: string;
  readonly hasActiveTurn: boolean;
};

/**
 * Gesture-time snapshot getter. Shells are read from live stores at call
 * time (not picker-open time) so disclosure content is never stale relative
 * to the click.
 */
export function useOwnerTeardownSnapshot(
  args: OwnerTeardownSnapshotArgs,
): (droppedRunDirectories: readonly string[]) => OwnerTeardownSnapshot {
  const { epicId, hostId, ownerKind, ownerId, ownerLabel, hasActiveTurn } =
    args;
  const scope = useChatTileSession();
  return useCallback(
    (droppedRunDirectories: readonly string[]) => {
      const state =
        ownerKind === "chat"
          ? peekChatSessionForTile(getChatSessionRegistry(), scope, {
              epicId,
              chat: ownerId,
              hostId,
            })?.store.getState()
          : undefined;
      return snapshotOwnerTeardown({
        ownerRef: { epicId, ownerKind, ownerId },
        ownerLabel,
        hasActiveTurn,
        shells: collectOwnerShells(state?.managedCommands ?? [], hostId),
        droppedRunDirectories,
        queuedMessageCount: state?.queue.items.length ?? 0,
        backgroundItemCount: state?.backgroundItems?.length ?? 0,
      });
    },
    [epicId, hasActiveTurn, hostId, ownerId, ownerKind, ownerLabel, scope],
  );
}

function collectOwnerShells(
  commands: ChatSessionState["managedCommands"],
  hostId: string,
): readonly OwnerTeardownShell[] {
  const byId = new Map<string, OwnerTeardownShell>();
  for (const command of commands) {
    // A shell on another host holds nothing in this host's worktree.
    if ((command.hostId ?? hostId) !== hostId) continue;
    const live =
      command.status.state === "running" ||
      command.status.state === "interrupted";
    byId.set(command.id, {
      id: command.id,
      description: command.description,
      command: command.command,
      cwd: command.cwd,
      live,
    });
  }
  return [...byId.values()];
}
