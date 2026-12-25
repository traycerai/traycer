import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-rpc-types";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { NotificationWatchMode } from "@traycer/protocol/host/notifications/host-notifications";
import type { AgentRecordWriteOutcome } from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  chatForkSource,
  type ChatForkBoundary,
} from "@/lib/chats/chat-fork-source";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import type { BorrowedComputer, ComputerClient } from "../../client";
import { TaskWriteError } from "../../live/directory/taskActions";
import { CreateRefused } from "../create/creation";
import { SandboxStartError } from "../tools/sandbox/start";

type Remote = NonNullable<ComputerClient["remote"]>;

/** A chat, and the computer that keeps it (null for the one serving the task). */
export interface ChatPlace {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string | null;
}

/** A failure whose message is written for the person. */
export class Refusal extends Error {}

/** What to tell the person: a refusal's own words, or `fallback`. */
export function failureText(error: unknown, fallback: string): string {
  return error instanceof Refusal ||
    error instanceof TaskWriteError ||
    error instanceof CreateRefused ||
    error instanceof SandboxStartError
    ? error.message
    : fallback;
}

const UNAVAILABLE = "Its computer isn’t available. Try again when it connects.";

/**
 * How long another computer stays connected after its last use, so that the
 * next write and the chat it opens find it connected.
 */
const LINGER_MS = 60_000;

/**
 * Every write goes to the computer that keeps the chat, whose copy is the
 * chat. The computer on screen may only hold a replica of it. The caller ends
 * the use of it with `release`.
 */
async function borrowOwner(
  computer: ComputerClient,
  hostId: string | null,
): Promise<BorrowedComputer> {
  const { remote } = computer;
  if (!remote) throw new Refusal("This is a sample. Nothing was changed.");
  if (hostId === null || hostId === remote.hostId)
    return { computer, release: () => undefined };
  if (!computer.borrow) throw new Refusal(UNAVAILABLE);
  try {
    const held = await computer.borrow(hostId);
    return {
      computer: held.computer,
      release: () => {
        setTimeout(held.release, LINGER_MS);
      },
    };
  } catch {
    throw new Refusal(UNAVAILABLE);
  }
}

/** The chat's computer, for a call that starts now. */
export async function ownerOf(
  computer: ComputerClient,
  hostId: string | null,
): Promise<ComputerClient> {
  const owner = await borrowOwner(computer, hostId);
  owner.release();
  return owner.computer;
}

/** The chat's computer, connected until `signal` ends. */
export async function ownerWhile(
  computer: ComputerClient,
  hostId: string | null,
  signal: AbortSignal,
): Promise<ComputerClient> {
  const owner = await borrowOwner(computer, hostId);
  if (signal.aborted) owner.release();
  else signal.addEventListener("abort", owner.release, { once: true });
  return owner.computer;
}

/** Keeps the chat's computer connected for as long as `run` takes. */
export async function onOwner<Result>(
  computer: ComputerClient,
  hostId: string | null,
  run: (owner: ComputerClient) => Promise<Result>,
): Promise<Result> {
  const owner = await borrowOwner(computer, hostId);
  try {
    return await run(owner.computer);
  } finally {
    owner.release();
  }
}

async function remoteFor(
  computer: ComputerClient,
  hostId: string | null,
): Promise<Remote> {
  const { remote } = await ownerOf(computer, hostId);
  if (!remote) throw new Refusal(UNAVAILABLE);
  return remote;
}

function call<Method extends keyof HostRpcRegistry & string>(
  remote: Remote,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  version: SchemaVersion | null,
): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
  return remote.session.sendUnary(
    method,
    params,
    null,
    remote.signal,
    null,
    undefined,
    false,
    version && { method, version },
  );
}

/** The version at which a computer may write a chat another computer keeps. */
const STAND_IN = {
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
} as const;

/**
 * Archive and delete are the two writes the serving computer can make for a
 * chat whose own computer cannot be reached. Nothing was sent to the owner
 * when connecting to it fails, so this never writes twice.
 */
async function writeRecord<Method extends keyof typeof STAND_IN>(
  computer: ComputerClient,
  hostId: string | null,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
  let owner: Remote;
  try {
    owner = await remoteFor(computer, hostId);
  } catch (error) {
    const floor = STAND_IN[method];
    const served = computer.remote?.unaryVersion(method);
    if (
      !computer.remote ||
      served?.major !== floor.major ||
      served.minor < floor.minor
    )
      throw error;
    return call(computer.remote, method, params, floor);
  }
  return call(owner, method, params, null);
}

/** `requested`: its computer is away and makes the change when it is back. */
export async function setChatArchived(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
  archived: boolean,
): Promise<AgentRecordWriteOutcome> {
  const { outcome } = await writeRecord(
    computer,
    hostId,
    "epic.setChatArchived",
    { epicId: taskId, chatId, archived },
  );
  return outcome;
}

export async function deleteChat(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
): Promise<AgentRecordWriteOutcome> {
  const { deleted, outcome } = await writeRecord(
    computer,
    hostId,
    "epic.deleteChat",
    { epicId: taskId, chatId },
  );
  if (!deleted) throw new Refusal("It was not deleted. Try again.");
  return outcome;
}

export async function renameChat(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
  title: string,
): Promise<void> {
  const { updated } = await call(
    await remoteFor(computer, hostId),
    "epic.renameChat",
    { epicId: taskId, chatId, title },
    null,
  );
  if (!updated) throw new Refusal("The name was not saved. Try again.");
}

/** Stops the chat, and with `cascade` everything working under it. */
export async function stopChat(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
  cascade: boolean,
): Promise<void> {
  await call(
    await remoteFor(computer, hostId),
    "agent.stop",
    { epicId: taskId, agentId: chatId, cascade },
    null,
  );
}

const PLACEMENT = { major: 1, minor: 1 } as const;

export async function makeThreadABot(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
): Promise<void> {
  const owner = await remoteFor(computer, hostId);
  const served = owner.unaryVersion("epic.reparentChat");
  if (served?.major !== PLACEMENT.major || served.minor < PLACEMENT.minor)
    throw new Refusal("Update Traycer on its computer to make this a bot.");
  const { updated } = await call(
    owner,
    "epic.reparentChat",
    { epicId: taskId, chatId, threadAction: "promote", newParentId: null },
    PLACEMENT,
  );
  if (!updated) throw new Refusal("This thread could not become a bot.");
}

export async function setChatAppearance(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
  appearance: ChatAppearance | null,
): Promise<void> {
  const { updated } = await call(
    await remoteFor(computer, hostId),
    "epic.setChatAppearance",
    { epicId: taskId, chatId, appearance },
    null,
  );
  if (!updated) throw new Refusal("Couldn’t save the mascot.");
}

export async function setChatDescription(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
  description: string | null,
): Promise<void> {
  const { updated } = await call(
    await remoteFor(computer, hostId),
    "epic.setChatDescription",
    { epicId: taskId, chatId, description },
    null,
  );
  if (!updated) throw new Refusal("Couldn’t save the description.");
}

/** Sharing is the task's, so the computer serving the task writes it. */
export async function setChatShared(
  computer: ComputerClient,
  taskId: string,
  cloudChatId: string,
  shared: boolean,
): Promise<void> {
  await call(
    await remoteFor(computer, null),
    "epic.setCloudChatVisibility",
    {
      taskId,
      chatId: cloudChatId,
      visibility: shared ? "task" : "private",
    },
    null,
  );
}

/** `mode` null reads the current choice. `chatId` null is the whole task. */
export async function watchChat(
  computer: ComputerClient,
  place: Omit<ChatPlace, "chatId"> & { readonly chatId: string | null },
  mode: NotificationWatchMode | null,
): Promise<NotificationWatchMode> {
  const answer = await call(
    await remoteFor(computer, place.hostId),
    "host.notifications.watch",
    {
      epicId: place.taskId,
      chatId: place.chatId,
      ...(mode === null ? {} : { mode }),
    },
    null,
  );
  return answer.mode;
}

/** The message of a bot that a thread starts from. */
export interface ThreadAnchor {
  /** The bubble's content-block id. */
  readonly messageId: string;
  /** When it was sent, or null when the transcript does not say. */
  readonly at: number | null;
}

/** Starts an empty thread of the bot, on the bot's computer and in its folders. */
export async function createThread(
  computer: ComputerClient,
  bot: ChatPlace,
  chatId: string,
  title: string,
  anchor: ThreadAnchor | null,
): Promise<string> {
  const owner = await remoteFor(computer, bot.hostId);
  const served = owner.unaryVersion("epic.createChat");
  if (served?.major !== 1 || served.minor < 6)
    throw new Refusal(
      "This bot’s computer runs an older Traycer, so it can’t start a thread. Update Traycer there to start one.",
    );
  const result = await call(
    owner,
    "epic.createChat",
    {
      epicId: bot.taskId,
      hostId: owner.hostId,
      chatId,
      title,
      parentId: bot.chatId,
      thread: {
        botChatId: bot.chatId,
        anchorMessageId: anchor?.messageId ?? null,
        anchorAt: typeof anchor?.at === "number" ? Math.round(anchor.at) : null,
      },
      workspaceMode: "inherit",
    },
    null,
  );
  if (result.refusal)
    throw new Refusal(result.refusal.message + " " + result.refusal.remedy);
  return result.chatId;
}

/**
 * - `not-taken`: the chosen computer cannot receive the chat.
 * - `held-by-source`: it stays where it is for as long as that computer exists.
 */
export type MoveRefusal = "not-taken" | "held-by-source";
export type MoveAnswer =
  | { readonly kind: "moved"; readonly hostId: string }
  | { readonly kind: "refused"; readonly reason: MoveRefusal }
  /** There is nothing to move, now or on another try. */
  | { readonly kind: "ended"; readonly message: string };

/**
 * Moves a chat to `target`, keeping its id. `target` asks the chat's computer
 * to hand it over, and takes the saved copy when nobody answers. A retry with
 * the same `operationId` never moves it twice.
 */
export async function moveChat(
  target: ComputerClient,
  { taskId, chatId }: ChatPlace,
  operationId: string,
  noun: string,
): Promise<MoveAnswer> {
  if (target.remote === null) throw new Refusal(UNAVAILABLE);
  try {
    const answer = await call(
      target.remote,
      "chat.continueHere",
      { epicId: taskId, chatId, operationId, force: false },
      null,
    );
    if (answer.kind !== "refused")
      return { kind: "moved", hostId: answer.ownerHostId };
    switch (answer.reason) {
      case "other-environment":
        return { kind: "refused", reason: "not-taken" };
      case "source-live":
        return { kind: "refused", reason: "held-by-source" };
      case "never-published":
        return {
          kind: "ended",
          message: `This ${noun} has nothing saved to continue from.`,
        };
      case "already-moved":
        if (answer.ownerHostId === null)
          return {
            kind: "ended",
            message: `This ${noun} has already moved.`,
          };
        return { kind: "moved", hostId: answer.ownerHostId };
    }
  } catch (error) {
    if (!(error instanceof HostRpcError)) throw error;
    if (isUnservedMethodCode(error.code))
      return { kind: "refused", reason: "not-taken" };
    if (
      error.code === "RPC_ERROR" &&
      error.message.startsWith("KIND_UNSTATED:")
    )
      return { kind: "refused", reason: "held-by-source" };
    if (error.code === "CHAT_STORE_FEATURE_UNAVAILABLE")
      throw new Refusal(`This computer can’t take this ${noun} yet.`);
    if (error.code === "TASK_UPDATING")
      throw new Refusal(TASK_UPDATING_MESSAGE);
    throw error;
  }
}

export interface Fork {
  readonly taskId: string;
  readonly chatId: string;
  readonly title: string;
  readonly boundary: ChatForkBoundary;
  readonly sourceOwnerUserId: string | null;
  /** The bot the fork becomes a thread of, or null for a bot of its own. */
  readonly threadOf: string | null;
  readonly parentId: string | null;
  readonly settings: ChatRunSettings;
  readonly folderless: boolean;
  readonly folders: WorktreeIntent | null;
  readonly crossHost: boolean;
}

export async function forkChat(
  target: ComputerClient,
  fork: Fork,
): Promise<string> {
  const { remote } = target;
  if (remote === null) throw new Refusal(UNAVAILABLE);
  try {
    const result = await call(
      remote,
      "epic.createChat",
      {
        epicId: fork.taskId,
        hostId: remote.hostId,
        chatId: fork.chatId,
        title: fork.title,
        parentId: fork.threadOf ?? fork.parentId,
        settings: fork.settings,
        workspaceMode: fork.folderless ? "folderless" : "inherit",
        worktreeIntent: fork.folders,
        initialMessage: null,
        forkSource: chatForkSource(fork.boundary, fork.sourceOwnerUserId),
        ...(fork.threadOf === null
          ? {}
          : {
              thread: {
                botChatId: fork.threadOf,
                anchorMessageId: null,
                anchorAt: null,
              },
            }),
      },
      // An older computer drops the source's owner without saying so.
      fork.crossHost ? { major: 1, minor: 1 } : null,
    );
    if (result.refusal)
      throw new Refusal(result.refusal.message + " " + result.refusal.remedy);
    return result.chatId;
  } catch (error) {
    if (!(error instanceof HostRpcError)) throw error;
    switch (error.code) {
      case "E_FORK_BOUNDARY_NOT_PUBLISHED":
        throw new Refusal(
          "Still syncing this turn to the cloud. Try again shortly.",
        );
      case "E_CHAT_HISTORY_PENDING":
        throw new Refusal(
          "This conversation’s earlier history is still loading. Try again in a moment.",
        );
      case "E_CHAT_HISTORY_UNAVAILABLE":
        throw new Refusal(
          "This conversation’s earlier history couldn’t be verified, so it can’t be forked or cloned.",
        );
      case "TASK_UPDATING":
        throw new Refusal(TASK_UPDATING_MESSAGE);
      default:
        throw error;
    }
  }
}
