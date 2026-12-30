import { useState } from "react";
import { useBoundedOwnerRead } from "./use-chat-tile-load-wait";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { chatEditorRecovery, type EditorWait } from "./chat-editor-recovery";
import { doorStateRefusesForGood } from "@traycer-clients/shared/host-transport/host-door-state";
import { useStoreWithEqualityFn } from "zustand/traditional";
import {
  sameRecoveries,
  useSelectionAuthorityStore,
  selectionAuthorityReader,
} from "@/stores/host/selection-authority-store";
import { useStore } from "zustand";
import type { QueuedMessageStages } from "@/components/chat/queued-message-stages";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  actingPermissionRole,
  taskRefusesAccess,
} from "@/stores/epics/open-epic/task-access";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { isStartedHostEntry } from "@/lib/chats/chat-owner-pool-state";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import {
  type CopyOwnerRead,
  useAccessCheckAvailable,
  useComputerReturnPossible,
  useExistingChatSessionHandle,
} from "@/lib/registries/chat-session-registry";

/** An open chat that lost its computer, as distinct from opening an offline copy. */
export function useChatComputerReturn(
  chat: {
    readonly epicId: string;
    readonly chatId: string;
    readonly ownerHostId: string;
    readonly ownerRead: CopyOwnerRead;
    readonly ownerUserId: string | undefined;
    readonly handle: { readonly userId: string | null } | null;
  },
  ownerRefusesStore: boolean,
) {
  const { epicId, chatId, ownerUserId, handle } = chat;
  const hostId =
    !ownerRefusesStore &&
    ownerUserId !== undefined &&
    handle?.userId === ownerUserId
      ? chat.ownerHostId
      : null;
  const previous = useExistingChatSessionHandle(epicId, chatId, hostId);
  const possible = useComputerReturnPossible(previous);
  const canReturn = useComputerLeaseAllowsReturn(hostId, "copy");
  const warm =
    possible &&
    canReturn &&
    previous?.servingHostId === hostId &&
    previous.userId === ownerUserId;
  const ownerRead = useBoundedOwnerRead(
    warm ? "pending" : chat.ownerRead,
    JSON.stringify([epicId, chatId, chat.ownerHostId, ownerUserId]),
  );
  return { returning: warm && ownerRead === "pending", ownerRead };
}

/** Only a session already shown in this tile can bridge a loss. */
export function useRecoveringComputer(
  hostId: string | null,
  handle: ChatSessionStoreHandle | null,
  sessionOpen: boolean,
) {
  const removed = useSelectionAuthorityStore(
    (state) =>
      hostId !== null && fleetConfirmsHostAbsent(state.fleetMembership, hostId),
  );
  const door = useHostDoorState(hostId);
  const [wait, setWait] = useState<EditorWait<ChatSessionStoreHandle>>({
    local: null,
    held: null,
  });
  const result = chatEditorRecovery(wait, {
    hostId,
    handle,
    entry: useHostDirectoryEntry(hostId),
    leaseReady: useHostLease(hostId)?.status === "ready",
    sessionOpen,
    allowed: !removed && (door === null || !doorStateRefusesForGood(door.kind)),
    // Keep every deadline in order: a tile can still be pinned to an earlier loss.
    recoveries: useStoreWithEqualityFn(
      selectionAuthorityReader,
      (state) =>
        state.editorRecoveries.filter((entry) => entry.hostId === hostId),
      sameRecoveries,
    ),
  });
  const { held, local } = result;
  if (held !== wait.held || local !== wait.local) setWait({ held, local });
  return result;
}

/** A resting sandbox must keep its Start action, even with a retained lease. */
export function useComputerLeaseAllowsReturn(
  hostId: string | null,
  view: "live" | "copy",
): boolean {
  const computer = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  const { recovering } = useRecoveringComputer(hostId, null, false);
  if (view === "live" && recovering && !isStartedHostEntry(computer))
    return true;
  return (
    computer !== null &&
    !isStartedHostEntry(computer) &&
    // The copy can explain a missing lease during discovery. Only an actual
    // lease can hold off the actions that replace a live editor.
    (lease === null ? view === "copy" : lease.status !== "dead")
  );
}

export function useChatAccessDenial(
  handle: ChatSessionStoreHandle,
): QueuedMessageStages["accessDenial"] {
  const denied = useStore(
    handle.store,
    (state) =>
      state.snapshotLoaded && state.fatalClose?.code === "EPIC_ACCESS_DENIED",
  );
  const canEdit = useMaybeEpicStore(
    (task) =>
      !taskRefusesAccess(task) && isEditableRole(actingPermissionRole(task)),
    false,
  );
  const viewer = useAuthStore(signedInUserId);
  const available = useAccessCheckAvailable(handle);
  const door = useHostDoorState(denied ? (handle.servingHostId ?? null) : null);
  if (!denied) return null;
  return canEdit && viewer === handle.userId && door === null && available
    ? "unconfirmed"
    : "lost";
}
