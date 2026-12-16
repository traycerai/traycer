import { z } from "zod";

/**
 * What the Skills page shows skills for: an environment, a task or a bot. A
 * pick is a row of the picker's search (`POST /api/skills/places`) as the
 * server answered it, kept whole, so the page can name it before any read.
 */
const skillsPickEnvironmentSchema = z.object({
  environmentId: z.string().min(1),
  /** "Personal", or the team's name. */
  name: z.string(),
  personal: z.boolean(),
});
export type SkillsPickEnvironment = z.infer<typeof skillsPickEnvironmentSchema>;

export const skillsPickSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("environment"),
    environment: skillsPickEnvironmentSchema,
  }),
  z.object({
    kind: z.literal("task"),
    taskId: z.string().min(1),
    name: z.string(),
    environment: skillsPickEnvironmentSchema,
  }),
  z.object({
    kind: z.literal("bot"),
    taskId: z.string().min(1),
    chatId: z.string().min(1),
    name: z.string(),
    environment: skillsPickEnvironmentSchema,
  }),
]);
export type SkillsPick = z.infer<typeof skillsPickSchema>;

/** One page of the picker's search. `nextCursor` is null on the last page. */
export const skillPlacesAnswerSchema = z.object({
  rows: z.array(skillsPickSchema),
  nextCursor: z.string().nullable(),
});
export type SkillPlacesAnswer = z.infer<typeof skillPlacesAnswerSchema>;

/** The picker's filters, as the search takes them. */
export type SkillPlacesKind = "all" | "environments" | "tasks" | "bots";

/**
 * One search of the places skills apply to: the words typed, the kind, and
 * optionally one environment (`environmentId`) or one task and its bots
 * (`taskId`) to keep the rows to; null for every one.
 */
export interface SkillPlacesSearch {
  readonly query: string;
  readonly kind: SkillPlacesKind;
  readonly environmentId: string | null;
  readonly taskId: string | null;
}

export function environmentPick(
  environment: SkillsPickEnvironment,
): SkillsPick {
  return { kind: "environment", environment };
}

/**
 * One string per pick, for ticking the picked row and comparing picks. A
 * chat's id is unique only within its task, so a bot's key names both.
 */
export function skillsPickKey(pick: SkillsPick): string {
  if (pick.kind === "environment")
    return `environment:${pick.environment.environmentId}`;
  if (pick.kind === "task") return `task:${pick.taskId}`;
  return `bot:${pick.taskId}:${pick.chatId}`;
}

/** The pick's own name: the environment's for an environment. */
export function skillsPickName(pick: SkillsPick): string {
  return pick.kind === "environment" ? pick.environment.name : pick.name;
}
