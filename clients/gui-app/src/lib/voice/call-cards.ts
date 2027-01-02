import type { StoreApi } from "zustand";
import {
  VOICE_ANSWER_LIMITS,
  type VoiceAnswerCard,
  type VoiceAnswerOutcome,
  type VoiceAnswerRequest,
} from "@traycer-clients/shared/host-client/voice-sessions";
import type { ChatRequestFieldValue } from "@traycer/protocol/persistence/epic/content-blocks";
import { showsNow } from "@/lib/voice/call-conversation";
import {
  confirmationWords,
  leastSpeechMs,
  type SpeechScheduler,
} from "@/lib/voice/scheduler";
import {
  ASK_AGAIN_LINE,
  LEFT_FOR_LATER_LINE,
  LEFT_ON_SCREEN_LINE,
  NOT_CAUGHT_LINE,
  NOT_SENT_GONE_LINE,
  NOT_SENT_LINE,
  SKIPPED_LINE,
  answerCard,
  cardChoices,
  cardReading,
  choiceOf,
  choiceWords,
  decideCard,
  holdingCards,
  interviewCardKey,
  lineText,
  needsReadBack,
  onScreenLine,
  openCards,
  readBackLine,
  routedCard,
  routedReadBack,
  sentLine,
  skipCard,
  type AnsweringOutcome,
  type ApprovalCard,
  type CardChoice,
  type CardLine,
  type HoldingCard,
  type QuestionCard,
  type SpokenCard,
} from "@/lib/voice/spoken-card";
import { canBeHeardWhole } from "@/lib/voice/spoken-length";
import { spokenInteger } from "@/lib/voice/spoken-numbers";
import {
  askedForWaitingCards,
  askedToHear,
  yesOrNo,
} from "@/lib/voice/yes-or-no";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";

/** One thing the person said on the call, closed by the voice's acknowledgement. */
export interface CallUtterance {
  readonly said: string;
  /** The transcript it was cut from, whose first character stands at `from`. */
  readonly transcript: string;
  /** An input position: how much the person had said on the call before it. */
  readonly from: number;
}

export interface CallCardsDeps {
  readonly speech: () => SpeechScheduler;
  readonly calledName: () => string;
  /** Tracy answers requests to hear what's waiting across tasks. */
  readonly isAssistantChat: boolean;
  /** How much the person has said on the call so far, as an input position. */
  readonly inputHeard: () => number;
  /** Whether the chat takes words now; it does not while it is away. */
  readonly takesWords: () => boolean;
  /** What the words mean for the card; `null` when no answer came. */
  readonly route: (
    request: VoiceAnswerRequest,
  ) => Promise<VoiceAnswerOutcome | null>;
  /**
   * Whether the person waits for what their words mean for the card. Words that
   * could not be taken for it are held by the time that is over.
   */
  readonly onRouting: (routing: boolean) => void;
  /** Words that are not for a card go to the bot, in the order they were said. */
  readonly toBot: (said: string) => void;
  /** Whether a card taken up on the call can interrupt its reply hold line. */
  readonly onCardOpen: (open: boolean) => void;
  /** The card being read or answered was settled on screen, or by someone else. */
  readonly onSettledElsewhere: () => void;
}

/**
 * One call's side of its chat's cards. Cards already open stay held, even
 * if they disappear and return, unless they block words meant for the bot.
 * The person can ask to hear them in a task
 * chat, and Tracy handles those requests in her own chat. New cards are
 * read when they arrive. A settlement on screen ends the card without a word.
 */
export interface CallCards {
  /** Reads the cards of `store` from now on, in place of any before it. */
  readonly attach: (store: ChatStore) => void;
  /**
   * The first live session holds the cards already open. A replacement voice
   * session asks again for the card being answered.
   */
  readonly begin: () => void;
  /** The person's words so far now hold more, and the session's clock puts their start there. */
  readonly noteInput: (beganAt: number | null) => void;
  /** The voice said more, and had said it by then. */
  readonly noteOutput: (endedAt: number | null) => void;
  /**
   * Takes what the person said: for the card being answered, or for the bot.
   * While the chat is away it is held, to be taken for what the chat then shows.
   */
  readonly hear: (utterance: CallUtterance) => void;
  /** Whether words are held that nothing has been made of. */
  readonly holdsWords: () => boolean;
  /** Takes the words held, if the chat is back. */
  readonly resume: () => void;
  /** Removes words still waiting on a card so an ending call can keep them. */
  readonly takeBlockedWords: () => ReadonlyArray<string>;
  /**
   * The call takes no more answers. Returns what the person said and nothing
   * has been made of yet, oldest first: it is still theirs to be sent.
   */
  readonly close: () => ReadonlyArray<string>;
  /** How many yeses were read back though they came after the read-back they are to. */
  readonly fencedYeses: () => number;
}

/**
 * How late, at most, its session's clock puts a word the person says; the
 * voice's own words stand on it where they are heard. The probe measured 1.30
 * to 1.85 s for the middle four in five. It is above them all, so that an
 * answer given right after a reading may be read back, and one begun over the
 * reading is never taken as after it.
 */
const INPUT_STAMPED_LATE_MS = 2_000;

type ChatStore = Pick<StoreApi<ChatSessionState>, "getState" | "subscribe">;

/**
 * Something the voice was heard to say whole, its sound over. Only words the
 * person began after that can settle anything by what they heard.
 */
interface Heard {
  readonly speechId: string;
  /** Where the person had got to by then, as an input position. */
  readonly heardAt: number;
  /** The same, but past the words since whose time may put them before its end. */
  at: number;
  /**
   * When it had said all but its closing, on its session's clock: whoever
   * answers over "Is that right?" has heard what they answer. No earlier than
   * the time on any of its words, which are not heard before that.
   */
  readonly endedAt: number;
}

/**
 * How words stand to what they answer: begun after it was heard whole, which
 * they must be to settle anything, or `fenced`, which came after but by their
 * time may have begun before.
 */
type Standing = "after" | "fenced" | "before";

/** What was read back, and the hearing of it that a yes can be to. */
interface Candidate {
  readonly choice: CardChoice;
  readonly words: string;
  /** The yeses that were not to it as it was heard, and so settled nothing. */
  readonly lostYeses: number;
  heard: Heard | null;
}

/** After this many, the card is left on screen instead of read back again. */
const LOST_YESES_MAX = 3;

/** An answer on its way to the host. */
interface SentAnswer {
  readonly clientActionId: string;
  /** The session it went out on, the only one with a record of it. */
  readonly store: ChatStore;
  /** What the voice says once the host has taken it. */
  readonly line: string | null;
}

/** The card being read or answered. */
interface ActiveCard<Card extends SpokenCard> {
  readonly card: Card;
  /** Where the person had got to when it was taken up: words before are not to it. */
  readonly from: number;
  /** What the voice has been given to say of it, until that is over. */
  speechId: string | null;
  /** That is what asks for the answer, not a line about the card. */
  isAsking: boolean;
  fieldIndex: number;
  readonly values: ChatRequestFieldValue[];
  /** The answers taken without a read-back, which the voice names once sent. */
  readonly unread: string[];
  /** Whether this field's reading was heard whole once, so its choices do alone. */
  wasRead: boolean;
  /** The hearing of what this field was last asked with; `null` until then. */
  heard: Heard | null;
  /**
   * What is being confirmed, one to each read-back: the end of a read-back that
   * no longer counts, or that another took the place of, changes nothing.
   */
  candidate: Candidate | null;
  /** The voice has asked again once since it last understood. */
  askedAgain: boolean;
  sent: SentAnswer | null;
}

/** The chat as it stands at one look. */
interface ChatNow {
  readonly store: ChatStore;
  readonly state: ChatSessionState;
  readonly open: ReadonlyArray<SpokenCard>;
}

type AnyActive = ActiveCard<SpokenCard>;
/** An active card whose answer can be spoken. */
type Answerable = ActiveCard<QuestionCard | ApprovalCard>;

function isAnswerable(active: AnyActive): active is Answerable {
  return active.card.kind !== "onScreen";
}

/** Whether what asks for the answer is still to be said, or to be heard whole. */
function isBeingAsked({ speechId, isAsking }: AnyActive): boolean {
  return speechId !== null && isAsking;
}

function activeOf<Card extends SpokenCard>(
  card: Card,
  from: number,
): ActiveCard<Card> {
  return {
    card,
    from,
    speechId: null,
    isAsking: false,
    fieldIndex: 0,
    values: [],
    unread: [],
    wasRead: false,
    heard: null,
    candidate: null,
    askedAgain: false,
    sent: null,
  };
}

function waitingLead(count: number): string {
  if (count === 1) return "One thing is waiting.";
  const words = countWords(count);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} things are waiting.`;
}

function countWords(count: number): string {
  return count < 100 ? spokenInteger(count)[0] : String(count);
}

export function createCallCards(deps: CallCardsDeps): CallCards {
  let store: ChatStore | null = null;
  let unsubscribe = (): void => undefined;
  let phase: "dialling" | "live" | "over" = "dialling";
  let active: AnyActive | null = null;
  /** The first look's cards that are open now and still waiting to be asked for. */
  let heldCards: ReadonlyArray<SpokenCard> | null = null;
  const heldKeys = new Set<string>();
  /** The cards not read yet, in the order they were raised. */
  let waiting: ReadonlyArray<SpokenCard> = [];
  /** Cards already taken up, unless the caller asks for a blocker again. */
  const taken = new Set<string>();
  /** Cards the call left open after taking them up. */
  const leftOpen = new Set<string>();
  let cardOpen = false;
  let blockedWords: string[] = [];
  let blockers = new Set<string>();
  let blockerLeadDue = false;
  let speechSerial = 0;
  /** What the person said and nothing has been made of yet, oldest first. */
  let unheard: ReadonlyArray<CallUtterance> = [];
  /** The one of them the route has, if any. */
  let routing: CallUtterance | null = null;
  /**
   * The one it had when its card went, until it answers: that can only still
   * be for the bot, and what was said after it waits, to reach the bot after it.
   */
  let outlived: CallUtterance | null = null;
  /** A store action is being called, and its write is looked at after it. */
  let sending = false;
  /**
   * The latest time on the voice's words since it was last given something to
   * say of a card, on its session's clock. Of words with no time on them,
   * nothing is known to be after.
   */
  let outputEndedAt = Infinity;
  /** How far that clock is ahead of this one, at the least, by those words. */
  let clockAhead = -Infinity;
  let fencedYeses = 0;
  const forgetOutput = (): void => {
    outputEndedAt = Infinity;
    clockAhead = -Infinity;
  };

  // ---- Speech ----------------------------------------------------------- //
  /**
   * Says `text` of the active card, in place of whatever it was saying. With a
   * `closing`, it counts as heard only once it was heard whole.
   */
  const speak = (
    held: AnyActive,
    text: string,
    closing: string | null,
    over: {
      readonly onHeard: (heard: Heard) => void;
      readonly onGivenUp: () => void;
    },
  ): void => {
    hush(held);
    forgetOutput();
    speechSerial += 1;
    const id = `card:${speechSerial}`;
    held.speechId = id;
    held.isAsking = closing !== null;
    const isOver = (): boolean => {
      if (held.speechId !== id) return false;
      held.speechId = null;
      return true;
    };
    deps.speech().enqueue({
      id,
      priority: "ask",
      text,
      delegationId: null,
      retry: true,
      confirmWords: confirmationWords({
        botTitle: null,
        threadTitle: null,
        text,
      }),
      closing,
      onDelivered: (soundEndedAt) => {
        if (!isOver()) return;
        const closingAt =
          soundEndedAt === null
            ? Infinity
            : soundEndedAt + clockAhead - leastSpeechMs(closing ?? "");
        const heardAt = deps.inputHeard();
        over.onHeard({
          speechId: id,
          heardAt,
          at: heardAt,
          endedAt: Math.max(outputEndedAt, closingAt),
        });
      },
      onGivenUp: () => {
        if (isOver()) over.onGivenUp();
      },
    });
  };

  const hush = (held: AnyActive): void => {
    if (held.speechId === null) return;
    const id = held.speechId;
    held.speechId = null;
    deps.speech().withdraw(id);
  };

  /** A line about the active card that asks nothing. */
  const tell = (held: AnyActive, text: string): void => {
    speak(held, text, null, {
      onHeard: () => undefined,
      onGivenUp: () => undefined,
    });
  };

  /** A line the card it is about does not take back when it closes. */
  const tellAfter = (held: AnyActive, text: string): void => {
    tell(held, text);
    held.speechId = null;
  };

  const blockerScreenLine = (): CardLine => ({
    text: `Something here needs your answer on screen. ${deps.calledName()} can't hear you`,
    closing: "until then.",
  });

  /**
   * The voice was not heard to say it whole, or never can be, and says where the
   * card is. After an answer it says first that nothing was sent: the person may
   * have heard only an "Okay" where the read-back was due.
   */
  const leaveUnsaid = (held: Answerable): void => {
    const blocks = blockers.has(held.card.key);
    const line = blocks ? blockerScreenLine() : onScreenLine(held.card);
    tellAfter(
      held,
      held.candidate === null ? lineText(line, "") : NOT_SENT_LINE,
    );
    release(held);
  };

  /**
   * Puts a question to the person, which only counts once it is heard whole. One
   * that never can be is not said at all.
   */
  const ask = (
    held: Answerable,
    line: CardLine,
    lead: string,
    onHeard: (heard: Heard) => void,
  ): void => {
    const text = lineText(line, lead);
    if (!canBeHeardWhole(text)) {
      leaveUnsaid(held);
      return;
    }
    speak(held, text, line.closing, {
      onHeard,
      onGivenUp: () => leaveUnsaid(held),
    });
  };

  /** Asks for the field's answer. Only words after this asking are to it. */
  const askField = (held: Answerable, line: CardLine, lead: string): void => {
    held.candidate = null;
    held.heard = null;
    ask(held, line, lead, (heard) => {
      held.heard = heard;
      held.wasRead = true;
    });
  };

  const read = (held: Answerable, lead: string): void =>
    askField(held, cardReading(held.card, held.fieldIndex), lead);

  /** Asks for the answer again: the choices alone, once the whole was heard. */
  const askAnew = (held: Answerable, lead: string): void => {
    const lineOf = held.wasRead ? cardChoices : cardReading;
    askField(held, lineOf(held.card, held.fieldIndex), lead);
  };

  /**
   * The voice session is another one. What it hears is to nothing the one
   * before it read, not even words begun back then, whose start it can have
   * lost: so what asks for the answer is said again, whole.
   */
  const askOnNewSession = (held: AnyActive): void => {
    if (!isAnswerable(held) || held.sent !== null) return;
    held.wasRead = false;
    if (isBeingAsked(held)) return;
    if (held.candidate === null) askAnew(held, "");
    else readBack(held, held.candidate, "");
  };

  /** Reads a choice back. Only a yes after this reading of it settles it. */
  const readBack = (
    held: Answerable,
    { choice, words, lostYeses }: Omit<Candidate, "heard">,
    lead: string,
  ): void => {
    const candidate: Candidate = { choice, words, lostYeses, heard: null };
    held.candidate = candidate;
    ask(held, readBackLine(choice, held.fieldIndex), lead, (heard) => {
      candidate.heard = heard;
    });
  };

  /**
   * The hearing of the read-back, while it is the last thing the voice was
   * given to say: a yes after anything else can be to that.
   */
  const heardLast = ({ heard }: Candidate): Heard | null =>
    heard !== null && deps.speech().lastAppended() === heard.speechId
      ? heard
      : null;

  /** What the active card has been heard to say, that words can be to. */
  const hearings = (): ReadonlyArray<Heard> =>
    [active?.heard ?? null, active?.candidate?.heard ?? null].filter(
      (heard) => heard !== null,
    );

  // ---- Which card ------------------------------------------------------- //
  /** The call is done with the card, settled or not: the next one is read. */
  const release = (held: AnyActive): void => {
    if (active !== held) return;
    leftOpen.add(held.card.key);
    hush(held);
    leave();
    look();
  };

  /**
   * No card is being answered any more. Whoever waits to hear what their words
   * meant for one waits no longer: they settle nothing now, and the next card
   * is read at once.
   */
  const leave = (): void => {
    active = null;
    if (routing === null) return;
    outlived = routing;
    routing = null;
    deps.onRouting(false);
  };

  const takeUp = (card: SpokenCard, lead: string): void => {
    taken.add(card.key);
    heldCards = heldCards?.filter(({ key }) => key !== card.key) ?? null;
    const from = deps.inputHeard();
    if (card.kind === "onScreen") {
      const held = activeOf(card, from);
      active = held;
      const blocks = blockers.has(card.key);
      const line = blocks ? blockerScreenLine() : card.line;
      speak(held, lineText(line, lead), line.closing, {
        onHeard: () => release(held),
        onGivenUp: () => release(held),
      });
      return;
    }
    const held = activeOf(card, from);
    active = held;
    read(held, lead);
  };

  const reportCards = (open: boolean): void => {
    const now = open && !(active === null && heldCards?.length);
    if (now === cardOpen) return;
    cardOpen = now;
    deps.onCardOpen(now);
  };

  const rememberHeld = (
    state: ChatSessionState,
    open: ReadonlyArray<SpokenCard>,
  ): void => {
    for (const { key } of open) heldKeys.add(key);
    for (const { blockId } of state.pendingInterviews) {
      heldKeys.add(interviewCardKey(blockId));
    }
    for (const { key } of holdingCards(state, blockers)) heldKeys.add(key);
  };

  const flushBlockedWords = (): void => {
    if (phase !== "live" || blockers.size > 0 || !deps.takesWords()) return;
    const words = blockedWords;
    blockedWords = [];
    blockerLeadDue = false;
    for (const said of words) deps.toBot(said);
  };

  const refreshBlockers = (
    state: ChatSessionState,
  ): ReadonlyArray<HoldingCard> => {
    if (blockedWords.length === 0) return [];
    const pending = holdingCards(state, blockers);
    blockers = new Set(pending.map(({ key }) => key));
    if (pending.length === 0) queueMicrotask(flushBlockedWords);
    return pending;
  };

  const blockerLead = (count: number): string => {
    const name = deps.calledName();
    return count === 1
      ? `${name} can't hear you until this is answered.`
      : `${name} can't hear you until ${countWords(count)} things are answered.`;
  };

  const canRetake = (key: string): boolean =>
    heldKeys.has(key) || leftOpen.has(key);

  /** Offer a card again only when the caller speaks, never just on a refresh. */
  const reopenBlockers = (pending: ReadonlyArray<HoldingCard>): void => {
    for (const { key } of pending) {
      if (key !== active?.card.key && canRetake(key)) taken.delete(key);
    }
  };

  const takeBlocker = (
    pending: ReadonlyArray<HoldingCard>,
    open: ReadonlyMap<string, SpokenCard>,
  ): boolean => {
    const held = pending.filter(({ key }) => canRetake(key));
    const first = held.find(({ key }) => !taken.has(key));
    if (first === undefined || first.answering) return false;
    const card =
      open.get(first.key) ??
      ({
        kind: "onScreen",
        key: first.key,
        line: blockerScreenLine(),
      } satisfies SpokenCard);
    const lead =
      blockerLeadDue && card.kind !== "onScreen"
        ? blockerLead(held.length)
        : "";
    blockerLeadDue = false;
    waiting = waiting.filter(({ key }) => key !== first.key);
    takeUp(card, lead);
    return true;
  };

  const look = (): void => {
    const from = store;
    if (from === null || phase !== "live" || sending) return;
    const state = from.getState();
    // A held reconnect briefly hides requests without changing their epoch.
    if (state.connectionStatus !== "open" || !showsNow(state)) return;
    const open = openCards(state);
    const pending = refreshBlockers(state);
    if (active !== null) followActive(active, { store: from, state, open });
    if (heldCards === null) rememberHeld(state, open);
    const byKey = new Map(open.map((card) => [card.key, card]));
    const stillOpen = (key: string): ReadonlyArray<SpokenCard> => {
      const card = byKey.get(key);
      return card === undefined ? [] : [card];
    };
    const queued = new Set(waiting.map(({ key }) => key));
    heldCards = open.filter(
      ({ key }) => heldKeys.has(key) && !queued.has(key) && !taken.has(key),
    );
    waiting = [
      ...waiting.flatMap(({ key }) => stillOpen(key)),
      ...open.filter(
        ({ key }) => !heldKeys.has(key) && !queued.has(key) && !taken.has(key),
      ),
    ];
    if (active === null && !takeBlocker(pending, byKey) && waiting.length > 0) {
      const [next, ...rest] = waiting;
      waiting = rest;
      takeUp(next, "");
    }
    reportCards(open.length > 0 || active !== null);
  };

  const followActive = (held: AnyActive, chat: ChatNow): void => {
    if (held.sent !== null) {
      followSent(held, held.sent, chat);
      return;
    }
    // An on-screen notice can stand for a published gate whose card is not
    // available to the voice, for example while its interview row hydrates.
    if (held.card.kind === "onScreen" && blockers.has(held.card.key)) return;
    const now = chat.open.find(({ key }) => key === held.card.key);
    if (now === undefined) {
      if (held.speechId !== null) deps.speech().cutShort(held.speechId);
      held.speechId = null;
      deps.onSettledElsewhere();
      leave();
    } else if (JSON.stringify(now) !== JSON.stringify(held.card)) {
      // It no longer says what the person heard: nothing said so far is an
      // answer to it.
      hush(held);
      leave();
      takeUp(now, "");
    }
  };

  /** Whether the host took the answer. Another session only shows whether the card is gone. */
  const followSent = (
    held: AnyActive,
    sent: SentAnswer,
    { store: from, state, open }: ChatNow,
  ): void => {
    const { clientActionId, line } = sent;
    const isOwnSession = sent.store === from;
    if (isOwnSession && Object.hasOwn(state.pendingActions, clientActionId)) {
      return;
    }
    const isOpen = open.some(({ key }) => key === held.card.key);
    const took = isOwnSession
      ? Object.hasOwn(state.acceptedActions, clientActionId)
      : !isOpen;
    if (!took) {
      leftOpen.add(held.card.key);
      tellAfter(held, isOpen ? NOT_SENT_LINE : NOT_SENT_GONE_LINE);
    } else if (line !== null) tellAfter(held, line);
    active = null;
  };

  // ---- What the person said --------------------------------------------- //
  const pump = (): void => {
    while (
      routing === null &&
      outlived === null &&
      unheard.length > 0 &&
      deps.takesWords()
    ) {
      const [next, ...rest] = unheard;
      unheard = rest;
      take(next);
    }
  };

  const currentChat = (): ChatSessionState | null => {
    const state = store?.getState();
    return state?.connectionStatus === "open" && showsNow(state) ? state : null;
  };

  /**
   * Words that are not for a card go to the bot. A yes later on can be to what
   * the bot makes of them, so no read-back given before them counts any more,
   * nor one that is still being said.
   */
  const toBot = (said: string): void => {
    if (active !== null && active.candidate !== null) {
      active.candidate = { ...active.candidate, heard: null };
    }
    const state = currentChat();
    const pending = state === null ? [] : holdingCards(state, blockers);
    const alreadyKept = blockedWords.length > 0;
    if (!alreadyKept && !pending.some(({ key }) => canRetake(key))) {
      deps.toBot(said);
      return;
    }
    if (state !== null && (!alreadyKept || active === null)) {
      blockers = new Set(pending.map(({ key }) => key));
      blockerLeadDue = true;
      reopenBlockers(pending);
    }
    blockedWords.push(said);
    look();
  };

  const hearBlockers = (state: ChatSessionState): void => {
    reopenBlockers(holdingCards(state, blockers));
    if (active === null) {
      look();
    } else if (isAnswerable(active)) {
      read(active, "");
    } else {
      const { card } = active;
      hush(active);
      takeUp(card, "");
    }
  };

  const takeWaitingRequest = (said: string): boolean => {
    if (deps.isAssistantChat || !askedForWaitingCards(said)) return false;
    const cards = heldCards ?? [];
    const state = currentChat();
    if (state !== null && blockedWords.length > 0) {
      if (active !== null && active.sent !== null) return false;
      heldCards = [];
      waiting = [...cards, ...waiting];
      hearBlockers(state);
      return active !== null;
    }
    if (active !== null) return false;
    if (cards.length === 0) {
      if (state === null) return false;
      const pending = holdingCards(state, blockers);
      reopenBlockers(pending);
      return takeBlocker(
        pending,
        new Map(openCards(state).map((card) => [card.key, card])),
      );
    }
    const [next, ...rest] = cards;
    heldCards = [];
    waiting = [...rest, ...waiting];
    takeUp(next, waitingLead(cards.length));
    reportCards(true);
    return true;
  };

  const take = (utterance: CallUtterance): void => {
    if (takeWaitingRequest(utterance.said)) return;
    const held = active;
    if (
      held === null ||
      !isAnswerable(held) ||
      held.sent !== null ||
      beganBefore(utterance, held.from) ||
      utterance.said.length > VOICE_ANSWER_LIMITS.said
    ) {
      toBot(utterance.said);
      return;
    }
    const wanted = askedToHear(utterance.said);
    if (wanted !== null) {
      if (wanted === "last") sayAgain(held);
      else read(held, "");
      return;
    }
    const { candidate } = held;
    if (candidate === null) {
      const card = routedCard(held.card, held.fieldIndex);
      route(held, utterance, card, standingOf(utterance, held.heard));
      return;
    }
    const standing = standingOf(utterance, heardLast(candidate));
    const reply = standing === "after" ? yesOrNo(utterance.said) : null;
    if (reply === null) {
      route(held, utterance, routedReadBack(candidate.words), standing);
    } else {
      confirm(held, candidate, reply === "yes", standing);
    }
  };

  const route = (
    held: Answerable,
    utterance: CallUtterance,
    card: VoiceAnswerCard,
    standing: Standing,
  ): void => {
    routing = utterance;
    deps.onRouting(true);
    void deps.route({ card, said: utterance.said }).then((outcome) => {
      if (routing === utterance) {
        routing = null;
        if (deps.takesWords()) {
          deps.onRouting(false);
          apply(held, utterance.said, outcome, standing);
        } else {
          // The chat went away meanwhile: they are taken for what it shows
          // once it is back.
          unheard = [utterance, ...unheard];
          deps.onRouting(false);
        }
        pump();
      } else if (outlived === utterance) {
        outlived = null;
        // Words can wait behind it for a chat that went away meanwhile.
        deps.onRouting(false);
        if (outcome === null || outcome.outcome === "other") {
          toBot(utterance.said);
        }
        pump();
      }
    });
  };

  const apply = (
    held: Answerable,
    said: string,
    outcome: VoiceAnswerOutcome | null,
    standing: Standing,
  ): void => {
    if (outcome === null) {
      // Said in place of a reading that is not over yet, the line would be all
      // the person hears of it.
      if (!isBeingAsked(held)) tell(held, NOT_CAUGHT_LINE);
      else if (held.candidate === null) askAnew(held, ASK_AGAIN_LINE);
      else readBack(held, held.candidate, ASK_AGAIN_LINE);
      return;
    }
    switch (outcome.outcome) {
      case "other":
        toBot(said);
        return;
      case "repeat":
        sayAgain(held);
        return;
      case "skip":
        // To a read-back they are to that alone, and it may be all the person
        // has heard of the card.
        if (
          standing === "after" &&
          (held.wasRead || held.candidate?.choice.kind === "skip")
        ) {
          skip(held);
        } else offer(held, { kind: "skip", card: held.card });
        return;
      case "unclear":
        askAgain(held);
        return;
      case "confirm":
        if (held.candidate === null) askAgain(held);
        else confirm(held, held.candidate, outcome.yes, standing);
        return;
      case "answer":
      case "decision":
        choose(held, said, outcome, standing);
        return;
    }
  };

  /** Only a yes to a read-back that was heard whole settles what it said. */
  const confirm = (
    held: Answerable,
    candidate: Candidate,
    yes: boolean,
    standing: Standing,
  ): void => {
    held.askedAgain = false;
    if (!yes) askAnew(held, "");
    else if (standing === "after") settle(held, candidate.choice);
    else {
      const lostYeses = candidate.lostYeses + 1;
      if (standing === "fenced") fencedYeses += 1;
      if (lostYeses < LOST_YESES_MAX) {
        readBack(held, { ...candidate, lostYeses }, "");
      } else leaveUnsaid(held);
    }
  };

  /** Reads back what the words were understood to choose, for a yes to it. */
  const offer = (held: Answerable, choice: CardChoice): void => {
    const words = choiceWords(choice, held.fieldIndex);
    held.askedAgain = false;
    readBack(held, { choice, words, lostYeses: 0 }, "");
  };

  const sayAgain = (held: Answerable): void => {
    if (held.candidate === null) read(held, "");
    else readBack(held, held.candidate, "");
  };

  /** Asks once more; words that still cannot be placed leave the card on screen. */
  const askAgain = (held: Answerable): void => {
    if (held.askedAgain) {
      tellAfter(held, LEFT_ON_SCREEN_LINE);
      release(held);
      return;
    }
    held.askedAgain = true;
    if (held.candidate === null) askAnew(held, ASK_AGAIN_LINE);
    else readBack(held, held.candidate, ASK_AGAIN_LINE);
  };

  const choose = (
    held: Answerable,
    said: string,
    outcome: AnsweringOutcome,
    standing: Standing,
  ): void => {
    const choice =
      held.candidate === null
        ? choiceOf(held.card, held.fieldIndex, said, outcome)
        : null;
    if (choice === null) {
      askAgain(held);
      return;
    }
    if (standing !== "after" || needsReadBack(held.card, outcome)) {
      offer(held, choice);
      return;
    }
    held.unread.push(choiceWords(choice, held.fieldIndex));
    settle(held, choice);
  };

  // ---- Settling --------------------------------------------------------- //
  const settle = (held: Answerable, choice: CardChoice): void => {
    held.candidate = null;
    held.askedAgain = false;
    if (choice.kind === "skip") {
      skip(held);
      return;
    }
    if (choice.kind === "decision") {
      send(held, null, (state) =>
        decideCard(state, choice.card, choice.decision),
      );
      return;
    }
    held.values.push(choice.value);
    if (held.values.length < choice.card.fields.length) {
      held.fieldIndex += 1;
      held.wasRead = false;
      read(held, "");
      return;
    }
    const line =
      held.unread.length === 0 ? null : sentLine(held.unread.join(", "));
    send(held, line, (state) => answerCard(state, choice.card, held.values));
  };

  const skip = (held: Answerable): void => {
    const { card } = held;
    if (card.kind === "question") {
      send(held, SKIPPED_LINE, (state) => skipCard(state, card));
      return;
    }
    const line = blockers.has(card.key)
      ? `${deps.calledName()} will hear what you said once this is answered.`
      : LEFT_FOR_LATER_LINE;
    tellAfter(held, line);
    release(held);
  };

  const send = (
    held: Answerable,
    line: string | null,
    act: (state: ChatSessionState) => string | null,
  ): void => {
    const from = store;
    if (from === null) return;
    hush(held);
    sending = true;
    const clientActionId = act(from.getState());
    sending = false;
    if (clientActionId === null) {
      tellAfter(held, NOT_SENT_LINE);
      release(held);
      return;
    }
    held.sent = { clientActionId, store: from, line };
    // The host's answer can already be in.
    look();
  };

  return {
    attach: (next) => {
      if (phase === "over" || next === store) return;
      unsubscribe();
      store = next;
      unsubscribe = next.subscribe(look);
      look();
    },
    begin: () => {
      // Every session has a clock of its own.
      forgetOutput();
      if (phase === "live" && active !== null) askOnNewSession(active);
      if (phase !== "dialling") return;
      phase = "live";
      look();
    },
    noteInput: (beganAt) => {
      // Words can arrive long after they are said, so only the time on them
      // tells that they are after a reading.
      for (const heard of hearings()) {
        const isAfter =
          beganAt !== null && beganAt - INPUT_STAMPED_LATE_MS >= heard.endedAt;
        if (!isAfter) heard.at = deps.inputHeard();
      }
    },
    noteOutput: (endedAt) => {
      if (endedAt === null) {
        outputEndedAt = Infinity;
        return;
      }
      const isTimed = outputEndedAt !== Infinity;
      outputEndedAt = isTimed ? Math.max(outputEndedAt, endedAt) : endedAt;
      // Words come once they were said, never before.
      clockAhead = Math.max(clockAhead, endedAt - Date.now());
    },
    hear: (utterance) => {
      unheard = [...unheard, utterance];
      pump();
    },
    holdsWords: () => unheard.length > 0,
    resume: pump,
    takeBlockedWords: () => {
      const words = blockedWords;
      blockedWords = [];
      return words;
    },
    close: () => {
      phase = "over";
      unsubscribe();
      if (active !== null) hush(active);
      active = null;
      const left = [
        ...(outlived === null ? [] : [outlived]),
        ...(routing === null ? [] : [routing]),
        ...unheard,
      ];
      if (routing !== null) deps.onRouting(false);
      outlived = null;
      routing = null;
      unheard = [];
      return left.map(({ said }) => said);
    },
    fencedYeses: () => fencedYeses,
  };
}

function standingOf(utterance: CallUtterance, heard: Heard | null): Standing {
  if (heard === null || beganBefore(utterance, heard.heardAt)) return "before";
  return beganBefore(utterance, heard.at) ? "fenced" : "after";
}

/**
 * Whether any of it was said before an input position. It then counts as said
 * before it whole: "I don't think you should", and then "go ahead".
 */
function beganBefore({ transcript, from }: CallUtterance, at: number): boolean {
  return transcript.slice(0, Math.max(0, at - from)).trim().length > 0;
}
