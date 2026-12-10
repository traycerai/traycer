import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";

/**
 * The signed-in account as an unsent edit or an owed delete records it: its
 * bucket hash, never the account id. `null` while nobody is signed in.
 */
export function currentDraftEditAccount(): string | null {
  const userId = currentDraftBlobOwnerId();
  return userId === null ? null : accountBucketHash(userId);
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
