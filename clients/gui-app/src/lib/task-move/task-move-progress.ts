import { formatSettingsDate } from "@/lib/settings/settings-date";
import { displayTitle } from "@/lib/display-title";
import type {
  TaskMove,
  TaskMovePlace,
  TaskMovePlan,
} from "@traycer/protocol/host/epic/task-move-cloud";

/**
 * The moving dialog, its hidden bar and the final view, drawn from the move
 * the server answers and what the app already knows about the task's agents.
 * Pure: the same model renders in the app and in the browser fixture.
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
    // A state a newer server added: the task still reads as moving.
    move.state === "unknown"
  );
}

/** Who is looking, as far as cancelling goes. */
export interface TaskMoveViewer {
  readonly userId: string;
  /** Team environments the viewer is an Admin of. */
  readonly adminOfEnvironmentIds: ReadonlySet<string>;
}

/**
 * Whether `viewer` may cancel `move` now: only before the owner changed, and
 * only whoever started it or an Admin of the team it leaves. A personal task
 * is moved by its owner only, so the owner is the one who started it; a
 * team's task moving to a member was started by that member's accept.
 */
export function canCancelTaskMove(
  move: TaskMove,
  viewer: TaskMoveViewer,
): boolean {
  if (move.state !== "preparing") return false;
  return startedByViewer(move.from, viewer) || acceptedByViewer(move, viewer);
}

function acceptedByViewer(move: TaskMove, viewer: TaskMoveViewer): boolean {
  return move.to.kind === "personal" && move.to.userId === viewer.userId;
}

/**
 * Whether `viewer` may cancel a request waiting for its member's answer: an
 * Admin of the team that asked (the Admin who sent it is one).
 */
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

/** Whether `viewer` is the member a waiting request asks. */
function isTaskMoveRecipient(move: TaskMove, viewer: TaskMoveViewer): boolean {
  return move.state === "requested" && acceptedByViewer(move, viewer);
}

function startedByViewer(from: TaskMovePlace, viewer: TaskMoveViewer) {
  if (from.kind === "personal") return from.userId === viewer.userId;
  if (from.kind === "team") {
    return viewer.adminOfEnvironmentIds.has(from.environmentId);
  }
  return false;
}

/** What the app knows of the task's agents and computers. */
export interface TaskMoveSurroundings {
  /** Where the move goes, by name: a team, or a person. */
  readonly toName: string;
  /** Agent titles by chat id. */
  readonly agentTitles: ReadonlyMap<string, string>;
  /** The computer each agent ran on before the move, by chat id. */
  readonly agentHosts: ReadonlyMap<string, string>;
  /** Agents with a turn running now. */
  readonly busyChatIds: ReadonlySet<string>;
  /** Computer names, by host id. */
  readonly hostLabels: ReadonlyMap<string, string>;
  /** Person and team names, by user id or environment id. */
  readonly names: ReadonlyMap<string, string>;
  readonly viewer: TaskMoveViewer;
  /**
   * The plan this window started the move with, `null` elsewhere: it names
   * each folder's repo and whether unpushed work comes along.
   */
  readonly plan: TaskMovePlan | null;
}

export interface TaskMoveAgentRow {
  readonly chatId: string;
  readonly title: string;
  readonly status: string;
  /** The status word is a step under way (dots beside it). */
  readonly working: boolean;
  /** A turn holds the move: Stop now ends it. */
  readonly canStop: boolean;
}

export interface TaskMoveFolderProblem {
  readonly sourceHostId: string;
  readonly folderPath: string;
  readonly title: string;
  readonly line: string;
}

export interface TaskMoveMovingModel {
  readonly title: string;
  readonly description: string;
  /** Putting everything back: the dots beside the description. */
  readonly undoing: boolean;
  readonly moved: number;
  readonly total: number;
  readonly prep: {
    readonly title: string;
    readonly sub: string;
    readonly working: boolean;
    readonly status: string;
  } | null;
  readonly problems: ReadonlyArray<TaskMoveFolderProblem>;
  readonly rows: ReadonlyArray<TaskMoveAgentRow>;
  /** "Cancel move" is offered: before the owner changed, to those allowed. */
  readonly canCancel: boolean;
  /** The owner changed; the move only finishes now. */
  readonly finishing: boolean;
}

function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

function listWords(words: ReadonlyArray<string>): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The word for one agent's place in the move. */
export function taskMoveAgentStatus(
  move: TaskMove,
  chat: TaskMove["chats"][number],
  surroundings: TaskMoveSurroundings,
): Omit<TaskMoveAgentRow, "chatId" | "title"> {
  if (move.state === "rolling_back") {
    const hostId = surroundings.agentHosts.get(chat.chatId);
    const label =
      hostId === undefined ? undefined : surroundings.hostLabels.get(hostId);
    return {
      status: label === undefined ? "Back as it was" : `Back on ${label}`,
      working: false,
      canStop: false,
    };
  }
  switch (chat.state) {
    case "pending":
      return surroundings.busyChatIds.has(chat.chatId)
        ? { status: "Finishing its turn", working: false, canStop: true }
        : { status: "Waiting", working: false, canStop: false };
    // Taken in by the target computer before the owner changes (`adopted`)
    // or after (`rekeyed`): the agent has arrived either way.
    case "adopted":
    case "rekeyed":
      return { status: "Moved", working: false, canStop: false };
    case "published":
    case "copying":
    case "copied":
    case "unknown":
      return { status: "Moving", working: true, canStop: false };
  }
}

function arrived(chat: TaskMove["chats"][number]): boolean {
  return chat.state === "adopted" || chat.state === "rekeyed";
}

/** A folder's repo as the plan named it, else the folder's own name. */
function folderLabel(
  folder: TaskMove["folders"][number],
  plan: TaskMovePlan | null,
): string {
  const planned = plan?.folders.find(
    (entry) =>
      entry.sourceHostId === folder.sourceHostId &&
      entry.folderPath === folder.folderPath,
  );
  const repo = planned?.repo ?? null;
  return repo === null
    ? folderName(folder.folderPath)
    : `${repo.owner}/${repo.repo}`;
}

/** "Setting up acme/web and bringing your unpushed work". */
function prepSub(
  folders: TaskMove["folders"],
  plan: TaskMovePlan | null,
): string {
  const names = listWords(folders.map((folder) => folderLabel(folder, plan)));
  return plan?.bringUnpushedWork === true
    ? `Setting up ${names} and bringing your unpushed work`
    : `Setting up ${names}`;
}

/** Who moves the task, for someone who did not start it. */
function moverName(move: TaskMove, surroundings: TaskMoveSurroundings) {
  const from = move.from;
  if (from.kind === "personal") {
    return surroundings.names.get(from.userId) ?? "Its owner";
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
    return "This task is read-only until the move is done. You can use your other tasks.";
  }
  return `${moverName(move, surroundings)} is moving this task. It is read-only until the move is done.`;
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
      ...word,
    };
  });
  const targetName =
    move.targetHostId === null
      ? "the team computer"
      : (surroundings.hostLabels.get(move.targetHostId) ?? "the team computer");
  // A skipped folder is not set up: its agents move without the code, which
  // the overview said before the move and the final view says after it.
  const brought = move.folders.filter((folder) => folder.state !== "skipped");
  const ready = brought.filter((folder) => folder.state === "ready");
  const problems = undoing
    ? []
    : move.folders
        .filter((folder) => folder.state === "failed")
        .map((folder) => ({
          sourceHostId: folder.sourceHostId,
          folderPath: folder.folderPath,
          title: folderName(folder.folderPath),
          line: `${folderLabel(folder, surroundings.plan)} could not be brought to ${targetName}.`,
        }));
  const prepWorking =
    !undoing &&
    move.folders.some(
      (folder) =>
        folder.state !== "ready" &&
        folder.state !== "skipped" &&
        folder.state !== "failed",
    );
  return {
    title: `Moving to ${surroundings.toName}`,
    description: movingDescription(move, surroundings),
    undoing,
    moved: undoing ? 0 : move.chats.filter(arrived).length,
    total: move.chats.length,
    prep:
      brought.length === 0
        ? null
        : {
            title: `Getting ${targetName} ready`,
            sub: prepSub(brought, surroundings.plan),
            working: prepWorking,
            status: !undoing && ready.length === brought.length ? "Ready" : "",
          },
    problems,
    rows,
    canCancel: canCancelTaskMove(move, surroundings.viewer),
    finishing: move.state === "committed",
  };
}

/**
 * The quiet line a request waiting on its task shows, and what the viewer
 * may do: the member asked opens it; an Admin of the team may cancel it.
 */
export function taskMoveRequestLine(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): {
  readonly line: string;
  readonly action: "open" | "cancel" | null;
  readonly teamName: string;
} | null {
  if (move.state !== "requested") return null;
  const teamName = moverName(move, surroundings);
  if (isTaskMoveRecipient(move, surroundings.viewer)) {
    return {
      line: `${teamName} asks you to take over this task`,
      action: "open",
      teamName,
    };
  }
  return {
    line: `Waiting for ${recipientName(move, surroundings)} to accept. ${expiresWords(move.expiresAt ?? null)}`,
    action: canCancelTaskMoveRequest(move, surroundings.viewer)
      ? "cancel"
      : null,
    teamName,
  };
}

/** The member a request asks, by display name, or "them". */
function recipientName(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): string {
  if (move.to.kind !== "personal") return "them";
  return surroundings.names.get(move.to.userId) ?? "them";
}

/** What the moving view knows about time: steps that are taking long. */
export interface TaskMoveSlowSteps {
  /** Agents seen waiting at their first step for more than two minutes. */
  readonly waitingChatIds: ReadonlySet<string>;
  /** Putting everything back has shown for more than two minutes. */
  readonly undoingLong: boolean;
  /**
   * Every agent has arrived and the move has not finished, for more than two
   * minutes.
   */
  readonly finishingLong: boolean;
}

/**
 * Muted lines for a move that is slow: the agents still being saved from
 * their computer, by computer, or a long undo. Empty while nothing is slow.
 */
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

/** The hidden dialog's quiet line: "Moving to Acme · 2 of 6 agents". */
export function taskMoveHiddenLine(model: TaskMoveMovingModel): string {
  return `${model.title} · ${String(model.moved)} of ${String(model.total)} agents`;
}

export interface TaskMoveFinalModel {
  readonly title: string;
  /** The line, split around the computer's name so the name never breaks. */
  readonly before: string;
  readonly where: string;
  readonly after: string;
  /** Connector threads the move paused, one line per service. */
  readonly paused: ReadonlyArray<string>;
}

/**
 * The agents whose Slack thread or Jira issue the move paused, by the titles
 * the viewer sees in the task; an agent the viewer cannot see is left out.
 */
function pausedLines(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): ReadonlyArray<string> {
  const byProvider = new Map<string, string[]>();
  for (const thread of move.pausedThreads ?? []) {
    const title = surroundings.agentTitles.get(thread.chatId);
    if (title === undefined) continue;
    byProvider.set(thread.provider, [
      ...(byProvider.get(thread.provider) ?? []),
      `“${title}”`,
    ]);
  }
  const owner =
    move.to.kind === "personal" && acceptedByViewer(move, surroundings.viewer)
      ? "You have"
      : `${surroundings.toName} has`;
  return [...byProvider].map(([provider, titles]) => {
    const one = titles.length === 1;
    const agents = listWords(titles);
    const isAre = one ? "is" : "are";
    if (provider === "slack") {
      return `The Slack ${one ? "thread" : "threads"} for ${agents} ${isAre} paused. ${owner} not connected that Slack workspace, or not that channel.`;
    }
    if (provider === "jira") {
      return `The Jira ${one ? "issue" : "issues"} for ${agents} ${isAre} paused. A Jira site connects to one owner at a time.`;
    }
    return `${one ? "A connected thread" : "Connected threads"} for ${agents} ${isAre} paused.`;
  });
}

export function buildTaskMoveFinalModel(
  move: TaskMove,
  surroundings: TaskMoveSurroundings,
): TaskMoveFinalModel {
  const where =
    move.targetHostId === null
      ? "its new computer"
      : (surroundings.hostLabels.get(move.targetHostId) ?? "its new computer");
  const count = move.chats.length;
  const agents = `${String(count)} ${count === 1 ? "agent now runs" : "agents now run"}`;
  const withoutCode = move.folders
    .filter((folder) => folder.state === "skipped")
    .map((folder) => folderLabel(folder, surroundings.plan));
  let owns = `${surroundings.toName} owns this task from now on.`;
  if (move.to.kind === "team") {
    owns = `${surroundings.toName} owns this task and pays for it from now on.`;
  } else if (acceptedByViewer(move, surroundings.viewer)) {
    owns = "You own this task and pay for it from now on.";
  }
  const codeLine =
    withoutCode.length === 0
      ? ""
      : ` ${listWords(withoutCode)} moved without ${withoutCode.length === 1 ? "its" : "their"} code.`;
  return {
    title: `Moved to ${surroundings.toName}`,
    before: `${owns} ${agents} on `,
    where,
    after: `.${codeLine}`,
    paused: pausedLines(move, surroundings),
  };
}

/** When a request lapses: its date, or how long requests last. */
function expiresWords(expiresAt: number | null): string {
  if (expiresAt === null) return "Requests expire after 7 days.";
  // Today's date formats as the time alone.
  const today =
    new Date(expiresAt).toDateString() === new Date().toDateString();
  return `Expires ${today ? "today at " : ""}${formatSettingsDate(expiresAt, true)}.`;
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
    case "moved":
    case "unknown":
    case null:
      return "The move ended. Nothing changed.";
  }
}

/** What the member asked reads before choosing a computer (frame P3). */
export interface TaskMoveAcceptModel {
  readonly title: string;
  readonly description: string;
  /** Who asked, when known, and when the request lapses. */
  readonly askedLine: string;
  readonly rows: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
  }>;
}

export function buildTaskMoveAcceptModel(input: {
  readonly taskTitle: string;
  readonly teamName: string;
  /** Agents that change owner, `null` while unknown. */
  readonly agentCount: number | null;
  /** The Admin who asked, by name; `null` when no name is known. */
  readonly askedBy: string | null;
  /** When the request lapses; `null` from a server that does not say. */
  readonly expiresAt: number | null;
}): TaskMoveAcceptModel {
  const { teamName } = input;
  return {
    title: `Take over “${input.taskTitle}”?`,
    askedLine: [
      ...(input.askedBy === null ? [] : [`Asked by ${input.askedBy}.`]),
      expiresWords(input.expiresAt),
    ].join(" "),
    description: `${teamName} wants to move it to Personal. It will run on your computer, and your accounts pay from then on. ${teamName} loses access once it has moved.`,
    rows: [
      { label: "From", value: teamName },
      ...(input.agentCount === null
        ? []
        : [
            {
              label: "Agents",
              value: `${String(input.agentCount)}, with their history`,
            },
          ]),
      {
        label: "Folders",
        value: "Only repositories already on your computer come along.",
      },
    ],
  };
}
