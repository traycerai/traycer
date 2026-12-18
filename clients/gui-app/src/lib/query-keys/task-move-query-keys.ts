import type { TaskMovePlan } from "@traycer/protocol/host/epic/task-move-cloud";

/** Every task move read is the viewer's: an account switch never serves another's. */
export const taskMoveQueryKeys = {
  all: () => ["task-move"] as const,
  moves: () => ["task-move", "move"] as const,
  move: (viewerId: string, taskId: string) =>
    ["task-move", "move", viewerId, taskId] as const,
  previews: () => ["task-move", "preview"] as const,
  preview: (viewerId: string, taskId: string, plan: TaskMovePlan | null) =>
    ["task-move", "preview", viewerId, taskId, plan] as const,
  sourceFacts: (viewerId: string, hostId: string, taskId: string) =>
    ["task-move", "source-facts", viewerId, hostId, taskId] as const,
  targetAccounts: (viewerId: string, hostId: string) =>
    ["task-move", "target-accounts", viewerId, hostId] as const,
  targetClones: (viewerId: string, hostId: string, repos: string) =>
    ["task-move", "target-clones", viewerId, hostId, repos] as const,
};

export const taskMoveMutationKeys = {
  send: () => ["task-move", "send"] as const,
};
