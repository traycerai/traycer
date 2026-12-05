import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  basePersistOptions,
  CURRENT_PERSIST_VERSION,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import {
  INITIAL_SHARE_ON_X_NUDGE_RECORD,
  isShareOnXNudgeEligible,
  LONG_COOLDOWN_MS,
  noteShareNudgeSeen,
  persistedShareOnXNudgeRecord,
  recordShareNudgeCooldown,
  SHORT_COOLDOWN_MS,
  type ShareOnXNudgeRecord,
} from "./share-on-x-nudge-record";

export {
  isShareOnXNudgeEligible,
  type ShareOnXNudgeRecord,
} from "./share-on-x-nudge-record";

interface ShareOnXNudgeState extends ShareOnXNudgeRecord {
  /** Start the first-show delay. Idempotent. */
  readonly noteSeen: (now: number) => void;
  /**
   * Take the next showing for THIS window, answering whether it may show the
   * toast. The main process decides against the install's record and pushes
   * `nextEligibleAt` out, so of two windows exactly one is answered `true`.
   */
  readonly claimShowing: (now: number) => Promise<boolean>;
  readonly recordTimeout: (now: number) => void;
  readonly recordRemindLater: (now: number) => void;
  readonly recordClose: (now: number) => void;
  readonly recordDialogAbandoned: (now: number) => void;
  readonly recordOptOut: () => void;
  readonly recordPosted: (now: number) => void;
}

const SHARE_ON_X_NUDGE_PERSIST_KEY = persistKey(STORE_KEYS.shareOnXNudge);

export const useShareOnXNudgeStore = create<ShareOnXNudgeState>()(
  persistRouted(
    (set, get) => {
      const write = (
        operation: DevicePreferenceOperation,
        apply: (record: ShareOnXNudgeRecord) => ShareOnXNudgeRecord,
      ): void => {
        withPreferenceOperation(operation, () => {
          set((state) => apply(state));
        });
      };
      const cooldown = (nextEligibleAt: number, counted: boolean): void => {
        write(
          { kind: "share-nudge-cooldown", nextEligibleAt, counted },
          (record) => recordShareNudgeCooldown(record, nextEligibleAt, counted),
        );
      };
      return {
        ...INITIAL_SHARE_ON_X_NUDGE_RECORD,
        noteSeen: (now) => {
          if (get().firstSeenAt !== null) return;
          write({ kind: "share-nudge-seen", at: now }, (record) =>
            noteShareNudgeSeen(record, now),
          );
        },
        claimShowing: async (now) => {
          if (!isShareOnXNudgeEligible(get(), now)) return false;
          const saved = await preferenceStorage.saveOperation(
            SHARE_ON_X_NUDGE_PERSIST_KEY,
            CURRENT_PERSIST_VERSION,
            {
              kind: "share-nudge-claim",
              now,
              nextEligibleAt: now + SHORT_COOLDOWN_MS,
              claimant: crypto.randomUUID(),
            },
          );
          await useShareOnXNudgeStore.persist.rehydrate();
          return saved.saved;
        },
        recordTimeout: (now) => {
          cooldown(now + SHORT_COOLDOWN_MS, false);
        },
        recordRemindLater: (now) => {
          cooldown(now + SHORT_COOLDOWN_MS, true);
        },
        recordClose: (now) => {
          cooldown(now + LONG_COOLDOWN_MS, true);
        },
        recordDialogAbandoned: (now) => {
          cooldown(now + LONG_COOLDOWN_MS, true);
        },
        recordOptOut: () => {
          set({ optedOut: true });
        },
        recordPosted: (now) => {
          set({ postedAt: now });
        },
      };
    },
    {
      ...basePersistOptions(SHARE_ON_X_NUDGE_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...persistedShareOnXNudgeRecord(persistedState),
      }),
      partialize: (state): ShareOnXNudgeRecord => ({
        firstSeenAt: state.firstSeenAt,
        optedOut: state.optedOut,
        postedAt: state.postedAt,
        countedShowings: state.countedShowings,
        nextEligibleAt: state.nextEligibleAt,
        claimant: state.claimant,
      }),
    },
  ),
);

// Another window recorded an outcome: follow it, so this window's next claim
// starts from the install's record.
installCrossWindowRehydrate(
  useShareOnXNudgeStore,
  SHARE_ON_X_NUDGE_PERSIST_KEY,
);
