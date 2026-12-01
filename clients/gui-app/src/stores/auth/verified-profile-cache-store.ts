import { create } from "zustand";
import { persist } from "zustand/middleware";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import { appLogger, describeLogError } from "@/lib/logger";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";

const VERIFIED_PROFILE_CACHE_KEY = persistKey(STORE_KEYS.verifiedProfileCache);

/** An account's picture and name as authn last answered them on this machine. */
export interface VerifiedProfile {
  readonly avatarUrl: string | null;
  readonly displayName: string;
}

interface VerifiedProfileCacheState {
  readonly profilesByUserId: Readonly<Record<string, VerifiedProfile>>;
  /**
   * On the desktop, the account lifetime each entry was written in (see
   * `account-cache-lifetime.ts`). An entry without one was written before
   * this window knew it, and any receipt for its account ends it.
   */
  readonly lifetimesByUserId: Readonly<Record<string, string>>;
  readonly remember: (
    userId: string,
    profile: VerifiedProfile,
    lifetime: string | null,
  ) => void;
  readonly forget: (userId: string) => void;
}

/**
 * Runs a write whose persisting may throw (a full or refused `localStorage`).
 * The memory copy has already moved by then, and the callers are auth
 * transitions that a lost picture must never interrupt, so it stops here.
 */
function bestEffort(write: () => void): void {
  try {
    write();
  } catch (error: unknown) {
    appLogger.warn("[auth] verified profile cache write failed", {
      error: describeLogError(error),
    });
  }
}

/**
 * The picture and name a restored session cannot get from the credentials
 * file, which the CLI writes too and whose shape this app cannot widen.
 * Written on each verification; an account's entry leaves with the account.
 * Neither write throws.
 */
export const useVerifiedProfileCacheStore = create<VerifiedProfileCacheState>()(
  persist(
    (set) => ({
      profilesByUserId: {},
      lifetimesByUserId: {},
      remember: (userId, profile, lifetime) => {
        bestEffort(() => {
          set((state) => {
            const { [userId]: _previous, ...lifetimes } =
              state.lifetimesByUserId;
            return {
              profilesByUserId: {
                ...state.profilesByUserId,
                [userId]: profile,
              },
              lifetimesByUserId:
                lifetime === null
                  ? lifetimes
                  : { ...lifetimes, [userId]: lifetime },
            };
          });
        });
      },
      forget: (userId) => {
        bestEffort(() => {
          set((state) => {
            const { [userId]: _forgotten, ...rest } = state.profilesByUserId;
            const { [userId]: _lifetime, ...lifetimes } =
              state.lifetimesByUserId;
            return { profilesByUserId: rest, lifetimesByUserId: lifetimes };
          });
        });
      },
    }),
    {
      ...basePersistOptions(VERIFIED_PROFILE_CACHE_KEY),
      partialize: (state) => ({
        profilesByUserId: state.profilesByUserId,
        lifetimesByUserId: state.lifetimesByUserId,
      }),
    },
  ),
);

installCrossWindowRehydrate(
  useVerifiedProfileCacheStore,
  VERIFIED_PROFILE_CACHE_KEY,
);

export function readVerifiedProfile(userId: string): VerifiedProfile | null {
  const { profilesByUserId } = useVerifiedProfileCacheStore.getState();
  return Object.hasOwn(profilesByUserId, userId)
    ? profilesByUserId[userId]
    : null;
}

/**
 * Main retired the account `accountHash` names, and `receipt` is its latest
 * receipt: every entry for it written in an earlier lifetime goes. Read from
 * storage first, so a write another window made is judged rather than lost.
 */
export async function forgetEndedProfiles(
  accountHash: string,
  receipt: string,
): Promise<void> {
  await useVerifiedProfileCacheStore.persist.rehydrate();
  const state = useVerifiedProfileCacheStore.getState();
  for (const userId of Object.keys(state.profilesByUserId)) {
    if (
      accountBucketHash(userId) === accountHash &&
      state.lifetimesByUserId[userId] !== receipt
    )
      state.forget(userId);
  }
}
