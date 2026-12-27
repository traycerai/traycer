import {
  skillIsCustomized,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import { REVIEW_DIFF_HEADINGS } from "./skill-dialog-words";

function changeReviewHeadings(
  source: string | null,
  customized: boolean,
  sourceChanges: boolean,
): { readonly before: string; readonly after: string } {
  if (source === null) return REVIEW_DIFF_HEADINGS;
  if (!customized) return { before: "Now", after: source };
  if (sourceChanges) return { before: "Before", after: "Now" };
  return { before: "Yours", after: source };
}

/** What stands over the two sides of one of several changes, which is named by who made it. */
export function competingHeadings(
  skill: ListedSkill,
  change: WaitingChange,
): { readonly before: string; readonly after: string } {
  return {
    before: skillIsCustomized(skill) ? "Yours" : "Now",
    after: authorName(change.by),
  };
}

/** The two versions a review sets side by side for `change`, and what stands over each. */
export function changeReviewCompareContext(
  skill: ListedSkill,
  change: WaitingChange,
  sourceChanges: boolean,
): {
  readonly source: string | null;
  /** The repository, when its update would replace edits made here. */
  readonly replacedBy: string | null;
  /** That update can also be compared with the repository's own version before it. */
  readonly canCompareSource: boolean;
  readonly effectiveSourceChanges: boolean;
  readonly beforeVersion: string | null;
  readonly headings: { readonly before: string; readonly after: string };
} {
  const source = sourceUpdateName(change);
  const replacedBy = skillIsCustomized(skill) ? source : null;
  const settledMarker = skill.source?.settled ?? null;
  const canCompareSource = replacedBy !== null && settledMarker !== null;
  const effectiveSourceChanges = canCompareSource && sourceChanges;
  return {
    source,
    replacedBy,
    canCompareSource,
    effectiveSourceChanges,
    beforeVersion: effectiveSourceChanges ? settledMarker : skill.shared,
    headings: changeReviewHeadings(
      source,
      replacedBy !== null,
      effectiveSourceChanges,
    ),
  };
}
