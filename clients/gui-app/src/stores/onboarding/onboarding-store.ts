import {
  emptySetupProgress,
  readOnboardingPersistedState,
  ONBOARDING_MIGRATION,
} from "./onboarding-persisted";
export { ONBOARDING_PERSIST_VERSION } from "./onboarding-persisted";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  availableSetupGuideIds,
  setupGuideLength,
  type SetupGuideId,
  type SetupGuideShell,
} from "@/stores/onboarding/setup-guides";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { usePreferenceServed } from "@/lib/persist/use-preference-served";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";

/**
 * Onboarding and optional setup progress, persisted locally. The setup runs
 * once per machine: `completedAt` is set when it is finished or skipped.
 */
interface OnboardingState {
  readonly setupReminderDismissed: boolean;
  readonly dismissSetupReminder: () => void;
  /**
   * The Start page's invitation to move this computer to Personal has been
   * answered (its action, Later or ×). Its own flag rather than
   * `setupReminderDismissed`, which most people who used the app before the
   * invitation existed answered long ago: they are still asked once.
   */
  readonly moveInvitationAnswered: boolean;
  readonly answerMoveInvitation: () => void;
  readonly setupProgress: Record<SetupGuideId, number>;
  readonly completeSetup: (id: SetupGuideId) => void;
  readonly completedAt: number | null;
  /** Finish the setup (also used by skip). */
  readonly complete: () => void;
  /** Back to a machine nobody has set up. */
  readonly reset: () => void;
}

/**
 * The tour plus the setup guides this shell can actually offer. A guide that
 * can never be completed here is not a step the checklist is waiting for, so
 * it is no part of the denominator either.
 */
export function onboardingGuideCount(shell: SetupGuideShell): number {
  return 1 + availableSetupGuideIds(shell).length;
}

export function onboardingCompletedCount(
  state: Pick<OnboardingState, "completedAt" | "setupProgress">,
  shell: SetupGuideShell,
): number {
  return (
    Number(state.completedAt !== null) +
    availableSetupGuideIds(shell).filter(
      (id) => state.setupProgress[id] >= setupGuideLength(id),
    ).length
  );
}

const ONBOARDING_PERSIST_KEY = persistKey(STORE_KEYS.onboarding);

export const useOnboardingStore = create<OnboardingState>()(
  persistRouted(
    (set, get) => ({
      setupReminderDismissed: false,
      dismissSetupReminder: () => set({ setupReminderDismissed: true }),
      moveInvitationAnswered: false,
      answerMoveInvitation: () => set({ moveInvitationAnswered: true }),
      setupProgress: emptySetupProgress,
      completeSetup: (id) =>
        set({
          setupProgress: {
            ...get().setupProgress,
            [id]: setupGuideLength(id),
          },
        }),
      completedAt: null,
      complete: () => set({ completedAt: Date.now() }),
      reset: () =>
        set({
          completedAt: null,
          setupReminderDismissed: false,
          moveInvitationAnswered: false,
          setupProgress: emptySetupProgress,
        }),
    }),
    {
      ...basePersistOptions(ONBOARDING_PERSIST_KEY),
      ...ONBOARDING_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(preferenceStorage, ONBOARDING_MIGRATION),
      ),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...readOnboardingPersistedState(persistedState),
      }),
      partialize: (state) => ({
        completedAt: state.completedAt,
        setupReminderDismissed: state.setupReminderDismissed,
        moveInvitationAnswered: state.moveInvitationAnswered,
        setupProgress: state.setupProgress,
      }),
    },
  ),
);

// A record main could not read as this window opened reaches it late, and
// another window can finish the tour while this one shows it.
installCrossWindowRehydrate(useOnboardingStore, ONBOARDING_PERSIST_KEY);

/**
 * Whether the tour is still ahead of this person. Only their record can say:
 * until main has served it the store holds its defaults, which look like a
 * tour nobody finished.
 */
export function useOnboardingDue(): boolean {
  const served = usePreferenceServed(ONBOARDING_PERSIST_KEY);
  const completedAt = useOnboardingStore((state) => state.completedAt);
  return served && completedAt === null;
}

/** Whether the record says the tour ended; `unknown` until it is served. */
export function useOnboardingOutcome(): "unknown" | "due" | "finished" {
  const served = usePreferenceServed(ONBOARDING_PERSIST_KEY);
  const completedAt = useOnboardingStore((state) => state.completedAt);
  if (!served) return "unknown";
  return completedAt === null ? "due" : "finished";
}
