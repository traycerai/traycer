import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type {
  CreateChatForkSourceV11,
  CreateChatThread,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { displayTitle } from "@/lib/display-title";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  CREATE_CHAT_THREAD_REQUIREMENT,
  readNegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatDraftOpening,
  createChatDraft,
  closeChatDraft,
  readChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  currentComposerAccountId,
  pendingComposerDraftRecord,
  readComposerDraftSnapshot,
  seedOpeningComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { captureDraftMirrorApplyLifetime } from "@/lib/drafts/draft-mirror-coordinator";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  NEW_THREAD_TITLE,
  openCreatedThread,
  openInBotsPaneOnLeft,
  openInSidePane,
  openThread,
  taskChatTileRef,
} from "./open-task-pane";
import { olderComputerCreateRefusal } from "./older-computer";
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
}

const THREAD_NEEDS_NEWER_COMPUTER_MESSAGE =
  "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.";

/** Whether the host can represent a thread. First Send requires 1.8 at dispatch. */
export function createsThreads(version: NegotiatedMethodVersion): boolean {
  const required = CREATE_CHAT_THREAD_REQUIREMENT.version;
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
  opening: Pick<OpeningTarget, "thread" | "fork" | "anchorTitle">,
  quote: JsonContent | null,
): void {
  const { thread, fork, anchorTitle } = opening;
  const handle = getOpenEpicRegistry().peek(epicId);
  const userId = useAuthStore.getState().profile?.userId;
  const initialCanvas = useEpicCanvasStore.getState();
  const tabId = initialCanvas.resolveTabIdForEpic(epicId);
  if (
    !handle ||
    !userId ||
    currentComposerAccountId() !== userId ||
    tabId === null ||
    !initialCanvas.openTabOrder.includes(tabId)
  ) {
    toast.error("Open this task and sign in to start a conversation.");
    return;
  }
  const hostId = draftHostOf(handle, thread);
  if (hostId === null) return;
  const currentLifetime = captureDraftMirrorApplyLifetime();
  const target = { epicId, userId, hostId, thread, fork, anchorTitle, tabId };
  const stillOpen = () => {
    const canvas = useEpicCanvasStore.getState();
    return (
      currentLifetime() &&
      currentComposerAccountId() === userId &&
      canvas.resolveTabIdForEpic(epicId) === tabId &&
      canvas.openTabOrder.includes(tabId)
    );
  };
  scheduleDraftOpening(target, quote, stillOpen);
}

function scheduleDraftOpening(
  target: OpeningTarget,
  quote: JsonContent | null,
  stillOpen: () => boolean,
): void {
  const { userId, hostId, epicId, tabId, thread, fork } = target;
  const reuse =
    fork === null &&
    quote === null &&
    (thread === null || thread.anchorMessageId === null);
  const key = reuse
    ? JSON.stringify([userId, hostId, epicId, tabId, thread?.botChatId ?? null])
    : null;
  if (key !== null && openingDrafts.get(key)?.()) return;
  if (key !== null) openingDrafts.set(key, stillOpen);
  void openOrCreateDraft(target, quote, reuse, stillOpen)
    .catch(() =>
      toast.error("Couldn't save the draft on this device. Try again."),
    )
    .finally(() => {
      if (key !== null && openingDrafts.get(key) === stillOpen) {
        openingDrafts.delete(key);
      }
    });
}

const openingDrafts = new Map<string, () => boolean>();

interface OpeningTarget {
  readonly epicId: string;
  readonly userId: string;
  readonly hostId: string;
  readonly tabId: string;
  readonly anchorTitle: string | null;
  readonly thread: CreateChatThread | null;
  readonly fork: ThreadFork | null;
}

function draftHostOf(
  handle: OpenEpicStoreHandle,
  thread: CreateChatThread | null,
): string | null {
  if (thread === null) return handle.hostId;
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

async function openOrCreateDraft(
  target: OpeningTarget,
  quote: JsonContent | null,
  reuse: boolean,
  stillOpen: () => boolean,
): Promise<void> {
  const { epicId, userId, hostId, thread, fork, anchorTitle } = target;
  const open = (ref: ChatDraftTileRef) => {
    if (thread === null) openInBotsPaneOnLeft(epicId, ref);
    else openInSidePane(epicId, ref);
  };
  const pending = reuse ? pendingComposerDraftRecord() : undefined;
  if (pending !== undefined) await pending;
  if (!stillOpen()) return;
  const candidate = reuse ? await unusedDraftTab(target) : null;
  if (!stillOpen()) return;
  const live =
    candidate === null ? null : revalidateDraftTile(candidate, target);
  if (live !== null) {
    open(live);
    return;
  }
  const draft = await createChatDraft({
    epicId,
    userId,
    hostId,
    thread,
    fork,
    anchorTitle,
  });
  if (!stillOpen()) {
    await closeChatDraft(userId, draft.id);
    return;
  }
  const address = { epicId, chatId: draft.chatId };
  seedOpeningComposerDraft(address, chatDraftOpening(draft), hostId);
  const body: JsonContent | null =
    quote === null
      ? null
      : { type: "doc", content: [quote, { type: "paragraph" }] };
  if (body !== null) {
    useComposerDraftStore.getState().replaceDraft(address, body, null);
  }
  const initialTitle =
    fork === null || fork.titlePrefix === null
      ? (anchorTitle ?? "")
      : prefixedThreadTitle(
          fork.titlePrefix,
          body === null ? "" : extractPlainTextFromComposerJSONContent(body),
        );
  open({
    type: "chat-draft",
    id: draft.id,
    instanceId: uuidv4(),
    hostId,
    name: displayTitle(initialTitle, thread === null ? "bot" : "thread"),
  });
}

interface DraftReuseCandidate {
  readonly instanceId: string;
  readonly id: string;
}

async function unusedDraftTab(
  target: OpeningTarget,
): Promise<DraftReuseCandidate | null> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[target.tabId];
  if (canvas === undefined) return null;
  for (const ref of Object.values(canvas.tilesByInstanceId)) {
    if (ref?.type !== "chat-draft" || ref.hostId !== target.hostId) continue;
    const draft =
      useChatDrafts.getState().get(ref.id) ??
      (await readChatDraft(target.userId, ref.id));
    if (draft !== undefined && unusedDraftFor(draft, target)) {
      return { instanceId: ref.instanceId, id: draft.id };
    }
  }
  return null;
}

function revalidateDraftTile(
  candidate: DraftReuseCandidate,
  target: OpeningTarget,
): ChatDraftTileRef | null {
  const live =
    useEpicCanvasStore.getState().canvasByTabId[target.tabId]
      ?.tilesByInstanceId[candidate.instanceId];
  const stored = useChatDrafts.getState().get(candidate.id);
  return live?.type === "chat-draft" &&
    live.instanceId === candidate.instanceId &&
    stored !== undefined &&
    live.id === stored.id &&
    live.hostId === target.hostId &&
    unusedDraftFor(stored, target)
    ? live
    : null;
}

function unusedDraftFor(draft: ChatDraft, target: OpeningTarget): boolean {
  const body = readComposerDraftSnapshot({
    epicId: draft.epicId,
    chatId: draft.chatId,
  });
  return (
    sameUnusedDraftTarget(draft, target) &&
    draft.submission === null &&
    draft.destination === null &&
    draft.transfer === null &&
    draft.issue === null &&
    draft.files.length === 0 &&
    draft.crops.length === 0 &&
    draft.browserAnnotations.length === 0 &&
    isEmptyLandingDraftContent(draft.content) &&
    body.draftId === null &&
    body.revision === 0 &&
    body.browserAnnotations.length === 0 &&
    isEmptyLandingDraftContent(body.content)
  );
}

function sameUnusedDraftTarget(
  draft: ChatDraft,
  target: OpeningTarget,
): boolean {
  if (
    draft.userId !== target.userId ||
    draft.epicId !== target.epicId ||
    draft.hostId !== target.hostId ||
    draft.fork !== null
  )
    return false;
  if (target.thread === null) return draft.thread === null;
  return (
    draft.thread?.botChatId === target.thread.botChatId &&
    draft.thread.anchorMessageId === null
  );
}

export function createTaskBot(taskId: string): void {
  openDraft(taskId, { thread: null, fork: null, anchorTitle: null }, null);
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
  createBotThreadWithDraft(taskId, botChatId, anchor, { draft: null, fork });
}

/**
 * Whether `chat` is the person's own live thread of `bot` from the message
 * `anchorMessageId`, on the bot's computer.
 */
export function isViewersThreadAt(
  chat: ChatProjection,
  bot: {
    readonly id: string;
    readonly hostId: string | null;
    readonly userId: string | null;
  },
  anchorMessageId: string,
): boolean {
  return (
    threadListedUnderBot(
      { threadOf: chat.threadOf, hostId: chat.hostId, userId: chat.userId },
      bot,
    ) &&
    chat.anchorMessageId === anchorMessageId &&
    chat.ownedByViewer &&
    chat.archivedAt === null &&
    chat.hostId === bot.hostId
  );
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
  if (!Object.hasOwn(chats, botChatId)) return null;
  const bot = chats[botChatId];
  let earliest: ChatProjection | null = null;
  for (const chat of Object.values(chats)) {
    if (!isViewersThreadAt(chat, bot, anchorMessageId)) continue;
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
  },
): void {
  const userId = useAuthStore.getState().profile?.userId;
  if (
    anchor !== null &&
    start.fork === null &&
    start.draft === null &&
    userId !== undefined &&
    currentComposerAccountId() === userId
  ) {
    const chats = getOpenEpicRegistry().peek(taskId)?.store.getState()
      .chats.byId;
    const existing =
      chats === undefined
        ? null
        : viewersThreadAt(chats, botChatId, anchor.messageId);
    if (existing !== null) {
      openThread(taskId, existing.id);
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
    },
    start.draft,
  );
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
