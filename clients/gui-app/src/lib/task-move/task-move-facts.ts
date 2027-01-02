import { TASK_MOVE_MAX_ITEMS } from "@traycer/protocol/host/epic/task-move-cloud";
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
import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import { displayPersonName } from "@/lib/identity/person-name";
import {
  buildPreMoveSetup,
  captureMoveSetupSnapshot,
  type CapturedMoveSetupSnapshot,
  type DestinationConnectorsRead,
  type DestinationSecretsRead,
  type SourceChatDependencies,
  type SetupBotRef,
  type TaskMoveSetupModel,
} from "./task-move-dependencies";

function personName(id: string | null, raw: string | undefined): string | null {
  const name = displayPersonName(raw);
  return name === id ? null : name;
}

/** People by user id (display names only, never emails) and teams by environment id. */
export function namesOf(
  collaborators: EpicCollaboratorsView | undefined,
  environments: ReadonlyArray<{
    readonly environmentId: string;
    readonly ownerId: string;
    readonly label: string;
  }>,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const person of [
    ...(collaborators?.directUsers ?? []),
    ...(collaborators?.ownerTeam?.members ?? []),
  ]) {
    if (person.userId === null) continue;
    const safe = personName(person.userId, person.displayName);
    if (safe === null || safe === person.email.trim()) continue;
    names.set(person.userId, safe);
  }
  for (const { environmentId, ownerId, label } of environments) {
    const name = personName(environmentId, label);
    if (name && name !== ownerId) names.set(environmentId, name);
  }
  return names;
}

/** One chat of the task as the cloud lists it to the viewer. */
export interface MoveChat {
  readonly chatId: string;
  readonly title: string;
  /** A display fallback cannot establish that two bots have the same name. */
  readonly titleIsFallback?: boolean;
  /** The computer that runs it. */
  readonly hostId: string;
  /** The key that owns it: a person's userId, or an environmentId for a team's chat. */
  readonly ownerUserId: string;
  /** Visibility alone does not determine whether a team-owned chat moves. */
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
 * - `unlisted`: the computer is absent from the viewer’s lists. Its connection is unknown.
 * - `off`: confirmed offline; Personal -> Team asks per tree, Team moves use last synced copy.
 * - `outdated`: cannot serve `epic.move.sourceFacts`; moves from last synced copy.
 * - `error`: its `epic.move.sourceFacts` call failed without confirmed offline status; shows incomplete local warning without forcing offline choices.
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
      readonly state: "checking" | "off" | "outdated" | "error" | "unlisted";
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

export type OfflineAnswer = "leave" | { readonly copyKey: string };
type BotAnswer =
  | OfflineAnswer
  | "excluded"
  | { readonly private: "leave" | "excluded" }
  | null;

/** User choices in the move review. */
export interface MoveChoices {
  /** `null` lets the review choose the default computer. */
  readonly targetHostId: string | null;
  /** One decision per root. A null acknowledges an unavailable copy without
   * choosing Keep. Its fate is derived again from the next preview. */
  readonly answers: Readonly<Partial<Record<string, BotAnswer>>>;
  readonly editingCopies?: boolean;
  readonly editingSize?: boolean;
  /** Private root chat ids explicitly ticked to move. */
  readonly privateTicked: ReadonlySet<string>;
  /** Only restored on return from Connectors, for copies still matching the review. */
  readonly confirmedCopies?: ReadonlySet<string>;
}

export const INITIAL_MOVE_CHOICES: MoveChoices = {
  targetHostId: null,
  answers: {},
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
  /** Folded root IDs whose Leave answer was ambiguous in this attempt. */
  readonly refusedLeaves?: ReadonlySet<string>;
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
  /** Copy failures from checking the full selection before omitting unavailable trees. */
  readonly unavailableCopies?: ReadonlyMap<
    string,
    ChatProblem | IdentityClash | null | undefined
  >;
  /** Display names by userId and team labels by environmentId. */
  readonly names: ReadonlyMap<string, string>;
  /** Already loaded grants. A team absent from this list has no known roster. */
  readonly collaborators: EpicCollaboratorsView | undefined;
  readonly targetTeamId: string | null;
  readonly targetMemberCount?: number | null;
  readonly sourceEnvironmentId: string | null;
  /** Online personal computers not yet enrolled in Personal. */
  readonly notInPersonal: ReadonlyArray<string>;
  /** Moving chats currently in an active turn. */
  readonly activeTurnChatIds: ReadonlySet<string>;
  /** All chats of this task with running managed shells. */
  readonly runningShellChatIds: ReadonlySet<string>;
  readonly destinationAccess: MoveDestinationAccess;
  readonly destinationSecrets: DestinationSecretsRead;
  /** The service gives the destination's secrets to its computers too. */
  readonly secretsReachComputers: boolean;
  readonly destinationConnectors: DestinationConnectorsRead;
}

export function isTargetAsleepOrOffline(target: TargetComputer): boolean {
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

/** Only for identity comparisons. Keep the spelling supplied by each chat on the wire. */
export function moveChatKey(id: string): string {
  return foldUnicodeCi(id, "collapse");
}

interface ChatTree {
  readonly root: MoveChat;
  readonly members: ReadonlyArray<MoveChat>;
}

/** Mirrors `TaskMoveService.chatsOf` stored-parent trees per owner on the server. */
function treesOf(candidates: ReadonlyArray<MoveChat>): ReadonlyArray<ChatTree> {
  const byOwner = new Map<string, Map<string, MoveChat>>();
  for (const chat of candidates) {
    const owned = byOwner.get(chat.ownerUserId) ?? new Map<string, MoveChat>();
    owned.set(moveChatKey(chat.chatId), chat);
    byOwner.set(chat.ownerUserId, owned);
  }
  const rootOf = (chat: MoveChat): MoveChat => {
    const owned = byOwner.get(chat.ownerUserId);
    let current = chat;
    const seen = new Set<string>();
    while (current.parentChatId !== null && !seen.has(current.chatId)) {
      seen.add(current.chatId);
      const parent = owned?.get(moveChatKey(current.parentChatId));
      if (parent === undefined) break;
      current = parent;
    }
    return current;
  };
  const trees = new Map<string, { root: MoveChat; members: MoveChat[] }>();
  for (const chat of candidates) {
    const root = rootOf(chat);
    const key = `${root.ownerUserId}\n${moveChatKey(root.chatId)}`;
    const tree = trees.get(key) ?? { root, members: [] };
    tree.members.push(chat);
    trees.set(key, tree);
  }
  return [...trees.values()];
}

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

type BlockingChat = TaskMovePreviewResponse["blockingChats"][number];
type TreeBlocker = BlockingChat & {
  readonly reason: Exclude<BlockingChat["reason"], "owner-clash">;
};
type ChatProblem = TreeBlocker & { readonly chat: MoveChat };

type Transfer = "current" | "saved";

type Fate =
  | { readonly kind: "current" }
  | { readonly kind: "saved"; readonly publishedAt: number | null }
  | { readonly kind: "awaiting-choice" }
  | { readonly kind: "stays"; readonly reason: "private" | "choice" }
  | {
      readonly kind: "stays";
      readonly reason: "no-synced-copy" | "blocked";
      /** Keep the rejected selection so another preview checks the same plan. */
      readonly requested: Transfer | null;
    }
  | { readonly kind: "already-at-target" };

type IdentityClash = {
  readonly chatId: string;
  readonly reason: "owner-clash";
  /** Several owners may have a worker with the reported ID. */
  readonly chat: MoveChat | null;
};

export interface MoveTree extends ChatTree {
  readonly copyKey: string;
  readonly owner: "viewer" | "source-team" | "other";
  readonly canStay: boolean;
  readonly canExclude: boolean;
  readonly excluded: boolean;
  readonly clash: IdentityClash | null;
  readonly ownerName: string | null;
  readonly fate: Fate;
  readonly privateChildren: number;
  readonly problems: readonly ChatProblem[];
  readonly offline: {
    /** A retained Leave has no offline host after reconnecting. */
    readonly hostId: string | null;
    readonly answer: "sync" | "leave" | null;
    readonly pick: "sync" | "leave" | null;
    readonly disabledBy: ChatProblem | IdentityClash | null;
    readonly publishedAt: number | null;
  } | null;
}

interface Person {
  readonly kind: "person";
  readonly userId: string | null;
  readonly viewer: boolean;
  readonly name: string | null;
}

interface Team {
  readonly sharedAsEditor: boolean;
  readonly memberCount: number | null;
  readonly kind: "team";
  readonly name: string | null;
  readonly members: readonly Person[] | null;
}

type Principal = Person | Team;

interface Side {
  readonly owners: readonly Principal[] | null;
  readonly readers: readonly Principal[] | null;
  readonly canMove: "owners" | "team-admins";
  readonly computers: readonly {
    readonly hostId: string;
    readonly label: string | null;
  }[];
}

type Loss = Exclude<
  TaskMovePreviewResponse["losesAccess"][number],
  { kind: "link" }
> & { readonly name: string | null };

interface Access {
  readonly lossTeam: string | null;
  readonly losses: readonly Loss[] | null;
  readonly inBothTeams: readonly Person[] | null;
  readonly shareLinkStops: boolean | null;
  // The preview does not report public artifact pages.
  readonly sharedPagesStop: boolean | null;
}

type Missing =
  | { readonly kind: "preview" }
  | { readonly kind: "owner-clash"; readonly chatId: string }
  | { readonly kind: "target"; readonly notInPersonal: readonly string[] }
  | { readonly kind: "choice"; readonly root: MoveChat }
  | { readonly kind: "refusal"; readonly code: TaskMoveRefusalCode }
  | { readonly kind: "unmatched" }
  | { readonly kind: "ambiguous" }
  | {
      readonly kind: "chat";
      readonly tree: MoveTree;
      readonly problem: ChatProblem;
    };

interface ComputerWork {
  readonly state: SourceComputer["state"] | "unasked";
  readonly label: string | null;
  readonly hostId: string;
  readonly status: "dirty" | "clean" | "unchecked";
  readonly truncated: boolean;
  readonly folders: readonly EpicMoveSourceFolder[];
}

export interface MoveFacts {
  readonly direction: MoveDirection;
  readonly teamName: string;
  readonly sourceEnvironmentId: string | null;
  readonly now: Side;
  readonly after: Side;
  readonly access: Access;
  readonly trees: readonly MoveTree[];
  readonly selection: BotSelection | null;
  /** The preview also counts private chats the viewer cannot list. */
  readonly otherPrivateChats: number | null;
  readonly work: readonly ComputerWork[];
  readonly target: TargetComputer | null;
  readonly targetOptions: readonly TargetComputer[];
  readonly credits: "personal" | "team" | null;
  readonly activeTurns: readonly MoveChat[];
  readonly runningShells: readonly MoveChat[];
  readonly missingAccounts: readonly MoveChat[] | null;
  readonly setup: TaskMoveSetupModel;
  readonly setupSnapshot: CapturedMoveSetupSnapshot;
  readonly draftPlan: TaskMovePlan | null;
  readonly ready:
    | { readonly plan: TaskMovePlan; readonly missing: readonly [] }
    | { readonly plan: null; readonly missing: readonly Missing[] };
}

function personOf(
  userId: string | null,
  { names, viewerUserId }: MoveInputs,
): Person {
  return {
    kind: "person",
    userId,
    viewer: userId === viewerUserId,
    name: userId === null ? null : personName(userId, names.get(userId)),
  };
}

function teamOf(
  team: NonNullable<EpicCollaboratorsView["ownerTeam"]> | undefined,
  name: string | null,
  viewerUserId: string,
  count: number | null,
): Team {
  const available =
    team && (team.teamMembersAvailable ?? team.members.length > 0);
  return {
    kind: "team",
    memberCount: count ?? (team && available ? team.members.length : null),
    sharedAsEditor: team?.role === "editor",
    name: personName(team?.teamId ?? null, name ?? undefined),
    members:
      team && available
        ? team.members.map((member): Person => ({
            kind: "person",
            userId: member.userId,
            viewer: member.userId === viewerUserId,
            name:
              member.displayName === member.email.trim()
                ? null
                : personName(member.userId, member.displayName),
          }))
        : null,
  };
}

function teamOverlap(
  source: Team | null,
  destination: Principal,
): readonly Person[] | null {
  if (
    source === null ||
    source.members === null ||
    destination.kind !== "team" ||
    destination.members === null ||
    source.members.some((member) => member.userId === null) ||
    destination.members.some((member) => member.userId === null)
  )
    return null;
  const members = new Set(destination.members.map((member) => member.userId));
  return source.members.filter((member) => members.has(member.userId));
}

/** An early refusal fills unevaluated fields with empty lists and zero. */
function evaluatedPreview(
  preview: TaskMovePreviewResponse | null,
): TaskMovePreviewResponse | null {
  if (
    preview === null ||
    preview.losesAccess.length > 0 ||
    preview.stayingChats > 0 ||
    preview.blockingChats.length > 0 ||
    preview.bindingImpacts.length > 0 ||
    preview.refusals.length !== 1
  )
    return preview;
  switch (preview.refusals[0]) {
    case "TASK_LOCAL_ONLY":
    case "NOT_OWNER":
    case "ADMIN_REQUIRED":
    case "NOT_RECIPIENT":
    case "MOVE_ENDED":
    case "TARGET_HOST_INVALID":
    case "SEAT_REQUIRED":
      return null;
    default:
      return preview;
  }
}

function accessOf(
  inputs: MoveInputs,
  source: Team | null,
  destination: Principal,
): Access {
  const { preview, names } = inputs;
  const losses =
    preview?.losesAccess.flatMap((loss): Loss[] => {
      if (loss.kind === "link") return [];
      let name: string | null = null;
      if (loss.kind === "person")
        name = personName(loss.userId, names.get(loss.userId));
      if (loss.kind === "team")
        name = personName(loss.environmentId, names.get(loss.environmentId));
      return [{ ...loss, name }];
    }) ?? null;
  const members = new Set(source?.members?.map((m) => m.userId));
  const allInTeam =
    losses?.length &&
    losses.every((loss) => loss.kind === "person" && members.has(loss.userId));
  return {
    lossTeam: allInTeam ? (source?.name ?? null) : null,
    losses,
    inBothTeams: teamOverlap(source, destination),
    shareLinkStops:
      preview?.losesAccess.some((loss) => loss.kind === "link") ?? null,
    sharedPagesStop: null,
  };
}

function sidesOf(
  inputs: MoveInputs,
  trees: readonly MoveTree[],
  target: TargetComputer | null,
  labels: ReadonlyMap<string, string | null>,
): Pick<MoveFacts, "now" | "after" | "access"> {
  const { collaborators, viewerUserId, direction } = inputs;
  const owning = collaborators?.ownerTeam;
  const source =
    direction === "personal-to-team"
      ? null
      : teamOf(
          owning ?? undefined,
          personName(inputs.sourceEnvironmentId, owning?.teamName),
          viewerUserId,
          null,
        );
  // A personal task can have an editor in the ownerTeam slot.
  const sharedById = new Map(
    collaborators?.teams.map((team) => [team.teamId, team]),
  );
  if (owning) {
    if (source) sharedById.delete(owning.teamId);
    else sharedById.set(owning.teamId, owning);
  }
  const shared = [...sharedById.values()];
  const destination =
    direction === "team-to-person"
      ? personOf(viewerUserId, inputs)
      : teamOf(
          inputs.targetTeamId ? sharedById.get(inputs.targetTeamId) : undefined,
          inputs.teamName,
          viewerUserId,
          inputs.targetMemberCount ?? null,
        );
  const owners = source === null ? personalOwners(inputs) : [source];
  const readers =
    collaborators === undefined
      ? null
      : [
          ...(source === null ? [] : [source]),
          ...collaborators.directUsers.map((row) =>
            personOf(row.userId, inputs),
          ),
          ...shared.map((team) =>
            teamOf(team, team.teamName, viewerUserId, null),
          ),
        ];
  const computers = (hostIds: readonly string[]) =>
    [...new Set(hostIds)].map((hostId) => ({
      hostId,
      label: labels.get(hostId) ?? null,
    }));
  const afterHosts = trees.flatMap((tree) => {
    if (tree.fate.kind === "already-at-target")
      return tree.members.map((chat) => chat.hostId);
    if (tree.fate.kind === "stays" || target === null) return [];
    return [target.hostId];
  });
  return {
    now: {
      owners,
      readers,
      canMove: source === null ? "owners" : "team-admins",
      computers: computers(inputs.chats.map((chat) => chat.hostId)),
    },
    after: {
      owners: [destination],
      readers: [destination],
      canMove: destination.kind === "team" ? "team-admins" : "owners",
      computers: computers(afterHosts),
    },
    access: accessOf(inputs, source, destination),
  };
}

function personalOwners(inputs: MoveInputs): Person[] | null {
  const owners = inputs.collaborators?.directUsers.filter(
    (row) => row.role === "owner",
  );
  if (!owners || owners.length === 0) return null;
  return owners.map((row) => personOf(row.userId, inputs));
}

function previewTransfer({ fate }: MoveTree): Transfer | null {
  switch (fate.kind) {
    case "current":
    case "saved":
      return fate.kind;
    case "awaiting-choice":
      return "saved";
    case "stays":
      return "requested" in fate ? fate.requested : null;
    case "already-at-target":
      return null;
  }
}

export function inMovePreview(tree: MoveTree): boolean {
  return previewTransfer(tree) !== null;
}

function treeOwner(root: MoveChat, inputs: MoveInputs): MoveTree["owner"] {
  if (root.ownerUserId === inputs.viewerUserId) return "viewer";
  return root.ownerUserId === inputs.sourceEnvironmentId
    ? "source-team"
    : "other";
}

function ownerNameOf(root: MoveChat, inputs: MoveInputs): string | null {
  const id = root.ownerUserId;
  if (inputs.direction !== "team-to-person" && id === inputs.environmentId)
    return inputs.teamName;
  const name = inputs.names.get(id);
  if (id === inputs.sourceEnvironmentId)
    return name === id ? null : (name ?? null);
  return personName(id, name);
}

// A saved root takes every chat in its tree from its own last sync.
function savedDate(members: readonly MoveChat[]): number | null {
  let oldest: number | null = null;
  for (const { publishedAt } of members) {
    if (publishedAt === null) return null;
    if (oldest === null || publishedAt < oldest) oldest = publishedAt;
  }
  return oldest;
}

function fateOf(
  members: readonly MoveChat[],
  requested: Transfer | null,
  answer: "sync" | "leave" | null | undefined,
  problems: readonly ChatProblem[],
): Fate {
  if (answer === "leave") return { kind: "stays", reason: "choice" };
  if (problems.some((problem) => problem.reason === "no-synced-copy"))
    return { kind: "stays", reason: "no-synced-copy", requested };
  if (problems.length > 0)
    return { kind: "stays", reason: "blocked", requested };
  if (requested === null) return { kind: "stays", reason: "private" };
  if (answer === null) return { kind: "awaiting-choice" };
  if (requested === "saved")
    return { kind: "saved", publishedAt: savedDate(members) };
  return { kind: "current" };
}

function savedCopyBlocker(
  problems: readonly ChatProblem[],
  clash: IdentityClash | null,
): ChatProblem | IdentityClash | null {
  return (
    problems.find((p) => p.reason === "no-synced-copy") ??
    problems.find((p) => p.reason === "kind-unsettled") ??
    problems.find((p) => p.reason !== "on-target-computer") ??
    clash
  );
}

function answerForCopy(
  choice: OfflineAnswer | null | undefined,
  copyKey: string,
  disabledBy: ChatProblem | IdentityClash | null,
): "sync" | "leave" | null {
  if (choice === null && disabledBy) return "leave";
  if (choice === "leave") return choice;
  return disabledBy === null && choice?.copyKey === copyKey ? "sync" : null;
}

function offlineChoice({
  off,
  answer,
  copyKey,
  disabledBy,
  members,
  pending,
}: {
  readonly off: MoveChat | undefined;
  readonly answer: "sync" | "leave" | null | undefined;
  readonly copyKey: string;
  readonly disabledBy: ChatProblem | IdentityClash | null;
  readonly members: readonly MoveChat[];
  readonly pending: OfflineAnswer | null | undefined;
}): MoveTree["offline"] {
  if (answer === undefined || (!off && answer !== "leave")) return null;
  let pick = answer ?? answerForCopy(pending, copyKey, null);
  if (disabledBy) pick = pending === "leave" ? "leave" : null;
  return {
    hostId: off?.hostId ?? null,
    answer,
    pick,
    disabledBy,
    publishedAt: savedDate(members),
  };
}

function isTreeBlocker(problem: BlockingChat): problem is TreeBlocker {
  return problem.reason !== "owner-clash";
}

// The preview reports IDs without owners, including problems of private
// trees the viewer left unticked. Never attach those to a shared twin.
function resolveBlockers(
  trees: readonly ChatTree[],
  destinationId: string,
  blockers: readonly BlockingChat[],
) {
  const candidates = new Map<string, MoveChat | null>();
  for (const { root, members } of trees) {
    if (root.ownerUserId === destinationId) continue;
    for (const chat of members) {
      const id = moveChatKey(chat.chatId);
      candidates.set(id, candidates.has(id) ? null : chat);
    }
  }
  const problems = new Map<MoveChat, ChatProblem[]>();
  const clashes = new Map<string, IdentityClash>();
  const unresolved: Missing[] = [];
  for (const blocker of blockers) {
    const id = moveChatKey(blocker.chatId);
    const chat = candidates.get(id);
    if (chat === undefined) {
      unresolved.push({ kind: "unmatched" });
    } else if (!isTreeBlocker(blocker)) {
      clashes.set(id, { chatId: blocker.chatId, reason: "owner-clash", chat });
    } else if (chat === null) {
      unresolved.push({ kind: "ambiguous" });
    } else {
      const rows = problems.get(chat) ?? [];
      rows.push({ ...blocker, chat });
      problems.set(chat, rows);
    }
  }
  return { problems, candidates, clashes, unresolved };
}

function firstClash(
  members: readonly MoveChat[],
  clashes: ReadonlyMap<string, IdentityClash>,
): IdentityClash | null {
  for (const chat of members) {
    const clash = clashes.get(moveChatKey(chat.chatId));
    if (clash) return clash;
  }
  return null;
}

function treeAnswer({
  asks,
  copyKey,
  problems,
  clash,
  choice,
  unavailable,
}: {
  readonly unavailable:
    | NonNullable<MoveTree["offline"]>["disabledBy"]
    | undefined;
  readonly asks: boolean;
  readonly copyKey: string;
  readonly problems: readonly ChatProblem[];
  readonly clash: IdentityClash | null;
  readonly choice: OfflineAnswer | null | undefined;
}) {
  const disabledBy = asks
    ? (unavailable ?? savedCopyBlocker(problems, clash))
    : null;
  const answer =
    asks || choice === "leave"
      ? answerForCopy(choice, copyKey, disabledBy)
      : undefined;
  return { answer, disabledBy };
}

function transferFor(
  members: readonly MoveChat[],
  hosts: ReadonlyMap<string, SourceComputer>,
  copy: boolean,
): Transfer {
  if (copy) return "saved";
  return members.some((chat) => {
    const state = hosts.get(chat.hostId)?.state;
    return state === "outdated" || state === "unlisted";
  })
    ? "saved"
    : "current";
}

function botAnswers(choices: MoveChoices) {
  const ticked = new Set([...choices.privateTicked].map(moveChatKey));
  const answers = new Map<string, BotAnswer | undefined>();
  // Shared roots move by default even when a refresh omits them. A private
  // untick only withdraws permission and never names a root on the wire.
  const leaves = new Map<string, string>();
  for (const [chatId, answer] of Object.entries(choices.answers)) {
    const id = moveChatKey(chatId);
    answers.set(id, answer);
    if (answer === "leave" || answer === "excluded") leaves.set(id, chatId);
    if (typeof answer === "string" || (answer && "private" in answer))
      ticked.delete(id);
  }
  return { ticked, answers, leaves };
}

function reviewTrees(inputs: MoveInputs, choices: MoveChoices) {
  const hosts = new Map(
    inputs.sources.map((source) => [source.hostId, source]),
  );
  const destinationId =
    inputs.direction === "team-to-person"
      ? inputs.viewerUserId
      : inputs.environmentId;
  const trees = treesOf(
    inputs.chats.map((chat) => {
      const title = personName(chat.chatId, chat.title);
      if (title === null)
        return {
          ...chat,
          title: chat.parentChatId ? "Untitled chat" : "This bot",
          titleIsFallback: true,
        };
      return title === chat.title ? chat : { ...chat, title };
    }),
  );
  const resolved = resolveBlockers(
    trees,
    destinationId,
    inputs.preview?.blockingChats ?? [],
  );
  const { ticked, answers, leaves } = botAnswers(choices);
  // The server resolves a worker ID to its root. A stored Leave must
  // never start applying to a different tree after a refresh.
  const roots = new Set(trees.map((tree) => tree.root));
  for (const [id, chatId] of leaves) {
    const candidate = resolved.candidates.get(id);
    if (candidate === null || (candidate && !roots.has(candidate))) {
      resolved.clashes.set(id, { chatId, reason: "owner-clash", chat: null });
    } else if (candidate) {
      if (candidate.ownerUserId === inputs.sourceEnvironmentId)
        leaves.delete(id);
      else leaves.set(id, candidate.chatId);
    }
  }
  const optionalPrivate = (root: MoveChat) =>
    root.isPrivate && root.ownerUserId === inputs.viewerUserId;
  const selected = (root: MoveChat, offline: boolean) =>
    root.ownerUserId !== destinationId &&
    (!root.isPrivate ||
      (inputs.direction !== "personal-to-team" &&
        root.ownerUserId === inputs.sourceEnvironmentId) ||
      (optionalPrivate(root) &&
        (ticked.has(moveChatKey(root.chatId)) ||
          (offline &&
            choices.editingCopies === true &&
            answers.has(moveChatKey(root.chatId))))));
  // Choices name IDs, while the trees and the offline questions belong to owners.
  const isOff = (chat: MoveChat) => hosts.get(chat.hostId)?.state === "off";
  const offIds = new Set<string>();
  if (inputs.direction === "personal-to-team") {
    for (const { root, members } of trees)
      if (selected(root, true) && members.some(isOff))
        offIds.add(moveChatKey(root.chatId));
  }
  const refused = inputs.refusedLeaves ?? new Set<string>();
  function selectionFor(root: MoveChat, id: string, canLeave: boolean) {
    const owner = treeOwner(root, inputs);
    const canExclude = canLeave && owner !== "source-team";
    let answer = answers.get(id);
    if (answer && typeof answer === "object" && "private" in answer)
      answer = root.isPrivate ? answer.private : undefined;
    const excluded =
      owner !== "source-team" &&
      answer === "excluded" &&
      root.ownerUserId !== destinationId;
    const wanted = !excluded && selected(root, offIds.has(id));
    const asks = wanted && offIds.has(id);
    const choice = wanted && answer !== "excluded" ? answer : undefined;
    return { wanted, owner, canExclude, excluded, asks, choice };
  }
  const reviewed = trees.map(({ root, members }): MoveTree => {
    const atTarget = root.ownerUserId === destinationId;
    const problems = members.flatMap(
      (chat) => resolved.problems.get(chat) ?? [],
    );
    const clash = firstClash(members, resolved.clashes);
    // A Leave answer names only a root ID. It cannot distinguish owners.
    const id = moveChatKey(root.chatId);
    const uniqueRoot = resolved.candidates.get(id) === root;
    const canLeave = uniqueRoot && !refused.has(id);
    const off = members.find(isOff);
    const { wanted, owner, canExclude, excluded, asks, choice } = selectionFor(
      root,
      id,
      canLeave,
    );
    // The destination is deliberately absent. Consent follows this source copy.
    const copyKey = JSON.stringify([
      root.ownerUserId,
      root.chatId,
      root.title,
      members.map((chat) => {
        const host = hosts.get(chat.hostId);
        return [
          chat.ownerUserId,
          chat.chatId,
          chat.hostId,
          chat.publishedAt,
          host?.state,
          host?.label,
        ];
      }),
    ]);
    const { answer, disabledBy } = treeAnswer({
      asks,
      copyKey,
      problems,
      clash: uniqueRoot ? clash : null,
      choice: asks && choices.editingCopies ? undefined : choice,
      unavailable: inputs.unavailableCopies?.get(root.chatId),
    });
    const offline = offlineChoice({
      off,
      answer,
      copyKey,
      disabledBy,
      members,
      pending: choice,
    });
    const requested = wanted
      ? transferFor(members, hosts, asks || off !== undefined)
      : null;
    return {
      root,
      members,
      copyKey,
      problems,
      clash,
      canExclude,
      excluded,
      canStay: optionalPrivate(root) || (offline !== null && canLeave),
      fate: atTarget
        ? { kind: "already-at-target" }
        : fateOf(members, requested, excluded ? "leave" : answer, problems),
      offline,
      owner,
      ownerName: ownerNameOf(root, inputs),
      privateChildren: root.isPrivate
        ? 0
        : members.filter((chat) => chat.isPrivate).length,
    };
  });
  return {
    trees: reviewed,
    leaves,
    ticked,
    unresolved: resolved.unresolved,
    clashes: resolved.clashes,
  };
}

function workOf(
  inputs: MoveInputs,
  labels: ReadonlyMap<string, string | null>,
): ComputerWork[] {
  const hosts = new Map<string, Set<string>>();
  for (const chat of inputs.chats) {
    const ids = hosts.get(chat.hostId) ?? new Set<string>();
    ids.add(chat.chatId);
    hosts.set(chat.hostId, ids);
  }
  const work = inputs.sources
    .filter((source) => hosts.has(source.hostId))
    .map((source): ComputerWork => {
      const { hostId, state } = source;
      const label = labels.get(hostId) ?? null;
      if (state !== "ok")
        return {
          hostId,
          label,
          state,
          status: "unchecked",
          truncated: false,
          folders: [],
        };
      const { facts } = source;
      const paths = new Set<string>();
      const uncheckedChats = new Set(hosts.get(hostId));
      for (const chat of facts.chats) {
        if (!hosts.get(hostId)?.has(chat.chatId)) continue;
        uncheckedChats.delete(chat.chatId);
        for (const path of chat.folderPaths) paths.add(path);
      }
      const byPath = new Map(
        facts.folders.map((folder) => [folder.folderPath, folder]),
      );
      const folders = [...paths].flatMap((path) => {
        const folder = byPath.get(path);
        return folder ? [folder] : [];
      });
      const dirty = folders.some(
        (folder) => folder.uncommittedFiles > 0 || folder.unpushedCommits > 0,
      );
      const unchecked =
        facts.truncated ||
        folders.length !== paths.size ||
        folders.some((folder) => folder.checkFailed) ||
        uncheckedChats.size > 0;
      const checkedStatus = unchecked ? "unchecked" : "clean";
      return {
        hostId,
        label,
        state,
        folders,
        truncated: facts.truncated,
        status: dirty ? "dirty" : checkedStatus,
      };
    });
  for (const source of work) hosts.delete(source.hostId);
  for (const hostId of hosts.keys()) {
    work.push({
      hostId,
      label: null,
      state: "unasked",
      status: "unchecked",
      truncated: false,
      folders: [],
    });
  }
  return work;
}

function overLimit(
  trees: readonly MoveTree[],
  invalidPlan: boolean,
  missing: MoveFacts["ready"]["missing"],
): boolean {
  const count = trees.reduce((sum, tree) => sum + tree.members.length, 0);
  return (
    (invalidPlan || count > TASK_MOVE_MAX_ITEMS) &&
    !missing.some((m) => m.kind === "refusal" && m.code === "TOO_MANY_CHATS")
  );
}

function readiness(
  inputs: MoveInputs,
  proposed: readonly MoveTree[],
  draftPlan: TaskMovePlan | null,
  {
    selectedClashes,
    unresolved,
  }: {
    readonly selectedClashes: readonly string[];
    readonly unresolved: readonly Missing[];
  },
): MoveFacts["ready"] {
  const missing = [...unresolved];
  if (inputs.preview === null) missing.push({ kind: "preview" });
  else {
    for (const code of inputs.preview.refusals)
      missing.push({ kind: "refusal", code });
  }
  if (!inputs.targets.length)
    missing.push({ kind: "target", notInPersonal: inputs.notInPersonal });
  if (
    overLimit(
      proposed,
      draftPlan === null && inputs.targets.length > 0,
      missing,
    )
  )
    missing.push({ kind: "refusal", code: "TOO_MANY_CHATS" });
  for (const chatId of selectedClashes)
    missing.push({ kind: "owner-clash", chatId });
  for (const tree of proposed) {
    const { offline } = tree;
    if (offline?.answer === null)
      missing.push({ kind: "choice", root: tree.root });
    for (const problem of tree.problems) {
      // The unanswered radio already explains why the copy cannot be selected.
      if (offline?.disabledBy === problem && tree.canStay) continue;
      missing.push({ kind: "chat", tree, problem });
    }
  }
  return draftPlan !== null && missing.length === 0
    ? { plan: draftPlan, missing: [] }
    : { plan: null, missing };
}

function setupFor(
  inputs: MoveInputs,
  target: TargetComputer | null,
  chats: readonly MoveChat[],
): {
  readonly setup: TaskMoveSetupModel;
  readonly movingBots: readonly SetupBotRef[];
  readonly sourceFactsByChatId: ReadonlyMap<string, SourceChatDependencies>;
  readonly missingAccounts: MoveFacts["missingAccounts"];
} {
  const keys = new Set(
    chats.map((chat) => hostChatKey(chat.hostId, chat.chatId)),
  );
  const sourceFactsByChatId = sourceFactsByChatIdOf(inputs.sources, keys);
  const movingBots = chats.map(({ chatId, title, appearance }) => ({
    chatId,
    title,
    appearance,
  }));
  const setup = buildPreMoveSetup({
    movingBots,
    sourceFactsByChatId,
    bindingImpacts: inputs.preview?.bindingImpacts ?? [],
    destination: {
      label: inputs.teamName,
      kind: inputs.direction === "team-to-person" ? "personal" : "team",
      ...inputs.destinationAccess,
      targetHost:
        target === null
          ? null
          : { label: target.label, sandbox: target.sandbox },
      secretsReachComputers: inputs.secretsReachComputers,
    },
    destinationSecrets: inputs.destinationSecrets,
    destinationConnectors: inputs.destinationConnectors,
  });
  const accounts = target?.providerIds ?? null;
  const missingAccounts =
    accounts === null
      ? null
      : chats.filter(
          (chat) => chat.providerId !== null && !accounts.has(chat.providerId),
        );
  return { setup, movingBots, sourceFactsByChatId, missingAccounts };
}

export interface BotSelection {
  readonly bots: readonly MoveTree[];
  readonly count: number;
  readonly fixed: number;
  readonly leaveCount: number;
  readonly editing: boolean;
}

/** Count before size exclusions, so Back can restore previously unticked bots. */
function botSelection(
  trees: readonly MoveTree[],
  choices: MoveChoices,
  leaveCount: number,
): BotSelection | null {
  const bots = trees.filter((tree) => tree.excluded || inMovePreview(tree));
  if (!bots.length) return null;
  let count = 0;
  let fixed = 0;
  for (const tree of bots) {
    if (tree.excluded) continue;
    if (!tree.canExclude) fixed += tree.members.length;
    count += tree.members.length;
  }
  const editing = count > TASK_MOVE_MAX_ITEMS || choices.editingSize === true;
  if (!editing && !bots.some((tree) => tree.excluded)) return null;
  return { bots, count, fixed, editing, leaveCount };
}

function computerLabels(inputs: MoveInputs) {
  const memberLabels = new Set(
    inputs.chats.map((chat) => inputs.names.get(chat.ownerUserId)),
  );
  const labels = new Map<string, string | null>();
  for (const host of [...inputs.sources, ...inputs.targets]) {
    const label = personName(host.hostId, host.label);
    labels.set(
      host.hostId,
      label === "A member" || (label !== null && memberLabels.has(label))
        ? null
        : label,
    );
  }
  return labels;
}

// Each list of roots has a separate wire limit, including bots that stay.
function validPlan(plan: TaskMovePlan | null): TaskMovePlan | null {
  if (!plan) return null;
  const lists = [plan.leaveChatIds, plan.privateChatIds, plan.cloudCopyChatIds];
  return lists.every((ids) => ids.length <= TASK_MOVE_MAX_ITEMS) ? plan : null;
}

export function buildMoveOverview(
  inputs: MoveInputs,
  choices: MoveChoices,
): MoveFacts {
  const labels = computerLabels(inputs);
  const targets = inputs.targets.map((host) => ({
    ...host,
    label: labels.get(host.hostId) ?? "Another computer",
  }));

  const personal = inputs.direction === "team-to-person";
  const { trees, ticked, leaves, unresolved, clashes } = reviewTrees(
    inputs,
    choices,
  );
  const proposed = trees.filter(inMovePreview);
  const moving = proposed.flatMap((tree) => tree.members);
  // A source computer freezes every shell of this task, including those
  // belonging to chats left behind on that computer.
  const movingHosts = new Set(moving.map((chat) => chat.hostId));
  const left = trees.filter(
    (tree) =>
      tree.fate.kind === "stays" &&
      tree.fate.reason === "choice" &&
      !tree.root.isPrivate,
  );
  // Keep preview order, including forced stays, then append missing roots.
  const leaveChatIds = [
    ...new Set([...left.map((tree) => tree.root.chatId), ...leaves.values()]),
  ];
  const selection = botSelection(trees, choices, leaveChatIds.length);
  const target = pickTarget(
    targets,
    moving.length ? choices.targetHostId : null,
  );
  const plan: TaskMovePlan | null =
    target === null
      ? null
      : {
          to: personal
            ? { kind: "personal" }
            : { kind: "team", environmentId: inputs.environmentId },
          targetHostId: target.hostId,
          privateChatIds: proposed
            .filter((tree) => ticked.has(moveChatKey(tree.root.chatId)))
            .map((tree) => tree.root.chatId),
          leaveChatIds,
          cloudCopyChatIds: proposed
            .filter((tree) => previewTransfer(tree) === "saved")
            .map((tree) => tree.root.chatId),
        };
  const draftPlan = validPlan(plan);
  const confirmed = proposed.filter(
    (tree) => tree.fate.kind === "current" || tree.fate.kind === "saved",
  );
  const { setup, movingBots, sourceFactsByChatId, missingAccounts } = setupFor(
    inputs,
    target,
    confirmed.flatMap((tree) => tree.members),
  );
  const evaluated = evaluatedPreview(inputs.preview);
  // Private and saved IDs are in moving. Leave still names an ID even when
  // its only visible tree stays behind.
  const selected = new Set(moving.map((chat) => moveChatKey(chat.chatId)));
  for (const id of draftPlan?.leaveChatIds ?? []) selected.add(moveChatKey(id));
  const selectedClashes = [...clashes]
    .filter(([id]) => selected.has(id))
    .map(([, clash]) => clash.chatId);
  // Keep the user's choice in the preview even if it cannot be applied.
  // A reported clash already has its own way to take that choice back.
  for (const tree of left) {
    if (!tree.canExclude && !clashes.has(moveChatKey(tree.root.chatId)))
      unresolved.push({ kind: "choice", root: tree.root });
  }
  const payer = personal ? "personal" : "team";
  const ownStaying = trees
    .filter(
      (tree) => !inMovePreview(tree) && tree.fate.kind !== "already-at-target",
    )
    .reduce((total, tree) => total + tree.members.length, 0);
  const sides = sidesOf(
    { ...inputs, preview: evaluated },
    trees,
    target,
    labels,
  );
  return {
    direction: inputs.direction,
    teamName: inputs.teamName,
    sourceEnvironmentId: inputs.sourceEnvironmentId,
    ...sides,
    trees,
    selection,
    otherPrivateChats:
      evaluated === null || selectedClashes.length > 0
        ? null
        : Math.max(0, evaluated.stayingChats - ownStaying),
    work: workOf(inputs, labels),
    target,
    targetOptions: [
      ...targets.filter((host) => !isTargetAsleepOrOffline(host)),
      ...targets.filter(isTargetAsleepOrOffline),
    ],
    credits: target?.sandbox ? payer : null,
    activeTurns: moving.filter((chat) =>
      inputs.activeTurnChatIds.has(chat.chatId),
    ),
    runningShells: inputs.chats.filter(
      (chat) =>
        movingHosts.has(chat.hostId) &&
        inputs.runningShellChatIds.has(chat.chatId),
    ),
    missingAccounts,
    setup,
    setupSnapshot: captureMoveSetupSnapshot({
      movingBots,
      sourceFactsByChatId,
    }),
    draftPlan,
    ready: readiness(inputs, proposed, draftPlan, {
      selectedClashes,
      unresolved,
    }),
  };
}
