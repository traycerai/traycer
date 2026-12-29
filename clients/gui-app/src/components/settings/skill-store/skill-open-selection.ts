import type { QueryState } from "@tanstack/react-query";
import type {
  ListedSkill,
  SkillList,
  SkillWithCopy,
  TraycerSkill,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { traycerSkillWriteId } from "@/hooks/skill-store/use-traycer-skill-mutation";
import type { SkillReviewAsked } from "@/stores/tabs/settings-open-intent-store";
import {
  waitingRowOrder,
  type DeletedRow,
  type WaitingRow,
} from "./skill-list-model";

/**
 * What is open over the list. Only which: the entry is looked up in the list
 * each time it is read, one of Traycer's skills by its name. `history`: a skill opened on its History at a
 * version, as a chat's card asks, also once it is under Deleted. `gone`: it
 * left the list without the person acting on it, which the page says once; of
 * one opened on its History, the page shows its own instead.
 */
export type OpenOverList =
  | { readonly kind: "traycer-skill"; readonly name: string }
  | { readonly kind: "skill"; readonly skillId: string }
  | {
      readonly kind: "history";
      readonly skillId: string;
      readonly version: string;
    }
  | ReviewSelection
  | { readonly kind: "gone" };

type ReviewSelection = {
  readonly kind: "review";
  readonly skillId: string;
  readonly version: string;
  /** Opened from the skill's own dialog, which it goes back to. */
  readonly fromSkill: boolean;
  /**
   * The skills it goes through, in the order of the table it was opened from;
   * null for all that Needs approval lists.
   */
  readonly through: readonly string[] | null;
};

/** `historyAt`: the version History opens at, null where it was not asked for. */
export type ShownOverList =
  | { readonly kind: "traycer-skill"; readonly skill: TraycerSkill }
  | {
      readonly kind: "skill";
      readonly skill: SkillWithCopy;
      readonly historyAt: string | null;
    }
  | {
      readonly kind: "removed";
      readonly row: DeletedRow;
      readonly historyAt: string;
    }
  | {
      readonly kind: "review";
      readonly skill: ListedSkill;
      readonly change: WaitingChange;
    };

/**
 * What the open selection shows, from the list and the Deleted rows
 * (`deleted`, undefined until read). A skill asked for on its History shows
 * as removed when it has no copy in use here and is under Deleted, also while
 * the list holds it for a change waiting on it.
 */
export function shownOverList(
  open: OpenOverList | null,
  skills: readonly ListedSkill[],
  traycerSkills: readonly TraycerSkill[],
  deleted: readonly DeletedRow[] | undefined,
): ShownOverList | null {
  if (open === null || open.kind === "gone") return null;
  if (open.kind === "traycer-skill") {
    const traycerSkill = traycerSkills.find(({ name }) => name === open.name);
    return traycerSkill === undefined
      ? null
      : { kind: "traycer-skill", skill: traycerSkill };
  }
  const skill = skills.find((entry) => entry.skillId === open.skillId);
  if (open.kind === "history") {
    const removed = deleted?.find((row) => row.skill.skillId === open.skillId);
    if (removed !== undefined && (skill === undefined || skill.inUse === null))
      return { kind: "removed", row: removed, historyAt: open.version };
    return skill === undefined ? null : skillShown(skill, open.version);
  }
  if (skill === undefined) return null;
  if (open.kind === "skill") return skillShown(skill, null);
  const change = skill.waiting.find((entry) => entry.version === open.version);
  return change === undefined ? null : { kind: "review", skill, change };
}

/** A listed skill opens its copy in use; one that only waits has none to open. */
function skillShown(
  skill: ListedSkill,
  historyAt: string | null,
): ShownOverList | null {
  return skill.inUse === null ? null : { kind: "skill", skill, historyAt };
}

/**
 * The open review's place among the changes Needs approval lists now, and the
 * reviews either side of it.
 */
export interface ReviewSteps {
  /** Counted from 1. */
  readonly position: number;
  readonly count: number;
  readonly previous: ReviewSelection | null;
  readonly next: ReviewSelection | null;
}

/** A review's place in Needs approval's skill-row order. */
export interface ReviewPosition {
  readonly skill: ListedSkill;
  readonly latestAt: number;
}

/** Builds a {@link ReviewPosition} from the skill's waiting changes, falling back to `fallbackAt` if already settled. */
export function reviewPositionOf(
  skill: ListedSkill,
  fallbackAt: number,
): ReviewPosition {
  const latestAt =
    skill.waiting.length === 0
      ? fallbackAt
      : Math.max(...skill.waiting.map((change) => change.at));
  return { skill, latestAt };
}

/**
 * Where `review` stands among those of `rows` it goes `through`, found by their
 * order rather than by looking it up, so a skill that has just left the list
 * still has its place: the skill after it takes that place. Null when no other
 * skill waits.
 */
export function reviewSteps(
  review: ReviewPosition,
  rows: readonly WaitingRow[],
  through: ReviewSelection["through"],
): ReviewSteps | null {
  const current = rows.find(
    (row) => row.skill.skillId === review.skill.skillId,
  );
  const place =
    current === undefined ? review : { ...review, latestAt: current.latestAt };
  const inOrder =
    through === null
      ? rows
      : through.flatMap((id) => rows.filter((row) => row.skill.skillId === id));
  const others = inOrder.filter(
    (row) => row.skill.skillId !== review.skill.skillId,
  );
  const fromHere = (row: WaitingRow) =>
    through === null
      ? waitingRowOrder(row, place)
      : through.indexOf(row.skill.skillId) -
        through.indexOf(review.skill.skillId);
  const before = others.filter((row) => fromHere(row) < 0);
  const after = others.filter((row) => fromHere(row) > 0);
  if (before.length + after.length === 0) return null;
  return {
    position: before.length + 1,
    count: before.length + 1 + after.length,
    previous: reviewOfRow(before.at(-1), through),
    next: reviewOfRow(after.at(0), through),
  };
}

export function isListed(
  review: Pick<ReviewPosition, "skill">,
  rows: readonly WaitingRow[],
): boolean {
  return rows.some((row) => row.skill.skillId === review.skill.skillId);
}

function reviewOfRow(
  row: WaitingRow | undefined,
  through: ReviewSelection["through"],
): ReviewSelection | null {
  return row === undefined
    ? null
    : {
        kind: "review",
        skillId: row.skill.skillId,
        version: row.changes[0].version,
        fromSkill: false,
        through,
      };
}

/** What an ask reads of the page's list: the list, and how its reads stand. */
export type AskedList = Pick<
  QueryState<SkillList | null>,
  | "data"
  | "status"
  | "fetchStatus"
  | "isInvalidated"
  | "dataUpdateCount"
  | "errorUpdateCount"
>;

/** How many reads of the list have ended, in an answer or not. */
export function endedReads(list: AskedList | undefined): number {
  return list === undefined ? 0 : list.dataUpdateCount + list.errorUpdateCount;
}

/**
 * Where an ask of the bell's or a chat card's stands. `held`: the list shows it
 * already. Anything else is only said by a read that ended after the ask
 * (`readsBefore`, the {@link endedReads} when it came), since a write that lands
 * meanwhile drops the read on its way for one of its own: `listed` and `gone`
 * by that list, `unread` when it failed or was refused.
 */
export type AskStanding =
  | { readonly kind: "held" | "listed"; readonly opens: OpenOverList }
  | { readonly kind: "reading" | "gone" | "unread" };

export function askStanding(
  asked: SkillReviewAsked,
  list: AskedList | undefined,
  readsBefore: number,
): AskStanding {
  const skills = list?.data?.skills ?? null;
  const opens = skills === null ? null : openOfAsk(asked, skills);
  if (
    opens !== null &&
    shownOverList(opens, skills ?? [], [], undefined) !== null
  )
    return { kind: "held", opens };
  if (list?.fetchStatus !== "idle" || endedReads(list) <= readsBefore)
    return { kind: "reading" };
  if (skills === null || list.status !== "success" || list.isInvalidated)
    return { kind: "unread" };
  return opens === null ? { kind: "gone" } : { kind: "listed", opens };
}

/**
 * What an ask opens over `skills`, or null when they do not hold it: the skill
 * while listed, and a review while its change still waits, for an admin or a
 * member, who sees it without Accept or Decline. History is asked of a skill
 * the list may no longer hold, one removed since, so the page's reads of the
 * list and of Deleted decide what it shows.
 */
function openOfAsk(
  asked: SkillReviewAsked,
  skills: readonly ListedSkill[],
): OpenOverList | null {
  const { skillId, opens } = asked;
  if (opens.kind === "history")
    return { kind: "history", skillId, version: opens.version };
  const skill = skills.find((entry) => entry.skillId === skillId);
  if (skill === undefined) return null;
  if (opens.kind === "skill")
    return skill.inUse === null ? null : { kind: "skill", skillId };
  return skill.waiting.some((change) => change.version === opens.version)
    ? {
        kind: "review",
        skillId,
        version: opens.version,
        fromSkill: false,
        through: null,
      }
    : null;
}

/**
 * The selection went from the page's reads: the list was refused, or once read
 * shows nothing for it. A skill asked for on its History may be under Deleted
 * instead, so that waits for Deleted to be read again too (`deletedRead`).
 */
export function goneFromLists(
  open: OpenOverList | null,
  list: SkillList | null | undefined,
  shown: ShownOverList | null,
  deletedRead: boolean,
): boolean {
  if (open === null || open.kind === "gone" || list === undefined) return false;
  return (
    list === null ||
    (shown === null && (open.kind !== "history" || deletedRead))
  );
}

/**
 * What closing `open` leaves: the skill a review was opened from, unless a
 * decision took its copy away, and otherwise the page.
 */
export function openOnceClosed(
  open: OpenOverList | null,
  skills: readonly ListedSkill[],
): OpenOverList | null {
  if (open?.kind !== "review" || !open.fromSkill) return null;
  const { skillId } = open;
  const skill = skills.find((entry) => entry.skillId === skillId);
  return skill === undefined || skill.inUse === null
    ? null
    : { kind: "skill", skillId };
}

/** What a write on the open selection is keyed by. */
export function selectedWriteId(
  open: OpenOverList | null,
  environmentId: string,
): string | null {
  if (open === null || open.kind === "gone") return null;
  return open.kind === "traycer-skill"
    ? traycerSkillWriteId(environmentId, open.name)
    : open.skillId;
}
