import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type {
  CreateChatForkSourceV11,
  CreateChatRequestV16,
  CreateChatThread,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  WorktreeBindingWorkspaceMode,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostMethodVersionUnsatisfiedError,
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { classifyRecoverableForkFailure } from "@/lib/chats/recoverable-fork-refusal";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { withoutMarkdownMarks } from "@/lib/composer/mentions/mention-names-in-text";
import { displayTitle } from "@/lib/display-title";
import {
  beginPendingChatCreation,
  clearPendingChatCreation,
} from "@/lib/chats/pending-chat-creations";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  BLOCK_SEPARATOR,
  markdownToPlainText,
} from "@/lib/markdown/markdown-to-plain-text";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  CREATE_CHAT_THREAD_REQUIREMENT,
  readNegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { toastFromHostErrorWithDetail } from "@/lib/host-error-toast";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { queryClient } from "@/lib/query-client";
import { reportEpicCreateRefusal } from "@/lib/epics/report-epic-create-refusal";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  forgetChatGreeting,
  markChatGreetingOpened,
  readChatGreeting,
  recordChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { classifiableChat, isSettledBot } from "./classify-task-chat";
import {
  NEW_THREAD_TITLE,
  openCreatedThread,
  openInBotsPane,
  openInBotsPaneOnLeft,
  openInSidePane,
  openThread,
  taskChatTileRef,
} from "./open-task-pane";
import { readChatUse, whenChatUseKnown } from "./unused-chat";
import {
  OlderComputerError,
  olderComputerCreateRefusal,
  refuseChatOnOlderComputer,
} from "./older-computer";
import { chatPowersNotice } from "./chat-powers";
import { readChatPowers } from "./use-chat-powers";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  readNewBotsDetailedView,
  startNewBotInView,
} from "@/stores/courier/courier-detailed-view-store";
import { chatTitleKindIn, taskChatCensus } from "./task-chat-census";

/** The bot message a thread is branched from. */
export interface BotThreadAnchor {
  /** The bubble's content-block id. */
  readonly messageId: string;
  /** When the bubble was sent, in ms, or `null` when the transcript does not say. */
  readonly at: number | null;
  /** The bubble's text, which the thread is titled from. */
  readonly text: string;
}

const TITLE_MAX_CHARS = 48;

/**
 * What a person reads when the host refuses a thread because the task's chats
 * on it cannot hold one yet. The host's own message is left out: it is written
 * for the CLI and agents.
 */
const THREADS_NOT_YET_HELD_MESSAGE = "This task can't hold threads yet.";

/**
 * What a person reads when the bot's computer turns out, as the thread is
 * sent, to run a Traycer that cannot make threads: nothing was sent.
 */
const THREAD_NEEDS_NEWER_COMPUTER_MESSAGE =
  "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.";

/**
 * Whether a host's `epic.createChat` reads `thread`. A host below `@1.6`
 * strips the key and makes a plain chat, so nothing may offer a thread there.
 */
export function createsThreads(version: NegotiatedMethodVersion): boolean {
  const required = CREATE_CHAT_THREAD_REQUIREMENT.version;
  return (
    version !== null &&
    version !== false &&
    version.major === required.major &&
    version.minor >= required.minor
  );
}

/**
 * A message's first line with text in it, without the mark that starts a
 * heading, quote or list item. The marks inside the line stay, for
 * `mentionNamesInText` to take out around the mentions and `@` words they
 * must not touch.
 */
export function threadPreviewLine(text: string): string {
  return (
    text
      .split(/\r\n?|\n/)
      .map((candidate) =>
        candidate
          .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
          .trim(),
      )
      .find((candidate) => withoutMarkdownMarks(candidate).trim().length > 0) ??
    ""
  );
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A preview line cut to a tab's width. */
export function threadPreviewTitle(line: string): string {
  const trimmed = line.trim();
  if (trimmed.length <= TITLE_MAX_CHARS) return trimmed;
  // Cut between graphemes, so an emoji or an accented letter is never split.
  let cut = 0;
  for (const { index, segment } of GRAPHEMES.segment(trimmed)) {
    if (index + segment.length > TITLE_MAX_CHARS - 1) break;
    cut = index + segment.length;
  }
  return `${trimmed.slice(0, cut).trimEnd()}…`;
}

/**
 * The name a bot message gives the thread branched from it: its first sentence
 * of three words or more, or the whole message when none has that many, cut to
 * five words with "…" when it had more, its closing punctuation dropped and its
 * first letter capitalised. Each block of the message reads as its own
 * sentence. `""` for a message with no text.
 */
function threadNameFromAnchor(text: string): string {
  const blocks = markdownToPlainText(text)
    .split(BLOCK_SEPARATOR)
    .map((block) => block.replace(/\s+/g, " ").trim())
    .filter((block) => block.length > 0);
  const sentence =
    blocks
      .flatMap((block) => block.split(/(?<=[.?!])\s+/))
      .find((candidate) => candidate.split(" ").length >= 3) ??
    blocks.join(" ");
  const words = sentence.replace(/[.?!,:;]+$/, "").split(" ");
  const name = `${words.slice(0, 5).join(" ")}${words.length > 5 ? "…" : ""}`;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * What a thread is called: its title; or, while it has none, the name the
 * message it branched from gives it, which is the title it is created with;
 * or "New thread" until its first message names it.
 */
export function threadDisplayTitle(
  title: string,
  anchorText: string | null,
): string {
  if (title.length > 0) return title;
  const provisional =
    anchorText === null ? "" : threadNameFromAnchor(anchorText);
  return provisional.length === 0 ? NEW_THREAD_TITLE : provisional;
}

/**
 * Bots and threads being created, by task, bot and anchor, from the click
 * until the created chat is in the task's rows or the create fails, and while
 * a click waits to learn whether an open new one is unused. A second click in
 * that window would make a second chat the person did not ask for.
 */
const creating = new Set<string>();

/** How long a click waits on an open new chat's conversation before leaving it to load. */
const REUSE_WAIT_MS = 15_000;

function creationKey(
  taskId: string,
  botChatId: string | null,
  anchorMessageId: string | null,
): string {
  return JSON.stringify([taskId, botChatId, anchorMessageId]);
}

/** What a thread forked from its bot or from a thread of that bot carries. */
export interface ThreadFork {
  readonly forkSource: CreateChatForkSourceV11;
  /** The source thread's own workspace, or `null` for the bot's folders. */
  readonly worktreeIntent: WorktreeIntent | null;
}

const BLANK_THREAD = { forkSource: null, worktreeIntent: null } as const;

/**
 * Open the thread of `botChatId` that branches from `anchor`, creating it on
 * the bot's own host when the message has none yet: one thread per bot
 * message. `null` makes a fresh thread.
 *
 * A thread from a message is created with the name that message gives it,
 * which no reply changes. A fresh thread, or one whose message has no text, is
 * created untitled, and its host names it by its first message.
 *
 * Not a hook: it runs from a click on a bubble or a bot's row, and reads the
 * app-wide binding and query client the providers hand the rest of the app.
 * Does nothing when the task has no live session, the chat is not in it or
 * is not a settled bot of it (`isSettledBot`), or its host cannot make
 * threads; says the bot's notice when a person may not write to it.
 *
 * With a `fork`, a thread this call creates is a fork of the bot or of a
 * thread of it, holding that conversation up to the fork's boundary; one the
 * host cannot fork starts blank instead. `null` starts it blank.
 */
export function createBotThread(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  fork: ThreadFork | null,
): void {
  startBotThread(taskId, botChatId, anchor, { draft: null, fork });
}

/**
 * `createBotThread`, with `draft` put into the message box of a thread this
 * call CREATES, as a quote the person can edit or clear before sending
 * (Cross Question's question). The box is filled when the host answers that
 * it made the thread, and only while it is still empty: a thread whose row
 * opened first, and in whose box the person has already written, keeps what
 * they wrote. A create that is refused or lost writes nothing. A thread that
 * already exists at `anchor` opens with its box as it is.
 */
export function createBotThreadWithDraft(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  start: { readonly draft: JsonContent; readonly fork: ThreadFork | null },
): void {
  startBotThread(taskId, botChatId, anchor, start);
}

/** Opens the viewer's thread of the bot at the anchor, if it has one. */
function openedExistingThread(
  taskId: string,
  chats: OpenEpicState["chats"]["byId"],
  botChatId: string,
  anchorMessageId: string | null,
): boolean {
  if (anchorMessageId === null) return false;
  const existing = viewersThreadAt(chats, botChatId, anchorMessageId);
  if (existing === null) return false;
  openThread(taskId, existing.id);
  return true;
}

function startBotThread(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  start: {
    readonly draft: JsonContent | null;
    readonly fork: ThreadFork | null;
  },
): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const state = handle.store.getState();
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, botChatId)) return;
  const anchorMessageId = anchor === null ? null : anchor.messageId;
  if (openedExistingThread(taskId, chats, botChatId, anchorMessageId)) return;
  const census = taskChatCensus(state);
  if (!isSettledBot(classifiableChat(chats[botChatId]), census)) return;
  const key = creationKey(taskId, botChatId, anchorMessageId);
  if (creating.has(key)) return;
  const hostId = chats[botChatId].hostId ?? handle.hostId;
  if (!createsThreads(readNegotiatedMethodVersion(hostId, "epic.createChat")))
    return;
  // Read again now: a click after the bot closed to people, or an action
  // queued until its task opened, starts no thread, and says why as the
  // bot's own notice does. The task's own computer on an older Traycer is
  // said for the whole task by the create's own check.
  const powers = readChatPowers(handle, botChatId, hostId);
  const onOlderTaskComputer =
    powers === "older" && hostId === getEpicSessionHandleHostId(handle);
  if (powers !== "full" && !onOlderTaskComputer) {
    toast.error(
      chatPowersNotice(
        powers,
        chatTitleKindIn(handle.store.getState(), botChatId),
      ),
    );
    return;
  }
  const name = anchor === null ? "" : threadNameFromAnchor(anchor.text);
  const chatId = uuidv4();
  sendTaskChatCreate({
    handle,
    key,
    chatId,
    hostId,
    title: name,
    // The host files a thread under its bot either way; naming the bot here
    // keeps a host that reads `parentId` from filing it at the top level.
    parentId: botChatId,
    thread: {
      botChatId,
      anchorMessageId,
      anchorAt:
        anchor === null || anchor.at === null ? null : Math.round(anchor.at),
    },
    // The host gives a thread its bot's folders when it names none.
    ...(start.fork ?? BLANK_THREAD),
    workspaceMode: null,
    failure: "Couldn't create the thread.",
    failed: () => undefined,
    created: (ownerUserId) => {
      if (start.draft !== null)
        fillEmptyBox({ epicId: taskId, chatId }, start.draft);
      openCreatedThread({
        taskId,
        chatId,
        name,
        ownerHostId: hostId,
        ownerUserId,
        sessionHostId: handle.hostId,
      });
    },
  });
}

/**
 * Puts `quote` and an empty line under it in the message box at `address`,
 * when the box holds nothing: no text, no image or file, no browser note. A
 * box the person has written in, or holding a queued message being edited,
 * is left as it is.
 */
function fillEmptyBox(address: ChatDraftAddress, quote: JsonContent): void {
  const box = readComposerDraftSnapshot(address);
  if (contentIsSubmittable(box.content) || box.browserAnnotations.length > 0)
    return;
  useComposerDraftStore
    .getState()
    .replaceDraft(
      address,
      { type: "doc", content: [quote, { type: "paragraph" }] },
      null,
    );
}

/**
 * Where a fork of `chatId` goes (`/btw`, `/side`, Cross Question, the fork
 * dialog): a new thread of its bot, forked from `chatId`, a refusal the person
 * reads, or a forked copy as for any other chat.
 */
export type SideConversation =
  | { readonly kind: "thread"; readonly botChatId: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "fork" };

const FORK: SideConversation = { kind: "fork" };

/**
 * Where a fork of the chat `chatId` of `taskId` made on `hostId` goes. A bot
 * of the viewer's forks into a new thread of its own, and a thread into a
 * sibling one, since a thread holds no threads. Everything else is forked as
 * before: an agent, a chat whose kind is not settled, a teammate's bot (the
 * host makes threads only on the person's own bots), a fork onto another host
 * than the bot's, a chat on a host that cannot make threads, and any chat of a
 * task with no live session. A bot the person may not write to right now is
 * refused with the bot's own notice.
 */
export function sideConversationOf(
  taskId: string,
  chatId: string,
  hostId: string,
): SideConversation {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return FORK;
  const state = handle.store.getState();
  const bot = viewersLiveBotAskedIn(state, chatId);
  if (bot === null) return FORK;
  const botChatId = bot.id;
  // A thread lives on its bot's host, the host this chat's tab is bound to.
  if ((bot.hostId ?? handle.hostId) !== hostId) return FORK;
  if (!createsThreads(readNegotiatedMethodVersion(hostId, "epic.createChat")))
    return FORK;
  const powers = readChatPowers(handle, botChatId, hostId);
  const onOlderTaskComputer =
    powers === "older" && hostId === getEpicSessionHandleHostId(handle);
  if (powers !== "full" && !onOlderTaskComputer) {
    return {
      kind: "refused",
      message: chatPowersNotice(powers, chatTitleKindIn(state, botChatId)),
    };
  }
  const older = olderComputerCreateRefusal(taskId, hostId);
  if (older !== null) return { kind: "refused", message: older };
  return { kind: "thread", botChatId };
}

/**
 * The bot a fork of `chatId` makes a thread of - the chat itself for a bot,
 * its bot for a thread - when that bot is a settled, live bot of the viewer's;
 * `null` otherwise.
 */
function viewersLiveBotAskedIn(
  state: OpenEpicState,
  chatId: string,
): ChatProjection | null {
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const kind = chatTitleKindIn(state, chatId);
  let botChatId: string | null = null;
  if (kind === "bot") botChatId = chatId;
  if (kind === "thread") botChatId = chats[chatId].threadOf ?? null;
  if (botChatId === null || !Object.hasOwn(chats, botChatId)) return null;
  const bot = chats[botChatId];
  if (!bot.ownedByViewer || bot.archivedAt !== null) return null;
  const census = taskChatCensus(state);
  return isSettledBot(classifiableChat(bot), census) ? bot : null;
}

/**
 * Open the thread `chatId` this client is creating for `/btw` in the task's
 * side pane, as soon as it is asked. It is marked as being created, so the
 * tab stays open until the thread is among the task's rows; the question's
 * handoff then owns that mark.
 */
export function openAskedThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string;
}): void {
  const handle = getOpenEpicRegistry().peek(input.taskId);
  if (handle === null) return;
  useEpicCanvasStore.getState().markArtifactPendingCreate(input.chatId);
  openInSidePane(
    input.taskId,
    taskChatTileRef({
      taskId: input.taskId,
      chatId: input.chatId,
      name: NEW_THREAD_TITLE,
      ownerHostId: input.hostId,
      ownerUserId: input.ownerUserId,
      sessionHostId: handle.hostId,
    }),
  );
}

/**
 * Open the thread `chatId` this client has just forked on `hostId` in the
 * task's side pane, once it is among the task's rows (`openCreatedThread`).
 * A fork that asks a question opens through {@link openAskedThread} instead.
 */
export function openForkedThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | null;
  /** The title it was created with, `""` for untitled. */
  readonly name: string;
}): void {
  const handle = getOpenEpicRegistry().peek(input.taskId);
  if (handle === null) return;
  openCreatedThread({
    taskId: input.taskId,
    chatId: input.chatId,
    name: input.name,
    ownerHostId: input.hostId,
    ownerUserId: input.ownerUserId,
    sessionHostId: handle.hostId,
  });
}

/**
 * Say why a thread was not made, for the refusals only a thread meets: its
 * computer turned out to run a Traycer that cannot make threads, its store
 * cannot hold one yet, or its task is being updated. Returns whether it was
 * one of them; any other error is the caller's to report.
 */
export function reportThreadCreateRefusal(
  taskId: string,
  hostId: string,
  error: HostRpcError,
): boolean {
  if (error instanceof HostMethodVersionUnsatisfiedError) {
    toast.error(THREAD_NEEDS_NEWER_COMPUTER_MESSAGE);
    return true;
  }
  if (error.code === "CHAT_STORE_FEATURE_UNAVAILABLE") {
    toast.error(THREADS_NOT_YET_HELD_MESSAGE);
    return true;
  }
  if (error.code === "TASK_UPDATING") {
    const handle = getOpenEpicRegistry().peek(taskId);
    if (handle === null) toast.error(TASK_UPDATING_MESSAGE);
    else showTaskUpdatingToast(handle, hostId);
    return true;
  }
  return false;
}

/**
 * Add a bot to `taskId`: an untitled top-level chat on the task's own
 * computer, opened as a tab in its bots pane. It opens empty, as a new thread
 * does, and runs no turn until the person sends its first message, which
 * titles it. A new bot of this device's whose tab is open and unused is
 * focused instead of making another, and one whose conversation is still
 * loading is focused and waited on. A task closed before the host answers
 * stays closed: the new bot waits as the front tab of its bots pane for the
 * task to be opened again.
 *
 * Not a hook, as {@link createBotThread}. Does nothing when the task has no
 * live session. Returns whether it focused such an open bot; `false` when it
 * sent a create, whose bot opens only once the host makes it, or did nothing.
 */
export function createTaskBot(taskId: string): boolean {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return false;
  const key = creationKey(taskId, null, null);
  if (creating.has(key)) return false;
  const reused = reuseNewChat({
    taskId,
    key,
    matches: (chatId) => readChatGreeting(chatId)?.script === "bot",
    open: (ref) => {
      openInBotsPane(taskId, ref);
    },
    retry: () => {
      createTaskBot(taskId);
    },
  });
  if (reused) return true;
  const hostId = handle.hostId;
  const chatId = uuidv4();
  // Recorded before the create leaves, so the bot is known as this device's
  // new bot, and the tab that asked for it opens it, even when a reload loses
  // the create's answer.
  recordChatGreeting({
    chatId,
    taskId,
    script: "bot",
    mode: "none",
    at: Date.now(),
    opensInTabId: useEpicCanvasStore.getState().resolveTabIdForEpic(taskId),
  });
  // The view picked when the person asked for it, given here and nowhere
  // else: the create's answer and a reload's reopen leave it alone.
  startNewBotInView(chatId, readNewBotsDetailedView());
  sendTaskChatCreate({
    handle,
    key,
    chatId,
    hostId,
    title: "",
    parentId: null,
    thread: undefined,
    ...BLANK_THREAD,
    workspaceMode: (client) => taskWorkspaceMode(client, taskId),
    failure: "Couldn't add the bot.",
    failed: () => {
      forgetChatGreeting(chatId);
    },
    created: (ownerUserId) => {
      markChatGreetingOpened(chatId);
      openInBotsPaneOnLeft(
        taskId,
        taskChatTileRef({
          taskId,
          chatId,
          name: displayTitle("", "bot"),
          ownerHostId: hostId,
          ownerUserId,
          sessionHostId: handle.hostId,
        }),
      );
    },
  });
  return false;
}

/**
 * Open the new bot `chatId` of `taskId`, which a click asked for in a tab
 * whose window then lost the create's answer, once its record is in the task.
 * A closed task stays closed, with the bot as the front tab of its bots pane.
 */
export function openAskedNewBot(taskId: string, chatId: string): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId)) return;
  const chat = chats[chatId];
  markChatGreetingOpened(chatId);
  if (!chat.ownedByViewer || chat.archivedAt !== null) return;
  openInBotsPaneOnLeft(
    taskId,
    taskChatTileRef({
      taskId,
      chatId,
      name: displayTitle(chat.title, "bot"),
      ownerHostId: chat.hostId,
      ownerUserId: chat.userId,
      sessionHostId: handle.hostId,
    }),
  );
}

/**
 * How a new top-level chat of `taskId` takes the task's folders, decided as
 * the new-conversation modal decides it: it runs in them when the task has
 * any, and folderless when it has none. A chat with neither a binding nor a
 * task folder cannot send.
 */
async function taskWorkspaceMode(
  client: HostClient<HostRpcRegistry>,
  taskId: string,
): Promise<WorktreeBindingWorkspaceMode> {
  const listing = await client.request("worktree.listBindingsForEpic", {
    epicId: taskId,
  });
  return deriveWorkspaceMode(listing.rows.length, null);
}

/**
 * Create the chat `chatId` of the task titled `title` (`""` for untitled) on
 * `hostId`, show it in the task at once, and hand `created` its owner, or run
 * `failed` when the create cannot be sent, is refused or gets no answer. `key`
 * is held from now until `created` has run and the chat is in the task's
 * rows, or the create fails, so the same click cannot create twice.
 */
function sendTaskChatCreate(input: {
  readonly handle: OpenEpicStoreHandle;
  readonly key: string;
  /** The host makes the chat under this caller-minted id. */
  readonly chatId: string;
  readonly hostId: string;
  readonly title: string;
  readonly parentId: string | null;
  /** The bot thread to open, or `undefined` for any other chat. */
  readonly thread: CreateChatThread | undefined;
  /**
   * The chat the thread forks, or `null` for a blank one. A fork the host
   * refuses as `classifyRecoverableForkFailure` reads it is sent once more
   * without it, in the same folders.
   */
  readonly forkSource: CreateChatForkSourceV11 | null;
  /** The folders the chat works in, or `null` to let the host decide. */
  readonly worktreeIntent: WorktreeIntent | null;
  /** Reads how the chat takes the task's folders, or `null` to let the host decide. */
  readonly workspaceMode:
    | ((
        client: HostClient<HostRpcRegistry>,
      ) => Promise<WorktreeBindingWorkspaceMode>)
    | null;
  readonly failure: string;
  readonly failed: () => void;
  readonly created: (ownerUserId: string | null) => void;
}): void {
  const { handle, key, chatId, hostId, title, parentId, thread } = input;
  const { forkSource, worktreeIntent } = input;
  const client = resolveNamedHostClient(getHostBindingSnapshot(), hostId);
  if (client === null) {
    input.failed();
    return;
  }
  const taskId = handle.epicId;
  const request: CreateChatRequestV16 = {
    epicId: taskId,
    parentId,
    hostId,
    title,
    chatId,
    ...(thread === undefined ? {} : { thread }),
    ...(forkSource === null ? {} : { forkSource }),
    ...(worktreeIntent === null
      ? {}
      : {
          worktreeIntent,
          workspaceMode: deriveWorkspaceMode(
            worktreeIntent.entries.length,
            worktreeIntent,
          ),
        }),
  };
  const ownerUserId = useAuthStore.getState().profile?.userId ?? null;
  creating.add(key);
  const release = (): void => {
    creating.delete(key);
  };
  const workspaceMode =
    input.workspaceMode === null
      ? Promise.resolve(null)
      : input.workspaceMode(client);
  workspaceMode
    .then((mode) => {
      refuseChatOnOlderComputer(taskId, hostId);
      const payload =
        mode === null ? request : { ...request, workspaceMode: mode };
      // A thread goes only to a host that reads it, checked on the handshake
      // the request itself rides: an older one would make a plain chat.
      return client.requestWithOptions("epic.createChat", payload, {
        idempotencyKey: null,
        responseTimeoutMs: null,
        requiredHostMethodVersion:
          thread === undefined ? null : CREATE_CHAT_THREAD_REQUIREMENT,
        signal: undefined,
      });
    })
    .then((response) => {
      if (response.refusal !== undefined) {
        release();
        input.failed();
        reportEpicCreateRefusal(response.refusal, hostId);
        return;
      }
      beginPendingChatCreation(taskId, {
        chatId,
        hostId,
        parentChatId: parentId,
        title,
        ownerUserId,
        thread,
      });
      input.created(ownerUserId);
      releaseOnceProjected(handle, chatId, release);
      invalidateEpicChatRecords(queryClient, hostId);
    })
    .catch((error: unknown) => {
      release();
      clearPendingChatCreation(taskId, chatId);
      if (error instanceof OlderComputerError) {
        input.failed();
        toast.error(error.message);
        return;
      }
      const hostError = toHostRpcError(error, "epic.createChat");
      if (
        forkSource !== null &&
        classifyRecoverableForkFailure(hostError) !== null
      ) {
        sendTaskChatCreate({ ...input, forkSource: null });
        return;
      }
      input.failed();
      // The refusals only a thread meets: an older computer, a store with no
      // column for a thread's origin, a task still being updated. Expected,
      // and nothing was written, so nothing to report.
      if (
        thread !== undefined &&
        reportThreadCreateRefusal(taskId, hostId, hostError)
      ) {
        return;
      }
      // The task's chat file is still in its old format: the host makes no
      // nested chat in it until it is updated, and writes nothing.
      if (hostError.code === "TASK_UPDATING") {
        showTaskUpdatingToast(handle, hostId);
        return;
      }
      toastFromHostErrorWithDetail(hostError, input.failure);
    });
}

/** The open watch of each task-updating toast still up, by the toast's id. */
const taskUpdatingToastWatches = new Map<string, () => void>();

/**
 * The refusal for a task whose chats are still being updated: one toast per
 * task and host, a repeat raising the same one. It closes as soon as the
 * task's status lane says the file has stepped (a run labelling or done), so
 * it never outlives the restart it asks for; a run that could not finish may
 * leave the file old, and the toast's sentence true, so that keeps it. That
 * lane speaks only for its own host's file, so a refusal from another host
 * keeps the toast's own lifetime.
 */
function showTaskUpdatingToast(
  handle: OpenEpicStoreHandle,
  hostId: string,
): void {
  const id = `task-updating:${hostId}:${handle.epicId}`;
  const stopWatching = (): void => {
    taskUpdatingToastWatches.get(id)?.();
    taskUpdatingToastWatches.delete(id);
  };
  stopWatching();
  toast.error(TASK_UPDATING_MESSAGE, {
    id,
    onDismiss: stopWatching,
    onAutoClose: stopWatching,
  });
  if (hostId !== handle.hostId) return;
  taskUpdatingToastWatches.set(
    id,
    handle.store.subscribe((state) => {
      const outcome = state.chatMigration.result?.outcome;
      if (outcome !== "done" && outcome !== "updating") return;
      stopWatching();
      toast.dismiss(id);
    }),
  );
}

function releaseOnceProjected(
  handle: OpenEpicStoreHandle,
  chatId: string,
  release: () => void,
): void {
  if (Object.hasOwn(handle.store.getState().chats.byId, chatId)) {
    release();
    return;
  }
  const unsubscribe = handle.store.subscribe((state) => {
    if (!Object.hasOwn(state.chats.byId, chatId)) return;
    unsubscribe();
    release();
  });
}

/**
 * Open a thread of `botChatId` with no anchor. A fresh thread of the same bot
 * whose tab is open and unused is focused instead of making another, and one
 * whose conversation is still loading is focused and waited on; once its tab
 * is closed, the plus makes a new one.
 */
export function startFreshThread(taskId: string, botChatId: string): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const key = creationKey(taskId, botChatId, null);
  if (creating.has(key)) return;
  const reused = reuseNewChat({
    taskId,
    key,
    matches: (chatId) => {
      const chats = handle.store.getState().chats.byId;
      return (
        Object.hasOwn(chats, chatId) &&
        isViewersThread(chats[chatId], botChatId, null)
      );
    },
    open: (ref) => {
      openInSidePane(taskId, ref);
    },
    retry: () => {
      startFreshThread(taskId, botChatId);
    },
  });
  if (reused) return;
  createBotThread(taskId, botChatId, null, null);
}

/**
 * Focus the open tab of a new chat of the viewer's that `matches` and is
 * unused, rather than make another. When none is but one has not said yet, it
 * is focused and waited on under `key`, and `retry` runs the click again once
 * it turns out to be in use. Returns whether a tab was focused.
 */
function reuseNewChat(input: {
  readonly taskId: string;
  readonly key: string;
  readonly matches: (chatId: string) => boolean;
  readonly open: (ref: EpicCanvasTileRef) => void;
  readonly retry: () => void;
}): boolean {
  const { taskId, key } = input;
  const canvasStore = useEpicCanvasStore.getState();
  const tabId = canvasStore.resolveTabIdForEpic(taskId);
  const canvas = tabId === null ? undefined : canvasStore.canvasByTabId[tabId];
  if (canvas === undefined) return false;
  let loading: {
    readonly ref: EpicCanvasTileRef;
    readonly chatId: string;
    readonly hostId: string;
  } | null = null;
  for (const ref of Object.values(canvas.tilesByInstanceId)) {
    if (ref?.type !== "chat" || !input.matches(ref.id)) continue;
    const use = readChatUse(taskId, ref.id, ref.hostId);
    if (use === "unused") {
      input.open(ref);
      return true;
    }
    if (use === "unknown" && loading === null) {
      loading = { ref, chatId: ref.id, hostId: ref.hostId };
    }
  }
  if (loading === null) return false;
  input.open(loading.ref);
  creating.add(key);
  whenChatUseKnown({
    taskId,
    chatId: loading.chatId,
    sessionHostId: loading.hostId,
    timeoutMs: REUSE_WAIT_MS,
    answered: (use) => {
      creating.delete(key);
      if (use === "kept") input.retry();
    },
  });
  return true;
}

/**
 * The viewer's thread of `botChatId` from the bot message `anchorMessageId`:
 * the oldest, should an earlier client have made more than one.
 */
export function viewersThreadAt(
  chats: Readonly<Record<string, ChatProjection>>,
  botChatId: string,
  anchorMessageId: string,
): ChatProjection | null {
  let oldest: ChatProjection | null = null;
  for (const chat of Object.values(chats)) {
    if (!isViewersThread(chat, botChatId, anchorMessageId)) continue;
    if (oldest === null || chat.createdAt < oldest.createdAt) oldest = chat;
  }
  return oldest;
}

/** The viewer's own live thread of `botChatId` from `anchorMessageId` (`null` for a fresh one). */
function isViewersThread(
  chat: ChatProjection,
  botChatId: string,
  anchorMessageId: string | null,
): boolean {
  return (
    chat.threadOf === botChatId &&
    (chat.anchorMessageId ?? null) === anchorMessageId &&
    chat.ownedByViewer &&
    chat.archivedAt === null
  );
}
