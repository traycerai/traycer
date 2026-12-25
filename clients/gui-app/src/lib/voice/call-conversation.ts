import type { StoreApi } from "zustand";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { isRetryFeedbackCode } from "@traycer/protocol/host/agent/gui/retry-feedback";
import type {
  ChatQueueDeliveryPolicy,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import { decideSteerSettings } from "@/lib/chats/decide-steer-settings";
import { resolveSubmitDeliveryPolicy } from "@/lib/chats/resolve-steer-submit";
import { NO_FILES, sendableContent } from "@/lib/composer/message-files";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import { isTailHydrated } from "@/stores/chats/transcript-window";

/** What a call hears of the chat it is in. */
export interface CallConversationListener {
  /** The chat takes the person's words now: those said earlier can go. */
  readonly onReady: () => void;
  /** The bot said something to the person since the call went live. */
  readonly onReply: (reply: CallReply) => void;
  /** Whether the bot's turn runs with something said on the call unanswered. */
  readonly onWaiting: (waiting: boolean) => void;
  /** The turn ended with an error, and what was said on the call has no reply. */
  readonly onTurnFailed: () => void;
  /** The host did not take something said on the call, or never got it. */
  readonly onSendRefused: () => void;
}

export interface CallReply {
  readonly blockId: string;
  /** Markdown, as the bot wrote it. */
  readonly text: string;
}

/** What a send takes from the call, beside the words. */
export interface CallSpeaker {
  readonly userId: string;
  /** The chat's settings as a message typed in it would carry them. */
  readonly clampSettings: (
    settings: ChatRunSettings,
    autoModeProtocolSupported: boolean | null,
  ) => ChatRunSettings;
}

/**
 * One call's side of the chat it is in: the person's words go into it, and
 * what the bot says to them comes out, whichever session serves the chat.
 * The memory of what was already heard is the call's, so a reconnect or a
 * replaced session repeats nothing and skips nothing.
 */
export interface CallConversation {
  /** Reads and sends through `store` until the returned function runs. */
  readonly attach: (store: ChatStore) => () => void;
  /** The call is live: what the chat holds now is history. */
  readonly begin: () => void;
  /** Whether words said now can go; `false` waits for `onReady`. */
  readonly takesWords: () => boolean;
  /** Sends `said` into the chat; `false` when the chat did not take it. */
  readonly send: (said: string, speaker: CallSpeaker) => boolean;
  /** The call is over: nothing more is heard, whatever the chat goes on to say. */
  readonly close: () => void;
}

type ChatStore = Pick<StoreApi<ChatSessionState>, "getState" | "subscribe">;

/** Something in a row that a call acts on once. */
type Finding =
  | { readonly kind: "reply"; readonly reply: CallReply }
  | { readonly kind: "error"; readonly blockId: string };

/** A message of the chat, or the turn being written. */
interface Row {
  readonly key: string;
  readonly findings: ReadonlyArray<Finding>;
}

/** The transcript a look was taken from; `null` before the first look. */
interface LookedAt {
  readonly store: ChatStore;
  readonly baselineEpoch: number;
  readonly hydrationSequence: number;
}

interface WatchedSend {
  readonly clientActionId: string;
  readonly messageId: string;
  /** The connection it went out on. */
  readonly connectionEpoch: number;
}

export function createCallConversation(
  listener: CallConversationListener,
): CallConversation {
  let store: ChatStore | null = null;
  /** From the call going live to its end; nothing is heard outside it. */
  let live = false;
  let lookedAt: LookedAt | null = null;
  /** Every row seen so far, so a rebuilt transcript shows where news begins. */
  const knownRows = new Set<string>();
  const heard = new Set<string>();
  const findingsByMessage = new WeakMap<OpenMessage, ReadonlyArray<Finding>>();
  let unansweredSends: ReadonlyArray<WatchedSend> = [];
  /** The messages said on the call that no reply has followed yet. */
  const owed = new Set<string>();
  let turnId: string | null = null;
  let turnErrored = false;
  let waiting = false;
  let ready = false;

  const rowsOf = (state: ChatSessionState): ReadonlyArray<Row> => {
    const rows = state.messages.map((message): Row => {
      const cached = findingsByMessage.get(message);
      const findings =
        cached ??
        (message.role === "assistant" ? findingsIn(message.blocks) : []);
      if (cached === undefined) findingsByMessage.set(message, findings);
      return { key: rowKey(message), findings };
    });
    const running = state.liveAssistantMessage;
    if (running === null) return rows;
    const findings = findingsIn(running.blocks);
    return [...rows, { key: running.turnId, findings }];
  };

  /**
   * What has arrived since the last look, oldest first. Between two looks at
   * one transcript everything unheard is news. When the transcript was
   * rebuilt (another session or connection) or older rows were loaded into
   * it, only what stands from the last known row on is.
   */
  const takeNews = (
    state: ChatSessionState,
    from: ChatStore,
  ): ReadonlyArray<Finding> => {
    if (
      !state.snapshotLoaded ||
      state.transcriptBaselineEpoch !== state.connectionEpoch
    ) {
      return [];
    }
    const previous = lookedAt;
    const rebuilt =
      previous === null ||
      previous.store !== from ||
      previous.baselineEpoch !== state.transcriptBaselineEpoch;
    if (rebuilt && !holdsNewestRows(state)) return [];
    const rows = rowsOf(state);
    const loaded =
      previous?.hydrationSequence !== state.transcriptHydrationSequence;
    const first = previous === null;
    lookedAt = {
      store: from,
      baselineEpoch: state.transcriptBaselineEpoch,
      hydrationSequence: state.transcriptHydrationSequence,
    };
    const newsFrom = rebuilt || loaded ? newsStart(rows, knownRows) : 0;
    const news: Finding[] = [];
    rows.forEach((row, index) => {
      knownRows.add(row.key);
      for (const finding of row.findings) {
        const id = findingId(finding);
        if (heard.has(id)) continue;
        heard.add(id);
        if (!first && index >= newsFrom) news.push(finding);
      }
    });
    return news;
  };

  /** Settles the sends whose fate is now known; whether the host lacks one. */
  const settleSends = (state: ChatSessionState): boolean => {
    let refused = false;
    unansweredSends = unansweredSends.filter((send) => {
      if (Object.hasOwn(state.acceptedActions, send.clientActionId)) {
        return false;
      }
      if (
        Object.hasOwn(state.pendingActions, send.clientActionId) &&
        !answerIsLost(state, send)
      ) {
        return true;
      }
      if (holdsMessage(state, send.messageId)) return false;
      owed.delete(send.messageId);
      refused = true;
      return false;
    });
    return refused;
  };

  /** Follows the turn; whether it failed with something on the call unanswered. */
  const followTurn = (state: ChatSessionState): boolean => {
    const previous = turnId;
    turnId = state.activeTurn?.turnId ?? null;
    let failed = false;
    for (const event of state.events) {
      if (event.type !== "send.failed" || event.messageId === null) continue;
      if (owed.delete(event.messageId)) failed = true;
    }
    if (previous === null || previous === turnId) return failed;
    failed = failed || (turnErrored && owed.size > 0);
    turnErrored = false;
    // What the ended turn had taken is settled; what still waits for a turn,
    // or started this one, is still owed a reply.
    const startedBy = state.activeTurn?.userMessageId ?? null;
    for (const messageId of owed) {
      if (messageId !== startedBy && transcriptHolds(state, messageId)) {
        owed.delete(messageId);
      }
    }
    return failed;
  };

  /** The replies among the news, oldest first; each settles what was owed one. */
  const takeReplies = (
    news: ReadonlyArray<Finding>,
  ): ReadonlyArray<CallReply> =>
    news.flatMap((finding): CallReply[] => {
      turnErrored = finding.kind === "error";
      if (finding.kind === "error") return [];
      owed.clear();
      return [finding.reply];
    });

  /** Whether a wait ended, and whether one began, since the last look. */
  const followWait = (
    state: ChatSessionState,
    replied: boolean,
  ): { readonly ended: boolean; readonly began: boolean } => {
    const now =
      owed.size > 0 &&
      state.runStatus === "running" &&
      state.activeTurn !== null;
    // A wait that a reply ended and another message began in one look is a new
    // wait: it is heard to end first.
    const ended = waiting && (!now || replied);
    const began = now && (!waiting || ended);
    waiting = now;
    return { ended, began };
  };

  const look = (): void => {
    const from = store;
    if (from === null || !live) return;
    const state = from.getState();
    const refused = settleSends(state);
    const replies = takeReplies(takeNews(state, from));
    const failed = followTurn(state);
    const wait = followWait(state, replies.length > 0);
    const wasReady = ready;
    ready = takesWords();
    // The memory above is settled before anyone is told: a listener may send
    // or end the call from here, which looks again.
    if (wait.ended) listener.onWaiting(false);
    for (const reply of replies) listener.onReply(reply);
    if (wait.began) listener.onWaiting(true);
    if (failed) listener.onTurnFailed();
    if (refused) listener.onSendRefused();
    if (ready && !wasReady) listener.onReady();
  };

  const takesWords = (): boolean => {
    if (store === null || !live) return false;
    // A session that closed before it ever loaded will not load: the send is
    // made, and refused, rather than held for good.
    return (
      lookedAt?.store === store ||
      store.getState().connectionStatus === "closed"
    );
  };

  return {
    attach: (next) => {
      store = next;
      ready = false;
      // Another session has no record of these, so nothing would answer them.
      unansweredSends = [];
      const unsubscribe = next.subscribe(look);
      look();
      return () => {
        unsubscribe();
        if (store !== next) return;
        store = null;
        ready = false;
      };
    },
    begin: () => {
      live = true;
      look();
    },
    takesWords,
    send: (said, speaker) => {
      if (store === null) return false;
      const state = store.getState();
      const chosen = state.currentComposerSettings ?? state.chat?.settings;
      const content = sendableContent(plainTextPromptContent(said), NO_FILES);
      if (chosen === undefined || chosen === null || content === null) {
        return false;
      }
      const settings = speaker.clampSettings(
        chosen,
        state.autoPermissionModeProtocolSupported,
      );
      const sent = state.sendMessage({
        content,
        sender: { type: "user", userId: speaker.userId },
        settings,
        attachments: [],
        deliveryPolicy: spokenDeliveryPolicy(state, settings),
        restore: null,
      });
      if (sent === null) return false;
      owed.add(sent.messageId);
      unansweredSends = [
        ...unansweredSends,
        { ...sent, connectionEpoch: state.connectionEpoch },
      ];
      // The answer can already be in, and the turn can already run.
      look();
      return true;
    },
    close: () => {
      live = false;
    },
  };
}

/**
 * How words said on the call go in while a turn runs: steered into it, as a
 * typed message in a bot's chat is, unless the settings it now has would end
 * that turn. A typed message can ask about that first and a spoken one cannot,
 * so it waits for the turn after.
 */
function spokenDeliveryPolicy(
  state: ChatSessionState,
  settings: ChatRunSettings,
): ChatQueueDeliveryPolicy {
  const decision = decideSteerSettings(state.activeTurn, settings);
  if (decision.kind === "interrupt_restart") return "auto";
  return resolveSubmitDeliveryPolicy({
    source: "enter",
    activeTurnStatus: state.activeTurn?.status ?? null,
    steerEnabled: true,
    steerProtocolSupported: state.steerProtocolSupported,
    steerByDefault: true,
  });
}

function rowKey(message: OpenMessage): string {
  return message.role === "assistant"
    ? (message.turnId ?? message.messageId)
    : message.messageId;
}

function findingId(finding: Finding): string {
  return finding.kind === "reply" ? finding.reply.blockId : finding.blockId;
}

function findingsIn(
  blocks: ReadonlyArray<OpenContentBlock>,
): ReadonlyArray<Finding> {
  return blocks.flatMap((block): Finding[] => {
    const { blockId } = block;
    if (block.type === "tool_call") {
      const message = personMessageOf(block);
      return message?.reached === true
        ? [{ kind: "reply", reply: { blockId, text: message.text } }]
        : [];
    }
    return endsTurnInError(block) ? [{ kind: "error", blockId }] : [];
  });
}

/** An error of the turn itself: not a retry's note, nor a helper's own error. */
function endsTurnInError(block: OpenContentBlock): boolean {
  return (
    block.type === "error" &&
    (block.parentBlockId ?? null) === null &&
    !isRetryFeedbackCode(block.code) &&
    block.code !== QUEUE_PAUSED_AFTER_ERROR_CODE
  );
}

/**
 * Where news begins in a transcript that was rebuilt or grew at its start: at
 * the last known row, from the first message of its turn, since a turn that
 * went on can have said more in any of them. All of it is news when no row of
 * it is known.
 */
function newsStart(
  rows: ReadonlyArray<Row>,
  known: ReadonlySet<string>,
): number {
  const last = rows.findLast((row) => known.has(row.key));
  return last === undefined ? 0 : rows.findIndex((row) => row.key === last.key);
}

/** Whether the rows held reach the chat's end, so a missing one is truly absent. */
function holdsNewestRows(state: ChatSessionState): boolean {
  return isTailHydrated(state.transcriptWindow);
}

function transcriptHolds(state: ChatSessionState, messageId: string): boolean {
  return state.messages.some((message) => message.messageId === messageId);
}

/**
 * Whether a send's connection went before the host answered it, and the chat
 * as the next connection shows it can tell whether the host has it. The
 * session keeps such a send pending for good: it has no composer copy.
 */
function answerIsLost(state: ChatSessionState, send: WatchedSend): boolean {
  return (
    send.connectionEpoch < state.connectionEpoch &&
    state.transcriptBaselineEpoch === state.connectionEpoch &&
    holdsNewestRows(state) &&
    state.messageDelivery?.messageId !== send.messageId
  );
}

/** Whether the host has the message: a row this app drew for it does not count. */
function holdsMessage(state: ChatSessionState, messageId: string): boolean {
  return (
    transcriptHolds(state, messageId) ||
    state.queue.items.some(
      (item) =>
        item.kind === "prompt" &&
        item.messageId === messageId &&
        !isOptimisticQueuedItem(item),
    )
  );
}
