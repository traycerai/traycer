import { useEffect, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { listedCreatedSandbox } from "@/components/composer/use-sandbox-staging";
import {
  subscribeSandboxStarts,
  taskStartsSandbox,
} from "@/components/host/sandbox-starts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { createdSandboxUnfinished } from "@/lib/composer/new-bot-account-facts";
import type { SurfaceHostPin } from "@/hooks/host/use-surface-host-pin";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

// Lock acquisition rehydrates both records. Only the send ID survives as
// the link between the task's message and the sandbox it is creating.
function usePendingTaskCreate(
  epicId: string,
  userId: string | null,
): StagedSandbox | null {
  const keys = usePendingSandboxSendStore(
    useShallow((state) =>
      Object.values(state.sends)
        .filter(
          (send) =>
            userId !== null &&
            send.userId === userId &&
            send.epicId === epicId &&
            send.request.kind === "chat" &&
            send.delivery === null &&
            !send.ended &&
            !send.returnRequested &&
            !send.stopRequested,
        )
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((send) => pendingSendSurfaceKey(send.id)),
    ),
  );
  return useStagedSandboxStore((state) => {
    for (const key of keys) {
      const stage = state.bySurface[key];
      if (stage?.target.kind === "new" && stage.failure === null) return stage;
    }
    return null;
  });
}

/**
 * Whether a sandbox is being created for a message of this task: one waiting
 * on it, or the one the New bot dialog is sending.
 */
export function useMessageSandboxOnItsWay(epicId: string): boolean {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const pending = usePendingTaskCreate(epicId, userId);
  const stage = useStagedSandbox(newConversationSurfaceKey(epicId));
  const staged =
    stage?.target.kind === "new" &&
    stage.phase !== "staged" &&
    stage.phase !== "handoff" &&
    stage.failure === null;
  return pending !== null || staged;
}

/**
 * Whether a sandbox is being created for this task: for a message, or by a
 * "Start a sandbox" press in any of its composers or chats. No second one is
 * suggested then.
 */
export function useTaskSandboxOnItsWay(epicId: string): boolean {
  const forMessage = useMessageSandboxOnItsWay(epicId);
  const auth = useHostBinding()?.auth ?? null;
  const starting = useSyncExternalStore(subscribeSandboxStarts, () =>
    taskStartsSandbox(auth, epicId),
  );
  return forMessage || starting;
}

/** Puts a waiting message's sandbox on the task's composer once it is set up. */
export function usePendingSandboxPlacement(input: {
  readonly epicId: string;
  readonly hosts: readonly HostScopeOption[];
  readonly active: boolean;
  readonly hasDraft: boolean;
  readonly pin: SurfaceHostPin;
}): void {
  const { epicId, active, hosts, hasDraft, pin } = input;
  // A later pick still owns the task while its host is offline.
  const { selection, setSelection } = pin;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const pending = usePendingTaskCreate(epicId, userId);
  const source = useStagedSandbox(newConversationSurfaceKey(epicId));
  const membership = useSelectionAuthorityStore(
    (state) => state.fleetMembership,
  );
  useEffect(() => {
    if (
      !active ||
      pending === null ||
      createdSandboxUnfinished(pending) ||
      hasDraft ||
      selection !== null ||
      source !== null
    )
      return;
    const created = listedCreatedSandbox(pending, hosts);
    if (!created || fleetConfirmsHostAbsent(membership, created.hostId)) return;
    setSelection(created.hostId);
  }, [
    active,
    hasDraft,
    hosts,
    membership,
    pending,
    selection,
    setSelection,
    source,
  ]);
}
