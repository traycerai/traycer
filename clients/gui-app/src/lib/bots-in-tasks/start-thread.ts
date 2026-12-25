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
import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { displayTitle } from "@/lib/display-title";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  CREATE_CHAT_DRAFT_SEND_REQUIREMENT,
  CREATE_CHAT_THREAD_PLACE_REQUIREMENT,
  CREATE_CHAT_THREAD_REQUIREMENT,
  readNegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createChatDraft,
  createWrittenChatDraft,
  closeChatDraft,
  readChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { contentHasInput } from "@/lib/composer/composer-content";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import {
  isSurfacePinDeposed,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";
import {
  NEW_THREAD_TITLE,
  openCreatedThread,
  openInBotsPaneOnLeft,
  openInSidePane,
  openThread,
  taskChatTileRef,
} from "./open-task-pane";
import {
  hostNeedsUpdateToStart,
  olderComputerCreateRefusal,
} from "./older-computer";
import { chatPowersNotice } from "./chat-powers";
import { readChatPowers } from "./use-chat-powers";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  prefixedThreadTitle,
  threadNameFromAnchor,
  threadPreviewLine,
  threadPreviewTitle,
} from "./thread-title";

export { prefixedThreadTitle, threadPreviewLine, threadPreviewTitle };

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
  /**
   * Preamble prepended to the thread's title (e.g. `"Cross Question"` ->
   * `"Cross Question - …"`), or `null` to leave the thread untitled until its
   * first message names it on the host.
   */
  readonly titlePrefix: string | null;
}

function openDraft(
  epicId: string,
  target: {
    readonly thread: CreateChatThread | null;
    readonly fork: ThreadFork | null;
    readonly anchorTitle: string | null;
    readonly anchorText: string | null;
    readonly startMessage: ThreadStartMessage | null;
  },
  quote: JsonContent | null,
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
  const hostId = draftHostOf(handle, thread);
  if (hostId === null) return;
  const stillOpen = (): boolean => {
    const canvas = useEpicCanvasStore.getState();
    return (
      useAuthStore.getState().profile?.userId === userId &&
      canvas.resolveTabIdForEpic(epicId) === tabId &&
      canvas.openTabOrder.includes(tabId)
    );
  };
  const open = (ref: ChatDraftTileRef): void => {
    if (thread) openInSidePane(epicId, ref);
    else openInBotsPaneOnLeft(epicId, ref);
  };
  const createAndOpen = () =>
    createChatDraft(
      {
        epicId,
        userId,
        hostId,
        thread,
        fork,
        anchorTitle,
        anchorText,
        startMessage,
      },
      quote,
    ).then((draft) => {
      if (!stillOpen()) return closeChatDraft(userId, draft.id);
      const initialTitle =
        fork === null || fork.titlePrefix === null
          ? (anchorTitle ?? "")
          : prefixedThreadTitle(
              fork.titlePrefix,
              extractPlainTextFromComposerJSONContent(draft.content),
            );
      open({
        type: "chat-draft",
        id: draft.id,
        instanceId: uuidv4(),
        hostId,
        name: displayTitle(initialTitle, thread ? "thread" : "bot"),
      });
    });
  // A plain new bot or fresh thread focuses one of its kind already open here
  // and unused, rather than opening another; a second press while the first
  // is still opening its tab does nothing.
  const reusable =
    fork === null &&
    quote === null &&
    (thread === null || thread.anchorMessageId === null);
  const key = JSON.stringify([epicId, thread?.botChatId ?? null]);
  if (reusable && openingDrafts.has(key)) return;
  if (reusable) openingDrafts.add(key);
  void (
    reusable
      ? unusedDraftTab({ epicId, tabId, userId, hostId, thread })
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
        open(live);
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

/** Plain new bots and fresh threads being opened, by task and bot. */
const openingDrafts = new Set<string>();

/**
 * The computer a new draft starts on: for a top-level bot, this task's
 * placement memory, else its sole existing bot host, else the task's session
 * host / effective computer, passing over one that needs an update while
 * another of them does not; for a thread, its bot's computer.
 * `null`, having said why, when the bot cannot take a thread.
 */
function draftHostOf(
  handle: OpenEpicStoreHandle,
  thread: CreateChatThread | null,
): string | null {
  if (thread === null) return newBotDefaultHostOf(handle);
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

function soleHostIdOf(hostIds: ReadonlyArray<string>): string | null {
  let sole: string | null = null;
  for (const hostId of hostIds) {
    if (hostId.length === 0) continue;
    if (sole === null) sole = hostId;
    else if (sole !== hostId) return null;
  }
  return sole;
}

function isTopLevelBotRow(chat: ChatProjection): boolean {
  if (chat.chatKind === "bot") return true;
  if (chat.chatKind === "thread" || chat.chatKind === "agent") return false;
  return (chat.threadOf ?? "").length === 0 && chat.parentId === null;
}

function newBotDefaultHostOf(handle: OpenEpicStoreHandle): string {
  const selectionAuthority = useSelectionAuthorityStore.getState();
  const membership = selectionAuthority.fleetMembership;
  const fleet: SurfacePinFleetView = {
    authorityAttached:
      selectionAuthority.attached &&
      fleetMembershipMatchesAccount(
        membership,
        useAuthStore.getState().profile?.userId ?? null,
      ),
    leases: selectionAuthority.leases,
    membership,
  };
  const state = handle.store.getState();
  const pinnedHostId =
    useSurfaceHostSelectionStore.getState().selections[
      newConversationSurfaceKey(handle.epicId)
    ] ?? null;
  const viewerLiveHostIds: string[] = [];
  const viewerAnyHostIds: string[] = [];
  for (const id of state.chats.allIds) {
    const chat = state.chats.byId[id];
    if (!chat.ownedByViewer || chat.hostId === null || !isTopLevelBotRow(chat))
      continue;
    viewerAnyHostIds.push(chat.hostId);
    if (chat.archivedAt === null) viewerLiveHostIds.push(chat.hostId);
  }
  const soleLiveHostId = soleHostIdOf(viewerLiveHostIds);
  const soleAnyHostId = soleHostIdOf(viewerAnyHostIds);
  const effectiveHostId = servingComputerHostIdOf(selectionAuthority);
  const candidates = [
    pinnedHostId,
    soleLiveHostId,
    soleAnyHostId,
    handle.hostId,
    effectiveHostId,
  ].filter(
    (candidate): candidate is string =>
      candidate !== null &&
      candidate !== POOL_HOST_ID &&
      !isSurfacePinDeposed(candidate, fleet),
  );
  const chosen =
    candidates.find((candidate) => !hostNeedsUpdateToStart(candidate)) ??
    candidates.at(0);
  if (chosen !== undefined) return chosen;
  if (handle.hostId !== POOL_HOST_ID) return handle.hostId;
  return effectiveHostId ?? handle.hostId;
}

/**
 * This person's draft tab open in the task's view tab `tabId` for the same new
 * bot (`thread` null) or fresh thread of the same bot, with nothing typed,
 * attached or sent in it; `null` when there is none.
 */
async function unusedDraftTab(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly userId: string;
  readonly hostId: string;
  readonly thread: CreateChatThread | null;
}): Promise<ChatDraftTileRef | null> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[input.tabId];
  if (canvas === undefined) return null;
  for (const ref of Object.values(canvas.tilesByInstanceId)) {
    if (ref?.type !== "chat-draft") continue;
    const draft =
      useChatDrafts.getState().get(ref.id) ??
      (await readChatDraft(input.userId, ref.id));
    if (
      draft !== undefined &&
      // A fresh thread's draft is the bot's wherever it has since been moved.
      (input.thread !== null || draft.hostId === input.hostId) &&
      unusedDraftFor(draft, input)
    )
      return ref;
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
    draft.files.length === 0 &&
    draft.crops.length === 0 &&
    draft.browserAnnotations.length === 0 &&
    !contentHasInput(draft.content)
  );
}

/**
 * Saves a new bot of `taskId` with its first message written and returns its
 * tab. The task needs a session in this window, not a tab.
 */
export async function draftTaskBot(
  taskId: string,
  message: JsonContent,
): Promise<ChatDraftTileRef> {
  const handle = getOpenEpicRegistry().peek(taskId);
  const userId = useAuthStore.getState().profile?.userId;
  if (handle === null || !userId)
    throw new Error("A new bot needs an open task and a signed-in person.");
  const hostId = newBotDefaultHostOf(handle);
  const draft = await createWrittenChatDraft(
    {
      epicId: taskId,
      userId,
      hostId,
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
  openDraft(
    taskId,
    {
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
}

export function startFreshThread(taskId: string, botChatId: string): void {
  createBotThread(taskId, botChatId, null, null);
}

export function createBotThread(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  fork: ThreadFork | null,
): void {
  createBotThreadWithDraft(taskId, botChatId, anchor, {
    draft: null,
    fork,
    startMessage: anchor,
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

/**
 * For a plain anchored open, open the person's thread from `anchor` when the
 * app knows of one, with its box as it is; otherwise open a draft of a new
 * one, created at its first Send. `null` makes a fresh thread.
 */
export function createBotThreadWithDraft(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  start: {
    readonly draft: JsonContent | null;
    readonly fork: ThreadFork | null;
    /** Shown over the draft's box, unless it has no text; `null` for none. */
    readonly startMessage: ThreadStartMessage | null;
  },
): void {
  if (anchor !== null && start.fork === null && start.draft === null) {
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
  openDraft(
    taskId,
    {
      thread: {
        botChatId,
        anchorMessageId: anchor?.messageId ?? null,
        anchorAt:
          anchor === null || anchor.at === null ? null : Math.round(anchor.at),
      },
      fork: start.fork,
      anchorTitle: anchorTitle(anchor),
      anchorText: anchor?.text ?? null,
      startMessage: shownStartMessage(start.startMessage),
    },
    start.draft,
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
 * Where `/btw`, `/side` and Cross Question send a fork of `chatId`: the same
 * place as an explicit Fork ({@link forkDestinationOf}), except that the
 * person's own bot asked from another computer than its own, or from a chat
 * that is not that person's, is refused rather than forked without a word.
 */
export function sideConversationOf(
  taskId: string,
  chatId: string,
  hostId: string,
): SideConversation {
  return threadOrForkOf(taskId, chatId, hostId, "side");
}

/**
 * Where `ChatForkDialog` routes an explicit Fork: a same-host fork of the
 * viewer's live bot (or one of its threads) on a thread-capable computer makes
 * a thread of that bot, while cross-host, teammate, archived, worker, older-host
 * and unprojected forks stay plain forks.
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
