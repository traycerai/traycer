import type { StoreApi } from "zustand";
import {
  VOICE_ANSWER_LIMITS,
  type VoiceAnswerCard,
  type VoiceAnswerOutcome,
  type VoiceAnswerRequest,
} from "@traycer-clients/shared/host-client/voice-sessions";
import type { ChatRequestFieldValue } from "@traycer/protocol/persistence/epic/content-blocks";
import { showsNow } from "@/lib/voice/call-conversation";
import { confirmationWords, type SpeechScheduler } from "@/lib/voice/scheduler";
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
  needsReadBack,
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
  type QuestionCard,
  type SpokenCard,
} from "@/lib/voice/spoken-card";
import { yesOrNo } from "@/lib/voice/yes-or-no";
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
  /** How much the person has said on the call so far, as an input position. */
  readonly inputHeard: () => number;
  /** What the words mean for the card; `null` when no answer came. */
  readonly route: (
    request: VoiceAnswerRequest,
  ) => Promise<VoiceAnswerOutcome | null>;
  /** Words that are not for a card go to the bot, in the order they were said. */
  readonly toBot: (said: string) => void;
  /** Whether the bot has a card open that waits on the person. */
  readonly onCardOpen: (open: boolean) => void;
}

/**
 * One call's side of the cards its chat raises: each is read aloud, one at a
 * time, and what the person says next is held to it. The card on screen is
 * the same one, and settling it there ends it here without a word.
 */
export interface CallCards {
  /** Reads the cards of `store` from now on, in place of any before it. */
  readonly attach: (store: ChatStore) => void;
  /** The call is live: a card already open is read now. */
  readonly begin: () => void;
  /** Takes what the person said: for the card being answered, or for the bot. */
  readonly hear: (utterance: CallUtterance) => void;
  /**
   * The call takes no more answers. Returns what the person said and nothing
   * has been made of yet, oldest first: it is still theirs to be sent.
   */
  readonly close: () => ReadonlyArray<string>;
}

type ChatStore = Pick<StoreApi<ChatSessionState>, "getState" | "subscribe">;

/** What was read back, and the hearing of it that a yes can be to. */
interface Candidate {
  readonly choice: CardChoice;
  readonly words: string;
  heard: HeardReadBack | null;
}

/** A read-back heard to its end. */
interface HeardReadBack {
  readonly speechId: string;
  /** Where the person had got to then, as an input position. */
  readonly at: number;
}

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
  /** What the voice has been given to say of it, until that is over. */
  speechId: string | null;
  fieldIndex: number;
  readonly values: ChatRequestFieldValue[];
  /** The answers taken without a read-back, which the voice names once sent. */
  readonly unread: string[];
  /** Where the person had got to when this field was read out; `null` until then. */
  readAt: number | null;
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

function activeOf<Card extends SpokenCard>(card: Card): ActiveCard<Card> {
  return {
    card,
    speechId: null,
    fieldIndex: 0,
    values: [],
    unread: [],
    readAt: null,
    candidate: null,
    askedAgain: false,
    sent: null,
  };
}

export function createCallCards(deps: CallCardsDeps): CallCards {
  let store: ChatStore | null = null;
  let unsubscribe = (): void => undefined;
  let phase: "dialling" | "live" | "over" = "dialling";
  let active: AnyActive | null = null;
  /** The cards not read yet, in the order they were raised. */
  let waiting: ReadonlyArray<SpokenCard> = [];
  /** Every card the call has taken up, so that none is read twice. */
  const taken = new Set<string>();
  let anyOpen = false;
  let speechSerial = 0;
  /** What the person said and nothing has been made of yet, oldest first. */
  let unheard: ReadonlyArray<CallUtterance> = [];
  /** The one of them the route has, if any. */
  let routing: CallUtterance | null = null;
  /** A store action is being called, and its write is looked at after it. */
  let sending = false;

  // ---- Speech ----------------------------------------------------------- //
  /** Says `text` of the active card, in place of whatever it was saying. */
  const speak = (
    held: AnyActive,
    text: string,
    ending: { readonly words: string; readonly onSaid: () => void } | null,
    over: {
      readonly onHeard: (speechId: string) => void;
      readonly onGivenUp: () => void;
    },
  ): void => {
    hush(held);
    speechSerial += 1;
    const id = `card:${speechSerial}`;
    held.speechId = id;
    const whileSaying = (then: () => void) => (): void => {
      if (held.speechId === id) then();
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
      ending:
        ending === null
          ? null
          : { words: ending.words, onSaid: whileSaying(ending.onSaid) },
      onDelivered: whileSaying(() => {
        held.speechId = null;
        over.onHeard(id);
      }),
      onGivenUp: whileSaying(() => {
        held.speechId = null;
        over.onGivenUp();
      }),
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

  /** Asks the active card's question; a voice that cannot say it lets go of the card. */
  const ask = (held: Answerable, line: CardLine, lead: string): void => {
    const text = [lead, line.text, line.closing]
      .filter((part) => part.length > 0)
      .join(" ");
    speak(
      held,
      text,
      {
        words: line.closing,
        onSaid: () => {
          held.readAt ??= deps.inputHeard();
        },
      },
      { onHeard: () => undefined, onGivenUp: () => release(held) },
    );
  };

  const read = (held: Answerable): void => {
    held.candidate = null;
    ask(held, cardReading(held.card, held.fieldIndex), "");
  };

  const askChoices = (held: Answerable, lead: string): void => {
    held.candidate = null;
    ask(held, cardChoices(held.card, held.fieldIndex), lead);
  };

  /**
   * Reads the candidate back. A yes to it counts from the moment it was
   * heard to its end, so each read-back starts that over.
   */
  const readBack = (
    held: Answerable,
    candidate: Candidate,
    lead: string,
  ): void => {
    candidate.heard = null;
    held.candidate = candidate;
    const { text, closing } = readBackLine(candidate.words);
    speak(
      held,
      [lead, text, closing].filter((part) => part.length > 0).join(" "),
      { words: closing, onSaid: () => undefined },
      {
        onHeard: (speechId) => {
          candidate.heard = { speechId, at: deps.inputHeard() };
        },
        onGivenUp: () => release(held),
      },
    );
  };

  /**
   * The input position from which words are to the read-back; `null` when it
   * is not the last thing the voice was given to say, since a yes can then be
   * to something else.
   */
  const answerableFrom = ({ heard }: Candidate): number | null =>
    heard !== null && deps.speech().lastAppended() === heard.speechId
      ? heard.at
      : null;

  // ---- Which card ------------------------------------------------------- //
  /** The call is done with the card, settled or not: the next one is read. */
  const release = (held: AnyActive): void => {
    if (active !== held) return;
    hush(held);
    active = null;
    look();
  };

  const takeUp = (card: SpokenCard): void => {
    taken.add(card.key);
    if (card.kind === "onScreen") {
      const held = activeOf(card);
      active = held;
      speak(held, card.line, null, {
        onHeard: () => release(held),
        onGivenUp: () => release(held),
      });
      return;
    }
    const held = activeOf(card);
    active = held;
    read(held);
  };

  const look = (): void => {
    const from = store;
    if (from === null || phase !== "live" || sending) return;
    const state = from.getState();
    // What an earlier connection showed is not what the chat holds now.
    if (!showsNow(state)) return;
    const open = openCards(state);
    if (active !== null) followActive(active, { store: from, state, open });
    const known = new Set(waiting.map(({ key }) => key));
    waiting = [
      ...waiting.flatMap(({ key }) => open.filter((card) => card.key === key)),
      ...open.filter(({ key }) => !known.has(key) && !taken.has(key)),
    ];
    if (active === null && waiting.length > 0) {
      const [next, ...rest] = waiting;
      waiting = rest;
      takeUp(next);
    }
    const nowOpen = open.length > 0;
    if (nowOpen !== anyOpen) {
      anyOpen = nowOpen;
      deps.onCardOpen(nowOpen);
    }
  };

  const followActive = (held: AnyActive, chat: ChatNow): void => {
    if (held.sent !== null) {
      followSent(held, held.sent, chat);
      return;
    }
    const now = chat.open.find(({ key }) => key === held.card.key);
    if (now === undefined) {
      hush(held);
      active = null;
    } else if (JSON.stringify(now) !== JSON.stringify(held.card)) {
      // It no longer says what the person heard: nothing said so far is an
      // answer to it.
      hush(held);
      takeUp(now);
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
    if (!took) tellAfter(held, isOpen ? NOT_SENT_LINE : NOT_SENT_GONE_LINE);
    else if (line !== null) tellAfter(held, line);
    active = null;
  };

  // ---- What the person said --------------------------------------------- //
  const pump = (): void => {
    while (routing === null && unheard.length > 0) {
      const [next, ...rest] = unheard;
      unheard = rest;
      take(next);
    }
  };

  const take = (utterance: CallUtterance): void => {
    const held = active;
    if (
      held === null ||
      !isAnswerable(held) ||
      held.sent !== null ||
      held.readAt === null ||
      saidFrom(utterance, held.readAt).length === 0 ||
      utterance.said.length > VOICE_ANSWER_LIMITS.said
    ) {
      deps.toBot(utterance.said);
      return;
    }
    const { candidate } = held;
    if (candidate === null) {
      route(held, utterance, routedCard(held.card, held.fieldIndex), false);
      return;
    }
    if (yesOrNo(utterance.said) === "no") {
      held.askedAgain = false;
      askChoices(held, "");
      return;
    }
    const from = answerableFrom(candidate);
    if (from !== null && yesOrNo(saidFrom(utterance, from)) === "yes") {
      settleCandidate(held, candidate);
    } else if (yesOrNo(utterance.said) === "yes") {
      // Not a yes to the whole of it, heard last: it is asked for again.
      readBack(held, candidate, "");
    } else {
      route(
        held,
        utterance,
        routedReadBack(candidate.words),
        from !== null && saidTo(utterance, from).length === 0,
      );
    }
  };

  /** `canConfirm`: a yes in these words is to the read-back, heard whole. */
  const route = (
    held: Answerable,
    utterance: CallUtterance,
    card: VoiceAnswerCard,
    canConfirm: boolean,
  ): void => {
    routing = utterance;
    void deps.route({ card, said: utterance.said }).then((outcome) => {
      if (routing !== utterance) return;
      routing = null;
      if (active === held) {
        apply(held, utterance, outcome, canConfirm);
      } else if (outcome === null || outcome.outcome === "other") {
        deps.toBot(utterance.said);
      }
      pump();
    });
  };

  const apply = (
    held: Answerable,
    utterance: CallUtterance,
    outcome: VoiceAnswerOutcome | null,
    canConfirm: boolean,
  ): void => {
    if (outcome === null) {
      tell(held, NOT_CAUGHT_LINE);
      return;
    }
    switch (outcome.outcome) {
      case "other":
        // A yes later on can be to what the bot makes of these words.
        if (held.candidate !== null) held.candidate.heard = null;
        deps.toBot(utterance.said);
        return;
      case "repeat":
        if (held.candidate === null) read(held);
        else readBack(held, held.candidate, "");
        return;
      case "skip":
        skip(held);
        return;
      case "unclear":
        askAgain(held);
        return;
      case "confirm":
        if (held.candidate === null) askAgain(held);
        else confirm(held, held.candidate, outcome.yes, canConfirm);
        return;
      case "answer":
      case "decision":
        choose(held, outcome);
        return;
    }
  };

  const confirm = (
    held: Answerable,
    candidate: Candidate,
    yes: boolean,
    canConfirm: boolean,
  ): void => {
    held.askedAgain = false;
    if (!yes) askChoices(held, "");
    else if (canConfirm) settleCandidate(held, candidate);
    else readBack(held, candidate, "");
  };

  /** Asks once more; words that still cannot be placed leave the card on screen. */
  const askAgain = (held: Answerable): void => {
    if (held.askedAgain) {
      tellAfter(held, LEFT_ON_SCREEN_LINE);
      release(held);
      return;
    }
    held.askedAgain = true;
    if (held.candidate === null) askChoices(held, ASK_AGAIN_LINE);
    else readBack(held, held.candidate, ASK_AGAIN_LINE);
  };

  const choose = (held: Answerable, outcome: AnsweringOutcome): void => {
    const choice =
      held.candidate === null
        ? choiceOf(held.card, held.fieldIndex, outcome)
        : null;
    if (choice === null) {
      askAgain(held);
      return;
    }
    held.askedAgain = false;
    const words = choiceWords(choice, held.fieldIndex);
    const candidate = { choice, words, heard: null };
    if (needsReadBack(held.card, outcome)) {
      readBack(held, candidate, "");
      return;
    }
    held.unread.push(words);
    settleCandidate(held, candidate);
  };

  // ---- Settling --------------------------------------------------------- //
  const settleCandidate = (held: Answerable, { choice }: Candidate): void => {
    held.candidate = null;
    held.askedAgain = false;
    if (choice.kind === "decision") {
      send(held, null, (state) =>
        decideCard(state, choice.card, choice.decision),
      );
      return;
    }
    held.values.push(choice.value);
    if (held.values.length < choice.card.fields.length) {
      held.fieldIndex += 1;
      held.readAt = null;
      read(held);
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
    tellAfter(held, LEFT_FOR_LATER_LINE);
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
      if (phase !== "dialling") return;
      phase = "live";
      look();
    },
    hear: (utterance) => {
      unheard = [...unheard, utterance];
      pump();
    },
    close: () => {
      phase = "over";
      unsubscribe();
      if (active !== null) hush(active);
      active = null;
      const left = routing === null ? unheard : [routing, ...unheard];
      routing = null;
      unheard = [];
      return left.map(({ said }) => said);
    },
  };
}

/** What was said from an input position on. */
function saidFrom({ transcript, from }: CallUtterance, at: number): string {
  return transcript.slice(Math.max(0, at - from)).trim();
}

/** What was said before it. */
function saidTo({ transcript, from }: CallUtterance, at: number): string {
  return transcript.slice(0, Math.max(0, at - from)).trim();
}
