import { useRef } from "react";
import {
  queuedWakeOwner,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxRowVerb } from "./use-sandbox-operation";
import { useSandboxRecheck } from "./use-sandbox-list-query";
import {
  takeSandboxResend,
  useTrackedSandboxOperation,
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
  const check = async () => {
    const userId = signedInUserId();
    if (!resend || !held?.evidence || held.evidence.verb !== verb) {
      await checkAgain();
      return;
    }
    const owner = held.press
      ? queuedWakeOwner(userId, sandboxId, verb, held.press)
      : null;
    if (
      owner &&
      !owner.wake.resent &&
      usePendingSandboxSendStore.getState().requestDispatchRetry(owner.id)
    )
      return;
    const row = await checkAgain();
    if (
      row &&
      !owner &&
      userId === signedInUserId() &&
      takeSandboxResend(client, userId, sandboxId, held)
    )
      resend();
  };
  return () => {
    if (checking.current) return Promise.resolve();
    checking.current = true;
    return check().finally(() => {
      checking.current = false;
    });
  };
}
