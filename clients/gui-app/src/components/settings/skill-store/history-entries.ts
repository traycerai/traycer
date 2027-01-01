import type {
  Author,
  SkillHappened,
  SkillLogEntry,
  SkillLogLine,
  SkillOwner,
  SkillPlace,
  SkillSetting,
  SkillSettingChanged,
} from "@/lib/skill-store/skill-store-answers";
import {
  agentShown,
  authorName,
  authorNameInLine,
  knownMaker,
  ownerEnvironmentName,
  personKey,
  reachWords,
  skillModeLabel,
  taskOrBotName,
  WHO_GETS_IT,
} from "@/lib/skill-store/skill-store-words";
import { makerValue } from "./author-value";
import {
  DECLINED_DIFF_HEADINGS,
  type DiffHeadings,
} from "./skill-dialog-words";
import type { ColumnValue } from "./table-values";
import type { RowColumn } from "./use-table-rows";

/** The two sides of a change; without `after`, only what was there before it. */
export type ChangeView =
  | { readonly before: string | null; readonly after: string }
  | {
      readonly before: string;
      readonly after: null;
      /** The version that deleted it; null for one that only left here. */
      readonly deletion: string | null;
    };

/** A pull request, as the row that tells of it links to it. */
export interface LinkedPullRequest {
  readonly number: number;
  readonly url: string;
}

type SkillLine = Extract<SkillLogLine, { readonly about: "skill" }>;
type Deleted = Extract<SkillHappened, { readonly kind: "deleted" }>;

/** What one press did to one skill. */
export interface HistoryItem {
  /** The skill, the same in every entry. */
  readonly key: string;
  readonly name: string;
  /** Null for one of Traycer's, and for one that a pull request would add. */
  readonly skill: {
    readonly skillId: string;
    readonly name: string;
    readonly owner: SkillOwner;
  } | null;
  /** What happened, where the skill stands alone. */
  readonly said: string;
  /** What became of it, in the list of an entry about several. */
  readonly among: string;
  /** What an admin decided; null for anything else. */
  readonly decided: "approved" | "declined" | null;
  readonly kinds: readonly Kind[];
  /** The change it made to the skill's text or to who gets it; null where neither did. */
  readonly change: {
    readonly view: ChangeView;
    readonly headings: DiffHeadings;
  } | null;
  readonly pullRequest: LinkedPullRequest | null;
  /** What Restore can do here; null for all but a deletion. */
  readonly undo: Deleted["undo"] | null;
}

/** One row of History: a press, or several edits in a row. */
export interface HistoryEntry {
  readonly key: string;
  readonly at: number;
  readonly by: Author;
  /** The repository it was about; null where that is not one. */
  readonly repository: string | null;
  readonly said: string;
  readonly kinds: readonly Kind[];
  /** The skills it was about, by name; none for a setting. */
  readonly items: readonly HistoryItem[];
}

/** All of History, newest first. `environment` is the name of the one it is of. */
export function historyEntries(
  log: readonly SkillLogEntry[],
  environment: string,
): readonly HistoryEntry[] {
  return editsInARow(log).map((told) => entryOf(told, environment));
}

/** `entries` with a row for each skill where one was about several. */
export function entriesBySkill(
  entries: readonly HistoryEntry[],
): readonly HistoryEntry[] {
  return entries.flatMap((entry) =>
    entry.items.length === 0
      ? [entry]
      : entry.items.map((item) => ({
          ...entry,
          key: `${entry.key}:${item.key}`,
          repository: null,
          said: item.said,
          kinds: item.kinds,
          items: [item],
        })),
  );
}

/** One press of the log, or the edits that it stands for. */
interface Told extends SkillLogEntry {
  readonly edits: number;
}

/**
 * The log with the edits that one agent or person made of one skill on one day,
 * with nothing else done to it between them, as one: from before the first to
 * after the last. It goes by the first one's id, which stays when another edit
 * follows.
 */
function editsInARow(log: readonly SkillLogEntry[]): readonly Told[] {
  const told: Told[] = [];
  /** Where each skill's latest run of edits stands in `told`. */
  const runs = new Map<string, number>();
  for (const entry of log) {
    const edit = editOf(entry);
    const at = edit === null ? undefined : runs.get(edit.skillId);
    const run = at === undefined ? undefined : told[at];
    const later = run === undefined ? null : editOf(run);
    if (
      edit !== null &&
      at !== undefined &&
      run !== undefined &&
      later !== null &&
      isSameAuthorsDay(run, entry)
    ) {
      const { before } = edit.happened;
      told[at] = {
        ...run,
        id: entry.id,
        edits: run.edits + 1,
        lines: [{ ...later, happened: { ...later.happened, before } }],
      };
      continue;
    }
    for (const line of entry.lines)
      if ("skillId" in line && line.skillId !== null) runs.delete(line.skillId);
    if (edit !== null) runs.set(edit.skillId, told.length);
    told.push({ ...entry, edits: 1 });
  }
  return told;
}

type Edit = SkillLine & {
  readonly happened: Extract<SkillHappened, { readonly kind: "changed" }>;
};

/** The entry's edit of a skill's text, when that is all it was. */
function editOf({ lines }: SkillLogEntry): Edit | null {
  const [line] = lines;
  if (lines.length > 1 || line.about !== "skill") return null;
  const { happened } = line;
  return happened.kind === "changed" &&
    happened.what === "text" &&
    !happened.restored
    ? { ...line, happened }
    : null;
}

function isSameAuthorsDay(
  later: SkillLogEntry,
  earlier: SkillLogEntry,
): boolean {
  const author = authorKey(later.by);
  return (
    author !== null &&
    author === authorKey(earlier.by) &&
    new Date(later.at).toDateString() === new Date(earlier.at).toDateString()
  );
}

/**
 * The very author, where {@link knownMaker} is whom they are shown as: a bot's
 * workers all go by its name. Null for a person without a picture too, whom
 * nothing tells from another of the same name.
 */
function authorKey(by: Author): string | null {
  const maker = knownMaker(by);
  if (maker === null) return null;
  if (by.agent !== null) return by.agent.chatId;
  return by.bot === null && by.avatarUrl === null ? null : maker;
}

/** A press on a repository, which words what became of each skill; null for any other. */
type RepositoryPress =
  | { readonly kind: "followed"; readonly repository: string }
  | {
      readonly kind: "imported";
      readonly repository: string;
      readonly mode: SkillSetting;
    }
  | {
      readonly kind: "unfollowed";
      readonly repository: string;
      readonly skills: "kept" | "deleted";
    };

function entryOf(told: Told, environment: string): HistoryEntry {
  const { lines, by } = told;
  const press = pressOf(told);
  const items = [...Map.groupBy(lines.filter(isAboutASkill), keyOf)]
    .map(([key, ofSkill]) => itemOf(key, ofSkill, told, press))
    .sort((a, b) => a.name.localeCompare(b.name));
  const settings = lines.flatMap((line) =>
    line.about === "setting" ? [settingWords(line.change, environment)] : [],
  );
  // A single imported skill appears under its own name.
  const ofRepository =
    press?.kind === "imported" && items.length === 1 ? null : press;
  return {
    key: told.id,
    at: told.at,
    // An admin who decides is named, even when their agent carried it.
    by:
      items.length > 0 && items.every(({ decided }) => decided !== null)
        ? { ...by, bot: null, agent: null }
        : by,
    repository: ofRepository?.repository ?? null,
    said: [
      ...(ofRepository === null
        ? allSaid(items)
        : [repositoryWords(ofRepository, items)]),
      ...settings,
    ].join(" · "),
    kinds: [
      ...new Set([
        ...items.flatMap(({ kinds }) => kinds),
        ...(ofRepository === null ? [] : [GITHUB]),
        ...(settings.length === 0 ? [] : [SOURCES]),
      ]),
    ],
    items,
  };
}

type LineAboutASkill = Exclude<
  SkillLogLine,
  { readonly about: "followed" | "unfollowed" | "setting" }
>;

function isAboutASkill(line: SkillLogLine): line is LineAboutASkill {
  return (
    line.about === "skill" ||
    line.about === "traycer_skill" ||
    line.about === "pull_request"
  );
}

function keyOf(line: LineAboutASkill): string {
  if (line.about === "traycer_skill") return `traycer:${line.name}`;
  return line.skillId ?? `named:${line.name}`;
}

function pressOf({ lines, by }: SkillLogEntry): RepositoryPress | null {
  let imported: RepositoryPress | null = null;
  for (const line of lines) {
    if (line.about === "followed")
      return { kind: "followed", repository: line.repository };
    if (line.about === "unfollowed")
      return {
        kind: "unfollowed",
        repository: line.repository,
        skills: line.skills,
      };
    if (line.about !== "skill" || line.happened.kind !== "created") return null;
    const { from, mode } = line.happened;
    // What a repository adds by itself is its own doing.
    if (from === null || by.source !== null) return null;
    imported = { kind: "imported", repository: from, mode };
  }
  return imported;
}

function repositoryWords(
  press: RepositoryPress,
  items: readonly HistoryItem[],
): string {
  const skills = skillCount(items.length);
  if (press.kind === "unfollowed")
    return items.length === 0
      ? "Stopped following"
      : `Stopped following, ${press.skills} ${skills}`;
  if (press.kind === "imported")
    return `${skills} imported as ${skillModeLabel(press.mode)}`;
  const off = items.filter(({ among }) => among === OFF).length;
  return [
    "Followed",
    ...(items.length === 0 ? [] : [skills]),
    ...(off === 0 ? [] : [`${String(off)} off`]),
  ].join(", ");
}

/** What happened to all of `items`, or each thing that did, once. */
function allSaid(items: readonly HistoryItem[]): readonly string[] {
  if (items.length > 1 && items.every(({ decided }) => decided !== null)) {
    const decisions = new Set(items.map(({ decided }) => decided));
    if (decisions.size > 1) return [DECIDED.label];
    return [decisions.has("approved") ? "Approved" : "Declined"];
  }
  return [...new Set(items.flatMap(({ said }) => said.split(" · ")))];
}

export function skillCount(count: number): string {
  return count === 1 ? "1 skill" : `${String(count)} skills`;
}

function itemOf(
  key: string,
  lines: readonly LineAboutASkill[],
  { by, edits }: Told,
  press: RepositoryPress | null,
): HistoryItem {
  const ofStore = lines.flatMap((line) =>
    line.about === "skill" ? [line] : [],
  );
  const happened = ofStore.map((line) => line.happened);
  const skill = ofStore.at(0) ?? null;
  const decided = decidedOf(happened);
  const said = lines.map((line) => lineWords(line, by, press)).join(" · ");
  return {
    key,
    name: lines[0].name,
    skill,
    said: edits === 1 ? said : `Edited ${String(edits)} times`,
    among: lines
      .map((line) =>
        // One that was turned down beside the change that was taken says so.
        line.about !== "skill" ||
        (decided === "approved" && line.happened.kind === "declined")
          ? lineWords(line, by, press)
          : amongWords(line, by, press),
      )
      .join(" · "),
    decided,
    kinds: [
      ...new Set([
        ...lines.flatMap((line) => kindsOf(line, by)),
        ...(press === null ? [] : [GITHUB]),
      ]),
    ],
    change: changeOf(happened),
    pullRequest: pullRequestOf(lines),
    undo:
      happened.find((each): each is Deleted => each.kind === "deleted")?.undo ??
      null,
  };
}

function lineWords(
  line: LineAboutASkill,
  by: Author,
  press: RepositoryPress | null,
): string {
  if (line.about === "traycer_skill") return turnedWords(line.on);
  if (line.about === "pull_request")
    return `Pull request #${String(line.number)} ${PULL_REQUEST_DID[line.did]}`;
  return happenedWords(line, by, press);
}

const PULL_REQUEST_DID = {
  raised: "opened",
  added_to: "edited",
  merged: "merged",
  closed: "closed",
  reopened: "reopened",
} as const;

const DELETED = "Deleted";
const UPDATED_FROM_GITHUB = "Updated from GitHub";

function turnedWords(on: boolean): string {
  return on ? "Turned on" : "Turned off";
}

function happenedWords(
  { happened, owner }: SkillLine,
  by: Author,
  press: RepositoryPress | null,
): string {
  switch (happened.kind) {
    case "created":
      return cameWords(happened, press);
    case "changed":
      return changedWords(happened, owner);
    case "updated":
      return UPDATED_FROM_GITHUB;
    case "accepted":
      return `${askedWords(happened, by)} approved`;
    case "declined":
      return `${askedWords(happened, by)} declined`;
    case "deleted":
      if (happened.askedBy !== null) return "Deletion approved";
      return press?.kind === "unfollowed"
        ? "Stopped following, deleted"
        : DELETED;
    case "restored":
      return "Restored";
    case "turned":
      return turnedWords(happened.on);
    case "mode":
      return `Mode: ${skillModeLabel(happened.to)}`;
    case "kept":
      return `Stopped following, kept as ${skillModeLabel(happened.mode)}`;
  }
}

function cameWords(
  { from, on }: Extract<SkillHappened, { readonly kind: "created" }>,
  press: RepositoryPress | null,
): string {
  if (from === null) return "Created";
  if (press?.kind === "imported") return "Imported from GitHub";
  return on ? "Added from GitHub" : "Added from GitHub, turned off";
}

function changedWords(
  {
    what,
    places,
    restored,
  }: Extract<SkillHappened, { readonly kind: "changed" }>,
  owner: SkillOwner,
): string {
  const edited = restored ? "Restored an earlier version" : "Edited";
  if (places === null) return edited;
  const moved = `${WHO_GETS_IT}: ${reached(places, ownerEnvironmentName(owner))}`;
  return what === "both" ? `${edited} · ${moved}` : moved;
}

/** Who gets it since: all of an environment, or each task and bot by its name. */
function reached(places: readonly SkillPlace[], environment: string): string {
  const named = places.filter(
    (place) => place.kind === "factory" || place.kind === "bot",
  );
  const [first, ...rest] = places;
  if (places.length === 0) return "nobody here";
  return named.length === places.length
    ? named.map(taskOrBotName).join(", ")
    : reachWords([first, ...rest], environment).text;
}

const ON = "On";
const OFF = "Off";

/** What stands beside a skill in the list of an entry about several. */
function amongWords(
  line: SkillLine,
  by: Author,
  press: RepositoryPress | null,
): string {
  const { happened } = line;
  switch (happened.kind) {
    case "created":
      if (press?.kind === "imported") return "";
      if (press?.kind === "followed") return happened.on ? ON : OFF;
      break;
    case "accepted":
    case "declined":
      return askedWords(happened, by);
    case "deleted":
      return press?.kind === "unfollowed" ? "" : DELETED;
    case "kept":
      return skillModeLabel(happened.mode);
    default:
      break;
  }
  return happenedWords(line, by, press);
}

const ASKED = {
  new: "New skill",
  change: "Change",
  removal: "Deletion",
  restore: "Restore",
} as const;

/** What was decided on and whose it was, which goes unsaid of the admin's own. */
function askedWords(
  {
    asked,
    askedBy,
  }: Extract<SkillHappened, { readonly kind: "accepted" | "declined" }>,
  by: Author,
): string {
  if (asked === "update") return "Update from GitHub";
  const admin = personKey(by);
  const adminsOwn =
    admin !== null &&
    agentShown(askedBy) === null &&
    admin === personKey(askedBy);
  return adminsOwn
    ? ASKED[asked]
    : `${ASKED[asked]} from ${authorNameInLine(askedBy)}`;
}

/** Taking one of several changes turns down the others, so a skill with both was approved. */
function decidedOf(happened: readonly SkillHappened[]): HistoryItem["decided"] {
  if (
    happened.some(
      (each) =>
        each.kind === "accepted" ||
        (each.kind === "deleted" && each.askedBy !== null),
    )
  )
    return "approved";
  return happened.some(({ kind }) => kind === "declined") ? "declined" : null;
}

const SIDES: DiffHeadings = { before: "Before", after: "After" };

function changeOf(happened: readonly SkillHappened[]): HistoryItem["change"] {
  for (const each of happened) {
    const view = each.kind === "declined" ? null : viewOf(each);
    if (view !== null) return { view, headings: SIDES };
  }
  for (const each of happened) {
    const view = viewOf(each);
    if (view !== null) return { view, headings: DECLINED_DIFF_HEADINGS };
  }
  return null;
}

/** What it opens on; null for what changed no text and no place, as a deletion that was declined. */
function viewOf(happened: SkillHappened): ChangeView | null {
  if (happened.kind === "deleted")
    return {
      before: happened.before,
      after: null,
      deletion: happened.version,
    };
  // Once nobody here gets it any more, the version since is not told here.
  if (happened.kind === "changed" && happened.places?.length === 0)
    return { before: happened.before, after: null, deletion: null };
  if (!("version" in happened)) return null;
  return {
    before: "before" in happened ? happened.before : null,
    after: happened.version,
  };
}

function pullRequestOf(
  lines: readonly LineAboutASkill[],
): LinkedPullRequest | null {
  for (const line of lines) {
    if (line.about === "pull_request") return line;
    if (line.about === "skill" && line.happened.kind === "updated")
      return line.happened.pullRequest;
  }
  return null;
}

function settingWords(
  change: SkillSettingChanged,
  environment: string,
): string {
  switch (change.setting) {
    case "agents_change_skills":
      return change.on
        ? "Agents can add and edit skills"
        : "Agents can't add or edit skills";
    case "new_skills": {
      const { start } = change;
      if (start.as !== "pull_request")
        return `New skills from agents start as ${skillModeLabel(start.as)}`;
      return start.folder === null
        ? `New skills from agents start as Pull request in ${start.repository}`
        : // Counted from the folder followed, which the log does not name.
          `Folder for new skills in ${start.repository}: ${start.folder === "" ? "the top of what is followed" : start.folder}`;
    }
    case "later_traycer_skills":
      return laterWords("Traycer", change.on);
    case "later_repository_skills": {
      const { to, repository } = change;
      switch (to.set) {
        case "applies_to":
          return `New skills from ${repository} reach ${reached(to.places, environment)}`;
        case "agents_propose":
          return `New skills from ${repository} start as ${skillModeLabel(to.agentsPropose ? "auto_update_proposing" : "auto_update")}`;
        case "on":
          return laterWords(repository, to.on);
      }
    }
  }
}

/** Whether the skills that `source` adds later are used as they come. */
function laterWords(source: string, on: boolean): string {
  return `New skills from ${source} ${on ? "are on from the start" : "stay off until you turn them on"}`;
}

/** What a row was, as the filter names it. A row can be several. */
type Kind = ColumnValue;

function plain(key: string, label: string): ColumnValue {
  return { key, label, mark: null };
}

const ADDED = plain("added", "Added");
const CHANGED = plain("changed", "Changed");
const DECIDED = plain("decided", "Approved and declined");
const GITHUB = plain("github", "GitHub");
const GONE = plain("deleted", DELETED);
const SOURCES = plain("sources", "Sources");

/** In the order the filter lists them, whichever happened last. */
const KINDS = [ADDED, CHANGED, DECIDED, GITHUB, GONE, SOURCES].map(
  ({ key }) => key,
);

function kindsOf(line: LineAboutASkill, by: Author): readonly Kind[] {
  if (line.about === "traycer_skill") return [CHANGED];
  if (line.about === "pull_request") return [GITHUB];
  const { happened } = line;
  switch (happened.kind) {
    case "created":
      return happened.from === null ? [ADDED] : [ADDED, GITHUB];
    case "updated":
      return [CHANGED, GITHUB];
    case "accepted":
      return [DECIDED, ...ACCEPTED_AS[happened.asked]];
    case "declined":
      return [DECIDED];
    case "deleted":
      return [
        GONE,
        ...(happened.askedBy === null ? [] : [DECIDED]),
        ...(by.source === null ? [] : [GITHUB]),
      ];
    case "restored":
      return [ADDED];
    case "changed":
    case "turned":
    case "mode":
    case "kept":
      return [CHANGED];
  }
}

const ACCEPTED_AS = {
  new: [ADDED],
  change: [CHANGED],
  restore: [ADDED],
  update: [CHANGED, GITHUB],
} as const;

/** The entry is one skill's, so that it opens that skill's change and no list. */
export function isAlone({ items, repository }: HistoryEntry): boolean {
  return items.length === 1 && repository === null;
}

/** A deletion in the entry that nobody has undone and an admin could. */
export function canBeRestored({ items }: HistoryEntry): boolean {
  return items.some(isGone);
}

/** `entry` once History no longer lists it: what it deleted is back. */
export function withNothingGone(entry: HistoryEntry): HistoryEntry {
  return {
    ...entry,
    items: entry.items.map((item) =>
      isGone(item) ? { ...item, undo: { state: "done" } } : item,
    ),
  };
}

/** The skill is still deleted, and not by its repository. */
export function isGone({ undo }: HistoryItem): boolean {
  return undo?.state === "open" || undo?.state === "admins_only";
}

/**
 * What a row is called: its repository, its skill, or how many it was about,
 * with one that `search` looks for by its name.
 */
export function nameOf(entry: HistoryEntry, search: string): string {
  const { name, others } = nameParts(entry, search);
  return others === null ? name : `${name} ${others}`;
}

/** `others`: "and 2 more", beside the one that `search` looks for; null otherwise. */
export function nameParts(
  { repository, items }: HistoryEntry,
  search: string,
): { readonly name: string; readonly others: string | null } {
  if (repository !== null) return { name: repository, others: null };
  if (items.length === 0) return { name: SOURCES.label, others: null };
  if (items.length === 1) return { name: items[0].name, others: null };
  const needle = search.trim().toLowerCase();
  const hit =
    needle === ""
      ? undefined
      : items.find(({ name }) => name.toLowerCase().includes(needle));
  return hit === undefined
    ? { name: skillCount(items.length), others: null }
    : { name: hit.name, others: `and ${String(items.length - 1)} more` };
}

/** What the search looks in: the skills, what happened to them and who did it, a worker's bot too. */
export function wordsOf(entry: HistoryEntry): string {
  return [
    nameOf(entry, ""),
    entry.said,
    ...entry.items.flatMap(({ name, said }) => [name, said]),
    makerValue(entry.by).label,
    authorName(entry.by),
  ].join("\n");
}

const WHAT: RowColumn<HistoryEntry> = {
  id: "what",
  label: "What happened",
  valuesOf: ({ kinds }) => kinds,
  inOrder: (a, b) => KINDS.indexOf(a) - KINDS.indexOf(b),
};

const WHO: RowColumn<HistoryEntry> = {
  id: "who",
  label: "Who",
  valuesOf: ({ by }) => [makerValue(by)],
  inOrder: null,
};

export const BY_SKILL = "skill";

/** Over {@link entriesBySkill}, whose rows have one skill each. */
const SKILL: RowColumn<HistoryEntry> = {
  id: BY_SKILL,
  label: "Skill",
  valuesOf: (entry) => [
    plain(entry.items.at(0)?.key ?? "none", nameOf(entry, "")),
  ],
  inOrder: null,
};

export const HISTORY_FILTERS = [WHAT, WHO];

export const BY_DAY = "day";

/** `now`: a moment of today, which the headings call so. */
export function historyGroupings(
  now: number,
): readonly RowColumn<HistoryEntry>[] {
  return [
    {
      id: BY_DAY,
      label: "Day",
      valuesOf: ({ at }) => [
        plain(new Date(at).toDateString(), dayWords(at, now)),
      ],
      inOrder: null,
    },
    SKILL,
    WHO,
  ];
}

/** "Today", "Yesterday", then "Dec 20", with the year when it is another one. */
function dayWords(at: number, now: number): string {
  const day = new Date(at);
  const today = new Date(now);
  const yesterday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - 1,
  );
  if (day.toDateString() === today.toDateString()) return "Today";
  if (day.toDateString() === yesterday.toDateString()) return "Yesterday";
  return day.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}
