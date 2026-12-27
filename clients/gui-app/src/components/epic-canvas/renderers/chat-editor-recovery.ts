import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { EditorRecovery } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { isStartedHostEntry } from "@/lib/chats/chat-owner-pool-state";

interface LocalEditor<T> {
  readonly handle: T;
  readonly teamId: string;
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
  if (entry.owner?.kind !== "team" || isStartedHostEntry(entry)) return null;
  const teamId = entry.owner.id;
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
  readonly ready: boolean;
  readonly allowed: boolean;
  readonly recoveries: readonly EditorRecovery[];
}

// Discovery can briefly advertise the local team computer over the relay.
// A sibling's ready lease is not proof this window can bind its local editor.
export function chatEditorRecovery<T>(
  previous: EditorWait<T>,
  input: EditorRecoveryInput<T>,
) {
  const { hostId, handle, entry, ready, allowed, recoveries } = input;
  if (!allowed)
    return {
      held: null,
      local: null,
      relayExpired: false,
      recovering: false,
      deferRelay: false,
      keepShown: false,
    };
  const local = localEditor(previous.local, handle, entry);
  const relay = local !== null && entry?.kind === "remote";
  const returned = ready && entry !== null && !relay;
  const pinned = pinnedDeadline(previous.held, hostId, returned);
  const recovery = recoveries.findLast(
    (item) =>
      item.hostId === hostId &&
      (pinned === null || item.deadline === pinned.deadline),
  );
  const recovering = recovery !== undefined;
  // Keep an expired cutoff pinned until this window returns. A later loss
  // in a healthy sibling must never restart the original wait here.
  const held = returned ? null : (pinned ?? recovery ?? null);
  return {
    held,
    local,
    relayExpired: relay && pinned !== null && !recovering,
    recovering,
    keepShown: recovering && handle !== null,
    deferRelay: recovering && relay,
  };
}
