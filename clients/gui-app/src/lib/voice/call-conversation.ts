import type { HostOwnerRead } from "@/lib/host/host-owner";
import type { StoreApi } from "zustand";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import type {
  ChatActiveTurn,
  ChatQueueDeliveryPolicy,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import { decideSteerSettings } from "@/lib/chats/decide-steer-settings";
import { resolveSubmitDeliveryPolicy } from "@/lib/chats/resolve-steer-submit";
import { NO_FILES, sendableContent } from "@/lib/composer/message-files";
import {
  shownPayer,
  type ShownPayer,
} from "@/lib/traycer-accounts/shown-payer";
import { PENDING_TRAYCER_ACCOUNTS } from "@/lib/traycer-accounts/traycer-accounts";
import type {
  ChatSessionState,
  SendChatSessionMessageInput,
} from "@/stores/chats/chat-session-store";
import { isTailHydrated } from "@/stores/chats/transcript-window";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";

/** What a call hears of the chat it is in. */
export interface CallConversationListener {
  /** The chat takes the person's words now: those said earlier can go. */
  readonly onReady: () => void;
  /** The bot said something to the person since the call went live. */
  readonly onReply: (reply: CallReply) => void;
  /** Whether the bot's turn runs with something it took from the call unanswered. */
  readonly onWaiting: (waiting: boolean) => void;
  /** A turn failed or finished with no reply to something it took from the call. */
  readonly onTurnFailed: () => void;
  /** The host refused something said on the call and the chat kept the words. */
  readonly onSendRefused: () => void;
  /** The chat is gone for good or cannot account for what the call sent. */
  readonly onUnreachable: () => void;
}

export interface CallReply {
  readonly blockId: string;
  /** Markdown, as the bot wrote it. */
  readonly text: string;
}

/** What a send takes from the call, beside the words. */
export interface CallSpeaker {
  readonly userId: string;
  /** Whether Enter in the chat's message box steers a running turn, or queues. */
  readonly steersByDefault: boolean;
  /** The chat's settings as a message typed in it would carry them. */
  readonly clampSettings: (
    settings: ChatRunSettings,
    autoModeProtocolSupported: boolean | null,
  ) => ChatRunSettings;
}

/** What the person said, for the bot. */
export interface CallWords {
  readonly said: string;
  /** Who owned the chat's computer as it was said; absent before it had one. */
  readonly hostOwner?: HostOwnerRead | null;
}

/**
 * One call's side of the chat it is in: the person's words go into it, and
 * what the bot says to them comes out, whichever session serves the chat.
 * The memory of what was already heard is the call's, so a reconnect or a
 * replaced session repeats nothing and skips nothing.
 */
export interface CallConversation {
  /** Reads and sends through `store` from now on, in place of any before it. */
  readonly attach: (store: ChatStore) => void;
  /** Words go out on the account `payer` shows, and wait while it is not known. */
  readonly followPayer: (payer: ShownPayer) => void;
  /** The chat's session has ended and nothing took its place. */
  readonly lose: () => void;
  /** The call is live: what the chat holds now is history. */
  readonly begin: () => void;
  /** Whether words said now can go; `false` waits for `onReady`. */
  readonly takesWords: () => boolean;
  /** Sends `said` into the chat; `false` when it could only be kept there. */
  readonly send: (said: CallWords, speaker: CallSpeaker) => boolean;
  /** Leaves `said` in the chat as "Not sent", without sending it now. */
  readonly keep: (
    said: CallWords,
    speaker: CallSpeaker,
    retry: "resume" | "manual",
  ) => void;
  /** The call is over: nothing more is heard, whatever the chat goes on to say. */
  readonly close: () => void;
}

type ChatStore = Pick<StoreApi<ChatSessionState>, "getState" | "subscribe">;

interface Row {
  /** The message's id; `null` for the one being written, the last row. */
  readonly id: string | null;
  readonly replies: ReadonlyArray<CallReply>;
}

/** The transcript a look was taken from; `null` before the first look. */
interface LookedAt {
  readonly store: ChatStore;
  readonly baselineEpoch: number;
}

interface WatchedSend {
  readonly clientActionId: string;
  readonly messageId: string;
  /** The session it went out on, the only one with a record of it. */
  readonly store: ChatStore;
}

export function createCallConversation(
  listener: CallConversationListener,
): CallConversation {
  let store: ChatStore | null = null;
  let unsubscribe = (): void => undefined;
  /** Nothing is heard before the call is live, or after it is over. */
  let phase: "dialling" | "live" | "over" = "dialling";
  let lost = false;
  let lookedAt: LookedAt | null = null;
  /** Every message seen, by id. */
  const known = new Set<string>();
  const heard = new Set<string>();
  const repliesByMessage = new WeakMap<OpenMessage, ReadonlyArray<CallReply>>();
  /** Every message sent from the call. */
  const sent = new Set<string>();
  let unansweredSends: ReadonlyArray<WatchedSend> = [];
  let lastSendRefused = false;
  /** Sent, and not in the conversation yet: on its way, or queued. */
  const waitingToStart = new Set<string>();
  /**
   * In the conversation with no reply after it yet, with the turn that took
   * it; `null` while none runs.
   */
  const unanswered = new Map<string, string | null>();
  /** The turn the chat showed last, under the id it had then. */
  let lastTurn: ChatActiveTurn | null = null;
  let events: ReadonlyArray<OpenChatEvent> = [];
  const seenEvents = new Set<string>();
  /** The turn the bot is now waited on in. */
  let waitingIn: string | null = null;
  let ready = false;
  let payer = shownPayer(PENDING_TRAYCER_ACCOUNTS);
  /** The chat's settings in the session before this one, until this one has them. */
  let lastSettings: ChatRunSettings | null = null;

  const rowsOf = (state: ChatSessionState): ReadonlyArray<Row> => {
    const rows = state.messages.map((message): Row => {
      const cached = repliesByMessage.get(message);
      const replies =
        cached ??
        (message.role === "assistant" ? repliesIn(message.blocks) : []);
      if (cached === undefined) repliesByMessage.set(message, replies);
      return { id: message.messageId, replies };
    });
    const written = state.liveAssistantMessage;
    return written === null
      ? rows
      : [...rows, { id: null, replies: repliesIn(written.blocks) }];
  };

  const isKnown = ({ id }: Row): boolean => id !== null && known.has(id);

  /**
   * Where a new message can stand: after the last one the call has seen, or,
   * with none of those left, after the first it sent. `null` when neither is
   * here, so nothing tells what is new from history.
   */
  const newsStart = (rows: ReadonlyArray<Row>): number | null => {
    const seen = rows.findLastIndex(isKnown);
    const after =
      seen >= 0
        ? seen
        : rows.findIndex(({ id }) => id !== null && sent.has(id));
    return after < 0 ? null : after + 1;
  };

  /**
   * The replies that have come since the last look, oldest first, each
   * settling what was said before it. A reply is new only in a message the
   * call already knew or after one: one that stands before them, or in a
   * transcript with nothing the call knows, is history.
   */
  const takeReplies = (
    rows: ReadonlyArray<Row>,
    sameTranscript: boolean,
  ): ReadonlyArray<CallReply> => {
    const start = sameTranscript && known.size === 0 ? 0 : newsStart(rows);
    const news = rows.flatMap((row, index) => {
      const isNew = isKnown(row) || (start !== null && index >= start);
      const fresh = row.replies.filter(({ blockId }) => !heard.has(blockId));
      if (!isNew || fresh.length === 0) return [];
      settleBefore(rows, index);
      return fresh;
    });
    remember(rows);
    return news;
  };

  const remember = (rows: ReadonlyArray<Row>): void => {
    for (const { id, replies } of rows) {
      if (id !== null) known.add(id);
      for (const { blockId } of replies) heard.add(blockId);
    }
  };

  /** What was said and is no longer among the rows stood before them all. */
  const settleBefore = (rows: ReadonlyArray<Row>, reply: number): void => {
    for (const messageId of unanswered.keys()) {
      if (rows.findIndex((row) => row.id === messageId) < reply) {
        unanswered.delete(messageId);
      }
    }
  };

  /** What was said is owed a reply from when it stands in the conversation. */
  const followSaid = (rows: ReadonlyArray<Row>): void => {
    for (const { id } of rows) {
      if (id !== null && waitingToStart.delete(id)) unanswered.set(id, null);
    }
  };

  /**
   * Settles the sends the host has answered: whether one did not go through.
   * One whose connection went is still the session's, which sends it again.
   * Another session has no record of it, and shows it or not once it loads.
   */
  const settleSends = (
    from: ChatStore,
    state: ChatSessionState,
  ): { readonly refused: boolean; readonly lostSend: boolean } => {
    let refused = false;
    let lostSend = false;
    unansweredSends = unansweredSends.filter((send) => {
      if (Object.hasOwn(state.acceptedActions, send.clientActionId)) {
        lastSendRefused = false;
        return false;
      }
      if (Object.hasOwn(state.pendingActions, send.clientActionId)) return true;
      if (send.store !== from && !(showsNow(state) && holdsNewestRows(state))) {
        return true;
      }
      if (holdsMessage(state, send.messageId)) {
        lastSendRefused = false;
        return false;
      }
      waitingToStart.delete(send.messageId);
      // The rejection path saves the reason before removing the pending
      // action. A lost delivery can leave a copy too, without a refusal.
      const kept = readUnsentMessage(send.messageId);
      if (
        state.requestsProtocolSupported &&
        kept !== null &&
        kept.reason !== null
      ) {
        if (lastSendRefused) lostSend = true;
        else refused = true;
        lastSendRefused = true;
      } else {
        lostSend = true;
      }
      return false;
    });
    return { refused, lostSend };
  };

  /**
   * Settles what each ended turn had taken: whether one failed, or finished,
   * with something said on the call unanswered. What a Stop ended is not owed
   * a reply. What another interrupt ended is the next turn's: a message
   * steered in ends a turn that way.
   */
  const followEnds = (
    state: ChatSessionState,
    sameTranscript: boolean,
  ): boolean => {
    if (state.events === events) return false;
    events = state.events;
    let failed = false;
    for (const event of state.events) {
      if (seenEvents.has(event.eventId)) continue;
      seenEvents.add(event.eventId);
      const ending = endingOf(event);
      if (ending === null) continue;
      // What a new connection brings need not say why a turn was interrupted:
      // `followMissedEnds` tells from what runs now.
      if (ending === "handed on" && !sameTranscript) continue;
      const { messageId } = event;
      if (ending === "failed" && messageId !== null) {
        failed = waitingToStart.delete(messageId) || failed;
      }
      for (const [said, turnId] of unanswered) {
        if (
          said !== messageId &&
          (turnId === null || turnId !== event.turnId)
        ) {
          continue;
        }
        if (ending === "handed on") {
          unanswered.set(said, null);
          continue;
        }
        unanswered.delete(said);
        failed = failed || ending !== "stopped";
      }
    }
    return failed;
  };

  /**
   * Settles what was said against what a new connection shows: whether a turn
   * that had taken some of it ended with no reply and no event to tell of it.
   * The Focused view's rows leave out a turn that drew nothing. A turn that
   * runs now answers next, and work left in the background is no turn; with
   * none running, whatever stands in the conversation is over, so no later
   * turn is held to it. One that the call never saw a turn take ends in
   * silence.
   */
  const followMissedEnds = (
    state: ChatSessionState,
    rows: ReadonlyArray<Row>,
  ): boolean => {
    const turnRuns = state.turnInProgress ?? state.activeTurn !== null;
    let ended = false;
    for (const [said, turnId] of unanswered) {
      if (turnId !== null && turnId === state.activeTurn?.turnId) continue;
      if (turnRuns) {
        unanswered.set(said, null);
      } else if (rows.some(({ id }) => id === said)) {
        unanswered.delete(said);
        ended = ended || turnId !== null;
      }
    }
    return ended;
  };

  /**
   * A turn starts under an id of the host's own and can take its harness's
   * once it runs. The message that started it stays the same, so what the turn
   * had taken, and the wait in it, go with it to the new id.
   */
  const followRename = ({ activeTurn }: ChatSessionState): void => {
    if (activeTurn === null) return;
    const before = lastTurn;
    lastTurn = activeTurn;
    if (
      before === null ||
      before.userMessageId === null ||
      before.userMessageId !== activeTurn.userMessageId
    ) {
      return;
    }
    for (const [said, takenBy] of unanswered) {
      if (takenBy === before.turnId) unanswered.set(said, activeTurn.turnId);
    }
    if (waitingIn === before.turnId) waitingIn = activeTurn.turnId;
  };

  /** Whether a wait ended, and whether one began, since the last look. */
  const followWait = (
    state: ChatSessionState,
    replied: boolean,
  ): { readonly ended: boolean; readonly began: boolean } => {
    const turn = state.activeTurn;
    const running =
      turn?.status === "starting" || turn?.status === "running"
        ? turn.turnId
        : null;
    for (const [said, takenBy] of unanswered) {
      if (takenBy === null) unanswered.set(said, running);
    }
    const before = waitingIn;
    waitingIn = [...unanswered.values()].includes(running) ? running : null;
    // A wait that a reply ended and another message began in one look is a new
    // wait: it is heard to end first.
    const ended = before !== null && (before !== waitingIn || replied);
    return { ended, began: waitingIn !== null && (before === null || ended) };
  };

  /** What the chat, as its own connection shows it, says since the last look. */
  const readChat = (
    from: ChatStore,
    state: ChatSessionState,
  ): {
    readonly replies: ReadonlyArray<CallReply>;
    readonly failed: boolean;
  } => {
    const sameTranscript =
      lookedAt?.store === from &&
      lookedAt.baselineEpoch === state.transcriptBaselineEpoch;
    if (!showsNow(state) || (!sameTranscript && !holdsNewestRows(state))) {
      return { replies: [], failed: false };
    }
    lookedAt = { store: from, baselineEpoch: state.transcriptBaselineEpoch };
    const rows = rowsOf(state);
    followSaid(rows);
    const replies = takeReplies(rows, sameTranscript);
    const failed = followEnds(state, sameTranscript);
    const missed = !sameTranscript && followMissedEnds(state, rows);
    return { replies, failed: failed || missed };
  };

  const look = (): void => {
    const from = store;
    if (from === null || phase !== "live") return;
    const state = from.getState();
    followRename(state);
    const { refused, lostSend } = settleSends(from, state);
    const { replies, failed } = readChat(from, state);
    const wait = followWait(state, replies.length > 0);
    const wasReady = ready;
    ready = takesWords();
    // The memory above is settled before anyone is told: a listener may send
    // or end the call from here, which looks again.
    if (wait.ended) listener.onWaiting(false);
    for (const reply of replies) listener.onReply(reply);
    if (wait.began) listener.onWaiting(true);
    if (failed) listener.onTurnFailed();
    if (lostSend || lost || state.connectionStatus === "closed") {
      listener.onUnreachable();
    } else if (refused) {
      listener.onSendRefused();
    }
    // The chat sends again what its lost connection left unconfirmed once it
    // has shown the new one: what waited here goes after that.
    if (ready && !wasReady) queueMicrotask(() => listener.onReady());
  };

  const takesWords = (): boolean => {
    if (store === null || phase !== "live" || lookedAt?.store !== store) {
      return false;
    }
    const state = store.getState();
    if (state.connectionStatus !== "open" || !showsNow(state)) return false;
    const settings = settingsIn(state);
    return settings === null || payer.onShownAccount(settings) !== null;
  };

  const settingsIn = (state: ChatSessionState): ChatRunSettings | null =>
    state.currentComposerSettings ?? state.chat?.settings ?? lastSettings;

  /** `said` as the chat's own message box would send it; `null` without settings. */
  const messageOf = (
    state: ChatSessionState,
    { said, hostOwner }: CallWords,
    speaker: CallSpeaker,
  ): SendChatSessionMessageInput | null => {
    const chosen = settingsIn(state);
    const content = sendableContent(plainTextPromptContent(said), NO_FILES);
    if (chosen === null || content === null) return null;
    const settings = speaker.clampSettings(
      payer.onShownAccount(chosen) ?? chosen,
      state.autoPermissionModeProtocolSupported,
    );
    return {
      content,
      sender: { type: "user", userId: speaker.userId },
      settings,
      attachments: [],
      deliveryPolicy: spokenDeliveryPolicy(
        state,
        settings,
        speaker.steersByDefault,
      ),
      restore: null,
      spoken: true,
      hostOwner,
    };
  };

  return {
    attach: (next) => {
      if (phase === "over" || next === store) return;
      unsubscribe();
      if (store !== null) lastSettings = settingsIn(store.getState());
      store = next;
      lost = false;
      ready = false;
      unsubscribe = next.subscribe(look);
      look();
    },
    followPayer: (next) => {
      payer = next;
      look();
    },
    lose: () => {
      lost = true;
      look();
    },
    begin: () => {
      if (phase !== "dialling") return;
      phase = "live";
      const state = store?.getState();
      if (state !== undefined && holdsNewestRows(state)) {
        remember(rowsOf(state));
      }
      look();
    },
    takesWords,
    send: (said, speaker) => {
      if (store === null) return false;
      const state = store.getState();
      const message = messageOf(state, said, speaker);
      if (message === null) return false;
      // A chat that has not shown its new connection yet still has to send
      // again what the last one left unconfirmed: what is kept goes after it.
      const goes =
        showsNow(state) && payer.accountRefusal(message.settings) === null;
      const action = goes ? state.sendMessage(message) : null;
      if (action === null) {
        state.keepSpokenMessage(message, "resume");
        return false;
      }
      sent.add(action.messageId);
      waitingToStart.add(action.messageId);
      unansweredSends = [...unansweredSends, { ...action, store }];
      // The answer can already be in, and the turn can already run.
      look();
      return true;
    },
    keep: (said, speaker, retry) => {
      const state = store?.getState();
      if (state === undefined) return;
      const message = messageOf(state, said, speaker);
      if (message !== null) state.keepSpokenMessage(message, retry);
    },
    close: () => {
      phase = "over";
      unsubscribe();
    },
  };
}

/**
 * How words said on the call go in while a turn runs: as Enter in the chat's
 * message box places a typed message, except that one whose settings would end
 * that turn waits for the turn after. A typed message can ask about that first
 * and a spoken one cannot.
 */
function spokenDeliveryPolicy(
  state: ChatSessionState,
  settings: ChatRunSettings,
  steersByDefault: boolean,
): ChatQueueDeliveryPolicy {
  const decision = decideSteerSettings(state.activeTurn, settings);
  if (decision.kind === "interrupt_restart") return "auto";
  return resolveSubmitDeliveryPolicy({
    source: "enter",
    activeTurnStatus: state.activeTurn?.status ?? null,
    steerEnabled: true,
    steerProtocolSupported: state.steerProtocolSupported,
    steerByDefault: steersByDefault,
  });
}

/** How an event of the chat ends a turn, or a message that never had one. */
function endingOf(
  event: OpenChatEvent,
): "failed" | "finished" | "stopped" | "handed on" | null {
  switch (event.type) {
    case "send.failed":
      return "failed";
    case "turn.completed":
      return "finished";
    case "turn.stopped":
      return "stopped";
    case "turn.interrupted":
      return event.severity === "error" ? "failed" : "handed on";
    default:
      return null;
  }
}

function repliesIn(
  blocks: ReadonlyArray<OpenContentBlock>,
): ReadonlyArray<CallReply> {
  return blocks.flatMap((block): CallReply[] => {
    if (block.type !== "tool_call") return [];
    const message = personMessageOf(block);
    return message?.reached === true
      ? [{ blockId: block.blockId, text: message.text }]
      : [];
  });
}

/** Whether the chat shows what the connection it now has says it holds. */
export function showsNow(state: ChatSessionState): boolean {
  return (
    state.snapshotLoaded &&
    state.transcriptBaselineEpoch === state.connectionEpoch
  );
}

/** Whether the rows held reach the chat's end, so a missing one is truly absent. */
function holdsNewestRows(state: ChatSessionState): boolean {
  return isTailHydrated(state.transcriptWindow);
}

function holdsMessage(state: ChatSessionState, messageId: string): boolean {
  return (
    state.messages.some((message) => message.messageId === messageId) ||
    state.queue.items.some(
      (item) => item.kind === "prompt" && item.messageId === messageId,
    )
  );
}
