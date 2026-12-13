import { z } from "zod";

/**
 * The skill store's answers to a person, as the Skills settings page reads
 * them, parsed at the app's boundary. Each holds only the fields the screen
 * reads; the store's own wire shapes live with the server. Times are epoch
 * milliseconds.
 */

/** Who asked for or made something. `bot.name` is null for a bot this person cannot open. */
const authorSchema = z.object({
  person: z.string().nullable(),
  bot: z.object({ name: z.string().nullable() }).nullable(),
});
export type Author = z.infer<typeof authorSchema>;

/** One place a skill applies. `name` is null for a task or bot this person cannot open. */
const placeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all_users") }),
  z.object({ kind: z.literal("all_environments") }),
  z.object({ kind: z.literal("environment") }),
  z.object({
    kind: z.literal("factory"),
    taskId: z.string(),
    name: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("bot"),
    chatId: z.string(),
    name: z.string().nullable(),
  }),
]);
export type SkillPlace = z.infer<typeof placeSchema>;

/**
 * A wider place the person may widen a skill to from here: the task its bots
 * are in, the whole environment, or all users. A task is offered only when
 * the person can open it, so it always has a name.
 */
const wideningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("factory"),
    taskId: z.string(),
    name: z.string(),
  }),
  z.object({ kind: z.literal("environment") }),
  z.object({ kind: z.literal("all_users") }),
]);
export type SkillWidening = z.infer<typeof wideningSchema>;

const ownerSchema = z.object({
  kind: z.enum(["team", "user"]),
  name: z.string().nullable(),
});
export type SkillOwner = z.infer<typeof ownerSchema>;

const waitingChangeSchema = z.object({
  version: z.string(),
  /** Where the change was made: a team's environment or a person's own. */
  environment: ownerSchema,
  /** The change removes the skill. */
  gone: z.boolean(),
  /** The name the change gives the skill. */
  name: z.string(),
  by: authorSchema,
  reason: z.string(),
  at: z.number(),
});
export type WaitingChange = z.infer<typeof waitingChangeSchema>;

const inUseSchema = z.object({
  version: z.string(),
  name: z.string(),
  /** Null for a version saved before descriptions were kept; may hold line breaks. */
  description: z.string().nullable(),
  /** The places it is delivered by in this environment. */
  places: z.tuple([placeSchema], placeSchema),
  /** When the content in use last changed; a decline does not move it. */
  changedAt: z.number(),
  /** Set when this skill wins for no agent it reaches: the listed skill used instead. */
  usedInstead: z.string().nullable(),
});
export type SkillInUse = z.infer<typeof inUseSchema>;

const listedSkillFields = {
  skillId: z.string(),
  owner: ownerSchema,
  frozen: z.boolean(),
  /** This person may freeze it and settle what waits on it. Remove and Restore are anyone's; the store decides whether they wait. */
  reviewer: z.boolean(),
  /** The shared version, the base of every write; null while nothing of the skill is shared. */
  shared: z.string().nullable(),
};

/**
 * A skill with a copy in use here has a row; one without is a new skill that
 * only waits, listed for the change waiting on it, so it always has one.
 * Waiting changes are oldest first.
 */
const listedSkillSchema = z.union([
  z.object({
    ...listedSkillFields,
    inUse: inUseSchema,
    waiting: z.array(waitingChangeSchema),
  }),
  z.object({
    ...listedSkillFields,
    inUse: z.null(),
    waiting: z.tuple([waitingChangeSchema], waitingChangeSchema),
  }),
]);
export type ListedSkill = z.infer<typeof listedSkillSchema>;

/** A listed skill with a copy in use here: the only kind that has a row, so the only kind that opens. */
export type SkillWithCopy = Extract<
  ListedSkill,
  { readonly inUse: SkillInUse }
>;

/** `list`: the page's one read. The order is not the store's to give; the page sorts. */
export const skillListSchema = z.object({
  skills: z.array(listedSkillSchema),
});
export type SkillList = z.infer<typeof skillListSchema>;

const deletedSkillSchema = z.object({
  skillId: z.string(),
  name: z.string(),
  /** The removed version: the base of Restore. */
  deleted: z.object({ version: z.string(), by: authorSchema, at: z.number() }),
  /** The version Restore brings back; null when this person cannot. The one thing that decides whether Restore is drawn. */
  restore: z.string().nullable(),
});
export type DeletedSkill = z.infer<typeof deletedSkillSchema>;

/** `deleted`: the Deleted tab, newest deletion first. */
export const deletedSkillsSchema = z.object({
  skills: z.array(deletedSkillSchema),
});

const settlingSchema = z.discriminatedUnion("took", [
  /** It accepted a waiting change as it was: who asked, and why. */
  z.object({
    took: z.literal("request"),
    by: authorSchema,
    reason: z.string(),
  }),
  /** It left the shared copy as it was: a decline. */
  z.object({ took: z.literal("nothing") }),
]);

const historyVersionSchema = z.object({
  version: z.string(),
  by: authorSchema,
  reason: z.string(),
  at: z.number(),
  /** It was, or became, the shared version. */
  shared: z.boolean(),
  /** What a reviewer's settling did; null on every other version, and on a settling that did neither. */
  settled: settlingSchema.nullable(),
});
export type SkillHistoryVersion = z.infer<typeof historyVersionSchema>;

/** `history`: one skill's versions, oldest first. Whether it is frozen, and its shared version, come from the list. */
export const skillHistorySchema = z.object({
  versions: z.array(historyVersionSchema),
});
export type SkillHistory = z.infer<typeof skillHistorySchema>;

const versionFileSchema = z.object({
  path: z.string(),
  sha256: z.string(),
});
export type SkillVersionFile = z.infer<typeof versionFileSchema>;

/** `version`: one version's whole state, its files by path and fingerprint. */
export const skillVersionSchema = z.object({
  version: z.string(),
  name: z.string(),
  gone: z.boolean(),
  /** Every place for the reviewer; those that apply here for anyone else. */
  places: z.array(placeSchema),
  files: z.array(versionFileSchema),
  /**
   * Where the person may widen this version to from here, narrowest first.
   * Absent from a server that offers no widening, which leaves the chip plain.
   */
  wider: z.array(wideningSchema).optional(),
});
export type SkillVersion = z.infer<typeof skillVersionSchema>;

/** `files`: the bytes of the files asked for, base64. */
export const skillFilesSchema = z.object({
  files: z.array(z.object({ sha256: z.string(), content: z.string() })),
});

/**
 * A write that was made (200). A freeze lists the environments whose change
 * went out of use, an unfreeze those whose change went into use; the screen
 * reads only how many.
 */
export const skillWrittenSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("live") }),
  z.object({ outcome: z.literal("live_here") }),
  z.object({ outcome: z.literal("waiting") }),
  z.object({ outcome: z.literal("frozen"), held: z.array(z.unknown()) }),
  z.object({ outcome: z.literal("unfrozen"), released: z.array(z.unknown()) }),
]);
export type SkillWritten = z.infer<typeof skillWrittenSchema>;

/** The answer to a write that came too late (409): nothing was written. */
export const skillStaleSchema = z.object({ outcome: z.literal("stale") });

/** The name a skill goes by: its copy in use, or for a new skill the change that waits. */
export function skillName(skill: ListedSkill): string {
  return skill.inUse === null ? skill.waiting[0].name : skill.inUse.name;
}
