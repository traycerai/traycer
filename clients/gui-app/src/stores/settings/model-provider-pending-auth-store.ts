import { create } from "zustand";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { dismissBlockedLink } from "@/lib/links/blocked-link-toast";

/**
 * Pending OAuth attempts survive navigation. Include hostId because this
 * map spans hosts with independent per-provider attempt registries.
 * A new attempt supersedes the old one for a key, so resume by attemptId
 * to avoid polling the replacement.
 *
 * No secret is ever stored here. `authorizationUrl` and `instructions` are what
 * the provider itself put on screen.
 */
export type ModelProviderPendingAuthKey = {
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly modelProviderId: string;
};

export type ModelProviderPendingAuthEntry = {
  readonly key: ModelProviderPendingAuthKey;
  readonly attemptId: string;
  readonly startedAt: number;
  readonly authorizationUrl: string;
  /** `auto` completes on the server's loopback; `code` needs a paste. */
  readonly method: "auto" | "code";
  readonly instructions: string | null;
};

function keyString(key: ModelProviderPendingAuthKey): string {
  return [key.hostId, key.providerId, key.modelProviderId].join("\0");
}

interface ModelProviderPendingAuthStore {
  readonly entries: Readonly<Record<string, ModelProviderPendingAuthEntry>>;
  readonly upsert: (entry: ModelProviderPendingAuthEntry) => void;
  /**
   * Match attemptId so a late cancel, expiry or completion cannot discard
   * a newer attempt’s only resume record and strand its server lease.
   */
  readonly remove: (
    key: ModelProviderPendingAuthKey,
    attemptId: string,
  ) => void;
  readonly get: (
    key: ModelProviderPendingAuthKey,
  ) => ModelProviderPendingAuthEntry | null;
}

export const useModelProviderPendingAuthStore =
  create<ModelProviderPendingAuthStore>()((set, get) => ({
    entries: {},
    upsert: (entry) => {
      const id = keyString(entry.key);
      const replaced = Object.hasOwn(get().entries, id)
        ? get().entries[id].authorizationUrl
        : null;
      // A replaced sign-in takes its blocked-tab offer along.
      if (replaced !== null && replaced !== entry.authorizationUrl) {
        dismissBlockedLink(replaced);
      }
      set((state) => ({ entries: { ...state.entries, [id]: entry } }));
    },
    remove: (key, attemptId) => {
      const id = keyString(key);
      const existing = Object.hasOwn(get().entries, id)
        ? get().entries[id]
        : null;
      if (existing === null || existing.attemptId !== attemptId) return;
      dismissBlockedLink(existing.authorizationUrl);
      set((state) => {
        const next = { ...state.entries };
        delete next[id];
        return { entries: next };
      });
    },
    get: (key) => get().entries[keyString(key)] ?? null,
  }));

export function modelProviderPendingAuthKeyString(
  key: ModelProviderPendingAuthKey,
): string {
  return keyString(key);
}

/**
 * The attempt the tab AUTO-ADOPTS on mount: the most recently started of one
 * host+provider's live attempts.
 *
 * Attempts can coexist for different modelProviderIds. For a row opened
 * explicitly, use {@link getModelProviderPendingAuth} instead.
 */
export function findModelProviderPendingAuth(
  entries: Readonly<Record<string, ModelProviderPendingAuthEntry>>,
  args: { readonly providerId: ProviderId; readonly hostId: string | null },
): ModelProviderPendingAuthEntry | null {
  const hostId = args.hostId;
  if (hostId === null) return null;
  let newest: ModelProviderPendingAuthEntry | null = null;
  for (const entry of Object.values(entries)) {
    if (entry.key.hostId !== hostId) continue;
    if (entry.key.providerId !== args.providerId) continue;
    if (newest === null || entry.startedAt > newest.startedAt) newest = entry;
  }
  return newest;
}

/**
 * The attempt belonging to ONE row, by its full key.
 *
 * An explicitly opened row must still resume an older attempt even if
 * {@link findModelProviderPendingAuth} picks a newer one on mount.
 */
export function getModelProviderPendingAuth(
  entries: Readonly<Record<string, ModelProviderPendingAuthEntry>>,
  key: ModelProviderPendingAuthKey,
): ModelProviderPendingAuthEntry | null {
  const id = keyString(key);
  return Object.hasOwn(entries, id) ? entries[id] : null;
}
