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
  | { readonly kind: "built-in"; readonly name: string }
  | { readonly kind: "built-in-waiting"; readonly skillId: string }
  | { readonly kind: "skill"; readonly skillId: string }
  | {
      readonly kind: "review";
      readonly skillId: string;
      readonly version: string;
    }
  | { readonly kind: "gone" };

export type ShownOverList =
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
  if (open.kind === "skill")
    return skill.inUse === null ? null : { kind: "skill", skill };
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
  const waiting = skill?.waiting.at(0);
  if (
    skill?.builtIn === null ||
    skill?.builtIn === undefined ||
    waiting === undefined
  )
    return { kind: "gone" };
  if (deleted.some((entry) => entry.skillId === skill.skillId))
    return { kind: "review", skillId: skill.skillId, version: waiting.version };
  return { kind: "built-in", name: skill.builtIn.name };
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

/** Hold a stored built-in selection while its following row is resolved. */
export function followingSelection(
  open: OpenOverList | null,
  list: SkillList | null | undefined,
): ListedSkill | null {
  if (open?.kind !== "skill" || list === null || list === undefined)
    return null;
  const skill = list.skills.find((entry) => entry.skillId === open.skillId);
  return skill !== undefined && skill.builtIn !== null && skill.inUse === null
    ? skill
    : null;
}
