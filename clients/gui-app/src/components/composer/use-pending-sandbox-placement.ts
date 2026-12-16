import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { listedCreatedSandbox } from "@/components/composer/use-sandbox-staging";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { SurfaceHostPin } from "@/hooks/host/use-surface-host-pin";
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

/** An in-flight create holds off a new suggestion even after an edit or manual pick. */
export function usePendingSandboxPlacement(input: {
  readonly epicId: string;
  readonly hosts: readonly HostScopeOption[];
  readonly active: boolean;
  readonly hasDraft: boolean;
  readonly pin: SurfaceHostPin;
}): boolean {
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
      hasDraft ||
      selection !== null ||
      source !== null
    )
      return;
    const created = listedCreatedSandbox(pending, hosts, userId);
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
    userId,
  ]);
  return pending !== null;
}
