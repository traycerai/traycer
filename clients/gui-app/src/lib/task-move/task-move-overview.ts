import type {
  EpicMoveFolderLimit,
  EpicMoveSourceFactsResponse,
  EpicMoveSourceFolder,
} from "@traycer/protocol/host/epic/task-move";
import type {
  TaskMovePlan,
  TaskMovePreviewResponse,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";

/**
 * The move overview, worked out from what the app read: the task's chats,
 * what each of the person's computers said about them, the target team's
 * computers and the server's preview. Everything the overview draws and the
 * plan `start` sends come from here, so the two never disagree.
 */

/** People by user id and teams by environment id, as the task names them. */
export function namesOf(
  collaborators: EpicCollaboratorsView | undefined,
  environments: ReadonlyArray<{
    readonly environmentId: string;
    readonly label: string;
  }>,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  // The owning team's members too: a request names the member it asks.
  for (const person of [
    ...(collaborators?.directUsers ?? []),
    ...(collaborators?.ownerTeam?.members ?? []),
  ]) {
    // People are named by display name only, never by email.
    if (person.userId === null || person.displayName.length === 0) continue;
    names.set(person.userId, person.displayName);
  }
  for (const environment of environments) {
    names.set(environment.environmentId, environment.label);
  }
  return names;
}

/** One chat of the task as the cloud lists it to the person. */
export interface MoveChat {
  readonly chatId: string;
  readonly title: string;
  /** The computer that runs it. */
  readonly hostId: string;
  /** The key that owns it: a person's, or an environment's for a team's agent. */
  readonly ownerUserId: string;
  /** The person's own private chat; it moves only if ticked. */
  readonly isPrivate: boolean;
  /** The provider its agent runs on, `null` when this app cannot tell. */
  readonly providerId: string | null;
  /** The agent that started it, `null` for a top-level agent. */
  readonly parentChatId: string | null;
}

/**
 * One of the person's computers that runs the task's chats.
 * - `checking`: its answer has not arrived.
 * - `off`: it did not answer; its chats wait for a choice.
 * - `outdated`: it cannot take part; its chats move from their last synced copy.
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
      readonly state: "checking" | "off" | "outdated";
    };

/**
 * A computer of the target team. `off`: it is not on now; it can take a move
 * that brings it no folder, and its agents arrive when it is next on.
 * `clonePaths`: each repo (by
 * `owner/repo`) a physical computer already holds and where; `null` while
 * that read is out. A sandbox clones what it needs.
 */
export interface TargetComputer {
  readonly hostId: string;
  readonly label: string;
  readonly sandbox: boolean;
  readonly clonePaths: ReadonlyMap<string, string> | null;
  /** Providers it holds an account for; `null` while unread or unknown. */
  readonly providerIds: ReadonlySet<string> | null;
  readonly off: boolean;
}

/** The answers the person gave. Every field starts empty. */
export interface MoveChoices {
  /** `null`: the computer the overview picks. */
  readonly targetHostId: string | null;
  /** Per folder key: bring its code, or move its agents without it. */
  readonly folders: Readonly<Partial<Record<string, "bring" | "leave">>>;
  /** Per chat on a switched-off computer. */
  readonly offline: Readonly<Partial<Record<string, "sync" | "leave">>>;
  readonly privateTicked: ReadonlySet<string>;
  readonly bringUnpushedWork: boolean;
}

export const INITIAL_MOVE_CHOICES: MoveChoices = {
  targetHostId: null,
  folders: {},
  offline: {},
  privateTicked: new Set(),
  bringUnpushedWork: true,
};

/**
 * Who owns the task now and who takes it. A team's task (`team-to-team`,
 * `team-to-person`) moves every chat the team can see from whichever computer
 * runs it; one this app cannot reach moves from its last synced copy.
 */
export type MoveDirection =
  | "personal-to-team"
  | "team-to-team"
  | "team-to-person";

export interface MoveInputs {
  readonly direction: MoveDirection;
  /** The team that takes the task; "Personal" for `team-to-person`. */
  readonly teamName: string;
  /** The environment whose computers can take it: the team's, or the person's own. */
  readonly environmentId: string;
  readonly chats: ReadonlyArray<MoveChat>;
  readonly sources: ReadonlyArray<SourceComputer>;
  readonly targets: ReadonlyArray<TargetComputer>;
  /** The viewer's user id: a move to Personal leaves the chats they already own. */
  readonly viewerUserId: string;
  /** `null` until the first preview answers. */
  readonly preview: TaskMovePreviewResponse | null;
  /** Names for the people and teams the preview says lose access. */
  readonly names: ReadonlyMap<string, string>;
  /**
   * A move to Personal: the person's computers that are on but not in
   * Personal yet, by name. They cannot take the task until moved there.
   */
  readonly notInPersonal: ReadonlyArray<string>;
}

/** A question the person must answer before the move can start. */
export type MoveChoiceRow =
  | {
      readonly kind: "offline-agent";
      readonly chatId: string;
      readonly question: string;
      readonly computerLabel: string;
      readonly leaveSub: string;
      readonly answer: "sync" | "leave" | null;
    }
  | {
      readonly kind: "no-remote";
      readonly folderKey: string;
      readonly question: string;
      readonly copyLabel: string;
      readonly copySub: string;
      readonly leaveLabel: string;
      readonly leaveSub: string;
      readonly answer: "bring" | "leave" | null;
    }
  | {
      readonly kind: "repo-missing";
      readonly folderKey: string;
      readonly question: string;
      /** A sandbox that would clone it, or `null`. */
      readonly sandbox: {
        readonly hostId: string;
        readonly label: string;
        /** What picking it means: "It clones the repo, and uses …". */
        readonly sub: string;
      } | null;
      readonly withoutCodeSub: string;
      readonly addFirst: string;
      readonly answer: "leave" | null;
    }
  | {
      readonly kind: "folder-busy";
      readonly folderKey: string;
      readonly question: string;
      readonly finishFirst: string;
      readonly answer: "leave" | null;
    };

interface PrivateAgentRow {
  readonly chatId: string;
  /** Its title, with its sub-agents counted: they move with it. */
  readonly title: string;
  readonly ticked: boolean;
  /** Why it cannot be ticked, or `null`. */
  readonly refusal: string | null;
}

export interface FolderRow {
  readonly folderKey: string;
  /** Its repository's name; with `copyName`, the parts of `name`. */
  readonly repositoryName: string;
  /** The copy it is of its repository (its branch), or `null`. */
  readonly copyName: string | null;
  /**
   * What an answer on this row is filed under: its workspace's key for a
   * question about the whole repository, else `folderKey`.
   */
  readonly answerKey: string;
  readonly name: string;
  readonly sub: string;
  /** What happens to it on the target, or `null` while it waits for a choice. */
  readonly value: string | null;
  /** The path on the target computer, drawn as code. */
  readonly isPath: boolean;
  /** The person's answer, when `options` offers one. */
  readonly answer: "bring" | "leave" | null;
  readonly options: ReadonlyArray<{
    readonly answer: "bring" | "leave";
    readonly label: string;
  }>;
}

interface TargetOption {
  readonly hostId: string;
  readonly label: string;
  readonly note: string;
  /** `false`: shown, but cannot be picked. */
  readonly pickable: boolean;
}

export interface MoveOverview {
  readonly target: TargetComputer | null;
  readonly targetOptions: ReadonlyArray<TargetOption>;
  /** The computer picker's text when no computer can take the task. */
  readonly noTargetLabel: string;
  readonly goesTo: string;
  readonly runsOn: string;
  /** Repos the person's computer must already have; `null` when none. */
  readonly reposNeeded: string | null;
  readonly comesAlong: string;
  readonly comesAlongSub: string;
  /** `null` when there is no unpushed work to bring. */
  readonly unpushed: { readonly label: string; readonly sub: string } | null;
  readonly choices: ReadonlyArray<MoveChoiceRow>;
  readonly choicesLeft: number;
  /** `null` when the person has no private or left-behind agent. */
  readonly staysWithYou: {
    readonly value: string;
    readonly privateAgents: ReadonlyArray<PrivateAgentRow>;
    readonly tickSub: string;
  } | null;
  /** Plain lines: agents moving from a synced copy, staying, uncovered repos. */
  readonly notes: ReadonlyArray<string>;
  readonly losesAccess: string | null;
  /** Lines of what stays behind; empty when nothing does. */
  readonly staysBehind: ReadonlyArray<string>;
  readonly blockers: ReadonlyArray<string>;
  readonly folders: ReadonlyArray<FolderRow>;
  readonly foldersLabel: string;
  readonly undoLine: string;
  readonly moveLabel: string;
  /**
   * What the preview checks: the answers as they stand, every repo folder
   * offered (so the preview answers its GitHub coverage), unanswered
   * questions read as "without its code". `null` while no team computer is on.
   */
  readonly draftPlan: TaskMovePlan | null;
  /** The plan `start` sends, or `null` while the move cannot start. */
  readonly plan: TaskMovePlan | null;
}

export function folderKeyOf(hostId: string, folderPath: string): string {
  return `${hostId}\n${folderPath}`;
}

/** Where a folder is, as every move screen names it. */
interface MoveFolderPlace {
  readonly folderPath: string;
  readonly workspacePath: string;
  readonly branch: string | null;
}

/**
 * For an agent that works in a separate copy of its workspace, that copy as
 * the composer names it: its branch, or its own folder name when no branch is
 * known. `null` for an agent that works in the workspace itself.
 */
function copyNameOf(folder: MoveFolderPlace): string | null {
  if (folder.folderPath === folder.workspacePath) return null;
  return folder.branch ?? workspaceFolderName(folder.folderPath);
}

/**
 * A move folder's one name, on every move screen and in every window, as the
 * composer shows it: its workspace's name, and the copy for an agent that
 * works in a separate copy ("tripRepo · main").
 */
export function moveFolderName(folder: MoveFolderPlace): string {
  const copy = copyNameOf(folder);
  const workspace = workspaceFolderName(folder.workspacePath);
  return copy === null ? workspace : `${workspace} · ${copy}`;
}

function repoKey(repo: { readonly owner: string; readonly repo: string }) {
  return `${repo.owner}/${repo.repo}`;
}

/** Sizes as the design writes them: "220 KB", "38 MB", "1.2 GB". */
function formatSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${String(Math.round(bytes / 1e6))} MB`;
  return `${String(Math.max(1, Math.round(bytes / 1e3)))} KB`;
}

/**
 * Whether the team's GitHub connection covers a repo, from the preview:
 * `null` before it answers, and a repo it did not answer for reads as not
 * covered.
 */
function coveredBy(
  preview: TaskMovePreviewResponse | null,
): (repo: string) => boolean | null {
  if (preview === null) return () => null;
  const covered = new Set(
    preview.repos
      .filter((entry) => entry.covered)
      .map((entry) => repoKey(entry.repo)),
  );
  return (repo) => covered.has(repo);
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

export function listWords(words: ReadonlyArray<string>): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** What the overview says about where the task goes. */
interface Destination {
  readonly person: boolean;
  readonly goesTo: string;
  readonly computers: string;
  readonly credits: string;
  readonly readers: string;
  readonly undo: string;
  readonly moveLabel: string;
  readonly fallbackComputer: string;
}

function destinationOf(inputs: MoveInputs): Destination {
  const team = inputs.teamName;
  if (inputs.direction === "team-to-person") {
    return {
      person: true,
      goesTo: "Personal. You own the task and pay from now on.",
      computers: "your computers",
      credits: "your credits",
      readers: "Only you can read it.",
      undo: "This cannot be undone. Only you can move the task out again.",
      moveLabel: "Move to Personal",
      fallbackComputer: "your computer",
    };
  }
  return {
    person: false,
    goesTo: `${team}. It owns the task and pays from now on.`,
    computers: `${team}'s computers`,
    credits: "team credits",
    readers: `Everyone in ${team} will be able to read it.`,
    undo: `This cannot be undone. Only an Admin of ${team} can move the task out again.`,
    moveLabel: `Move to ${team}`,
    fallbackComputer: "the team computer",
  };
}

/** Every refusal code, as the sentence the person reads. */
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
      return "This task is still saving to Traycer cloud. Try again in a moment.";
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
      return "An agent can't move right now. Check the list below, then try again.";
    case "TOO_MANY_CHATS":
      return "This task has more than 1,000 agents. A task this large can't be moved yet.";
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

/**
 * A refusal of a call on a member's request (read, accept, decline, cancel),
 * as the person reads it: the request ended, it asks someone else, or the
 * Admin who sent it can no longer move the task.
 */
export function taskMoveRequestRefusalSentence(
  code: TaskMoveRefusalCode,
  teamName: string,
): string {
  return (
    REQUEST_REFUSAL_SENTENCES[code]?.(teamName) ??
    taskMoveRefusalSentence(code, teamName)
  );
}

const LIMIT_WORDS: Readonly<Partial<Record<EpicMoveFolderLimit, string>>> = {
  lfs: "Git LFS files of unpushed commits",
  submodules: "changes inside submodules",
  stashes: "stashes",
  "sparse-checkout": "sparse checkout settings",
};

interface SourceFolder {
  readonly key: string;
  /**
   * Its workspace on its computer: every copy an agent works in of one
   * repository shares it, and one answer about the repository covers them.
   */
  readonly workspaceKey: string;
  readonly hostId: string;
  readonly sourceLabel: string;
  readonly folder: EpicMoveSourceFolder;
  /**
   * As the composer names it: its workspace's name, and the copy it is when
   * an agent works in a separate copy ("tripRepo · main").
   */
  readonly name: string;
  readonly copyName: string | null;
  /** Its workspace's name, for what is said once per repository. */
  readonly workspaceName: string;
  readonly agentCount: number;
  /** Agents of every folder of its workspace, for a question asked once. */
  readonly workspaceAgentCount: number;
}

function pickTarget(
  targets: ReadonlyArray<TargetComputer>,
  repos: ReadonlyArray<string>,
  chosen: string | null,
): TargetComputer | null {
  const named = targets.find((target) => target.hostId === chosen);
  if (named !== undefined) return named;
  const held = (target: TargetComputer) =>
    target.sandbox || target.clonePaths === null
      ? 0
      : repos.filter((repo) => target.clonePaths?.has(repo) === true).length;
  // A computer that is off is never picked for the person.
  const on = targets.filter((target) => !target.off);
  const physical = on.filter((target) => !target.sandbox);
  const complete = physical.find(
    (target) => repos.length > 0 && held(target) === repos.length,
  );
  if (complete !== undefined) return complete;
  const sandbox = on.find((target) => target.sandbox);
  if (sandbox !== undefined) return sandbox;
  const best = [...physical].sort((a, b) => held(b) - held(a));
  return best.length > 0 ? best[0] : null;
}

function targetNote(
  target: TargetComputer,
  repos: ReadonlyArray<string>,
  credits: string,
) {
  if (target.off) return "is off";
  if (target.sandbox) return `uses ${credits} while awake`;
  if (repos.length === 0 || target.clonePaths === null) return "";
  const held = repos.filter((repo) => target.clonePaths?.has(repo)).length;
  if (held === 0) return "has none of the folders";
  if (held === repos.length) return "already has all of the folders";
  return `already has ${String(held)} of the ${String(repos.length)} folders`;
}

/** An agent with every sub-agent under it: the server moves or keeps it whole. */
interface ChatTree {
  readonly root: MoveChat;
  readonly members: ReadonlyArray<MoveChat>;
}

interface ChatSplit {
  /** Chats already on the target's computers (a lent task): they stay put. */
  readonly staysOnTeam: ReadonlyArray<MoveChat>;
  /** Every chat that could change owner. */
  readonly candidates: ReadonlyArray<MoveChat>;
  /** Trees started by one of the person's private agents: they move if ticked. */
  readonly privateTrees: ReadonlyArray<ChatTree>;
  /** Private sub-agents of shared agents: they come along, and the target sees them. */
  readonly privateUnderShared: number;
  /** Moving trees with an agent on a switched-off computer: each one asks. */
  readonly offline: ReadonlyArray<{
    readonly root: MoveChat;
    readonly hostId: string;
  }>;
  /** Roots of the trees left with the person. */
  readonly leftChatIds: ReadonlyArray<string>;
  /** Roots of the trees taken from their last synced copy. */
  readonly cloudCopyChatIds: ReadonlyArray<string>;
  readonly moving: ReadonlyArray<MoveChat>;
  /** Moving chats of trees that move from their own computers: the server brings only their folders. */
  readonly movingWithFolders: ReadonlyArray<MoveChat>;
}

/** Whether a team owns the task: its computers that cannot answer ask nothing. */
function teamSource(inputs: MoveInputs): boolean {
  return inputs.direction !== "personal-to-team";
}

/**
 * Every chat grouped under the top agent of its tree, as the server groups
 * them: each answer (tick, leave, synced copy) is about a whole tree.
 */
function treesOf(candidates: ReadonlyArray<MoveChat>): ReadonlyArray<ChatTree> {
  const byId = new Map(candidates.map((chat) => [chat.chatId, chat]));
  const rootOf = (chat: MoveChat): MoveChat => {
    let current = chat;
    const seen = new Set<string>();
    while (current.parentChatId !== null && !seen.has(current.chatId)) {
      seen.add(current.chatId);
      const parent = byId.get(current.parentChatId);
      if (parent === undefined) break;
      current = parent;
    }
    return current;
  };
  const trees = new Map<string, { root: MoveChat; members: MoveChat[] }>();
  for (const chat of candidates) {
    const root = rootOf(chat);
    const tree = trees.get(root.chatId) ?? { root, members: [] };
    tree.members.push(chat);
    trees.set(root.chatId, tree);
  }
  return [...trees.values()];
}

/** Hosts whose chats move from their last synced copy, and hosts that ask. */
function hostStates(inputs: MoveInputs): {
  readonly offHosts: ReadonlySet<string>;
  readonly copyHosts: ReadonlySet<string>;
} {
  // A team's computer that cannot answer is not asked about: its chats move
  // from their last synced copy, like a computer that cannot take part.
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
  // The server leaves out a chat the target already owns, whatever computer
  // runs it; an agent a member owns moves with its tree even on a team
  // computer. A person owns by their user id, a team by its environment.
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
    return off === undefined ? [] : [{ root: tree.root, hostId: off.hostId }];
  });
  const answerOf = (tree: { readonly root: MoveChat }) =>
    choices.offline[tree.root.chatId];
  const offRoots = new Set(offline.map((entry) => entry.root.chatId));
  const movingTrees = wanted.filter(
    (tree) => !offRoots.has(tree.root.chatId) || answerOf(tree) !== "leave",
  );
  // A tree with an agent on a computer that cannot take part, and a tree
  // answered "Move its last synced copy", moves whole from the cloud's copy.
  const cloudCopyChatIds = movingTrees
    .filter(
      (tree) =>
        tree.members.some((chat) => copyHosts.has(chat.hostId)) ||
        (offRoots.has(tree.root.chatId) && answerOf(tree) === "sync"),
    )
    .map((tree) => tree.root.chatId);
  return {
    staysOnTeam,
    candidates,
    privateTrees,
    privateUnderShared: trees
      .filter((tree) => !tree.root.isPrivate)
      .reduce(
        (sum, tree) =>
          sum + tree.members.filter((chat) => chat.isPrivate).length,
        0,
      ),
    offline,
    leftChatIds: offline
      .filter((entry) => answerOf(entry) === "leave")
      .map((entry) => entry.root.chatId),
    cloudCopyChatIds,
    moving: movingTrees.flatMap((tree) => tree.members),
    movingWithFolders: movingTrees
      .filter((tree) => !cloudCopyChatIds.includes(tree.root.chatId))
      .flatMap((tree) => tree.members),
  };
}

/** The folders the moving chats work in, on computers that answered. */
function collectFolders(
  sources: ReadonlyArray<SourceComputer>,
  moving: ReadonlyArray<MoveChat>,
): ReadonlyArray<SourceFolder> {
  const movingIds = new Set(moving.map((chat) => chat.chatId));
  return sources.flatMap((source) => {
    if (source.state !== "ok") return [];
    const chats = source.facts.chats.filter((chat) =>
      movingIds.has(chat.chatId),
    );
    const agentsIn = (folderPath: string) =>
      chats.filter((chat) => chat.folderPaths.includes(folderPath)).length;
    // An agent in several copies of one workspace counts once for it.
    const workspaceOfFolder = new Map(
      source.facts.folders.map((folder) => [
        folder.folderPath,
        folder.workspacePath,
      ]),
    );
    const agentsByWorkspace = new Map<string, Set<string>>();
    for (const chat of chats) {
      for (const folderPath of chat.folderPaths) {
        const workspace = workspaceOfFolder.get(folderPath);
        if (workspace === undefined) continue;
        const agents = agentsByWorkspace.get(workspace) ?? new Set<string>();
        agents.add(chat.chatId);
        agentsByWorkspace.set(workspace, agents);
      }
    }
    return source.facts.folders.flatMap((folder) => {
      const agentCount = agentsIn(folder.folderPath);
      if (agentCount === 0) return [];
      const workspaceName = workspaceFolderName(folder.workspacePath);
      const copyName = copyNameOf(folder);
      const workspaceAgentCount =
        agentsByWorkspace.get(folder.workspacePath)?.size ?? 0;
      return [
        {
          key: folderKeyOf(source.hostId, folder.folderPath),
          workspaceKey: folderKeyOf(source.hostId, folder.workspacePath),
          hostId: source.hostId,
          sourceLabel: source.label,
          folder,
          name: moveFolderName(folder),
          copyName,
          workspaceName,
          agentCount,
          workspaceAgentCount,
        },
      ];
    });
  });
}

/** What one folder does on the target, and what it asks. */
interface FolderOutcome {
  readonly bring: boolean;
  /**
   * What the preview is asked about. A repo folder is always offered, so the
   * preview answers its GitHub coverage whatever the target holds.
   */
  readonly choices: ReadonlyArray<MoveChoiceRow>;
  readonly row: Omit<FolderRow, "repositoryName" | "copyName">;
  /** Its name when the target already holds it. */
  readonly matched: string | null;
  /** Its repo when the target clones it. */
  readonly cloned: string | null;
}

interface FolderContext {
  readonly destination: Destination;
  readonly target: TargetComputer | null;
  readonly targetName: string;
  readonly sandbox: TargetComputer | null;
  readonly answer: "bring" | "leave" | undefined;
  /** Whether the team's GitHub connection covers the repo; `null` before the preview. */
  readonly covered: (repo: string) => boolean | null;
  /**
   * Whether the preview answered: until it does, a folder with no remote is
   * not asked about, since the preview says whether it may come at all.
   */
  readonly previewed: boolean;
}

function travelWords(agentCount: number): string {
  return agentCount === 1
    ? "Its agent moves with its history"
    : `Its ${String(agentCount)} agents move with their history`;
}

/**
 * A folder with no remote. Copying it is a question about its repository:
 * asked once (`asks`, its first folder), and the one answer, filed under the
 * workspace, applies to every folder of it.
 */
function noRemoteFolder(
  entry: SourceFolder,
  context: FolderContext,
  asks: boolean,
): FolderOutcome {
  const answer = context.answer ?? null;
  const copy = `Copy to ${context.targetName}`;
  const stay = `Stays on ${entry.sourceLabel}`;
  let value: string | null = null;
  if (answer === "bring") value = copy;
  if (answer === "leave") value = stay;
  return {
    bring: answer === "bring",
    // Offered to every preview, so the server says whether it may come.
    choices:
      !context.previewed || !asks
        ? []
        : [
            {
              kind: "no-remote",
              folderKey: entry.workspaceKey,
              question: `${entry.workspaceName} is not on GitHub. Should it come along?`,
              copyLabel: copy,
              copySub: context.destination.readers,
              leaveLabel: stay,
              leaveSub: `${travelWords(entry.workspaceAgentCount)}, without the folder.`,
              answer,
            },
          ],
    row: {
      folderKey: entry.key,
      answerKey: entry.workspaceKey,
      name: entry.name,
      sub: `${plural(entry.agentCount, "agent", "agents")} · not on GitHub`,
      value,
      isPath: false,
      answer,
      options: !context.previewed
        ? []
        : [
            { answer: "bring", label: copy },
            { answer: "leave", label: stay },
          ],
    },
    matched: null,
    cloned: null,
  };
}

/** A folder the server will not bring: its agents move without the code. */
function notBroughtFolder(entry: SourceFolder): FolderOutcome {
  const repo = entry.folder.repo;
  return {
    bring: false,
    choices: [],
    row: {
      folderKey: entry.key,
      answerKey: entry.key,
      name: entry.name,
      sub: `${plural(entry.agentCount, "agent", "agents")} · ${repo === null ? "not on GitHub" : repoKey(repo)}`,
      value: "Without its code",
      isPath: false,
      answer: null,
      options: [],
    },
    matched: null,
    cloned: null,
  };
}

/**
 * A repo folder the target holds no known clone of: a sandbox clones it; any
 * other computer uses the copy it already has, and has none until its repos
 * are read.
 */
function unmatchedRepoValue(
  repo: string,
  target: TargetComputer | null,
): string {
  // Only a sandbox clones; with no computer picked, the words hold for both.
  return target?.sandbox === true
    ? `Clone ${repo}`
    : "Its own copy, if it has one";
}

function clonedRepo(
  repo: string,
  target: TargetComputer | null,
): string | null {
  return target?.sandbox === true ? repo : null;
}

/**
 * A repository the chosen computer does not have: asked about once per
 * repository (`asks`), its answer filed under the workspace.
 */
function missingRepoFolder(
  entry: SourceFolder,
  repo: string,
  context: FolderContext,
  asks: boolean,
): FolderOutcome {
  const { name } = entry;
  const sub = `${plural(entry.agentCount, "agent", "agents")} · ${repo}`;
  const leave = context.answer === "leave" ? "leave" : null;
  return {
    bring: false,
    choices: !asks
      ? []
      : [
          {
            kind: "repo-missing",
            folderKey: entry.workspaceKey,
            question: `${context.targetName} does not have ${repo}.`,
            sandbox:
              context.sandbox === null
                ? null
                : {
                    hostId: context.sandbox.hostId,
                    label: context.sandbox.label,
                    sub: `It clones the repo, and uses ${context.destination.credits} while awake.`,
                  },
            withoutCodeSub: `${travelWords(entry.workspaceAgentCount)}, without the code.`,
            addFirst: `Or add ${repo} to ${context.targetName}, then check again.`,
            answer: leave,
          },
        ],
    row: {
      folderKey: entry.key,
      answerKey: entry.workspaceKey,
      name,
      sub,
      value: leave === null ? null : "Without its code",
      isPath: false,
      answer: leave,
      options: [{ answer: "leave", label: "Without its code" }],
    },
    matched: null,
    cloned: null,
  };
}

/**
 * A folder of a repository on GitHub. A target without the repository is
 * asked about once per repository (`asks`), its answer filed under the
 * workspace.
 */
function repoFolder(
  entry: SourceFolder,
  repo: string,
  context: FolderContext,
  asks: boolean,
): FolderOutcome {
  const { name } = entry;
  const { target } = context;
  const physical = target !== null && !target.sandbox ? target : null;
  const path = physical?.clonePaths?.get(repo) ?? null;
  const missing =
    physical !== null && physical.clonePaths !== null && path === null;
  const sub = `${plural(entry.agentCount, "agent", "agents")} · ${repo}`;
  // A repo the team's connection does not cover, or one the preview did not
  // answer for, moves without its code (P09).
  if (context.covered(repo) === false) {
    return {
      bring: false,
      choices: [],
      row: {
        folderKey: entry.key,
        answerKey: entry.key,
        name,
        sub,
        value: "Without its code",
        isPath: false,
        answer: null,
        options: [],
      },
      matched: null,
      cloned: null,
    };
  }
  if (missing) return missingRepoFolder(entry, repo, context, asks);
  return {
    bring: true,
    choices: [],
    row: {
      folderKey: entry.key,
      answerKey: entry.key,
      name,
      sub,
      value: path ?? unmatchedRepoValue(repo, target),
      isPath: path !== null,
      answer: null,
      options: [],
    },
    matched: path === null ? null : entry.workspaceName,
    cloned: path === null ? clonedRepo(repo, target) : null,
  };
}

/**
 * Where a folder's own unfinished-merge answer is filed. A repository's
 * answer is filed under its workspace key, which is the key of the
 * workspace's own folder, so the two must not share one.
 */
function busyKeyOf(entry: SourceFolder): string {
  return `busy\n${entry.key}`;
}

/** A folder whose unpushed work cannot be packed until a merge or rebase ends. */
function busyFolderChoice(
  entry: SourceFolder,
  answer: "bring" | "leave" | undefined,
): MoveChoiceRow | null {
  const busy = entry.folder.limits.some(
    (limit) =>
      limit === "operation-in-progress" || limit === "unresolved-conflicts",
  );
  if (!busy) return null;
  return {
    kind: "folder-busy",
    folderKey: busyKeyOf(entry),
    question: `${entry.name} has a merge, rebase or conflict that is not finished.`,
    finishFirst: `Or finish it on ${entry.sourceLabel}, then check again.`,
    answer: answer === "leave" ? "leave" : null,
  };
}

interface FolderPlan {
  readonly plan: TaskMovePlan["folders"];
  readonly draftPlan: TaskMovePlan["folders"];
  readonly rows: ReadonlyArray<FolderRow>;
  readonly choices: ReadonlyArray<MoveChoiceRow>;
  readonly matched: ReadonlyArray<string>;
  readonly cloned: ReadonlyArray<string>;
  readonly notCarried: ReadonlyArray<string>;
  /** Brought folders with work no remote holds. */
  readonly withWork: ReadonlyArray<SourceFolder>;
}

function unpushedWork(folder: EpicMoveSourceFolder): number {
  return folder.unpushedCommits + folder.editedFiles + folder.newFiles;
}

function folderOutcome(
  entry: SourceFolder,
  context: FolderContext,
  notBrought: ReadonlySet<string>,
  asks: boolean,
): FolderOutcome {
  const repo = entry.folder.repo;
  if (notBrought.has(entry.key)) return notBroughtFolder(entry);
  return repo === null
    ? noRemoteFolder(entry, context, asks)
    : repoFolder(entry, repoKey(repo), context, asks);
}

function planFolders(
  folders: ReadonlyArray<SourceFolder>,
  context: Omit<FolderContext, "answer">,
  choices: MoveChoices,
  notBrought: ReadonlySet<string>,
): FolderPlan {
  const plan: Array<TaskMovePlan["folders"][number]> = [];
  const draftPlan: Array<TaskMovePlan["folders"][number]> = [];
  const rows: FolderRow[] = [];
  const asked: MoveChoiceRow[] = [];
  const matched: string[] = [];
  const cloned: string[] = [];
  const notCarried: string[] = [];
  const withWork: SourceFolder[] = [];
  const out = {
    plan,
    draftPlan,
    rows,
    choices: asked,
    matched,
    cloned,
    notCarried,
    withWork,
  };
  // A question about a repository is asked once, by its first folder that
  // asks anything: a copy that is not brought asks nothing.
  const askedWorkspaces = new Set<string>();
  for (const entry of folders) {
    const asks = !askedWorkspaces.has(entry.workspaceKey);
    // The repository's answer; a copy's own (its unfinished merge) is apart.
    const answer = choices.folders[entry.workspaceKey];
    const repo = entry.folder.repo;
    const outcome = folderOutcome(
      entry,
      { ...context, answer },
      notBrought,
      asks,
    );
    if (outcome.choices.length > 0) askedWorkspaces.add(entry.workspaceKey);
    let bring = outcome.bring;
    let row: FolderRow = {
      ...outcome.row,
      repositoryName: entry.workspaceName,
      copyName: entry.copyName,
    };
    out.choices.push(...outcome.choices);
    if (outcome.matched !== null) out.matched.push(outcome.matched);
    if (outcome.cloned !== null) out.cloned.push(outcome.cloned);
    // A folder with no remote is copied whole whatever the tick says.
    const packs =
      bring &&
      (repo === null || choices.bringUnpushedWork) &&
      unpushedWork(entry.folder) > 0;
    const busy = packs
      ? busyFolderChoice(entry, choices.folders[busyKeyOf(entry)])
      : null;
    if (busy !== null) {
      out.choices.push(busy);
      if (busy.answer === "leave") {
        bring = false;
        // Left by its own question: no choice on its row could take effect.
        row = { ...row, value: "Without its code", answer: null, options: [] };
      }
    }
    out.rows.push(row);
    if (packs) {
      for (const limit of entry.folder.limits) {
        const words = LIMIT_WORDS[limit];
        if (words !== undefined) {
          out.notCarried.push(`${words} in ${entry.name}`);
        }
      }
    }
    if (bring && unpushedWork(entry.folder) > 0) out.withWork.push(entry);
    out.plan.push({
      sourceHostId: entry.hostId,
      folderPath: entry.folder.folderPath,
      workspacePath: entry.folder.workspacePath,
      repo: entry.folder.repo,
      bring,
    });
    out.draftPlan.push({
      sourceHostId: entry.hostId,
      folderPath: entry.folder.folderPath,
      workspacePath: entry.folder.workspacePath,
      repo: entry.folder.repo,
      bring: true,
    });
  }
  return out;
}

/**
 * The agents whose provider the target holds no account for: each asks for
 * a model on its next message. Nothing while the accounts are unread.
 */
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

/**
 * The agents of a computer that cannot take part, or (a team's task) that
 * this app cannot reach, by the computer's name or its owner's: they move
 * from their last synced copy.
 */
function syncedCopyNote(
  source: SourceComputer,
  count: number,
  inputs: MoveInputs,
): string | null {
  const its =
    count === 1 ? "Its agent moves" : `Its ${String(count)} agents move`;
  if (source.state === "outdated") {
    return `${source.label} needs an update to take part. ${its} from the last synced copy.`;
  }
  if (source.state !== "off" || !teamSource(inputs)) return null;
  return count === 1
    ? `${source.label}’s agent moves from its last synced copy.`
    : `${source.label}’s ${String(count)} agents move from their last synced copy.`;
}

function syncedCopyNotes(
  inputs: MoveInputs,
  moving: ReadonlyArray<MoveChat>,
): ReadonlyArray<string> {
  return inputs.sources.flatMap((source) => {
    const count = moving.filter((chat) => chat.hostId === source.hostId).length;
    const note = count === 0 ? null : syncedCopyNote(source, count, inputs);
    return note === null ? [] : [note];
  });
}

function staysNote(count: number, computers: string): string {
  const verb = count === 1 ? "stays where it is" : "stay where they are";
  return `${plural(count, "agent is", "agents are")} already on ${computers} and ${verb}.`;
}

/**
 * Agents on a computer that answered whose tree moves from the cloud's copy:
 * the server brings no folder of such a tree.
 */
function foldersLeftBehind(inputs: MoveInputs, split: ChatSplit): number {
  const withFolders = new Set(split.movingWithFolders);
  return split.moving.filter(
    (chat) =>
      !withFolders.has(chat) &&
      inputs.sources.some(
        (source) =>
          source.state === "ok" &&
          source.facts.chats.some(
            (fact) =>
              fact.chatId === chat.chatId && fact.folderPaths.length > 0,
          ),
      ),
  ).length;
}

function noteLines(
  inputs: MoveInputs,
  split: ChatSplit,
  repos: ReadonlyArray<string>,
  target: TargetComputer | null,
): ReadonlyArray<string> {
  const destination = destinationOf(inputs);
  const notes: string[] = [
    ...noAccountNote(split.moving, target),
    ...syncedCopyNotes(inputs, split.moving),
  ];
  const folderless = foldersLeftBehind(inputs, split);
  if (folderless > 0) {
    notes.push(
      `${plural(folderless, "agent", "agents")} moving from a last synced copy ${folderless === 1 ? "comes" : "come"} without ${folderless === 1 ? "its" : "their"} folder.`,
    );
  }
  for (const repo of destination.person ? [] : repos) {
    if (coveredBy(inputs.preview)(repo) !== false) continue;
    notes.push(
      `${inputs.teamName}'s GitHub connection does not include ${repo}. Its agents move without its code.`,
    );
  }
  if (split.privateUnderShared > 0 && !destination.person) {
    notes.push(
      `${plural(split.privateUnderShared, "private sub-agent", "private sub-agents")} of shared agents ${split.privateUnderShared === 1 ? "comes" : "come"} along. The team will see ${split.privateUnderShared === 1 ? "it" : "them"}.`,
    );
  }
  if (split.staysOnTeam.length > 0) {
    notes.push(staysNote(split.staysOnTeam.length, destination.computers));
  }
  const ownStaying = split.candidates.length - split.moving.length;
  const othersStaying = Math.max(
    0,
    (inputs.preview?.stayingChats ?? 0) - ownStaying,
  );
  if (othersStaying > 0) {
    notes.push(
      `${plural(othersStaying, "private agent", "private agents")} of other people ${othersStaying === 1 ? "stays" : "stay"} with them.`,
    );
  }
  return notes;
}

function allPrivateMove(count: number): string {
  if (count === 1) return "Your private agent moves.";
  if (count === 2) return "Both private agents move.";
  return `All ${String(count)} private agents move.`;
}

function staysWithYouOf(
  split: ChatSplit,
  choices: MoveChoices,
  tooLarge: ReadonlyMap<string, number>,
  team: string,
): MoveOverview["staysWithYou"] {
  const privateChats = split.privateTrees.flatMap((tree) => tree.members);
  const leftTitles = split.offline
    .filter((entry) => split.leftChatIds.includes(entry.root.chatId))
    .map((entry) => entry.root.title);
  if (privateChats.length === 0 && leftTitles.length === 0) return null;
  const unticked = split.privateTrees
    .filter((tree) => !choices.privateTicked.has(tree.root.chatId))
    .reduce((sum, tree) => sum + tree.members.length, 0);
  const words = [
    ...(unticked === 0
      ? []
      : [plural(unticked, "private agent", "private agents")]),
    ...leftTitles,
  ];
  return {
    value:
      words.length > 0
        ? listWords(words)
        : `Nothing. ${allPrivateMove(privateChats.length)}`,
    privateAgents: split.privateTrees.map(({ root, members }) => {
      const large = members.find((chat) => tooLarge.has(chat.chatId));
      const bytes =
        large === undefined ? undefined : tooLarge.get(large.chatId);
      const subs = members.length - 1;
      return {
        chatId: root.chatId,
        title:
          subs === 0
            ? root.title
            : `${root.title} and its ${plural(subs, "sub-agent", "sub-agents")}`,
        ticked: choices.privateTicked.has(root.chatId),
        refusal:
          bytes === undefined
            ? null
            : `${large === root ? "Its" : `${large?.title ?? "A sub-agent"}'s`} history is too large to move (${formatSize(bytes)}).`,
      };
    }),
    tickSub: `A ticked agent moves, and everyone in ${team} can read it.`,
  };
}

/** One sentence per moving agent the preview blocks for `reason`. */
function chatReasonLines(
  inputs: MoveInputs,
  moving: ReadonlyArray<MoveChat>,
  reason: "kind-unsettled" | "no-synced-copy" | "on-target-computer",
  sentence: (
    chat: MoveChat,
    label: string,
    source: SourceComputer | undefined,
  ) => string,
): ReadonlyArray<string> {
  const blocked = new Set(
    (inputs.preview?.blockingChats ?? [])
      .filter((blocking) => blocking.reason === reason)
      .map((blocking) => blocking.chatId),
  );
  return moving
    .filter((chat) => blocked.has(chat.chatId))
    .map((chat) => {
      const source = inputs.sources.find(
        (candidate) => candidate.hostId === chat.hostId,
      );
      return sentence(chat, source?.label ?? "its computer", source);
    });
}

/** Agents whose computer has not yet said what kind of agent each is. */
function kindBlockers(
  inputs: MoveInputs,
  moving: ReadonlyArray<MoveChat>,
): ReadonlyArray<string> {
  // Only a person's own agent on a switched-off computer can be left with
  // them: a team's computer asks no such question.
  return chatReasonLines(
    inputs,
    moving,
    "kind-unsettled",
    (chat, label, source) =>
      source?.state === "off" && !teamSource(inputs)
        ? `${chat.title} hasn't finished syncing from ${label}. Turn ${label} on, or leave the agent with you.`
        : `${chat.title} hasn't finished syncing from ${label}. Keep ${label} on, then try again.`,
  );
}

/** Chats that cannot move because they were never synced from a switched-off computer. */
function placeBlockers(
  inputs: MoveInputs,
  moving: ReadonlyArray<MoveChat>,
): ReadonlyArray<string> {
  return chatReasonLines(inputs, moving, "no-synced-copy", (chat, label) =>
    teamSource(inputs)
      ? `${chat.title} has never been synced. Turn ${label} on, then try again.`
      : `${chat.title} has never been synced. Turn ${label} on, or leave the agent with you.`,
  );
}

/** Agents that already run on the computer the move would bring them to. */
function onTargetBlockers(
  inputs: MoveInputs,
  moving: ReadonlyArray<MoveChat>,
): ReadonlyArray<string> {
  return chatReasonLines(
    inputs,
    moving,
    "on-target-computer",
    (chat, label) =>
      `${chat.title} already runs on ${label}. Pick another computer.`,
  );
}

type BlockingChatGroups = {
  readonly tooLarge: ReadonlyMap<string, number>;
  readonly unsettled: ReadonlySet<string>;
  readonly held: ReadonlySet<string>;
  readonly unknown: ReadonlySet<string>;
};

/** The preview's blocking chats by the sentence each group gets. */
function blockingChatGroups(inputs: MoveInputs): BlockingChatGroups {
  const tooLarge = new Map<string, number>();
  const unsettled = new Set<string>();
  const held = new Set<string>();
  // A reason this build does not know names no cause.
  const unknown = new Set<string>();
  for (const blocking of inputs.preview?.blockingChats ?? []) {
    if (blocking.reason === "too-large") {
      tooLarge.set(blocking.chatId, blocking.historyBytes);
    } else if (blocking.reason === "unknown") {
      unknown.add(blocking.chatId);
    } else if (blocking.reason === "owner-clash") {
      held.add(blocking.chatId);
    } else if (
      blocking.reason !== "no-synced-copy" &&
      blocking.reason !== "on-target-computer" &&
      blocking.reason !== "kind-unsettled"
    ) {
      unsettled.add(blocking.chatId);
    }
  }
  return { tooLarge, unsettled, held, unknown };
}

function blockersOf(
  inputs: MoveInputs,
  moving: ReadonlyArray<MoveChat>,
  target: TargetComputer | null,
): ReadonlyArray<string> {
  const destination = destinationOf(inputs);
  const blockers = (inputs.preview?.refusals ?? []).map((code) =>
    taskMoveRefusalSentence(code, inputs.teamName),
  );
  const { tooLarge, unsettled, held, unknown } = blockingChatGroups(inputs);
  const large = moving.filter((chat) => tooLarge.has(chat.chatId));
  if (large.length > 0) {
    const sizes = listWords(
      large.map(
        (chat) =>
          `${chat.title} (${formatSize(tooLarge.get(chat.chatId) ?? 0)})`,
      ),
    );
    blockers.push(
      large.length === 1
        ? `${sizes}: its history is too large to move. Delete it or make it private, then move.`
        : `${sizes}: their histories are too large to move. Delete them or make them private, then move.`,
    );
  }
  const settling = moving.filter((chat) => unsettled.has(chat.chatId));
  if (settling.length > 0) {
    blockers.push(
      `${listWords(settling.map((chat) => chat.title))} ${settling.length === 1 ? "is" : "are"} still syncing. Try again in a moment.`,
    );
  }
  const clashing = moving.filter((chat) => held.has(chat.chatId));
  if (clashing.length > 0) {
    blockers.push(
      `${inputs.teamName} already has ${listWords(clashing.map((chat) => chat.title))} in this task.`,
    );
  }
  const stuck = moving.filter((chat) => unknown.has(chat.chatId));
  if (stuck.length > 0) {
    blockers.push(
      `${listWords(stuck.map((chat) => chat.title))} can't move right now. Try again later.`,
    );
  }
  blockers.push(
    ...kindBlockers(inputs, moving),
    ...placeBlockers(inputs, moving),
    ...onTargetBlockers(inputs, moving),
  );
  if (target === null) {
    blockers.push(noTargetBlocker(inputs, destination));
  }
  return blockers;
}

/**
 * No computer can take the task. A computer of the person's that is on but
 * not in Personal cannot take it either, and is named with the step that
 * moves it there (Settings, Getting started).
 */
function noTargetBlocker(inputs: MoveInputs, destination: Destination): string {
  const local = destination.person ? inputs.notInPersonal : [];
  if (local.length === 0) {
    return destination.person
      ? "None of your computers in Personal is on. Turn one on, then move."
      : `None of ${destination.computers} is on. Turn one on, then move.`;
  }
  const names = listWords(local);
  return local.length === 1
    ? `${names} is on but not in Personal. On that computer, open Settings, go to Getting started and choose Move this computer to Personal. Then move.`
    : `${names} are on but not in Personal. On one of them, open Settings, go to Getting started and choose Move this computer to Personal. Then move.`;
}

function isAre(words: ReadonlyArray<string>): string {
  return words.length === 1 ? "is" : "are";
}

/** The agents, and the folders the move brings with them. */
function comesAlongOf(
  agentWords: string,
  plan: TaskMovePlan["folders"],
): string {
  // Folders of one repository are one folder to the person.
  const comes = new Set(
    plan
      .filter((folder) => folder.bring)
      .map((folder) => folderKeyOf(folder.sourceHostId, folder.workspacePath)),
  ).size;
  return comes === 0
    ? agentWords
    : `${agentWords} and their ${plural(comes, "folder", "folders")}`;
}

function comesAlongSubOf(
  folders: FolderPlan,
  targetName: string,
  attachmentBytes: number,
): string {
  const lines: string[] = [];
  const matched = [...new Set(folders.matched)];
  const cloned = [...new Set(folders.cloned)];
  if (matched.length > 0) {
    lines.push(
      `${listWords(matched)} ${isAre(matched)} already on ${targetName}.`,
    );
  }
  if (cloned.length > 0) {
    lines.push(`${listWords(cloned)} ${isAre(cloned)} cloned.`);
  }
  if (attachmentBytes > 0) {
    lines.push(`Their images and files take ${formatSize(attachmentBytes)}.`);
  }
  return lines.join(" ");
}

/**
 * `staying`: `null` while the work is not asked for; else the folders whose
 * work stays although it was (their computer cannot send it to the target),
 * which the overview names under "Stays behind". `null` when all of it stays.
 */
function unpushedOf(
  withWork: ReadonlyArray<SourceFolder>,
  unchecked: ReadonlyArray<SourceFolder>,
  staying: ReadonlySet<string> | null,
  targetName: string,
): MoveOverview["unpushed"] {
  if (withWork.length === 0 && unchecked.length === 0) return null;
  const label = "Bring my unpushed work";
  if (staying === null) {
    return { label, sub: unpushedSentence(withWork, unchecked, false) };
  }
  const comes = withWork.filter((entry) => !staying.has(entry.key));
  const uncheckedComes = unchecked.filter((entry) => !staying.has(entry.key));
  // All of it stays: "Stays behind" says so, and the tick would only repeat
  // it. The plan still asks for the work, so the preview keeps naming it.
  if (comes.length === 0 && uncheckedComes.length === 0) return null;
  return {
    label,
    sub: `${unpushedSentence(comes, uncheckedComes, true)} Only ${targetName} can open it. Deleted once applied.`,
  };
}

/** "3 commits in api" and where it stays, or (`comes`) just what comes. */
function unpushedSentence(
  withWork: ReadonlyArray<SourceFolder>,
  unchecked: ReadonlyArray<SourceFolder>,
  comes: boolean,
): string {
  // A computer counts a repository's unpushed commits across all its
  // branches, so every copy of one repository reports the same commits:
  // counted once per repository. Edited and new files are each copy's own.
  const commitsByWorkspace = new Map<string, number>();
  for (const entry of withWork) {
    commitsByWorkspace.set(
      entry.workspaceKey,
      Math.max(
        commitsByWorkspace.get(entry.workspaceKey) ?? 0,
        entry.folder.unpushedCommits,
      ),
    );
  }
  const commits = [...commitsByWorkspace.values()].reduce(
    (sum, count) => sum + count,
    0,
  );
  const files = withWork.reduce(
    (sum, entry) => sum + entry.folder.editedFiles + entry.folder.newFiles,
    0,
  );
  const work = [
    ...(commits > 0 ? [plural(commits, "commit", "commits")] : []),
    ...(files > 0 ? [plural(files, "file", "files")] : []),
  ].join(" and ");
  const namesOf = (entries: ReadonlyArray<SourceFolder>) =>
    listWords([...new Set(entries.map((entry) => entry.workspaceName))]);
  // A folder that could not be counted is named apart: it may hold work too.
  const what = [
    ...(withWork.length === 0 ? [] : [`${work} in ${namesOf(withWork)}`]),
    ...(unchecked.length === 0
      ? []
      : [`anything unpushed in ${namesOf(unchecked)}`]),
  ].join(", and ");
  const sentence = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  const sources = [
    ...new Set([...withWork, ...unchecked].map((entry) => entry.sourceLabel)),
  ];
  const home = sources.length === 1 ? sources[0] : "your computers";
  return comes
    ? `${sentence}.`
    : `${sentence} ${withWork.length === 0 ? "stays" : "stay"} on ${home}.`;
}

/** The folders the server will not bring; none before the preview. */
function notBroughtOf(
  inputs: MoveInputs,
): TaskMovePreviewResponse["foldersNotBrought"] {
  return inputs.preview?.foldersNotBrought ?? [];
}

/**
 * The folders the server will not bring, and the repositories whose computer
 * cannot send code to the target: they still come by their clone, and only
 * their unpushed work stays.
 */
function splitNotBrought(
  inputs: MoveInputs,
  sourceFolders: ReadonlyArray<SourceFolder>,
): {
  readonly notBrought: ReadonlySet<string>;
  readonly workStays: ReadonlySet<string>;
} {
  const withRemote = new Set(
    sourceFolders.filter(hasRemote).map((entry) => entry.key),
  );
  const workStays = new Set<string>();
  const notBrought = new Set<string>();
  for (const folder of notBroughtOf(inputs)) {
    const key = folderKeyOf(folder.sourceHostId, folder.folderPath);
    if (folder.reason === "no-common-owner" && withRemote.has(key)) {
      workStays.add(key);
    } else {
      notBrought.add(key);
    }
  }
  return { notBrought, workStays };
}

/** What stays behind: limits of the code brought, folders not brought, what a copy leaves. */
function staysBehindOf(
  inputs: MoveInputs,
  sourceFolders: ReadonlyArray<SourceFolder>,
  folders: FolderPlan,
  targetName: string,
): ReadonlyArray<string> {
  return [
    ...(folders.notCarried.length === 0
      ? []
      : [listWords([...new Set(folders.notCarried)])]),
    ...notBroughtLines(inputs, sourceFolders, targetName),
    ...copyLeavesBehind(
      sourceFolders.filter(
        (entry, index) =>
          !hasRemote(entry) && folders.plan.at(index)?.bring === true,
      ),
    ),
  ];
}

/**
 * The folders the server will not bring, one line per reason and computer,
 * each naming the computer the folder stays on.
 */
function notBroughtLines(
  inputs: MoveInputs,
  sourceFolders: ReadonlyArray<SourceFolder>,
  targetName: string,
): ReadonlyArray<string> {
  const groups = new Map<string, string[]>();
  for (const folder of notBroughtOf(inputs)) {
    const where =
      inputs.sources.find((source) => source.hostId === folder.sourceHostId)
        ?.label ?? "its computer";
    const entry = sourceFolders.find(
      (candidate) =>
        candidate.key === folderKeyOf(folder.sourceHostId, folder.folderPath),
    );
    // A repository's pushed code still comes; only unpushed work stays, and
    // there is nothing to say when it has none.
    let reason: string = folder.reason;
    if (
      reason === "no-common-owner" &&
      entry !== undefined &&
      hasRemote(entry)
    ) {
      if (unpushedWork(entry.folder) === 0) continue;
      reason = "work-stays";
    }
    const key = `${reason}\n${where}`;
    // A repository stays as a whole, named once whichever of its copies the
    // agents work in.
    const name = entry?.workspaceName ?? workspaceFolderName(folder.folderPath);
    const named = groups.get(key) ?? [];
    if (!named.includes(name)) groups.set(key, [...named, name]);
  }
  return [...groups].map(([key, names]) => {
    const [reason, where] = key.split("\n");
    const one = names.length === 1;
    const list = listWords(names);
    const its = one ? "Its" : "Their";
    const stays = one ? "stays" : "stay";
    const code = `${one ? "its" : "their"} code`;
    if (reason === "other-members-computer") {
      return `${list} ${stays} on ${where}. ${its} agents move without ${code}.`;
    }
    if (reason === "no-remote-to-person") {
      return `${list} ${stays} on ${where}. Only repositories on GitHub come to your computer, so ${its.toLowerCase()} agents move without ${code}.`;
    }
    if (reason === "no-common-owner") {
      return `${list} ${stays} on ${where}, which cannot send code to ${targetName}. ${its} agents move without ${code}.`;
    }
    if (reason === "work-stays") {
      return `Unpushed work in ${list} stays on ${where}, which cannot send it to ${targetName}.`;
    }
    return `${list} ${stays} behind. ${its} agents move without ${code}.`;
  });
}

/**
 * The repos a person's computer must already have, said while its own repos
 * are still being read; `null` otherwise.
 */
function reposNeededOf(
  preview: TaskMovePreviewResponse | null,
  target: TargetComputer | null,
): string | null {
  // Once the computer's repos are read, a repo it lacks is asked about.
  if (target === null || target.sandbox || target.clonePaths !== null) {
    return null;
  }
  const needed = (preview?.reposNeededOnTarget ?? []).map(repoKey);
  if (needed.length === 0) return null;
  return needed.length === 1
    ? `${target.label} needs its own copy of ${needed[0]}. Without it, its agents move without the code.`
    : `${target.label} needs its own copy of ${listWords(needed)}. Agents whose repository it lacks move without the code.`;
}

function hasRemote(entry: SourceFolder): boolean {
  return entry.folder.repo !== null;
}

/** What a copied folder leaves behind, said once for every copied folder. */
function copyLeavesBehind(
  copied: ReadonlyArray<SourceFolder>,
): ReadonlyArray<string> {
  if (copied.length === 0) return [];
  const names = [...new Set(copied.map((entry) => entry.workspaceName))];
  const sources = [...new Set(copied.map((entry) => entry.sourceLabel))];
  const home = sources.length === 1 ? sources[0] : "your computers";
  return [
    `From ${listWords(names)}: files .gitignore leaves out, git repositories inside ${names.length === 1 ? "it" : "them"}, empty folders, and files ${home} can’t read.`,
  ];
}

function losesAccessOf(inputs: MoveInputs): string | null {
  const losers = (inputs.preview?.losesAccess ?? []).map((loss) => {
    switch (loss.kind) {
      case "person":
        return inputs.names.get(loss.userId) ?? "someone you invited";
      case "team":
        return inputs.names.get(loss.environmentId) ?? "another team";
      case "organization":
        return "your organization";
      case "link":
        return "the share link";
      case "unknown":
        return "others";
    }
  });
  return losers.length === 0 ? null : listWords(losers);
}

function runsOnOf(target: TargetComputer | null, credits: string): string {
  if (target === null) return "";
  if (target.off) return `Agents arrive on ${target.label} when it is next on.`;
  return target.sandbox
    ? `Runs on ${target.label}, which uses ${credits} while awake`
    : `Runs on ${target.label}`;
}

/** Brought folders whose unpushed work could not be counted. */
function uncheckedFolders(
  sourceFolders: ReadonlyArray<SourceFolder>,
  plan: TaskMovePlan["folders"],
): ReadonlyArray<SourceFolder> {
  return sourceFolders.filter(
    (entry, index) =>
      plan.at(index)?.bring === true &&
      entry.folder.limits.includes("not-checked"),
  );
}

/** Such a folder never reads as "nothing unpushed": the overview says so. */
function uncheckedNotes(
  unchecked: ReadonlyArray<SourceFolder>,
): ReadonlyArray<string> {
  if (unchecked.length === 0) return [];
  const names = unchecked.map((entry) => entry.name);
  return [`${listWords(names)} could not be checked for unpushed work.`];
}

/**
 * The overview and the plan for one set of answers. Pure: the dialog calls it
 * on every render with what it has read so far.
 */
export function buildMoveOverview(
  inputs: MoveInputs,
  choices: MoveChoices,
): MoveOverview {
  const destination = destinationOf(inputs);
  const split = splitChats(inputs, choices);
  const sourceFolders = collectFolders(inputs.sources, split.movingWithFolders);
  const { notBrought, workStays } = splitNotBrought(inputs, sourceFolders);
  // Repos of the folders that may come: one whose every folder the server
  // will not bring is said under "Stays behind", and the preview's coverage
  // answer does not list it.
  const repos = [
    ...new Set(
      sourceFolders.flatMap((entry) =>
        entry.folder.repo === null || notBrought.has(entry.key)
          ? []
          : [repoKey(entry.folder.repo)],
      ),
    ),
  ];
  // A computer that is off takes a move only when no folder has to travel to
  // it: the owner switch does not wait on it, a folder's staging does.
  // A repository the team's connection does not cover moves without its code.
  // The person's own access decides what they can clone; no team connection
  // is asked.
  const covered = destination.person ? () => null : coveredBy(inputs.preview);
  const foldersTravel = sourceFolders.some(
    (entry) =>
      !notBrought.has(entry.key) &&
      (entry.folder.repo === null ||
        covered(repoKey(entry.folder.repo)) !== false),
  );
  const pickable = inputs.targets.filter(
    (candidate) => !candidate.off || !foldersTravel,
  );
  const target = pickTarget(pickable, repos, choices.targetHostId);
  const targetName = target?.label ?? destination.fallbackComputer;
  const folders = planFolders(
    sourceFolders,
    {
      destination,
      target,
      targetName,
      sandbox: pickable.find((candidate) => candidate.sandbox) ?? null,
      covered,
      previewed: inputs.preview !== null,
    },
    choices,
    notBrought,
  );
  const labels = new Map(
    inputs.sources.map((source) => [source.hostId, source.label]),
  );
  // Folder questions first, then agents on switched-off computers.
  const choiceRows: MoveChoiceRow[] = [
    ...folders.choices,
    ...split.offline.map(({ root, hostId }): MoveChoiceRow => {
      const label = labels.get(hostId) ?? "a computer";
      return {
        kind: "offline-agent",
        chatId: root.chatId,
        question: `${root.title} is on ${label}, which can't be reached.`,
        computerLabel: label,
        leaveSub: `It stays on ${label} as your own agent. ${inputs.teamName} won't see it.`,
        answer: choices.offline[root.chatId] ?? null,
      };
    }),
  ];
  const choicesLeft = choiceRows.filter((row) => row.answer === null).length;
  const unchecked = uncheckedFolders(sourceFolders, folders.plan);

  const blockers = blockersOf(inputs, split.moving, target);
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
          cloudCopyChatIds: [...split.cloudCopyChatIds],
          folders: folders.draftPlan,
          bringUnpushedWork: choices.bringUnpushedWork,
        };
  const ready =
    inputs.preview !== null && choicesLeft === 0 && blockers.length === 0;
  const agentWords = plural(split.moving.length, "agent", "agents");
  return {
    target,
    targetOptions: inputs.targets.map((candidate) => ({
      hostId: candidate.hostId,
      label: candidate.label,
      note: targetNote(candidate, repos, destination.credits),
      pickable: !candidate.off || !foldersTravel,
    })),
    // A computer of the person's not in Personal yet is on but cannot be
    // picked, so the picker says which computers it means.
    noTargetLabel: destination.person
      ? "None of your computers in Personal is on"
      : `None of ${destination.computers} is on`,
    goesTo: destination.goesTo,
    runsOn: runsOnOf(target, destination.credits),
    reposNeeded: reposNeededOf(inputs.preview, target),
    comesAlong: comesAlongOf(agentWords, folders.plan),
    comesAlongSub:
      target === null
        ? ""
        : comesAlongSubOf(
            folders,
            targetName,
            inputs.preview?.attachmentBytes ?? 0,
          ),
    // A copied folder with no remote comes whole: the tick does not govern it.
    unpushed: unpushedOf(
      folders.withWork.filter(hasRemote),
      unchecked.filter(hasRemote),
      choices.bringUnpushedWork ? workStays : null,
      targetName,
    ),
    choices: choiceRows,
    choicesLeft,
    staysWithYou: staysWithYouOf(
      split,
      choices,
      blockingChatGroups(inputs).tooLarge,
      inputs.teamName,
    ),
    notes: [
      ...noteLines(inputs, split, repos, target),
      ...uncheckedNotes(unchecked),
    ],
    losesAccess: losesAccessOf(inputs),
    staysBehind: staysBehindOf(inputs, sourceFolders, folders, targetName),
    blockers,
    folders: folders.rows,
    foldersLabel: `Folders on ${targetName}`,
    undoLine: destination.undo,
    moveLabel: destination.moveLabel,
    draftPlan,
    plan:
      ready && draftPlan !== null
        ? { ...draftPlan, folders: folders.plan }
        : null,
  };
}
