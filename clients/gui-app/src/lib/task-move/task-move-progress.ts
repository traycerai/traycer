import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  TaskMove,
  TaskMovePlace,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { displayTitle } from "@/lib/display-title";
import { displayPersonName } from "@/lib/identity/person-name";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import { listWords } from "@/lib/task-move/task-move-overview";

/**
 * Pure models for the task-scoped moving progress overlay, hidden bar,
 * pending request bar, and terminal move notices.
 */

/** Why a task's own controls are off while it moves. */
export const TASK_MOVING_REASON = "This task is moving";

/** What a write refused while the task moves says (`TASK_MOVING`). */
export const TASK_MOVING_MESSAGE =
  "This task is moving. You can change it again when the move is done.";

/** Whether the task is frozen by `move`: from start until it ends. */
export function taskMoveFreezes(move: TaskMove | null): boolean {
  if (move === null) return false;
  return (
    move.state === "preparing" ||
    move.state === "committed" ||
    move.state === "rolling_back" ||
    (move.state === "unknown" && move.endReason === null)
  );
}

interface TaskMoveViewer {
  readonly userId: string;
  readonly adminOfEnvironmentIds: ReadonlySet<string>;
}

function canCancelTaskMove(move: TaskMove, viewer: TaskMoveViewer): boolean {
  if (move.state !== "preparing") return false;
  return startedByViewer(move.from, viewer) || acceptedByViewer(move, viewer);
}

function acceptedByViewer(move: TaskMove, viewer: TaskMoveViewer): boolean {
  return move.to.kind === "personal" && move.to.userId === viewer.userId;
}

function canCancelTaskMoveRequest(
  move: TaskMove,
  viewer: TaskMoveViewer,
): boolean {
  return (
    move.state === "requested" &&
    move.from.kind === "team" &&
    startedByViewer(move.from, viewer)
  );
}

function isTaskMoveRecipient(move: TaskMove, viewer: TaskMoveViewer): boolean {
  return move.state === "requested" && acceptedByViewer(move, viewer);
}

function startedByViewer(from: TaskMovePlace, viewer: TaskMoveViewer): boolean {
  if (from.kind === "personal") return from.userId === viewer.userId;
  if (from.kind === "team") {
    return viewer.adminOfEnvironmentIds.has(from.environmentId);
  }
  return false;
}

/** What the app knows of the task's chats, computers, and viewer permissions. */
export interface TaskMoveSurroundings {
  readonly toName: string;
  readonly agentTitles: ReadonlyMap<string, string>;
  readonly agentAppearances: ReadonlyMap<string, ChatAppearance | null>;
  readonly agentHosts: ReadonlyMap<string, string>;
  readonly busyChatIds: ReadonlySet<string>;
  readonly hostLabels: ReadonlyMap<string, string>;
  readonly names: ReadonlyMap<string, string>;
  readonly viewer: TaskMoveViewer;
}

interface TaskMoveAgentRow {
  readonly chatId: string;
  readonly title: string;
  readonly appearance: ChatAppearance | null;
  readonly status: string;
  readonly statusTone: "muted" | "success";
  readonly working: boolean;
  readonly canStop: boolean;
}

export interface TaskMoveMovingModel {
  readonly title: string;
  readonly description: string;
  readonly undoing: boolean;
  readonly moved: number;
  readonly total: number;
  readonly rows: ReadonlyArray<TaskMoveAgentRow>;
  readonly canCancel: boolean;
  readonly finishing: boolean;
}

function taskMoveAgentStatus(
  move: TaskMove,
  chat: TaskMove["chats"][number],
  surroundings: TaskMoveSurroundings,
): Omit<TaskMoveAgentRow, "chatId" | "title" | "appearance"> {
  if (move.state === "rolling_back") {
    const hostId = surroundings.agentHosts.get(chat.chatId);
    const label =
      hostId === undefined ? undefined : surroundings.hostLabels.get(hostId);
    return {
      status: label === undefined ? "Back as it was" : `Back on ${label}`,
      statusTone: "muted",
      working: false,
      canStop: false,
    };
  }
  switch (chat.state) {
    case "pending":
      return surroundings.busyChatIds.has(chat.chatId)
        ? {
            status: "Finishing turn",
            statusTone: "muted",
            working: false,
            canStop: true,
          }
        : {
            status: "Waiting",
            statusTone: "muted",
            working: false,
            canStop: false,
          };
    case "copied":
      return {
        status: "Ready",
        statusTone: "success",
        working: false,
        canStop: false,
      };
    case "rekeyed":
      return {
        status: "Moved",
        statusTone: "success",
        working: false,
        canStop: false,
      };
    case "published":
    case "copying":
    case "unknown":
      return {
        status: "Moving",
        statusTone: "muted",
        working: true,
        canStop: false,
      };
  }
}

function saved(chat: TaskMove["chats"][number]): boolean {
  return chat.state === "copied" || chat.state === "rekeyed";
}

function moverName(move: TaskMove, surroundings: TaskMoveSurroundings): string {
  const from = move.from;
  if (from.kind === "personal") {
    return (
      displayPersonName(surroundings.names.get(from.userId)) ?? "Its owner"
    );
  }
  if (from.kind === "team") {
    return surroundings.names.get(from.environmentId) ?? "Its team";
  }
  return "Its owner";
}

function movingDescription(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): string {
  if (move.state === "rolling_back") return "Putting everything back";
  if (move.state === "unknown") return "Moving…";
  if (
    startedByViewer(move.from, surroundings.viewer) ||
    acceptedByViewer(move, surroundings.viewer)
  ) {
    return "This task is read-only while it moves. Other tasks stay usable.";
  }
  return `${moverName(move, surroundings)} is moving this task. It is read-only while it moves.`;
}

export function buildTaskMoveMovingModel(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): TaskMoveMovingModel {
  const undoing = move.state === "rolling_back";
  const rows = move.chats.map((chat): TaskMoveAgentRow => {
    const word = taskMoveAgentStatus(move, chat, surroundings);
    return {
      chatId: chat.chatId,
      title:
        surroundings.agentTitles.get(chat.chatId) ?? displayTitle("", "chat"),
      appearance: surroundings.agentAppearances.get(chat.chatId) ?? null,
      ...word,
    };
  });
  return {
    title: undoing
      ? `Moving to ${surroundings.toName}`
      : `Moving to ${surroundings.toName}…`,
    description: movingDescription(move, surroundings),
    undoing,
    moved: undoing ? 0 : move.chats.filter(saved).length,
    total: move.chats.length,
    rows,
    canCancel: canCancelTaskMove(move, surroundings.viewer),
    finishing: move.state === "committed",
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Compact countdown for recipient header ("6 days left", "4 hours left"). */
export function requestTimeLeftLabel(
  expiresAt: number | null,
  now: number,
): string | null {
  if (expiresAt === null) return null;
  const remaining = expiresAt - now;
  if (remaining <= 0) return "Expiring soon";
  if (remaining >= DAY_MS) {
    const days = Math.ceil(remaining / DAY_MS);
    return days === 1 ? "1 day left" : `${String(days)} days left`;
  }
  const hours = Math.max(1, Math.ceil(remaining / HOUR_MS));
  return hours === 1 ? "1 hour left" : `${String(hours)} hours left`;
}

/** Date/time wording for request bars ("Expires in 6 days", "Expires today at 09:30"). */
function expiresWords(expiresAt: number | null, now: number): string | null {
  if (expiresAt === null) return null;
  const remaining = expiresAt - now;
  if (remaining >= DAY_MS) {
    const days = Math.ceil(remaining / DAY_MS);
    return days === 1 ? "Expires in 1 day" : `Expires in ${String(days)} days`;
  }
  const today =
    new Date(expiresAt).toDateString() === new Date(now).toDateString();
  return `Expires ${today ? "today at " : ""}${formatSettingsDate(expiresAt, true)}`;
}

/**
 * The quiet line a waiting request shows above the task's tabs, and what
 * the viewer may do: recipient opens the merged review; source Admin cancels.
 */
export function taskMoveRequestLine(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
  now: number,
): {
  readonly line: string;
  readonly action: "open" | "cancel" | null;
  readonly teamName: string;
} | null {
  if (move.state !== "requested") return null;
  const teamName = moverName(move, surroundings);
  const expiry = expiresWords(move.expiresAt, now);
  if (isTaskMoveRecipient(move, surroundings.viewer)) {
    const asker =
      move.requestedByUserId === null
        ? null
        : displayPersonName(surroundings.names.get(move.requestedByUserId));
    const lead =
      asker !== null
        ? `${asker} asked you to take over this task from ${teamName}`
        : `${teamName} asked you to take over this task`;
    return {
      line: expiry === null ? lead : `${lead} · ${expiry}`,
      action: "open",
      teamName,
    };
  }
  return {
    line: [
      `Waiting for ${recipientName(move, surroundings)} to accept.`,
      expiry === null ? null : `${expiry}.`,
    ]
      .filter((part) => part !== null)
      .join(" "),
    action: canCancelTaskMoveRequest(move, surroundings.viewer)
      ? "cancel"
      : null,
    teamName,
  };
}

function recipientName(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): string {
  if (move.to.kind !== "personal") return "them";
  return displayPersonName(surroundings.names.get(move.to.userId)) ?? "them";
}

export interface TaskMoveSlowSteps {
  readonly waitingChatIds: ReadonlySet<string>;
  readonly undoingLong: boolean;
  readonly finishingLong: boolean;
}

export function taskMoveSlowLines(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
  slow: TaskMoveSlowSteps,
): ReadonlyArray<string> {
  if (move.state === "rolling_back") {
    return slow.undoingLong
      ? [
          "This is taking longer than usual. You can use your other tasks; this one opens again when it is done.",
        ]
      : [];
  }
  const canCancel = canCancelTaskMove(move, surroundings.viewer);
  if (slow.finishingLong) {
    return [
      canCancel
        ? "Finishing is taking longer than usual. You can wait, or cancel the move."
        : "Finishing is taking longer than usual.",
    ];
  }
  const orCancel = canCancel ? ", or cancel" : "";
  const byComputer = new Map<string, string[]>();
  for (const chat of move.chats) {
    if (chat.state !== "pending") continue;
    if (!slow.waitingChatIds.has(chat.chatId)) continue;
    if (surroundings.busyChatIds.has(chat.chatId)) continue;
    const title = surroundings.agentTitles.get(chat.chatId);
    if (title === undefined) continue;
    const hostId = surroundings.agentHosts.get(chat.chatId);
    const computer =
      (hostId === undefined
        ? undefined
        : surroundings.hostLabels.get(hostId)) ?? "its computer";
    byComputer.set(computer, [
      ...(byComputer.get(computer) ?? []),
      `“${title}”`,
    ]);
  }
  return [...byComputer].map(
    ([computer, titles]) =>
      `Still saving ${listWords(titles)} from ${computer}. If that computer is off or offline, turn it on${orCancel}.`,
  );
}

/** The hidden dialog's quiet line: "Moving to Acme · 2 of 6 chats". */
export function taskMoveHiddenLine(model: TaskMoveMovingModel): string {
  const title = model.title.replace(/…$/, "");
  return `${title} · ${String(model.moved)} of ${String(model.total)} chats`;
}

/** The one line a move that ended without moving leaves. */
export function taskMoveEndedLine(move: TaskMove, toName: string): string {
  switch (move.endReason) {
    case "cancelled":
      return "Move cancelled. Everything is back as it was.";
    case "auto-cancelled":
      return "The move stopped because it could not finish. Everything is back as it was.";
    case "declined":
      return `${toName} declined the move. Nothing changed.`;
    case "expired":
      return "The move request expired. Nothing changed.";
    default:
      return "The move ended. Nothing changed.";
  }
}

/** A read that failed with nothing to show: a failed refetch keeps its data. */
export function readGaveUp(read: {
  readonly isError: boolean;
  readonly data: unknown;
}): boolean {
  return read.isError && read.data === undefined;
}
