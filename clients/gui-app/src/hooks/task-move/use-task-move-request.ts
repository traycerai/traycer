import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import {
  useTaskMoveQuery,
  type TaskMoveRead,
} from "@/hooks/task-move/use-task-move-calls";
import { useHostClient } from "@/lib/host";
import { taskMoveRequestRefusalSentence } from "@/lib/task-move/task-move-overview";
import {
  readGaveUp,
  taskMoveEndedLine,
} from "@/lib/task-move/task-move-progress";
import type { TaskMoveAcceptTarget } from "@/stores/task-move/task-move-dialog-store";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";

/**
 * The request as the server holds it, and what its view names: the team
 * that asks (`null` until both the request and the team's name are read),
 * the person's own environment, the agents that change owner.
 */
export function useAcceptedRequest(target: TaskMoveAcceptTarget): {
  readonly open: boolean;
  /** The request's move already runs, or ran, to this viewer: they started it. */
  readonly startedByViewer: boolean;
  readonly closedLine: string | null;
  readonly teamName: string | null;
  readonly personalEnvironmentId: string | null;
  readonly agentCount: number | null;
  /** The Admin who asked, by name; `null` until a name is known. */
  readonly askedBy: string | null;
  /** When the request lapses; `null` once the move is not a request. */
  readonly expiresAt: number | null;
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
  // The member asked sits in the team that asks, so its list names the Admin.
  const members = useEnvironmentMembersList(fromId, fromId !== null).members;
  const startedByViewer = startedBy(move, viewerId);
  const closedLine = acceptClosedLine(read.data, move, viewerId, {
    // A poll that failed after a read keeps the last answer.
    failed: readGaveUp(read),
    teamName: team?.label ?? null,
  });
  const personal = environments.find(
    (environment) => environment.kind === "personal",
  );
  return {
    open: move?.state === "requested" && closedLine === null,
    startedByViewer,
    closedLine,
    teamName: team?.label ?? null,
    personalEnvironmentId: personal?.environmentId ?? null,
    // Its own chats are the person's already and stay where they run.
    agentCount: chats?.filter((chat) => !chat.isOwnedByViewer).length ?? null,
    ...askedOf(move, members),
  };
}

/** Who asked, by display name only, and when the request lapses. */
function askedOf(
  move: TaskMove | null,
  members: ReadonlyArray<{
    readonly userId: string;
    readonly displayName: string | null;
  }>,
): { readonly askedBy: string | null; readonly expiresAt: number | null } {
  if (move === null) return { askedBy: null, expiresAt: null };
  const asker = members.find(
    (member) => member.userId === move.requestedByUserId,
  );
  const name = asker?.displayName ?? "";
  return {
    askedBy: name.length > 0 ? name : null,
    expiresAt: move.expiresAt,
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

/** A move to `viewerId` that left `requested` by their own accept. */
function startedBy(move: TaskMove | null, viewerId: string): boolean {
  return (
    move !== null &&
    move.to.kind === "personal" &&
    move.to.userId === viewerId &&
    (move.state === "preparing" ||
      move.state === "committed" ||
      move.state === "done")
  );
}

/**
 * Why the request cannot be answered here, or `null` while it waits for this
 * viewer. A request read after it ended says how it ended.
 */
function acceptClosedLine(
  read: TaskMoveRead | undefined,
  move: TaskMove | null,
  viewerId: string,
  context: { readonly failed: boolean; readonly teamName: string | null },
): string | null {
  if (context.failed) {
    return "This request couldn't be read. Try again in a moment.";
  }
  if (read === undefined) return null;
  if (read.kind === "refused") {
    return taskMoveRequestRefusalSentence(
      read.code,
      context.teamName ?? "the team",
    );
  }
  if (move === null) {
    return taskMoveRequestRefusalSentence(
      "MOVE_ENDED",
      context.teamName ?? "the team",
    );
  }
  if (move.state === "cancelled" && move.endReason === "cancelled") {
    return `${context.teamName ?? "The team"} cancelled the request.`;
  }
  if (move.state === "cancelled") return taskMoveEndedLine(move, "You");
  if (startedBy(move, viewerId)) return null;
  if (move.state !== "requested") return "This request was already answered.";
  if (move.to.kind !== "personal" || move.to.userId !== viewerId) {
    return taskMoveRequestRefusalSentence(
      "NOT_RECIPIENT",
      context.teamName ?? "the team",
    );
  }
  return null;
}
