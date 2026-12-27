import { SKILL_NAME_PATTERN } from "@/components/settings/panels/provider-skill-composer-model";
import { SKILL_MAX_MEGABYTES } from "@/lib/skill-store/skill-drop";
import {
  isNewSkill,
  isRestore,
  skillName,
  skillSettingOf,
  type ListedSkill,
  type ListedSkillSource,
  type SkillDerivation,
  type SkillMode,
  type SkillOwner,
  type SkillPullRequest,
  type SkillSetting,
  type SkillSource,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  authorNameInLine,
  authorNames,
  DECIDE_FIRST,
  formatNaturalList,
  NAME_IN_USE,
  RENAME_IT,
  nameFormLine,
  needsApproval,
  OWN_SOURCE_NAME,
  ownerEnvironmentName,
  whereShown,
  possessive,
  sourceUpdateName,
  usedHereFirst,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { ValueMark } from "./table-values";
import {
  listPlaces,
  ownedHere,
  placeKey,
  type ListPlace,
  type ListRow,
} from "./skill-list-model";

/**
 * The sentences the skill and review dialogs build from values. Several were
 * ruled for this screen after the canvas was drawn, so each lives here once and
 * a rewording is one edit.
 */

export type DiffHeadings = { readonly before: string; readonly after: string };

export const HISTORY_DIFF_HEADINGS: DiffHeadings = {
  before: "Before",
  after: "This version",
};

export const REVIEW_DIFF_HEADINGS: DiffHeadings = {
  before: "Now",
  after: "Proposed",
};

/**
 * A change an admin declined, beside the version it was decided against, which
 * another change accepted at once may have replaced.
 */
export const DECLINED_DIFF_HEADINGS: DiffHeadings = {
  before: "Before",
  after: "Declined",
};

/**
 * "Derived from" and the skill it was copied from, in the header and on
 * History's first entry; null when the source has no name to give, which
 * leaves both out.
 */
export function derivedFromLine(source: SkillDerivation): string | null {
  return source.name === null ? null : `Derived from ${source.name}`;
}

export const NO_PREVIEW = "No preview for this file.";

export const NO_CHANGES = "No changes.";

/** In place of a diff, under a move that changes no file. */
export const NO_FILE_CHANGES = "No file changes.";

/**
 * When agents get what a person adds: at once, in the environment at once and
 * in everyone's Personal once an admin approves, or all of them only then.
 */
export type AddedFor = "at_once" | "here_first" | "once_approved";

/** Under the fields of Add skill; null where there is nothing to wait for. */
export function addedForLine(
  usedFrom: AddedFor,
  environment: string,
  count: number,
): string | null {
  switch (usedFrom) {
    case "at_once":
      return null;
    case "here_first":
      return usedHereFirst(environment, count);
    case "once_approved":
      return count === 1
        ? "Agents use it once an admin approves it."
        : "Agents use them once an admin approves them.";
  }
}

/** Under Add skill's drop area, for anything given that is not one skill. */
export function notASkillLine(label: string): string {
  return `${label} is not a skill. It needs a SKILL.md with a name and a description.`;
}

/** In the same place, for a skill that the store would not take. */
export function tooLargeLine(label: string): string {
  return `${label} is too large. A skill can have up to ${String(SKILL_MAX_MEGABYTES)} MB.`;
}

/** Beside the name Add skill read, for a name only Traycer's skills may have. */
const NAME_IS_TRAYCERS = "Names that start with traycer- are Traycer's.";

/** Why a skill cannot have `name` beside those of `list`, null until read; null when it can. */
export function whyNameUnusable(
  name: string,
  list: { readonly skills: readonly ListedSkill[] } | null,
): string | null {
  if (!SKILL_NAME_PATTERN.test(name)) return nameFormLine(name);
  if (name.startsWith("traycer-")) return NAME_IS_TRAYCERS;
  return list?.skills.some((skill) => skillName(skill) === name) === true
    ? NAME_IN_USE
    : null;
}

/** The same with what to do, where the name stands in a file that the person can change. */
export function whyNameRefused(
  name: string,
  list: { readonly skills: readonly ListedSkill[] } | null,
): string | null {
  const why = whyNameUnusable(name, list);
  return why === null || !SKILL_NAME_PATTERN.test(name)
    ? why
    : `${why} ${RENAME_IT}`;
}

/** The tooltip on what a member sees and only an admin changes. */
export const LOCK_TOOLTIP_MEMBER = "Only admins change this.";

/** The tooltip on what a viewer sees and every other member changes. */
export const LOCK_TOOLTIP_VIEWER = "Only admins and editors change this.";

/** One choice of a skill's dropdown, and the line under its name: what it means, or why it is off. */
export interface SkillSettingOption<Setting extends SkillSetting> {
  readonly setting: Setting;
  readonly description: string;
  readonly off: boolean;
  /** Opens what has to be decided before it can be chosen; null where nothing has. */
  readonly onReview: (() => void) | null;
}

function option<Setting extends SkillSetting>(
  setting: Setting,
  description: string,
): SkillSettingOption<Setting> {
  return { setting, description, off: false, onReview: null };
}

const AGENTS_AT_ONCE = "Agents edit it at once.";

/**
 * What a skill made here or imported can be set to: Auto-update only when it
 * was imported from a branch, whose updates it can take.
 */
export function skillModeOptions(
  source: SkillSource | null,
): readonly SkillSettingOption<SkillMode>[] {
  if (source === null)
    return [
      option("self_evolving", AGENTS_AT_ONCE),
      option("supervised", "Changes wait for approval."),
      option("frozen", "Stays as it is. Nobody can edit it."),
    ];
  return [
    option(
      "auto_update",
      "GitHub's updates apply by themselves. Changes made here wait for approval.",
    ),
    option("supervised", "Changes and GitHub's updates wait for approval."),
    option(
      "self_evolving",
      `${AGENTS_AT_ONCE} GitHub's updates wait for approval.`,
    ),
    option("frozen", "Stays as it is. No edits, no updates."),
  ];
}

const FOLLOWED_AUTO_UPDATE = option(
  "auto_update",
  "Always as on GitHub. Agents can't edit it.",
);

const FOLLOWED_PROPOSING = option(
  "auto_update_proposing",
  "Always as on GitHub. Agents can suggest changes as pull requests.",
);

/**
 * The same with what waits on the skill. Self-evolving puts a change that
 * waits alone in use, and leaves a repository's update waiting. It is off
 * while there is something to decide first: a removal, or several at once.
 * The change is named before the repository's update, or it would read as it.
 */
export function whileWaiting(
  options: readonly SkillSettingOption<SkillMode>[],
  waiting: readonly WaitingChange[],
  onReview: (change: WaitingChange) => void,
): readonly SkillSettingOption<SkillMode>[] {
  const change = waiting.at(0);
  if (change === undefined) return options;
  const off = waiting.length > 1 || change.gone;
  if (!off && sourceUpdateName(change) !== null) return options;
  return options.map((each) =>
    each.setting === "self_evolving"
      ? {
          ...each,
          off,
          onReview: off ? () => onReview(change) : null,
          description: off
            ? DECIDE_FIRST
            : each.description.replace(
                AGENTS_AT_ONCE,
                `${AGENTS_AT_ONCE} The waiting change is used too.`,
              ),
        }
      : each,
  );
}

/**
 * The same for a skill on Self-evolving, where a change is in use while it
 * waits: every other setting takes it out of use until it is accepted. A
 * team's skill says where that is when the team itself keeps its text.
 */
export function whileInUse(
  options: readonly SkillSettingOption<SkillMode>[],
  waiting: readonly WaitingChange[],
  owner: SkillOwner,
): readonly SkillSettingOption<SkillMode>[] {
  const inUse = waiting.filter((change) => sourceUpdateName(change) === null);
  if (inUse.length === 0) return options;
  const onlyMembers =
    owner.kind === "team" &&
    inUse.every(({ environment }) => environment.kind === "user");
  const then =
    inUse.length === 1
      ? `The change in use${onlyMembers ? " in a member's Personal" : ""} then stops and waits.`
      : `The changes in use${onlyMembers ? " in members' Personal" : ""} then stop and wait.`;
  return options.map((each) =>
    each.setting === "self_evolving"
      ? each
      : { ...each, description: `${each.description} ${then}` },
  );
}

/** Why Auto-update with agents proposing is off for the skills of a repository. */
export function noPullRequestsIn(repository: string): string {
  return `Traycer can't open pull requests in ${repository}.`;
}

/**
 * What a followed skill, whose text is changed in its repository, can be set
 * to. `proposing`: whether agents can propose changes there, null while that is
 * not read yet; "off" names the repository, which says why.
 */
export function followedSkillOptions(
  proposing: "offered" | { readonly off: string } | null,
): readonly SkillSettingOption<SkillSetting>[] {
  return [
    FOLLOWED_AUTO_UPDATE,
    ...(proposing === null
      ? []
      : [
          proposing === "offered"
            ? FOLLOWED_PROPOSING
            : {
                ...FOLLOWED_PROPOSING,
                off: true,
                description: noPullRequestsIn(proposing.off),
              },
        ]),
    option("frozen", "Stays as it is, whatever changes on GitHub."),
  ];
}

/** The question before Auto-update replaces the edits made here to an imported skill. */
export function replaceEditsQuestion(
  names: readonly string[],
  personal: boolean,
): SetModeQuestion {
  const one = names.length === 1;
  return {
    title: `Replace ${personal ? "your" : "your team's"} edits?`,
    description: `${someNamed(names)} ${one ? "goes back to the version" : "go back to the versions"} on GitHub. Yours ${one ? "stays in its" : "stay in their"} History.`,
    action: "Replace",
  };
}

/** In the review of a repository's update to a skill edited here: what taking it does. `competes`: another change waits beside it. */
export function replacesEditsLine(
  personal: boolean,
  competes: boolean,
): string {
  return `${competes ? "Approving it" : "Taking theirs"} replaces ${personal ? "your" : "your team's"} edits.`;
}

/** Asked before a mode does more than say who decides. */
export interface SetModeQuestion {
  readonly title: string;
  readonly description: string;
  readonly action: string;
}

/** Confirmation dialog when restoring a changed version from History onto a skill that takes its source's updates. */
export const RESTORE_STOPS_FOLLOWING_TITLE = "Restore this version?";

export function restoreStopsFollowingDescription(personal: boolean): string {
  return personal
    ? "Agents will use these edits again, and this skill will move to Supervised so future changes wait for your approval."
    : "Agents will use these edits again, and this skill will move to Supervised so future changes wait for approval.";
}

/** Notice in the review dialog when accepting a text change on a skill that takes its source's updates. */
export function acceptingStopsFollowingNotice(personal: boolean): string {
  return personal
    ? "Approving moves this skill to Supervised so future changes wait for your approval."
    : "Approving moves this skill to Supervised so future changes wait for approval.";
}

/** A chip beside a skill's name, and what its tooltip says, null for one with none. */
export interface SkillMark {
  readonly label: string;
  /** The picture before it; null for none. */
  readonly mark: ValueMark | null;
  /** It asks for a look, as edits do that an update would replace. */
  readonly warns: boolean;
  readonly tooltip: string | null;
}

/** The source chip beside the name of a skill that is the environment's own. */
export const OWN_MARK: SkillMark = {
  label: OWN_SOURCE_NAME,
  mark: { kind: "own" },
  warns: false,
  tooltip: null,
};

/** The source chip beside the name of a skill from a repository: "Follows <repo>", or "Imported from" it. */
export function sourceMark(source: ListedSkillSource): SkillMark {
  return {
    label: `${source.home === "git" ? "Follows" : "Imported from"} ${source.label}`,
    mark: { kind: "repository" },
    warns: false,
    tooltip: takenFrom(source),
  };
}

function takenFrom(source: ListedSkillSource): string | null {
  if (source.refKind === "pinned") {
    const shortSha =
      source.commitSha !== null
        ? source.commitSha.slice(0, 7)
        : (source.ref ?? "");
    return `Taken at commit ${shortSha}. It will not update.`;
  }
  if (source.ref !== null) {
    const pathPart = source.subpath.length > 0 ? ` (${source.subpath})` : "";
    return `From ${source.label}, ${source.ref}${pathPart}.`;
  }
  return null;
}

/** The chip beside one of Traycer's skills. */
export const TRAYCER_SKILL_MARK: SkillMark = {
  label: "Traycer built-in",
  mark: { kind: "traycer" },
  warns: false,
  tooltip: null,
};

export const CUSTOMIZED = "Edited here";

/** The chip on an imported skill with edits of its own. */
export function customizedMark(
  source: ListedSkillSource,
  mode: SkillMode | null,
): SkillMark {
  return {
    label: CUSTOMIZED,
    mark: null,
    warns: true,
    // Nothing updates a Frozen or a pinned one, so no update waits either.
    tooltip:
      mode === "frozen" || source.refKind === "pinned"
        ? null
        : `Updates from ${source.label} wait for approval.`,
  };
}
export const DERIVED_FROM_TOOLTIP = "Started as a copy of this skill.";

export const READ_SKILL_FAILED = "Couldn't read this skill.";

/** The tooltip on each control of a skill that a waiting change turns off: Who gets it, Delete and Restore this version. */
export const UNAVAILABLE_WHILE_WAITING =
  "Unavailable while a change waits for approval.";

/** Why the text of a Frozen skill cannot be edited, by an admin either. */
export const FROZEN_EDIT = "Frozen. Change the mode to edit it.";
/** The same on Save, for a skill that was frozen while somebody edits it. */
export const FROZEN_SAVE = "Frozen. Change the mode to save it.";

/** Why what was typed into a skill cannot be saved: somebody deleted it meanwhile. */
export const SKILL_WAS_DELETED = "This skill was deleted.";

/** The same, for one of its files. */
export function fileWasDeleted(path: string, others: boolean): string {
  return `${path} was deleted from this skill.${others ? " Cancel it to save the others." : ""}`;
}

/** The same, for a skill whose text its repository has by now. */
export function editInRepository({ label }: SkillSource): string {
  return `Its text comes from ${label}. Edit it there.`;
}

/** The tooltip on Restore this version of a skill whose text stays as it is. */
export const FROZEN_NO_RESTORE = "Frozen. Change the mode to restore it.";

/** The tooltip on Restore this version of a skill whose text its repository has. */
export function restoreInRepository({ label }: SkillSource): string {
  return `Its text comes from ${label}. Restore it there.`;
}

export const READ_CHANGE_FAILED = "Couldn't read this change.";

/** What Delete asks, the line under it, and what its button says. */
export interface DeletionQuestion {
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
}

/**
 * What Delete asks, from the skill as the row shows it: a member's deletion of
 * a skill that holds changes waits whole, and one of a skill everyone gets
 * counts here and waits for the other places. The notice afterwards says what
 * the store did.
 *
 * A team's skill reaches Personal only as one that everyone gets, so an admin
 * takes it from everyone in the team. The store refuses a `viewer` of the team.
 */
export function deletionQuestion(
  environment: SkillsPickEnvironment,
  /** Whose list it is deleted from; null for the whole one. */
  bot: BotPlace | null,
  skill: SkillWithCopy,
): DeletionQuestion {
  const { name, on, places } = skill.inUse;
  const team = ownedHere(environment, skill.owner)
    ? null
    : ownerEnvironmentName(skill.owner);
  const title = `Delete ${name}?`;
  if (skill.reviewer && team !== null)
    return {
      title: `Delete ${name} from ${team}?`,
      description: `${on ? `Agents stop using it for everyone in ${team}.` : `It goes for everyone in ${team}.`} You can restore it from ${team}'s History.`,
      actionLabel: "Delete",
    };
  const ofTeam = team === null ? "" : ` of ${team}`;
  if (!skill.reviewer && skill.mode !== "self_evolving")
    return {
      title,
      description: `Asks an admin of ${team ?? environment.name}.${on ? " Agents use it until one approves." : ""}`,
      actionLabel: ASK_TO_DELETE,
    };
  if (!skill.reviewer && places.some((place) => place.kind === "all_users"))
    return {
      title,
      description: `${on ? "Agents stop using it" : "Deletes it"} in ${whereShown(environment)}. An admin${ofTeam} decides for the rest.`,
      actionLabel: "Delete",
    };
  return {
    title,
    description: [
      ...(on ? [`Agents stop using it${wherever(bot, [skill])}.`] : []),
      "You can restore it from History.",
    ].join(" "),
    actionLabel: "Delete",
  };
}

/** That an action in a bot's list goes further than the bot; empty where it does not. */
function wherever(
  bot: BotPlace | null,
  skills: readonly SkillWithCopy[],
): string {
  return bot === null ||
    !skills.some(({ inUse, owner }) =>
      reachesBeyond(bot, listPlaces(inUse.places, owner)),
    )
    ? ""
    : ` ${notOnly(bot, skills.length)}`;
}

function reachesBeyond(bot: BotPlace, places: readonly ListPlace[]): boolean {
  return places.some((place) => placeKey(place) !== placeKey(bot));
}

function notOnly(bot: BotPlace | null, skills: number): string {
  return `wherever they get ${skills === 1 ? "it" : "them"}, not only ${bot?.name ?? "this bot"}`;
}

/** On a deletion that only asks an admin. */
const ASK_TO_DELETE = "Ask to delete";

/** How many skills a question names before it counts the rest. */
const MOST_NAMED = 5;

function someNamed(names: readonly string[]): string {
  return formatNaturalList(
    names.length > MOST_NAMED
      ? [
          ...names.slice(0, MOST_NAMED),
          `${String(names.length - MOST_NAMED)} more`,
        ]
      : names,
  );
}

/**
 * Whether deleting `skills` only asks an admin. A member's does where the
 * skill's own mode makes it wait. One of a Self-evolving skill that everyone
 * gets is made where the person is, and asks for the rest.
 */
export function deletionAsksAdmin(
  skills: readonly SkillWithCopy[],
): "all" | "some" | "none" {
  const ofMember = skills.filter(({ reviewer }) => !reviewer);
  const waits = ofMember.filter(({ mode }) => mode !== "self_evolving");
  if (waits.length === skills.length) return "all";
  return waits.length > 0 ||
    ofMember.some(({ inUse }) =>
      inUse.places.some((place) => place.kind === "all_users"),
    )
    ? "some"
    : "none";
}

/**
 * What Delete asks of several skills at once, on the page of `environment`. A
 * member's waits for an admin where a skill's own mode makes it, or it is
 * everyone's. A team's that the person decides on goes for everyone in the
 * team, which Personal has to say.
 */
export function deletionQuestionOf(
  environment: SkillsPickEnvironment,
  bot: BotPlace | null,
  skills: readonly SkillWithCopy[],
): DeletionQuestion {
  const asksAdmin = deletionAsksAdmin(skills);
  const names = skills.map(({ inUse }) => inUse.name);
  // Not all that were ticked can be deleted, so it says which.
  const which = someNamed(names);
  const what = skills.some(({ inUse }) => inUse.on)
    ? `Agents stop using ${which}${wherever(bot, skills)}.`
    : `Deletes ${which}.`;
  return {
    title:
      names.length === 1
        ? `Delete ${names[0]}?`
        : `Delete ${String(names.length)} skills?`,
    description: `${what}${forTeams(environment, skills)} ${
      asksAdmin !== "none"
        ? "Where an admin has to approve first, one is asked."
        : "You can restore from History."
    }`,
    actionLabel: asksAdmin === "all" ? ASK_TO_DELETE : "Delete",
  };
}

function forTeams(
  environment: SkillsPickEnvironment,
  skills: readonly SkillWithCopy[],
): string {
  const ofTeams = skills.filter(
    ({ owner, reviewer }) => reviewer && !ownedHere(environment, owner),
  );
  if (ofTeams.length === 0) return "";
  const teams = new Set(
    ofTeams.map(({ owner }) => ownerEnvironmentName(owner)),
  );
  const names = ofTeams.map(({ inUse }) => inUse.name);
  return ` ${formatNaturalList(names)} ${names.length === 1 ? "goes" : "go"} for everyone in ${formatNaturalList([...teams])}.`;
}

/** Why a followed skill has no bin. */
export function deletedInRepository({ label }: SkillSource): string {
  return `Comes from ${label}. Turn it off here, or delete it there.`;
}

/** Over the mode of one of Traycer's skills, which nobody sets. */
export const UPDATES_WITH_THE_APP = "Updates with the app.";

export const TRAYCER_SKILLS_STAY = "Comes with Traycer. Turn it off instead.";

/** The settings that let agents change a skill, or propose to. */
const AGENTS_CHANGE: ReadonlySet<SkillSetting> = new Set([
  "supervised",
  "self_evolving",
  "auto_update_proposing",
]);

/** Beside a setting that lets agents change the skill, while a switch stops them: whose it is. Null while none does. */
export function pausedWords(skill: ListedSkill): string | null {
  if (!AGENTS_CHANGE.has(skillSettingOf(skill))) return null;
  switch (skill.agentsStoppedBy) {
    case null:
      return null;
    case "environment":
      return "Agents can't edit skills right now.";
    case "owner":
      return `Agents can't edit ${possessive(ownerEnvironmentName(skill.owner))} skills right now.`;
  }
}

export interface TurnOffQuestion {
  readonly title: string;
  readonly description: string;
}

/**
 * Asked before skills are turned off in a list that they reach beyond, a team's
 * in Personal or what others than the bot get in its own: off is for everyone.
 * Null where the list has all who lose them.
 */
export function turnOffQuestion(
  environment: SkillsPickEnvironment,
  bot: BotPlace | null,
  rows: readonly Pick<ListRow, "name" | "owner" | "places">[],
): TurnOffQuestion | null {
  const ofTeams = rows.filter(({ owner }) => !ownedHere(environment, owner));
  const beyondBot =
    bot === null ? [] : rows.filter(({ places }) => reachesBeyond(bot, places));
  const further = [...new Set([...ofTeams, ...beyondBot])];
  if (further.length === 0) return null;
  const teams = new Set(
    ofTeams.map(({ owner }) => ownerEnvironmentName(owner)),
  );
  const who =
    ofTeams.length === further.length
      ? `for everyone in ${formatNaturalList([...teams])}`
      : notOnly(bot, further.length);
  return {
    title:
      rows.length === 1
        ? `Turn off ${rows[0].name}?`
        : `Turn off ${String(rows.length)} skills?`,
    description: `Agents stop using ${someNamed(further.map(({ name }) => name))} ${who}.`,
  };
}

/** The line under a deleted skill's name, opened from a chat's card. */
export function deletedLine(who: string, age: string): string {
  return `Deleted by ${who} · ${age}. Agents no longer use it.`;
}

/**
 * A deletion and a restore, each an entry of a skill's own History: the word
 * its line begins with, and what History says of it on top of the comparison.
 */
export const HISTORY_EVENTS = {
  removed: { word: "Deleted", said: "Deleted. Agents stopped using it." },
  restored: { word: "Restored", said: "Brought back after it was deleted." },
} as const;

/**
 * A deletion's or a restore's line in History: which it was, then the reason
 * given for it. The app's own reason, and a repository's, already begin with
 * the word; the store has "Removed" in some.
 */
export function historyEventLine(
  event: keyof typeof HISTORY_EVENTS,
  reason: string,
): string {
  const { word } = HISTORY_EVENTS[event];
  const said =
    event === "removed" ? reason.replace(/^Removed\b/, word) : reason;
  return said.startsWith(word) ? said : `${word}. ${said}`;
}

/** Of an opened skill: what waits on it. */
export function waitingLine(skill: ListedSkill): string {
  const { waiting } = skill;
  if (waiting.length > 1) return needsApproval(waiting.length);
  const [change] = waiting;
  const publisher = sourceUpdateName(change);
  return publisher === null
    ? `${authorName(change.by)} wants to ${whatIsWanted(skill, change)}.`
    : `${publisher} has an update.`;
}

function whatIsWanted(
  skill: ListedSkill,
  { gone, changes }: WaitingChange,
): string {
  if (gone) return "delete this";
  // The team that uses it already is asked for the rest (`isNewSkill`).
  if (isNewSkill(skill))
    return skill.inUse === null
      ? "add this"
      : "add this to everyone's Personal";
  return changes.places && !changes.text ? "change who gets it" : "edit this";
}

/** A pull request still open on a followed skill. */
export function pullRequestLine({
  by,
  alsoBy,
  number,
}: SkillPullRequest): string {
  const what = alsoBy.length === 0 ? "a change" : "changes";
  return `${authorNames([by, ...alsoBy])} suggested ${what} in pull request #${String(number)}.`;
}

/** A review's title line: what is asked, and by whom. */
export function changeFrom(skill: ListedSkill, change: WaitingChange): string {
  const who = authorNameInLine(change.by);
  if (isNewSkill(skill)) return `New skill from ${who}`;
  if (change.gone) return `Deletion from ${who}`;
  if (isRestore(skill, change)) return `Restore from ${who}`;
  return `Change from ${who}`;
}

export function whyLine(reason: string): string {
  return `Why: ${reason}`;
}

/** What a version does besides its files, against the one before it. */
export const REMOVES_SKILL = "Deletes this skill.";

export function renamesTo(name: string): string {
  return `Renames it to ${name}.`;
}

/** A move of where the skill applies, in the words its chip uses: "Moves it from All of acme to acme and Personal." */
export function movesBetween(from: string, to: string): string {
  return `Moves it from ${from} to ${to}.`;
}

/** Where a waiting change was made: in a team or a person's own environment. */
function madeWhere({ kind, name }: WaitingChange["environment"]): string {
  if (name === null) return "elsewhere";
  return kind === "team" ? `in ${name}` : `in ${possessive(name)} Personal`;
}

/** Of several to decline, those that count already where they were made: a line for each place. */
export function takenBackLines(
  counting: readonly WaitingChange[],
): readonly string[] {
  const places = counting.map(({ environment }) => madeWhere(environment));
  return [...new Set(places)].map((where) => {
    const count = places.filter((place) => place === where).length;
    return count === 1
      ? `1 of these already counts ${where}. Declining takes it back there.`
      : `${String(count)} of these already count ${where}. Declining takes them back there.`;
  });
}

/** Of a change that counts already where it was made, and waits for the other places: what declining takes back there. */
export function declinedWhereMade(
  skill: ListedSkill,
  { gone, environment }: WaitingChange,
): string {
  const where = madeWhere(environment);
  if (gone) return `Deleted ${where}. Declining restores it there.`;
  return isNewSkill(skill)
    ? `Agents ${where} already use it. Declining takes it away from them.`
    : `Agents ${where} already use this change. Declining takes it back there.`;
}

export const ACCEPTING_RESTORES = "Approving restores this skill.";
