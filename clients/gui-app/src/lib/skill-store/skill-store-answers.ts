import { z } from "zod";
import {
  taskAppearanceSchema,
  taskKindSchema,
} from "@traycer/protocol/host/epic/task-kind";
import { toolCallSkillChangeSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { savedBotAppearanceSchema } from "./skills-pick";

/**
 * The skill store's answers to a person, as the Skills settings page reads
 * them, parsed at the app's boundary. Each holds only the fields the screen
 * reads; the store's own wire shapes live with the server. Times are epoch
 * milliseconds.
 */

/**
 * Who may change a skill, and what its source may do to it. `auto_update` is
 * only on a skill with a source to take updates from.
 */
const skillModeSchema = z.enum([
  "self_evolving",
  "supervised",
  "frozen",
  "auto_update",
]);
export type SkillMode = z.infer<typeof skillModeSchema>;

/** The modes an environment can start its new skills on. */
const newSkillsModeSchema = skillModeSchema.extract([
  "self_evolving",
  "supervised",
]);
export type NewSkillsMode = z.infer<typeof newSkillsModeSchema>;

/**
 * What a skill's dropdown sets: its mode, or `auto_update_proposing`, which is
 * `auto_update` on a followed skill whose agents' changes go back to its
 * repository as pull requests.
 */
export type SkillSetting = SkillMode | "auto_update_proposing";

/** A setting as the store takes it. */
export function skillSettingFields(setting: SkillSetting): {
  readonly mode: SkillMode;
  readonly agentsPropose?: true;
} {
  return setting === "auto_update_proposing"
    ? { mode: "auto_update", agentsPropose: true }
    : { mode: setting };
}

/**
 * Where a skill from a repository is changed: here, for an imported one
 * (`traycer`), or in its repository, for one of a repository the environment
 * follows (`git`).
 */
const skillHomeSchema = z.enum(["traycer", "git"]);
export type SkillHome = z.infer<typeof skillHomeSchema>;

export const skillSourceRefKindSchema = z.enum(["branch", "pinned"]);
export type SkillSourceRefKind = z.infer<typeof skillSourceRefKindSchema>;

/** The imported repository a skill receives updates from. */
export interface SkillSource {
  readonly kind: "repo";
  readonly label: string;
}

/** Repository source metadata normalized from either the full server payload or a minimal stub. */
export interface ListedSkillSource {
  readonly kind: "repo";
  readonly home: SkillHome;
  readonly label: string;
  readonly refKind: SkillSourceRefKind;
  readonly ref: string | null;
  readonly subpath: string;
  /** A followed skill's own `SKILL.md`, by its path in the repository; null when no check has seen it. */
  readonly file: string | null;
  readonly commitSha: string | null;
  readonly settled: string | null;
  readonly customized: boolean;
}

const repoSourceWireSchema = z.union([
  z.object({
    kind: z.literal("repo").optional(),
    home: skillHomeSchema.default("traycer"),
    label: z.string(),
    customized: z.boolean().optional(),
    refKind: skillSourceRefKindSchema,
    ref: z.string(),
    subpath: z.string().default(""),
    file: z.string().nullable().default(null),
    commitSha: z.string(),
    settled: z.string(),
  }),
  z.object({
    kind: z.literal("repo"),
    home: skillHomeSchema.default("traycer"),
    label: z.string(),
    customized: z.boolean().default(false),
  }),
]);

function normalizeRepoSource(
  raw: z.infer<typeof repoSourceWireSchema> | null | undefined,
  customized: boolean | undefined,
): ListedSkillSource | null {
  if (raw === null || raw === undefined) return null;
  if ("refKind" in raw) {
    return {
      kind: "repo",
      home: raw.home,
      label: raw.label,
      refKind: raw.refKind,
      ref: raw.ref,
      subpath: raw.subpath,
      file: raw.file,
      commitSha: raw.commitSha,
      settled: raw.settled,
      customized: customized ?? raw.customized ?? false,
    };
  }
  return {
    kind: "repo",
    home: raw.home,
    label: raw.label,
    refKind: "branch",
    ref: null,
    subpath: "",
    file: null,
    commitSha: null,
    settled: null,
    customized: customized ?? raw.customized,
  };
}

/**
 * The agent whose tool call made something, a bot or a bot's thread or worker:
 * the task and chat it works in, the block in that chat where the call sits,
 * and the names of the agent and the task, each null when this person cannot
 * open it. The bot it belongs to is the author's `bot`.
 */
const savedByAgentSchema = z.object({
  taskId: z.string(),
  chatId: z.string(),
  blockId: z.string(),
  name: z.string().nullable().default(null),
  taskName: z.string().nullable().default(null),
});
export type SavedByAgent = z.infer<typeof savedByAgentSchema>;

/**
 * Who asked for or made something. `bot` is the bot that did, or the bot
 * above the agent that did: its chat, null from a server from before it was
 * sent, and its name and saved look, null for a bot this person cannot open.
 */
const authorSchema = z.object({
  person: z.string().nullable(),
  /** The person's picture; null for one without, and from a server from before it was sent. */
  avatarUrl: z.string().nullable().default(null),
  bot: z
    .object({
      chatId: z.string().nullable().default(null),
      name: z.string().nullable(),
      appearance: savedBotAppearanceSchema,
    })
    .nullable(),
  /** External repository publisher (`owner/repo`) for upstream updates; null for non-source versions. */
  source: z.string().nullable().default(null),
  /**
   * Set when an agent's tool call made it; null for a person's own change and
   * anything saved before agents were recorded. A server that predates it
   * leaves it out.
   */
  agent: savedByAgentSchema.nullable().default(null),
});
export type Author = z.infer<typeof authorSchema>;

/** What a task is. A kind this build cannot read, and a server from before it was sent, read as a task. */
const placeTaskKindSchema = taskKindSchema.default("task").catch("task");
/** A task's saved look, null for none, which a factory's badge is drawn in. */
const placeTaskAppearanceSchema = taskAppearanceSchema
  .nullable()
  .default(null)
  .catch(null);

/**
 * One place a skill applies. `name` is null for a task or bot this person
 * cannot open, as is a bot's saved look. A bot names the task it is in,
 * `taskName` null when this person cannot open that task; what a server from
 * before a field leaves out reads as null.
 */
const placeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all_users") }),
  z.object({ kind: z.literal("all_environments") }),
  z.object({ kind: z.literal("environment") }),
  z.object({
    kind: z.literal("factory"),
    taskId: z.string(),
    name: z.string().nullable(),
    taskKind: placeTaskKindSchema,
    appearance: placeTaskAppearanceSchema,
  }),
  z.object({
    kind: z.literal("bot"),
    chatId: z.string(),
    taskId: z.string().nullable().default(null),
    taskName: z.string().nullable().default(null),
    taskKind: placeTaskKindSchema,
    taskAppearance: placeTaskAppearanceSchema,
    name: z.string().nullable(),
    appearance: savedBotAppearanceSchema,
  }),
]);
export type SkillPlace = z.infer<typeof placeSchema>;

const ownerSchema = z.object({
  kind: z.enum(["team", "user"]),
  name: z.string().nullable(),
  /** The owner's environment. A server from before it was sent leaves it out. */
  environmentId: z.string().nullable().default(null),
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
  /** The description the change gives the skill. Null from servers before it was sent or versions without one. */
  description: z.string().nullable().default(null),
  by: authorSchema,
  reason: z.string(),
  at: z.number(),
  /** Where the change would apply here. A server from before it was sent leaves it out. */
  places: z.array(placeSchema).default([]),
  /**
   * What taking it would change of the shared version: its name or files
   * (`text`), and where it applies, anywhere (`places`). A server from before
   * it was sent leaves it out, which reads as a change of its text.
   */
  changes: z
    .object({ text: z.boolean(), places: z.boolean() })
    .default({ text: true, places: false }),
  /** Source commit SHA for an upstream repository update; null otherwise. */
  sourceCommitSha: z.string().nullable().default(null),
});
export type WaitingChange = z.infer<typeof waitingChangeSchema>;

/** A pull request still open in a followed skill's repository: who raised it, and when. */
const skillPullRequestSchema = z.object({
  number: z.number(),
  url: z.string(),
  by: authorSchema,
  /** The others whose changes are on it. A server from before agents shared one leaves them out. */
  alsoBy: z.array(authorSchema).default([]),
  at: z.number(),
});
export type SkillPullRequest = z.infer<typeof skillPullRequestSchema>;

const inUseSchema = z.object({
  version: z.string(),
  name: z.string(),
  /** Null for a version saved before descriptions were kept; may hold line breaks. */
  description: z.string().nullable(),
  /** The places it is delivered by in this environment. */
  places: z.tuple([placeSchema], placeSchema),
  /** When the content in use last changed; a decline does not move it. */
  changedAt: z.number(),
  /** Who made that content. A server from before it was sent leaves it out. */
  by: authorSchema.nullable().default(null),
  /** Off, no agent is given it, and nothing else of it changes. A server from before a skill could be off leaves it out, as `mayTurn`. */
  on: z.boolean().default(true),
  /** This person may turn it off or on. */
  mayTurn: z.boolean().default(false),
});
export type SkillInUse = z.infer<typeof inUseSchema>;

const inUseWireSchema = inUseSchema.extend({
  /** Older servers sent `usedInstead` inside `inUse` instead of on the listed skill. */
  usedInstead: z.string().nullable().optional(),
});

const listedSkillFields = {
  skillId: z.string(),
  owner: ownerSchema,
  mode: skillModeSchema,
  /** With `auto_update` on a followed skill: agents' changes go back to its repository as pull requests. */
  agentsPropose: z.boolean().default(false),
  /**
   * Whose switch keeps agents from changing it now: this environment's, or its
   * owner's, a team whose skill reaches Personal. Null while none does. A server
   * from before the switch leaves it out.
   */
  agentsStoppedBy: z.enum(["environment", "owner"]).nullable().default(null),
  /** Oldest first. A server from before they were sent leaves them out. */
  pullRequests: z.array(skillPullRequestSchema).default([]),
  /** Whether a sourced skill carries local edits distinct from its source marker. */
  customized: z.boolean().optional(),
  /** Optional external repo source metadata for imported skills. */
  source: repoSourceWireSchema.nullable().optional(),
  /** This person may change its setting and settle what waits on it. Remove and Restore are anyone's; the store decides whether they wait. */
  reviewer: z.boolean(),
  /** The shared version, the base of every write; null while nothing of the skill is shared. */
  shared: z.string().nullable(),
  /**
   * Set when this skill wins for no agent it reaches: the listed skill used
   * instead. A server from before it was said here leaves it out.
   */
  usedInstead: z.string().nullable().default(null),
};

/**
 * A skill has a copy in use here or nothing in use. With nothing in use it is
 * listed for the change waiting on it, so it always has one. Waiting changes
 * are oldest first.
 */
const listedSkillSchema = z.union([
  z
    .object({
      ...listedSkillFields,
      usedInstead: z.string().nullable().optional(),
      inUse: inUseWireSchema,
      waiting: z.array(waitingChangeSchema),
    })
    .transform(
      ({
        inUse: { usedInstead: legacyUsedInstead, ...inUse },
        usedInstead,
        customized,
        source,
        ...rest
      }) => ({
        ...rest,
        source: normalizeRepoSource(source, customized),
        inUse,
        usedInstead:
          usedInstead !== undefined ? usedInstead : (legacyUsedInstead ?? null),
      }),
    ),
  z
    .object({
      ...listedSkillFields,
      inUse: z.null(),
      waiting: z.tuple([waitingChangeSchema], waitingChangeSchema),
    })
    .transform(({ customized, source, ...rest }) => ({
      ...rest,
      source: normalizeRepoSource(source, customized),
    })),
]);
export type ListedSkill = z.infer<typeof listedSkillSchema>;

/** The update source a listed skill can follow, or null for an ordinary, derived, or pinned skill. */
export function skillSourceOf(skill: ListedSkill): SkillSource | null {
  return skill.source !== null && skill.source.refKind === "branch"
    ? { kind: "repo", label: skill.source.label }
    : null;
}

/**
 * The mode the review of a new skill starts on: how new skills start here, or
 * Frozen for one that was added so, as one taken at a commit or tag is.
 */
export function modeOnceAccepted(
  skill: ListedSkill,
  newSkillsMode: NewSkillsMode,
): SkillMode {
  return skill.mode === "frozen" ? "frozen" : newSkillsMode;
}

/** Whether a sourced skill carries local edits distinct from its update source. */
export function skillIsCustomized(skill: ListedSkill): boolean {
  return skill.source !== null && skill.source.customized;
}

/**
 * Whether the skill is of a repository the environment follows. Its text is
 * changed there, so here it is only set, and applied to places, by an admin.
 */
export function skillIsFollowed(skill: ListedSkill): boolean {
  return skill.source !== null && skill.source.home === "git";
}

export function skillSettingOf(skill: ListedSkill): SkillSetting {
  return skill.agentsPropose ? "auto_update_proposing" : skill.mode;
}

/** A listed skill with a copy in use here: the only kind that opens. */
export type SkillWithCopy = Extract<
  ListedSkill,
  { readonly inUse: SkillInUse }
>;

const versionFileSchema = z.object({
  path: z.string(),
  sha256: z.string(),
});
export type SkillVersionFile = z.infer<typeof versionFileSchema>;

/**
 * One of Traycer's skills as this environment has it: always Traycer's latest
 * text, on or off for all of the environment. `off` is null while it is on.
 * Otherwise it says who removed it here and when, `by` null once that person's
 * account is gone; both are null for one that arrived off, as an environment
 * can ask of the skills Traycer adds.
 */
const traycerSkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  files: z.array(versionFileSchema),
  off: z
    .object({ by: z.string().nullable(), at: z.number().nullable() })
    .nullable(),
});
export type TraycerSkill = z.infer<typeof traycerSkillSchema>;

/**
 * The followed repository, by its id in `repository/list`, in which a skill
 * created here is raised as a pull request. `folder` is where, in the folder
 * followed; null is beside the skills already there.
 */
const newSkillsInSchema = z.object({
  sourceId: z.string(),
  folder: z.string().nullable().default(null),
});
export type NewSkillsIn = z.infer<typeof newSkillsInSchema>;

/** `list`: the page's one read. The order is not the store's to give; the page sorts. */
export const skillListSchema = z.object({
  /**
   * This person reviews what this environment's owner owns: what decides who
   * may change how new skills start.
   */
  reviewer: z.boolean().default(false),
  /** The mode a skill created here starts on. */
  newSkillsMode: newSkillsModeSchema,
  /** Null while a skill created here is made in Traycer. */
  newSkillsIn: newSkillsInSchema.nullable().default(null),
  /**
   * Whether agents may propose changes to a skill that a followed repository
   * adds. A server from before the setting leaves it out.
   */
  followedSkillsPropose: z.boolean().default(false),
  /** Off, the environment's agents have none of `skills` and no skill tool. */
  skillsOn: z.boolean().default(true),
  /** Off, agents use every skill and change none. A server from before the switch leaves it out. */
  agentsChangeSkills: z.boolean().default(true),
  /** Whether a skill Traycer adds later arrives on. */
  laterTraycerSkillsOn: z.boolean().default(true),
  /** A server from before they were served leaves them out. */
  traycerSkills: z.array(traycerSkillSchema).default([]),
  skills: z.array(listedSkillSchema),
});
export type SkillList = z.infer<typeof skillListSchema>;

/** `new-skills`: the setting for new skills once the change is made. */
export const newSkillsSettingSchema = z.object({
  mode: newSkillsModeSchema,
  createdIn: newSkillsInSchema.nullable().default(null),
  followedSkillsPropose: z.boolean().default(false),
});
export type NewSkillsSetting = z.infer<typeof newSkillsSettingSchema>;

/** `switch`: whether the environment's skills are on once the change is made. */
export const skillsSwitchSchema = z.object({ on: z.boolean() });

/** `later-traycer-skills`: whether a skill Traycer adds later arrives on once the change is made. */
export const laterTraycerSkillsSchema = z.object({ enabled: z.boolean() });

/** `traycer-skill`: whether the environment has the skill once the change is made. */
export const traycerSkillSettingSchema = z.object({ enabled: z.boolean() });

const deletedSkillSchema = z.object({
  skillId: z.string(),
  name: z.string(),
  /** The removed version: the base of Restore. */
  deleted: z.object({ version: z.string(), by: authorSchema, at: z.number() }),
  /** The version Restore brings back; null when this person cannot. The one thing that decides whether Restore is drawn. */
  restore: z.string().nullable(),
});
export type DeletedSkill = z.infer<typeof deletedSkillSchema>;

/** `deleted`: the skills that can be restored, newest deletion first. */
export const deletedSkillsSchema = z.object({
  skills: z.array(deletedSkillSchema),
});

const settlingSchema = z.discriminatedUnion("took", [
  /**
   * It accepted a waiting change as it was: that change's version, which a
   * chat's card for it names (null from a server that predates the field),
   * who asked, and why.
   */
  z.object({
    took: z.literal("request"),
    request: z.string().nullable().default(null),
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
  /** It removes the skill. A server that predates the field leaves it out. */
  gone: z.boolean().default(false),
  /** What a reviewer's settling did; null on every other version, and on a settling that did neither. */
  settled: settlingSchema.nullable(),
  /**
   * For a change that waited: whether the settling that ended its wait took it
   * as it was or settled on something else; null otherwise, and from a server
   * that predates the field.
   */
  decided: z.enum(["accepted", "declined"]).nullable().default(null),
  /** Source commit SHA when recorded from a repository source; null otherwise. */
  sourceCommitSha: z.string().nullable().default(null),
  /** Whether this history version carried local text edits relative to its source marker. */
  customized: z.boolean().optional(),
});
export type SkillHistoryVersion = z.infer<typeof historyVersionSchema>;

/**
 * What a skill was drafted as a copy of, History's first entry: a skill's
 * version, by the name that version has (null once that skill is gone), or one
 * of Traycer's skills, by its name.
 */
const skillDerivationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("skill"),
    skillId: z.string(),
    version: z.string(),
    name: z.string().nullable(),
  }),
  z.object({ kind: z.literal("traycer_skill"), name: z.string() }),
]);
export type SkillDerivation = z.infer<typeof skillDerivationSchema>;

/** `history`: one skill's versions, oldest first. Its current mode and shared version come from the list. */
export const skillHistorySchema = z.object({
  /** Null for a skill written from scratch, and from a server that does not say. */
  derivedFrom: skillDerivationSchema.nullable().default(null),
  versions: z.array(historyVersionSchema),
});
export type SkillHistory = z.infer<typeof skillHistorySchema>;

/** One file's bytes, base64, by fingerprint. */
const fileContentSchema = z.object({ sha256: z.string(), content: z.string() });

/**
 * `version`: one version's whole state, its files by path and fingerprint.
 * `entryFile` is `SKILL.md`'s bytes; null when it has none, when they could not
 * be read, and from a server that does not send them.
 */
export const skillVersionSchema = z.object({
  version: z.string(),
  name: z.string(),
  gone: z.boolean(),
  /** Every place for the reviewer; those that apply here for anyone else. */
  places: z.array(placeSchema),
  files: z.array(versionFileSchema),
  entryFile: fileContentSchema.nullable().default(null),
});
/** A version as the app keeps it: its `entryFile` goes to the texts kept by fingerprint. */
export type SkillVersion = Omit<
  z.infer<typeof skillVersionSchema>,
  "entryFile"
>;

/** `files` and `traycer-files`: the bytes of the files asked for. */
export const skillFilesSchema = z.object({
  files: z.array(fileContentSchema),
});
export type SkillFiles = z.infer<typeof skillFilesSchema>;

/** Why a change did not become a pull request. `number` is the person's own pull request that has the skill's name. */
const notRaisedProblemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("github"), cause: z.string() }),
  z.object({ kind: z.literal("no_write_access") }),
  z.object({
    kind: z.literal("changed_there"),
    file: z.string(),
    number: z.number(),
  }),
  z.object({ kind: z.literal("file_refused"), file: z.string() }),
  z.object({
    kind: z.literal("name_taken"),
    in: z.enum(["environment", "repository"]),
  }),
  z.object({
    kind: z.literal("already_proposed"),
    number: z.number(),
    /** The person raised it. */
    mine: z.boolean().default(true),
  }),
  z.object({ kind: z.literal("already_merged"), number: z.number() }),
  z.object({ kind: z.literal("busy") }),
]);

/**
 * What a write did (200). Setting a skill's mode lists the environments
 * whose change went out of use (`held`) or into use (`released`); the screen
 * reads only how many. A change names the skill it made, which for an add is
 * the new skill. Where new skills go to a repository, an add is `raised` there
 * as a pull request, or `not_raised`, when nothing was saved.
 */
export const skillWrittenSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("live"),
    skillId: z.string(),
    /** The shared version the change made; null when it left none. */
    version: z.string().nullable().default(null),
  }),
  z.object({ outcome: z.literal("live_here"), skillId: z.string() }),
  /** Whether the skill is on now. */
  z.object({
    outcome: z.literal("turned"),
    skillId: z.string(),
    on: z.boolean(),
  }),
  z.object({ outcome: z.literal("waiting"), skillId: z.string() }),
  z.object({
    outcome: z.literal("raised"),
    repository: z.string(),
    number: z.number(),
    /** Everyone can read the repository. A server from before it was sent leaves it out. */
    isPublic: z.boolean().default(false),
  }),
  z.object({
    outcome: z.literal("not_raised"),
    repository: z.string(),
    problem: notRaisedProblemSchema,
  }),
  z.object({
    outcome: z.literal("mode_set"),
    mode: skillModeSchema,
    held: z.array(z.unknown()),
    released: z.array(z.unknown()),
    /** Auto-update put the repository's version in place of edits made here. */
    resetFromCustomized: z.boolean().default(false),
  }),
]);
export type SkillWritten = z.infer<typeof skillWrittenSchema>;
export type SkillNotRaised = Extract<
  SkillWritten,
  { readonly outcome: "not_raised" }
>;

/** The answer to a write that came too late (409): nothing was written. */
export const skillStaleSchema = z.object({ outcome: z.literal("stale") });

/**
 * A removed skill was not restored: another skill here has its name for the
 * same agents. `repository` is there when that one follows a repository.
 */
export const skillNameTakenSchema = z.object({
  code: z.literal("skill_name_taken"),
  details: z.object({ name: z.string(), repository: z.string().optional() }),
});

/** One change that took effect here: never a decline, nor one still waiting. */
const activityChangeSchema = z.object({
  /**
   * The version it made; null when it left nothing of the skill here (a
   * removal, or a move to where this environment is not). A server from before
   * it was sent leaves it out.
   */
  version: z.string().nullable().optional(),
  /** The version used here just before it; null for a creation. */
  before: z.string().nullable(),
  at: z.number(),
  change: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("created") }),
    z.object({ kind: z.literal("removed") }),
    z.object({ kind: z.literal("restored") }),
    /** `text`: its name or files changed; `places`: where it applies changed. */
    z.object({
      kind: z.literal("changed"),
      text: z.boolean(),
      places: z.boolean(),
    }),
  ]),
  /** Who made it; for an accepted change, who asked for it. */
  by: authorSchema,
  /** It counts for the person's bell line. */
  told: z.boolean(),
});
export type ActivityChange = z.infer<typeof activityChangeSchema>;

const activitySkillSchema = z.object({
  skillId: z.string(),
  /** The name it has now, or had when it was removed. */
  name: z.string(),
  owner: ownerSchema,
  /** The version used here now; null when it is removed or no longer here. */
  now: z.string().nullable(),
  /** Where it applies here now; for a removed skill, where it applied before. */
  places: z.array(placeSchema),
  /** Newest first, only those after the read's start. */
  changes: z.tuple([activityChangeSchema], activityChangeSchema),
});
export type ActivitySkill = z.infer<typeof activitySkillSchema>;

/**
 * One thing that happened to a pull request proposed for a skill: it was
 * raised, then perhaps merged or closed.
 */
const pullRequestEventSchema = z.object({
  at: z.number(),
  kind: z.enum(["raised", "merged", "closed"]),
  /** Null for a new skill that is not here yet. */
  skillId: z.string().nullable(),
  /** The name the pull request gives the skill. */
  name: z.string(),
  /** `owner/repo`; with the number, which pull request it is. */
  repository: z.string(),
  number: z.number(),
  url: z.string(),
  /** Who proposed it, on every event: who merged or closed it is not known. */
  by: authorSchema,
});
export type PullRequestEvent = z.infer<typeof pullRequestEventSchema>;

/** A change another agent put on such a pull request after it was raised. */
const pullRequestSaveSchema = pullRequestEventSchema.omit({ kind: true });
export type PullRequestSave = z.infer<typeof pullRequestSaveSchema>;

/**
 * An admin's decision on a change that waited. One press can settle several,
 * each a decision of its own at the same moment. An accepted one that changed
 * what is used here is also among its skill's `changes`, at that moment.
 */
const skillDecisionSchema = z.object({
  /** The version that was asked for. */
  request: z.string(),
  at: z.number(),
  outcome: z.enum(["accepted", "declined"]),
  kind: z.enum(["new", "change", "removal", "restore", "update"]),
  skillId: z.string(),
  name: z.string(),
  owner: ownerSchema,
  /** The version the admin decided against; null when nothing of the skill was here. */
  before: z.string().nullable(),
  /** What accepting it made, or the text that was declined; null for a removal. */
  version: z.string().nullable(),
  /** The admin, with their agent when it carried the decision. */
  by: authorSchema,
  askedBy: authorSchema,
});
export type SkillDecision = z.infer<typeof skillDecisionSchema>;

/**
 * `activity`: each skill changed after the read's start, newest change first,
 * and what happened to pull requests and what admins decided since then, each
 * newest first.
 * `readAt` is the store's clock when it read, what the person's seen moment
 * moves to once they have looked; `seenUpTo` is that moment, null when they
 * never looked.
 */
export const skillActivitySchema = z.object({
  readAt: z.number(),
  seenUpTo: z.number().nullable(),
  skills: z.array(activitySkillSchema),
  pullRequests: z.array(pullRequestEventSchema).default([]),
  /** Newest first. */
  laterSaves: z.array(pullRequestSaveSchema).default([]),
  decisions: z.array(skillDecisionSchema).default([]),
});
export type SkillActivity = z.infer<typeof skillActivitySchema>;

/** `settings`: the change was made. */
export const skillSettingSavedSchema = z.object({});

/** `owner/repo`. */
const repositoryNameSchema = z.string();

/** A mode as a person sets it. */
const settingSetSchema = z
  .discriminatedUnion("mode", [
    z.object({ mode: skillModeSchema.exclude(["auto_update"]) }),
    z.object({ mode: z.literal("auto_update"), agentsPropose: z.boolean() }),
  ])
  .transform((set): SkillSetting =>
    set.mode === "auto_update" && set.agentsPropose
      ? "auto_update_proposing"
      : set.mode,
  );

/**
 * One setting in Sources that was changed. A repository is named, since it can
 * be followed no longer, and who gets its later skills is told as changed only.
 */
const settingChangedSchema = z.discriminatedUnion("setting", [
  z.object({
    setting: z.literal("agents_change_skills"),
    on: z.boolean(),
  }),
  z.object({
    setting: z.literal("new_skills"),
    start: z.discriminatedUnion("as", [
      z.object({ as: newSkillsModeSchema }),
      z.object({
        as: z.literal("pull_request"),
        repository: repositoryNameSchema,
        folder: z.string().nullable(),
      }),
    ]),
  }),
  z.object({ setting: z.literal("later_traycer_skills"), on: z.boolean() }),
  z.object({
    setting: z.literal("later_repository_skills"),
    repository: repositoryNameSchema,
    to: z.discriminatedUnion("set", [
      z.object({ set: z.literal("applies_to") }),
      z.object({
        set: z.literal("agents_propose"),
        agentsPropose: z.boolean(),
      }),
      z.object({ set: z.literal("on"), on: z.boolean() }),
    ]),
  }),
]);
export type SkillSettingChanged = z.infer<typeof settingChangedSchema>;

/** The versions before and after what a press did. */
const versionsSchema = { before: z.string(), version: z.string() };

/** What an admin decided on something that waited. Only a new skill had no version before it. */
function decidedSchemas<Kind extends "accepted" | "declined">(kind: Kind) {
  return [
    z.object({
      kind: z.literal(kind),
      asked: z.literal("new"),
      askedBy: authorSchema,
      version: z.string(),
    }),
    z.object({
      kind: z.literal(kind),
      asked: z.enum(["change", "restore", "update"]),
      askedBy: authorSchema,
      ...versionsSchema,
    }),
  ] as const;
}

/**
 * What one press did to one skill of the store.
 *
 * - `created`: `from` is the repository it was imported from, or that added it
 *   as one that is followed; null for one made here. `on`: whether it came in on.
 * - `changed`: its text, who gets it (`places`), or both.
 * - `updated`: its repository's new text, with the pull request that brought it.
 * - `accepted`, `declined`: `version` is what was made of it, or what was turned
 *   down; a declined removal has none. An accepted removal is `deleted`, with who
 *   asked for it.
 * - `deleted`: `undo` is what Restore can do now. `open` holds what a restore is
 *   sent, which can be newer than this line's own versions. `admins_only`: this
 *   person may not. `in_repository`: its repository took it out. `done`: the
 *   skill is in use here, or a later deletion has it.
 * - `kept`: it stayed, as a skill made here, when its repository was followed no
 *   longer.
 */
const skillHappenedSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("created"),
    version: z.string(),
    on: z.boolean(),
    from: repositoryNameSchema.nullable(),
  }),
  z.object({
    kind: z.literal("changed"),
    ...versionsSchema,
    what: z.enum(["text", "places", "both"]),
  }),
  z.object({
    kind: z.literal("updated"),
    ...versionsSchema,
    pullRequest: z.object({ number: z.number(), url: z.string() }).nullable(),
  }),
  z.discriminatedUnion("asked", decidedSchemas("accepted")),
  z.discriminatedUnion("asked", [
    ...decidedSchemas("declined"),
    z.object({
      kind: z.literal("declined"),
      asked: z.literal("removal"),
      askedBy: authorSchema,
      before: z.string(),
    }),
  ]),
  z.object({
    kind: z.literal("deleted"),
    ...versionsSchema,
    askedBy: authorSchema.nullable(),
    undo: z.discriminatedUnion("state", [
      z.object({
        state: z.literal("open"),
        base: z.string(),
        version: z.string(),
      }),
      z.object({ state: z.enum(["done", "admins_only", "in_repository"]) }),
    ]),
  }),
  z.object({ kind: z.literal("restored"), ...versionsSchema }),
  z.object({ kind: z.literal("turned"), on: z.boolean() }),
  z.object({
    kind: z.literal("mode"),
    from: settingSetSchema,
    to: settingSetSchema,
  }),
  z.object({
    kind: z.literal("kept"),
    mode: skillModeSchema.exclude(["auto_update"]),
  }),
]);
export type SkillHappened = z.infer<typeof skillHappenedSchema>;

/**
 * One thing a press did. A press can leave several lines for one skill, which
 * stand together in the order they happened: skills are counted by `skillId`.
 *
 * - `pull_request`: `proposedBy` raised it. `added_to`: somebody else's change
 *   went on it. `skillId` is null for a new skill that is not here yet.
 */
const skillLogLineSchema = z.discriminatedUnion("about", [
  z.object({
    about: z.literal("skill"),
    skillId: z.string(),
    name: z.string(),
    owner: ownerSchema,
    happened: skillHappenedSchema,
  }),
  z.object({
    about: z.literal("traycer_skill"),
    name: z.string(),
    on: z.boolean(),
  }),
  z.object({
    about: z.literal("pull_request"),
    skillId: z.string().nullable(),
    name: z.string(),
    did: z.enum(["raised", "added_to", "merged", "closed", "reopened"]),
    repository: repositoryNameSchema,
    number: z.number(),
    url: z.string(),
    proposedBy: authorSchema,
  }),
  z.object({
    about: z.literal("followed"),
    repository: repositoryNameSchema,
  }),
  z.object({
    about: z.literal("unfollowed"),
    repository: repositoryNameSchema,
    skills: z.enum(["kept", "deleted"]),
  }),
  z.object({ about: z.literal("setting"), change: settingChangedSchema }),
]);
export type SkillLogLine = z.infer<typeof skillLogLineSchema>;

/** One press: of a person, however many skills it was about, of an agent's tool, or one check of a repository. `at` is its newest line's. */
const skillLogEntrySchema = z.object({
  id: z.string(),
  at: z.number(),
  by: authorSchema,
  lines: z.tuple([skillLogLineSchema], skillLogLineSchema),
});
export type SkillLogEntry = z.infer<typeof skillLogEntrySchema>;

/**
 * What a `log` read asks for. `history`: the last 30 days, and every deletion
 * that can still be undone, however old. `unseen`: what counts for the person's
 * bell, which nobody approved since they last looked, 7 days back at most.
 */
export type SkillLogView = "history" | "unseen";

/**
 * `log`: newest first. `readAt` is the store's clock when it read, what the
 * person's seen moment moves to once they have looked; `seenUpTo` is that
 * moment, null when they never looked.
 */
export const skillLogSchema = z.object({
  readAt: z.number(),
  seenUpTo: z.number().nullable(),
  entries: z.array(skillLogEntrySchema),
});
export type SkillLog = z.infer<typeof skillLogSchema>;

/** `seen`: the person's seen moment after the move. */
export const skillSeenSchema = z.object({ seenUpTo: z.number() });

/** The name a skill goes by: its copy in use, or for one with none the change that waits. */
export function skillName(skill: ListedSkill): string {
  return skill.inUse !== null ? skill.inUse.name : skill.waiting[0].name;
}

/**
 * A skill that waits to be added: nothing of it is shared or in use here. A
 * waiting restore has the removed version shared, so it is not new.
 */
export function isNewSkill(skill: ListedSkill): boolean {
  return skill.shared === null && skill.inUse === null;
}

/**
 * A waiting change that brings a removed skill back. The list does not say
 * that the shared version is a removal, but nothing is in use here then, and
 * over a removal the server counts everything the change holds as changed.
 */
export function isRestore(skill: ListedSkill, change: WaitingChange): boolean {
  return (
    skill.shared !== null &&
    skill.inUse === null &&
    !change.gone &&
    change.changes.text &&
    change.changes.places
  );
}

/** Why a repository could not be read, or what was left out of it, in the server's own words for the person. */
const skillRepositoryFailureSchema = z.object({
  kind: z.string(),
  message: z.string(),
});

/**
 * A repository the environment has skills from, and those of its skills in use
 * here. `ref` is its branch or, for one taken at a tag or a commit
 * (`pinned`), that. `lastCheckedAt` is null while a check is owed, right after
 * a push, and always for a pinned one, which is never checked.
 */
const skillRepositorySchema = z.object({
  sourceId: z.string(),
  owner: z.string(),
  repo: z.string(),
  refKind: skillSourceRefKindSchema,
  ref: z.string(),
  subpath: z.string(),
  /**
   * Null for a repository that skills were only imported from.
   * `newSkillsFolder` is where most of its skills lie, in the folder followed.
   * The rest is how a skill starts that it adds later: who gets it (`places`),
   * whether agents propose changes to it, and whether it comes in on
   * (`laterOn`). A server from before the last two leaves them out. `notAdded`
   * names the skills it holds that are not here, since another one has the name.
   */
  follow: z
    .object({
      newSkillsFolder: z.string().default(""),
      places: z.array(placeSchema).default([]),
      agentsPropose: z.boolean().default(false),
      laterOn: z.boolean().default(true),
      notAdded: z.array(z.string()).default([]),
    })
    .nullable(),
  /** Whether Traycer may raise pull requests in it. A server from before it was sent leaves it out. */
  mayPropose: z.boolean().default(false),
  /** Whether anyone can read it; null when that is not known. */
  isPublic: z.boolean().nullable().default(null),
  /** Those of it that are here, on or off. */
  skills: z.array(
    z.object({
      skillId: z.string(),
      name: z.string(),
      on: z.boolean().default(true),
    }),
  ),
  /** How many skills it held when last read; null when nobody has counted them. */
  skillsHeld: z.number().nullable().default(null),
  lastCheckedAt: z.number().nullable(),
  failure: skillRepositoryFailureSchema.nullable(),
});
export type SkillRepository = z.infer<typeof skillRepositorySchema>;

/** `repository/list`: the repositories followed and imported from. */
export const skillRepositoriesSchema = z.object({
  repositories: z.array(skillRepositorySchema),
});

/** `repository/check`: the repositories that could not be read. */
export const skillRepositoryCheckedSchema = z.object({
  failures: z.array(skillRepositoryFailureSchema),
});

/** `repository/stop`. */
export const skillRepositoryStoppedSchema = z.object({
  outcome: z.literal("stopped"),
});

export const skillRepositorySourceSchema = z.object({
  label: z.string(),
  owner: z.string(),
  repo: z.string(),
  refKind: skillSourceRefKindSchema,
  ref: z.string(),
  commitSha: z.string(),
  subpath: z.string(),
});
export type SkillRepositorySource = z.infer<typeof skillRepositorySourceSchema>;

export const scannedRepositorySkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  path: z.string(),
  alreadyHere: z.boolean(),
  reserved: z.boolean(),
});
export type ScannedRepositorySkill = z.infer<
  typeof scannedRepositorySkillSchema
>;

/** The skills a scan could not read, each with the sentence that says why. A server from before it was sent leaves it out. */
const unreadableSkillsSchema = z
  .array(z.object({ file: z.string(), message: z.string() }))
  .default([]);
export type UnreadableSkill = z.infer<typeof unreadableSkillsSchema>[number];

/** A repository that could be read, whether or not it holds a skill. */
const scannedRepositoryFields = {
  source: skillRepositorySourceSchema,
  /** Whether Traycer may raise pull requests in it. A server from before it was sent leaves it out. */
  mayPropose: z.boolean().default(false),
  /** Null while it is not known. */
  isPublic: z.boolean().nullable().default(null),
  unreadable: unreadableSkillsSchema,
};

export const skillRepositoryScanAnswerSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("ok"),
    ...scannedRepositoryFields,
    skills: z.array(scannedRepositorySkillSchema),
    truncated: z.boolean(),
  }),
  z.object({
    outcome: z.literal("unreadable"),
    owner: z.string(),
    repo: z.string(),
    canConnect: z.boolean(),
  }),
  z.object({ outcome: z.literal("unsupported_host") }),
  z.object({ outcome: z.literal("invalid_input") }),
  z.object({
    outcome: z.literal("empty"),
    ...scannedRepositoryFields,
  }),
]);
export type SkillRepositoryScanAnswer = z.infer<
  typeof skillRepositoryScanAnswerSchema
>;
/** A repository found, with at least one skill in it. */
export type SkillRepositoryFound = Extract<
  SkillRepositoryScanAnswer,
  { readonly outcome: "ok" }
>;
/** A repository found that holds no skill, or none that can be read. */
export type SkillRepositoryEmpty = Extract<
  SkillRepositoryScanAnswer,
  { readonly outcome: "empty" }
>;

/** Why a repository could not be read, in the server's own words for the person. */
export const skillRepositoryRefusalSchema = z.object({
  code: z.string().startsWith("skill_repository_"),
  error: z.string().min(1),
});

export const skillRepositoryImportAnswerSchema = z.object({
  outcome: z.literal("imported"),
  skills: z.array(
    z.object({
      skillId: z.string(),
      name: z.string(),
      version: z.string(),
      status: z.enum(["live", "waiting"]),
    }),
  ),
  skipped: z.array(z.string()),
  /** The chosen skills that did not come for their size. A server from before it was sent leaves it out. */
  tooLarge: z.array(z.string()).default([]),
});
export type SkillRepositoryImportAnswer = z.infer<
  typeof skillRepositoryImportAnswerSchema
>;

/**
 * `repository/follow`: how many skills came at once, none when they come with
 * the first check, and the repository's id in `repository/list`, null from an
 * account service from before it was sent.
 */
export const skillRepositoryFollowAnswerSchema = z.object({
  added: z.number(),
  sourceId: z.string().nullable().default(null),
});
export type SkillRepositoryFollowAnswer = z.infer<
  typeof skillRepositoryFollowAnswerSchema
>;

/**
 * What the workers of a bot, or of its thread, changed, oldest first: each
 * change as the card in that worker's own chat tells it. `settles`: it decided
 * what waited on the skill, by an accept, a decline or a merge.
 */
export const workerSkillChangesSchema = z.object({
  changes: z.array(
    z.object({
      at: z.number(),
      change: toolCallSkillChangeSchema,
      settles: z.boolean(),
      worker: z.object({
        chatId: z.string(),
        name: z.string(),
        deleted: z.boolean(),
      }),
    }),
  ),
});
export type WorkerSkillChange = z.infer<
  typeof workerSkillChangesSchema
>["changes"][number];
