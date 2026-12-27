import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { usePreferenceServed } from "@/lib/persist/use-preference-served";
import {
  basePersistOptions,
  CURRENT_PERSIST_VERSION,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import {
  consumeAnnouncement,
  persistedFeatureAnnouncements,
  type AnnouncementClaimants,
  type ConsumedAnnouncements,
  type FeatureAnnouncementId,
} from "./feature-announcements-record";

export type { FeatureAnnouncementId } from "./feature-announcements-record";

/**
 * Features this install has been told about, once each.
 *
 * Keyed by FEATURE, not by app version: the surface that announces a feature
 * is the first one to show it - a toast for a user who has already finished
 * onboarding, the tour act for one who has not - and either consumes the id,
 * so exactly one of them ever appears per install and skipping the tour act
 * does not resurrect the toast. A version-keyed "what's new" would need a
 * version compare against `snapshot.currentVersion`, which is empty without a
 * desktop bridge; a feature id needs nothing. A future announcement is one
 * more member of the union.
 *
 * The timestamp is when the id was consumed, kept for support reports rather
 * than read by any surface.
 */
interface FeatureAnnouncementsState {
  readonly consumed: ConsumedAnnouncements;
  readonly claimants: AnnouncementClaimants;
  /** Record that `id` has been shown on some surface. Idempotent. */
  readonly consume: (id: FeatureAnnouncementId) => void;
  /**
   * Take `id` for THIS surface, answering whether it got it: `true` exactly
   * once per install, `false` when some surface - in this window or another
   * - already has. The main process decides against the install's record,
   * so of two windows that claim together exactly one is answered `true`.
   */
  readonly claim: (id: FeatureAnnouncementId) => Promise<boolean>;
}

const FEATURE_ANNOUNCEMENTS_PERSIST_KEY = persistKey(
  STORE_KEYS.featureAnnouncements,
);

export const useFeatureAnnouncementsStore = create<FeatureAnnouncementsState>()(
  persistRouted(
    (set, get) => ({
      consumed: {},
      claimants: {},
      consume: (id) => {
        if (Object.hasOwn(get().consumed, id)) return;
        const at = Date.now();
        withPreferenceOperation(
          { kind: "announcement-consume", id, at },
          () => {
            set((state) => consumeAnnouncement(state, id, at));
          },
        );
      },
      claim: async (id) => {
        if (Object.hasOwn(get().consumed, id)) return false;
        const saved = await preferenceStorage.saveOperation(
          FEATURE_ANNOUNCEMENTS_PERSIST_KEY,
          CURRENT_PERSIST_VERSION,
          {
            kind: "announcement-claim",
            id,
            at: Date.now(),
            claimant: crypto.randomUUID(),
          },
        );
        await useFeatureAnnouncementsStore.persist.rehydrate();
        return saved.saved;
      },
    }),
    {
      ...basePersistOptions(FEATURE_ANNOUNCEMENTS_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...persistedFeatureAnnouncements(persistedState),
      }),
      partialize: (state) => ({
        consumed: state.consumed,
        claimants: state.claimants,
      }),
    },
  ),
);

// Another window consumed an announcement: follow it, so this window's
// surfaces read the install's record rather than their own hydration. The
// storage reports only OTHER windows' changes, never this window's own, so
// this cannot loop with `consume` / `claim`.
preferenceStorage.subscribe(FEATURE_ANNOUNCEMENTS_PERSIST_KEY, () => {
  void useFeatureAnnouncementsStore.persist.rehydrate();
});

/** Whether this window knows which announcements the install has seen. */
export function useFeatureAnnouncementsServed(): boolean {
  return usePreferenceServed(FEATURE_ANNOUNCEMENTS_PERSIST_KEY);
}

export function isFeatureAnnouncementConsumed(
  consumed: ConsumedAnnouncements,
  id: FeatureAnnouncementId,
): boolean {
  return Object.hasOwn(consumed, id);
}
