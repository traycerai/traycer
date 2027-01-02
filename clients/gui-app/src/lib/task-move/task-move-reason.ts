import {
  TASK_MOVE_MAX_ITEMS,
  type TaskMove,
  type TaskMovePreviewResponse,
  type TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { displayPersonName } from "@/lib/identity/person-name";
import {
  inMovePreview,
  moveChatKey,
  type MoveChat,
  type MoveFacts,
} from "./task-move-facts";
import { listWords, taskMoveRefusalSentence } from "./task-move-overview";
import { taskMoveFreezes } from "./task-move-progress";

type ChatCode = TaskMovePreviewResponse["blockingChats"][number]["reason"];
type Tree = MoveFacts["trees"][number];
type ReasonCode = TaskMoveRefusalCode | ChatCode | "no-target" | "check-failed";
export type MoveRemedy =
  | "Which bots go"
  | { readonly label: "Keep with me"; readonly chatId: string }
  | "Contact support"
  | "Open team members"
  | "Open Sharing"
  | "Open Settings"
  | "Connect a computer"
  | "Open Sandboxes"
  | "Open task"
  | "Show the move"
  | { readonly label: "Open Plans"; readonly handle: string }
  | {
      readonly label: "Open bot" | "Open chat" | "See chats";
      readonly chat: MoveChat;
    }
  | { readonly label: "Cancel request"; readonly moveId: string }
  | { readonly label: "Take it back"; readonly chatId: string };

interface Way {
  readonly title: string;
  readonly detail: string;
  readonly action: MoveRemedy | null;
}

export interface BlockedMove {
  readonly kind: "blocked";
  readonly code: ReasonCode;
  readonly title: string;
  readonly detail: string;
  readonly ways: readonly Way[];
  readonly retry: boolean;
  readonly excess?: string;
  readonly canChoose?: boolean;
}

export type MoveReason =
  | BlockedMove
  | { readonly kind: "inline"; readonly error: string }
  | { readonly kind: "computer"; readonly error: string }
  | { readonly kind: "changed"; readonly line: string };

interface Context {
  readonly viewerUserId: string;
  readonly names: ReadonlyMap<string, string>;
  readonly sourceAdmin: boolean;
  readonly planHandle: string | null;
  readonly move: TaskMove | null;
  readonly refusals: readonly TaskMoveRefusalCode[];
  readonly failed: boolean;
  readonly sourceEditors?: readonly string[];
  readonly sourceAdmins?: readonly string[];
  readonly targetAdmins?: readonly string[];
  readonly targetAdmin?: boolean;
  readonly sourceCanEdit?: boolean;
  readonly targetCanEdit?: boolean;
  readonly localNotInPersonal?: boolean;
  readonly sharingReachable?: boolean;
  readonly removedHostIds?: ReadonlySet<string>;
}

function way(title: string, detail: string, action: MoveRemedy | null): Way {
  return { title, detail, action };
}

function blocked(
  code: ReasonCode,
  title: string,
  detail: string,
  ...ways: Way[]
): BlockedMove {
  const retry =
    code !== "NOT_OWNER" &&
    code !== "ADMIN_REQUIRED" &&
    code !== "SEAT_REQUIRED" &&
    code !== "PLAN_REQUIRED" &&
    code !== "TASK_MOVING" &&
    code !== "FEATURE_OFF";
  return { kind: "blocked", code, title, detail, retry, ways };
}

function label(
  value: string | null | undefined,
  id: string | null,
): string | null {
  const safe = displayPersonName(value);
  return safe === id ? null : safe;
}

function moving(move: TaskMove | null, context: Context): BlockedMove {
  if (move?.state === "requested") {
    const who =
      move.to.kind === "personal"
        ? label(context.names.get(move.to.userId), move.to.userId)
        : null;
    const until =
      move.expiresAt === null
        ? ""
        : " until " +
          new Date(move.expiresAt).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "long",
          });
    const cancel =
      move.from.kind === "team" &&
      (context.sourceAdmin || move.requestedByUserId === context.viewerUserId);
    return blocked(
      "TASK_MOVING",
      "A request is waiting",
      until
        ? `${who ?? "The recipient"} has${until} to accept this task.`
        : `Waiting for ${who ?? "the recipient"} to accept this task.`,
      cancel
        ? way(
            "Wait for the answer, or cancel the request",
            "Once it’s cancelled, you can move the task yourself.",
            { label: "Cancel request", moveId: move.moveId },
          )
        : way(
            "Wait for the answer",
            "Only one request can be open at a time.",
            null,
          ),
    );
  }
  if (!move || !taskMoveFreezes(move))
    return blocked(
      "TASK_MOVING",
      "A move or request is in progress",
      "Only one move can run at a time.",
    );
  return frozenMove(move, context);
}

function frozenMove(move: TaskMove, context: Context): BlockedMove {
  const id = move.requestedByUserId;
  const name = id ? label(context.names.get(id), id) : null;
  const starter = id === context.viewerUserId ? "You" : name;
  const destination =
    move.to.kind === "team"
      ? label(context.names.get(move.to.environmentId), move.to.environmentId)
      : "Personal";
  let detail = "A move is in progress.";
  if (destination)
    detail = starter
      ? `${starter} started a move to ${destination}.`
      : `This task is moving to ${destination}.`;
  return blocked(
    "TASK_MOVING",
    "It’s already moving",
    detail,
    way(
      "Follow that move",
      "Only one move can run at a time.",
      "Show the move",
    ),
  );
}

function noComputer(
  facts: MoveFacts,
  computers: readonly string[],
  context: Context,
): BlockedMove {
  const team = displayPersonName(facts.teamName) ?? "the team";
  if (facts.direction !== "team-to-person")
    return blocked(
      "no-target",
      `${team} has no computer yet`,
      "The bots need one to run on.",
      way(
        `Connect a computer to ${team}`,
        "Any admin or editor can do it. Then check again.",
        context.targetCanEdit ? "Connect a computer" : null,
      ),
      way(
        `Create a sandbox for ${team}`,
        `It runs in the cloud and uses ${team}’s credits.`,
        context.targetCanEdit ? "Open Sandboxes" : null,
      ),
    );
  const computer = displayPersonName(computers[0]);
  if (computer)
    return blocked(
      "no-target",
      `${computer} isn’t in Personal yet`,
      "It’s on. Add it to Personal so your bots can run there.",
      way(
        `Move ${computer} to Personal`,
        `On ${computer}, do this in Settings. Then check again.`,
        context.localNotInPersonal ? "Open Settings" : null,
      ),
    );
  return blocked(
    "no-target",
    "You have no computer in Personal yet",
    "The bots need one to run on.",
    way(
      "Connect a computer to Personal",
      "Then check again.",
      "Connect a computer",
    ),
  );
}

function tooMany(facts: MoveFacts): MoveReason {
  const trees = facts.trees
    .filter(inMovePreview)
    .sort((a, b) => b.members.length - a.members.length);
  const count = trees.reduce((sum, tree) => sum + tree.members.length, 0);
  const limit = TASK_MOVE_MAX_ITEMS.toLocaleString("en-US");
  const total =
    count > TASK_MOVE_MAX_ITEMS
      ? `${count.toLocaleString("en-US")} chats would move: ${(count - TASK_MOVE_MAX_ITEMS).toLocaleString("en-US")} too many`
      : "";
  const required = trees
    .filter((tree) => !tree.canExclude)
    .reduce((sum, tree) => sum + tree.members.length, 0);
  if (facts.selection?.editing && required <= TASK_MOVE_MAX_ITEMS)
    return {
      kind: "inline",
      error: `A move can take ${limit} chats. Leave more bots behind to continue.`,
    };
  return {
    ...blocked(
      "TOO_MANY_CHATS",
      "It’s too large to move",
      `A move can take ${limit} chats.`,
    ),
    excess: total,
    canChoose:
      required <= TASK_MOVE_MAX_ITEMS && trees.some((t) => t.canExclude),
    ways: trees.map(({ root, members }) =>
      way(
        label(root.title, root.chatId) ?? "A bot",
        members.length === 1
          ? "1 chat"
          : `${members.length.toLocaleString("en-US")} chats`,
        { label: "See chats", chat: root },
      ),
    ),
  };
}

const tryAgain = way(
  "Try again in a few minutes",
  "If it keeps happening, contact support.",
  "Contact support",
);

function ambiguousChat(code: ReasonCode): BlockedMove {
  return blocked(
    code,
    "A chat can’t move",
    "We couldn’t tell which chat has the problem.",
    tryAgain,
  );
}

function ambiguousChoice(
  plan: MoveFacts["draftPlan"],
  trees: readonly Tree[],
  chatId: string,
): boolean {
  // A clash after Leave can only be about the choice itself. The other
  // matching row may be hidden from the viewer.
  const key = moveChatKey(chatId);
  const matches = (id: string) => moveChatKey(id) === key;
  if (plan?.leaveChatIds.some(matches)) return true;
  if (trees.length < 2) return false;
  if (plan?.privateChatIds.some(matches)) return true;
  return trees.some(
    (tree) => matches(tree.root.chatId) && tree.offline?.answer === "sync",
  );
}

function clash(
  facts: MoveFacts,
  chatId: string,
  viewer: string,
): BlockedMove | null {
  const key = moveChatKey(chatId);
  const trees = facts.trees.filter(
    (tree) =>
      tree.fate.kind !== "already-at-target" &&
      tree.members.some((chat) => moveChatKey(chat.chatId) === key),
  );
  const active = trees.filter(inMovePreview);
  const own = active.find((tree) => tree.root.ownerUserId === viewer);
  const tree = own ?? active.at(0);
  const bot = tree ? label(tree.root.title, tree.root.chatId) : null;
  if (ambiguousChoice(facts.draftPlan, trees, chatId))
    return blocked(
      "owner-clash",
      trees.length < 2
        ? "We couldn’t leave this bot with you"
        : `Your choice for ${bot ?? "this bot"} fits two bots`,
      trees.length < 2
        ? "The bot’s identity is already in use."
        : "The move can’t tell which bot you meant.",
      way("Take that choice back", "You can review the move again.", {
        label: "Take it back",
        chatId,
      }),
    );
  if (active.length !== trees.length) return ambiguousChat("owner-clash");
  // A choice applies to the entire bot, including every clashing worker.
  // Leave at most one required tree for a duplicate, none for a held ID.
  const duplicate = active.length > 1;
  const required = active.filter((item) => !item.canStay);
  if (!required.length || (duplicate && required.length === 1)) return null;
  const commonName = active.every(
    ({ root }) => !root.titleIsFallback && root.title === bot,
  )
    ? bot
    : null;
  return blocked(
    "owner-clash",
    duplicate
      ? `Only one ${commonName ?? "copy"} can move`
      : `${bot ?? "This bot"} can’t move`,
    duplicate
      ? "Two bots share the same identity."
      : "The bot’s identity is already in use.",
    clashWay(facts, required, viewer),
  );
}

function clashWay(
  facts: MoveFacts,
  active: readonly Tree[],
  viewer: string,
): Way {
  if (facts.direction !== "personal-to-team" || active.length > 2)
    return way(
      "Contact support",
      "They can help resolve the conflict.",
      "Contact support",
    );
  const own = active.find(
    (item) => item.root.ownerUserId === viewer && !item.root.isPrivate,
  );
  if (own)
    return way("Make yours private", "It stays with you. Then check again.", {
      label: "Open bot",
      chat: own.root,
    });
  return way(
    "Ask the owner to make one bot private",
    "Then check again.",
    null,
  );
}

function chatSubject(
  facts: MoveFacts,
  tree: Tree,
  problem: Tree["problems"][number],
  context: Context,
) {
  const { chat } = problem;
  const bot = label(tree.root.title, tree.root.chatId) ?? "This bot";
  const source = facts.work.find((item) => item.hostId === chat.hostId);
  const knownHost =
    source?.label !== context.names.get(chat.ownerUserId) &&
    source?.label !== "A member"
      ? label(source?.label, chat.hostId)
      : null;
  const computer = knownHost ?? "its computer";
  const child =
    chat !== tree.root
      ? (label(chat.title, chat.chatId) ?? "Untitled chat")
      : null;
  const about = child ? `The chat “${child}”` : "It";
  const subject = child ? `${about} is` : "It’s";
  const target = facts.target
    ? label(facts.target.label, facts.target.hostId)
    : null;
  return { bot, source, knownHost, computer, child, about, subject, target };
}

function unsaved(
  facts: MoveFacts,
  tree: Tree,
  problem: Tree["problems"][number],
  context: Context,
): BlockedMove {
  const { bot, source, knownHost, computer, subject } = chatSubject(
    facts,
    tree,
    problem,
    context,
  );
  const old = source?.state === "outdated";
  const removed = context.removedHostIds?.has(problem.chat.hostId);
  const connect = removed
    ? "Add the computer back to the team"
    : `Turn on ${computer}`;
  let place = `on ${computer}`;
  if (removed) place = "on a computer that left the team";
  else if (old) place += ", where Traycer is too old";
  else if (source?.state === "off" && knownHost) place += ", which is off";
  return blocked(
    "no-synced-copy",
    `${bot} has no saved copy`,
    `${subject} ${place}.`,
    way(
      old ? `Update Traycer on ${computer}` : connect,
      old
        ? "The bot is saved after the update. Then check again."
        : "The bot is saved when it’s on. Then check again.",
      removed && context.sourceCanEdit ? "Connect a computer" : null,
    ),
    deleteWay(facts, tree, tree.root, context),
  );
}

function deleteWay(
  facts: MoveFacts,
  tree: Tree,
  chat: MoveChat,
  context: Context,
): Way {
  const child = chat !== tree.root ? chat.title : null;
  const other = (child ? [chat] : tree.members).find((row) =>
    row.ownerUserId === facts.sourceEnvironmentId
      ? !context.sourceCanEdit
      : row.ownerUserId !== context.viewerUserId,
  );
  const owner =
    other &&
    (other.ownerUserId === facts.sourceEnvironmentId
      ? peopleToAsk([
          ...(context.sourceAdmins ?? []),
          ...(context.sourceEditors ?? []),
        ]) || "an admin or editor"
      : label(context.names.get(other.ownerUserId), other.ownerUserId));
  const subject = child ? `the chat “${child}”` : tree.root.title;
  return way(
    other
      ? `Ask ${owner ?? "the owner"} to delete ${subject}`
      : `Delete ${subject}`,
    child
      ? "The rest of the bot can move then."
      : "The bot and all its chats are gone for everyone.",
    other ? null : { label: child ? "Open chat" : "Open bot", chat },
  );
}

function chatReason(
  facts: MoveFacts,
  tree: Tree,
  problem: Tree["problems"][number],
  context: Context,
): MoveReason {
  const reason = chatBlocker(facts, tree, problem, context);
  if (
    reason.kind !== "blocked" ||
    tree.owner !== "viewer" ||
    !tree.canExclude ||
    tree.root.isPrivate ||
    tree.clash
  )
    return reason;
  const { root } = tree;
  const computer =
    facts.work.find((c) => c.hostId === root.hostId)?.label ?? "its computer";
  const keep = way(
    `Keep ${root.title} with you`,
    `It becomes private to you and stays on ${computer}.`,
    { label: "Keep with me", chatId: root.chatId },
  );
  const ways =
    reason.code === "too-large"
      ? [keep, ...reason.ways]
      : [...reason.ways, keep];
  return { ...reason, ways };
}

function chatBlocker(
  facts: MoveFacts,
  tree: Tree,
  problem: Tree["problems"][number],
  context: Context,
): MoveReason {
  const { reason, chat } = problem;
  if (reason === "no-synced-copy")
    return unsaved(facts, tree, problem, context);
  const { bot, computer, child, about, subject, target } = chatSubject(
    facts,
    tree,
    problem,
    context,
  );
  switch (reason) {
    case "on-target-computer":
      return {
        kind: "computer",
        error: `${child ? `The chat “${child}” of ${bot}` : bot} already runs on ${target ?? "that computer"}. Pick another one.`,
      };
    case "kind-unsettled":
      return blocked(
        reason,
        `${bot} hasn’t finished saving`,
        child
          ? `The chat “${child}” hasn’t finished saving.`
          : "The move needs a complete copy of it.",
        way(
          `Turn on ${computer}`,
          "Keep it on until the bot is saved. Then check again.",
          null,
        ),
      );
    case "too-large":
      return blocked(
        reason,
        child
          ? `A chat of ${bot} is too long`
          : `The history of ${bot} is too large`,
        `${child ? `“${child}”` : "It"} has more history than a move can take.`,
        deleteWay(facts, tree, chat, context),
      );
    case "transfer-open":
      return blocked(
        reason,
        `${bot} hasn’t arrived yet`,
        `${subject} still on its way to ${computer} from the last move.`,
        way(
          `Turn on ${computer}`,
          "The bot arrives when it’s on. Then check again.",
          null,
        ),
      );
    case "repair-open":
    case "quarantined":
      return blocked(
        reason,
        `${bot}’s saved copy is being repaired`,
        `${about} can move when that is finished.`,
        way(`Keep ${computer} on`, "Then check again.", null),
      );
    case "unknown":
      return blocked(
        reason,
        `${bot} can’t move right now`,
        "We couldn’t find out why.",
        tryAgain,
      );
  }
}

const chatOrder: Record<ChatCode, number> = {
  "on-target-computer": 0,
  "no-synced-copy": 1,
  "kind-unsettled": 2,
  "too-large": 3,
  "transfer-open": 4,
  "repair-open": 5,
  quarantined: 5,
  "owner-clash": 6,
  unknown: 7,
};

function firstChatReason(
  facts: MoveFacts,
  context: Context,
): MoveReason | null {
  if (facts.ready.missing.some((item) => item.kind === "ambiguous"))
    return ambiguousChat("CHAT_NOT_MOVABLE");
  let first: { tree: Tree; problem: Tree["problems"][number] } | null = null;
  for (const item of facts.ready.missing) {
    if (item.kind !== "chat") continue;
    const { tree, problem } = item;
    if (problem.reason !== "on-target-computer" && tree.canStay) continue;
    if (!first || chatOrder[problem.reason] < chatOrder[first.problem.reason])
      first = item;
  }
  if (first && chatOrder[first.problem.reason] < chatOrder["owner-clash"])
    return chatReason(facts, first.tree, first.problem, context);
  for (const missing of facts.ready.missing) {
    if (missing.kind !== "owner-clash") continue;
    const reason = clash(facts, missing.chatId, context.viewerUserId);
    if (reason) return reason;
  }
  return first ? chatReason(facts, first.tree, first.problem, context) : null;
}

const priority: Record<TaskMoveRefusalCode, number> = {
  NOT_OWNER: 0,
  ADMIN_REQUIRED: 1,
  SEAT_REQUIRED: 2,
  PLAN_REQUIRED: 3,
  CO_OWNER_OUTSIDE_TEAM: 4,
  TASK_MOVING: 5,
  TASK_LOCAL_ONLY: 6,
  TARGET_HOST_INVALID: 7,
  TOO_MANY_CHATS: 8,
  CHAT_NOT_MOVABLE: 9,
  FEATURE_OFF: 10,
  UNKNOWN: 11,
  CANCEL_NOT_ALLOWED: 12,
  NOT_RECIPIENT: 12,
  MOVE_ENDED: 12,
};

function outsideOwner(facts: MoveFacts, viewer: string): string | null {
  const lost = facts.access.losses?.find(
    (loss) =>
      loss.kind === "person" &&
      loss.userId !== viewer &&
      facts.now.owners?.some(
        (owner) => owner.kind === "person" && owner.userId === loss.userId,
      ),
  );
  if (lost?.name) return lost.name;
  const team = facts.after.owners?.[0];
  if (
    team?.kind !== "team" ||
    !team.members ||
    team.members.some((m) => m.userId === null)
  )
    return null;
  const members = new Set(team.members.map((m) => m.userId));
  return (
    facts.now.owners?.find(
      (owner) =>
        owner.kind === "person" &&
        owner.userId &&
        owner.userId !== viewer &&
        !members.has(owner.userId),
    )?.name ?? null
  );
}

function peopleToAsk(names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

function notOwner(facts: MoveFacts): BlockedMove {
  const owners =
    facts.now.owners?.flatMap((person) =>
      person.kind === "person" && person.name ? [person.name] : [],
    ) ?? [];
  const name = listWords(owners);
  return blocked(
    "NOT_OWNER",
    "Only the owner can move it",
    name
      ? `${name} ${owners.length === 1 ? "owns" : "own"} this task.`
      : "You don’t own this task.",
    way(
      `Ask ${peopleToAsk(owners) || "the owner"} to move it`,
      "They can do it from Sharing or from History.",
      null,
    ),
  );
}

function askAdmin(
  names: readonly string[] | undefined,
  team: string,
  request: string,
  fallback: string,
): Way {
  const admins = names?.flatMap((name) => displayPersonName(name) ?? []) ?? [];
  const who = peopleToAsk(admins);
  const detail =
    admins.length === 1
      ? `${who} is ${team}’s admin.`
      : `They are ${team}’s admins.`;
  return way(
    `Ask ${who || "an admin"} ${request}`,
    who ? detail : fallback,
    null,
  );
}

function permission(
  code:
    | "NOT_OWNER"
    | "ADMIN_REQUIRED"
    | "SEAT_REQUIRED"
    | "PLAN_REQUIRED"
    | "CO_OWNER_OUTSIDE_TEAM",
  facts: MoveFacts,
  context: Context,
): BlockedMove {
  const team = displayPersonName(facts.teamName) ?? "the team";
  const owner = facts.now.owners?.[0];
  const source = owner?.kind === "team" ? displayPersonName(owner.name) : null;
  switch (code) {
    case "NOT_OWNER":
      return notOwner(facts);
    case "ADMIN_REQUIRED":
      return blocked(
        code,
        `Only an admin of ${source ?? "the owning team"} can move it`,
        "You need an Admin seat there.",
        askAdmin(
          context.sourceAdmins,
          source ?? "the team",
          "to move it",
          "They can do it from Sharing or from History.",
        ),
      );
    case "SEAT_REQUIRED":
      return blocked(
        code,
        `You can’t add tasks to ${team}`,
        "It takes an Editor or Admin seat.",
        askAdmin(
          context.targetAdmins,
          team,
          "for an Editor seat",
          `An admin of ${team} can change your seat.`,
        ),
      );
    case "PLAN_REQUIRED":
      return blocked(
        code,
        `${team} has no paid plan`,
        "A team needs one to own tasks.",
        way(
          `Start a plan for ${team}`,
          "An admin of the team can do it.",
          context.planHandle
            ? { label: "Open Plans", handle: context.planHandle }
            : null,
        ),
      );
    case "CO_OWNER_OUTSIDE_TEAM": {
      return coOwner(facts, context, team);
    }
  }
}

function coOwner(
  facts: MoveFacts,
  context: Context,
  team: string,
): BlockedMove {
  const name = outsideOwner(facts, context.viewerUserId);
  return blocked(
    "CO_OWNER_OUTSIDE_TEAM",
    `${name ?? "A co-owner"} isn’t in ${team}`,
    "Every owner has to be in the team.",
    context.targetAdmin
      ? way(
          `Add ${name ?? "the co-owner"} to ${team}`,
          "They keep access after the move.",
          "Open team members",
        )
      : askAdmin(
          context.targetAdmins,
          team,
          `to add ${name ?? "the co-owner"} to ${team}`,
          "They keep access after the move.",
        ),
    way(
      `Remove ${name ?? "them"} as owner`,
      "They may lose access after the move.",
      context.sharingReachable ? "Open Sharing" : null,
    ),
  );
}

function unavailable(facts: MoveFacts, context: Context): BlockedMove {
  const team = displayPersonName(facts.teamName) ?? "the team";
  return blocked(
    "FEATURE_OFF",
    "Moving tasks isn’t available yet",
    "It isn’t turned on yet.",
    ...(facts.direction === "personal-to-team"
      ? [
          way(
            `Share it with ${team}`,
            "The team can work in it, and you stay the owner.",
            context.sharingReachable ? "Open Sharing" : null,
          ),
        ]
      : []),
  );
}

function refusal(
  code: TaskMoveRefusalCode,
  facts: MoveFacts,
  context: Context,
): MoveReason {
  switch (code) {
    case "NOT_OWNER":
    case "ADMIN_REQUIRED":
    case "SEAT_REQUIRED":
    case "PLAN_REQUIRED":
    case "CO_OWNER_OUTSIDE_TEAM":
      return permission(code, facts, context);
    case "TASK_MOVING":
      return moving(context.move, context);
    case "TASK_LOCAL_ONLY":
      return blocked(
        code,
        "The task isn’t in the cloud yet",
        "A move works with the copy in the cloud.",
        way("Open the task once", "Then check again.", "Open task"),
      );
    case "TARGET_HOST_INVALID":
      return {
        kind: "computer",
        error: "That computer can’t be used. Pick another one.",
      };
    case "TOO_MANY_CHATS":
      return tooMany(facts);
    case "CHAT_NOT_MOVABLE":
      return blocked(
        code,
        "A bot can’t move right now",
        "Check again to find out which bot.",
      );
    case "FEATURE_OFF":
      return unavailable(facts, context);
    case "UNKNOWN":
      return blocked(
        code,
        "The task can’t move right now",
        "We couldn’t find out why.",
        tryAgain,
      );
    case "CANCEL_NOT_ALLOWED":
    case "MOVE_ENDED":
    case "NOT_RECIPIENT":
      return {
        kind: "changed",
        line: taskMoveRefusalSentence(code, facts.teamName),
      };
  }
}

/** Select from the current answers every time. A recheck may clear just the first reason. */
export function taskMoveReason(
  facts: MoveFacts,
  context: Context,
): MoveReason | null {
  if (
    context.failed ||
    facts.ready.missing.some((item) => item.kind === "unmatched")
  )
    return blocked(
      "check-failed",
      "We couldn’t check this move",
      "Nothing has changed.",
      way(
        "Check your connection, then check again",
        "If it keeps happening, contact support.",
        "Contact support",
      ),
    );
  const codes = [...context.refusals];
  let noTarget: readonly string[] | null = null;
  for (const missing of facts.ready.missing) {
    if (missing.kind === "refusal") codes.push(missing.code);
    if (missing.kind === "target") noTarget = missing.notInPersonal;
  }
  if (taskMoveFreezes(context.move) || context.move?.state === "requested")
    codes.push("TASK_MOVING");
  const chat = firstChatReason(facts, context);
  if (chat) codes.push("CHAT_NOT_MOVABLE");
  const code = codes.sort((a, b) => priority[a] - priority[b]).at(0);
  if (code === "CHAT_NOT_MOVABLE" && chat) return chat;
  if (code) return refusal(code, facts, context);
  return noTarget ? noComputer(facts, noTarget, context) : null;
}
