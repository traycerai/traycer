import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useEffect, useState } from "react";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import {
  publicationStateFromResponse,
  type ChatForkPublicationState,
} from "@/components/chat/chat-fork-target";
import {
  buildForkWorkspaceSeed,
  type ForkWorkspaceSeed,
} from "@/lib/worktree/fork-workspace-seed";
import { emptyLandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import type { ComputerClient } from "../../../client";
import { request } from "../../create/creation";
import { useScreenActive } from "../../shell/stack";
import { ownerWhile, type ChatPlace } from "../writes";

/** What a fork on another computer starts from: its paths are not the chat's. */
export const NO_FOLDERS: ForkWorkspaceSeed = {
  intent: null,
  workspace: emptyLandingDraftWorkspaceSnapshot(),
};

/** What a fork starts with, read from the computer that keeps the chat. */
export interface ForkStart {
  readonly owner: ComputerClient;
  readonly settings: ChatRunSettings | null;
  /** The chat's own folders and branches, with those waiting for its Send. */
  readonly seed: ForkWorkspaceSeed;
}

export async function readForkStart(
  computer: ComputerClient,
  { taskId, chatId, hostId }: ChatPlace,
  signal: AbortSignal,
): Promise<ForkStart> {
  const owner =
    computer.remote === null
      ? computer
      : await ownerWhile(computer, hostId, signal);
  if (owner.remote === null) return { owner, settings: null, seed: NO_FOLDERS };
  const [{ settings }, { binding }] = await Promise.all([
    request(owner.remote, "epic.getChatRunSettings", {
      epicId: taskId,
      chatId,
    }),
    request(owner.remote, "worktree.getBinding", {
      epicId: taskId,
      ownerKind: "chat",
      ownerId: chatId,
    }),
  ]);
  return {
    owner,
    settings,
    seed: buildForkWorkspaceSeed({
      binding,
      stagedIntent: readStagedWorktreeIntent({
        surface: "owner",
        hostId: owner.remote.hostId,
        epicId: taskId,
        ownerKind: "chat",
        ownerId: chatId,
      }),
      hostId: owner.remote.hostId,
    }),
  };
}

const UNKNOWN: ChatForkPublicationState = { kind: "unknown" };
const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 30_000;

/**
 * Whether another computer can read the chat's saved history. Asked again,
 * less and less often, while the answer is still on its way to yes.
 */
export function usePublication(
  owner: ComputerClient | null,
  taskId: string,
  chatId: string,
  boundaryMessageId: string | null,
): ChatForkPublicationState {
  const active = useScreenActive();
  const [state, setState] = useState(UNKNOWN);
  useEffect(() => {
    const remote = owner?.remote ?? null;
    if (
      !active ||
      remote === null ||
      remote.unaryVersion("epic.chatPublicationState") === null
    )
      return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    async function ask(from: NonNullable<typeof remote>, wait: number) {
      const next = await request(from, "epic.chatPublicationState", {
        epicId: taskId,
        chatId,
        boundaryMessageId,
      }).then(publicationStateFromResponse, () => null);
      if (ended) return;
      if (next !== null) setState(next);
      if (next?.kind === "covered" || next?.kind === "definitivelyUnavailable")
        return;
      timer = setTimeout(
        () => void ask(from, Math.min(wait * 2, LONGEST_WAIT_MS)),
        wait,
      );
    }
    void ask(remote, FIRST_WAIT_MS);
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [active, owner, taskId, chatId, boundaryMessageId]);
  return state;
}

const THREADS = { major: 1, minor: 6 } as const;

/**
 * The bot a fork becomes a thread of: the person's own live bot, or a thread
 * of it, forked where that bot is. Any other fork is a bot of its own.
 */
export function threadBotOf(
  rows: readonly TaskChatRow[],
  chatId: string,
  sourceHostId: string,
  target: ComputerClient,
): TaskChatRow | null {
  const source = rows.find((row) => row.id === chatId);
  if (source === undefined || source.chatKind === "agent") return null;
  const botId = source.chatKind === "thread" ? source.threadOf : source.id;
  const bot = rows.find((row) => row.id === botId);
  const { remote } = target;
  const served = remote?.unaryVersion("epic.createChat");
  const at = (row: TaskChatRow) => row.hostId ?? sourceHostId;
  return bot !== undefined &&
    bot.chatKind === "bot" &&
    bot.ownedByViewer &&
    bot.archivedAt === null &&
    bot.userId === source.userId &&
    at(bot) === remote?.hostId &&
    at(source) === remote.hostId &&
    served?.major === THREADS.major &&
    served.minor >= THREADS.minor
    ? bot
    : null;
}
