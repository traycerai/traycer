import { z } from "zod";
import {
  setupGuideLength,
  SETUP_GUIDE_IDS,
  type SetupGuideId,
} from "@/stores/onboarding/setup-guides";
import type { PersistMigration } from "@/lib/persist/migrate-on-read";

const setupProgressSchema = z.object({
  agents: z.number().int().min(-1).max(setupGuideLength("agents")).catch(-1),
  appearance: z
    .number()
    .int()
    .min(-1)
    .max(setupGuideLength("appearance"))
    .catch(-1),
  cookies: z.number().int().min(-1).max(setupGuideLength("cookies")).catch(-1),
});

export const emptySetupProgress = { agents: -1, appearance: -1, cookies: -1 };

/** Every guide at its own length, which is the value that means complete. */
const completedSetupProgress = (): Record<SetupGuideId, number> => ({
  agents: setupGuideLength("agents"),
  appearance: setupGuideLength("appearance"),
  cookies: setupGuideLength("cookies"),
});

/** v2 settles the checklist - see `migrateOnboardingPersistedState`. */
export const ONBOARDING_PERSIST_VERSION = 2;

function persistedCompletedAt(persistedState: unknown): number | null {
  if (typeof persistedState !== "object" || persistedState === null) {
    return null;
  }
  if (!("completedAt" in persistedState)) return null;
  const completedAt = persistedState.completedAt;
  return typeof completedAt === "number" ? completedAt : null;
}

/** Exactly what this store persists - see `partialize` below. */
interface OnboardingPersistedState {
  readonly completedAt: number | null;
  readonly completedInVersion2: boolean;
  readonly setupReminderDismissed: boolean;
  readonly moveInvitationAnswered: boolean;
  readonly setupProgress: Record<SetupGuideId, number>;
}

/**
 * The one reader for a persisted blob, so a rehydration and a migration see
 * the same sanitized state rather than each making their own guesses about a
 * shape storage is free to hold anything in.
 */
export function readOnboardingPersistedState(
  persistedState: unknown,
): OnboardingPersistedState {
  return {
    completedAt: persistedCompletedAt(persistedState),
    // Version 1 saves no such field.
    completedInVersion2: z
      .object({ completedInVersion2: z.boolean().catch(false) })
      .catch({ completedInVersion2: false })
      .parse(persistedState).completedInVersion2,
    setupReminderDismissed: z
      .object({ setupReminderDismissed: z.boolean().catch(false) })
      .catch({ setupReminderDismissed: false })
      .parse(persistedState).setupReminderDismissed,
    // Absent before the invitation had its own flag: not answered yet.
    moveInvitationAnswered: z
      .object({ moveInvitationAnswered: z.boolean().catch(false) })
      .catch({ moveInvitationAnswered: false })
      .parse(persistedState).moveInvitationAnswered,
    setupProgress: setupProgressSchema
      .catch(emptySetupProgress)
      .parse(
        typeof persistedState === "object" &&
          persistedState !== null &&
          "setupProgress" in persistedState
          ? (persistedState.setupProgress ?? {})
          : {},
      ),
  };
}

/**
 * v2 settles the checklist for anyone who finished onboarding before it
 * existed: they have been using the app already, so three untouched cards and
 * a reminder toast are a nag about work they are not waiting on. Only an
 * untouched checklist is settled - someone part-way through a guide keeps
 * their progress and is still offered the rest of it. `migrate` translates
 * only a record written before the bump.
 */
function migrateOnboardingPersistedState(
  persistedState: unknown,
): OnboardingPersistedState {
  const persisted = readOnboardingPersistedState(persistedState);
  if (
    persisted.completedAt === null ||
    SETUP_GUIDE_IDS.some((id) => persisted.setupProgress[id] !== -1)
  )
    return persisted;
  return {
    ...persisted,
    setupProgress: completedSetupProgress(),
    setupReminderDismissed: true,
  };
}

export const ONBOARDING_MIGRATION = {
  version: ONBOARDING_PERSIST_VERSION,
  migrate: (persisted: unknown) => migrateOnboardingPersistedState(persisted),
} satisfies PersistMigration;
