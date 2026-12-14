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
  environment: z.object({
    id: z.string(),
    bucket: z.enum(["personal", "team", "local"]),
    ownerId: z.string().nullable(),
    hostId: z.string().nullable(),
  }),
  badgeColor: z.enum(TASK_LIST_BADGE_COLORS).nullable(),
  openedAt: z.number(),
  accountId: z.string().nullable(),
  hostId: z.string().nullable(),
  provisional: z.literal(true).optional(),
});

/**
 * A draft marker as it is stored or carried, which may still be a New
 * factory's: read it into a draft with the app's `parseLandingDraftIntro`.
 */
export type StoredLandingDraftIntro = z.infer<typeof landingDraftIntroSchema>;
