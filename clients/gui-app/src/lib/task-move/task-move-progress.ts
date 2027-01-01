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

function canCancelTaskMove(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): boolean {
  return move.state === "preparing" && managesMove(move, surroundings);
}

function managesMove(
  move: TaskMove,
  { viewer, startedHere }: TaskMoveSurroundings,
): boolean {
  return (
    startedHere ||
    move.requestedByUserId === viewer.userId ||
    startedByViewer(move.from, viewer) ||
    acceptedByViewer(move, viewer)
  );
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
  readonly offlineHostIds: ReadonlySet<string>;
  readonly busyChatIds: ReadonlySet<string>;
  readonly stoppableChatIds: ReadonlySet<string>;
  readonly startedHere: boolean;
  readonly hostLabels: ReadonlyMap<string, string>;
  readonly names: ReadonlyMap<string, string>;
  readonly viewer: TaskMoveViewer;
}

interface TaskMoveAgentRow {
  readonly chatId: string;
  readonly title: string;
  readonly appearance: ChatAppearance | null;
  readonly status: string;
  readonly answering: boolean;
  readonly canStop: boolean;
  readonly savedCopy: boolean;
}

export const MOVE_STEPS = ["save", "copy", "handover"] as const;
type MoveStep = (typeof MOVE_STEPS)[number] | "undo" | "unknown";

export interface TaskMoveMovingModel {
  readonly step: MoveStep;
  readonly toName: string;
  readonly stepTitle: string;
  readonly headline: string;
  readonly description: string | null;
  readonly note: string;
  readonly saved: number;
  readonly total: number;
  readonly rows: ReadonlyArray<TaskMoveAgentRow>;
  readonly canCancel: boolean;
  readonly offline: string | null;
  readonly waitingFor: ReadonlyMap<string, string>;
  readonly copySource: string | null;
  readonly sourceOwner: string | null;
  readonly sourceComputers: string | null;
}

export function taskMoveStep(move: TaskMove): MoveStep {
  if (move.state === "rolling_back") return "undo";
  if (move.state !== "preparing" && move.state !== "committed")
    return "unknown";
  if (move.chats.some((chat) => chat.state === "unknown")) return "unknown";
  if (
    move.chats.some(
      (chat) => chat.state === "pending" && chat.sourceHostId !== null,
    )
  )
    return "save";
  if (
    move.chats.some(
      (chat) => chat.state !== "copied" && chat.state !== "rekeyed",
    )
  )
    return "copy";
  // All copies can be ready before the ownership change closes cancellation.
  return "handover";
}

function stepTitle(step: MoveStep, toName: string): string {
  switch (step) {
    case "save":
      return "Saving the latest work";
    case "copy":
      return "Copying the chats";
    case "handover":
      return `Handing over to ${toName}`;
    case "undo":
      return "Putting everything back";
    case "unknown":
      return "Moving…";
  }
}

function offlineComputer(
  chat: TaskMove["chats"][number],
  surroundings: TaskMoveSurroundings,
): string | null {
  const id = chat.sourceHostId;
  if (
    chat.state !== "pending" ||
    id === null ||
    !surroundings.offlineHostIds.has(id)
  )
    return null;
  return surroundings.hostLabels.get(id) ?? "Unnamed computer";
}

function chatStatus(
  chat: TaskMove["chats"][number],
  offline: string | null,
  answering: boolean,
): string {
  if (chat.sourceHostId === null) return "Saved copy";
  switch (chat.state) {
    case "pending":
      if (offline !== null) return `Waiting for ${offline}`;
      return answering ? "Still answering" : "Saving…";
    case "published":
      return "Saved";
    case "copying":
      return "Copying…";
    case "copied":
      return "Copied";
    case "rekeyed":
      return "Handed over";
    case "unknown":
      return "Moving…";
  }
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

function sourceComputers(
  chats: TaskMove["chats"],
  surroundings: TaskMoveSurroundings,
): string | null {
  const labels = new Set<string>();
  for (const chat of chats) {
    const host = chat.sourceHostId ?? surroundings.agentHosts.get(chat.chatId);
    const label =
      host === undefined ? undefined : surroundings.hostLabels.get(host);
    if (!label) return null;
    labels.add(label);
  }
  return labels.size === 0 ? null : listWords([...labels]);
}

function movingChats(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
  step: MoveStep,
) {
  const waitingFor = new Map<string, string>();
  const rows: TaskMoveAgentRow[] = [];
  let saved = 0;
  let total = 0;
  if (step !== "unknown" && step !== "undo") {
    for (const chat of move.chats) {
      const { chatId, sourceHostId } = chat;
      const offline = offlineComputer(chat, surroundings);
      if (offline !== null && sourceHostId !== null)
        waitingFor.set(sourceHostId, offline);
      const answering =
        chat.state === "pending" &&
        sourceHostId !== null &&
        offline === null &&
        surroundings.busyChatIds.has(chatId);
      if (sourceHostId !== null) {
        total++;
        if (chat.state !== "pending") saved++;
      }
      rows.push({
        chatId,
        title: surroundings.agentTitles.get(chatId) ?? displayTitle("", "chat"),
        appearance: surroundings.agentAppearances.get(chatId) ?? null,
        status: chatStatus(chat, offline, answering),
        savedCopy: sourceHostId === null,
        answering,
        canStop: answering && surroundings.stoppableChatIds.has(chatId),
      });
    }
  }
  return { rows, saved, total, waitingFor };
}

function movingNote(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): string {
  if (move.state === "rolling_back") return "Everything stays as it was.";
  if (
    move.requestedByUserId !== null &&
    move.requestedByUserId !== surroundings.viewer.userId
  ) {
    const name = displayPersonName(
      surroundings.names.get(move.requestedByUserId),
    );
    if (name)
      return `${name} is moving this task. It is read-only while it moves.`;
  }
  if (managesMove(move, surroundings))
    return "You can read the task meanwhile, but not change it.";
  return `${moverName(move, surroundings)} is moving this task. It is read-only while it moves.`;
}

function offlineDescription(count: number, canCancel: boolean): string {
  if (canCancel)
    return count === 1
      ? "Turn it on to go on, or cancel the move."
      : "Turn them on to go on, or cancel the move.";
  return count === 1
    ? "The move goes on when it’s back."
    : "The move goes on when they’re back.";
}

export function buildTaskMoveMovingModel(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): TaskMoveMovingModel {
  const step = taskMoveStep(move);
  const title = stepTitle(step, surroundings.toName);
  const canCancel = canCancelTaskMove(move, surroundings);
  const { rows, saved, total, waitingFor } = movingChats(
    move,
    surroundings,
    step,
  );
  const offline =
    waitingFor.size > 0 ? listWords([...waitingFor.values()]) : null;
  const answering =
    rows.find((row) => row.canStop) ?? rows.find((row) => row.answering);
  let headline = title;
  let description: string | null = canCancel ? "You can still cancel." : null;
  let sourceOwner: string | null = null;
  if (move.state === "committed")
    description = "It can’t be cancelled any more.";
  if (step === "undo") {
    description = "Nothing moves.";
    if (move.from.kind !== "unknown") {
      sourceOwner =
        move.from.kind === "personal" &&
        move.from.userId === surroundings.viewer.userId
          ? "You"
          : moverName(move, surroundings);
    }
  } else if (offline !== null) {
    headline = `${offline} went offline`;
    description = offlineDescription(waitingFor.size, canCancel);
  } else if (answering !== undefined) {
    headline = `${answering.title} is still answering`;
    description = answering.canStop
      ? "The move goes on when it’s done. If you stop it, the answer so far is kept."
      : "The move goes on when it’s done.";
  }
  return {
    step,
    toName: surroundings.toName,
    stepTitle: title,
    headline,
    description,
    note: movingNote(move, surroundings),
    saved,
    total,
    rows,
    canCancel,
    offline,
    waitingFor,
    copySource:
      rows.length > total
        ? sourceComputers(
            move.chats.filter((chat) => chat.sourceHostId === null),
            surroundings,
          )
        : null,
    sourceOwner,
    sourceComputers:
      step === "undo" ? sourceComputers(move.chats, surroundings) : null,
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
  if (taskMoveStep(move) === "unknown") return [];
  const canCancel = canCancelTaskMove(move, surroundings);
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
    if (
      chat.sourceHostId === null ||
      offlineComputer(chat, surroundings) !== null
    )
      continue;
    if (!slow.waitingChatIds.has(chat.chatId)) continue;
    if (surroundings.busyChatIds.has(chat.chatId)) continue;
    const title = surroundings.agentTitles.get(chat.chatId);
    if (title === undefined) continue;
    const computer =
      surroundings.hostLabels.get(chat.sourceHostId) ?? "its computer";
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

export function taskMoveHiddenLine(model: TaskMoveMovingModel): string {
  if (model.step === "undo") return "Cancelling the move";
  const lead = `Moving to ${model.toName}`;
  if (model.step === "unknown") return `${lead}…`;
  const step =
    model.stepTitle.charAt(0).toLowerCase() + model.stepTitle.slice(1);
  const wait = model.offline === null ? "" : ` · ${model.offline} went offline`;
  return `${lead}: ${step}${wait}`;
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
