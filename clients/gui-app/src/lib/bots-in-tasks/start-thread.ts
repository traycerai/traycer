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
  readComposerDraftSnapshot,
  seedOpeningComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { captureDraftMirrorApplyLifetime } from "@/lib/drafts/draft-mirror-coordinator";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  NEW_THREAD_TITLE,
  openCreatedThread,
  openInBotsPaneOnLeft,
  openInSidePane,
  taskChatTileRef,
} from "./open-task-pane";
import { olderComputerCreateRefusal } from "./older-computer";
import { chatPowersNotice } from "./chat-powers";
import { readChatPowers } from "./use-chat-powers";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  prefixedThreadTitle,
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
  /** The displayed text, used for replies. */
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
  thread: CreateChatThread | null,
  fork: ThreadFork | null,
  quote: JsonContent | null,
): void {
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
  const target = { epicId, userId, hostId, thread, fork, tabId };
  const stillOpen = () => {
    const canvas = useEpicCanvasStore.getState();
    return (
      currentLifetime() &&
      currentComposerAccountId() === userId &&
      canvas.resolveTabIdForEpic(epicId) === tabId &&
      canvas.openTabOrder.includes(tabId)
    );
  };
  scheduleDraftOpening(target, quote, currentLifetime, stillOpen);
}

function scheduleDraftOpening(
  target: OpeningTarget,
  quote: JsonContent | null,
  currentLifetime: () => boolean,
  stillOpen: () => boolean,
): void {
  const { userId, hostId, epicId, thread, fork } = target;
  const reuse =
    fork === null &&
    quote === null &&
    (thread === null || thread.anchorMessageId === null);
  const key = reuse
    ? JSON.stringify([userId, hostId, epicId, thread?.botChatId ?? null])
    : null;
  if (key !== null && openingDrafts.get(key)?.()) return;
  if (key !== null) openingDrafts.set(key, currentLifetime);
  void openOrCreateDraft(target, quote, reuse, stillOpen)
    .catch(() =>
      toast.error("Couldn't save the draft on this device. Try again."),
    )
    .finally(() => {
      if (key !== null && openingDrafts.get(key) === currentLifetime) {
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
  const { epicId, userId, hostId, thread, fork } = target;
  const open = (ref: ChatDraftTileRef) => {
    if (thread === null) openInBotsPaneOnLeft(epicId, ref);
    else openInSidePane(epicId, ref);
  };
  const candidate = reuse ? await unusedDraftTab(target) : null;
  if (!stillOpen()) return;
  const live =
    candidate === null ? null : revalidateDraftTile(candidate, target);
  if (live !== null) {
    open(live);
    return;
  }
  const draft = await createChatDraft({ epicId, userId, hostId, thread, fork });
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
  const initialTitle = fork?.titlePrefix
    ? prefixedThreadTitle(
        fork.titlePrefix,
        body === null ? "" : extractPlainTextFromComposerJSONContent(body),
      )
    : "";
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
  openDraft(taskId, null, null, null);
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

export function createBotThreadWithDraft(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
  start: {
    readonly draft: JsonContent | null;
    readonly fork: ThreadFork | null;
  },
): void {
  openDraft(
    taskId,
    {
      botChatId,
      anchorMessageId: anchor?.messageId ?? null,
      anchorAt:
        anchor === null || anchor.at === null ? null : Math.round(anchor.at),
    },
    start.fork,
    start.draft,
  );
}

export type SideConversation =
  | { readonly kind: "thread"; readonly botChatId: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "fork" };

/** A worker can be forked. Failure to resolve a bot never authorizes a fork. */
export function sideConversationOf(
  taskId: string,
  chatId: string,
  hostId: string,
): SideConversation {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (!handle)
    return {
      kind: "refused",
      message: "Reopen this conversation and try again.",
    };
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId))
    return {
      kind: "refused",
      message: "Start a thread from a bot you own in this task.",
    };
  const source = chats[chatId];
  if (source.chatKind === "agent") return { kind: "fork" };
  const botId = source.chatKind === "thread" ? source.threadOf : source.id;
  if (!botId || !Object.hasOwn(chats, botId))
    return {
      kind: "refused",
      message: "The bot for this conversation is unavailable.",
    };
  const bot = chats[botId];
  if (!bot.ownedByViewer || bot.userId !== source.userId)
    return {
      kind: "refused",
      message: "You can only start a thread on your own bot.",
    };
  if (bot.archivedAt !== null)
    return {
      kind: "refused",
      message: "Restore the bot before starting a thread.",
    };
  if (bot.hostId !== hostId || source.hostId !== hostId) {
    return {
      kind: "refused",
      message: "Start the thread from your bot on its own computer.",
    };
  }
  const powers = readChatPowers(handle, bot.id, hostId);
  if (powers !== "full")
    return { kind: "refused", message: chatPowersNotice(powers, "bot") };
  if (bot.chatKind !== "bot")
    return {
      kind: "refused",
      message: "The bot for this conversation is unavailable.",
    };
  return threadDestination(taskId, hostId, bot.id);
}

function threadDestination(
  taskId: string,
  hostId: string,
  botChatId: string,
): SideConversation {
  const version = readNegotiatedMethodVersion(hostId, "epic.createChat");
  if (version === null)
    return {
      kind: "refused",
      message: "Reconnect to the bot's computer and try again.",
    };
  if (!createsThreads(version))
    return { kind: "refused", message: THREAD_NEEDS_NEWER_COMPUTER_MESSAGE };
  const older = olderComputerCreateRefusal(taskId, hostId);
  if (older !== null) return { kind: "refused", message: older };
  return { kind: "thread", botChatId };
}

function sameHostLiveViewerBot(
  bot: {
    readonly ownedByViewer: boolean;
    readonly userId: string | null;
    readonly archivedAt: number | null;
    readonly hostId: string | null;
  },
  source: {
    readonly userId: string | null;
    readonly hostId: string | null;
  },
  hostId: string,
): boolean {
  return (
    bot.ownedByViewer &&
    bot.userId === source.userId &&
    bot.archivedAt === null &&
    bot.hostId === hostId &&
    source.hostId === hostId
  );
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
  const handle = getOpenEpicRegistry().peek(taskId);
  if (!handle) return { kind: "fork" };
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId)) return { kind: "fork" };
  const source = chats[chatId];
  if (source.chatKind === "agent") return { kind: "fork" };
  const botId = source.chatKind === "thread" ? source.threadOf : source.id;
  if (!botId || !Object.hasOwn(chats, botId)) return { kind: "fork" };
  const bot = chats[botId];
  if (!sameHostLiveViewerBot(bot, source, hostId)) return { kind: "fork" };
  const powers = readChatPowers(handle, bot.id, hostId);
  if (powers !== "full")
    return { kind: "refused", message: chatPowersNotice(powers, "bot") };
  if (
    bot.chatKind !== "bot" ||
    !createsThreads(readNegotiatedMethodVersion(hostId, "epic.createChat"))
  ) {
    return { kind: "fork" };
  }
  const older = olderComputerCreateRefusal(taskId, hostId);
  return older === null
    ? { kind: "thread", botChatId: bot.id }
    : { kind: "refused", message: older };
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
