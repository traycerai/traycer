import type { z } from "zod";
import { errorBodyCode } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import {
  SupersededAuthEraError,
  type AuthService,
} from "@/lib/auth/auth-service";
import {
  laterTraycerSkillsSchema,
  skillRepositoryCheckedSchema,
  skillRepositoryFollowAnswerSchema,
  skillRepositoryImportAnswerSchema,
  skillRepositoryRefusalSchema,
  skillRepositoryScanAnswerSchema,
  skillRepositoryStoppedSchema,
  skillSeenSchema,
  skillsSwitchSchema,
  newSkillsSettingSchema,
  skillNameTakenSchema,
  skillStaleSchema,
  skillWrittenSchema,
  workerSkillChangesSchema,
  type NewSkillsIn,
  type NewSkillsMode,
  type NewSkillsSetting,
  type SkillMode,
  traycerSkillSettingSchema,
  type SkillRepositoryFollowAnswer,
  type SkillRepositoryImportAnswer,
  type SkillRepositoryScanAnswer,
  type SkillWritten,
  type WorkerSkillChange,
} from "./skill-store-answers";
import { DECIDE_FIRST } from "./skill-store-words";
import {
  skillPlacesAnswerSchema,
  type SkillPlacesAnswer,
  type SkillPlacesSearch,
} from "./skills-pick";

export type SkillStoreAuth = Pick<AuthService, "skillsRequest">;

/** Who calls the store and where: the person the query or action is for, in the environment whose settings are open. */
export interface SkillStoreCaller {
  readonly auth: SkillStoreAuth;
  readonly environmentId: string;
  readonly userId: string;
}

/**
 * The call never reached Traycer. A write may still have been delivered, so
 * the page reads again; a transport failure of that read leaves what was
 * already shown.
 */
export class SkillStoreUnreachableError extends Error {
  constructor() {
    super("Couldn't reach Traycer. Try again in a moment.");
    this.name = "SkillStoreUnreachableError";
  }
}

/**
 * The store refused a read because the person is no longer admitted to the
 * environment it names: they left the team or were removed. The bell drops
 * that configuration's requests rather than keep its last answer.
 */
export class SkillStoreNotAdmittedError extends Error {
  constructor() {
    super();
    this.name = "SkillStoreNotAdmittedError";
  }
}

/** The server could not read a repository, and `message` says why. */
export class SkillRepositoryUnreadableError extends Error {
  constructor(cause: string) {
    super(cause);
    this.name = "SkillRepositoryUnreadableError";
  }
}

/** The environment's own refusal codes, which the store answers a person who may not read it. */
const NOT_ADMITTED_CODES: ReadonlySet<string> = new Set([
  "environment_not_found",
  "environment_action_forbidden",
]);

/** The refusals explained by their code alone, each with the line its notice shows under the first. */
const EXPLAINED_REFUSALS: ReadonlyMap<string, string> = new Map([
  ["skill_reviewer_only", "Only an admin can do this."],
  ["skill_personal_reviewer_only", "Only an admin can do this."],
  ["skill_reads_only", "Only admins and editors change skills."],
  [
    "skill_name_bots_and_tasks_only",
    "Under this name it can apply only to bots and tasks.",
  ],
  [
    "skill_source_followed",
    "It is followed already. Its new skills come by themselves.",
  ],
  ["skill_decide_first", DECIDE_FIRST],
  ["skill_new_skills_elsewhere", "New skills no longer go to that repository."],
]);

/** The line a refusal's notice shows under the first; undefined for one the app cannot explain. */
function explainedRefusal(body: unknown): string | undefined {
  const taken = skillNameTakenSchema.safeParse(body);
  if (taken.success) {
    const { name, repository } = taken.data.details;
    return repository === undefined
      ? `${name} is already here. Delete it first to restore this one.`
      : `${name} already comes from ${repository}.`;
  }
  const code = errorBodyCode(body);
  return code === null ? undefined : EXPLAINED_REFUSALS.get(code);
}

interface SkillStoreAnswer {
  readonly status: number;
  /** The answer's JSON; undefined when it had none. */
  readonly body: unknown;
}

/**
 * One call to the skill store. A failure the app can explain throws with the
 * line its notice shows under the first; every other answer, a refusal
 * included, is returned for the caller to read.
 */
async function callSkillStore(
  auth: SkillStoreAuth,
  userId: string,
  route: SkillsRoute,
  request: object,
): Promise<SkillStoreAnswer> {
  const result = await sentThroughShell(auth, userId, route, request);
  if (result.kind === "no_response") throw new SkillStoreUnreachableError();
  if (result.kind === "unauthorized" || result.status === 401)
    throw new Error("Sign in again.");
  const body = jsonOf(result.text);
  const explained = explainedRefusal(body);
  if (explained !== undefined) throw new Error(explained);
  return { status: result.status, body };
}

/**
 * The shell answers every request it sent. A call that fails on the way to it
 * reached no server either, so it is said as no answer, never in the shell's
 * own words.
 */
async function sentThroughShell(
  auth: SkillStoreAuth,
  userId: string,
  route: SkillsRoute,
  body: object,
): Promise<SkillsRequestResult> {
  try {
    return await auth.skillsRequest(route, body, userId);
  } catch (error) {
    // Another account is not a missed delivery. The caller keeps the error
    // so the answer is not stored, or toasted, as this person's.
    if (error instanceof SupersededAuthEraError) throw error;
    return { kind: "no_response" };
  }
}

function jsonOf(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A request that acts in the caller's environment, as the person signed in. */
function requestInEnvironment(
  caller: SkillStoreCaller,
  fields: object,
): object {
  return {
    caller: { as: "person", environmentId: caller.environmentId },
    ...fields,
  };
}

function answerAs<T>(answer: SkillStoreAnswer, schema: z.ZodType<T>): T {
  const parsed = answer.status === 200 ? schema.safeParse(answer.body) : null;
  if (parsed === null || !parsed.success) throw new Error();
  return parsed.data;
}

/** An answer about a repository, which says in words for the person why it could not be read. */
function repositoryAnswerAs<T>(
  answer: SkillStoreAnswer,
  schema: z.ZodType<T>,
): T {
  const refusal = skillRepositoryRefusalSchema.safeParse(answer.body);
  if (refusal.success)
    throw new SkillRepositoryUnreadableError(refusal.data.error);
  return answerAs(answer, schema);
}

/** A read's answer as `schema` holds it. Anything else fails, and the page says it could not read. */
export async function readSkillStore<T>(
  caller: SkillStoreCaller,
  route: Exclude<
    SkillsRoute,
    | "write"
    | "traycer-skill"
    | "places"
    | "worker-changes"
    | "seen"
    | "settings"
    | "new-skills"
    | "switch"
    | "later-traycer-skills"
    | "repository/scan"
    | "repository/import"
    | "repository/check"
    | "repository/follow"
    | "repository/stop"
  >,
  fields: object,
  schema: z.ZodType<T>,
): Promise<T> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    route,
    requestInEnvironment(caller, fields),
  );
  if (
    answer.status !== 200 &&
    NOT_ADMITTED_CODES.has(errorBodyCode(answer.body) ?? "")
  )
    throw new SkillStoreNotAdmittedError();
  return answerAs(answer, schema);
}

/**
 * One page of the search for the places skills apply to. It searches the
 * person's environments rather than acting in one, so it names none as its
 * caller. `cursor` is null for the first page, else the previous page's
 * `nextCursor`.
 */
export async function readSkillPlaces(
  auth: SkillStoreAuth,
  userId: string,
  search: SkillPlacesSearch,
  cursor: string | null,
): Promise<SkillPlacesAnswer> {
  const answer = await callSkillStore(auth, userId, "places", {
    ...search,
    cursor,
  });
  return answerAs(answer, skillPlacesAnswerSchema);
}

/**
 * What the workers of the bot or thread `chatId` changed, oldest first. It goes
 * by who can read that chat and its workers', so it names no environment as its
 * caller.
 */
export async function readWorkerSkillChanges(
  auth: SkillStoreAuth,
  userId: string,
  taskId: string,
  chatId: string,
): Promise<readonly WorkerSkillChange[]> {
  const answer = await callSkillStore(auth, userId, "worker-changes", {
    taskId,
    chatId,
  });
  return answerAs(answer, workerSkillChangesSchema).changes;
}

/**
 * Moves the person's seen moment in the caller's environment to `upTo`, an
 * activity answer's `readAt`. The store never moves it back, so a late or
 * repeated call changes nothing.
 */
export async function writeSkillsSeen(
  caller: SkillStoreCaller,
  upTo: number,
): Promise<void> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "seen",
    requestInEnvironment(caller, { upTo }),
  );
  answerAs(answer, skillSeenSchema);
}

/**
 * A change of an environment's settings for new skills: only what the person
 * changed, so that it never undoes what somebody else set meanwhile. What is
 * undefined stays as it is. A null `createdIn` makes new skills in Traycer.
 */
export interface NewSkillsChange {
  readonly mode: NewSkillsMode | undefined;
  readonly createdIn: NewSkillsIn | null | undefined;
  readonly followedSkillsPropose: boolean | undefined;
}

/**
 * One setting of an environment for its skills, as `settings` takes it: one at
 * a time, so that a page never undoes what somebody else set meanwhile.
 *
 * - `agents_change_skills`: off, agents use every skill and change none.
 * - `new_skills`: how a skill starts that an agent creates. `folder` is where in
 *   the folder followed; null is beside the skills already there. A folder counts
 *   only for the repository new skills go to already, which is picked without one.
 * - `later_traycer_skills`: whether a skill Traycer adds later arrives on.
 * - `later_repository_skills`: how one starts that a followed repository adds
 *   later. It changes no skill that is here.
 */
export type SkillSettingChange =
  | { readonly setting: "agents_change_skills"; readonly on: boolean }
  | {
      readonly setting: "new_skills";
      readonly start:
        | { readonly as: NewSkillsMode }
        | {
            readonly as: "pull_request";
            readonly sourceId: string;
            readonly folder: string | null;
          };
    }
  | { readonly setting: "later_traycer_skills"; readonly on: boolean }
  | {
      readonly setting: "later_repository_skills";
      readonly sourceId: string;
      readonly to:
        | { readonly set: "applies_to"; readonly appliesTo: object }
        | { readonly set: "agents_propose"; readonly agentsPropose: boolean }
        | { readonly set: "on"; readonly on: boolean };
    };

/** GitHub acts by itself on what lies in the folder chosen for new skills, or no folder can have the name. */
export class NewSkillsFolderRefusedError extends Error {
  constructor(readonly folder: string) {
    super(`${folder} can't hold skills.`);
    this.name = "NewSkillsFolderRefusedError";
  }
}

/** Sets the caller's environment's setting for new skills, and answers the one now held. Only the environment's reviewer is let. */
export async function writeNewSkillsSetting(
  caller: SkillStoreCaller,
  change: NewSkillsChange,
): Promise<NewSkillsSetting> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "new-skills",
    requestInEnvironment(caller, change),
  );
  const folder = change.createdIn?.folder ?? null;
  // 400 is the server's word for a folder that is no path in a repository.
  if (
    folder !== null &&
    (answer.status === 400 ||
      errorBodyCode(answer.body) === "skill_new_skills_folder_refused")
  )
    throw new NewSkillsFolderRefusedError(folder);
  return answerAs(answer, newSkillsSettingSchema);
}

/** Turns the caller's environment's skills on or off, and answers which they now are. Only the environment's reviewer is let. */
export async function writeSkillsSwitch(
  caller: SkillStoreCaller,
  on: boolean,
): Promise<boolean> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "switch",
    requestInEnvironment(caller, { on }),
  );
  return answerAs(answer, skillsSwitchSchema).on;
}

/** Sets whether a skill Traycer adds later arrives on, and answers which now holds. Only the environment's reviewer is let. */
export async function writeLaterTraycerSkills(
  caller: SkillStoreCaller,
  enabled: boolean,
): Promise<boolean> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "later-traycer-skills",
    requestInEnvironment(caller, { enabled }),
  );
  return answerAs(answer, laterTraycerSkillsSchema).enabled;
}

/** Removes one of Traycer's skills from the caller's environment, or brings it back, for anyone in it. */
export async function writeTraycerSkillSetting(
  caller: SkillStoreCaller,
  name: string,
  enabled: boolean,
  press: string | null,
): Promise<void> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "traycer-skill",
    requestInEnvironment(caller, { name, enabled, ...pressField(press) }),
  );
  answerAs(answer, traycerSkillSettingSchema);
}

/**
 * The id that every write of one press carries, which makes them one entry in
 * History (`sendEachSkillWrite`). Null for a press that sends one write, which
 * is an entry without it.
 */
function pressField(press: string | null): { readonly press?: string } {
  return press === null ? {} : { press };
}

export type SkillStoreWriteAnswer =
  | { readonly kind: "written"; readonly answer: SkillWritten }
  | { readonly kind: "stale" };

/**
 * A write's answer: what was written, or `stale` when it came too late (409)
 * and nothing was written. A skill over what a request, or a file in the store,
 * may weigh fails with that reason (413). Any other answer, an unreadable one
 * included, fails with no reason the app can give.
 */
export async function writeSkillStore(
  caller: SkillStoreCaller,
  operation: object,
  press: string | null,
): Promise<SkillStoreWriteAnswer> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "write",
    requestInEnvironment(caller, { operation, ...pressField(press) }),
  );
  if (answer.status === 409 && skillStaleSchema.safeParse(answer.body).success)
    return { kind: "stale" };
  if (answer.status === 413) throw new Error("The skill is too large.");
  const written =
    answer.status === 200 ? skillWrittenSchema.safeParse(answer.body) : null;
  if (written === null || !written.success) throw new Error();
  return { kind: "written", answer: written.data };
}

/** Scans a GitHub repository reference for valid skills in `caller.environmentId`. */
export async function scanSkillRepository(
  caller: SkillStoreCaller,
  input: string,
): Promise<SkillRepositoryScanAnswer> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "repository/scan",
    requestInEnvironment(caller, { input }),
  );
  return repositoryAnswerAs(answer, skillRepositoryScanAnswerSchema);
}

/** Imports selected skills from a scanned GitHub repository commit. */
export async function importSkillRepository(
  caller: SkillStoreCaller,
  body: {
    readonly source: {
      readonly owner: string;
      readonly repo: string;
      readonly refKind: "branch" | "pinned";
      readonly ref: string;
      readonly commitSha: string;
      readonly subpath: string;
    };
    readonly skillNames: readonly string[];
    readonly appliesTo: object;
    readonly mode: SkillMode;
  },
): Promise<SkillRepositoryImportAnswer> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "repository/import",
    requestInEnvironment(caller, body),
  );
  return repositoryAnswerAs(answer, skillRepositoryImportAnswerSchema);
}

/** Checks one repository for changes now. Throws with the cause when it could not be read. */
export async function checkSkillRepository(
  caller: SkillStoreCaller,
  sourceId: string,
): Promise<void> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "repository/check",
    requestInEnvironment(caller, { sourceId }),
  );
  const { failures } = repositoryAnswerAs(answer, skillRepositoryCheckedSchema);
  if (failures.length > 0)
    throw new SkillRepositoryUnreadableError(failures[0].message);
}

/** What becomes of a repository's skills here once it is no longer followed: they stay as skills made here, or are deleted. */
type SkillsOfStopped = "keep" | "remove";

export async function stopFollowingSkillRepository(
  caller: SkillStoreCaller,
  sourceId: string,
  skills: SkillsOfStopped,
): Promise<void> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "repository/stop",
    requestInEnvironment(caller, {
      sourceId,
      // The store keeps them unless it is told to remove them.
      skills: skills === "remove" ? "remove" : undefined,
    }),
  );
  repositoryAnswerAs(answer, skillRepositoryStoppedSchema);
}

/** Follows a branch of a scanned GitHub repository, or a folder in it, with every skill it holds. */
export async function followSkillRepository(
  caller: SkillStoreCaller,
  body: {
    readonly source: {
      readonly owner: string;
      readonly repo: string;
      readonly ref: string;
      readonly subpath: string;
    };
    readonly appliesTo: object;
    readonly mode: SkillMode;
    readonly agentsPropose?: true;
  },
): Promise<SkillRepositoryFollowAnswer> {
  const answer = await callSkillStore(
    caller.auth,
    caller.userId,
    "repository/follow",
    requestInEnvironment(caller, body),
  );
  return repositoryAnswerAs(answer, skillRepositoryFollowAnswerSchema);
}
