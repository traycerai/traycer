import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What a faked host client answers for `getRequestContextUserId`: the account
 * the auth store has signed in now, as the real client's context follows it.
 */
export function signedInAccount(): string | null {
  return useAuthStore.getState().contextMetadata?.userId ?? null;
}
