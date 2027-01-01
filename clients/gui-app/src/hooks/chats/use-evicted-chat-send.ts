import { keepHeldBackMessage } from "@/lib/chats/held-back-message";
import { agentOf, readKeptPicks } from "@/stores/composer/kept-picks-store";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  queueEditOpenForChat,
  readStagedWorktreeIntent,
} from "@/stores/worktree/worktree-intent-staging-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import { computerReturnPossible } from "@/stores/chats/chat-owner-return";
import {
  hostHandoffPending,
  onHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import {
  createReconnectOwner,
  type ReconnectOwner,
} from "./reconnect-send-owner";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { useChatHydrateMutation } from "@/hooks/chats/use-chat-hydrate-mutation";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostBinding } from "@/lib/host";
import { onWindowGoing } from "@/lib/windows/window-going";
import { reopenRefusedChat } from "@/lib/registries/chat-session-registry";
import { toastFromHostError } from "@/lib/host-error-toast";
import { holdChatOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import {
  EVICTED_SEND_FAILED_MESSAGE,
  isEvictedChatRefusal,
} from "@/lib/chats/evicted-chat-refusal";
import {
  holdComposerContentImageRoots,
  releaseComposerContentImageRoots,
} from "@/lib/composer/composer-content-image-roots";
import {
  messageFilesReturnReason,
  showMessageFilesRefusal,
  type MessageFilesRefusal,
} from "@/lib/composer/message-files";
import { reportableWarningToast } from "@/lib/reportable-error-toast";
import { chatTitleKindForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
import {
  CHAT_ACTION_REPORT_CONTEXT,
  showErrorNoticeToast,
} from "@/lib/toast/chat-error-notice-toast";
import { readMessageAccount } from "@/lib/traycer-accounts/traycer-accounts";
import {
  hostOwnerAtPress,
  hostOwnerChanged,
  type HostOwnerRead,
} from "@/lib/host/host-owner";
import { tellHostOwnerChanged } from "@/lib/host/host-owner-notice";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { useAuthStore } from "@/stores/auth/auth-store";
import { displacedRestorationNotice } from "@/stores/chats/chat-queue-reconciler";
import {
  reserveReconnectTurn,
  type ReconnectTurn,
} from "./reconnect-send-order";
import {
  chatSendSettled,
  connectionChatAccessVerdict,
  chatSendConfirmed,
  type ChatSessionStoreHandle,
  type ChatSessionState,
  type WaitingChatWrite,
  type PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import {
  finishReconnectDraft,
  imageRootsHolder,
  editReconnectDraft,
  reconnectEditBlocksSend,
  watchPendingReconnectEdits,
  returnReconnectDrafts,
} from "./reconnect-draft-return";
import { giveBackToComposer } from "@/stores/composer/composer-draft-store";
import { useKeptPicksStore } from "@/stores/composer/kept-picks-store";

function takeSubmittedDraft(
  message: ChatComposerSubmitInput,
  session: ChatSessionStoreHandle["store"] | null,
) {
  return session !== null && message.parkReconnectDraft !== undefined
    ? message.parkReconnectDraft(message)
    : message;
}

/** A message held until the chat's host holds the chat again. */
export interface ParkedEvictedSend {
  /** A reconnect must return to this session. Hydration deliberately changes sessions. */
  readonly session?: ChatSessionStoreHandle["store"];
  readonly turn?: ReconnectTurn;
  readonly mayReturn?: (state: ChatSessionState) => boolean;
  readonly input: ChatComposerSubmitInput;
  /** Who owned the chat's computer when the person pressed Send. */
  readonly hostOwner: HostOwnerRead | null;
  /**
   * The folders staged at the press, unless an earlier waiting message has
   * them. They stay staged until a send takes them.
   */
  readonly folders: WorktreeIntent | null;
  /** The pending row the transcript draws while the message waits. */
  readonly row: PendingUserMessage;
  readonly onOriginSignIn: () => boolean;
}

export interface EvictedChatSend {
  /**
   * Whether a message asks the chat's host to bring the chat back before it
   * is sent: while the pool serves the chat because the host dropped its
   * records, after the host refused a message for that reason, and while an
   * earlier message still waits, so the two go in order.
   */
  readonly parks: boolean;
  /** Whether the pool serves the chat; a parked message waits until it does not. */
  readonly served: boolean;
  /** Messages awaiting dispatch or consent, oldest first, drawn until settled. */
  readonly parked: readonly ParkedEvictedSend[];
  /** Press order for display, including sends already handed to the session. */
  readonly reconnectOrder: readonly string[];
  /** Whether the host holds the chat again, so the parked messages may go. */
  readonly ready: boolean;
  /**
   * Parks a message and, for the first one, asks the host for the chat. The
   * composer clears as it does for any send, and this hook holds the message
   * from here: a message that cannot go comes back to the composer.
   */
  readonly park: (
    input: ChatComposerSubmitInput,
    sender: UserMessageSender,
  ) => boolean;
  readonly parkForConnection: (
    input: ChatComposerSubmitInput,
    sender: UserMessageSender,
    handle: ChatSessionStoreHandle,
  ) => boolean;
  readonly defer: (send: ParkedEvictedSend, write: WaitingChatWrite) => void;
  readonly resumeLater: (send: ParkedEvictedSend) => void;
  readonly withdraw: (
    send: ParkedEvictedSend,
    edit: boolean,
  ) => boolean | Promise<boolean>;
  readonly awaitingAck: boolean;
  readonly maySubmit: (
    message: Pick<ChatComposerSubmitInput, "onTabBlocked">,
    userId: string,
  ) => boolean;
  readonly returnWaiting: (reason: string) => void;
  /** Takes the oldest message only when no earlier send awaits `settle`. */
  readonly take: () => readonly ParkedEvictedSend[];
  /** Whether a taken message is still this hook's to send, not handed back. */
  readonly holds: (send: ParkedEvictedSend) => boolean;
  /** How a taken message went: one that was not accepted comes back. */
  readonly settle: (send: ParkedEvictedSend, accepted: boolean) => void;
  /**
   * A taken message whose files its computer did not get comes back with the
   * reason, and the messages behind it come back too, so none overtakes it.
   */
  readonly returnForFiles: (
    send: ParkedEvictedSend,
    refusal: MessageFilesRefusal,
  ) => void;
  /** Returns all unsent messages, including one taken for folder consent. */
  readonly handBackParked: () => void;
  /** The host refused a message on its ack instead of the request. */
  readonly refuse: () => void;
}

/**
 * A message parked for a chat its host dropped the records of: what was sent,
 * and the pending row it is drawn as until the host's session takes it.
 */
export function parkedSend(
  input: ChatComposerSubmitInput,
  sender: UserMessageSender,
  hostId: string,
  onOriginSignIn: () => boolean,
): ParkedEvictedSend {
  return {
    input,
    hostOwner:
      input.hostOwner === undefined
        ? hostOwnerAtPress(hostId)
        : input.hostOwner,
    folders: null,
    onOriginSignIn,
    row: {
      clientActionId: uuidv4(),
      messageId: uuidv4(),
      content: input.content,
      attachments: input.attachments,
      sender,
      settings: input.settings,
      timestamp: Date.now(),
      restore: input.restore,
      accountContext: readMessageAccount(input.settings, hostId),
      deliveryPolicy: input.deliveryPolicy,
      restoreWorktreeIntent: null,
      hostAcknowledged: false,
    },
  };
}

// A live send can be caught by the cut before this hook parks anything.
// Use only known submissions for this chat. A sibling's lock alone gives
// us no message ID and the last transcript row may be unrelated.
interface ReconnectAddress {
  readonly userId: string;
  readonly epicId: string;
  readonly chatId: string;
}

function savedPredecessors(address: ReconnectAddress) {
  return Object.values(useUnsentMessageStore.getState().messages)
    .filter(
      (message) =>
        message.userId === address.userId &&
        message.epicId === address.epicId &&
        message.chatId === address.chatId &&
        !message.spoken,
    )
    .map(({ messageId, sentAt }) => ({ messageId, sentAt }));
}

function reconnectPredecessors(
  state: ChatSessionState,
  address: ReconnectAddress,
) {
  const earlier = savedPredecessors(address);
  for (const action of Object.values(state.pendingActions)) {
    if (
      action.action === "send" &&
      action.messageId !== null &&
      action.wireContent !== null &&
      action.restore !== null &&
      !action.spoken &&
      !action.messageConfirmedByHost
    )
      earlier.push({
        messageId: action.messageId,
        sentAt: action.submittedAt ?? 0,
      });
  }
  for (const recovery of Object.values(state.hashOnlyRecoveries)) {
    if (recovery.submittedAt !== undefined)
      earlier.push({
        messageId: recovery.messageId,
        sentAt: recovery.submittedAt,
      });
  }
  return earlier
    .sort((a, b) => a.sentAt - b.sentAt)
    .map((row) => row.messageId);
}

/**
 * The pending rows a chat tile draws: the session's own, then the parked
 * messages this sign-in sent, each read as any send on its way. A parked
 * message from another sign-in, or another sender, is not drawn.
 */
export function pendingRowsWithParked(
  pending: readonly PendingUserMessage[],
  parked: readonly ParkedEvictedSend[] | undefined,
  viewerUserId: string | undefined,
): readonly PendingUserMessage[] {
  if (parked === undefined || parked.length === 0) return pending;
  return [
    ...pending,
    ...parked
      .filter(
        (send) =>
          send.onOriginSignIn() &&
          send.row.sender.type === "user" &&
          send.row.sender.userId === viewerUserId,
      )
      .map((send) => send.row),
  ];
}

/**
 * Puts a message that did not go back in the composer. A newer draft there
 * wins, and the message is stated in a toast that quotes it, the rule a failed
 * send's restoration follows. Answers whether the composer took it.
 */
function handBack(
  address: ChatDraftAddress,
  send: ParkedEvictedSend,
  reason: string,
): boolean {
  if (!send.onOriginSignIn()) {
    releaseComposerContentImageRoots(imageRootsHolder(send));
    return false;
  }
  const { restore } = send.input;
  const restored = giveBackToComposer(
    address,
    restore.content,
    restore.browserAnnotations,
  );
  if (!restored) {
    showErrorNoticeToast(
      displacedRestorationNotice(
        send.row.clientActionId,
        restore.content,
        reason,
        false,
      ),
      false,
      chatTitleKindForTask(address.epicId, address.chatId),
    );
  }
  releaseComposerContentImageRoots(imageRootsHolder(send));
  return restored;
}

/** Whether one set of choices in the box stands for both messages. */
function sameRun(a: ParkedEvictedSend, b: ParkedEvictedSend): boolean {
  return (
    jsonValuesEqual(a.row.settings, b.row.settings) &&
    jsonValuesEqual(a.row.accountContext, b.row.accountContext)
  );
}

/** Whether the box can take `send`, and shows the choices it was sent with. */
function boxShowsRun(
  address: ChatDraftAddress & { readonly hostId: string },
  { row }: ParkedEvictedSend,
): boolean {
  const userId = row.sender.type === "user" ? row.sender.userId : null;
  const picks = readKeptPicks({ ...address, userId });
  if (queueEditOpenForChat(address.hostId, address.epicId, address.chatId))
    return false;
  return (
    picks === null ||
    ((picks.agent === null ||
      jsonValuesEqual(picks.agent, agentOf(row.settings))) &&
      (picks.permissionMode ?? row.settings.permissionMode) ===
        row.settings.permissionMode)
  );
}

/**
 * Leaves a message that never went out in its chat as "Not sent". `false`
 * where that could not be saved: it then keeps waiting here, unsent.
 */
function keepNotSent(
  address: ChatDraftAddress & { readonly hostId: string },
  send: ParkedEvictedSend,
): boolean {
  const { row, input } = send;
  const saved = keepHeldBackMessage({
    ...address,
    userId: row.sender.type === "user" ? row.sender.userId : null,
    messageId: row.messageId,
    content: row.content,
    restoreContent: input.restore.content,
    browserAnnotations: input.restore.browserAnnotations,
    sender: row.sender,
    settings: row.settings,
    accountContext: row.accountContext,
    sentFromHostId: address.hostId,
    deliveryPolicy: input.deliveryPolicy,
    worktreeIntent: send.folders,
    sentAt: row.timestamp,
  });
  if (!saved) return false;
  finishReconnectDraft(input.restore);
  releaseComposerContentImageRoots(imageRootsHolder(send));
  return true;
}

function stagedFolders({
  epicId,
  chatId,
  hostId,
}: ChatDraftAddress & { readonly hostId: string }): WorktreeIntent | null {
  return readStagedWorktreeIntent({
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "chat",
    ownerId: chatId,
  });
}

function foldersAtPress(
  address: ChatDraftAddress & { readonly hostId: string },
  waiting: readonly ParkedEvictedSend[],
): WorktreeIntent | null {
  const staged = stagedFolders(address);
  return waiting.some(({ folders }) => jsonValuesEqual(folders, staged))
    ? null
    : staged;
}

/** {@link handBack}, for a failure nothing else has told the person about. */
function failSend(address: ChatDraftAddress, send: ParkedEvictedSend): void {
  if (!handBack(address, send, EVICTED_SEND_FAILED_MESSAGE)) return;
  reportableWarningToast(
    EVICTED_SEND_FAILED_MESSAGE,
    undefined,
    CHAT_ACTION_REPORT_CONTEXT,
  );
}

export const CHAT_CLOSED = "This message wasn't sent: this chat was closed.";
export const CHAT_ACCESS_LOST =
  "This message wasn't sent: you no longer have access to this chat.";
const SIGNED_OUT = "This message wasn't sent: you're signed out.";

export function createReconnectSubmitCheck(
  owner: ReconnectOwner,
  epicId: string,
  chatId: string,
): EvictedChatSend["maySubmit"] {
  return (message, userId) => {
    const key = { userId, epicId, chatId };
    if (!owner.blocked(key)) return true;
    message.onTabBlocked?.((clear) =>
      owner.subscribe(() => {
        if (!owner.blocked(key)) clear();
      }),
    );
    return false;
  };
}

/**
 * A chat tile's road for a message to a chat its host dropped the records of
 * (cold eviction). The pool serving the transcript takes no message, so the
 * message is parked and drawn as a pending send, and the host is asked for the
 * chat (`epic.hydrateChat`). The host's answer is the release: the tile holds
 * the chat on its host (`holdChatOnItsHost`) whatever its list still says,
 * its session moves there, and the session view sends the parked messages by
 * the ordinary road once that session can act (`take`). The hold ends when the
 * list stops saying that the chat was dropped, or the tile closes.
 *
 * Held by the tile above its session, so a parked message outlives the
 * session's move from the pool to the host. The composer has cleared by then,
 * so this hook is the message's only copy until it is dispatched: its images
 * stay rooted, and a refusal, a tile that closes and a page that goes away
 * each put it back. A message fails like any failed send: its text returns and
 * a toast says so. There is no timer: a host that goes away after answering
 * reads offline on the tile, and the message goes when it returns.
 */
export function useEvictedChatSend(input: {
  readonly epicId: string;
  readonly chatId: string;
  /** The chat's own host: the tab's host. */
  readonly hostId: string;
  /** The tile's box is open for a chat its host dropped. */
  readonly served: boolean;
  /** `useDroppedChat`'s `held`. */
  readonly held: boolean;
  /** The host was asked for the chat and refuses it. */
  readonly hostRefuses: boolean;
}): EvictedChatSend {
  const { epicId, chatId, hostId, served, held, hostRefuses } = input;
  const auth = useHostBinding()?.auth ?? null;
  const { mutate: hydrate } = useChatHydrateMutation({
    client: useHostClientForHostId(hostId),
    hostId,
    chatId,
  });
  const [owner] = useState(createReconnectOwner);
  const maySubmit = useMemo(
    () => createReconnectSubmitCheck(owner, epicId, chatId),
    [chatId, epicId, owner],
  );
  const [awaitingAck, setAwaitingAck] = useState(false);
  const lastDispatch = useRef<ParkedEvictedSend | null>(null);
  const uncertain = useRef<ParkedEvictedSend | null>(null);
  const parkedRef = useRef<readonly ParkedEvictedSend[]>([]);
  const editing = useRef(new Set<ParkedEvictedSend>());
  // Taking a send may open consent before the live session accepts it.
  // Keep its row visible and exclude it from subsequent takes until settled.
  const staged = useRef<{ send: ParkedEvictedSend; finish: () => void } | null>(
    null,
  );
  const takenRef = useRef(new Set<ParkedEvictedSend>());
  const releaseHoldRef = useRef<(() => void) | null>(null);
  const [reconnectOrder, setReconnectOrder] = useState<readonly string[]>([]);
  const [parked, setParked] = useState<readonly ParkedEvictedSend[]>([]);
  const [ready, setReady] = useState(false);
  // Set by a refusal, cleared once the host holds the chat again: a chat the
  // host refused a message for is asked about before the next one.
  const [askFirst, setAskFirst] = useState(false);
  const hydration = useRef<object | null>(null);

  const replaceParked = useCallback((next: readonly ParkedEvictedSend[]) => {
    parkedRef.current = next;
    setParked(next);
    if (next.length === 0) {
      hydration.current = null;
      setReady(false);
    }
  }, []);

  const releaseIfIdle = useCallback(() => {
    if (parkedRef.current.length === 0 && lastDispatch.current === null)
      owner.release();
  }, [owner]);

  const returnWaiting = useCallback(
    (reason: string | null) => {
      staged.current?.finish();
      const sends = parkedRef.current;
      if (sends[0]?.session === undefined) return;
      takenRef.current.clear();
      replaceParked([]);
      for (const send of sends)
        send.turn?.finish(reason === CHAT_CLOSED ? "removed" : "refused");
      returnReconnectDrafts({ epicId, chatId }, sends, {
        refused: lastDispatch.current,
        uncertain: null,
        onBack: () => undefined,
      });
      releaseIfIdle();
      if (reason !== null)
        reportableWarningToast(reason, undefined, CHAT_ACTION_REPORT_CONTEXT);
    },
    [chatId, epicId, releaseIfIdle, replaceParked],
  );

  const withdraw = useCallback(
    (send: ParkedEvictedSend, edit: boolean) => {
      if (staged.current?.send === send) staged.current.finish();
      const waiting = () =>
        send.onOriginSignIn() && parkedRef.current.includes(send);
      if (!waiting() || editing.current.has(send)) return false;
      const finish = (ok: boolean) => {
        editing.current.delete(send);
        if (!waiting()) return false;
        // A lost read keeps the controls, never a pending file or consent send.
        if (ok || reconnectEditBlocksSend(send.input.restore))
          takenRef.current.delete(send);
        if (!ok) {
          replaceParked([...parkedRef.current]);
          return false;
        }
        finishReconnectDraft(send.input.restore);
        send.turn?.finish("removed");
        replaceParked(parkedRef.current.filter((item) => item !== send));
        releaseComposerContentImageRoots(imageRootsHolder(send));
        releaseIfIdle();
        return true;
      };
      if (!edit) return finish(true);
      const result = editReconnectDraft(
        { epicId, chatId, hostId },
        send,
        waiting,
      );
      if (typeof result === "boolean") return finish(result);
      // An Edit may outlive both consent and the outage. Keep its place
      // until the journal decides who owns the text.
      takenRef.current.delete(send);
      editing.current.add(send);
      return result.then(finish);
    },
    [chatId, epicId, hostId, releaseIfIdle, replaceParked],
  );

  useEffect(
    () =>
      watchPendingReconnectEdits(
        parked,
        (send) => {
          void withdraw(send, false);
        },
        (send) => {
          if (parkedRef.current.includes(send))
            replaceParked([...parkedRef.current]);
        },
      ),
    [parked, replaceParked, withdraw],
  );

  const resumeLater = useCallback(
    (send: ParkedEvictedSend) => {
      if (takenRef.current.delete(send)) replaceParked([...parkedRef.current]);
    },
    [replaceParked],
  );

  const retireEndedOrigins = useCallback(() => {
    const waiting = parkedRef.current;
    const retained = waiting.filter((send) => send.onOriginSignIn());
    if (retained.length === waiting.length) return;
    if (waiting[0]?.session !== undefined) return returnWaiting(SIGNED_OUT);
    for (const send of waiting) {
      if (send.onOriginSignIn()) continue;
      takenRef.current.delete(send);
      releaseComposerContentImageRoots(imageRootsHolder(send));
    }
    replaceParked(retained);
    if (retained.length === 0) {
      releaseHoldRef.current?.();
      releaseHoldRef.current = null;
      setAskFirst(false);
    }
  }, [replaceParked, returnWaiting]);

  const hasParked = parked.length > 0;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  useEffect(() => {
    if (!hasParked) return;
    return useKeptPicksStore
      .getState()
      .park({ userId, epicId, chatId, hostId });
  }, [hasParked, userId, epicId, chatId, hostId]);
  useEffect(() => {
    if (!hasParked || auth === null) return;
    const unsubscribe = auth
      .getRequestContextProvider()
      .onChange(retireEndedOrigins);
    // Seal the draft while the desktop still accepts writes for this owner.
    // External sign-out can instead leave the draft waiting for its owner.
    const beforeSignOut = useSignOutConfirmStore.subscribe(
      (current, previous) => {
        if (current.status === "pending" && previous.status !== "pending")
          returnWaiting(SIGNED_OUT);
      },
    );
    retireEndedOrigins();
    return () => {
      beforeSignOut();
      unsubscribe();
    };
  }, [auth, hasParked, retireEndedOrigins, returnWaiting]);

  const handBackParked = useCallback((): void => {
    const sends = parkedRef.current;
    if (sends.length === 0) return;
    if (sends[0].session !== undefined) return returnWaiting(CHAT_CLOSED);
    takenRef.current.clear();
    replaceParked([]);
    for (const failed of sends) failSend({ epicId, chatId }, failed);
  }, [chatId, epicId, replaceParked, returnWaiting]);

  const refuse = useCallback(() => {
    setAskFirst(true);
  }, []);

  const reserveTurn = useCallback(
    (userId: string, row: PendingUserMessage) =>
      reserveReconnectTurn({ userId, epicId, chatId }, (canSend) => {
        const batch = parkedRef.current;
        if (!batch.some((send) => send.row === row)) return;
        if (canSend) {
          // A Web Lock grant can precede the previous window's storage event.
          const browser: { readonly locks?: LockManager } = navigator;
          if (browser.locks) void useUnsentMessageStore.persist.rehydrate();
          replaceParked([...batch]);
        } else
          returnWaiting(
            "The earlier message wasn't confirmed. Check the chat before sending again.",
          );
      }),
    [chatId, epicId, replaceParked, returnWaiting],
  );

  const awaitOwner = useCallback(
    (message: ChatComposerSubmitInput, userId: string) => {
      const grant = owner.ready();
      void grant.then((allowed) => {
        if (owner.ready() !== grant || parkedRef.current.length === 0) return;
        if (allowed) setReady(true);
        else {
          returnWaiting(null);
          maySubmit(message, userId);
        }
      });
    },
    [maySubmit, owner, returnWaiting],
  );

  // Another window can publish the saved send only after we park ours.
  // Remember its ID while it holds our turn, before the snapshot removes it.
  useEffect(() => {
    if (!hasParked || userId === null) return;
    const includeSaved = () => {
      const first = parkedRef.current.at(0);
      if (!first?.session || !first.onOriginSignIn()) return;
      const saved = savedPredecessors({ userId, epicId, chatId });
      if (saved.length === 0) return;
      setReconnectOrder((order) => {
        const added = saved.filter((item) => !order.includes(item.messageId));
        if (added.length === 0) return order;
        return [
          ...added
            .sort((a, b) => a.sentAt - b.sentAt)
            .map((item) => item.messageId),
          ...order,
        ];
      });
    };
    includeSaved();
    return useUnsentMessageStore.subscribe(includeSaved);
  }, [hasParked, userId, epicId, chatId]);

  const rememberPress = useCallback(
    (send: ParkedEvictedSend, userId: string) => {
      if (!send.session) return;
      const id = send.row.messageId;
      if (parkedRef.current.length > 0 || lastDispatch.current !== null) {
        setReconnectOrder((order) => [...order, id]);
        return;
      }
      // Settlement releases the next send, but an ack alone leaves its
      // local row in place. Keep that row's predecessors until the
      // transcript or the host queue has replaced it.
      const state = send.session.getState();
      const earlier = reconnectPredecessors(state, { userId, epicId, chatId });
      const local = new Set(earlier);
      for (const row of state.pendingUserMessages) local.add(row.messageId);
      for (const item of state.queue.items) {
        if (item.kind === "prompt" && isOptimisticQueuedItem(item))
          local.add(item.messageId);
      }
      setReconnectOrder((order) => {
        const keep = order.some((key) => local.has(key));
        return [...new Set([...(keep ? order : []), ...earlier, id])];
      });
    },
    [epicId, chatId],
  );

  const enqueue = useCallback(
    (
      message: ChatComposerSubmitInput,
      sender: UserMessageSender,
      handle: ChatSessionStoreHandle | null,
    ): boolean => {
      const session = handle === null ? null : handle.store;
      retireEndedOrigins();
      if (auth === null || sender.type !== "user") return false;
      const origin = auth.environmentCloud();
      const onOriginSignIn = (): boolean =>
        origin.onOriginSignIn() &&
        auth.getRequestContextProvider().current()?.identity.userId ===
          sender.userId;
      if (!onOriginSignIn()) return false;
      const prior = parkedRef.current.at(0);
      if (prior !== undefined && (prior.session ?? null) !== session)
        return false;
      if (session !== null) {
        if (useSignOutConfirmStore.getState().status === "pending")
          return false;
        if (!owner.claim({ userId: sender.userId, epicId, chatId })) {
          maySubmit(message, sender.userId);
          return false;
        }
      }
      const accepted = takeSubmittedDraft(message, session);
      if (accepted === null) {
        releaseIfIdle();
        return false;
      }
      const waiting = parkedRef.current;
      const parkedMessage = {
        ...parkedSend(accepted, sender, hostId, onOriginSignIn),
        folders: foldersAtPress({ epicId, chatId, hostId }, waiting),
      };
      const send: ParkedEvictedSend =
        handle === null
          ? parkedMessage
          : {
              ...parkedMessage,
              session: handle.store,
              mayReturn: (live) => computerReturnPossible(handle, live),
              turn: reserveTurn(sender.userId, parkedMessage.row),
            };
      holdComposerContentImageRoots(imageRootsHolder(send), message.content);
      rememberPress(send, sender.userId);
      replaceParked([...waiting, send]);
      if (waiting.length > 0) return true;
      if (session !== null && !askFirst) {
        awaitOwner(message, sender.userId);
        return true;
      }
      // A refused retry requires hydration as well as the ordering turn.
      // The request still belongs to this batch if its first row is removed.
      const request = {};
      hydration.current = request;
      hydrate(
        { epicId, chatId },
        {
          onSuccess: () => {
            if (hydration.current !== request || !send.onOriginSignIn()) return;
            // What the host refused before it had the chat again.
            if (!reopenRefusedChat({ epicId, chatId, hostId })) {
              handBackParked();
              return;
            }
            if (releaseHoldRef.current === null) {
              releaseHoldRef.current = holdChatOnItsHost({
                hostId,
                epicId,
                chatId,
              });
            }
            setAskFirst(false);
            if (session === null) setReady(true);
            else awaitOwner(message, sender.userId);
          },
          onError: (error) => {
            const sends = parkedRef.current;
            if (hydration.current !== request) return;
            if (!send.onOriginSignIn()) {
              retireEndedOrigins();
              return;
            }
            if (session !== null)
              return returnWaiting(EVICTED_SEND_FAILED_MESSAGE);
            replaceParked([]);
            toastFromHostError(error, EVICTED_SEND_FAILED_MESSAGE);
            for (const failed of sends)
              handBack({ epicId, chatId }, failed, EVICTED_SEND_FAILED_MESSAGE);
            if (isEvictedChatRefusal(error.code)) refuse();
          },
        },
      );
      return true;
    },
    [
      auth,
      askFirst,
      returnWaiting,
      chatId,
      epicId,
      handBackParked,
      hostId,
      hydrate,
      refuse,
      reserveTurn,
      rememberPress,
      releaseIfIdle,
      awaitOwner,
      maySubmit,
      owner,
      replaceParked,
      retireEndedOrigins,
    ],
  );

  const park = useCallback(
    (message: ChatComposerSubmitInput, sender: UserMessageSender) =>
      enqueue(message, sender, null),
    [enqueue],
  );

  /**
   * Gives back the waiting messages typed for the computer's last owner. Later
   * ones keep their place. Words typed since stay behind them in the box.
   */
  const returnForNewOwner = useCallback((): void => {
    const changed = parkedRef.current.filter(
      (send) =>
        !editing.current.has(send) &&
        staged.current?.send !== send &&
        hostOwnerChanged(send.hostOwner, hostId),
    );
    if (changed.length === 0) return;
    const address = { epicId, chatId, hostId };
    // The box has one set of choices, folders included. A message sent with
    // others stays in the chat as "Not sent", with its own.
    const shownFolders = stagedFolders(address);
    const last = changed[changed.length - 1];
    const inBox = boxShowsRun(address, last)
      ? changed.filter(
          (send) =>
            sameRun(send, last) &&
            (send.folders === null ||
              jsonValuesEqual(send.folders, shownFolders)),
        )
      : [];
    const returned = changed.filter(
      (send) => inBox.includes(send) || keepNotSent(address, send),
    );
    if (returned.length === 0) return;
    for (const send of returned) {
      takenRef.current.delete(send);
      // Never went out, so a later turn in another window may still go.
      send.turn?.finish("removed");
    }
    replaceParked(parkedRef.current.filter((send) => !returned.includes(send)));
    // A "Not sent" row says why itself.
    returnReconnectDrafts({ epicId, chatId }, inBox, {
      refused: null,
      uncertain: null,
      onBack: tellHostOwnerChanged,
    });
    releaseIfIdle();
  }, [chatId, epicId, hostId, releaseIfIdle, replaceParked]);

  // A message handed to the connection can wait there. Take it back while it
  // does; its next turn then gives it back.
  useEffect(() => {
    if (!hasParked) return;
    return subscribeHostRowChanged(hostId, () => {
      const waiting = staged.current;
      if (waiting && hostOwnerChanged(waiting.send.hostOwner, hostId))
        waiting.finish();
      returnForNewOwner();
    });
  }, [hasParked, hostId, returnForNewOwner]);

  const take = useCallback((): readonly ParkedEvictedSend[] => {
    retireEndedOrigins();
    returnForNewOwner();
    // The live session can arm only one folder-consent submit. Keep later
    // messages parked until that send has dispatched or been handed back.
    if (takenRef.current.size > 0) return [];
    const send = parkedRef.current.at(0);
    if (
      send === undefined ||
      hostOwnerChanged(send.hostOwner, hostId) ||
      editing.current.has(send) ||
      reconnectEditBlocksSend(send.input.restore) ||
      !send.onOriginSignIn()
    )
      return [];
    if (send.turn !== undefined && !send.turn.active()) return [];
    takenRef.current.add(send);
    return [send];
  }, [hostId, retireEndedOrigins, returnForNewOwner]);

  const holds = useCallback(
    (send: ParkedEvictedSend): boolean => takenRef.current.has(send),
    [],
  );

  const settle = useCallback(
    (send: ParkedEvictedSend, accepted: boolean): void => {
      retireEndedOrigins();
      if (!send.onOriginSignIn()) return;
      if (staged.current?.send === send) return;
      // Cleanup may have restored it before a consent promise resolved.
      if (!takenRef.current.delete(send)) return;
      if (!accepted && hostOwnerChanged(send.hostOwner, hostId)) {
        returnForNewOwner();
        return;
      }
      if (!accepted && send.session !== undefined) {
        returnWaiting(
          "This message wasn't sent. Check the chat and try again.",
        );
        return;
      }
      replaceParked(parkedRef.current.filter((waiting) => waiting !== send));
      if (send.session && send.turn && send.mayReturn) {
        finishReconnectDraft(send.input.restore);
        lastDispatch.current = send;
        setAwaitingAck(true);
        const { turn } = send;
        void chatSendSettled(
          send.session,
          send.row.messageId,
          send.mayReturn,
        ).then((result) => {
          const unchecked =
            result === "refused" &&
            readUnsentMessage(send.row.messageId)?.reason === null;
          turn.finish(unchecked ? "removed" : result);
          if (lastDispatch.current !== send) return;
          if (unchecked) uncertain.current = send;
          else if (result === "refused" && parkedRef.current.length > 0)
            returnWaiting(
              "The earlier message wasn't confirmed. Check the chat before sending again.",
            );
          lastDispatch.current = null;
          setAwaitingAck(false);
          releaseIfIdle();
        });
      }
      if (accepted) releaseComposerContentImageRoots(imageRootsHolder(send));
      else failSend({ epicId, chatId }, send);
    },
    [
      chatId,
      epicId,
      hostId,
      releaseIfIdle,
      replaceParked,
      retireEndedOrigins,
      returnForNewOwner,
      returnWaiting,
    ],
  );

  const defer = useCallback(
    (send: ParkedEvictedSend, write: WaitingChatWrite) => {
      const session = send.session;
      const { signal } = write.controller;
      if (!session || !takenRef.current.has(send)) {
        write.controller.abort();
        write.restore?.();
        return;
      }
      const finish = () => {
        if (staged.current?.finish !== finish) return;
        staged.current = null;
        unsubscribe();
        if (hostHandoffPending(signal)) {
          write.controller.abort();
          write.restore?.();
          resumeLater(send);
        } else {
          write.commit();
          settle(send, true);
        }
      };
      // The writer cannot run store subscribers from inside a socket write.
      // Loss or withdrawal in the meantime reads the same irreversible handoff.
      const check = () => {
        const live = session.getState();
        if (
          live.connectionStatus !== "open" ||
          connectionChatAccessVerdict(live).kind !== "allowed" ||
          live.pendingResume !== undefined
        )
          finish();
      };
      const unsubscribe = session.subscribe(check);
      staged.current = { send, finish };
      onHostHandoff(signal, () => queueMicrotask(finish));
      check();
    },
    [resumeLater, settle],
  );

  const returnForFiles = useCallback(
    (send: ParkedEvictedSend, refusal: MessageFilesRefusal): void => {
      retireEndedOrigins();
      if (!takenRef.current.delete(send)) return;
      if (send.session !== undefined) {
        returnWaiting(messageFilesReturnReason(refusal));
        return;
      }
      const behind = parkedRef.current.filter((waiting) => waiting !== send);
      replaceParked([]);
      const address = { epicId, chatId };
      if (handBack(address, send, messageFilesReturnReason(refusal)))
        showMessageFilesRefusal(refusal, "message");
      for (const waiting of behind) failSend(address, waiting);
    },
    [chatId, epicId, replaceParked, retireEndedOrigins, returnWaiting],
  );

  // Only hydrated sends use the dropped-chat refusal. A reconnecting
  // session distinguishes a computer restart from a final refusal.
  const refused = ready && hostRefuses && parked[0]?.session === undefined;
  useEffect(() => {
    if (refused) handBackParked();
  }, [refused, handBackParked]);

  // The hold ends once the list no longer says the chat was dropped.
  // Re-checked when a hold starts too, since the list may have caught up
  // before the host answered.
  useEffect(() => {
    if (held) return;
    releaseHoldRef.current?.();
    releaseHoldRef.current = null;
  }, [held, ready]);

  // A closed tile cannot send what it parked, and neither can a page that is
  // going away: the message goes back to the draft, which outlives both. Its
  // hold ends with the tile.
  useEffect(() => {
    const close = () => {
      staged.current?.finish();
      const lost = uncertain.current;
      const dispatched =
        lastDispatch.current ??
        (lost !== null && readUnsentMessage(lost.row.messageId)?.reason === null
          ? lost
          : null);
      uncertain.current = null;
      const waiting = parkedRef.current;
      if (
        dispatched?.session !== undefined &&
        dispatched.onOriginSignIn() &&
        !chatSendConfirmed(
          dispatched.session.getState(),
          dispatched.row.messageId,
        )
      ) {
        // A survivor can offer the text, but never resume an uncertain action.
        lastDispatch.current = null;
        setAwaitingAck(false);
        takenRef.current.clear();
        replaceParked([]);
        for (const send of waiting) send.turn?.finish("removed");
        dispatched.turn?.finish("refused");
        returnReconnectDrafts({ epicId, chatId }, [dispatched, ...waiting], {
          refused: null,
          uncertain: dispatched,
          onBack: () => undefined,
        });
      } else handBackParked();
      owner.release();
    };
    const stop = onWindowGoing(close);
    return () => {
      stop();
      close();
      releaseHoldRef.current?.();
      releaseHoldRef.current = null;
    };
  }, [chatId, epicId, handBackParked, owner, replaceParked]);

  const parks = served || askFirst || parked.length > 0;
  return useMemo(
    () => ({
      parks,
      awaitingAck,
      maySubmit,
      served,
      parked,
      reconnectOrder,
      ready,
      park,
      defer,
      resumeLater,
      returnWaiting,
      withdraw,
      parkForConnection: enqueue,
      take,
      holds,
      settle,
      returnForFiles,
      handBackParked,
      refuse,
    }),
    [
      parks,
      awaitingAck,
      maySubmit,
      served,
      parked,
      reconnectOrder,
      ready,
      park,
      defer,
      resumeLater,
      returnWaiting,
      withdraw,
      enqueue,
      take,
      holds,
      settle,
      returnForFiles,
      handBackParked,
      refuse,
    ],
  );
}
