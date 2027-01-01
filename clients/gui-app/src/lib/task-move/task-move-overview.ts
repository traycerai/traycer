import { foldUnicodeCi } from "@traycer/protocol/common/mysql-unicode-ci";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  EpicMoveSourceFactsResponse,
  EpicMoveSourceFolder,
} from "@traycer/protocol/host/epic/task-move";
import type {
  TaskMovePlan,
  TaskMovePreviewResponse,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import {
  HOST_SANDBOX_STATES,
  hostSandboxStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import { displayPersonName } from "@/lib/identity/person-name";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import {
  buildPreMoveSetup,
  captureMoveSetupSnapshot,
  plural,
  type CapturedMoveSetupSnapshot,
  type DestinationConnectorsRead,
  type DestinationSecretsRead,
  type SetupBotRef,
  type SourceChatDependencies,
  type TaskMoveSetupModel,
} from "./task-move-dependencies";

/**
 * Pure move review model and wire plan builder.
 * Everything rendered in the single-screen review, breadcrumb details view,
 * and `start` payload is derived here so UI and wire state stay aligned.
 */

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
  const name = displayPersonName(names.get(userId));
  return name === null || name === userId ? null : { kind: "person", name };
}

/** People by user id (display names only, never emails) and teams by environment id. */
export function namesOf(
  collaborators: EpicCollaboratorsView | undefined,
  environments: ReadonlyArray<{
    readonly environmentId: string;
    readonly label: string;
  }>,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const person of [
    ...(collaborators?.directUsers ?? []),
    ...(collaborators?.ownerTeam?.members ?? []),
  ]) {
    if (person.userId === null) continue;
    const safe = displayPersonName(person.displayName);
    if (safe === null || safe === person.email.trim()) continue;
    names.set(person.userId, safe);
  }
  for (const environment of environments) {
    names.set(environment.environmentId, environment.label);
  }
  return names;
}

/** One chat of the task as the cloud lists it to the viewer. */
export interface MoveChat {
  readonly chatId: string;
  readonly title: string;
  /** The computer that runs it. */
  readonly hostId: string;
  /** The key that owns it: a person's userId, or an environmentId for a team's chat. */
  readonly ownerUserId: string;
  /** The viewer's own private chat; it moves only when explicitly selected. */
  readonly isPrivate: boolean;
  /** The provider its chat runs on, or `null` when unknown. */
  readonly providerId: string | null;
  /** The chat that spawned it, or `null` for a top-level bot. */
  readonly parentChatId: string | null;
  /** Projected chat kind when the task is open locally, else `null`. */
  readonly chatKind: "bot" | "thread" | "agent" | null;
  /** Saved mascot look when projected locally, else `null`. */
  readonly appearance: ChatAppearance | null;
  /** Last time the chat's host synced it to cloud (epoch ms), or `null` if never synced. */
  readonly publishedAt: number | null;
}

/**
 * One computer that runs the task's chats.
 * - `checking`: its `epic.move.sourceFacts` answer has not arrived.
 * - `off`: unreachable; Personal -> Team asks per tree, Team moves use last synced copy.
 * - `outdated`: cannot serve `epic.move.sourceFacts`; moves from last synced copy.
 * - `error`: reachable, but its `epic.move.sourceFacts` call failed; shows incomplete local warning without forcing offline choices.
 */
export type SourceComputer =
  | {
      readonly hostId: string;
      readonly label: string;
      readonly state: "ok";
      readonly facts: EpicMoveSourceFactsResponse;
    }
  | {
      readonly hostId: string;
      readonly label: string;
      readonly state: "checking" | "off" | "outdated" | "error";
    };

/**
 * A computer or sandbox in the destination environment.
 * Offline computers and suspended/stopped sandboxes are freely selectable:
 * moving is cloud-only and never wakes them.
 */
export interface TargetComputer {
  readonly hostId: string;
  readonly label: string;
  readonly sandbox: boolean;
  /** Providers it holds an account for; `null` while unread or offline. */
  readonly providerIds: ReadonlySet<string> | null;
  readonly off: boolean;
  /** Lifecycle state for sandboxes (`awake`, `suspended`, `stopped`, etc.), `null` for physical computers. */
  readonly sandboxState: string | null;
}

/** User choices in the move review. */
export interface MoveChoices {
  /** `null` lets the review choose the default computer. */
  readonly targetHostId: string | null;
  /** Per top-level chat on an offline Personal computer. */
  readonly offline: Readonly<Partial<Record<string, "sync" | "leave">>>;
  /** Private root chat ids explicitly ticked to move. */
  readonly privateTicked: ReadonlySet<string>;
}

export const INITIAL_MOVE_CHOICES: MoveChoices = {
  targetHostId: null,
  offline: {},
  privateTicked: new Set(),
};

export type MoveDirection =
  | "personal-to-team"
  | "team-to-team"
  | "team-to-person";

export interface MoveDestinationAccess {
  readonly canEdit: boolean;
  readonly transportReadOnly: boolean;
}

export interface MoveInputs {
  readonly direction: MoveDirection;
  /** Destination team name, or `"Personal"` for `team-to-person`. */
  readonly teamName: string;
  /** Destination environment id (team's or recipient's Personal). */
  readonly environmentId: string;
  readonly chats: ReadonlyArray<MoveChat>;
  readonly sources: ReadonlyArray<SourceComputer>;
  readonly targets: ReadonlyArray<TargetComputer>;
  /** Viewer's userId: a move to Personal excludes chats they already own. */
  readonly viewerUserId: string;
  /** `null` until the preview settles. */
  readonly preview: TaskMovePreviewResponse | null;
  /** Display names by userId and team labels by environmentId. */
  readonly names: ReadonlyMap<string, string>;
  /** Online personal computers not yet enrolled in Personal. */
  readonly notInPersonal: ReadonlyArray<string>;
  /** Moving chats currently in an active turn. */
  readonly activeTurnChatIds: ReadonlySet<string>;
  /** Moving chats with running managed shells. */
  readonly runningShellChatIds: ReadonlySet<string>;
  readonly destinationAccess: MoveDestinationAccess;
  readonly destinationSecrets: DestinationSecretsRead;
  /** The service gives the destination's secrets to its computers too. */
  readonly secretsReachComputers: boolean;
  readonly destinationConnectors: DestinationConnectorsRead;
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
  readonly moveLabel: string;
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

function isTargetAsleepOrOffline(target: TargetComputer): boolean {
  if (target.off) return true;
  if (
    target.sandbox &&
    target.sandboxState !== null &&
    target.sandboxState !== "awake"
  ) {
    return true;
  }
  return false;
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
  readonly credits: string;
  readonly moveLabel: string;
  readonly governanceLine: string;
}

function destinationOf(inputs: MoveInputs): DestinationMeta {
  const team = inputs.teamName;
  if (inputs.direction === "team-to-person") {
    return {
      person: true,
      computers: "your computers",
      credits: "your credits",
      moveLabel: "Accept and move",
      governanceLine: "Only you can move it out.",
    };
  }
  return {
    person: false,
    computers: `${team}'s computers`,
    credits: "team credits",
    moveLabel: `Move to ${team}`,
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

/**
 * Picks the destination computer. Any computer or sandbox (including offline
 * computers and suspended/stopped sandboxes) is selectable.
 */
function pickTarget(
  targets: ReadonlyArray<TargetComputer>,
  chosen: string | null,
): TargetComputer | null {
  if (chosen !== null) {
    const named = targets.find((target) => target.hostId === chosen);
    if (named !== undefined) return named;
  }
  const onlinePhysical = targets.find(
    (target) => !isTargetAsleepOrOffline(target) && !target.sandbox,
  );
  if (onlinePhysical !== undefined) return onlinePhysical;
  const onlineSandbox = targets.find(
    (target) => !isTargetAsleepOrOffline(target) && target.sandbox,
  );
  if (onlineSandbox !== undefined) return onlineSandbox;
  const anySandbox = targets.find((target) => target.sandbox);
  if (anySandbox !== undefined) return anySandbox;
  return targets[0] ?? null;
}

interface ChatTree {
  readonly root: MoveChat;
  readonly members: ReadonlyArray<MoveChat>;
}

interface ChatSplit {
  readonly staysOnTeam: ReadonlyArray<MoveChat>;
  readonly candidates: ReadonlyArray<MoveChat>;
  readonly privateTrees: ReadonlyArray<ChatTree>;
  readonly privateUnderShared: number;
  /** Personal -> Team trees with a member on an offline computer. */
  readonly offline: ReadonlyArray<{
    readonly tree: ChatTree;
    readonly hostId: string;
  }>;
  readonly leftChatIds: ReadonlyArray<string>;
  /** Roots sent in `cloudCopyChatIds` on the final plan (answered `sync`, outdated, or Team offline). */
  readonly cloudCopyChatIds: ReadonlyArray<string>;
  /**
   * Roots sent in `cloudCopyChatIds` on `draftPlan` so preview evaluates
   * `no-synced-copy` / `kind-unsettled` for unanswered offline Personal trees.
   */
  readonly draftCloudCopyChatIds: ReadonlyArray<string>;
  readonly moving: ReadonlyArray<MoveChat>;
}

function teamSource(inputs: MoveInputs): boolean {
  return inputs.direction !== "personal-to-team";
}

/** Mirrors `TaskMoveService.chatsOf` stored-parent trees per owner on the server. */
function treesOf(candidates: ReadonlyArray<MoveChat>): ReadonlyArray<ChatTree> {
  const byOwner = new Map<string, Map<string, MoveChat>>();
  for (const chat of candidates) {
    const owned = byOwner.get(chat.ownerUserId) ?? new Map<string, MoveChat>();
    owned.set(foldUnicodeCi(chat.chatId, "collapse"), chat);
    byOwner.set(chat.ownerUserId, owned);
  }
  const rootOf = (chat: MoveChat): MoveChat => {
    const owned = byOwner.get(chat.ownerUserId);
    let current = chat;
    const seen = new Set<string>();
    while (current.parentChatId !== null && !seen.has(current.chatId)) {
      seen.add(current.chatId);
      const parent = owned?.get(
        foldUnicodeCi(current.parentChatId, "collapse"),
      );
      if (parent === undefined) break;
      current = parent;
    }
    return current;
  };
  const trees = new Map<string, { root: MoveChat; members: MoveChat[] }>();
  for (const chat of candidates) {
    const root = rootOf(chat);
    const key = `${root.ownerUserId}\n${root.chatId}`;
    const tree = trees.get(key) ?? { root, members: [] };
    tree.members.push(chat);
    trees.set(key, tree);
  }
  return [...trees.values()];
}

function hostStates(inputs: MoveInputs): {
  readonly offHosts: ReadonlySet<string>;
  readonly copyHosts: ReadonlySet<string>;
} {
  const asks = !teamSource(inputs);
  const offHosts = new Set<string>();
  const copyHosts = new Set<string>();
  for (const source of inputs.sources) {
    if (source.state === "outdated") copyHosts.add(source.hostId);
    if (source.state !== "off") continue;
    if (asks) offHosts.add(source.hostId);
    else copyHosts.add(source.hostId);
  }
  return { offHosts, copyHosts };
}

function splitChats(inputs: MoveInputs, choices: MoveChoices): ChatSplit {
  const { offHosts, copyHosts } = hostStates(inputs);
  const staysWithTarget = (chat: MoveChat): boolean =>
    chat.ownerUserId ===
    (inputs.direction === "team-to-person"
      ? inputs.viewerUserId
      : inputs.environmentId);
  const staysOnTeam = inputs.chats.filter(staysWithTarget);
  const candidates = inputs.chats.filter((chat) => !staysWithTarget(chat));
  const trees = treesOf(candidates);
  const privateTrees = trees.filter((tree) => tree.root.isPrivate);
  const wanted = trees.filter(
    (tree) =>
      !tree.root.isPrivate || choices.privateTicked.has(tree.root.chatId),
  );
  const offline = wanted.flatMap((tree) => {
    const off = tree.members.find((chat) => offHosts.has(chat.hostId));
    return off === undefined ? [] : [{ tree, hostId: off.hostId }];
  });
  const answerOf = (rootId: string) => choices.offline[rootId];
  const offRoots = new Set(offline.map((entry) => entry.tree.root.chatId));
  const movingTrees = wanted.filter(
    (tree) =>
      !offRoots.has(tree.root.chatId) || answerOf(tree.root.chatId) !== "leave",
  );
  const cloudCopyChatIds = movingTrees
    .filter(
      (tree) =>
        tree.members.some((chat) => copyHosts.has(chat.hostId)) ||
        (offRoots.has(tree.root.chatId) &&
          answerOf(tree.root.chatId) === "sync"),
    )
    .map((tree) => tree.root.chatId);
  const draftCloudCopyChatIds = movingTrees
    .filter(
      (tree) =>
        tree.members.some((chat) => copyHosts.has(chat.hostId)) ||
        offRoots.has(tree.root.chatId),
    )
    .map((tree) => tree.root.chatId);
  return {
    staysOnTeam,
    candidates,
    privateTrees,
    privateUnderShared: movingTrees
      .filter((tree) => !tree.root.isPrivate)
      .reduce(
        (sum, tree) =>
          sum + tree.members.filter((chat) => chat.isPrivate).length,
        0,
      ),
    offline,
    leftChatIds: offline
      .filter((entry) => answerOf(entry.tree.root.chatId) === "leave")
      .map((entry) => entry.tree.root.chatId),
    cloudCopyChatIds,
    draftCloudCopyChatIds,
    moving: movingTrees.flatMap((tree) => tree.members),
  };
}

const HOST_UNPUSHED_COMMIT_CAP = 100;

function hostChatKey(hostId: string, chatId: string): string {
  return `${hostId}\n${chatId}`;
}

/**
 * Collects proven secret and MCP server dependencies from reachable source
 * computers strictly matched by `(source.hostId, chat.chatId)` so sealed copies
 * on another computer never pollute a moving chat's setup facts.
 */
function sourceFactsByChatIdOf(
  sources: ReadonlyArray<SourceComputer>,
  movingChatKeys: ReadonlySet<string>,
): ReadonlyMap<string, SourceChatDependencies> {
  const map = new Map<string, SourceChatDependencies>();
  for (const source of sources) {
    if (source.state !== "ok") continue;
    for (const chat of source.facts.chats) {
      if (!movingChatKeys.has(hostChatKey(source.hostId, chat.chatId))) {
        continue;
      }
      const existing = map.get(chat.chatId);
      if (existing === undefined) {
        map.set(chat.chatId, {
          requestedSecrets: chat.requestedSecrets,
          mcpServers: chat.mcpServers,
        });
      } else {
        map.set(chat.chatId, {
          requestedSecrets: [
            ...new Set([
              ...existing.requestedSecrets,
              ...chat.requestedSecrets,
            ]),
          ],
          mcpServers: [...existing.mcpServers, ...chat.mcpServers],
        });
      }
    }
  }
  return map;
}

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
  source: Extract<SourceComputer, { readonly state: "ok" }>,
  movingChatKeys: ReadonlySet<string>,
  workspaces: Map<string, MutableWorkspaceGit>,
): void {
  const referencedPaths = new Set<string>();
  for (const chat of source.facts.chats) {
    if (!movingChatKeys.has(hostChatKey(source.hostId, chat.chatId))) continue;
    for (const folderPath of chat.folderPaths) referencedPaths.add(folderPath);
  }
  const foldersByPath = new Map<string, EpicMoveSourceFolder>(
    source.facts.folders.map((folder) => [folder.folderPath, folder]),
  );
  for (const folderPath of referencedPaths) {
    const folder = foldersByPath.get(folderPath);
    if (folder === undefined) continue;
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
  sources: ReadonlyArray<SourceComputer>,
  moving: ReadonlyArray<MoveChat>,
): LocalGitSummary | null {
  const movingChatKeys = new Set(
    moving.map((chat) => hostChatKey(chat.hostId, chat.chatId)),
  );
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
      accumulateSourceGitFacts(source, movingChatKeys, workspaces);
      if (source.facts.truncated) {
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
  losses: TaskMovePreviewResponse["losesAccess"],
  names: ReadonlyMap<string, string>,
): {
  readonly subjects: ReadonlyArray<AccessLossSubject>;
  readonly hasLink: boolean;
} {
  const subjects: AccessLossSubject[] = [];
  const seenLabels = new Set<string>();
  const unnamedPersonIds = new Set<string>();
  let hasLink = false;

  const pushSubject = (label: string, isPlural: boolean): void => {
    if (seenLabels.has(label)) return;
    seenLabels.add(label);
    subjects.push({ label, plural: isPlural });
  };

  for (const loss of losses) {
    if (loss.kind === "link") {
      hasLink = true;
    } else if (loss.kind === "person") {
      const safe = displayPersonName(names.get(loss.userId));
      if (safe !== null) pushSubject(safe, false);
      else unnamedPersonIds.add(loss.userId);
    } else if (loss.kind === "team") {
      pushSubject(names.get(loss.environmentId) ?? "another team", false);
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

  return { subjects, hasLink };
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
  inputs: MoveInputs,
  destination: DestinationMeta,
): AccessOverview {
  const { subjects, hasLink } = collectAccessLossSubjects(
    inputs.preview?.losesAccess ?? [],
    inputs.names,
  );
  const lossLine = accessLossLine(subjects, hasLink);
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

function freezeStopNoteOf(input: {
  readonly moving: ReadonlyArray<MoveChat>;
  readonly allChats: ReadonlyArray<MoveChat>;
  readonly activeTurnChatIds: ReadonlySet<string>;
  readonly runningShellChatIds: ReadonlySet<string>;
}): string | null {
  const { moving, allChats, activeTurnChatIds, runningShellChatIds } = input;
  const freezingHosts = new Set(moving.map((chat) => chat.hostId));
  const hasTurn = moving.some((chat) => activeTurnChatIds.has(chat.chatId));
  const hasShell = allChats.some(
    (chat) =>
      freezingHosts.has(chat.hostId) && runningShellChatIds.has(chat.chatId),
  );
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

function noAccountNote(
  moving: ReadonlyArray<MoveChat>,
  target: TargetComputer | null,
): ReadonlyArray<string> {
  const accounts = target?.providerIds ?? null;
  if (accounts === null) return [];
  const without = moving.filter(
    (chat) => chat.providerId !== null && !accounts.has(chat.providerId),
  );
  if (without.length === 0) return [];
  return [
    `${listWords(without.map((chat) => chat.title))} will ask for a model on ${without.length === 1 ? "its" : "their"} next message.`,
  ];
}

function offlineNotesOf(
  inputs: MoveInputs,
  moving: ReadonlyArray<MoveChat>,
): ReadonlyArray<string> {
  return inputs.sources.flatMap((source) => {
    const count = moving.filter((chat) => chat.hostId === source.hostId).length;
    if (count === 0) return [];
    const subject =
      count === 1 ? "Its bot moves" : `Its ${String(count)} bots move`;
    if (source.state === "outdated") {
      return [
        `${source.label} needs an update — ${subject.toLowerCase()} from the last synced copy.`,
      ];
    }
    if (source.state === "off" && teamSource(inputs)) {
      return [
        `${source.label} is offline — ${subject.toLowerCase()} from the last synced copy.`,
      ];
    }
    return [];
  });
}

function buildPrivateOverview(input: {
  readonly split: ChatSplit;
  readonly choices: MoveChoices;
  readonly tooLarge: ReadonlyMap<string, number>;
  readonly inputs: MoveInputs;
  readonly destination: DestinationMeta;
}): PrivateOverview | null {
  const { split, choices, tooLarge, inputs, destination } = input;
  const hasPrivateTrees = split.privateTrees.length > 0;
  const hasUnderShared = split.privateUnderShared > 0 && !destination.person;
  if (!hasPrivateTrees && !hasUnderShared) return null;

  const moving = new Set(split.moving);
  const movingCount = split.privateTrees.filter((tree) =>
    moving.has(tree.root),
  ).length;
  const stayingCount = split.privateTrees.length - movingCount;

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
    ? `${plural(split.privateUnderShared, "private sub-bot", "private sub-bots")} under shared bots will move and become visible to ${inputs.teamName}.`
    : null;

  return {
    summaryLine,
    privateUnderSharedWarning,
    privateBots: split.privateTrees.map(({ root, members }) => {
      const large = members.find((chat) => tooLarge.has(chat.chatId));
      const bytes =
        large === undefined ? undefined : tooLarge.get(large.chatId);
      const subs = members.length - 1;
      return {
        chatId: root.chatId,
        title:
          subs === 0
            ? root.title
            : `${root.title} (+ ${plural(subs, "worker chat", "worker chats")})`,
        ticked: choices.privateTicked.has(root.chatId),
        refusal:
          large === undefined || bytes === undefined
            ? null
            : `${large === root ? "Its" : `${large.title}'s`} history is too large to move (${formatSize(bytes)}).`,
      };
    }),
    tickSub: `Everyone in ${inputs.teamName} will be able to read selected bots.`,
  };
}

interface BlockingChatGroups {
  readonly tooLarge: ReadonlyMap<string, number>;
  readonly unsettled: ReadonlySet<string>;
  readonly held: ReadonlySet<string>;
  readonly unknown: ReadonlySet<string>;
  readonly noSyncedCopy: ReadonlySet<string>;
  readonly kindUnsettled: ReadonlySet<string>;
  readonly onTarget: ReadonlySet<string>;
}

function blockingChatGroups(inputs: MoveInputs): BlockingChatGroups {
  const tooLarge = new Map<string, number>();
  const unsettled = new Set<string>();
  const held = new Set<string>();
  const unknown = new Set<string>();
  const noSyncedCopy = new Set<string>();
  const kindUnsettled = new Set<string>();
  const onTarget = new Set<string>();
  for (const blocking of inputs.preview?.blockingChats ?? []) {
    if (blocking.reason === "too-large") {
      tooLarge.set(blocking.chatId, blocking.historyBytes);
    } else if (blocking.reason === "unknown") {
      unknown.add(blocking.chatId);
    } else if (blocking.reason === "owner-clash") {
      held.add(blocking.chatId);
    } else if (blocking.reason === "no-synced-copy") {
      noSyncedCopy.add(blocking.chatId);
    } else if (blocking.reason === "kind-unsettled") {
      kindUnsettled.add(blocking.chatId);
    } else if (blocking.reason === "on-target-computer") {
      onTarget.add(blocking.chatId);
    } else {
      unsettled.add(blocking.chatId);
    }
  }
  return {
    tooLarge,
    unsettled,
    held,
    unknown,
    noSyncedCopy,
    kindUnsettled,
    onTarget,
  };
}

function noTargetBlocker(
  inputs: MoveInputs,
  destination: DestinationMeta,
): string {
  const local = destination.person ? inputs.notInPersonal : [];
  if (local.length === 0) {
    return destination.person
      ? "You have no computers or sandboxes in Personal yet. Add one first, then move."
      : `${inputs.teamName} has no computers or sandboxes yet. Add one first, then move.`;
  }
  const names = listWords(local);
  return local.length === 1
    ? `${names} is on but not in Personal. On that computer, open Settings, go to Getting started and choose Move this computer to Personal. Then move.`
    : `${names} are on but not in Personal. On one of them, open Settings, go to Getting started and choose Move this computer to Personal. Then move.`;
}

function chatSyncBlockers(input: {
  readonly inputs: MoveInputs;
  readonly moving: ReadonlyArray<MoveChat>;
  readonly groups: BlockingChatGroups;
  readonly inlineHandledSyncChatIds: ReadonlySet<string>;
}): string[] {
  const { inputs, moving, groups, inlineHandledSyncChatIds } = input;
  const blockers: string[] = [];
  const sourceLabel = (hostId: string) =>
    inputs.sources.find((s) => s.hostId === hostId)?.label ?? "its computer";

  for (const chat of moving) {
    if (
      groups.kindUnsettled.has(chat.chatId) &&
      !inlineHandledSyncChatIds.has(chat.chatId)
    ) {
      const label = sourceLabel(chat.hostId);
      blockers.push(
        `${chat.title} hasn't finished syncing from ${label}. Keep ${label} on, then try again.`,
      );
    }
    if (
      groups.noSyncedCopy.has(chat.chatId) &&
      !inlineHandledSyncChatIds.has(chat.chatId)
    ) {
      const label = sourceLabel(chat.hostId);
      blockers.push(
        teamSource(inputs)
          ? `${chat.title} has never been synced. Turn ${label} on, then try again.`
          : `${chat.title} has never been synced. Turn ${label} on, or leave it with you.`,
      );
    }
    if (groups.onTarget.has(chat.chatId)) {
      const label = sourceLabel(chat.hostId);
      blockers.push(
        `${chat.title} already runs on ${label}. Pick another computer.`,
      );
    }
  }
  return blockers;
}

function blockersOf(input: {
  readonly inputs: MoveInputs;
  readonly moving: ReadonlyArray<MoveChat>;
  readonly target: TargetComputer | null;
  readonly groups: BlockingChatGroups;
  readonly inlineHandledSyncChatIds: ReadonlySet<string>;
  readonly destination: DestinationMeta;
}): ReadonlyArray<string> {
  const {
    inputs,
    moving,
    target,
    groups,
    inlineHandledSyncChatIds,
    destination,
  } = input;
  const blockers = (inputs.preview?.refusals ?? []).map((code) =>
    taskMoveRefusalSentence(code, inputs.teamName),
  );
  const large = moving.filter((chat) => groups.tooLarge.has(chat.chatId));
  if (large.length > 0) {
    const sizes = listWords(
      large.map(
        (chat) =>
          `${chat.title} (${formatSize(groups.tooLarge.get(chat.chatId) ?? 0)})`,
      ),
    );
    blockers.push(
      large.length === 1
        ? `${sizes}: its history is too large to move. Delete it or make it private, then move.`
        : `${sizes}: their histories are too large to move. Delete them or make them private, then move.`,
    );
  }
  const settling = moving.filter((chat) => groups.unsettled.has(chat.chatId));
  if (settling.length > 0) {
    blockers.push(
      `${listWords(settling.map((chat) => chat.title))} ${settling.length === 1 ? "is" : "are"} still syncing. Try again in a moment.`,
    );
  }
  const clashing = moving.filter((chat) => groups.held.has(chat.chatId));
  if (clashing.length > 0) {
    blockers.push(
      `${inputs.teamName} already has ${listWords(clashing.map((chat) => chat.title))} in this task.`,
    );
  }
  const stuck = moving.filter((chat) => groups.unknown.has(chat.chatId));
  if (stuck.length > 0) {
    blockers.push(
      `${listWords(stuck.map((chat) => chat.title))} can't move right now. Try again later.`,
    );
  }
  blockers.push(
    ...chatSyncBlockers({ inputs, moving, groups, inlineHandledSyncChatIds }),
  );
  if (target === null) {
    blockers.push(noTargetBlocker(inputs, destination));
  }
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

function buildOfflineChoices(input: {
  readonly offline: ChatSplit["offline"];
  readonly choices: MoveChoices;
  readonly groups: BlockingChatGroups;
  readonly sources: ReadonlyArray<SourceComputer>;
}): {
  readonly offlineChoices: ReadonlyArray<OfflineChoiceItem>;
  readonly inlineHandledSyncChatIds: ReadonlySet<string>;
} {
  const sourceLabels = new Map(
    input.sources.map((source) => [source.hostId, source.label]),
  );
  const inlineHandledSyncChatIds = new Set<string>();
  const offlineChoices = input.offline.map(({ tree, hostId }) => {
    const computerLabel = sourceLabels.get(hostId) ?? "a computer";
    const rawAnswer = input.choices.offline[tree.root.chatId] ?? null;
    const missing = tree.members.find((chat) =>
      input.groups.noSyncedCopy.has(chat.chatId),
    );
    const blocker =
      missing ??
      tree.members.find((chat) => input.groups.kindUnsettled.has(chat.chatId));
    let syncDisabledReason: string | null = null;
    if (blocker !== undefined) {
      const label = sourceLabels.get(blocker.hostId) ?? "a computer";
      syncDisabledReason =
        missing !== undefined
          ? `No synced copy on cloud — turn ${label} on, or leave with you.`
          : `Still syncing from ${label} — turn it on, or leave with you.`;
    }
    if (syncDisabledReason !== null && rawAnswer !== "sync") {
      for (const member of tree.members) {
        inlineHandledSyncChatIds.add(member.chatId);
      }
    }
    const answer =
      syncDisabledReason !== null && rawAnswer === "sync" ? null : rawAnswer;
    return {
      chatId: tree.root.chatId,
      title: tree.root.title,
      computerLabel,
      publishedAt: tree.root.publishedAt,
      answer,
      syncDisabledReason,
    };
  });
  return { offlineChoices, inlineHandledSyncChatIds };
}

function buildExtraBotNotes(input: {
  readonly inputs: MoveInputs;
  readonly split: ChatSplit;
  readonly target: TargetComputer | null;
  readonly destination: DestinationMeta;
}): ReadonlyArray<string> {
  const { inputs, split, target, destination } = input;
  const extraNotes: string[] = [...noAccountNote(split.moving, target)];
  if (split.staysOnTeam.length > 0) {
    const count = split.staysOnTeam.length;
    extraNotes.push(
      `${plural(count, "bot is", "bots are")} already on ${destination.computers} and ${count === 1 ? "stays" : "stay"} there.`,
    );
  }
  const ownStaying = split.candidates.length - split.moving.length;
  const othersStaying = Math.max(
    0,
    (inputs.preview?.stayingChats ?? 0) - ownStaying,
  );
  if (othersStaying > 0) {
    extraNotes.push(
      `${plural(othersStaying, "private bot", "private bots")} of other people ${othersStaying === 1 ? "stays" : "stay"} with them.`,
    );
  }
  return extraNotes;
}

/**
 * Pure single-screen review model and move plan builder.
 */
export function buildMoveOverview(
  inputs: MoveInputs,
  choices: MoveChoices,
): MoveOverview {
  const destination = destinationOf(inputs);
  const split = splitChats(inputs, choices);
  const target = pickTarget(inputs.targets, choices.targetHostId);
  const groups = blockingChatGroups(inputs);
  const { offlineChoices, inlineHandledSyncChatIds } = buildOfflineChoices({
    offline: split.offline,
    choices,
    groups,
    sources: inputs.sources,
  });

  const choicesLeft = offlineChoices.filter(
    (item) => item.answer === null,
  ).length;
  const blockers = blockersOf({
    inputs,
    moving: split.moving,
    target,
    groups,
    inlineHandledSyncChatIds,
    destination,
  });

  const movingChatKeys = new Set(
    split.moving.map((chat) => hostChatKey(chat.hostId, chat.chatId)),
  );
  const sourceFactsByChatId = sourceFactsByChatIdOf(
    inputs.sources,
    movingChatKeys,
  );
  const movingBots: SetupBotRef[] = split.moving.map((chat) => ({
    chatId: chat.chatId,
    title: chat.title,
    appearance: chat.appearance,
  }));

  const setup = buildPreMoveSetup({
    movingBots,
    sourceFactsByChatId,
    bindingImpacts: inputs.preview?.bindingImpacts ?? [],
    destination: {
      label: inputs.teamName,
      kind: destination.person ? "personal" : "team",
      canEdit: inputs.destinationAccess.canEdit,
      transportReadOnly: inputs.destinationAccess.transportReadOnly,
      targetHost:
        target === null
          ? null
          : {
              label: target.label,
              sandbox: target.sandbox,
            },
      secretsReachComputers: inputs.secretsReachComputers,
    },
    destinationSecrets: inputs.destinationSecrets,
    destinationConnectors: inputs.destinationConnectors,
  });

  const setupSnapshot = captureMoveSetupSnapshot({
    movingBots,
    sourceFactsByChatId,
  });

  const draftPlan: TaskMovePlan | null =
    target === null
      ? null
      : {
          to: destination.person
            ? { kind: "personal" }
            : { kind: "team", environmentId: inputs.environmentId },
          targetHostId: target.hostId,
          privateChatIds: split.moving
            .filter((chat) => choices.privateTicked.has(chat.chatId))
            .map((chat) => chat.chatId),
          leaveChatIds: [...split.leftChatIds],
          cloudCopyChatIds: [...split.draftCloudCopyChatIds],
        };

  const ready =
    inputs.preview !== null && choicesLeft === 0 && blockers.length === 0;
  const sortedTargets = [
    ...inputs.targets.filter(
      (candidate) => !isTargetAsleepOrOffline(candidate),
    ),
    ...inputs.targets.filter((candidate) => isTargetAsleepOrOffline(candidate)),
  ];

  return {
    target,
    targetOptions: sortedTargets.map((candidate): TargetOption => ({
      hostId: candidate.hostId,
      label: candidate.label,
      sandbox: candidate.sandbox,
      statusLabel: targetStatusLabel(candidate),
      dotKind: targetDotKind(candidate),
    })),
    noTargetLabel: destination.person
      ? "No Personal computers available"
      : `No ${inputs.teamName} computers available`,
    computerSub: computerSubOf(target, inputs.direction, destination.credits),
    access: buildAccessOverview(inputs, destination),
    localGit: buildLocalGitSummary(inputs.sources, split.moving),
    bots: {
      countLine: botCountLine(split.moving),
      offlineChoices,
      offlineNotes: offlineNotesOf(inputs, split.moving),
      freezeStopNote: freezeStopNoteOf({
        moving: split.moving,
        allChats: inputs.chats,
        activeTurnChatIds: inputs.activeTurnChatIds,
        runningShellChatIds: inputs.runningShellChatIds,
      }),
      extraNotes: buildExtraBotNotes({ inputs, split, target, destination }),
    },
    privateSection: buildPrivateOverview({
      split,
      choices,
      tooLarge: groups.tooLarge,
      inputs,
      destination,
    }),
    setup,
    choicesLeft,
    blockers,
    moveLabel: destination.moveLabel,
    setupSnapshot,
    draftPlan,
    plan:
      ready && draftPlan !== null
        ? { ...draftPlan, cloudCopyChatIds: [...split.cloudCopyChatIds] }
        : null,
  };
}
