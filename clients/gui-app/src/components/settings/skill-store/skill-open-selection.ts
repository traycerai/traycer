import type {
  ListedSkill,
  DeletedSkill,
  SkillList,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillReviewAsked } from "@/stores/tabs/settings-open-intent-store";
import {
  standsInForAppFolder,
  waitingOrder,
  type DeletedRow,
  type WaitingLine,
} from "./skill-list-model";

/**
 * What is open over the list. Only which: the entry is looked up in the list
 * each time it is read. `history`: a skill opened on its History at a
 * version, as a chat's card asks, also once it is under Deleted. `gone`: it
 * left the list without the person acting on it, which the page says once.
 */
export type OpenOverList =
  | {
      readonly kind: "built-in";
      readonly name: string;
      readonly fallbackReview?: ReviewSelection;
      /** The version a chat's card asked History to open at. */
      readonly historyAt?: string;
      /**
       * The owner's copy a restore from this built-in's History made a change
       * of its own: the detail turns to it, on History at `historyAt`, once
       * the list holds it so ({@link resolveChangedSelection}).
       */
      readonly restoredCopy?: string;
    }
  | {
      readonly kind: "built-in-waiting";
      readonly skillId: string;
      readonly version: string;
    }
  | {
      readonly kind: "built-in-waiting-review";
      readonly skillId: string;
      readonly version: string;
    }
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
};

/** `historyAt`: the version History opens at, null where it was not asked for. */
export type ShownOverList =
  | {
      readonly kind: "following";
      readonly name: string;
      readonly historyAt: string | null;
    }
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
  deleted: readonly DeletedRow[] | undefined,
): ShownOverList | null {
  if (
    open === null ||
    open.kind === "gone" ||
    open.kind === "built-in" ||
    open.kind === "built-in-waiting"
  )
    return null;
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

/** A listed skill opens its copy in use, or a built-in with none as Traycer's. */
function skillShown(
  skill: ListedSkill,
  historyAt: string | null,
): ShownOverList | null {
  if (skill.inUse !== null) return { kind: "skill", skill, historyAt };
  return skill.builtIn === null
    ? null
    : { kind: "following", name: skill.builtIn.name, historyAt };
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

/**
 * Where `review` stands among `lines`, found by Needs approval's order rather
 * than by looking it up, so a change that has just left the list still has
 * its place: the change after it is the one that takes that place. Null when
 * no other change waits.
 */
export function reviewSteps(
  review: Pick<WaitingLine, "skill" | "change">,
  lines: readonly WaitingLine[],
): ReviewSteps | null {
  // Needs approval renders one row per skill; competing changes on the same
  // skill switch via tabs inside the dialog rather than the stepper.
  const bySkill = new Map<string, WaitingLine>();
  for (const line of lines) {
    const existing = bySkill.get(line.skill.skillId);
    if (existing === undefined || waitingOrder(line, existing) < 0) {
      bySkill.set(line.skill.skillId, line);
    }
  }
  let current: Pick<WaitingLine, "skill" | "change"> =
    bySkill.get(review.skill.skillId) ?? review;
  if (!bySkill.has(review.skill.skillId)) {
    for (const change of review.skill.waiting) {
      const candidate = { skill: review.skill, change };
      if (waitingOrder(candidate, current) < 0) current = candidate;
    }
  }
  const others = [...bySkill.values()].filter(
    (line) => line.skill.skillId !== review.skill.skillId,
  );
  const before = others
    .filter((line) => waitingOrder(line, current) < 0)
    .sort(waitingOrder);
  const after = others
    .filter((line) => waitingOrder(line, current) > 0)
    .sort(waitingOrder);
  if (before.length + after.length === 0) return null;
  return {
    position: before.length + 1,
    count: before.length + 1 + after.length,
    previous: reviewOfLine(before.at(-1)),
    next: reviewOfLine(after.at(0)),
  };
}

export function isListed(
  review: Pick<WaitingLine, "skill" | "change">,
  lines: readonly WaitingLine[],
): boolean {
  return lines.some((line) => waitingOrder(line, review) === 0);
}

function reviewOfLine(line: WaitingLine | undefined): ReviewSelection | null {
  return line === undefined
    ? null
    : {
        kind: "review",
        skillId: line.skill.skillId,
        version: line.change.version,
      };
}

/** What an ask opens once the list, read again, confirms it. */
export type ConfirmedAsk =
  | { readonly kind: "skill"; readonly skill: ListedSkill }
  | {
      readonly kind: "review";
      readonly skill: ListedSkill;
      readonly version: string;
    }
  | Extract<OpenOverList, { readonly kind: "history" }>;

/**
 * What the bell's or a chat card's ask opens over `skills`, the list read
 * again, or null when that list no longer holds it: the skill while listed,
 * and a review while its change still waits, for an admin or a member, who
 * sees it without Accept or Decline. History is asked of a skill the list
 * may no longer hold, one removed since, so the page's reads of the list and
 * of Deleted decide what it shows.
 */
export function confirmedAsk(
  asked: SkillReviewAsked,
  skills: readonly ListedSkill[],
): ConfirmedAsk | null {
  const { skillId, opens } = asked;
  if (opens.kind === "history")
    return { kind: "history", skillId, version: opens.version };
  const skill = skills.find((entry) => entry.skillId === skillId);
  if (skill === undefined) return null;
  if (opens.kind === "skill") return { kind: "skill", skill };
  return skill.waiting.some((change) => change.version === opens.version)
    ? { kind: "review", skill, version: opens.version }
    : null;
}

/** A confirmed review is valid over the displayed read that preceded it. */
export interface ConfirmedReview {
  readonly skill: ListedSkill;
  readonly over: readonly ListedSkill[];
  readonly updateCount: number;
}

/** The review asked for, from the confirmed read, while the displayed list is still the one before it. */
export function shownFromConfirmed(
  open: OpenOverList | null,
  skills: readonly ListedSkill[],
  updateCount: number,
  confirmed: ConfirmedReview | null,
): ShownOverList | null {
  return open?.kind === "review" &&
    confirmed?.over === skills &&
    confirmed.updateCount === updateCount
    ? shownOverList(open, [confirmed.skill], undefined)
    : null;
}

export function followingName(shown: ShownOverList | null): string | null {
  return shown?.kind === "following" ? shown.name : null;
}

/** The History version a following built-in was asked for at, carried into its open state. */
export function followingAt(shown: ShownOverList | null): string | null {
  return shown?.kind === "following" ? shown.historyAt : null;
}

/**
 * The selection closes when the list is refused, or when Deleted is refused
 * under a built-in's detail: its actions are off, and the tab's Retry must
 * not sit under it.
 */
export function closedByRefusal(
  open: OpenOverList | null,
  list: SkillList | null | undefined,
  shown: ShownOverList | null,
  deletedRefused: boolean,
): boolean {
  if (open === null) return false;
  return (
    list === null ||
    (deletedRefused && shown?.kind === "skill" && shown.skill.builtIn !== null)
  );
}

/**
 * The selection went from the page's reads without the person acting: the
 * list, once read, shows nothing for it. A skill asked for on its History
 * may be under Deleted instead, so that waits for Deleted to be read again
 * too (`deletedRead`).
 */
export function goneFromLists(
  open: OpenOverList | null,
  list: SkillList | null | undefined,
  shown: ShownOverList | null,
  deletedRead: boolean,
): boolean {
  return (
    list !== undefined &&
    list !== null &&
    selectedSkillId(open) !== null &&
    shown === null &&
    (open?.kind !== "history" || deletedRead)
  );
}

export function selectedSkillId(open: OpenOverList | null): string | null {
  return open === null ||
    open.kind === "gone" ||
    open.kind === "built-in" ||
    open.kind === "built-in-waiting"
    ? null
    : open.skillId;
}

/** Wait for Deleted's answer before deciding whether the waiting built-in is removed. */
export function resolveWaitingSelection(
  open: OpenOverList | null,
  list: SkillList | null | undefined,
  deleted: readonly DeletedSkill[] | undefined,
): OpenOverList | null {
  if (
    open?.kind !== "built-in-waiting" ||
    list === null ||
    list === undefined ||
    deleted === undefined
  )
    return null;
  const skill = list.skills.find((entry) => entry.skillId === open.skillId);
  if (
    skill === undefined ||
    skill.builtIn === null ||
    skill.waiting.length === 0
  )
    return { kind: "gone" };
  const review: ReviewSelection = {
    kind: "review",
    skillId: skill.skillId,
    version: open.version,
  };
  if (deleted.some((entry) => entry.skillId === skill.skillId)) return review;
  return {
    kind: "built-in",
    name: skill.builtIn.name,
    fallbackReview: review,
  };
}

/** A following detail becomes store-backed when its in-use copy changes. */
export function resolveChangedSelection(
  open: OpenOverList | null,
  list: SkillList | null | undefined,
): OpenOverList | null {
  if (open?.kind !== "built-in" || list === null || list === undefined)
    return null;
  const restored = list.skills.find(
    (entry) => entry.skillId === open.restoredCopy && entry.inUse !== null,
  );
  if (restored !== undefined)
    return open.historyAt === undefined
      ? { kind: "skill", skillId: restored.skillId }
      : { kind: "history", skillId: restored.skillId, version: open.historyAt };
  // A changed copy on some tasks or bots leaves Traycer's own for the rest,
  // so the detail stays on it unless the person restored that change here;
  // only a copy that stands in everywhere takes over by itself.
  const skill = list.skills.find(
    (entry) =>
      entry.builtIn?.name === open.name &&
      entry.inUse !== null &&
      standsInForAppFolder(entry),
  );
  return skill === undefined ? null : { kind: "skill", skillId: skill.skillId };
}

/**
 * A comparison opened from `built-in-waiting` while Deleted had no current
 * answer returns to `built-in-waiting` on an access refusal, or settles to a
 * regular review once Deleted is current.
 */
export function resolveProvisionalReview(
  open: OpenOverList | null,
  deletedRefused: boolean,
  currentDeleted: readonly DeletedSkill[] | undefined,
): OpenOverList | null {
  if (open?.kind !== "built-in-waiting-review") return null;
  if (deletedRefused)
    return {
      kind: "built-in-waiting",
      skillId: open.skillId,
      version: open.version,
    };
  return currentDeleted === undefined
    ? null
    : { kind: "review", skillId: open.skillId, version: open.version };
}
