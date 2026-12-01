import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  browserChatPartCacheStorage,
  clearChatPartCache,
} from "@/lib/chats/cloud-chat-part-cache";
import { useVerifiedProfileCacheStore } from "@/stores/auth/verified-profile-cache-store";

/**
 * Hands this device's account caches to `next`. A different confirmed owner
 * before it takes its verified profile and the published chat parts with it.
 * Published parts are content-addressed in shared storage, so they go whole.
 * `null` is a confirmed departure with no account after it.
 */
export function moveAccountCacheOwner(next: string | null): void {
  const cache = useVerifiedProfileCacheStore.getState();
  const previous = cache.cacheOwnerId;
  if (previous === next) return;
  cache.setCacheOwner(next);
  if (typeof previous === "string") cache.forget(previous);
  if (typeof previous === "string" || next === null)
    void clearChatPartCache(browserChatPartCacheStorage());
}

/**
 * Main retired the account `accountHash` names, and it has not signed in
 * since. Its verified profile goes. The shared parts go only when it owned
 * them, or when no owner was ever confirmed. A later owner's parts stay.
 */
export function retireAccountCaches(accountHash: string): void {
  const cache = useVerifiedProfileCacheStore.getState();
  for (const userId of Object.keys(cache.profilesByUserId)) {
    if (accountBucketHash(userId) === accountHash) cache.forget(userId);
  }
  const owner = cache.cacheOwnerId;
  if (
    owner === undefined ||
    (owner !== null && accountBucketHash(owner) === accountHash)
  )
    moveAccountCacheOwner(null);
}
