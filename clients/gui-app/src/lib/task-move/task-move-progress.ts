import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  TaskMove,
  TaskMovePlace,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { formatSingleLine } from "@/lib/text/format-single-line";
import { displayTitle } from "@/lib/display-title";
import { displayPersonName } from "@/lib/identity/person-name";
import { listWords } from "@/lib/task-move/task-move-overview";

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
  return move.from.kind === "team" && startedByViewer(move.from, viewer);
}

function startedByViewer(from: TaskMovePlace, viewer: TaskMoveViewer): boolean {
  if (from.kind === "personal") return from.userId === viewer.userId;
  if (from.kind === "team") {
    return viewer.adminOfEnvironmentIds.has(from.environmentId);
  }
  return false;
}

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
  if (remaining <= 0) return null;
  if (remaining >= DAY_MS) {
    const days = Math.ceil(remaining / DAY_MS);
    return days === 1 ? "1 day left" : `${String(days)} days left`;
  }
  const hours = Math.max(1, Math.ceil(remaining / HOUR_MS));
  return hours === 1 ? "1 hour left" : `${String(hours)} hours left`;
}

export function requestDay(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
  });
}

function shortLabel(text: string): string {
  return formatSingleLine(text, { maxLength: 24, ellipsis: "…" });
}

function requestName(
  id: string | null,
  surroundings: TaskMoveSurroundings,
): string | null {
  const name =
    id === null ? null : displayPersonName(surroundings.names.get(id));
  return !name || name === id || name.includes("@") ? null : shortLabel(name);
}

export function requestOutcome(
  move: TaskMove,
  who: string | null,
  task: string | null,
  team: string,
): string | null {
  if (move.endReason !== "declined" && move.endReason !== "expired")
    return null;
  if (move.endReason === "declined" && move.requestedByUserId === null)
    return "The move was cancelled.";
  if (move.to.kind === "personal" && move.to.userId === move.requestedByUserId)
    return null;
  const end =
    move.endReason === "declined"
      ? `${who ?? "The member"} declined.`
      : "The request expired.";
  return `${end} ${task ? `“${shortLabel(task)}”` : "This task"} stays with ${shortLabel(team)}.`;
}

function reviewInvitation(
  asker: string,
  task: string | null,
  day: string | null,
): string {
  const lead = `${asker} wants to move ${task ?? "this task"} to you.`;
  return day ? `${lead} You have until ${day} to accept.` : lead;
}

/** The task stays with the team until a recipient accepts. */
export function taskMoveRequestLine(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
  taskTitle: string | null,
): {
  readonly line: string;
  readonly action: "open" | "cancel" | "closed" | null;
  readonly teamName: string;
} | null {
  if (move.state !== "requested" && move.state !== "cancelled") return null;
  const teamName = moverName(move, surroundings);
  const recipient = acceptedByViewer(move, surroundings.viewer);
  const task = taskTitle ? `“${shortLabel(taskTitle)}”` : null;
  const name = requestName(
    move.to.kind === "personal" ? move.to.userId : null,
    surroundings,
  );
  if (move.state === "cancelled") {
    const line = requestOutcome(
      move,
      recipient ? "You" : name,
      taskTitle,
      teamName,
    );
    return line ? { line, action: "closed", teamName } : null;
  }
  const day = move.expiresAt === null ? null : requestDay(move.expiresAt);
  if (!recipient) {
    return {
      line: day
        ? `${name ?? "The member"} has until ${day} to accept this task.`
        : `Waiting for ${name ?? "the member"} to accept.`,
      action: canCancelTaskMoveRequest(move, surroundings.viewer)
        ? "cancel"
        : null,
      teamName,
    };
  }
  if (move.requestedByUserId === surroundings.viewer.userId)
    return { line: "Move to Personal", action: "open", teamName };
  const asker = requestName(move.requestedByUserId, surroundings);
  return {
    line: reviewInvitation(asker ?? shortLabel(teamName), task, day),
    action: "open",
    teamName,
  };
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
