import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { EditorRecovery } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { hostTransportKeyFor } from "@/lib/host/transport-key";
import { isStartedHostEntry } from "@/lib/chats/chat-owner-pool-state";

interface LocalEditor<T> {
  readonly handle: T;
  readonly teamId: string | null;
}

export interface EditorWait<T> {
  readonly local: LocalEditor<T> | null;
  readonly held: EditorRecovery | null;
}

function localEditor<T>(
  previous: LocalEditor<T> | null,
  handle: T | null,
  entry: HostDirectoryEntry | null,
): LocalEditor<T> | null {
  if (handle === null) return null;
  const same = previous?.handle === handle;
  if (entry === null) return same ? previous : null;
  if (isStartedHostEntry(entry)) return null;
  // A personal computer can also lose its directory row before its open
  // stream goes away. Only a known team can follow a change to relay.
  const teamId = entry.owner?.kind === "team" ? entry.owner.id : null;
  if (teamId === null && entry.kind !== "local") return null;
  if (same && previous.teamId === teamId) return previous;
  return entry.kind === "local" ? { handle, teamId } : null;
}

function pinnedDeadline(
  held: EditorRecovery | null,
  hostId: string | null,
  returned: boolean,
) {
  return !returned && held?.hostId === hostId ? held : null;
}

export interface EditorRecoveryInput<T> {
  readonly hostId: string | null;
  readonly handle: T | null;
  readonly entry: HostDirectoryEntry | null;
  readonly leaseReady: boolean;
  readonly sessionOpen: boolean;
  readonly allowed: boolean;
  readonly recoveries: readonly EditorRecovery[];
}

function retainEditor<T>(
  input: EditorRecoveryInput<T>,
  recovering: boolean,
  localGap: boolean,
) {
  return (
    input.handle !== null && (recovering || (input.sessionOpen && localGap))
  );
}

// Discovery can briefly advertise the local team computer over the relay.
// A sibling's ready lease is not proof this window can bind its local editor.
export function chatEditorRecovery<T>(
  previous: EditorWait<T>,
  input: EditorRecoveryInput<T>,
) {
  const {
    hostId,
    handle,
    entry,
    leaseReady,
    sessionOpen,
    allowed,
    recoveries,
  } = input;
  if (!allowed)
    return {
      held: null,
      local: null,
      fallback: false,
      recovering: false,
      deferRelay: false,
      keepShown: false,
    };
  const local = localEditor(previous.local, handle, entry);
  const relay = local !== null && entry?.kind === "remote";
  // A ready lease is shared across windows. This window needs an open
  // stream or a usable route. A booting local row has no endpoint yet.
  const canDial = !relay && hostTransportKeyFor(entry, false) !== null;
  const returned = sessionOpen || (leaseReady && canDial);
  const pinned = pinnedDeadline(previous.held, hostId, returned);
  const recovery = recoveries.findLast(
    (item) =>
      item.hostId === hostId &&
      (pinned === null || item.deadline === pinned.deadline),
  );
  const recovering = recovery !== undefined;
  // Directory changes can precede loss. Keep the actual live session while
  // its row is missing or projected over the relay, without starting a wait.
  const keepShown = retainEditor(input, recovering, local !== null && !canDial);
  // Keep an expired cutoff pinned until this window returns. A later loss
  // in a healthy sibling must never restart the original wait here.
  const held = returned ? null : (pinned ?? recovery ?? null);
  return {
    held,
    local,
    fallback: !canDial && pinned !== null && !recovering,
    recovering,
    keepShown,
    deferRelay: keepShown && relay,
  };
}
