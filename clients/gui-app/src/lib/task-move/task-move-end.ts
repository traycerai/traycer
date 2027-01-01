import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { computerNameFromLabel } from "@/lib/host/host-name";
import type { MoveFacts, MoveTree } from "./task-move-facts";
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
  readonly move: TaskMove;
  readonly waiting: boolean | null;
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
  return surroundings.offlineHostIds.has(id) ? true : null;
}

export interface MovedBots {
  readonly bots: readonly MoveTree[];
  readonly chatIds: ReadonlySet<string>;
  readonly complete: boolean;
}

// The server names individual chats, including workers. Count the roots it
// actually moved, matching by owner too when the server supplies one.
export function movedTrees(move: TaskMove, facts: MoveFacts): MovedBots {
  const chats = new Map(move.chats.map((c) => [c.chatId, c]));
  const chatIds = new Set<string>();
  const seen = new Set<string>();
  for (const { members } of facts.trees) {
    for (const { chatId, ownerUserId } of members) {
      const chat = chats.get(chatId);
      if (!chat) continue;
      if (chat.fromOwnerUserId) {
        if (chat.fromOwnerUserId === ownerUserId) chatIds.add(chatId);
      } else if (seen.has(chatId)) chatIds.delete(chatId);
      else chatIds.add(chatId);
      seen.add(chatId);
    }
  }
  const bots = facts.trees.filter(({ root }) => {
    const owner = chats.get(root.chatId)?.fromOwnerUserId;
    return chatIds.has(root.chatId) && (!owner || owner === root.ownerUserId);
  });
  return { bots, chatIds, complete: chatIds.size === move.chats.length };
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
