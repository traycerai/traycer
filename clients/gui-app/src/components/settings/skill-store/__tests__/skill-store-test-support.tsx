import type { ReactNode } from "react";
import { Toaster, toast } from "sonner";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { expect, vi, type MockInstance } from "vitest";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  TaskAppearance,
  TaskKind,
} from "@traycer/protocol/host/epic/task-kind";
import type {
  TraycerSkill,
  WorkerSkillChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  mountTeamPage,
  poolSource,
  personalPoolSource,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import type { AppliesTo } from "@/lib/skill-store/skill-applies-to";
import { WHO_GETS_IT } from "@/lib/skill-store/skill-store-words";
import { SkillsSidebarCount } from "@/components/settings/skill-store/skills-sidebar-count";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
} from "@/lib/settings-environment-pages";
import { type SkillsPick } from "@/lib/skill-store/skills-pick";
import { useSkillChangeLinesStore } from "@/stores/notifications/skill-change-lines-store";
import { useSkillReviewRequestsStore } from "@/stores/notifications/skill-review-requests-store";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { BellReader } from "./bell-reader";
import { stopHoldingDrawing } from "./diff-drawing-gate";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The agent whose tool call made a version, as the server names it for the
 * person. Each name is null where the person cannot open that chat or task.
 */
export type SavedByAgent = {
  readonly taskId: string;
  readonly chatId: string;
  readonly kind: "bot" | "worker" | "agent";
  readonly botChatId: string | null;
  readonly blockId: string;
  readonly name: string | null;
  readonly botName: string | null;
  readonly taskName: string | null;
};

/** The answers of `contract.md`, as the server sends them. */
export type Author = {
  readonly person: string | null;
  /** The person's picture; absent from a server from before it was sent. */
  readonly avatarUrl?: string | null;
  /**
   * The bot that made it, by its chat and its saved look (null for none); the
   * name, the look and, from a server before they were sent, the chat are
   * each null or absent for a bot this person cannot open.
   */
  readonly bot: {
    readonly name: string | null;
    readonly chatId?: string | null;
    readonly appearance?: ChatAppearance | null;
  } | null;
  /** Repository source (`owner/repo`) on an update recorded from a branch source. */
  readonly source?: string | null;
  /** Absent from a server that predates agents being recorded, read as null. */
  readonly agent?: SavedByAgent | null;
};

export type Owner = {
  readonly kind: "team" | "user";
  readonly name: string | null;
  /** The owner's environment; a server from before it was sent leaves it out. */
  readonly environmentId?: string | null;
};

export type Place =
  | { readonly kind: "all_users" }
  | { readonly kind: "all_environments" }
  | { readonly kind: "environment" }
  | {
      readonly kind: "factory";
      readonly taskId: string;
      readonly name: string | null;
      /** Whether the task is a factory; a server from before it was sent leaves it out, read as a task. */
      readonly taskKind?: TaskKind;
      /** A factory's saved look, which its badge is drawn in; a server from before it was sent leaves it out. */
      readonly appearance?: TaskAppearance | null;
    }
  | {
      readonly kind: "bot";
      readonly chatId: string;
      /** The task the bot is in; a server from before it was sent leaves it out. */
      readonly taskId?: string | null;
      readonly name: string | null;
      /** The bot's saved look, null for none; a server from before it was sent leaves it out. */
      readonly appearance?: ChatAppearance | null;
      /** The bot's task by name, whether it is a factory, and its saved look; a server from before them leaves them out. */
      readonly taskName?: string | null;
      readonly taskKind?: TaskKind;
      readonly taskAppearance?: TaskAppearance | null;
    };

export type WaitingChange = {
  readonly version: string;
  readonly environment: Owner;
  readonly gone: boolean;
  readonly name: string;
  /** The waiting version's description; a server from before it was sent leaves it out. */
  readonly description?: string | null;
  readonly by: Author;
  readonly reason: string;
  readonly at: number;
  /** Where the change would apply here; a server from before it was sent leaves it out. */
  readonly places?: readonly Place[];
  /** What taking it would change of the shared version; a server from before it was sent leaves it out. */
  readonly changes?: {
    readonly text: boolean;
    readonly places: boolean;
  };
  readonly sourceCommitSha?: string | null;
};

export type SkillMode =
  | "self_evolving"
  | "supervised"
  | "frozen"
  | "auto_update";

/** The modes an environment can start its new skills on. */
export type NewSkillsMode = "self_evolving" | "supervised";

/** What a skill's dropdown sets: a mode, or Auto-update with agents proposing. */
export type SkillSetting = SkillMode | "auto_update_proposing";

/** Where a skill from a repository is changed: here (imported) or there (followed). */
export type SkillHome = "traycer" | "git";

export type SkillSourceRef = {
  readonly label: string;
  /** A server from before it was sent leaves it out, which reads as imported. */
  readonly home?: SkillHome;
  readonly refKind: "branch" | "pinned";
  readonly ref: string;
  readonly commitSha: string;
  readonly subpath: string;
  readonly settled: string;
};

export type SkillSource =
  | {
      readonly kind: "repo";
      readonly label: string;
      readonly home?: SkillHome;
      readonly customized?: boolean;
    }
  | SkillSourceRef;

/** A pull request still open on a followed skill, as the list sends it. */
export type PullRequest = {
  readonly number: number;
  readonly url: string;
  readonly by: Author;
  /** A server from before bots shared a pull request leaves it out. */
  readonly alsoBy?: readonly Author[];
  readonly at: number;
};

/** A row of `repository/list`, as far as the app reads it. */
export type RepositoryRow = {
  readonly sourceId?: string;
  readonly owner?: string;
  readonly repo?: string;
  /** `pinned`: the import was taken at a tag or a commit. */
  readonly refKind?: "branch" | "pinned";
  readonly ref?: string;
  readonly subpath?: string;
  /**
   * Null for a repository that skills were only imported from. What a case
   * leaves out of a followed one is as `FOLLOWED` has it: who gets the skills
   * it adds later, whether agents propose, and whether they come in on.
   */
  readonly follow?: RepositoryFollow | null;
  readonly mayPropose?: boolean;
  /** Null where GitHub has not said; a server from before it was sent leaves it out. */
  readonly isPublic?: boolean | null;
  readonly skills: readonly {
    readonly skillId: string;
    readonly name?: string;
    readonly on?: boolean;
  }[];
  /** How many skills it held when last read; left out, nobody has counted them. */
  readonly skillsHeld?: number | null;
  /** Null while a check is owed, and for a pinned one. */
  readonly lastCheckedAt?: number | null;
  readonly failure?: {
    readonly kind: string;
    readonly message: string;
  } | null;
};

/** How a followed repository's later skills start, as the server sends it. */
export type RepositoryFollow = {
  readonly newSkillsFolder?: string;
  readonly places?: readonly Place[];
  readonly agentsPropose?: boolean;
  readonly laterOn?: boolean;
};

const FOLLOWED = {
  places: [{ kind: "environment" }],
  agentsPropose: false,
  laterOn: true,
};

/** What the server always says of a repository, for the fields a case leaves out. */
const UNFOLLOWED_REPOSITORY = {
  sourceId: "source-1",
  owner: "acme",
  repo: "skills",
  refKind: "branch",
  ref: "main",
  subpath: "",
  follow: null,
  lastCheckedAt: null,
  failure: null,
};

export type ListedSkill = {
  readonly skillId: string;
  readonly owner: Owner;
  readonly mode: SkillMode;
  readonly agentsPropose?: boolean;
  readonly pullRequests?: readonly PullRequest[];
  readonly customized?: boolean;
  /** Optional external repo source metadata for imported skills. */
  readonly source?: SkillSource | null;
  readonly reviewer: boolean;
  readonly shared: string | null;
  readonly inUse: {
    readonly version: string;
    readonly name: string;
    readonly description: string | null;
    readonly places: readonly Place[];
    /** A server from before a skill could be turned off leaves both out. */
    readonly on?: boolean;
    readonly mayTurn?: boolean;
    readonly changedAt: number;
    /** Who made the text in use; a server from before it was sent leaves it out. */
    readonly by?: Author | null;
  } | null;
  /** Set when this skill wins for no agent it reaches: the listed skill used instead. A server from before it was sent leaves it out. */
  readonly usedInstead?: string | null;
  readonly waiting: readonly WaitingChange[];
};

export type DeletedSkill = {
  readonly skillId: string;
  readonly name: string;
  readonly deleted: {
    readonly version: string;
    readonly by: Author;
    readonly at: number;
  };
  readonly restore: string | null;
};

export type HistoryVersion = {
  readonly version: string;
  readonly by: Author;
  readonly reason: string;
  readonly at: number;
  readonly shared: boolean;
  /** It removes the skill; absent from a server that predates the field. */
  readonly gone?: boolean;
  readonly settled:
    | {
        readonly took: "request";
        /** The waiting change it took, which that change's chat card names; absent from a server that predates the field. */
        readonly request?: string | null;
        readonly by: Author;
        readonly reason: string;
      }
    | { readonly took: "nothing" }
    | null;
  /** For a change that waited: how the settling that ended its wait decided it. Absent from a server that predates the field. */
  readonly decided?: "accepted" | "declined" | null;
  readonly sourceCommitSha?: string | null;
  readonly customized?: boolean;
};

/** What a copied skill was drafted from, as History's answer sends it. */
export type SkillDerivation =
  | {
      readonly kind: "skill";
      readonly skillId: string;
      readonly version: string;
      readonly name: string | null;
    }
  | { readonly kind: "traycer_skill"; readonly name: string };

export type VersionAnswer = {
  readonly version: string;
  readonly name: string;
  readonly gone: boolean;
  readonly places: readonly Place[];
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
};

export const ENVIRONMENT_ID = "env-a";
export const PERSONAL_ENVIRONMENT_ID = "env-personal";
export const SIGNED_IN_USER = "user-me";

/** An environment as the picker's search names it. */
export type PlaceEnvironment = {
  readonly environmentId: string;
  readonly name: string;
  readonly personal: boolean;
};

/** A row of the picker's search, as `POST /api/skills/places` answers it. */
export type PlaceRow =
  | { readonly kind: "environment"; readonly environment: PlaceEnvironment }
  | {
      readonly kind: "task";
      readonly taskId: string;
      readonly name: string;
      readonly environment: PlaceEnvironment;
    }
  | {
      readonly kind: "bot";
      readonly taskId: string;
      readonly chatId: string;
      readonly name: string;
      /** The bot's saved look, null for none; a server from before it was sent leaves it out. */
      readonly appearance?: ChatAppearance | null;
      /** The bot's task, by name; a server from before it was sent leaves it out. */
      readonly taskName?: string;
      readonly environment: PlaceEnvironment;
    };

export const PERSONAL_PLACE: PlaceEnvironment = {
  environmentId: PERSONAL_ENVIRONMENT_ID,
  name: "Personal",
  personal: true,
};

export const ACME_PLACE: PlaceEnvironment = {
  environmentId: ENVIRONMENT_ID,
  name: "Acme",
  personal: false,
};

/** The row kind each of the picker's filters keeps; `all` keeps every kind. */
const PLACE_KIND_OF_FILTER: ReadonlyMap<string, PlaceRow["kind"]> = new Map([
  ["environments", "environment"],
  ["tasks", "task"],
  ["bots", "bot"],
]);

export function environmentRow(environment: PlaceEnvironment): PlaceRow {
  return { kind: "environment", environment };
}

export function taskRow(
  taskId: string,
  name: string,
  environment: PlaceEnvironment,
): PlaceRow {
  return { kind: "task", taskId, name, environment };
}

/** A bot's row as a server from before bots named their task and look answers it. */
export function botRow(
  taskId: string,
  chatId: string,
  name: string,
  environment: PlaceEnvironment,
): PlaceRow {
  return { kind: "bot", taskId, chatId, name, environment };
}

/** A bot's row as the server answers it now: with its task's name and its saved look, null for none. */
export function taskBotRow(fields: {
  readonly taskId: string;
  readonly taskName: string;
  readonly chatId: string;
  readonly name: string;
  readonly appearance: ChatAppearance | null;
  readonly environment: PlaceEnvironment;
}): PlaceRow {
  return { kind: "bot", ...fields };
}

const MINUTE = 60_000;

/** An epoch-millisecond time `minutes` before now: a row's age reads "10m" for 10. */
export function minutesAgo(minutes: number): number {
  return Date.now() - minutes * MINUTE;
}

export const WHOLE_ENVIRONMENT: Place = { kind: "environment" };

export const NOBODY: Author = { person: null, bot: null };

export function byPerson(person: string): Author {
  return { person, bot: null };
}

/** A bot as a server from before its chat and look were sent names it. */
export function byBot(name: string | null): Author {
  return { person: null, bot: { name } };
}

/** A bot as the server names it now: by its chat, with its saved look (null for none). */
export function byBotChat(
  chatId: string,
  name: string | null,
  appearance: ChatAppearance | null,
): Author {
  return { person: null, bot: { chatId, name, appearance } };
}

/** One change that took effect, as `activity` sends it. */
type ActivityChangeEntry = {
  /** The version it made; null when it left nothing of the skill here. */
  readonly version: string | null;
  readonly before: string | null;
  readonly at: number;
  readonly change:
    | { readonly kind: "created" | "removed" | "restored" }
    | {
        readonly kind: "changed";
        readonly text: boolean;
        readonly places: boolean;
      };
  readonly by: Author;
  readonly told: boolean;
};

/**
 * One change that took effect, as `activity` sends it. `told` is the server's
 * fact about the bell; a case sets it rather than re-deciding who is told.
 */
export function activityChange(fields: {
  readonly at: number;
  readonly version?: string | null;
  readonly before?: string | null;
  readonly kind?: "created" | "removed" | "restored" | "changed";
  readonly text?: boolean;
  readonly places?: boolean;
  readonly by?: Author;
  readonly told?: boolean;
}): ActivityChangeEntry {
  const kind = fields.kind ?? "changed";
  // A removal leaves nothing here, so the store names no version for it.
  const made = kind === "removed" ? null : "after";
  return {
    version: fields.version === undefined ? made : fields.version,
    before: fields.before === undefined ? "before" : fields.before,
    at: fields.at,
    change:
      kind === "changed"
        ? { kind, text: fields.text ?? true, places: fields.places ?? false }
        : { kind },
    by: fields.by ?? byBot("Integration head"),
    told: fields.told ?? true,
  };
}

/**
 * One decision on a proposed change, as `activity` sends it: unless a case says
 * otherwise, Ada's on Scout's. A skill's name is its id.
 */
export function skillDecision(fields: {
  readonly at: number;
  readonly kind: "new" | "change" | "removal" | "restore" | "update";
  readonly outcome: "accepted" | "declined";
  readonly skillId: string;
  readonly request?: string;
  readonly before?: string | null;
  readonly version?: string | null;
  readonly by?: Author;
  readonly askedBy?: Author;
}) {
  const held = fields.kind === "new" ? null : "before";
  // A removal has no text of its own, accepted or declined.
  const made = fields.kind === "removal" ? null : "after";
  return {
    request:
      fields.request ?? `${fields.skillId}:${fields.kind}:${fields.outcome}`,
    at: fields.at,
    outcome: fields.outcome,
    kind: fields.kind,
    skillId: fields.skillId,
    name: fields.skillId,
    owner: { kind: "team", name: "Acme" },
    before: fields.before === undefined ? held : fields.before,
    version: fields.version === undefined ? made : fields.version,
    by: fields.by ?? byPerson("Ada"),
    askedBy: fields.askedBy ?? byBot("Scout"),
  };
}

/** One thing that happened to pull request `number` of `acme/skills`, as `activity` sends it. */
export function pullRequestEvent(fields: {
  readonly at: number;
  readonly kind: "raised" | "merged" | "closed";
  readonly number: number;
  readonly skillId: string | null;
  readonly name: string;
  readonly by: Author;
}): {
  readonly at: number;
  readonly kind: "raised" | "merged" | "closed";
  readonly number: number;
  readonly skillId: string | null;
  readonly name: string;
  readonly by: Author;
  readonly repository: string;
  readonly url: string;
} {
  return {
    ...fields,
    repository: "acme/skills",
    url: `https://github.com/acme/skills/pull/${String(fields.number)}`,
  };
}

/** A change a later bot put on pull request `number` of `acme/skills`, as `activity` sends it. */
export function laterSave(fields: {
  readonly at: number;
  readonly number: number;
  readonly skillId: string;
  readonly name: string;
  readonly by: Author;
}): {
  readonly at: number;
  readonly number: number;
  readonly skillId: string;
  readonly name: string;
  readonly by: Author;
  readonly repository: string;
  readonly url: string;
} {
  return {
    ...fields,
    repository: "acme/skills",
    url: `https://github.com/acme/skills/pull/${String(fields.number)}`,
  };
}

/** One skill in an `activity` answer. Changes are newest first, and at least one. */
export function activitySkill(fields: {
  readonly skillId: string;
  readonly name?: string;
  readonly owner?: Owner;
  readonly now?: string | null;
  readonly places?: readonly Place[];
  readonly changes: readonly [ActivityChangeEntry, ...ActivityChangeEntry[]];
}): {
  readonly skillId: string;
  readonly name: string;
  readonly owner: Owner;
  readonly now: string | null;
  readonly places: readonly Place[];
  readonly changes: typeof fields.changes;
} {
  return {
    skillId: fields.skillId,
    name: fields.name ?? fields.skillId,
    owner: fields.owner ?? { kind: "team", name: "traycerai" },
    now: fields.now === undefined ? `${fields.skillId}-now` : fields.now,
    places: fields.places ?? [WHOLE_ENVIRONMENT],
    changes: fields.changes,
  };
}

/**
 * A worker's save, named for a person who may open its chat: a worker called
 * `name` under the bot Scribe, told as the server tells it, with the bot
 * above in `bot` too. Override only what a case is about; a null `name` is a
 * chat the person cannot open, a null `botChatId` a worker with no known bot.
 */
export function byAgent(fields: Partial<SavedByAgent>): Author {
  const agent: SavedByAgent = {
    taskId: "task-1",
    chatId: "chat-worker",
    kind: "worker",
    botChatId: "chat-scribe",
    blockId: "block-1",
    name: "Reword steps",
    botName: "Scribe",
    taskName: "Release notes",
    ...fields,
  };
  return {
    person: null,
    bot:
      agent.botChatId === null
        ? null
        : { chatId: agent.botChatId, name: agent.botName, appearance: null },
    agent,
  };
}

/**
 * A save by a thread or worker of the bot `of` names (`byBotChat`), with that
 * bot's look; override what a case says of the agent itself.
 */
export function byWorkerOf(of: Author, fields: Partial<SavedByAgent>): Author {
  return {
    ...byAgent({
      botChatId: of.bot?.chatId ?? null,
      botName: of.bot?.name ?? null,
      ...fields,
    }),
    bot: of.bot,
  };
}

/** An update recorded from a GitHub repository branch source (`owner/repo`). */
export function bySource(source: string): Author {
  return { person: null, bot: null, source };
}

/** A skill with a copy in use here; override only what a case is about. */
export function listedSkill(
  fields: Partial<ListedSkill> & { readonly skillId: string },
): ListedSkill {
  return {
    owner: { kind: "team", name: "Acme" },
    mode: "self_evolving",
    reviewer: true,
    shared: `${fields.skillId}-v1`,
    inUse: {
      version: `${fields.skillId}-v1`,
      name: fields.skillId,
      description: null,
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(10),
    },
    waiting: [],
    ...fields,
  };
}

/** A change waiting on a skill, as the list sends it. */
export function waitingChange(
  fields: Partial<WaitingChange> & { readonly version: string },
): WaitingChange {
  return {
    environment: { kind: "team", name: "Acme" },
    gone: false,
    name: "changed",
    by: byBot("Scribe"),
    reason: "Tightened the steps.",
    at: minutesAgo(30),
    ...fields,
  };
}

export function deletedSkill(
  fields: Partial<DeletedSkill> & { readonly skillId: string },
): DeletedSkill {
  return {
    name: fields.skillId,
    deleted: {
      version: `${fields.skillId}-gone`,
      by: byPerson("Dana"),
      at: minutesAgo(60),
    },
    restore: `${fields.skillId}-v1`,
    ...fields,
  };
}

/** One of Traycer's skills as the list sends it, on unless a case says who turned it off. */
export function traycerSkill(
  fields: Partial<TraycerSkill> & { readonly name: string },
): TraycerSkill {
  return {
    description: `What ${fields.name} does.`,
    files: [
      { path: "SKILL.md", sha256: fingerprintOf(`${fields.name}'s text.`) },
    ],
    off: null,
    ...fields,
  };
}

export function historyVersion(
  fields: Partial<HistoryVersion> & { readonly version: string },
): HistoryVersion {
  return {
    by: byPerson("Dana"),
    reason: "Saved",
    at: minutesAgo(120),
    shared: true,
    settled: null,
    ...fields,
  };
}

/** A version's files by path; the text of each is what `files` answers for its fingerprint. */
export function versionOf(
  version: string,
  files: Readonly<Record<string, string>>,
  fields: Partial<VersionAnswer>,
): VersionAnswer {
  return {
    version,
    name: "skill",
    gone: false,
    places: [WHOLE_ENVIRONMENT],
    files: Object.entries(files).map(([path, text]) => ({
      path,
      sha256: fingerprintOf(text),
    })),
    ...fields,
  };
}

/** A stand-in for a file's sha-256: equal text has an equal fingerprint, as the store's has. */
export function fingerprintOf(text: string): string {
  return `sha-${text}`;
}

/** A file's bytes by its fingerprint: the text {@link fingerprintOf} made it of. */
function fileBytesOf(sha256: string) {
  return { sha256, content: btoa(sha256.replace(/^sha-/, "")) };
}

/** What the shell answers with: a status and the answer's text. */
export interface ShellAnswer {
  readonly status: number;
  readonly body: unknown;
}

export function answered(body: unknown): ShellAnswer {
  return { status: 200, body };
}

export interface ShellCall {
  readonly route: SkillsRoute;
  readonly body: Record<string, unknown>;
}

/**
 * The one shell call the Skills page makes, standing in for the server behind
 * it: the page's reads answer from the fields below, a write answers as
 * `onWrite` says, and every call is kept. A case moves the server on by
 * assigning to a field, and the page sees it at its next read.
 */
export class SkillStoreShell {
  readonly calls: ShellCall[] = [];
  skills: ListedSkill[] = [];
  /** A list for one environment; an environment with none answers `skills`. */
  skillsIn = new Map<string, ListedSkill[]>();
  reviewer = true;
  /** The account's directory cannot be read, so nothing learns Personal's id. */
  directoryUnreadable = false;
  newSkillsMode: NewSkillsMode = "self_evolving";
  /** The followed repository new skills are raised in; null while they are made in Traycer. */
  newSkillsIn: {
    readonly sourceId: string;
    readonly folder?: string | null;
  } | null = null;
  /** What `repository/list` answers. */
  repositories: RepositoryRow[] = [];
  /** Off, agents use every skill and change none. */
  agentsChangeSkills = true;
  laterTraycerSkillsOn = true;
  /** Traycer's skills as the environment has them; `traycer-skill` turns one on or off. */
  traycerSkills: TraycerSkill[] = [];
  /**
   * What the picker's search finds, in the order the server answers it. The
   * query and the filter narrow it and the page size cuts it into pages,
   * as the server's contract has it.
   */
  places: PlaceRow[] = [];
  placesPageSize = 30;
  /** What the workers under the chat asked about changed. */
  workerChanges: readonly WorkerSkillChange[] = [];
  deleted: DeletedSkill[] = [];
  histories = new Map<string, HistoryVersion[]>();
  /** A skill with no entry answers History without saying what it was drafted from, as an older server does. */
  derivations = new Map<string, SkillDerivation>();
  versions = new Map<string, VersionAnswer>();
  /**
   * What `version` says of its `SKILL.md`'s bytes: nothing, as an older server
   * does; the bytes; or null, where the server could not read them.
   */
  entryFile: "unsent" | "sent" | "unread" = "unsent";
  /** `null` answers the route as the field holds it; a result answers instead of it. */
  failing = new Map<SkillsRoute, SkillsRequestResult>();
  /** The entries `log` answers for History, and for the bell, as the server sends them. */
  log: readonly object[] = [];
  unseenLog: readonly object[] = [];
  /** Fails reads of one specific `version` while other versions still answer. */
  failingVersions = new Map<string, SkillsRequestResult>();
  /**
   * The environment a mount opened. A call for another fails the case.
   * Null when one shell serves more than one environment.
   */
  environmentId: string | null = null;
  onWrite: (operation: Record<string, unknown>) => ShellAnswer = (
    operation,
  ) => {
    if (operation.kind === "set_mode") {
      return answered({
        outcome: "mode_set",
        skillId: String(operation.skillId),
        mode: operation.mode,
        held: [],
        released: [],
      });
    }
    return answered({ outcome: "live", skillId: "any", version: "any" });
  };
  onRepositoryScan: (input: string) => ShellAnswer = () =>
    answered({ outcome: "invalid_input" });
  onRepositoryImport: (body: Record<string, unknown>) => ShellAnswer = () =>
    answered({ outcome: "imported", skills: [], skipped: [] });
  onRepositoryCheck: (body: Record<string, unknown>) => ShellAnswer = () =>
    answered({
      added: 0,
      updated: 0,
      removed: 0,
      waiting: 0,
      failures: [],
    });
  /** By itself the repository goes, and new skills that went there wait again. */
  onRepositoryStop: (body: Record<string, unknown>) => ShellAnswer = (body) => {
    this.repositories = this.repositories.filter(
      (row) => (row.sourceId ?? "source-1") !== body.sourceId,
    );
    if (this.newSkillsIn?.sourceId === body.sourceId) {
      this.newSkillsIn = null;
      this.newSkillsMode = "supervised";
    }
    return answered({ outcome: "stopped" });
  };
  onRepositoryFollow: (body: Record<string, unknown>) => ShellAnswer = () =>
    answered({ added: 0, sourceId: "source-1" });
  /**
   * What `activity` answers for one environment. The default is that nothing
   * changed. A case replaces it to answer the period, or the read after the
   * seen moment, that its screen needs.
   */
  activityAnswer: (
    _environmentId: string,
    _since: { readonly kind: string; readonly hours?: number },
  ) => {
    readonly readAt: number;
    readonly seenUpTo: number | null;
    readonly skills: readonly unknown[];
    /** What happened to pull requests; a case that leaves it out has none. */
    readonly pullRequests?: readonly unknown[];
    /** What later bots put on them; a case that leaves it out has none. */
    readonly laterSaves?: readonly unknown[];
    /** What admins decided; a case that leaves it out has none. */
    readonly decisions?: readonly unknown[];
  } = () => ({
    readAt: Date.now(),
    seenUpTo: null,
    skills: [],
  });

  private readonly held = new Map<SkillsRoute, Promise<void>>();

  /** Holds every call to `route` unanswered until the returned function is called. */
  hold(route: SkillsRoute): () => void {
    const released = Promise.withResolvers<void>();
    this.held.set(route, released.promise);
    return () => {
      this.held.delete(route);
      released.resolve();
    };
  }

  private readonly heldVersions = new Map<string, Promise<void>>();

  /**
   * Holds every read of one `version` unanswered until the returned function
   * is called, while reads of other versions are answered.
   */
  holdVersion(version: string): () => void {
    const released = Promise.withResolvers<void>();
    this.heldVersions.set(version, released.promise);
    return () => {
      this.heldVersions.delete(version);
      released.resolve();
    };
  }

  request = async (
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult> => {
    const fields = recordOf(body);
    const caller = recordOf(fields.caller);
    // The picker's search names no environment as its caller: it looks
    // across all of the person's.
    if (
      route !== "places" &&
      route !== "worker-changes" &&
      this.environmentId !== null &&
      caller.environmentId !== this.environmentId
    ) {
      throw new Error(
        `Skills call was for ${String(caller.environmentId)}, not ${this.environmentId}.`,
      );
    }
    this.calls.push({ route, body: fields });
    await this.held.get(route);
    if (route === "version")
      await this.heldVersions.get(String(fields.version));
    const failing =
      this.failing.get(route) ??
      (route === "version"
        ? this.failingVersions.get(String(fields.version))
        : undefined);
    if (failing !== undefined) return failing;
    const answer = this.answerTo(route, fields);
    return {
      kind: "answered",
      status: answer.status,
      text: answer.body === undefined ? null : JSON.stringify(answer.body),
    };
  };

  /** A version and the text of each of its files, as `version` and `files` answer for it. */
  addVersion(
    version: string,
    files: Readonly<Record<string, string>>,
    fields: Partial<VersionAnswer>,
  ): void {
    this.versions.set(version, versionOf(version, files, fields));
  }

  writes(): Record<string, unknown>[] {
    return this.calls
      .filter((call) => call.route === "write")
      .map((call) => recordOf(call.body.operation));
  }

  callsTo(route: SkillsRoute): ShellCall[] {
    return this.calls.filter((call) => call.route === route);
  }

  /** The files asked for, by their trimmed text: each call asks for one. */
  textsAsked(): string[] {
    return this.callsTo("files").map((call) =>
      String(call.body.sha256).replace("sha-", "").trim(),
    );
  }

  private entryFileOf(version: VersionAnswer) {
    if (this.entryFile === "unsent") return undefined;
    const entry = version.files.find((file) => file.path === "SKILL.md");
    if (this.entryFile === "unread" || entry === undefined) return null;
    return fileBytesOf(entry.sha256);
  }

  /** The environments whose list was asked for, in the order it was asked. */
  environmentsListed(): string[] {
    return this.callsTo("list").map((call) =>
      String(recordOf(call.body.caller).environmentId),
    );
  }

  /** The search contract of `search-interface.md`: substring in any case, one kind, one task, keyset pages. */
  private placesAnswer(body: Record<string, unknown>): {
    readonly rows: readonly PlaceRow[];
    readonly nextCursor: string | null;
  } {
    const query = String(body.query).trim().toLowerCase();
    const found = this.places.filter((row) => {
      const kindFilter = PLACE_KIND_OF_FILTER.get(String(body.kind));
      if (kindFilter !== undefined && kindFilter !== row.kind) return false;
      if (
        typeof body.environmentId === "string" &&
        row.environment.environmentId !== body.environmentId
      )
        return false;
      if (
        body.taskId !== null &&
        (row.kind === "environment" || row.taskId !== body.taskId)
      )
        return false;
      const name = row.kind === "environment" ? row.environment.name : row.name;
      return name.toLowerCase().includes(query);
    });
    const start = typeof body.cursor === "string" ? Number(body.cursor) : 0;
    const end = start + this.placesPageSize;
    return {
      rows: found.slice(start, end),
      nextCursor: end < found.length ? String(end) : null,
    };
  }

  /**
   * `places` searches across environments and `worker-changes` goes by a chat;
   * the rest are one person's routes in an environment.
   * Split so each method stays within the complexity limit. The answers are unchanged.
   */
  private answerTo(
    route: SkillsRoute,
    body: Record<string, unknown>,
  ): ShellAnswer {
    if (route === "places") return answered(this.placesAnswer(body));
    if (route === "worker-changes")
      return answered({ changes: this.workerChanges });
    return this.personAnswer(route, body);
  }

  private personAnswer(
    route: Exclude<SkillsRoute, "places" | "worker-changes">,
    body: Record<string, unknown>,
  ): ShellAnswer {
    if (route === "repository/scan") {
      const input = typeof body.input === "string" ? body.input : "";
      return this.onRepositoryScan(input);
    }
    if (route === "repository/import") return this.onRepositoryImport(body);
    if (route === "repository/check") return this.onRepositoryCheck(body);
    if (route === "repository/list")
      return answered({
        repositories: this.repositories.map((row) => ({
          ...UNFOLLOWED_REPOSITORY,
          ...row,
          follow: row.follow ? { ...FOLLOWED, ...row.follow } : null,
          skills: row.skills.map((skill) => ({
            name: skill.skillId,
            ...skill,
          })),
        })),
      });
    if (route === "repository/follow") return this.onRepositoryFollow(body);
    if (route === "repository/stop") return this.onRepositoryStop(body);
    if (route === "write") return this.onWrite(recordOf(body.operation));
    if (route === "seen") return answered({ seenUpTo: Number(body.upTo) });
    if (route === "settings") {
      this.changeSetting(recordOf(body.change));
      return answered({});
    }
    if (route === "traycer-skill") return this.traycerSkillAnswer(body);
    return this.personReadAnswer(route, body);
  }

  /** `settings` changes one thing, and the next read says so. */
  private changeSetting(change: Record<string, unknown>): void {
    switch (change.setting) {
      case "agents_change_skills":
        this.agentsChangeSkills = change.on === true;
        return;
      case "later_traycer_skills":
        this.laterTraycerSkillsOn = change.on === true;
        return;
      case "new_skills":
        this.changeNewSkills(recordOf(change.start));
        return;
      case "later_repository_skills":
        this.changeLaterSkills(String(change.sourceId), recordOf(change.to));
        return;
    }
  }

  private changeNewSkills(start: Record<string, unknown>): void {
    if (start.as === "supervised" || start.as === "self_evolving") {
      this.newSkillsMode = start.as;
      this.newSkillsIn = null;
      return;
    }
    this.newSkillsIn = {
      sourceId: String(start.sourceId),
      folder: typeof start.folder === "string" ? start.folder : null,
    };
  }

  private changeLaterSkills(
    sourceId: string,
    to: Record<string, unknown>,
  ): void {
    this.repositories = this.repositories.map((row) => {
      if ((row.sourceId ?? "source-1") !== sourceId || !row.follow) return row;
      const follow: RepositoryFollow = {
        ...row.follow,
        ...(to.set === "agents_propose"
          ? { agentsPropose: to.agentsPropose === true }
          : {}),
        ...(to.set === "on" ? { laterOn: to.on === true } : {}),
        ...(to.set === "applies_to"
          ? { places: this.placesNamed(recordOf(to.appliesTo)) }
          : {}),
      };
      return { ...row, follow };
    });
  }

  /** Who gets a skill, as sent, with the names the picker's search has for them. */
  private placesNamed(appliesTo: Record<string, unknown>): readonly Place[] {
    if (appliesTo.kind === "all_users") return [{ kind: "all_users" }];
    if (appliesTo.kind !== "only") return [WHOLE_ENVIRONMENT];
    const sent = Array.isArray(appliesTo.places) ? appliesTo.places : [];
    return sent.map(recordOf).map((place): Place => {
      const taskId = String(place.taskId);
      const found = this.places.find((row) =>
        place.kind === "bot"
          ? row.kind === "bot" && row.chatId === place.chatId
          : row.kind === "task" && row.taskId === taskId,
      );
      const name =
        found === undefined || found.kind === "environment" ? null : found.name;
      return place.kind === "bot"
        ? { kind: "bot", taskId, chatId: String(place.chatId), name }
        : { kind: "factory", taskId, name };
    });
  }

  /** A removal is recorded as the person signed in; a restore clears it. */
  private traycerSkillAnswer(body: Record<string, unknown>): ShellAnswer {
    const enabled = body.enabled === true;
    this.traycerSkills = this.traycerSkills.map((skill) =>
      skill.name === body.name
        ? { ...skill, off: enabled ? null : { by: "Me", at: Date.now() } }
        : skill,
    );
    return answered({ enabled });
  }

  private personReadAnswer(
    route:
      | "list"
      | "deleted"
      | "history"
      | "version"
      | "files"
      | "traycer-files"
      | "activity"
      | "log",
    body: Record<string, unknown>,
  ): ShellAnswer {
    switch (route) {
      case "list":
        return answered({
          skills:
            this.skillsIn.get(String(recordOf(body.caller).environmentId)) ??
            this.skills,
          reviewer: this.reviewer,
          newSkillsMode: this.newSkillsMode,
          newSkillsIn: this.newSkillsIn,
          agentsChangeSkills: this.agentsChangeSkills,
          laterTraycerSkillsOn: this.laterTraycerSkillsOn,
          traycerSkills: this.traycerSkills,
        });
      case "deleted":
        return answered({ skills: this.deleted });
      case "history": {
        const skillId = String(body.skillId);
        const derivedFrom = this.derivations.get(skillId);
        return answered({
          ...(derivedFrom === undefined ? {} : { derivedFrom }),
          versions: this.histories.get(skillId) ?? [],
        });
      }
      case "version": {
        const found = this.versions.get(String(body.version));
        return found === undefined
          ? { status: 404, body: { code: "skill_version_not_found" } }
          : answered({ ...found, entryFile: this.entryFileOf(found) });
      }
      case "files":
      case "traycer-files": {
        const wanted = Array.isArray(body.sha256) ? body.sha256 : [];
        return answered({
          files: wanted.map((sha) => fileBytesOf(String(sha))),
        });
      }
      case "log":
        return answered({
          readAt: Date.now(),
          seenUpTo: null,
          entries: body.view === "unseen" ? this.unseenLog : this.log,
        });
      case "activity": {
        const since = recordOf(body.since);
        const hours = since.hours;
        return answered(
          this.activityAnswer(String(recordOf(body.caller).environmentId), {
            kind: String(since.kind),
            ...(typeof hours === "number" ? { hours } : {}),
          }),
        );
      }
    }
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value));
}

export function signInAsPerson(
  harness: TeamPageHarness,
  shell: SkillStoreShell,
): void {
  vi.spyOn(harness.auth, "skillsRequest").mockImplementation(shell.request);
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: SIGNED_IN_USER,
      userName: "Me",
      email: "me@example.test",
    },
    contextMetadata: { userId: SIGNED_IN_USER, username: "me" },
  });
}

/**
 * The person's environments as `environment.list` answers them: Personal,
 * and the team Acme in which the person holds `teamRole`.
 */
function environmentListFor(
  teamRole: "owner" | "admin" | "editor" | "viewer",
  teamName: string,
): EnvironmentListResponseV11 {
  return {
    environments: [
      {
        environmentId: PERSONAL_ENVIRONMENT_ID,
        ownerKind: "user",
        ownerId:
          useAuthStore.getState().contextMetadata?.userId ?? SIGNED_IN_USER,
        roomId: "room-personal",
        label: PERSONAL_PLACE.name,
        effectiveRole: "owner",
        kind: "personal",
        hostCount: 1,
        providerHandle: null,
      },
      {
        environmentId: ENVIRONMENT_ID,
        ownerKind: "organization",
        ownerId: "team-a",
        roomId: "room-a",
        label: teamName,
        effectiveRole: teamRole === "owner" ? "admin" : teamRole,
        kind: "team",
        hostCount: 1,
        providerHandle: "handle-a",
      },
    ],
  };
}

/** The account's directory, which the bell's reader reads to know which environments to read the lists of. */
function listEnvironmentsAnswer(
  harness: TeamPageHarness,
  shell: SkillStoreShell,
): void {
  harness.auth.listEnvironments = () => {
    if (shell.directoryUnreadable)
      return Promise.resolve({ kind: "no_response" });
    return Promise.resolve({
      kind: "ok",
      list: {
        environments: environmentListFor(
          "admin",
          ACME_PLACE.name,
        ).environments.map((environment) => ({
          environmentId: environment.environmentId,
          ownerKind: environment.ownerKind,
          ownerId: environment.ownerId,
          roomId: environment.roomId,
          label: environment.label,
        })),
      },
    });
  };
}

let windowAttended: MockInstance<typeof document.hasFocus> | null = null;

/** The bell's reader reads only while the person is at the window, which jsdom is not by itself. */
function attendTheWindow(): void {
  windowAttended = vi.spyOn(document, "hasFocus").mockReturnValue(true);
}

/**
 * Mounts the Skills entry's count as the settings sidebar draws it, with the
 * app's reader of the changes waiting in every environment beside it.
 */
export function mountSidebarCount(shell: SkillStoreShell): TeamPageHarness {
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => environmentListFor("admin", ACME_PLACE.name),
  });
  signInAsPerson(harness, shell);
  listEnvironmentsAnswer(harness, shell);
  attendTheWindow();
  render(
    <harness.Wrapper>
      <BellReader />
      <SkillsSidebarCount />
    </harness.Wrapper>,
  );
  return harness;
}

export interface MountedSkillsPage {
  readonly shell: SkillStoreShell;
  readonly harness: TeamPageHarness;
}

/**
 * Mounts the Skills page, opened on a team's environment (or on the person's
 * own, as the page opens before any pick), with `shell` behind the one call
 * the app makes to the server, as a person signed in as
 * {@link SIGNED_IN_USER}. A real sonner toaster shows the notices.
 */
export function mountSkillsPage(
  shell: SkillStoreShell,
  environment: "team" | "personal",
  role: "owner" | "admin" | "editor" | "viewer",
): MountedSkillsPage {
  return mountSkillsPageWithHandlers(shell, environment, role, {});
}

export function mountSkillsPageWithHandlers(
  shell: SkillStoreShell,
  environment: "team" | "personal",
  role: "owner" | "admin" | "editor" | "viewer",
  handlers: Parameters<typeof mountTeamPage>[1],
): MountedSkillsPage {
  const source =
    environment === "team" ? poolSource(role) : personalPoolSource();
  if (source.kind !== "pool") {
    throw new Error("The skills page mount is a pool environment.");
  }
  const harness = mountTeamPage(source, {
    "environment.list": () => environmentListFor(role, ACME_PLACE.name),
    ...handlers,
  });
  shell.environmentId = source.environmentId;
  useSettingsEnvironmentPickStore.setState({
    pick:
      environment === "team"
        ? { kind: "team", environmentId: ENVIRONMENT_ID }
        : { kind: "personal" },
  });
  signInAsPerson(harness, shell);
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <SkillsSettingsPage />
        <Toaster />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  return { shell, harness };
}

/**
 * Mounts the real Skills page in the environment `pick` names, the team under
 * that name, with `handlers` answering the host reads (such as
 * `environment.host.list`).
 */
export function mountSkillsPageForPick(
  shell: SkillStoreShell,
  pick: SkillsPick,
  role: "owner" | "admin" | "editor" | "viewer",
  handlers: Parameters<typeof mountTeamPage>[1],
): MountedSkillsPage {
  const source = pick.environment.personal
    ? personalPoolSource()
    : poolSource(role);
  if (source.kind !== "pool") {
    throw new Error("The skills page mount is a pool environment.");
  }
  const teamName = pick.environment.personal
    ? ACME_PLACE.name
    : pick.environment.name;
  const harness = mountTeamPage(source, {
    "environment.list": () => environmentListFor(role, teamName),
    ...handlers,
  });
  shell.environmentId = source.environmentId;
  useSettingsEnvironmentPickStore.setState({
    pick: pick.environment.personal
      ? { kind: "personal" }
      : { kind: "team", environmentId: pick.environment.environmentId },
  });
  signInAsPerson(harness, shell);
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <SkillsSettingsPage />
        <Toaster />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  return { shell, harness };
}

function fileTransferItem(file: File) {
  return {
    kind: "file",
    webkitGetAsEntry: () => null,
    getAsFile: () => file,
  };
}

/** Drops `files` on an open Add skill dialog's drop area. */
export function dropFiles(dialog: HTMLElement, files: readonly File[]): void {
  const dropText = within(dialog).getByText(
    "Drop a skill folder, a .zip or a SKILL.md",
  );
  fireEvent.drop(dropText, {
    dataTransfer: { items: files.map(fileTransferItem) },
  });
}

/**
 * The words of the tooltip `trigger` opens, closed again before the next one.
 * Keyboard focus opens a tooltip at once, where a hover waits out its delay.
 */
export async function tooltipOf(trigger: HTMLElement): Promise<string> {
  fireEvent.focus(trigger);
  const words = (await screen.findByRole("tooltip")).textContent;
  fireEvent.blur(trigger);
  expect(screen.queryByRole("tooltip")).toBeNull();
  return words;
}

/** The words a control that a waiting change turned off says for itself. */
export const UNAVAILABLE_WHILE_WAITING =
  "Unavailable while a change waits for approval.";

/** Over Needs approval, for all that is shown; the bar's "Review with an agent" is for the ticked. */
export const REVIEW_ALL_NAME = "Review all with an agent";

const SELECTION_BAR = "skills-selection-action-bar";

/** The bar at the foot that holds what can be done with the ticked rows. */
export function selectionBar(): HTMLElement {
  return screen.getByTestId(SELECTION_BAR);
}

/** The bar, or null: it is drawn only while rows are ticked. */
export function querySelectionBar(): HTMLElement | null {
  return screen.queryByTestId(SELECTION_BAR);
}

/** What a deletion's Restore is called: a case that only presses it finds it by this. */
export const RESTORE_NAME = "Restore";

/** What the picker is called, and Add skill's field that opens it. */
export const PICKER_NAME = "Who gets it";

/**
 * The picker's choice of who gets a skill that stands for `kind`, taken by its
 * value, so that a case holds when the choices are worded anew.
 */
export function whoChoice(
  panel: HTMLElement,
  kind: AppliesTo["kind"],
): HTMLElement {
  const found = within(panel)
    .getAllByRole("radio")
    .find((radio) => radio.getAttribute("value") === kind);
  if (found === undefined) throw new Error(`the picker offers no ${kind}`);
  return found;
}

/** The name of an opened skill's button that says who gets it, whatever it says. */
export function whoGetsItButtonName(): RegExp {
  return new RegExp(`^${WHO_GETS_IT}`);
}

/** The "Who gets it" button of an opened skill, by the reach it says. */
export function appliesToButton(
  container: HTMLElement,
  reachText: string,
): HTMLElement {
  const escaped = reachText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return within(container).getByRole("button", {
    name: new RegExp(`^${WHO_GETS_IT}\\s*${escaped}$`),
  });
}

/** The bin of `name`, in its row or over the skill when it is open. */
export function binOf(container: HTMLElement, name: string): HTMLElement {
  return within(container).getByRole("button", { name: `Delete ${name}` });
}

/**
 * The bin as a waiting change draws it: in the keyboard's path, off, and
 * described by the reason, which is its `aria-description` and nothing else.
 * jsdom does not compute that, so it is read off the attribute, at rest.
 */
export function expectBinOffForWaiting(bin: HTMLElement): void {
  expect(bin.getAttribute("aria-disabled")).toBe("true");
  expect(bin.getAttribute("aria-description")).toBe(UNAVAILABLE_WHILE_WAITING);
  expect(bin.hasAttribute("aria-describedby")).toBe(false);
}

/**
 * Mounts the Skills page as the app has it: the reader of the changes
 * waiting beside it, and the shell serving every environment of the person's.
 * It opens on the pick the stores hold, and on Personal when they hold none,
 * so a case about where the page opens, or about the picker and the sidebar's
 * pick following one another, sets those stores first.
 */
export function mountSkillsPageInApp(
  shell: SkillStoreShell,
  teamRole: "owner" | "admin" | "editor" | "viewer",
): MountedSkillsPage {
  const harness = mountTeamPage(poolSource(teamRole), {
    "environment.list": () => environmentListFor(teamRole, ACME_PLACE.name),
  });
  if (
    useSettingsEnvironmentPickStore.getState().defaultPick.kind === "unresolved"
  ) {
    useSettingsEnvironmentPickStore
      .getState()
      .setDefaultPick(PERSONAL_PICK, null);
  }
  signInAsPerson(harness, shell);
  listEnvironmentsAnswer(harness, shell);
  attendTheWindow();
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <BellReader />
        <SkillsSettingsPage />
        <Toaster />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  return { shell, harness };
}

/**
 * Mounts the Skills page as {@link mountSkillsPageInApp} does, with `chat`
 * drawn beside it: what a chat's skill card opens lands on the page.
 */
export function mountSkillsPageBesideChat(
  shell: SkillStoreShell,
  teamRole: "owner" | "admin" | "editor" | "viewer",
  chat: ReactNode,
): MountedSkillsPage {
  const harness = mountTeamPage(poolSource(teamRole), {
    "environment.list": () => environmentListFor(teamRole, ACME_PLACE.name),
  });
  if (
    useSettingsEnvironmentPickStore.getState().defaultPick.kind === "unresolved"
  ) {
    useSettingsEnvironmentPickStore
      .getState()
      .setDefaultPick(PERSONAL_PICK, null);
  }
  signInAsPerson(harness, shell);
  listEnvironmentsAnswer(harness, shell);
  attendTheWindow();
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <BellReader />
        {chat}
        <SkillsSettingsPage />
        <Toaster />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  return { shell, harness };
}

/**
 * The lines the stand-in diff renderer was handed, by side: a line a file
 * lost, a line it gained. (`@pierre/diffs` paints into a shadow root on
 * workers, which jsdom cannot read, so a test file replaces only that
 * renderer with {@link DiffStandIn}.)
 */
export function diffLines(): {
  readonly removed: string[];
  readonly added: string[];
} {
  const lines = screen
    .getByTestId("diff-patch")
    .textContent.split("\n")
    .filter((line) => !line.startsWith("---") && !line.startsWith("+++"));
  return {
    removed: lines
      .filter((line) => line.startsWith("-"))
      .map((line) => line.slice(1)),
    added: lines
      .filter((line) => line.startsWith("+"))
      .map((line) => line.slice(1)),
  };
}

/** A skill's row in Shared. A press anywhere on it but on its controls opens the skill. */
export async function findListRow(name: string): Promise<HTMLElement> {
  // An open dialog hides the page behind it from assistive tech, not from the person.
  const table = await screen.findByRole("table", {
    name: "Skills",
    hidden: true,
  });
  const opener = await within(table).findByRole("button", {
    name,
    hidden: true,
  });
  return rowAround(opener);
}

/** The table row something stands in. */
export function rowAround(inside: HTMLElement): HTMLElement {
  const row = inside.closest<HTMLElement>("[role=row]");
  if (row === null) throw new Error("not in a table's row");
  return row;
}

/**
 * `text` as a row draws it, not as it says it to a screen reader, where the
 * two would otherwise both match.
 */
export function drawnIn(row: HTMLElement, text: string): HTMLElement {
  return within(row).getByText(text, { selector: "[aria-hidden] *" });
}

/**
 * One of the page's tabs, pressed unless it is the one on screen already:
 * a press closes what is open over the page.
 */
export async function openPageTab(
  name: "Shared" | "Needs approval" | "History" | "Sources" | "Installed",
): Promise<void> {
  const tab = await screen.findByRole("tab", { name: new RegExp(`^${name}`) });
  if (tab.getAttribute("aria-selected") !== "true") fireEvent.mouseDown(tab);
}

/** The Needs approval tab's table of what waits. */
export async function openNeedsApproval(): Promise<HTMLElement> {
  await openPageTab("Needs approval");
  return screen.findByRole("table", { name: "Needs approval" });
}

/** The Sources tab, once it has drawn what the store holds. */
export async function openSourcesTab(): Promise<void> {
  await openPageTab("Sources");
  await screen.findByRole("table", { name: "Sources" });
}

/** What a select offers, top to bottom, closed again. */
export async function optionsOf(
  user: UserEvent,
  select: HTMLElement,
): Promise<string[]> {
  await user.click(select);
  const options = screen
    .getAllByRole("option")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  return options;
}

/** Every skill's name in Needs approval, top to bottom: the button that opens its review. */
export function needsApprovalRowButtons(
  table: HTMLElement,
  hidden: boolean,
): HTMLElement[] {
  return within(table)
    .queryAllByRole("button", { hidden })
    .filter((button) => button.dataset.slot === "row-opener");
}

/** What opens the review of `skillName` in Needs approval, or null when it is not there. */
export function queryNeedsApprovalRowButton(
  table: HTMLElement,
  skillName: string,
  hidden: boolean,
): HTMLElement | null {
  return (
    needsApprovalRowButtons(table, hidden).find(
      (button) => button.textContent === skillName,
    ) ?? null
  );
}

/** What opens the review of `skillName` in Needs approval. */
export function needsApprovalRowButton(
  table: HTMLElement,
  skillName: string,
  hidden: boolean,
): HTMLElement {
  const button = queryNeedsApprovalRowButton(table, skillName, hidden);
  if (button === null)
    throw new Error(`No Needs approval row for ${skillName}`);
  return button;
}

/** The whole row of `skillName` in Needs approval, its box with it. */
export function needsApprovalRowOf(
  table: HTMLElement,
  skillName: string,
): HTMLElement {
  return rowAround(needsApprovalRowButton(table, skillName, false));
}

/** What each cell of a table's row says, left to right, without what is only drawn. */
export function cellsOf(row: HTMLElement): string[] {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => {
      const words = cell.cloneNode(true) as HTMLElement;
      for (const drawn of words.querySelectorAll('[aria-hidden="true"]'))
        drawn.remove();
      return said(words);
    });
}

function noticeShowing(title: string): HTMLElement | null {
  return (
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
    ).find((notice) => within(notice).queryByText(title) !== null) ?? null
  );
}

/** The app's notice whose first line is `title`, once it is shown. */
export async function findNotice(title: string): Promise<HTMLElement> {
  return waitFor(() => {
    const notice = noticeShowing(title);
    if (notice === null) throw new Error(`no notice says ${title}`);
    return notice;
  });
}

/** Whether a notice with this first line is on the screen now. */
export function noticeIsShown(title: string): boolean {
  return noticeShowing(title) !== null;
}

/**
 * Resolves once the query under `queryKey` is in the state `ready` accepts: at
 * once when it already is, else on the cache event that puts it there.
 */
export function whenQueryState(
  harness: TeamPageHarness,
  queryKey: readonly unknown[],
  ready: () => boolean,
): Promise<void> {
  if (ready()) return Promise.resolve();
  const serializedKey = JSON.stringify(queryKey);
  return new Promise((resolve) => {
    let unsubscribe = (): void => {};
    let done = false;
    const check = (): void => {
      if (done || !ready()) return;
      done = true;
      unsubscribe();
      resolve();
    };
    unsubscribe = harness.queryClient.getQueryCache().subscribe((event) => {
      if (JSON.stringify(event.query.queryKey) === serializedKey) check();
    });
    check();
  });
}

/**
 * Keeps the page's skill reads, as the app does. The harness drops a read the
 * moment nothing shows it, and so a read ahead, or a text that came with its
 * version, would be gone before anything showed it.
 */
export function keepSkillReads(harness: TeamPageHarness): void {
  harness.queryClient.setQueryDefaults(["skillStore"], {
    gcTime: Number.POSITIVE_INFINITY,
  });
}

/** Takes the mounted page down and gives the next test the same start. */
export function unmountSkillsPage(): void {
  stopHoldingDrawing();
  // The toaster's queue outlives a test; a notice left in it would answer the next test's question.
  toast.dismiss();
  cleanup();
  resetTeamPageHarness();
  useJustAddedSkillStore.setState({ skillIds: new Set() });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: UNRESOLVED_PICK,
    defaultHostId: null,
  });
  useSkillReviewRequestsStore.setState(
    useSkillReviewRequestsStore.getInitialState(),
    true,
  );
  useSkillChangeLinesStore.setState({ userId: null, lines: [] });
  windowAttended?.mockRestore();
  windowAttended = null;
}

/** What is typed in the search box. */
export function searchBoxText(): string {
  const box = screen.getByRole("searchbox", {
    name: "Search skills",
    hidden: true,
  });
  if (!(box instanceof HTMLInputElement)) throw new Error("not an input");
  return box.value;
}

/** What a button or row says, with the spaces its separators are drawn with read as spaces. */
export function said(element: HTMLElement): string {
  return element.textContent.replaceAll("\u00a0", " ");
}

/** The picture of the bot `chatId` drawn inside `root`; null where there is none. */
export function botPictureIn(
  root: HTMLElement,
  chatId: string,
): HTMLElement | null {
  return within(root).queryByTestId(`bot-mascot-${chatId}`);
}

/**
 * The figure the sprite of the bot `chatId` draws inside `root`, as markup:
 * its saved look, or the one its id alone gives.
 */
export function spriteIn(
  root: HTMLElement,
  chatId: string,
): string | undefined {
  return within(root)
    .getByTestId(`bot-mascot-${chatId}`)
    .querySelector('svg[data-slot="bot-mascot"]')?.innerHTML;
}

/** The opened skill's "Mode". */
export function modeSelectOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("combobox", { name: "Mode" });
}

/** The setting label currently shown on the opened skill's dropdown trigger. */
export function modeLabelOf(dialog: HTMLElement): string {
  return modeSelectOf(dialog).textContent.trim();
}

/** Opens the opened skill's setting dropdown via keyboard and returns its listbox. */
export function openModeSelect(dialog: HTMLElement): HTMLElement {
  const trigger = modeSelectOf(dialog);
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return screen.getByRole("listbox");
}

/** Closes an open setting dropdown via Escape. */
export function closeModeSelect(): void {
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
}

/** Opens the skill's setting dropdown and commits `mode` via keyboard. */
export function chooseSkillMode(dialog: HTMLElement, mode: SkillSetting): void {
  const listbox = openModeSelect(dialog);
  const option = within(listbox).getByTestId(`skill-mode-option-${mode}`);
  fireEvent.focus(option);
  fireEvent.keyDown(option, { key: "Enter" });
}

/** A mode dropdown (`Mode`, `Mode`) by its accessible name. */
export function labeledModeSelectOf(
  container: HTMLElement,
  ariaLabel: string,
): HTMLElement {
  return within(container).getByRole("combobox", { name: ariaLabel });
}

/** The setting label a mode dropdown trigger currently displays. */
export function modeValue(trigger: HTMLElement): string {
  return trigger.textContent.trim();
}

/** The tooltip trigger wrapping a member-read-only mode dropdown, or null when editable. */
export function modeTooltipTriggerOf(trigger: HTMLElement): HTMLElement | null {
  const parent = trigger.parentElement;
  return parent !== null &&
    parent.getAttribute("data-slot") === "tooltip-trigger"
    ? parent
    : null;
}

/** Opens the labeled mode dropdown and selects the option whose title starts with `label`. */
export async function chooseMode(
  user: UserEvent,
  container: HTMLElement,
  ariaLabel: string,
  label: string,
): Promise<void> {
  await user.click(labeledModeSelectOf(container, ariaLabel));
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await user.click(
    await screen.findByRole("option", { name: new RegExp(`^${escaped}`) }),
  );
}
