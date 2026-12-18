import type {
  CodexGoal,
  CodexGoalStatus,
} from "@traycer/protocol/host/agent/gui/codex-goal";
import { formatTokens } from "@/components/chat/context-usage";
import { formatClockDuration } from "@/lib/format-duration";
import { collapseToSingleLine } from "@/lib/text/format-single-line";

/** How much of the objective the Goal chip prints before it cuts it short. */
const CHIP_OBJECTIVE_MAX_LENGTH = 32;

/** The one status control a goal offers beside Edit and Clear. */
export type CodexGoalStatusControl = "pause" | "resume" | null;

export const CODEX_GOAL_STATUS_LABEL: Readonly<
  Record<CodexGoalStatus, string>
> = {
  active: "Active",
  paused: "Paused",
  blocked: "Blocked",
  usageLimited: "Usage limit",
  budgetLimited: "Budget limit",
  complete: "Complete",
  unknown: "Unknown",
};

/**
 * Active pauses; every stopped state but `complete` resumes, which is also
 * how a blocked or limited goal is retried. A status this client does not
 * know offers neither.
 */
export function codexGoalStatusControl(
  status: CodexGoalStatus,
): CodexGoalStatusControl {
  switch (status) {
    case "active":
      return "pause";
    case "paused":
    case "blocked":
    case "usageLimited":
    case "budgetLimited":
      return "resume";
    case "complete":
    case "unknown":
      return null;
  }
}

/**
 * The Goal chip's short form: the status and the objective, cut short at a
 * character count with no space left before the ellipsis.
 */
export function codexGoalChipText(goal: CodexGoal): string {
  const objective = collapseToSingleLine(goal.objective);
  const cut =
    objective.length <= CHIP_OBJECTIVE_MAX_LENGTH
      ? objective
      : `${objective.slice(0, CHIP_OBJECTIVE_MAX_LENGTH - 1).trimEnd()}…`;
  return `${CODEX_GOAL_STATUS_LABEL[goal.status]} · ${cut}`;
}

/** `12.3k tokens · 4m 12s`, or `12.3k of 50.0k tokens · 4m 12s` with a budget. */
export function codexGoalUsage(goal: CodexGoal): string {
  const tokens =
    goal.tokenBudget === null
      ? `${formatTokens(goal.tokensUsed)} tokens`
      : `${formatTokens(goal.tokensUsed)} of ${formatTokens(goal.tokenBudget)} tokens`;
  return `${tokens} · ${formatClockDuration(Math.max(0, Math.floor(goal.timeUsedSeconds)))}`;
}
