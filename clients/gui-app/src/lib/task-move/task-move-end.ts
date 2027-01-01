import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { computerNameFromLabel } from "@/lib/host/host-name";
import type { MoveFacts } from "./task-move-facts";
import { isTargetAsleepOrOffline } from "./task-move-facts";
import type { TaskMoveSurroundings } from "./task-move-progress";

export interface ReviewedMove {
  readonly viewerId: string;
  readonly taskId: string;
  readonly moveId: string;
  readonly facts: MoveFacts;
  readonly taskTitle: string;
}

export interface MoveResult {
  readonly viewerId: string;
  readonly moveId: string;
  readonly line: string;
  readonly review: ReviewedMove | null;
  readonly offlineSource: string | null;
}

export function moveResultLine(
  move: TaskMove,
  destination: string,
): string | null {
  if (move.state === "done" && move.endReason === "moved")
    return `Moved to ${destination}`;
  if (move.state === "cancelled" && move.endReason === "auto-cancelled")
    return "The move didn’t finish";
  return null;
}

export function endComputer(move: TaskMove, facts: MoveFacts) {
  return facts.targetOptions.find((t) => t.hostId === move.targetHostId);
}

export function waitingForTarget(
  move: TaskMove,
  facts: MoveFacts,
  surroundings: Pick<TaskMoveSurroundings, "offlineHostIds"> & {
    readonly onlineHostIds: ReadonlySet<string>;
  },
) {
  const id = move.targetHostId;
  if (
    !id ||
    move.state !== "done" ||
    !move.chats.length ||
    surroundings.onlineHostIds.has(id)
  )
    return false;
  const target = endComputer(move, facts);
  return (
    surroundings.offlineHostIds.has(id) ||
    (!!target && isTargetAsleepOrOffline(target))
  );
}

// The server names individual chats, including workers. Count the roots it
// actually moved, matching by owner too when the server supplies one.
export function movedTrees(move: TaskMove, facts: MoveFacts) {
  const roots = new Map<string, number>();
  for (const { root } of facts.trees)
    roots.set(root.chatId, (roots.get(root.chatId) ?? 0) + 1);
  const chats = new Map(move.chats.map((c) => [c.chatId, c]));
  return facts.trees.filter(({ root }) => {
    const chat = chats.get(root.chatId);
    return (
      chat &&
      (chat.fromOwnerUserId
        ? chat.fromOwnerUserId === root.ownerUserId
        : roots.get(root.chatId) === 1)
    );
  });
}

export function destinationComputer(
  move: TaskMove,
  facts: MoveFacts,
  label: string | undefined,
) {
  const id = move.targetHostId;
  if (!id) return null;
  const target = endComputer(move, facts);
  return computerNameFromLabel(label ?? target?.label ?? null, id);
}

export function reviewedTeam(move: TaskMove, facts: MoveFacts) {
  const plan = facts.draftPlan?.to;
  if (
    move.to.kind !== "team" ||
    plan?.kind !== "team" ||
    plan.environmentId !== move.to.environmentId
  )
    return null;
  return facts.teamName.trim() && facts.teamName !== plan.environmentId
    ? facts.teamName
    : null;
}
