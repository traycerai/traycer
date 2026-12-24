import { z } from "zod";

/** Colours the task list draws, in the order new factories take them. */
export const TASK_LIST_BADGE_COLORS = [
  "blue",
  "green",
  "amber",
  "purple",
  "pink",
  "red",
] as const;

export const landingDraftIntroSchema = z.object({
  kind: z.enum(["task", "factory"]),
  badgeColor: z.enum(TASK_LIST_BADGE_COLORS).nullable(),
  openedAt: z.number(),
  accountId: z.string().nullable(),
  hostId: z.string().nullable(),
  // Written by builds that stored a new task's environment. Nothing reads
  // them: they are kept so a marker saved then reads and writes back exactly
  // as stored, which the desktop's exact checks of a draft and of a pending
  // send compare.
  environment: z.unknown().optional(),
  provisional: z.unknown().optional(),
});

/**
 * A draft marker as it is stored or carried, which may still be a New
 * factory's: read it into a draft with the app's `parseLandingDraftIntro`.
 */
export type StoredLandingDraftIntro = z.infer<typeof landingDraftIntroSchema>;
