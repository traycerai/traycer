import type { SkillBulkSettleInput } from "@/hooks/skill-store/use-skill-store-writes";
import {
  isNewSkill,
  modeOnceAccepted,
  skillIsCustomized,
  type NewSkillsMode,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { sourceUpdateName } from "@/lib/skill-store/skill-store-words";
import type { WaitingRow } from "./skill-list-model";

export type BulkConfirmKind = "accept" | "decline";

export interface BulkConfirmState {
  readonly kind: BulkConfirmKind;
  /** Frozen while a bulk mutation + reread is in flight so the dialog cannot morph mid-reread. */
  readonly snapshotRows: readonly WaitingRow[];
}

export function rowWaitingSignature(row: WaitingRow): string {
  return `${row.skill.shared ?? ""}:${row.changes.map((change) => change.version).join(",")}`;
}

export function confirmRowsSignature(rows: readonly WaitingRow[]): string {
  return rows
    .map((row) => `${row.skill.skillId}:${rowWaitingSignature(row)}`)
    .join("\0");
}

/**
 * The changes that count already where they were made and wait only for the
 * other places. A move waits whole, and a repository's update is only filed.
 */
export function countingAlready({
  skill,
  changes,
}: Pick<WaitingRow, "skill" | "changes">): readonly WaitingChange[] {
  return skill.mode === "self_evolving"
    ? changes.filter(
        (change) =>
          sourceUpdateName(change) === null &&
          (isNewSkill(skill) || change.gone || change.changes.text),
      )
    : [];
}

export function confirmWarranted(
  kind: BulkConfirmKind,
  rows: readonly WaitingRow[],
): boolean {
  if (rows.length === 0) return false;
  const parts = partitionWaitingRows(rows);
  return kind === "accept"
    ? parts.competing.length > 0 || parts.customizedUpdates.length > 0
    : parts.competing.length > 0 ||
        rows.some((row) => countingAlready(row).length > 0);
}

export function pruneSelected(
  selected: ReadonlyMap<string, string>,
  selectableRows: readonly WaitingRow[],
): ReadonlyMap<string, string> {
  const current = new Map(
    selectableRows.map((row) => [row.skill.skillId, rowWaitingSignature(row)]),
  );
  const next = new Map(
    [...selected].filter(([id, signature]) => current.get(id) === signature),
  );
  return next.size === selected.size ? selected : next;
}

/** An update from the repository `source` that would replace edits made here. */
export interface CustomizedUpdate {
  readonly row: WaitingRow;
  readonly source: string;
}

export interface PartitionedRows {
  readonly competing: readonly WaitingRow[];
  readonly customizedUpdates: readonly CustomizedUpdate[];
  readonly straightforward: readonly WaitingRow[];
  readonly unambiguous: readonly WaitingRow[];
}

export function partitionWaitingRows(
  rows: readonly WaitingRow[],
): PartitionedRows {
  const competing: WaitingRow[] = [];
  const customizedUpdates: CustomizedUpdate[] = [];
  const straightforward: WaitingRow[] = [];
  const unambiguous: WaitingRow[] = [];
  for (const row of rows) {
    if (row.changes.length > 1) {
      competing.push(row);
      continue;
    }
    unambiguous.push(row);
    const source = sourceUpdateName(row.changes[0]);
    if (source !== null && skillIsCustomized(row.skill)) {
      customizedUpdates.push({ row, source });
    } else {
      straightforward.push(row);
    }
  }
  return { competing, customizedUpdates, straightforward, unambiguous };
}

export function acceptTargetsFor(
  rows: readonly WaitingRow[],
  newSkillsMode: NewSkillsMode,
): SkillBulkSettleInput {
  return {
    choice: "accept",
    targets: rows.map((row) => ({
      skill: row.skill,
      change: row.changes[0],
      mode: isNewSkill(row.skill)
        ? modeOnceAccepted(row.skill, newSkillsMode)
        : null,
    })),
  };
}

export function declineTargetsFor(
  rows: readonly WaitingRow[],
): SkillBulkSettleInput {
  return {
    choice: "decline",
    skills: rows.map((row) => row.skill),
  };
}
