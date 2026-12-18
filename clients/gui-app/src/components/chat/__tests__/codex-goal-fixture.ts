import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";

/** A Codex chat's goal as `chat.subscribe@1.65` carries it, over `patch`. */
export function codexGoal(patch: Partial<CodexGoal>): CodexGoal {
  return {
    objective: "Ship the release notes",
    status: "active",
    tokenBudget: null,
    tokensUsed: 1_200,
    timeUsedSeconds: 90,
    updatedAt: 1_766_000_000,
    ...patch,
  };
}
