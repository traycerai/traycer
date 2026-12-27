import { useState } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { doorStateRefusesForGood } from "@traycer-clients/shared/host-transport/host-door-state";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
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
  useAccessCheckAvailable,
  useComputerReturnPossible,
  useExistingChatSessionHandle,
} from "@/lib/registries/chat-session-registry";

export const CHAT_COMPUTER_RETURN =
  "Reconnecting to your computer. Sending is paused.";

/** An open chat that lost its computer, as distinct from opening an offline copy. */
export function useChatComputerReturn(
  chat: {
    readonly epicId: string;
    readonly chatId: string;
    readonly ownerHostId: string;
    readonly ownerUserId: string | undefined;
    readonly handle: { readonly userId: string | null } | null;
  },
  ownerRefusesStore: boolean,
): boolean {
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
  return (
    possible &&
    canReturn &&
    previous?.servingHostId === hostId &&
    previous.userId === ownerUserId
  );
}

/** Only a session already shown in this tile can bridge a loss. */
export function useRecoveringComputer(hostId: string | null): boolean {
  const door = useHostDoorState(hostId);
  const lease = useHostLease(hostId);
  const listed = useHostDirectoryEntry(hostId) !== null;
  // Stay with this window's original loss until its row and lease are
  // both back. Another window may reconnect and restart in the meantime.
  const [held, setHeld] = useState<{ hostId: string; deadline: number } | null>(
    null,
  );
  const waiting =
    held?.hostId === hostId && !(listed && lease?.status === "ready");
  const recovery = useSelectionAuthorityStore(
    (state) =>
      state.editorRecoveries.findLast(
        (entry) =>
          entry.hostId === hostId &&
          (!waiting || entry.deadline === held.deadline),
      )?.deadline ?? null,
  );
  const allowed = door === null || !doorStateRefusesForGood(door.kind);
  if (!waiting && held !== null) setHeld(null);
  if (
    !waiting &&
    allowed &&
    hostId !== null &&
    recovery !== null &&
    !(listed && lease?.status === "ready")
  )
    setHeld({ hostId, deadline: recovery });
  return allowed && recovery !== null;
}

function computerTeam(entry: HostDirectoryEntry | null): string | null {
  return entry?.owner?.kind === "team" ? entry.owner.id : null;
}

function sameComputerOnRelay(
  entry: HostDirectoryEntry,
  teamId: string,
): boolean {
  return (
    entry.kind === "remote" &&
    computerTeam(entry) === teamId &&
    !isStartedHostEntry(entry)
  );
}

// Discovery may briefly advertise the same team computer over the relay
// while its local process restarts. Do not acquire a different transport
// for that row or treat it as a replacement for the editor's local session.
export function useTransientRelayEntry(
  hostId: string,
  handle: ChatSessionStoreHandle | null,
  waiting: boolean,
): boolean {
  const entry = useHostDirectoryEntry(hostId);
  const [local, setLocal] = useState<{
    handle: ChatSessionStoreHandle;
    teamId: string;
  } | null>(null);
  const teamId = computerTeam(entry);
  const same = local !== null && local.handle === handle;
  if (entry?.kind === "local" && handle !== null && teamId !== null) {
    if (!same || local.teamId !== teamId) setLocal({ handle, teamId });
    return false;
  }
  const hold =
    waiting &&
    same &&
    (entry === null || sameComputerOnRelay(entry, local.teamId));
  if (!hold && local !== null) setLocal(null);
  return hold && entry !== null;
}

/** A resting sandbox must keep its Start action, even with a retained lease. */
export function useComputerLeaseAllowsReturn(
  hostId: string | null,
  view: "live" | "copy",
): boolean {
  const computer = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  const recovering = useRecoveringComputer(hostId);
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
