import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type {
  CreateChatForkSourceV11,
  CreateChatThread,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { readNextBotHostId } from "@/hooks/host/use-new-bot-host-pin";
import { finishSentDraft } from "@/lib/bots-in-tasks/finish-closed-draft";
import { displayTitle } from "@/lib/display-title";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  CREATE_CHAT_DRAFT_SEND_REQUIREMENT,
  CREATE_CHAT_THREAD_PLACE_REQUIREMENT,
  CREATE_CHAT_THREAD_REQUIREMENT,
  readNegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  adoptReleasedChatDraft,
  awaitsHandOver,
  chatDraftOccupied,
  createChatDraft,
  createWrittenChatDraft,
  draftHasInput,
  closeChatDraft,
  readChatDraft,
  readReleasedChatDrafts,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import {
  NEW_THREAD_TITLE,
  openCreatedThread,
  openInBotsPaneOnLeft,
  openInSidePane,
  openThread,
  taskChatTileRef,
} from "./open-task-pane";
import { firstHostForNewBot } from "./new-bot-host";
import {
  olderComputerCreateRefusal,
  olderComputerHidesTeamChat,
} from "./older-computer";
import { chatPowersNotice } from "./chat-powers";
import { readChatPowers } from "./use-chat-powers";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  threadNameFromAnchor,
  threadPreviewLine,
  threadPreviewTitle,
} from "./thread-title";

export { threadPreviewLine, threadPreviewTitle };

/** The bot message a thread is branched from. */
export interface BotThreadAnchor {
  /** The bubble's content-block id. */
  readonly messageId: string;
  /** When the bubble was sent, in ms, or `null` when the transcript does not say. */
  readonly at: number | null;
  /** The displayed text, used for replies and to name a thread from it. */
  readonly text: string;
  readonly from: ThreadStartMessage["from"];
}

const THREAD_NEEDS_NEWER_COMPUTER_MESSAGE =
  "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.";

const ASSISTANT_TASK_THREAD_MESSAGE =
  "Tracy has one chat and can't have threads.";

/** Whether the host can represent a thread. First Send requires 1.8 at dispatch. */
export function createsThreads(version: NegotiatedMethodVersion): boolean {
  return negotiatedAtLeast(version, CREATE_CHAT_THREAD_REQUIREMENT.version);
}

/** Whether the host takes a chat draft's first Send (`useEpicSendChatDraft`). */
export function sendsThreadDrafts(version: NegotiatedMethodVersion): boolean {
  return negotiatedAtLeast(version, CREATE_CHAT_DRAFT_SEND_REQUIREMENT.version);
}

/**
 * Whether the host may start a thread away from its bot. One this app has not
 * reached yet may: it answers for itself at the Send.
 */
export function placesThreads(version: NegotiatedMethodVersion): boolean {
  return (
    version === null ||
    negotiatedAtLeast(version, CREATE_CHAT_THREAD_PLACE_REQUIREMENT.version)
  );
}

function negotiatedAtLeast(
  version: NegotiatedMethodVersion,
  required: { readonly major: number; readonly minor: number },
): boolean {
  return (
    version !== null &&
    version !== false &&
    version.major === required.major &&
    version.minor >= required.minor
  );
}

/** What a thread forked from its bot or from a thread of that bot carries. */
export interface ThreadFork {
  readonly forkSource: CreateChatForkSourceV11;
  /** The source thread's own workspace, or `null` for the bot's folders. */
  readonly worktreeIntent: WorktreeIntent | null;
}

function openDraft(
  epicId: string,
  target: {
    readonly thread: CreateChatThread | null;
    readonly fork: ThreadFork | null;
    readonly anchorTitle: string | null;
    readonly anchorText: string | null;
    readonly startMessage: ThreadStartMessage | null;
    /** The computers a new bot may open on, best first and never none; null for any. */
    readonly hostIds: readonly string[] | null;
    readonly selection?: { from: number; to: number };
  },
  start: JsonContent | null,
): void {
  const { thread, fork, anchorTitle, anchorText, startMessage } = target;
  const handle = getOpenEpicRegistry().peek(epicId);
  const userId = useAuthStore.getState().profile?.userId;
  const initialCanvas = useEpicCanvasStore.getState();
  const tabId = initialCanvas.resolveTabIdForEpic(epicId);
  if (
    !handle ||
    !userId ||
    tabId === null ||
    !initialCanvas.openTabOrder.includes(tabId)
  ) {
    toast.error("Open this task and sign in to start a conversation.");
    return;
  }
  const hostId = draftHostOf(handle, thread, target.hostIds);
  if (hostId === null) return;
  const stillOpen = (): boolean => {
    const canvas = useEpicCanvasStore.getState();
    return (
      useAuthStore.getState().profile?.userId === userId &&
      canvas.resolveTabIdForEpic(epicId) === tabId &&
      canvas.openTabOrder.includes(tabId)
    );
  };
  const createAndOpen = () =>
    createChatDraft(
      {
        epicId,
        userId,
        hostId,
        ...(thread === null && {
          hostChosenBy: target.hostIds === null ? "rule" : "person",
          selection: target.selection ?? null,
        }),
        thread,
        fork,
        anchorTitle,
        anchorText,
        startMessage,
      },
      start,
    ).then((draft) => {
      if (!stillOpen()) return closeChatDraft(userId, draft.id);
      openDraftTile(draft, newDraftTile(draft));
    });
  // A plain new bot or fresh thread focuses one of its kind already open here
  // and unused, rather than opening another; a second press while the first
  // is still opening its tab does nothing.
  const reusable =
    fork === null &&
    start === null &&
    (thread === null || thread.anchorMessageId === null);
  const key = JSON.stringify([epicId, thread?.botChatId ?? null]);
  if (reusable && openingDrafts.has(key)) return;
  if (reusable) openingDrafts.add(key);
  void (
    reusable
      ? unusedDraftTab({ epicId, tabId, userId, thread })
      : Promise.resolve(null)
  )
    .then((unused) => {
      if (unused === null) return createAndOpen();
      if (!stillOpen()) return;
      const live =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          unused.instanceId
        ];
      if (
        live?.type === "chat-draft" &&
        live.instanceId === unused.instanceId &&
        live.id === unused.id &&
        (thread === null || live.hostId === unused.hostId)
      ) {
        openDraftTile({ epicId, thread }, live);
        return;
      }
      return createAndOpen();
    })
    .catch(() =>
      toast.error("Couldn't save the draft on this device. Try again."),
    )
    .finally(() => {
      if (reusable) openingDrafts.delete(key);
    });
}

function newDraftTile(draft: ChatDraft): ChatDraftTileRef {
  const { thread } = draft;
  const title = draft.anchorTitle ?? "";
  return {
    type: "chat-draft",
    id: draft.id,
    instanceId: uuidv4(),
    hostId: draft.hostId,
    name: displayTitle(title, thread ? "thread" : "bot"),
  };
}

function openDraftTile(
  { epicId, thread }: Pick<ChatDraft, "epicId" | "thread">,
  ref: ChatDraftTileRef,
): void {
  if (thread) openInSidePane(epicId, ref);
  else openInBotsPaneOnLeft(epicId, ref);
}

/**
 * Puts `draft` back as a tab nobody asked for just now: the tab on screen, and
 * the address that names it, stay. In a task with no tab it is what is shown.
 */
function reopenDraftTile(draft: ChatDraft): void {
  const canvases = useEpicCanvasStore.getState();
  const tabId = canvases.resolveTabIdForEpic(draft.epicId);
  if (tabId === null) return;
  const canvas = canvases.canvasByTabId[tabId];
  const tiles = Object.values(canvas?.tilesByInstanceId ?? {});
  const ref = newDraftTile(draft);
  if (canvas === undefined || tiles.length === 0) {
    openDraftTile(draft, ref);
    return;
  }
  if (tiles.some((tile) => tile?.id === draft.id)) return;
  const pane = findPaneByRole(canvas.root, draft.thread ? "threads" : "bots");
  if (pane === null) canvases.openTileInBackgroundTab(tabId, ref);
  else
    canvases.openTileInPane(tabId, pane.id, ref, {
      mode: "background",
      index: null,
    });
}

/**
 * Opens the boxes a website sign-out closed in this task, with their text, and
 * gives a chat the text that was typed after its first message. A
 * box is this browser tab's only once it is on screen: until then it stays
 * released, for the next time the task opens.
 */
export async function reopenReleasedDrafts(
  userId: string,
  epicId: string,
): Promise<void> {
  for (const draft of await readReleasedChatDrafts(userId, epicId)) {
    if (useAuthStore.getState().profile?.userId !== userId) return;
    // Its message was sent: only the text typed after it is brought back.
    if (awaitsHandOver(draft) && !(await finishSentDraft(draft))) continue;
    reopenDraftTile(draft);
    const { canvasByTabId, resolveTabIdForEpic } =
      useEpicCanvasStore.getState();
    const tabId = resolveTabIdForEpic(epicId);
    const tiles =
      tabId === null ? undefined : canvasByTabId[tabId]?.tilesByInstanceId;
    if (Object.values(tiles ?? {}).some((tile) => tile?.id === draft.id))
      await adoptReleasedChatDraft(draft);
  }
}

/** Plain new bots and fresh threads being opened, by task and bot. */
const openingDrafts = new Set<string>();

/**
 * The computer a new draft starts on: for a top-level bot, the one the task's
 * next bot goes to (`newBotHost`), or none, and with `hostIds` that one only
 * when it is among them, else the first of them that can take it; for a
 * thread, its bot's computer.
 * `null`, having said why, when the bot cannot take a thread.
 */
function draftHostOf(
  handle: OpenEpicStoreHandle,
  thread: CreateChatThread | null,
  hostIds: readonly string[] | null,
): string | null {
  if (thread === null) {
    const next = readNextBotHostId(handle.epicId);
    if (hostIds === null) return next ?? POOL_HOST_ID;
    const allowed = next !== null && hostIds.includes(next) ? next : null;
    return firstHostForNewBot([allowed, ...hostIds]) ?? hostIds[0];
  }
  const chats = handle.store.getState().chats.byId;
  const bot = Object.hasOwn(chats, thread.botChatId)
    ? chats[thread.botChatId]
    : null;
  if (bot?.chatKind !== "bot" || bot.archivedAt !== null || !bot.hostId) {
    toast.error(
      "This bot or its computer is unavailable. Reopen the bot and try again.",
    );
    return null;
  }
  const powers = readChatPowers(handle, bot.id, bot.hostId);
  if (powers !== "full") {
    toast.error(chatPowersNotice(powers, "bot"));
    return null;
  }
  return bot.hostId;
}

/**
 * This person's draft tab open in the task's view tab `tabId` for the same new
 * bot (`thread` null) or fresh thread of the same bot, with nothing typed,
 * attached or sent in it, and for a new bot no model, folder or computer
 * chosen; `null` when there is none.
 */
async function unusedDraftTab(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly userId: string;
  readonly thread: CreateChatThread | null;
}): Promise<ChatDraftTileRef | null> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[input.tabId];
  if (canvas === undefined) return null;
  for (const ref of Object.values(canvas.tilesByInstanceId)) {
    if (ref?.type !== "chat-draft") continue;
    const draft =
      useChatDrafts.getState().get(ref.id) ??
      (await readChatDraft(input.userId, ref.id));
    if (draft !== undefined && unusedDraftFor(draft, input)) return ref;
  }
  return null;
}

function unusedDraftFor(
  draft: ChatDraft,
  target: {
    readonly epicId: string;
    readonly userId: string;
    readonly thread: CreateChatThread | null;
  },
): boolean {
  const sameTarget =
    target.thread === null
      ? draft.thread === null
      : draft.thread?.botChatId === target.thread.botChatId &&
        draft.thread.anchorMessageId === null;
  return (
    sameTarget &&
    draft.userId === target.userId &&
    draft.epicId === target.epicId &&
    draft.fork === null &&
    draft.submission === null &&
    draft.destination === null &&
    draft.transfer === null &&
    (target.thread === null ? untouchedBotDraft(draft) : !draftHasInput(draft))
  );
}

/** Nothing in it, and no model, folder or computer chosen. */
function untouchedBotDraft(draft: ChatDraft): boolean {
  return (
    !chatDraftOccupied(draft, draft.content) &&
    draft.hostChosenBy !== undefined &&
    draft.hostChosenBy !== "person"
  );
}

const NEW_BOT = {
  thread: null,
  fork: null,
  anchorTitle: null,
  anchorText: null,
  startMessage: null,
  hostIds: null,
} as const;

/**
 * Saves a new bot of `taskId` with its first message written and returns its
 * tab. The task needs a session in this window, not a tab.
 */
export async function draftTaskBot(
  taskId: string,
  message: JsonContent,
): Promise<ChatDraftTileRef> {
  const userId = useAuthStore.getState().profile?.userId;
  if (getOpenEpicRegistry().peek(taskId) === null || !userId)
    throw new Error("A new bot needs an open task and a signed-in person.");
  const hostId = readNextBotHostId(taskId) ?? POOL_HOST_ID;
  const draft = await createWrittenChatDraft(
    {
      epicId: taskId,
      userId,
      hostId,
      hostChosenBy: "rule",
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    message,
  );
  return {
    type: "chat-draft",
    id: draft.id,
    instanceId: uuidv4(),
    hostId,
    name: displayTitle("", "bot"),
  };
}

export function createTaskBot(taskId: string): void {
  openDraft(taskId, NEW_BOT, null);
}

/**
 * {@link createTaskBot} on one of `hostIds`, best first, with `text` in its box
 * for the person to finish and send.
 */
export function createTaskBotWithDraft(
  taskId: string,
  text: string,
  hostIds: readonly string[],
): void {
  openDraft(
    taskId,
    { ...NEW_BOT, hostIds, selection: { from: 1, to: text.length + 1 } },
    { type: "paragraph", content: [{ type: "text", text }] },
  );
}

export function startFreshThread(taskId: string, botChatId: string): void {
  createBotThread(taskId, botChatId, null);
}

/**
 * Open the person's thread from `anchor` when the app knows of one, with its
 * box as it is; otherwise open a draft of a new one, created at its first Send.
 * `null` makes a fresh thread. The assistant task starts none.
 */
export function createBotThread(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
): void {
  if (anchor !== null) {
    const chats = getOpenEpicRegistry().peek(taskId)?.store.getState()
      .chats.byId;
    const existing =
      chats === undefined
        ? null
        : viewersThreadAt(chats, botChatId, anchor.messageId);
    if (existing !== null) {
      openThread(taskId, existing.id, null);
      return;
    }
  }
  openThreadDraft({
    taskId,
    botChatId,
    anchor,
    fork: null,
    startMessage: anchor,
  });
}

/**
 * Open a draft of an unanchored sibling thread of `botChatId`, forked from an
 * existing thread of the same bot. The assistant task starts none.
 */
export function createForkedBotThread(
  taskId: string,
  botChatId: string,
  start: {
    readonly fork: ThreadFork;
    /** Shown over the draft's box, unless it has no text; `null` for none. */
    readonly startMessage: ThreadStartMessage | null;
  },
): void {
  openThreadDraft({
    taskId,
    botChatId,
    anchor: null,
    fork: start.fork,
    startMessage: start.startMessage,
  });
}

type ThreadsByAnchor = Map<string, ChatProjection[]>;
const threadsByChats = new WeakMap<
  ChatsSlice["byId"],
  Map<string, ThreadsByAnchor>
>();
const NO_THREADS: readonly ChatProjection[] = [];

/**
 * The button and the chips under every bubble read the same immutable chat
 * projection. Index only existing threads, so looking at more messages
 * cannot grow the index. Preserve projection order for chips and ties.
 */
export function viewerThreadsAt(
  chats: ChatsSlice["byId"],
  botChatId: string,
  anchorMessageId: string,
): readonly ChatProjection[] {
  let byBot = threadsByChats.get(chats);
  if (byBot === undefined) {
    byBot = new Map<string, ThreadsByAnchor>();
    for (const chat of Object.values(chats)) {
      const { threadOf, anchorMessageId: anchor, hostId, userId } = chat;
      if (
        threadOf === undefined ||
        anchor === undefined ||
        !chat.ownedByViewer ||
        chat.archivedAt !== null ||
        !Object.hasOwn(chats, threadOf)
      )
        continue;
      const bot = chats[threadOf];
      if (
        // A row that states no computer cannot be placed beside one that does.
        (hostId === null) !== (bot.hostId === null) ||
        !threadListedUnderBot({ threadOf, hostId, userId }, bot)
      )
        continue;

      let byAnchor = byBot.get(threadOf);
      if (byAnchor === undefined) {
        byAnchor = new Map<string, ChatProjection[]>();
        byBot.set(threadOf, byAnchor);
      }
      const rows = byAnchor.get(anchor);
      if (rows === undefined) byAnchor.set(anchor, [chat]);
      else rows.push(chat);
    }
    threadsByChats.set(chats, byBot);
  }
  return byBot.get(botChatId)?.get(anchorMessageId) ?? NO_THREADS;
}

/**
 * The person's thread of `botChatId` from the message `anchorMessageId`: the
 * earliest created, which is the one the host adds a first Send from that
 * message to. `null` when the app knows of none.
 */
export function viewersThreadAt(
  chats: Readonly<Record<string, ChatProjection>>,
  botChatId: string,
  anchorMessageId: string,
): ChatProjection | null {
  let earliest: ChatProjection | null = null;
  for (const chat of viewerThreadsAt(chats, botChatId, anchorMessageId)) {
    if (earliest === null || chat.createdAt < earliest.createdAt)
      earliest = chat;
  }
  return earliest;
}

function openThreadDraft(input: {
  readonly taskId: string;
  readonly botChatId: string;
  readonly anchor: BotThreadAnchor | null;
  readonly fork: ThreadFork | null;
  readonly startMessage: ThreadStartMessage | null;
}): void {
  const { taskId, botChatId, anchor, fork, startMessage } = input;
  if (taskId === readAssistantTaskId()) {
    toast.error(ASSISTANT_TASK_THREAD_MESSAGE);
    return;
  }
  openDraft(
    taskId,
    {
      thread: {
        botChatId,
        anchorMessageId: anchor?.messageId ?? null,
        anchorAt:
          anchor === null || anchor.at === null ? null : Math.round(anchor.at),
      },
      fork,
      anchorTitle: anchorTitle(anchor),
      anchorText: anchor?.text ?? null,
      startMessage: shownStartMessage(startMessage),
      hostIds: null,
    },
    null,
  );
}

function shownStartMessage(
  message: ThreadStartMessage | null,
): ThreadStartMessage | null {
  if (message === null || message.text.trim().length === 0) return null;
  return { from: message.from, text: message.text };
}

/** The name `anchor` gives a thread from it, or `null` when it gives none. */
function anchorTitle(anchor: BotThreadAnchor | null): string | null {
  if (anchor === null) return null;
  const name = threadNameFromAnchor(anchor.text);
  return name.length === 0 ? null : name;
}

export type SideConversation =
  | { readonly kind: "thread"; readonly botChatId: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "fork" };

const FORK: SideConversation = { kind: "fork" };

/**
 * Where `/btw` and `/side` send a fork of `chatId`: the same place as an
 * explicit Fork ({@link forkDestinationOf}), except that two are refused
 * rather than forked without a word: the person's own bot asked from another
 * computer than its own or from a chat that is not that person's, and a
 * chat whose bot the task's list does not have, unless it is known to be one
 * person's: a team's bot is every member's and its side chat is a thread of it,
 * and a chat still loading may be a team's.
 */
export function sideConversationOf(
  taskId: string,
  chatId: string,
  hostId: string,
  /** The chat's owner as its own session names it, `null` while unsaid. */
  ownerUserId: string | null,
): SideConversation {
  const side = threadOrForkOf(taskId, chatId, hostId, "side");
  return side.kind === "fork" &&
    (ownerUserId === null || ownerUserId.startsWith("env_")) &&
    !botIsListed(taskId, chatId)
    ? {
        kind: "refused",
        message:
          olderComputerHidesTeamChat(taskId, chatId) ?? BOT_NOT_LISTED_MESSAGE,
      }
    : side;
}

const BOT_NOT_LISTED_MESSAGE =
  "This bot isn't in the task's list yet. Try again in a moment.";

/**
 * Whether the task's list has the chat, and for a thread also its bot. The
 * app's own stand-in for a chat it just made is no row of the list.
 */
function botIsListed(taskId: string, chatId: string): boolean {
  const state = getOpenEpicRegistry().peek(taskId)?.store.getState();
  if (state === undefined) return false;
  const chats = state.chats.byId;
  const listed = (id: string): boolean =>
    Object.hasOwn(chats, id) &&
    !state.recordStandIns.pendingChatIds.includes(id);
  if (!listed(chatId)) return false;
  const { chatKind, threadOf } = chats[chatId];
  return chatKind !== "thread" || (!!threadOf && listed(threadOf));
}

/**
 * Where `ChatForkDialog` routes an explicit Fork: a same-host fork of the
 * viewer's live bot, their own or their team's, or of one of its threads, on a
 * thread-capable computer makes a thread of that bot, while cross-host, archived,
 * worker, older-host and unprojected forks, and forks of another person's own
 * bot, stay plain forks. The assistant task refuses every
 * fork: it holds one chat.
 */
export function forkDestinationOf(
  taskId: string,
  chatId: string,
  hostId: string,
): SideConversation {
  return threadOrForkOf(taskId, chatId, hostId, "fork");
}

function threadOrForkOf(
  taskId: string,
  chatId: string,
  hostId: string,
  action: "side" | "fork",
): SideConversation {
  if (taskId === readAssistantTaskId())
    return { kind: "refused", message: ASSISTANT_TASK_THREAD_MESSAGE };
  const handle = getOpenEpicRegistry().peek(taskId);
  if (!handle) return FORK;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId)) return FORK;
  const source = chats[chatId];
  if (source.chatKind === "agent") return FORK;
  const botId = source.chatKind === "thread" ? source.threadOf : source.id;
  if (!botId || !Object.hasOwn(chats, botId)) return FORK;
  const bot = chats[botId];
  if (bot.chatKind !== "bot" || !bot.ownedByViewer || bot.archivedAt !== null) {
    return FORK;
  }
  const mismatch = threadMismatch(bot, source, hostId);
  if (mismatch !== null)
    return action === "fork" ? FORK : { kind: "refused", message: mismatch };
  if (!createsThreads(readNegotiatedMethodVersion(hostId, "epic.createChat")))
    return FORK;
  const powers = readChatPowers(handle, bot.id, hostId);
  if (powers !== "full")
    return { kind: "refused", message: chatPowersNotice(powers, "bot") };
  const older = olderComputerCreateRefusal(taskId, hostId);
  return older === null
    ? { kind: "thread", botChatId: bot.id }
    : { kind: "refused", message: older };
}

function threadMismatch(
  bot: ChatProjection,
  source: ChatProjection,
  hostId: string,
): string | null {
  if (bot.userId !== source.userId)
    return "You can only start a thread on your own bot.";
  if (bot.hostId !== hostId || source.hostId !== hostId)
    return "Start the thread from your bot on its own computer.";
  return null;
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
  /** The title it was created with, `""` for untitled. */
  readonly name: string;
}): void {
  const handle = getOpenEpicRegistry().peek(input.taskId);
  if (handle === null) return;
  useEpicCanvasStore.getState().markArtifactPendingCreate(input.chatId);
  openInSidePane(
    input.taskId,
    taskChatTileRef({
      taskId: input.taskId,
      chatId: input.chatId,
      name: input.name.length === 0 ? NEW_THREAD_TITLE : input.name,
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
    toast.error("This task can't hold threads yet.");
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

const taskUpdatingToastWatches = new Map<string, () => void>();

/** Only the task's own status lane can dismiss this host's refusal. */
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
      if (state.chatMigration.result?.chatCreateReadiness !== "ready") return;
      stopWatching();
      toast.dismiss(id);
    }),
  );
}
