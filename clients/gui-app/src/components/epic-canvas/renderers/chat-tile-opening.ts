import { toast } from "sonner";
import { appLogger } from "@/lib/logger";
import { captureComposerDraftDeliveries } from "@/lib/drafts/draft-mirror-coordinator";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { returningMessages } from "@/lib/bots-in-tasks/sent-draft-box";
import {
  use,
  useLayoutEffect,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { v4 as uuidv4 } from "uuid";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type {
  ChatRunSettings,
  OpenChatQueuedPromptItem,
  OpenChatQueueState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  WorktreeBinding,
  WorktreeIntent,
  WorktreeBindingSelectorRowV12,
} from "@traycer/protocol/host/worktree-schemas";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import {
  requireAccountStorageLock,
  supportsExclusiveDraftWrites,
} from "@/lib/persist/account-storage-lock";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { hostOwnerAtPress } from "@/lib/host/host-owner";
import { readMessageAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import { trackDesktopChatDraftSend } from "@/lib/persist/landing-sends-port";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import {
  OPENING_QUEUE_ITEM_ID_PREFIX,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import { TranscriptShownContext } from "@/components/chat/transcript-shown-context";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-effective-queue";
import {
  effectiveChatAccessVerdict,
  withdrawnMessageDeliveryId,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import { appendOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import type {
  OpeningRows,
  OpeningUserRow,
} from "@/stores/chats/rendered-messages";
import {
  closeSentDraft,
  openingStopFor,
  matchesOpeningSeed,
  sentDraftScope,
  saveSentDraftQueue,
  isOpeningPendingConsume,
  selectOpeningHandoff,
  refreshInitialHandoff,
  selectSettledFollowUpIds,
  selectUnsettledFollowUps,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
  type OpeningFollowUpDeliveryPolicy,
  type TaskFollowUp,
} from "@/stores/epics/initial-chat-handoff-store";

/** The chat a new task's first message was sent to, as its tile names it. */
export interface OpeningChat {
  readonly sentDraftId?: string;
  readonly userId: string | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

/** Invalidate a waiting press even if the same box is selected again. */
export function useOpeningPress(chat: OpeningChat | null, active: boolean) {
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    [
      active,
      chat?.chatId,
      chat?.epicId,
      chat?.hostId,
      chat?.userId,
      chat?.sentDraftId,
    ],
  );
  return useCallback(
    (heldDraftCurrent: (() => boolean) | null) => {
      const atPress = generation.current;
      const revision =
        chat && chat.sentDraftId === undefined
          ? readComposerDraftSnapshot(chat).revision
          : null;
      return () =>
        active &&
        chat !== null &&
        generation.current === atPress &&
        (heldDraftCurrent?.() ??
          (revision === null ||
            readComposerDraftSnapshot(chat).revision === revision));
    },
    [active, chat],
  );
}

/** What the tile draws of a new task's first message while it is on its way. */
export interface ChatTileOpening {
  readonly awaitingDispatch: boolean;
  readonly rows: OpeningRows;
  readonly settings: ChatRunSettings;
}

/**
 * Whether a live chat session should still show the opening handoff's
 * first-turn state. A writable chat can arrive before the task projects its
 * first bot, so until dispatch an empty snapshot cannot take over; once the
 * host records delivery, pauses the queue, drops act rights, or fatally
 * closes, the session's own state governs.
 */
export function sessionDrawsOpening(
  session: Pick<
    ChatSessionState,
    | "fatalClose"
    | "snapshotLoaded"
    | "queue"
    | "messageDelivery"
    | "accessVerdict"
    | "accessVerdictEpoch"
    | "connectionEpoch"
  >,
  awaitingDispatch: boolean,
): boolean {
  return (
    session.fatalClose === null &&
    (!session.snapshotLoaded ||
      (awaitingDispatch &&
        session.queue.status !== "paused" &&
        session.messageDelivery === null &&
        effectiveChatAccessVerdict(session).kind === "allowed"))
  );
}

/**
 * Whether a live chat should still route sends behind the opening handoff (and
 * withhold direct steering) so no later message overtakes the opening or its
 * queued follow-ups. Once the host confirms the opening started (or persists it
 * in the transcript) and no opening follow-ups remain, the live chat takes
 * sends directly even if the opening record is still held for the canvas.
 */
export function waitsForOpeningSend(
  opening: ChatTileOpening | null,
  session: Pick<
    ChatSessionState,
    | "snapshotLoaded"
    | "queue"
    | "messageDelivery"
    | "accessVerdict"
    | "accessVerdictEpoch"
    | "connectionEpoch"
    | "fatalClose"
  >,
  userMessageIds: ReadonlyArray<string>,
): boolean {
  if (opening === null || session.fatalClose !== null) return false;
  if (!session.snapshotLoaded) return true;
  if (
    effectiveChatAccessVerdict(session).kind !== "allowed" ||
    session.queue.status === "paused" ||
    withdrawnMessageDeliveryId(session.messageDelivery) !== null
  )
    return false;
  if (opening.rows.followUps.length > 0) return true;
  return (
    opening.awaitingDispatch &&
    !openingMessageStarted(
      opening.rows.message.messageId,
      session,
      userMessageIds,
    )
  );
}

function openingMessageStarted(
  openingMessageId: string,
  session: Pick<ChatSessionState, "messageDelivery">,
  userMessageIds: ReadonlyArray<string>,
): boolean {
  const delivery = session.messageDelivery;
  if (delivery?.messageId === openingMessageId)
    return delivery.state.phase === "started";
  return userMessageIds.includes(openingMessageId);
}

type OpeningFields = Pick<
  InitialChatHandoff,
  | "content"
  | "browserAnnotations"
  | "settings"
  | "createdAt"
  | "followUps"
  | "keptNotSent"
> & {
  readonly messageId: string;
  readonly userId: string;
  readonly awaitingDispatch: boolean;
  readonly settledFollowUpIds: ReadonlySet<string> | undefined;
};

function openingFieldsOf(
  handoff: InitialChatHandoff | null,
  settledFollowUpIds: ReadonlySet<string> | undefined,
): OpeningFields | null {
  if (handoff === null || handoff.messageId === null || handoff.userId === null)
    return null;
  return {
    awaitingDispatch:
      handoff.opening === undefined
        ? handoff.keptNotSent === true || handoff.status !== "sending"
        : handoff.opening.intent?.kind !== "delivered",
    keptNotSent: handoff.keptNotSent,
    messageId: handoff.messageId,
    userId: handoff.userId,
    content: handoff.content,
    browserAnnotations: handoff.browserAnnotations,
    settings: handoff.settings,
    createdAt: handoff.createdAt,
    followUps: handoff.followUps,
    settledFollowUpIds,
  };
}

/**
 * A new task's first message and the messages queued behind it, from the
 * handoff Send saved. Only dispatch changes which controls the chat uses
 * during the intermediate status transitions.
 */
export function useChatTileOpening(
  chat: OpeningChat,
  enabled: boolean,
): ChatTileOpening | null {
  const fields = useInitialChatHandoffStore(
    useShallow((state) => {
      if (!enabled) return null;
      const handoff = selectOpeningHandoff(state, chat);
      if (isOpeningPendingConsume(state, handoff)) return null;
      return openingFieldsOf(handoff, selectSettledFollowUpIds(state, handoff));
    }),
  );
  return useMemo(() => {
    if (fields === null) return null;
    const sender = { type: "user", userId: fields.userId } as const;
    const settled = fields.settledFollowUpIds;
    const unsettled =
      settled === undefined || fields.followUps === undefined
        ? (fields.followUps ?? [])
        : fields.followUps.filter((item) => !settled.has(item.clientActionId));
    const message: OpeningUserRow = {
      messageId: fields.messageId,
      content: fields.content,
      attachments: [
        ...buildAttachmentsFromJSONContent(fields.content),
        ...(fields.browserAnnotations ?? []),
      ],
      settings: fields.settings,
      timestamp: fields.createdAt,
      sender,
    };
    // After the first message, in the order they were queued.
    const followUps = unsettled.map((item, index): OpeningUserRow => ({
      messageId: item.messageId,
      // The document the driver sends it as.
      content: item.content ?? {
        type: "doc",
        content: plainTextParagraphs(item.text),
      },
      attachments:
        item.content === undefined
          ? []
          : buildAttachmentsFromJSONContent(item.content),
      settings: item.settings ?? fields.settings,
      timestamp: fields.createdAt + index + 1,
      sender,
    }));
    // One kept as "Not sent" has its own row; the next one is then the first.
    const waiting = fields.keptNotSent ? followUps : [message, ...followUps];
    if (waiting.length === 0) return null;
    return {
      awaitingDispatch: fields.awaitingDispatch,
      settings: fields.settings,
      rows: { message: waiting[0], followUps: waiting.slice(1) },
    };
  }, [fields]);
}

/**
 * Ends the opening of a chat a New bot or New thread tab sent, once the chat's
 * own list shows the message. A chat can be listed before its create answers;
 * until then the tab still draws its message from the opening.
 */
export function useRetiredSentDraft(
  chat: OpeningChat,
  userMessageIds: ReadonlyArray<string>,
): void {
  const sent = useInitialChatHandoffStore((state) => {
    const handoff = selectOpeningHandoff(state, chat);
    if (handoff?.sentDraftId !== undefined)
      return state.sentDrafts.get(handoff.sentDraftId) ?? null;
    return handoff !== null && state.sentDrafts.get(handoff.key) === handoff
      ? handoff
      : null;
  });
  const transcript = use(TranscriptShownContext);
  const shown = useSyncExternalStore(
    transcript?.subscribe ?? neverChanges,
    () => transcript?.isShown() ?? true,
  );
  const draftId =
    sent !== null &&
    sent.messageId !== null &&
    sent.status === "sending" &&
    shown &&
    userMessageIds.includes(sent.messageId)
      ? sent.key
      : null;
  useEffect(() => {
    if (draftId !== null) closeSentDraft(draftId);
  }, [draftId]);
}

/**
 * This window's own previews of the first message's pictures, which an opening
 * keeps drawing while the chat's list acquires its own.
 */
export function openingPreviews(message: OpeningUserRow): {
  readonly messageId: string;
  readonly urls: ReadonlyMap<string, string>;
} | null {
  const urls = new Map<string, string>();
  for (const item of message.attachments) {
    if (item.kind !== "image" || item.hash === null) continue;
    const url = sessionObjectUrl(item.hash);
    if (url !== null) urls.set(item.hash, url);
  }
  return urls.size === 0 ? null : { messageId: message.messageId, urls };
}

const neverChanges = () => () => undefined;

const NO_FOLLOW_UPS: ReadonlyArray<OpeningUserRow> = [];

/**
 * The follow-ups the chat's Message queue lists, as it lists a person's
 * message waiting for a running turn, in either view
 * (`splitWaitingPersonSends`).
 */
export function openingQueueItems(
  followUps: ReadonlyArray<OpeningUserRow>,
  steerByDefault: boolean,
): ReadonlyArray<OpenChatQueuedPromptItem> {
  const items = followUps.map(openingQueueItem);
  const { panel } = splitWaitingPersonSends(
    { status: "running", items },
    steerByDefault,
  );
  return items.filter((item) => panel.items.includes(item));
}

function openingQueueItem(row: OpeningUserRow): OpenChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `${OPENING_QUEUE_ITEM_ID_PREFIX}${row.messageId}`,
    messageId: row.messageId,
    message: { kind: "user", content: row.content, browserAnnotations: [] },
    sender: row.sender,
    settings: row.settings,
    accountContext: DEFAULT_ACCOUNT_CONTEXT,
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: row.timestamp,
    updatedAt: row.timestamp,
  };
}

/** `queue` with the follow-ups it does not hold yet after its own items. */
export function queueWithOpeningFollowUps(
  queue: OpenChatQueueState,
  items: ReadonlyArray<OpenChatQueuedPromptItem>,
): OpenChatQueueState {
  let next = queue;
  for (const item of items) next = appendOptimisticQueuedItem(next, item);
  return next;
}

/**
 * The follow-ups not in the chat's own queue yet: as handed, then, once the
 * driver has sent them and retired the handoff in one pass, each while this
 * device's copy of its send waits for the host to queue it. A row the queue
 * or the transcript has held is not kept again.
 */
export function useKeptOpeningFollowUps(
  handed: ReadonlyArray<OpeningUserRow>,
  state: Pick<
    ChatSessionState,
    "queue" | "drainingQueueItems" | "pendingUserMessages"
  >,
  storedMessageIds: ReadonlyArray<string>,
): ReadonlyArray<OpeningUserRow> {
  const [kept, setKept] = useState(NO_FOLLOW_UPS);
  if (handed.length > 0 && handed !== kept) setKept(handed);
  const source = handed.length > 0 ? handed : kept;
  const held = new Set(storedMessageIds);
  for (const item of queueWithDrainingPrompts(state).items)
    if (item.kind === "prompt") held.add(item.messageId);
  const rows = source.filter(
    (row) =>
      !held.has(row.messageId) &&
      (source === handed ||
        state.pendingUserMessages.some(
          (sent) => sent.messageId === row.messageId,
        )),
  );
  // The same array while nothing leaves it, so its readers keep their memos.
  const waiting = rows.length === source.length ? source : rows;
  if (handed.length === 0 && waiting !== kept) setKept(waiting);
  return waiting;
}

/**
 * Queues a message typed before the chat could take it behind the task's
 * first message, for the handoff's driver to send once the first message is
 * delivered. Focused view requests the next safe point. Detailed view waits
 * for the turn to finish. Refuse content the queue cannot preserve.
 */
export function queueOpeningFollowUp(
  chat: OpeningChat,
  input: ChatComposerSubmitInput,
  steer: boolean,
): boolean | Promise<boolean> {
  return enqueueFollowUp(chat, input, steer, null);
}

type FollowUpInput = Pick<
  ChatComposerSubmitInput,
  | "content"
  | "restore"
  | "settings"
  | "attachments"
  | "restartConfirmed"
  | "deliveryPolicy"
  | "hostOwner"
>;

function refuseOpening(chat: OpeningChat, reason: string): false {
  appLogger.info("[composer] opening follow-up refused", {
    chatId: chat.chatId,
    hostId: chat.hostId,
    reason,
  });
  return false;
}

export function enqueueFollowUp(
  chat: OpeningChat,
  input: FollowUpInput,
  steer: boolean,
  stillEditing: (() => boolean | "merged") | null,
): boolean | Promise<boolean> {
  // Another window's draft can join this box at confirmation. The person
  // hasn't cancelled Enter, but they never submitted the combined text.
  const accepted = tryEnqueueFollowUp(
    chat,
    input,
    steer,
    stillEditing && (() => stillEditing() === true),
  );
  // Only the opening queue knows this promise represents storage, not a
  // dismissed consent dialog. A refusal is relevant only to the original box.
  if (typeof accepted === "boolean" || chat.sentDraftId || !stillEditing)
    return accepted;
  const lifetime = captureDraftOwnerLifetime();
  return accepted.then((ok) => {
    if (
      !ok &&
      stillEditing() !== false &&
      draftOwnerLifetimeCurrent(lifetime)
    ) {
      toast.info("Couldn't confirm the send. Try again.", {
        id: `chat-composer-send-disabled:${chat.chatId}`,
      });
    }
    return ok;
  });
}

function followUpPolicy(
  chat: OpeningChat,
  handoff: InitialChatHandoff,
  steer: boolean,
): OpeningFollowUpDeliveryPolicy {
  if (!steer) return "after_turn";
  // A press after Stop must not steer into the turn if the host refuses Stop.
  const stop = openingStopFor(useInitialChatHandoffStore.getState(), chat);
  return stop && matchesOpeningSeed(stop.target, handoff)
    ? "after_turn"
    : "after_safe_point";
}

function tryEnqueueFollowUp(
  chat: OpeningChat,
  input: FollowUpInput,
  steer: boolean,
  stillEditing: (() => boolean) | null,
): boolean | Promise<boolean> {
  const store = useInitialChatHandoffStore.getState();
  const handoff = selectOpeningHandoff(store, chat);
  if (handoff === null || handoff.messageId === null)
    return refuseOpening(chat, "missing-handoff");
  const draft = sentDraftScope(handoff);
  const settings = draft ? input.settings : handoff.settings;
  if (!queueCarries(chat, input, settings, steer))
    return refuseOpening(chat, "unsupported-options");
  const text = typedText(input.content);
  const content = queuedContent(input, handoff, draft !== null);
  if (content === null) return refuseOpening(chat, "unsupported-content");
  const drafts = input.restore.draftDeliveries ?? [];
  const hasDraft = drafts.length > 0;
  if (!draftsMatchChat(chat, drafts))
    return refuseOpening(chat, "draft-address");
  const deliveryPolicy = followUpPolicy(chat, handoff, steer);
  const item: TaskFollowUp = {
    hostOwner:
      input.hostOwner === undefined
        ? hostOwnerAtPress(chat.hostId)
        : input.hostOwner,
    text,
    ...(handoff.opening === undefined && !draft ? {} : { content }),
    ...(draft ? { settings: input.settings } : {}),
    accountContext: readMessageAccount(settings, chat.hostId),
    deliveryPolicy,
    messageId: uuidv4(),
    clientActionId: uuidv4(),
    ...(hasDraft ? { desktopDraft: true as const } : {}),
  };
  if (isBrowserOpening(handoff))
    return appendBrowserFollowUp(handoff, item, stillEditing).then(
      (ok) => ok || refuseOpening(chat, "browser-handoff"),
    );
  if (!draft)
    return appendFollowUp(chat, input, handoff, { item, first: false });
  const lifetime = captureDraftOwnerLifetime();
  const preview =
    draft.sentDraftId === undefined
      ? undefined
      : store.sentDrafts.get(draft.sentDraftId);
  // A draft may be creating a chat in another window. Read the durable
  // queue inside the same turn as delivery, never append to a stale render.
  return requireAccountStorageLock(() => {
    if (
      !draftOwnerLifetimeCurrent(lifetime) ||
      (stillEditing && !stillEditing())
    )
      return refuseOpening(chat, "press-ended");
    if (!previewStillAccepts(preview, draft))
      return refuseOpening(chat, "preview-ended");
    if (signedInUserId(useAuthStore.getState()) !== draft.userId)
      return refuseOpening(chat, "signed-out");
    const row = refreshInitialHandoff(draft, false);
    if (row === undefined) return refuseOpening(chat, "read-failed");
    if (
      !row &&
      (handoff === draft ||
        useInitialChatHandoffStore.getState().sentDrafts.get(handoff.key) !==
          handoff)
    )
      return refuseOpening(chat, "handoff-ended");
    const current = row ?? draft;
    if (
      current.clientActionId !== draft.clientActionId ||
      current.messageId !== draft.messageId ||
      current.hostId !== chat.hostId ||
      current.chatId !== chat.chatId
    )
      return refuseOpening(chat, "destination-changed");
    return appendFollowUp(chat, input, current, { item, first: !row });
  }).catch(() => refuseOpening(chat, "storage-lock"));
}

function previewStillAccepts(
  preview: InitialChatHandoff | undefined,
  draft: InitialChatHandoff,
) {
  if (draft.sentDraftId && returningMessages(draft.sentDraftId)) return false;
  return (
    !preview ||
    useInitialChatHandoffStore.getState().sentDrafts.get(preview.key) ===
      preview
  );
}

function appendFollowUp(
  chat: OpeningChat,
  input: FollowUpInput,
  handoff: InitialChatHandoff,
  { item, first }: { item: TaskFollowUp; first: boolean },
): boolean {
  if (!handoff.messageId) return refuseOpening(chat, "missing-first-message");
  const store = useInitialChatHandoffStore.getState();
  const previous = selectUnsettledFollowUps(store, handoff);
  const queued = [...previous, item];
  if (first) {
    if (!saveSentDraftQueue({ ...handoff, followUps: queued }))
      return refuseOpening(chat, "save-queue");
  } else if (
    !store.attachFollowUps(handoff, chat.chatId, handoff.messageId, queued)
  )
    return refuseOpening(chat, "save-queue");
  const drafts = input.restore.draftDeliveries ?? [];
  const deliveryPolicy = item.deliveryPolicy ?? "after_turn";
  const content = item.content ?? input.content;
  if (drafts.length === 0) return true;
  // Main must take this exact revision before the editor can be cleared.
  // Dispatch will use the same ids and submission, even after a reload.
  const take = (deliveries: typeof drafts) =>
    handoff.userId !== null &&
    trackDesktopChatDraftSend(
      {
        hostId: chat.hostId,
        accountId: handoff.userId,
        epicId: chat.epicId,
        chatId: chat.chatId,
      },
      item.messageId,
      deliveries,
      {
        clientActionId: item.clientActionId,
        content,
        settings: item.settings ?? handoff.settings,
        accountContext: item.accountContext,
        worktreeIntent: null,
        deliveryPolicy,
        ...(deliveryPolicy === "after_safe_point"
          ? { fallbackDeliveryPolicy: "after_turn" }
          : {}),
      },
    );
  if (take(drafts)) return true;
  const fresh = currentOpeningDraft(chat, input, drafts);
  if (fresh && take(fresh)) return true;
  if (first) store.consume(handoff);
  else store.attachFollowUps(handoff, chat.chatId, handoff.messageId, previous);
  return refuseOpening(chat, "desktop-draft-take");
}

type Deliveries = NonNullable<
  ChatComposerSubmitInput["restore"]["draftDeliveries"]
>;

/** The opening editor can leave its displayed id behind when the live
 * editor takes over. Retry only that stale take, with the same action ids.
 * Never take another editor's newer text or change the other draft debts. */
function currentOpeningDraft(
  chat: OpeningChat,
  input: FollowUpInput,
  drafts: Deliveries,
): Deliveries | null {
  const index = drafts.findIndex(
    (d) =>
      d.sourceChatId === chat.chatId &&
      d.source?.address.kind === "chat-composer" &&
      d.target.accountId === chat.userId &&
      d.target.hostId === chat.hostId,
  );
  if (
    index < 0 ||
    !chat.userId ||
    signedInUserId(useAuthStore.getState()) !== chat.userId
  )
    return null;
  const current = readComposerDraftSnapshot(chat);
  if (
    !current.draftId ||
    current.draftId === drafts[index].draftId ||
    !jsonValuesEqual(current.content, input.restore.content) ||
    current.browserAnnotations.length !== 0
  )
    return null;
  const fresh = captureComposerDraftDeliveries(
    {
      address: chat,
      submittedContent: input.restore.content,
      displayedDraftId: current.draftId,
    },
    chat.hostId,
  ).draftDeliveries;
  if (
    !fresh ||
    fresh.length !== drafts.length ||
    fresh[index].draftId !== current.draftId ||
    !jsonValuesEqual(
      fresh[index].source?.address,
      drafts[index].source?.address,
    ) ||
    !jsonValuesEqual(fresh[index].target, drafts[index].target) ||
    !drafts.every((d, i) => i === index || jsonValuesEqual(d, fresh[i]))
  )
    return null;
  return fresh;
}

function draftsMatchChat(
  chat: OpeningChat,
  drafts: NonNullable<ChatComposerSubmitInput["restore"]["draftDeliveries"]>,
): boolean {
  return (
    drafts.length === 0 ||
    drafts.some(
      (draft) =>
        draft.sourceChatId === chat.chatId &&
        draft.source?.address.kind === "chat-composer" &&
        draft.target.accountId === chat.userId,
    )
  );
}

function isBrowserOpening(handoff: InitialChatHandoff): boolean {
  return handoff.opening !== undefined && !desktopUndeliveredSends();
}

async function appendBrowserFollowUp(
  handoff: InitialChatHandoff,
  item: TaskFollowUp,
  stillEditing: (() => boolean) | null,
): Promise<boolean> {
  if (!supportsExclusiveDraftWrites()) return false;
  const lifetime = captureDraftOwnerLifetime();
  if (!lifetime || lifetime.owner !== handoff.userId) return false;
  try {
    return await requireAccountStorageLock(() => {
      if (
        (stillEditing && !stillEditing()) ||
        !draftOwnerLifetimeCurrent(lifetime) ||
        signedInUserId(useAuthStore.getState()) !== handoff.userId
      )
        return false;
      const row = refreshInitialHandoff(handoff, false);
      if (
        !row?.opening ||
        !row.chatId ||
        !row.messageId ||
        row.clientActionId !== handoff.clientActionId ||
        row.messageId !== handoff.messageId ||
        row.chatId !== handoff.chatId ||
        row.hostId !== handoff.hostId ||
        !draftOwnerLifetimeCurrent(lifetime)
      )
        return false;
      return useInitialChatHandoffStore
        .getState()
        .attachFollowUps(row, row.chatId, row.messageId, [
          ...selectUnsettledFollowUps(
            useInitialChatHandoffStore.getState(),
            row,
          ),
          item,
        ]);
    });
  } catch {
    return false;
  }
}

function queuedContent(
  input: FollowUpInput,
  handoff: InitialChatHandoff,
  draft: boolean,
): JsonContent | null {
  if (handoff.opening === undefined && !draft) {
    return input.attachments.length === 0 &&
      isPlainText(input.content) &&
      typedText(input.content).trim().length > 0
      ? input.content
      : null;
  }
  // The editor keeps hashes while the submit document can contain inline bytes.
  const content = collectImageAtoms(input.content).some(
    (atom) => atom.b64content !== null,
  )
    ? input.restore.content
    : input.content;
  if (
    !contentIsSubmittable(content) ||
    collectImageAtoms(content).some(
      (atom) => atom.hash === null || atom.b64content !== null,
    )
  )
    return null;
  return content;
}

/** Whether a queued follow-up would carry all of `input`. */
function queueCarries(
  chat: OpeningChat,
  input: FollowUpInput,
  settings: ChatRunSettings,
  steer: boolean,
): boolean {
  return (
    input.restore.browserAnnotations.length === 0 &&
    !input.restartConfirmed &&
    // Detailed view queues after the turn; an explicit steer stays in the box.
    (steer || input.deliveryPolicy !== "after_safe_point") &&
    jsonValuesEqual(input.settings, settings) &&
    // Only a live submit can ask for rebind consent and consume the pick.
    readStagedWorktreeIntent({
      surface: "owner",
      hostId: chat.hostId,
      epicId: chat.epicId,
      ownerKind: "chat",
      ownerId: chat.chatId,
    }) === null
  );
}

/** The nodes a message of only text is made of. */
const PLAIN_TEXT_NODES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "text",
  "hardBreak",
]);

function isPlainText(content: JsonContent): boolean {
  return (
    PLAIN_TEXT_NODES.has(content.type ?? "") &&
    (content.marks ?? []).length === 0 &&
    (content.content ?? []).every(isPlainText)
  );
}

/**
 * A message of only text as it was typed, one line per paragraph: blank lines
 * and indentation are kept, as an ordinary send keeps them, so the document
 * the driver sends (`plainTextParagraphs`) is the one in the box.
 */
function typedText(content: JsonContent): string {
  return (content.content ?? [])
    .map((paragraph) =>
      (paragraph.content ?? [])
        .map((node) => (node.type === "hardBreak" ? "\n" : (node.text ?? "")))
        .join(""),
    )
    .join("\n");
}

/** A binding seed knows the folders, but only the submitted intent names the chosen checkout. */
export function useOpeningWorktreeIntent(
  chat: OpeningChat,
  enabled: boolean,
): WorktreeIntent | null {
  return useInitialChatHandoffStore((state) =>
    enabled
      ? (selectOpeningHandoff(state, chat)?.worktreeIntent ?? null)
      : null,
  );
}

/**
 * The folders a new task's first message was sent with, as Send saved them
 * with it, while its chat's own binding has not arrived; no host is asked.
 * An empty selection is known at Send. Only a missing selection is unresolved.
 */
export function useOpeningBinding(
  chat: OpeningChat,
  enabled: boolean,
): WorktreeBinding | null {
  const rows = useInitialChatHandoffStore((state) =>
    enabled ? selectOpeningHandoff(state, chat)?.workspaceBindings : undefined,
  );
  return useMemo(() => openingBindingOf(rows), [rows]);
}

function openingBindingOf(
  rows: ReadonlyArray<WorktreeBindingSelectorRowV12> | undefined,
): WorktreeBinding | null {
  if (rows === undefined) return null;
  return {
    entries: rows.map((row) => ({
      workspacePath: row.workspacePath,
      mode: row.mode,
      repoIdentifier: row.repoIdentifier,
      worktreePath: row.worktreePath,
      branch: row.branch,
      isPrimary: row.isPrimary,
      isImported: row.isImported,
      setupState: row.setupState,
      setupTerminalSessionId: null,
      setupExitCode: null,
      setupFailedAt: null,
      createdAt: 0,
    })),
  };
}
