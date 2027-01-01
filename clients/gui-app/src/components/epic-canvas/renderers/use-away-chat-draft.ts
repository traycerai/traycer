import { computerNameFromLabel } from "@/lib/host/host-name";
import { useCallback, useState, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { doorStateRefusesForGood } from "@traycer-clients/shared/host-transport/host-door-state";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  effectiveChatAccessVerdict,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
/** A pool reader may keep this occurrence's draft input, never its send authority.
 * Remember only which editor was open. A cold read of a copy grants nothing. */
interface DraftInput {
  readonly handle: ChatSessionStoreHandle | null;
  readonly owner: ChatSessionStoreHandle | null;
  readonly hostId: string;
  readonly snapshotOwner: string | null;
  readonly canEditTask: boolean;
  readonly onSandbox: boolean;
  readonly sandboxLine: boolean;
  readonly snapshotLoaded: boolean;
  readonly identityMismatch: boolean;
  readonly hostCannotOpen: boolean;
  readonly closed: boolean;
  readonly missing: boolean;
  readonly writable: boolean;
  readonly away: boolean;
}
function eligible(input: DraftInput) {
  return (
    input.canEditTask &&
    !input.onSandbox &&
    !input.sandboxLine &&
    input.snapshotLoaded &&
    !input.identityMismatch &&
    !input.hostCannotOpen &&
    !input.closed &&
    !input.missing
  );
}

function nextScope(
  input: DraftInput,
  opened: string | null,
  scope: string | null,
) {
  const { handle, hostId, snapshotOwner } = input;
  if (input.writable && handle?.servingHostId === hostId) return scope;
  if (
    handle?.servingHostId === POOL_HOST_ID &&
    handle.poolOwnerUserId === snapshotOwner &&
    opened === scope
  )
    return opened;
  return null;
}

export function useAwayChatDraft(input: DraftInput): string | null {
  const { handle, owner, hostId, snapshotOwner } = input;
  const generation = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const viewer = useAuthStore(signedInUserId);
  const removed = useSelectionAuthorityStore((state) =>
    fleetConfirmsHostAbsent(state.fleetMembership, hostId),
  );
  const door = useHostDoorState(hostId);
  const refused = useSyncExternalStore(
    useCallback(
      (notify: () => void) =>
        owner?.store.subscribe(notify) ?? (() => undefined),
      [owner],
    ),
    () => {
      if (owner === null) return false;
      const state = owner.store.getState();
      const verdict = effectiveChatAccessVerdict(state);
      return (
        state.fatalClose !== null ||
        verdict.kind === "refused" ||
        verdict.kind === "inapplicable"
      );
    },
  );
  const [opened, setOpened] = useState<string | null>(null);
  const scope =
    handle !== null &&
    handle.userId === viewer &&
    snapshotOwner !== null &&
    eligible(input) &&
    !removed &&
    !refused &&
    (door === null || !doorStateRefusesForGood(door.kind))
      ? JSON.stringify([
          generation,
          viewer,
          handle.epicId,
          handle.chatId,
          hostId,
          snapshotOwner,
        ])
      : null;
  const next = nextScope(input, opened, scope);
  if (opened !== next) setOpened(next);
  const entry = useHostDirectoryEntry(hostId);
  if (!input.away || next === null) return null;
  // An empty label keeps the draft but suppresses the computer notice.
  const label = entry?.label ?? "This computer";
  return label === "" ? label : computerNameFromLabel(label, hostId);
}
