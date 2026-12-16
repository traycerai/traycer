import type {
  ListedSkill,
  DeletedSkill,
  SkillList,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";

/**
 * What is open over the list. Only which: the entry is looked up in the list
 * each time it is read. `gone`: it left the list without the person acting
 * on it, which the page says once.
 */
export type OpenOverList =
  | {
      readonly kind: "built-in";
      readonly name: string;
      readonly fallbackReview?: ReviewSelection;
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
  | ReviewSelection
  | { readonly kind: "gone" };

type ReviewSelection = {
  readonly kind: "review";
  readonly skillId: string;
  readonly version: string;
};

export type ShownOverList =
  | { readonly kind: "following"; readonly name: string }
  | { readonly kind: "skill"; readonly skill: SkillWithCopy }
  | {
      readonly kind: "review";
      readonly skill: ListedSkill;
      readonly change: WaitingChange;
    };

export function shownOverList(
  open: OpenOverList | null,
  skills: readonly ListedSkill[],
): ShownOverList | null {
  if (
    open === null ||
    open.kind === "gone" ||
    open.kind === "built-in" ||
    open.kind === "built-in-waiting"
  )
    return null;
  const skill = skills.find((entry) => entry.skillId === open.skillId);
  if (skill === undefined) return null;
  if (open.kind === "skill") {
    if (skill.inUse !== null) return { kind: "skill", skill };
    return skill.builtIn === null
      ? null
      : { kind: "following", name: skill.builtIn.name };
  }
  const change = skill.waiting.find((entry) => entry.version === open.version);
  return change === undefined ? null : { kind: "review", skill, change };
}

/** A confirmed review is valid over the displayed read that preceded it. */
export interface ConfirmedReview {
  readonly skill: ListedSkill;
  readonly over: readonly ListedSkill[];
  readonly updateCount: number;
}

export function shownWithConfirmed(
  open: OpenOverList | null,
  skills: readonly ListedSkill[],
  updateCount: number,
  confirmed: ConfirmedReview | null,
): ShownOverList | null {
  return (
    shownOverList(open, skills) ??
    (open?.kind === "review" &&
    confirmed?.over === skills &&
    confirmed.updateCount === updateCount
      ? shownOverList(open, [confirmed.skill])
      : null)
  );
}

export function followingName(shown: ShownOverList | null): string | null {
  return shown?.kind === "following" ? shown.name : null;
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
  const skill = list.skills.find(
    (entry) => entry.builtIn?.name === open.name && entry.inUse !== null,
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
