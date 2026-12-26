import {
  DELETED,
  decidedBy,
  decidedFrom,
  decisionWords,
  runWords,
  type Happened,
  type SkillRun,
} from "@/lib/skill-store/skill-activity";
import type {
  Author,
  SkillDecision,
} from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";
import { authorValue } from "./author-value";
import type { DeletedRow } from "./skill-list-model";
import type { ColumnValue } from "./table-values";
import type { RowColumn } from "./use-table-rows";

/** A deletion from before what the activity read goes back to. */
interface OlderDeletion {
  readonly at: number;
  readonly isNew: false;
  readonly deleted: DeletedRow;
}

/** One row of History. */
export interface HistoryEntry {
  readonly key: string;
  readonly happened: Happened | OlderDeletion;
  /** The skill it deleted, while that is still deleted; else null. */
  readonly stillDeleted: DeletedRow | null;
}

/**
 * All of History, newest first: what `happened`, and under it every deletion
 * of a skill that is still deleted, also one from before. The last deletion of
 * such a skill is the one it can be restored from.
 */
export function historyEntries(
  happened: readonly Happened[],
  deleted: readonly DeletedRow[],
): readonly HistoryEntry[] {
  const deletionOf = (row: DeletedRow) =>
    happened.find((each) => deletedSkillOf(each) === row.skill.skillId);
  const deletedBy = new Map(deleted.map((row) => [deletionOf(row), row]));
  return [
    ...happened.map((each) => ({
      key: keyOf(each),
      happened: each,
      stillDeleted: deletedBy.get(each) ?? null,
    })),
    ...deleted
      .filter((row) => deletionOf(row) === undefined)
      .map((row) => ({
        key: `deleted:${row.skill.skillId}`,
        happened: {
          at: row.skill.deleted.at,
          isNew: false as const,
          deleted: row,
        },
        stillDeleted: row,
      })),
  ].sort((a, b) => b.happened.at - a.happened.at);
}

/** The skill it deleted; null for anything else. */
function deletedSkillOf(happened: Happened): string | null {
  if ("saved" in happened) {
    const { skill, run } = happened.saved;
    return run[0].change.kind === "removed" ? skill.skillId : null;
  }
  if ("decision" in happened) {
    const { kind, outcome, skillId } = happened.decision;
    return kind === "removal" && outcome === "accepted" ? skillId : null;
  }
  return null;
}

function keyOf(happened: Happened): string {
  const at = String(happened.at);
  if ("saved" in happened) return `${happened.saved.skill.skillId}:${at}`;
  // A declined update can wait again and be decided on once more.
  if ("decision" in happened) return `${happened.decision.request}:${at}`;
  return `${happened.event.url}:${happened.event.kind}:${at}`;
}

/** The skill it happened to. A pull request's new skill has only a name. */
export function skillOf({ happened }: HistoryEntry): {
  readonly skillId: string | null;
  readonly name: string;
} {
  if ("saved" in happened) return happened.saved.skill;
  if ("decision" in happened) return happened.decision;
  return "event" in happened ? happened.event : happened.deleted.skill;
}

/** Who did it: for a pull request, who proposed it. */
function makerOf({ happened }: HistoryEntry): Author {
  if ("saved" in happened) return happened.saved.run[0].by;
  if ("decision" in happened) return decidedBy(happened.decision);
  return "event" in happened
    ? happened.event.by
    : happened.deleted.skill.deleted.by;
}

/** What the search looks in: the skill, what happened to it and who did it. */
export function wordsOf(entry: HistoryEntry): string {
  return [
    skillOf(entry).name,
    happenedWords(entry.happened),
    authorName(makerOf(entry)),
  ].join("\n");
}

function happenedWords(happened: HistoryEntry["happened"]): string {
  if ("saved" in happened) return runWords(happened.saved.run);
  if ("decision" in happened)
    return `${decisionWords(happened.decision)} ${decidedFrom(happened.decision) ?? ""}`;
  return "event" in happened
    ? `Pull request #${String(happened.event.number)} ${happened.event.kind}`
    : DELETED;
}

function plain(key: string, label: string): ColumnValue {
  return { key, label, mark: null };
}

const ADDED = plain("added", "Added");
const CHANGED = plain("changed", "Changed");
const DECIDED = plain("decided", "Accepted and declined");
const GITHUB = plain("github", "From and to GitHub");
const GONE = plain("deleted", DELETED);

/** In the order the filter lists them, whichever happened last. */
const KINDS = [ADDED, CHANGED, DECIDED, GITHUB, GONE].map(({ key }) => key);

/** Every kind of thing it was: an update a repository brought changed the skill, and came from GitHub. */
function kindsOf(happened: HistoryEntry["happened"]): readonly ColumnValue[] {
  if ("saved" in happened) return savedKinds(happened.saved);
  if ("decision" in happened) return decidedKinds(happened.decision);
  return "event" in happened ? [GITHUB] : [GONE];
}

function savedKinds({ run }: SkillRun): readonly ColumnValue[] {
  const [{ change, by }] = run;
  const first = run[run.length - 1].change;
  const did = [
    ...(first.kind === "created" ? [ADDED] : []),
    ...(change.kind === "changed" || change.kind === "restored"
      ? [CHANGED]
      : []),
    ...(change.kind === "removed" ? [GONE] : []),
  ];
  return by.source === null ? did : [...did, GITHUB];
}

/** A decision, and when it was accepted what that did. */
function decidedKinds({
  kind,
  outcome,
}: SkillDecision): readonly ColumnValue[] {
  if (outcome === "declined") return [DECIDED];
  switch (kind) {
    case "new":
      return [DECIDED, ADDED];
    case "change":
    case "restore":
      return [DECIDED, CHANGED];
    case "removal":
      return [DECIDED, GONE];
    case "update":
      return [DECIDED, CHANGED, GITHUB];
  }
}

const WHAT: RowColumn<HistoryEntry> = {
  id: "what",
  label: "What happened",
  valuesOf: ({ happened }) => kindsOf(happened),
  inOrder: (a, b) => KINDS.indexOf(a) - KINDS.indexOf(b),
};

const WHO: RowColumn<HistoryEntry> = {
  id: "who",
  label: "Who",
  valuesOf: (entry) => [authorValue(makerOf(entry))],
  inOrder: null,
};

const SKILL: RowColumn<HistoryEntry> = {
  id: "skill",
  label: "Skill",
  valuesOf: (entry) => {
    const { skillId, name } = skillOf(entry);
    return [plain(skillId ?? `named:${name}`, name)];
  },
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
      valuesOf: ({ happened }) => [
        plain(new Date(happened.at).toDateString(), dayWords(happened.at, now)),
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
