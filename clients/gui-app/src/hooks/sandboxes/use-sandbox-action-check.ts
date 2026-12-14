import { useRef } from "react";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxRowVerb } from "./use-sandbox-operation";
import { useSandboxRecheck } from "./use-sandbox-list-query";
import {
  takeSandboxResend,
  useTrackedSandboxOperation,
  type Tracked,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";

/**
 * Check again reads first. A lost reply may have reached the server, so a
 * press still held after that read is asked once more: the server answers a
 * repeat without acting twice, and the hold follows that answer. Later
 * presses only read.
 */
export function useSandboxActionCheck(
  sandboxId: string,
  verb: SandboxRowVerb | null,
  resend: (() => void) | null,
): () => Promise<void> {
  const client = useQueryClient();
  const { checkAgain } = useSandboxRecheck(sandboxId);
  const held = useTrackedSandboxOperation(sandboxId);
  const checking = useRef(false);
  return async () => {
    if (checking.current) return;
    checking.current = true;
    const userId = signedInUserId();
    try {
      const owner = resend && queuedWakeOwner(userId, sandboxId, verb, held);
      if (
        owner &&
        !owner.resent &&
        usePendingSandboxSendStore.getState().requestDispatchRetry(owner.id)
      )
        return;
      const row = await checkAgain();
      if (
        row &&
        !owner &&
        resend &&
        userId === signedInUserId() &&
        held?.evidence?.verb === verb &&
        takeSandboxResend(client, userId, sandboxId, held)
      )
        resend();
    } finally {
      checking.current = false;
    }
  };
}

/** Details can show the same wake as the queue. Only the owner can spend
 * its persisted repeat, so the claim also survives a window restart. */
function queuedWakeOwner(
  userId: string | null,
  sandboxId: string,
  verb: SandboxRowVerb | null,
  held: Tracked | null,
): { id: string; resent: boolean } | null {
  if (!held?.evidence || !held.press || held.evidence.verb !== verb)
    return null;
  for (const send of Object.values(
    usePendingSandboxSendStore.getState().sends,
  )) {
    const wake = send.dispatch?.wakeUnconfirmed;
    if (
      send.userId === userId &&
      send.dispatch?.delivery.sandboxId === sandboxId &&
      wake?.evidence.verb === verb &&
      wake.source === held.press.source &&
      (wake.previousAt ?? null) === held.press.previousAt
    )
      return { id: send.id, resent: !!wake.resent };
  }
  return null;
}
