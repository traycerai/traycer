import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  useTaskMoveQuery,
  type TaskMoveRead,
} from "@/hooks/task-move/use-task-move-calls";
import { useHostClient } from "@/lib/host";
import { taskMoveRefusalSentence } from "@/lib/task-move/task-move-overview";
import { taskMoveEndedLine } from "@/lib/task-move/task-move-progress";
import type { TaskMoveAcceptTarget } from "@/stores/task-move/task-move-dialog-store";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";

/**
 * The request as the server holds it, and what its view names: the team
 * that asks (`null` until both the request and the team's name are read),
 * the person's own environment, the agents that change owner.
 */
export function useAcceptedRequest(target: TaskMoveAcceptTarget): {
  readonly open: boolean;
  readonly closedLine: string | null;
  readonly teamName: string | null;
  readonly personalEnvironmentId: string | null;
  readonly agentCount: number | null;
} {
  const viewerId = useCloudChatViewerId();
  const read = useTaskMoveQuery(target.taskId, true);
  const environments = useEnvironmentListQuery(true).data?.environments ?? [];
  const client = useHostClient();
  const chats = useCloudChatList({
    client,
    taskId: target.taskId,
    enabled: true,
  }).data?.chats;
  const move = requestMoveOf(read.data, target.moveId);
  const fromId = move?.from.kind === "team" ? move.from.environmentId : null;
  const team = environments.find(
    (environment) => environment.environmentId === fromId,
  );
  const closedLine = acceptClosedLine(read.data, move, viewerId, {
    failed: read.isError,
    teamName: team?.label ?? "The team",
  });
  const personal = environments.find(
    (environment) => environment.kind === "personal",
  );
  return {
    open: move?.state === "requested" && closedLine === null,
    closedLine,
    teamName: team?.label ?? null,
    personalEnvironmentId: personal?.environmentId ?? null,
    // Its own chats are the person's already and stay where they run.
    agentCount: chats?.filter((chat) => !chat.isOwnedByViewer).length ?? null,
  };
}

/** The request's move as the task's newest move answers it, or `null`. */
function requestMoveOf(
  read: TaskMoveRead | undefined,
  moveId: string,
): TaskMove | null {
  if (read?.kind !== "move") return null;
  return read.move?.moveId === moveId ? read.move : null;
}

/**
 * Why the request cannot be answered here, or `null` while it waits for this
 * viewer. A request read after it ended says how it ended.
 */
function acceptClosedLine(
  read: TaskMoveRead | undefined,
  move: TaskMove | null,
  viewerId: string,
  context: { readonly failed: boolean; readonly teamName: string },
): string | null {
  if (context.failed) {
    return "This request couldn't be read. Try again in a moment.";
  }
  if (read === undefined) return null;
  if (read.kind === "refused") return taskMoveRefusalSentence(read.code, "");
  if (move === null) return "This request is no longer open.";
  if (move.state === "cancelled" && move.endReason === "cancelled") {
    return `${context.teamName} cancelled the request.`;
  }
  if (move.state === "cancelled") return taskMoveEndedLine(move, "You");
  if (move.state !== "requested") return "This request was already answered.";
  if (move.to.kind !== "personal" || move.to.userId !== viewerId) {
    return taskMoveRefusalSentence("NOT_RECIPIENT", "");
  }
  return null;
}
