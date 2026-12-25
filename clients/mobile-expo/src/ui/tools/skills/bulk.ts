import { CUSTOMIZED } from "@/components/settings/skill-store/skill-dialog-words";
import type { WaitingRow } from "@/components/settings/skill-store/skill-list-model";
import type { SkillBulkSettleInput } from "@/hooks/skill-store/use-skill-store-writes";
import {
  isNewSkill,
  modeOnceAccepted,
  skillIsCustomized,
  skillName,
  type NewSkillsMode,
} from "@/lib/skill-store/skill-store-answers";
import {
  competingChangePhrase,
  formatNaturalList,
  possessive,
  sourceUpdateName,
  waitingSkillSummary,
} from "@/lib/skill-store/skill-store-words";

export type Choice = SkillBulkSettleInput["choice"];

/** What a bulk decision asks before it is sent. */
export interface BulkQuestion {
  readonly title: string;
  readonly message: string;
  /** Null where nothing picked can be accepted as it is. */
  readonly action: string | null;
  readonly targets: readonly WaitingRow[];
}

/** Changes with what waits on the skill, so a row picked before is not picked after. */
export function waitingSignature({ skill, changes }: WaitingRow): string {
  return `${skill.shared ?? ""}:${changes.map(({ version }) => version).join(",")}`;
}

/** The repository whose update would replace edits made here. */
function replacedBy({ skill, changes }: WaitingRow): string | null {
  return changes.length === 1 && skillIsCustomized(skill)
    ? sourceUpdateName(changes[0])
    : null;
}

function competingLine(choice: Choice, { skill, changes }: WaitingRow): string {
  const name = skillName(skill);
  if (changes.length > 2)
    return choice === "accept"
      ? `${name}: ${changes.length} competing changes are waiting on this skill. Choose one before settling.`
      : `${name}: Declining drops all ${changes.length} waiting changes on this skill.`;
  const both = changes
    .map((change) => competingChangePhrase(skill, change))
    .join(" and ");
  return choice === "accept"
    ? `${name}: Both ${both} are waiting. Choose one before settling.`
    : `${name}: Declining drops both ${both}.`;
}

function summary(lead: string, rows: readonly WaitingRow[]): string | null {
  return rows.length === 0
    ? null
    : `${lead} ${formatNaturalList(
        rows.map(({ skill, changes }) => waitingSkillSummary(skill, changes)),
      )}.`;
}

function acceptAction(
  rows: readonly WaitingRow[],
  single: readonly WaitingRow[],
  replaces: boolean,
): string | null {
  if (single.length === 0) return null;
  const skipped = rows.length - single.length;
  if (skipped > 0)
    return `${replaces ? "Replace & accept" : "Accept"} ${single.length}, skip ${skipped}`;
  return rows.length === 1
    ? "Replace & accept"
    : `Replace & accept all ${rows.length}`;
}

function acceptTitle(count: number, competing: boolean): string {
  if (competing) return "Accept selected changes?";
  return count === 1
    ? "Accept 1 selected change?"
    : `Accept ${count} selected changes?`;
}

/**
 * What to ask before `rows` are settled at once, or null where the decision
 * drops no other change and replaces nobody's edits.
 */
export function bulkQuestion(
  choice: Choice,
  rows: readonly WaitingRow[],
  personal: boolean,
): BulkQuestion | null {
  const competing = rows.filter(({ changes }) => changes.length > 1);
  const single = rows.filter(({ changes }) => changes.length === 1);
  const said = (lines: readonly (string | null)[]) =>
    lines.filter((line) => line !== null).join("\n\n");
  const dropped = competing.map((row) => competingLine(choice, row));
  if (choice === "decline") {
    if (competing.length === 0) return null;
    const count = rows.flatMap(({ changes }) => changes).length;
    return {
      title: "Decline selected changes?",
      message: said([...dropped, summary("Also declining:", single)]),
      action: count === 2 ? "Decline both" : `Decline all ${count}`,
      targets: rows,
    };
  }
  const replaced = single.flatMap((row) => {
    const source = replacedBy(row);
    return source === null ? [] : [{ row, source }];
  });
  if (competing.length === 0 && replaced.length === 0) return null;
  return {
    title: acceptTitle(rows.length, competing.length > 0),
    message: said([
      ...dropped,
      ...replaced.map(
        ({ row, source }) =>
          `${skillName(row.skill)} (${CUSTOMIZED}): Accepting replaces ${personal ? "your" : "your team's"} edits with ${possessive(source)} version.`,
      ),
      competing.length > 0
        ? summary("Ready to accept now:", single)
        : summary(
            "Also accepting:",
            single.filter((row) => replacedBy(row) === null),
          ),
    ]),
    action: acceptAction(rows, single, replaced.length > 0),
    targets: single,
  };
}

export function bulkSettlement(
  choice: Choice,
  rows: readonly WaitingRow[],
  newSkillsMode: NewSkillsMode,
): SkillBulkSettleInput {
  return choice === "decline"
    ? { choice, skills: rows.map(({ skill }) => skill) }
    : {
        choice,
        targets: rows.map(({ skill, changes }) => ({
          skill,
          change: changes[0],
          mode: isNewSkill(skill)
            ? modeOnceAccepted(skill, newSkillsMode)
            : null,
        })),
      };
}
