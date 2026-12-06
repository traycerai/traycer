import { useSyncExternalStore } from "react";
import {
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

/**
 * Served by every host that can serve a task to this app, once its handshake
 * is full. A host far newer than this app answers with the frozen 1.5 floor
 * only (`status-only-floor.ts`), which does not have it.
 */
const FULL_HANDSHAKE_METHOD = "epic.status.subscribe";

/** Served by a host that labels its chats (`epic.retryChatMigration`). */
const CHAT_LABELS_METHOD = "epic.retryChatMigration";

/**
 * Whether `hostId`'s last full handshake in this app run showed a Traycer that
 * does not label its chats: an older one. `false` while nothing is known of
 * it, or when what is known is not a full handshake.
 */
export function hostRunsOlderTraycer(hostId: string): boolean {
  const methods = getNegotiatedHostMethods(hostId);
  return (
    methods !== null &&
    methods.has(FULL_HANDSHAKE_METHOD) &&
    !methods.has(CHAT_LABELS_METHOD)
  );
}

/** {@link hostRunsOlderTraycer}, as the host's handshakes change it. */
export function useHostRunsOlderTraycer(hostId: string): boolean {
  return useSyncExternalStore(subscribeNegotiatedManifests, () =>
    hostRunsOlderTraycer(hostId),
  );
}

/**
 * What a task whose own computer runs an older Traycer says, at its top and
 * when a chat would be started there: nothing can be typed into it from here.
 */
export const OLDER_TASK_COMPUTER_NOTICE =
  "This task's computer runs an older Traycer. Update Traycer there to work in this task from here.";

/** What a chat on such a host says in place of its message box. */
export function olderComputerNotice(computerName: string | null): string {
  return `This chat is on ${computerName ?? "another computer"}, which runs an older Traycer. Update Traycer there to use it from here.`;
}
