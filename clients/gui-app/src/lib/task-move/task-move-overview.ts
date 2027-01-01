import type {
  TaskMovePlan,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import {
  HOST_SANDBOX_STATES,
  hostSandboxStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import {
  plural,
  type CapturedMoveSetupSnapshot,
  type TaskMoveSetupModel,
} from "./task-move-dependencies";
import {
  buildMoveOverview as moveFactsOf,
  inMovePreview,
  isTargetAsleepOrOffline,
  type MoveChat,
  type MoveChoices,
  type MoveDirection,
  type MoveFacts,
  type MoveInputs,
  type TargetComputer,
} from "./task-move-facts";

export {
  INITIAL_MOVE_CHOICES,
  namesOf,
  type MoveChat,
  type MoveChoices,
  type MoveDestinationAccess,
  type MoveDirection,
  type MoveInputs,
  type SourceComputer,
  type TargetComputer,
} from "./task-move-facts";

export type MovePlaceLabel =
  | { readonly kind: "team" | "personal" | "person"; readonly name: string }
  | { readonly kind: "loading" };

export function teamPlace(
  name: string | null | undefined,
): MovePlaceLabel | null {
  if (name === undefined) return { kind: "loading" };
  return name ? { kind: "team", name } : null;
}

export function personalMovePlace(
  userId: string,
  viewerId: string,
  names: ReadonlyMap<string, string>,
): MovePlaceLabel | null {
  if (!userId) return null;
  if (userId === viewerId) return { kind: "personal", name: "Personal" };
  const name = names.get(userId);
  return name ? { kind: "person", name } : null;
}

export interface TargetOption {
  readonly hostId: string;
  readonly label: string;
  readonly sandbox: boolean;
  readonly statusLabel: string;
  readonly dotKind: "online" | "asleep" | "offline";
}

export interface OfflineChoiceItem {
  readonly chatId: string;
  readonly title: string;
  readonly computerLabel: string;
  readonly publishedAt: number | null;
  readonly answer: "sync" | "leave" | null;
  /** Non-null when `preview.blockingChats` marks this tree `no-synced-copy` or `kind-unsettled`. */
  readonly syncDisabledReason: string | null;
}

interface LocalGitWorkspaceWarning {
  readonly key: string;
  readonly name: string;
  readonly hostLabel: string;
  readonly detailLine: string;
}

interface LocalGitSummary {
  readonly dirtyWorkspaces: ReadonlyArray<LocalGitWorkspaceWarning>;
  readonly subLine: string;
}

interface PrivateBotRow {
  readonly chatId: string;
  readonly title: string;
  readonly ticked: boolean;
  readonly refusal: string | null;
}

interface PrivateOverview {
  readonly summaryLine: string;
  /** Non-collapsible visibility disclosure when shared roots have private children. */
  readonly privateUnderSharedWarning: string | null;
  readonly privateBots: ReadonlyArray<PrivateBotRow>;
  readonly tickSub: string;
}

interface AccessOverview {
  readonly lossLine: string | null;
  readonly readersLine: string;
  readonly governanceLine: string;
}

interface BotsOverview {
  readonly countLine: string;
  readonly offlineChoices: ReadonlyArray<OfflineChoiceItem>;
  /** Informational notes for Team offline computers or outdated Personal computers (never radios). */
  readonly offlineNotes: ReadonlyArray<string>;
  /** Concise note if an active turn or managed shell will stop on freeze. */
  readonly freezeStopNote: string | null;
  /** Additional concise notes (missing provider accounts, already on target, other users' private bots). */
  readonly extraNotes: ReadonlyArray<string>;
}

export interface MoveOverview {
  readonly target: TargetComputer | null;
  readonly targetOptions: ReadonlyArray<TargetOption>;
  readonly noTargetLabel: string;
  /** Concise note under the Computer select (`"Moving won’t wake it."`, etc.), or `null`. */
  readonly computerSub: string | null;
  readonly access: AccessOverview;
  readonly localGit: LocalGitSummary | null;
  readonly bots: BotsOverview;
  readonly privateSection: PrivateOverview | null;
  readonly setup: TaskMoveSetupModel;
  readonly choicesLeft: number;
  readonly blockers: ReadonlyArray<string>;
  /** Captured safe names for post-move setup persistence when starting the move. */
  readonly setupSnapshot: CapturedMoveSetupSnapshot;
  /** Draft plan sent to `/api/tasks/move/preview`, or `null` when no destination computer exists. */
  readonly draftPlan: TaskMovePlan | null;
  /** Ready plan sent to `/api/tasks/move/start`, or `null` while blocked or unanswered. */
  readonly plan: TaskMovePlan | null;
}

export function listWords(words: ReadonlyArray<string>): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function formatSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${String(Math.round(bytes / 1e6))} MB`;
  return `${String(Math.max(1, Math.round(bytes / 1e3)))} KB`;
}

function isHostSandboxState(value: string | null): value is HostSandboxState {
  return (
    value !== null &&
    HOST_SANDBOX_STATES.some((candidate) => candidate === value)
  );
}

function targetStatusLabel(target: TargetComputer): string {
  if (target.sandbox) {
    const rawState =
      target.sandboxState ?? (target.off ? "suspended" : "awake");
    return `Sandbox · ${hostSandboxStateWord(isHostSandboxState(rawState) ? rawState : null)}`;
  }
  return target.off ? "Offline" : "Online";
}

function targetDotKind(
  target: TargetComputer,
): "online" | "asleep" | "offline" {
  if (!isTargetAsleepOrOffline(target)) return "online";
  return target.sandbox ? "asleep" : "offline";
}

interface DestinationMeta {
  readonly person: boolean;
  readonly computers: string;
  readonly governanceLine: string;
}

function destinationOf(inputs: MoveFacts): DestinationMeta {
  const team = inputs.teamName;
  if (inputs.after.canMove === "owners") {
    return {
      person: true,
      computers: "your computers",
      governanceLine: "Only you can move it out.",
    };
  }
  return {
    person: false,
    computers: `${team}'s computers`,
    governanceLine: `Only an admin in ${team} can move it out.`,
  };
}

export function taskMoveRefusalSentence(
  code: TaskMoveRefusalCode,
  teamName: string,
): string {
  switch (code) {
    case "NOT_OWNER":
      return "Only the task's owner can move it.";
    case "ADMIN_REQUIRED":
      return "Only an Admin of the team that owns this task can move it.";
    case "SEAT_REQUIRED":
      return `You need an Admin or Editor seat in ${teamName} to move a task there.`;
    case "PLAN_REQUIRED":
      return `${teamName} needs a paid plan to take this task.`;
    case "CO_OWNER_OUTSIDE_TEAM":
      return `A co-owner of this task is not in ${teamName}. Add them to ${teamName} or remove them as owner, then move.`;
    case "TASK_MOVING":
      return "This task already has a move or a request in progress. Cancel it first, or wait for it to end.";
    case "TASK_LOCAL_ONLY":
      return "Open this task once, then move it.";
    case "TARGET_HOST_INVALID":
      return "That computer can't take this task. Pick another one.";
    case "CANCEL_NOT_ALLOWED":
      return "This move can't be cancelled now.";
    case "NOT_RECIPIENT":
      return "Only the person asked can answer this request.";
    case "MOVE_ENDED":
      return "This move has already ended.";
    case "FEATURE_OFF":
      return "Moving tasks isn't available yet.";
    case "CHAT_NOT_MOVABLE":
      return "A bot can't move right now. Check the list below, then try again.";
    case "TOO_MANY_CHATS":
      return "This task has more than 1,000 chats. A task this large can't be moved yet.";
    case "UNKNOWN":
      return "This task can't be moved right now.";
  }
}

const REQUEST_REFUSAL_SENTENCES: Readonly<
  Partial<Record<TaskMoveRefusalCode, (teamName: string) => string>>
> = {
  MOVE_ENDED: () => "This request is no longer open.",
  NOT_RECIPIENT: (teamName) =>
    `You can’t answer this request. It was sent to someone else, or you are no longer in ${teamName}.`,
  ADMIN_REQUIRED: () =>
    "The person who asked can no longer move this task. Ask a team Admin to send it again.",
};

/** Whether `code` means the request is no longer this person's to answer. */
export function endsTaskMoveRequest(code: TaskMoveRefusalCode): boolean {
  return code in REQUEST_REFUSAL_SENTENCES;
}

export function taskMoveRequestRefusalSentence(
  code: TaskMoveRefusalCode,
  teamName: string,
): string {
  return (
    REQUEST_REFUSAL_SENTENCES[code]?.(teamName) ??
    taskMoveRefusalSentence(code, teamName)
  );
}

const HOST_UNPUSHED_COMMIT_CAP = 100;

interface MutableWorkspaceGit {
  readonly key: string;
  readonly name: string;
  readonly hostLabel: string;
  uncommittedFiles: number;
  unpushedCommits: number;
  unpushedCapped: boolean;
  checkFailed: boolean;
}

function accumulateSourceGitFacts(
  source: Exclude<MoveFacts["work"][number], { state: "unasked" }>,
  workspaces: Map<string, MutableWorkspaceGit>,
): void {
  for (const folder of source.folders) {
    if (!folder.inPreview) continue;
    const key = `${source.hostId}\n${folder.workspacePath}`;
    const existing = workspaces.get(key) ?? {
      key,
      name: workspaceFolderName(folder.workspacePath),
      hostLabel: source.label,
      uncommittedFiles: 0,
      unpushedCommits: 0,
      unpushedCapped: false,
      checkFailed: false,
    };
    existing.uncommittedFiles += folder.uncommittedFiles;
    existing.unpushedCommits = Math.max(
      existing.unpushedCommits,
      folder.unpushedCommits,
    );
    if (folder.unpushedCommits >= HOST_UNPUSHED_COMMIT_CAP) {
      existing.unpushedCapped = true;
    }
    if (folder.checkFailed) existing.checkFailed = true;
    workspaces.set(key, existing);
  }
}

function dirtyWorkspaceWarning(
  workspace: MutableWorkspaceGit,
): LocalGitWorkspaceWarning {
  const parts: string[] = [];
  if (workspace.uncommittedFiles > 0) {
    parts.push(
      plural(
        workspace.uncommittedFiles,
        "uncommitted file",
        "uncommitted files",
      ),
    );
  }
  if (workspace.unpushedCapped) {
    parts.push(`${String(HOST_UNPUSHED_COMMIT_CAP)}+ unpushed commits`);
  } else if (workspace.unpushedCommits > 0) {
    parts.push(
      plural(workspace.unpushedCommits, "unpushed commit", "unpushed commits"),
    );
  }
  return {
    key: workspace.key,
    name: workspace.name,
    hostLabel: workspace.hostLabel,
    detailLine: parts.join(", "),
  };
}

function pushUniqueName(list: string[], name: string): void {
  if (!list.includes(name)) list.push(name);
}

function buildLocalGitSummary(
  sources: MoveFacts["work"],
  moving: ReadonlyArray<MoveChat>,
): LocalGitSummary | null {
  const movingHosts = new Set(moving.map((chat) => chat.hostId));
  const workspaces = new Map<string, MutableWorkspaceGit>();
  const uncheckedComputers: string[] = [];
  const truncatedComputers: string[] = [];

  for (const source of sources) {
    if (!movingHosts.has(source.hostId)) continue;
    if (
      source.state === "off" ||
      source.state === "outdated" ||
      source.state === "error"
    ) {
      pushUniqueName(uncheckedComputers, source.label);
      continue;
    }
    if (source.state === "ok") {
      accumulateSourceGitFacts(source, workspaces);
      if (source.truncated) {
        pushUniqueName(truncatedComputers, source.label);
      }
    }
  }

  const dirtyWorkspaces: LocalGitWorkspaceWarning[] = [];
  const failedWorkspaceNames: string[] = [];
  for (const workspace of workspaces.values()) {
    if (workspace.uncommittedFiles > 0 || workspace.unpushedCommits > 0) {
      dirtyWorkspaces.push(dirtyWorkspaceWarning(workspace));
    }
    if (workspace.checkFailed) {
      pushUniqueName(failedWorkspaceNames, workspace.name);
    }
  }

  const uncheckedNames = [...failedWorkspaceNames, ...uncheckedComputers];
  if (
    dirtyWorkspaces.length === 0 &&
    uncheckedNames.length === 0 &&
    truncatedComputers.length === 0
  ) {
    return null;
  }

  const subLine = localGitSubLine(
    dirtyWorkspaces,
    uncheckedNames,
    truncatedComputers,
  );
  return { dirtyWorkspaces, subLine };
}

function localGitSubLine(
  dirtyWorkspaces: ReadonlyArray<LocalGitWorkspaceWarning>,
  uncheckedNames: ReadonlyArray<string>,
  truncatedComputers: ReadonlyArray<string>,
): string {
  const sentences: string[] = [];
  if (dirtyWorkspaces.length > 0) {
    const dirtyHosts = [
      ...new Set(dirtyWorkspaces.map((item) => item.hostLabel)),
    ];
    sentences.push(
      `Commit and push on ${listWords(dirtyHosts)} first, or move anyway.`,
    );
    if (uncheckedNames.length > 0) {
      sentences.push(`Couldn’t check ${listWords(uncheckedNames)}.`);
    }
  } else if (uncheckedNames.length > 0) {
    sentences.push(
      `Couldn’t check local Git on ${listWords(uncheckedNames)}. Commit and push first if you have local changes, or move anyway.`,
    );
  }
  if (truncatedComputers.length > 0) {
    const suffix =
      sentences.length === 0
        ? " Commit and push first if you have local changes, or move anyway."
        : "";
    sentences.push(
      `Some local details on ${listWords(truncatedComputers)} couldn’t be checked.${suffix}`,
    );
  }
  return sentences.join(" ");
}

function capitalizeSentenceStart(value: string): string {
  if (value.length === 0) return value;
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

interface AccessLossSubject {
  readonly label: string;
  readonly plural: boolean;
}

function collectAccessLossSubjects(
  access: MoveFacts["access"],
): AccessLossSubject[] {
  const subjects: AccessLossSubject[] = [];
  const seenLabels = new Set<string>();
  const unnamedPersonIds = new Set<string>();
  const pushSubject = (label: string, isPlural: boolean): void => {
    if (seenLabels.has(label)) return;
    seenLabels.add(label);
    subjects.push({ label, plural: isPlural });
  };

  for (const loss of access.losses ?? []) {
    if (loss.kind === "person") {
      if (loss.name !== null) pushSubject(loss.name, false);
      else unnamedPersonIds.add(loss.userId);
    } else if (loss.kind === "team") {
      pushSubject(loss.name ?? "another team", false);
    } else if (loss.kind === "organization") {
      pushSubject("your organization", false);
    } else {
      pushSubject("others", true);
    }
  }

  if (unnamedPersonIds.size === 1) {
    pushSubject("someone you invited", false);
  } else if (unnamedPersonIds.size > 1) {
    pushSubject(`${String(unnamedPersonIds.size)} people you invited`, true);
  }

  return subjects;
}

function accessLossLine(
  subjects: ReadonlyArray<AccessLossSubject>,
  hasLink: boolean,
): string | null {
  if (subjects.length === 0) {
    return hasLink ? "Share link stops working." : null;
  }
  const labels = subjects.map((subject, index) =>
    index === 0 ? capitalizeSentenceStart(subject.label) : subject.label,
  );
  const isPlural = subjects.length > 1 || subjects[0].plural;
  const verb = isPlural ? "lose" : "loses";
  return hasLink
    ? `${listWords(labels)} ${verb} access; share link stops working.`
    : `${listWords(labels)} ${verb} access.`;
}

function buildAccessOverview(
  inputs: MoveFacts,
  destination: DestinationMeta,
): AccessOverview {
  const lossLine = accessLossLine(
    collectAccessLossSubjects(inputs.access),
    inputs.access.shareLinkStops === true,
  );
  let readersLine: string;
  if (destination.person) {
    readersLine = "Only you can read its chats.";
  } else if (lossLine !== null) {
    readersLine = `Everyone in ${inputs.teamName} can read moved chats.`;
  } else {
    readersLine = `Everyone in ${inputs.teamName} can read its chats.`;
  }

  return {
    lossLine,
    readersLine,
    governanceLine: destination.governanceLine,
  };
}

function isPrimaryBot(chat: MoveChat): boolean {
  if (chat.chatKind !== null) return chat.chatKind === "bot";
  return chat.parentChatId === null;
}

function botCountLine(moving: ReadonlyArray<MoveChat>): string {
  const bots = moving.filter(isPrimaryBot).length;
  const workers = moving.length - bots;
  if (bots === 0 && workers > 0) {
    return plural(workers, "worker chat", "worker chats");
  }
  if (workers === 0) {
    return plural(bots, "bot", "bots");
  }
  return `${plural(bots, "bot", "bots")} (+ ${plural(workers, "worker chat", "worker chats")})`;
}

function freezeStopNoteOf(facts: MoveFacts): string | null {
  const hasTurn = facts.activeTurns.length > 0;
  const hasShell = facts.runningShells.length > 0;
  if (hasTurn && hasShell) {
    return "Running shells stop when the move starts. Active turns must finish or be stopped.";
  }
  if (hasShell) {
    return "Running shells stop when the move starts.";
  }
  if (hasTurn) {
    return "Active turns must finish or be stopped once the move starts.";
  }
  return null;
}

function noAccountNote(without: readonly MoveChat[]): ReadonlyArray<string> {
  if (without.length === 0) return [];
  return [
    `${listWords(without.map((chat) => chat.title))} will ask for a model on ${without.length === 1 ? "its" : "their"} next message.`,
  ];
}

function offlineNotesOf(
  inputs: MoveFacts,
  moving: ReadonlyArray<MoveChat>,
): ReadonlyArray<string> {
  return inputs.work.flatMap((source) => {
    const count = moving.filter((chat) => chat.hostId === source.hostId).length;
    if (count === 0) return [];
    const subject =
      count === 1 ? "Its bot moves" : `Its ${String(count)} bots move`;
    if (source.state === "outdated") {
      return [
        `${source.label} needs an update — ${subject.toLowerCase()} from the last synced copy.`,
      ];
    }
    if (source.state === "off" && inputs.direction !== "personal-to-team") {
      return [
        `${source.label} is offline — ${subject.toLowerCase()} from the last synced copy.`,
      ];
    }
    return [];
  });
}

function clashReason(facts: MoveFacts, chatId: string): string {
  const byOwner = new Map<string, string>();
  for (const tree of facts.trees) {
    for (const chat of tree.members)
      if (chat.chatId === chatId) byOwner.set(chat.ownerUserId, chat.title);
  }
  const bot =
    byOwner.size === 1 ? `“${[...byOwner.values()][0]}”` : "A bot in this task";
  return `${bot} can't move: its ID is already in use.`;
}

function buildPrivateOverview(
  facts: MoveFacts,
  destination: DestinationMeta,
): PrivateOverview | null {
  const privateTrees = facts.trees.filter(
    (tree) => tree.root.isPrivate && tree.fate.kind !== "already-at-target",
  );
  const privateUnderShared = facts.trees
    .filter(inMovePreview)
    .reduce((count, tree) => count + tree.privateChildren, 0);
  const hasPrivateTrees = privateTrees.length > 0;
  const hasUnderShared = privateUnderShared > 0 && !destination.person;
  if (!hasPrivateTrees && !hasUnderShared) return null;
  const movingCount = privateTrees.filter(inMovePreview).length;
  const stayingCount = privateTrees.length - movingCount;
  let summaryLine: string;
  if (!hasPrivateTrees) {
    summaryLine = "Private sub-bots move with their parent";
  } else if (movingCount === 0) {
    summaryLine = `${plural(stayingCount, "private bot", "private bots")} ${stayingCount === 1 ? "stays" : "stay"} with you`;
  } else if (stayingCount === 0) {
    summaryLine =
      movingCount === 1
        ? "1 private bot moves"
        : `All ${String(movingCount)} private bots move`;
  } else {
    summaryLine = `${plural(movingCount, "private bot", "private bots")} ${movingCount === 1 ? "moves" : "move"}, ${String(stayingCount)} ${stayingCount === 1 ? "stays" : "stay"} with you`;
  }

  const privateUnderSharedWarning = hasUnderShared
    ? `${plural(privateUnderShared, "private sub-bot", "private sub-bots")} under shared bots will move and become visible to ${facts.teamName}.`
    : null;

  return {
    summaryLine,
    privateUnderSharedWarning,
    privateBots: privateTrees.map((tree) => {
      const { root, members, problems } = tree;
      const large = problems.find((problem) => problem.reason === "too-large");
      const subs = members.length - 1;
      const ticked =
        inMovePreview(tree) ||
        (tree.fate.kind === "stays" && tree.fate.reason === "choice");
      const clash = ticked
        ? undefined
        : members.find((chat) => facts.clashingIds.has(chat.chatId));
      let refusal = clash ? clashReason(facts, clash.chatId) : null;
      if (large)
        refusal = `${large.chat === root ? "Its" : `${large.chat.title}'s`} history is too large to move (${formatSize(large.historyBytes)}).`;
      return {
        chatId: root.chatId,
        title:
          subs === 0
            ? root.title
            : `${root.title} (+ ${plural(subs, "worker chat", "worker chats")})`,
        ticked,
        refusal,
      };
    }),
    tickSub: `Everyone in ${facts.teamName} will be able to read selected bots.`,
  };
}

function noTargetBlocker(
  teamName: string,
  notInPersonal: readonly string[],
  destination: DestinationMeta,
): string {
  const local = destination.person ? notInPersonal : [];
  if (local.length === 0) {
    return destination.person
      ? "You have no computers or sandboxes in Personal yet. Add one first, then move."
      : `${teamName} has no computers or sandboxes yet. Add one first, then move.`;
  }
  const names = listWords(local);
  return local.length === 1
    ? `${names} is on but not in Personal. On that computer, open Settings, go to Getting started and choose Move this computer to Personal. Then move.`
    : `${names} are on but not in Personal. On one of them, open Settings, go to Getting started and choose Move this computer to Personal. Then move.`;
}

function chatBlockers(facts: MoveFacts, clash: string | null): string[] {
  const large: string[] = [];
  const settling: string[] = [];
  const stuck: string[] = [];
  const sync: string[] = [];
  const labels = new Map(
    facts.work.map((source) => [source.hostId, source.label]),
  );
  for (const missing of facts.ready.missing) {
    if (missing.kind !== "chat") continue;
    const { problem } = missing;
    const { title, hostId } = problem.chat;
    const label = labels.get(hostId) ?? "its computer";
    switch (problem.reason) {
      case "too-large":
        large.push(`${title} (${formatSize(problem.historyBytes)})`);
        break;
      case "unknown":
        stuck.push(title);
        break;
      case "kind-unsettled":
        sync.push(
          `${title} hasn't finished syncing from ${label}. Keep ${label} on, then try again.`,
        );
        break;
      case "no-synced-copy":
        sync.push(
          facts.direction !== "personal-to-team"
            ? `${title} has never been synced. Turn ${label} on, then try again.`
            : `${title} has never been synced. Turn ${label} on, or leave it with you.`,
        );
        break;
      case "on-target-computer":
        sync.push(`${title} already runs on ${label}. Pick another computer.`);
        break;
      default:
        settling.push(title);
    }
  }
  return [...groupedBlockers({ large, settling, stuck, clash }), ...sync];
}

function groupedBlockers(groups: {
  readonly large: readonly string[];
  readonly settling: readonly string[];
  readonly stuck: readonly string[];
  readonly clash: string | null;
}): string[] {
  const { large, settling, stuck, clash } = groups;
  const blockers: string[] = [];
  if (large.length > 0) {
    const sizes = listWords(large);
    blockers.push(
      large.length === 1
        ? `${sizes}: its history is too large to move. Delete it or make it private, then move.`
        : `${sizes}: their histories are too large to move. Delete them or make them private, then move.`,
    );
  }
  if (settling.length > 0) {
    blockers.push(
      `${listWords(settling)} ${settling.length === 1 ? "is" : "are"} still syncing. Try again in a moment.`,
    );
  }
  if (clash !== null) blockers.push(clash);
  if (stuck.length > 0) {
    blockers.push(`${listWords(stuck)} can't move right now. Try again later.`);
  }
  return blockers;
}

function blockersOf(
  facts: MoveFacts,
  destination: DestinationMeta,
  moving: readonly MoveChat[],
): string[] {
  const blockers: string[] = [];
  let noTarget: string | null = null;
  const clashing = moving.filter((chat) => facts.clashingIds.has(chat.chatId));
  const movingIds = new Set(clashing.map((chat) => chat.chatId));
  for (const missing of facts.ready.missing) {
    if (missing.kind === "owner-clash" && !movingIds.has(missing.chatId))
      blockers.push(clashReason(facts, missing.chatId));
    if (missing.kind === "refusal")
      blockers.push(taskMoveRefusalSentence(missing.code, facts.teamName));
    if (missing.kind === "target")
      noTarget = noTargetBlocker(
        facts.teamName,
        missing.notInPersonal,
        destination,
      );
  }
  const titles = [...new Set(clashing.map((chat) => chat.title))];
  const clash = titles.length
    ? `${facts.teamName} already has ${listWords(titles)} in this task.`
    : null;
  blockers.push(...chatBlockers(facts, clash));
  if (noTarget !== null) blockers.push(noTarget);
  return [...new Set(blockers)];
}

function computerSubOf(
  target: TargetComputer | null,
  direction: MoveDirection,
  credits: string,
): string | null {
  if (target === null) return null;
  if (isTargetAsleepOrOffline(target)) return "Moving won’t wake it.";
  if (direction === "team-to-person" && !target.sandbox) {
    return `Bots start without folders on ${target.label}.`;
  }
  if (target.sandbox) {
    return `Uses ${credits} while awake.`;
  }
  return null;
}

function buildOfflineChoices(facts: MoveFacts): OfflineChoiceItem[] {
  const labels = new Map(
    facts.work.map((source) => [source.hostId, source.label]),
  );
  return facts.trees.flatMap(({ root, offline }) => {
    if (offline === null) return [];
    const { disabledBy, answer, hostId } = offline;
    let syncDisabledReason: string | null = null;
    if (disabledBy !== null) {
      const label = labels.get(disabledBy.chat.hostId) ?? "a computer";
      syncDisabledReason =
        disabledBy.reason === "no-synced-copy"
          ? `No synced copy on cloud — turn ${label} on, or leave with you.`
          : `Still syncing from ${label} — turn it on, or leave with you.`;
    }
    return [
      {
        chatId: root.chatId,
        title: root.title,
        computerLabel: labels.get(hostId) ?? "a computer",
        publishedAt: root.publishedAt,
        answer: disabledBy !== null && answer === "sync" ? null : answer,
        syncDisabledReason,
      },
    ];
  });
}

function buildExtraBotNotes(
  facts: MoveFacts,
  destination: DestinationMeta,
): readonly string[] {
  const extraNotes = [...noAccountNote(facts.previewMissingAccounts ?? [])];
  const count = facts.trees
    .filter((tree) => tree.fate.kind === "already-at-target")
    .reduce((sum, tree) => sum + tree.members.length, 0);
  if (count > 0) {
    extraNotes.push(
      `${plural(count, "bot is", "bots are")} already on ${destination.computers} and ${count === 1 ? "stays" : "stay"} there.`,
    );
  }
  const othersStaying = facts.otherPrivateChats ?? 0;
  if (othersStaying > 0) {
    extraNotes.push(
      `${plural(othersStaying, "private bot", "private bots")} of other people ${othersStaying === 1 ? "stays" : "stay"} with them.`,
    );
  }
  return extraNotes;
}

/** The current dialog consumes text and a plan together. */
export function buildMoveOverview(
  inputs: MoveInputs,
  choices: MoveChoices,
): MoveOverview {
  return formatMoveOverview(moveFactsOf(inputs, choices));
}

function formatMoveOverview(facts: MoveFacts): MoveOverview {
  const destination = destinationOf(facts);
  const { target, previewSetup, setupSnapshot, draftPlan } = facts;
  const moving = facts.trees
    .filter(inMovePreview)
    .flatMap((tree) => tree.members);
  return {
    target,
    targetOptions: facts.targetOptions.map((candidate): TargetOption => ({
      hostId: candidate.hostId,
      label: candidate.label,
      sandbox: candidate.sandbox,
      statusLabel: targetStatusLabel(candidate),
      dotKind: targetDotKind(candidate),
    })),
    noTargetLabel: destination.person
      ? "No Personal computers available"
      : `No ${facts.teamName} computers available`,
    computerSub: computerSubOf(
      target,
      facts.direction,
      facts.credits === "personal" ? "your credits" : "team credits",
    ),
    access: buildAccessOverview(facts, destination),
    localGit: buildLocalGitSummary(facts.work, moving),
    bots: {
      countLine: botCountLine(moving),
      offlineChoices: buildOfflineChoices(facts),
      offlineNotes: offlineNotesOf(facts, moving),
      freezeStopNote: freezeStopNoteOf(facts),
      extraNotes: buildExtraBotNotes(facts, destination),
    },
    privateSection: buildPrivateOverview(facts, destination),
    setup: previewSetup,
    choicesLeft: facts.ready.missing.filter((item) => item.kind === "choice")
      .length,
    blockers: blockersOf(facts, destination, moving),
    setupSnapshot,
    draftPlan,
    plan: facts.ready.plan,
  };
}
