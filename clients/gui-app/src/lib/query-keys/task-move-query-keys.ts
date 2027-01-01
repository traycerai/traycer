import type { TaskMovePlan } from "@traycer/protocol/host/epic/task-move-cloud";

/** Every task move read is the viewer's: an account switch never serves another's. */
export const taskMoveQueryKeys = {
  moves: () => ["task-move", "move"] as const,
  move: (viewerId: string, taskId: string) =>
    ["task-move", "move", viewerId, taskId] as const,
  previews: () => ["task-move", "preview"] as const,
  preview: (viewerId: string, taskId: string, plan: TaskMovePlan | null) =>
    ["task-move", "preview", viewerId, taskId, plan] as const,
  sourceFactsAll: () => ["task-move", "source-facts"] as const,
  sourceFacts: (viewerId: string, hostId: string, taskId: string) =>
    ["task-move", "source-facts", viewerId, hostId, taskId] as const,
  targetAccounts: (viewerId: string, hostId: string) =>
    ["task-move", "target-accounts", viewerId, hostId] as const,
};

export const taskMoveMutationKeys = {
  send: () => ["task-move", "send"] as const,
  request: (signIn: string | null, taskId: string) =>
    ["task-move", "send", "request", signIn, taskId] as const,
};
