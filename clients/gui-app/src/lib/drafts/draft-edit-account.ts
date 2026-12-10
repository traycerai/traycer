import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  sendsAsQueueOwner,
  type QueuedWriteSender,
} from "@/lib/auth/queued-write-owner";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The signed-in account as an unsent edit or an owed delete records it: its
 * bucket hash, never the account id. `null` while nobody is signed in.
 */
export function currentDraftEditAccount(): string | null {
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return userId === null ? null : accountBucketHash(userId);
}

export function currentDraftEditAccountValue(): string | undefined {
  return currentDraftEditAccount() ?? undefined;
}

/**
 * Whether work recorded under `editAccount` is owed by an account other than
 * the signed-in one, so this session must neither save nor settle it. Work
 * that records no account is anyone's, as it was before accounts were
 * recorded.
 */
export function owedByAnotherAccount(editAccount: string | undefined): boolean {
  return editAccount !== undefined && editAccount !== currentDraftEditAccount();
}

/** Legacy unmarked work retains its existing behavior. */
export function sendsAsDraftOwner(
  sender: QueuedWriteSender,
  editAccount: string | undefined,
): boolean {
  if (editAccount === undefined) return true;
  const candidate = sender.getRequestContextUserId();
  return (
    candidate !== null &&
    accountBucketHash(candidate) === editAccount &&
    sendsAsQueueOwner(sender, candidate)
  );
}

export function draftOwnerDispatchSignal(
  signal: AbortSignal,
  sender: QueuedWriteSender,
  editAccount: string | undefined,
): AbortSignal {
  return guardHostDispatch(
    AbortSignal.any([signal]),
    () =>
      hostDispatchIsCurrent(signal) && sendsAsDraftOwner(sender, editAccount),
  );
}
