import {
  emptySetupProgress,
  readOnboardingPersistedState,
  ONBOARDING_MIGRATION,
} from "./onboarding-persisted";
export { ONBOARDING_PERSIST_VERSION } from "./onboarding-persisted";
import { useSyncExternalStore } from "react";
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
import {
  isPreferenceServed,
  preferenceStorage,
} from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";

const lastStepOf = (stepCount: number): number => Math.max(0, stepCount - 1);

/** Current step, clamped so a step can't outrun the step list being shown. */
export const clampOnboardingStep = (step: number, stepCount: number): number =>
  Math.min(Math.max(Math.trunc(step), 0), lastStepOf(stepCount));

export const isLastOnboardingStep = (
  step: number,
  stepCount: number,
): boolean => clampOnboardingStep(step, stepCount) >= lastStepOf(stepCount);

/**
 * Onboarding and optional setup progress, persisted locally. The tour runs once per
 * machine. `completedAt` is set when the tour is finished or skipped; `step`
 * is intentionally session-local so a closed tour starts from the first step
 * instead of resuming from the last viewed page. The store owns step
 * movement and bounds - callers just invoke the actions.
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
  readonly step: number;
  /** Next step, or complete the tour if already on the last one. */
  readonly advance: (stepCount: number) => void;
  /** Previous step (no-op on the first). */
  readonly retreat: (stepCount: number) => void;
  /** Finish the tour (also used by skip). */
  readonly complete: () => void;
  /** Return to the first step without changing completion state. */
  readonly restart: () => void;
  /**
   * Put the position on `step` directly: the page's re-seat when the step
   * list changes under the user and the step they were on now sits at another
   * index. Not a navigation, so it records nothing and completes nothing.
   */
  readonly reseat: (step: number) => void;
  /** Clear completion and return to the first step. */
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
      step: 0,
      advance: (stepCount) => {
        const step = clampOnboardingStep(get().step, stepCount);
        if (step >= lastStepOf(stepCount)) {
          set({ completedAt: Date.now() });
          return;
        }
        set({ step: step + 1 });
      },
      // Clamped from the same place the page reads: when the step list shrinks
      // under a user who is past its new end, Back must leave the step they can
      // see rather than step down to the same clamped one.
      retreat: (stepCount) =>
        set({
          step: Math.max(0, clampOnboardingStep(get().step, stepCount) - 1),
        }),
      complete: () => set({ completedAt: Date.now() }),
      restart: () => set({ step: 0 }),
      reseat: (step) => set({ step: Math.max(0, step) }),
      reset: () =>
        set({
          completedAt: null,
          step: 0,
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
        step: 0,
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

function onRecordServed(listener: () => void): () => void {
  let listening = true;
  void preferenceStorage.whenServed(ONBOARDING_PERSIST_KEY).then(() => {
    if (listening) listener();
  });
  return () => {
    listening = false;
  };
}

const recordServed = (): boolean => isPreferenceServed(ONBOARDING_PERSIST_KEY);

/**
 * Whether the tour is still ahead of this person. Only their record can say:
 * until main has served it the store holds its defaults, which look like a
 * tour nobody finished.
 */
export function useOnboardingDue(): boolean {
  const served = useSyncExternalStore(
    onRecordServed,
    recordServed,
    recordServed,
  );
  const completedAt = useOnboardingStore((state) => state.completedAt);
  return served && completedAt === null;
}
