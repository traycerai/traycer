import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { CreateChatInitialMessageV15 } from "@traycer/protocol/host/epic/unary-schemas";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import {
  classifyRecoverableForkFailure,
  type RecoverableForkFailure,
} from "@/lib/chats/recoverable-fork-refusal";
import {
  sideChatTitle,
  type SideChatCommandSplit,
} from "@/lib/chats/side-chat-command";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  threadForkWorktreeIntent,
  visibleWorktreeIntent,
} from "@/lib/worktree/fork-workspace-seed";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import {
  resolveAccountContext,
  useAccountContextStore,
} from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { queuedRowWorktreeIntentAfterEdit } from "@/stores/chats/queue-edit-custody";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import type { Chat, ChatSession, ComputerClient } from "../../../client";
import { CreateRefused, request } from "../../create/creation";
import { confirmFirstMessage } from "../../create/first-message";
import { withTask } from "../../task/live";
import { threadBotOf } from "../../task/place/fork-source";
import { folderKey } from "../folders/state";
import { pictureHome } from "./draft-port";
import type { QueuedEdit } from "./editing";
import { withChatImages } from "./uploads";

const ROWS_TIMEOUT_MS = 5_000;
const NONE_KEPT: ReadonlySet<string> = new Set();

/** Why this person's own bot can't take a thread from here, or null. */
function threadRefusal(
  rows: readonly TaskChatRow[],
  chatId: string,
  hostId: string,
): string | null {
  const source = rows.find((row) => row.id === chatId);
  if (source === undefined || source.chatKind === "agent") return null;
  const botId = source.chatKind === "thread" ? source.threadOf : source.id;
  const bot = rows.find((row) => row.id === botId);
  if (
    bot === undefined ||
    bot.chatKind !== "bot" ||
    !bot.ownedByViewer ||
    bot.archivedAt !== null
  )
    return null;
  if (bot.userId !== source.userId)
    return "You can only start a thread on your own bot.";
  return (bot.hostId ?? hostId) !== hostId ||
    (source.hostId ?? hostId) !== hostId
    ? "Start the thread from your bot on its own computer."
    : null;
}

/** The folders picked for what is in the field, over those the chat runs in. */
function pickedFolders(
  session: ChatSession,
  hostId: string,
  edit: QueuedEdit | null,
) {
  const picked = readStagedWorktreeIntent(folderKey({ hostId, session, edit }));
  if (edit === null) return picked;
  const waiting = session.store
    .getState()
    .queue.items.find(({ queueItemId }) => queueItemId === edit.queueItemId);
  return queuedRowWorktreeIntentAfterEdit(
    waiting?.kind === "prompt" ? (waiting.worktreeIntent ?? null) : null,
    picked,
  );
}

export interface SideQuestion {
  /** The computer the app works through, whose list of chats is on screen. */
  readonly serving: ComputerClient;
  /** The computer of the chat it is asked from. */
  readonly owner: ComputerClient;
  readonly taskId: string;
  readonly chat: Chat;
  readonly session: ChatSession;
  /** The waiting message the question is typed over. */
  readonly edit: QueuedEdit | null;
  readonly split: SideChatCommandSplit;
  readonly draftKey: string;
  readonly settings: ChatRunSettings;
  /** The new chat starts without what was said in this one. */
  readonly onHistoryUnavailable: (reason: RecoverableForkFailure) => void;
}

/**
 * Asks a question in a copy of the chat and leaves the chat alone. In a bot's
 * chat the copy is a new thread of the bot. Answers the new chat, and throws
 * `CreateRefused` with words for the person when there is none.
 */
export async function startSideChat({
  serving,
  owner,
  taskId,
  chat,
  session,
  edit,
  split,
  draftKey,
  settings,
  onHistoryUnavailable,
}: SideQuestion): Promise<Chat> {
  const { remote } = owner;
  if (remote === null)
    throw new CreateRefused("Side conversations need a computer.");
  const { hostId } = remote;
  const asks = contentIsSubmittable(split.rest);
  const folders = pickedFolders(session, hostId, edit);
  const [content, bot] = await Promise.all([
    withChatImages(split.rest, remote, false, NONE_KEPT, pictureHome(draftKey)),
    withTask(serving, taskId, async (held): Promise<TaskChatRow | null> => {
      await held.until(({ status }) => status !== "loading", ROWS_TIMEOUT_MS);
      const { rows } = held.current();
      const refusal = threadRefusal(rows, chat.id, hostId);
      if (refusal !== null) throw new CreateRefused(refusal);
      return threadBotOf(rows, chat.id, hostId, owner);
    }),
  ]);
  const state = session.store.getState();
  const intent = (
    bot === null ? visibleWorktreeIntent : threadForkWorktreeIntent
  )(state.worktreeBinding, folders);
  const title = sideChatTitle(
    split.command,
    extractPlainTextFromComposerJSONContent(split.rest),
    state.chat?.title ?? chat.title,
  );
  const opening: CreateChatInitialMessageV15 | null = asks
    ? {
        messageId: globalThis.crypto.randomUUID(),
        clientActionId: globalThis.crypto.randomUUID(),
        content,
        settings,
        sender: { type: "user", userId: remote.userId },
        accountContext: resolveAccountContext(
          useAccountContextStore.getState().accountContext,
          new Set(
            useAuthStore.getState().shareableTeams.map((team) => team.teamId),
          ),
        ),
        sentFromHostId: null,
      }
    : null;
  const chatId = globalThis.crypto.randomUUID();
  const create = (history: boolean) =>
    request(remote, "epic.createChat", {
      epicId: taskId,
      hostId,
      chatId,
      title,
      parentId: bot?.id ?? chat.id,
      settings,
      // Without folders of the chat's own, a thread gets its bot's.
      ...(bot !== null && intent === null
        ? {}
        : {
            workspaceMode: deriveWorkspaceMode(
              intent?.entries.length ?? 0,
              intent,
            ),
            worktreeIntent: intent,
          }),
      initialMessage: opening,
      forkSource: history
        ? {
            boundary: "latest",
            sourceChatId: chat.id,
            sourceOwnerUserId: state.chat?.userId ?? null,
          }
        : null,
      ...(bot === null
        ? {}
        : {
            thread: {
              botChatId: bot.id,
              anchorMessageId: null,
              anchorAt: null,
            },
          }),
    });
  const answer = await create(true).catch((error: unknown) => {
    const reason =
      error instanceof HostRpcError
        ? classifyRecoverableForkFailure(error)
        : null;
    if (reason === null) throw error;
    onHistoryUnavailable(reason);
    return create(false);
  });
  if (answer.refusal)
    throw new CreateRefused(
      `${answer.refusal.message} ${answer.refusal.remedy}`,
    );
  if (opening !== null && answer.initialTurnStarted !== true)
    void confirmFirstMessage(remote, taskId, answer.chatId, opening);
  const now = Date.now();
  return {
    id: answer.chatId,
    title,
    ...(bot === null ? {} : { kind: "thread" as const, threadOf: bot.id }),
    parentId: bot?.id ?? chat.id,
    createdAt: now,
    updatedAt: now,
    ...(hostId === serving.remote?.hostId ? {} : { remoteHostId: hostId }),
  };
}
