import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { type Query, useQueryClient } from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { MicrophoneAccessStatus } from "@traycer-clients/shared/platform/runner-host";
import type {
  VoiceAnswerOutcome,
  VoiceAnswerRequest,
  VoiceAvailabilityFetchResult,
} from "@traycer-clients/shared/host-client/voice-sessions";
import {
  autoModeOfferableHere,
  normalizePermissionMode,
} from "@/components/home/data/landing-options";
import { authUserQueryOptions } from "@/hooks/auth/use-auth-user-query";
import { dictationCaptureConstraints } from "@/hooks/composer/dictation-capture-constraints";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useShownPayer } from "@/hooks/traycer-accounts/use-shown-payer";
import { useVoiceAvailabilityQuery } from "@/hooks/voice/use-voice-availability-query";
import {
  useVoiceCallAvailabilityMutation,
  useVoiceCardAnswerMutation,
  useVoiceMicrophoneAccessMutation,
  useVoiceSessionEndMutation,
  useVoiceSessionMintMutation,
  useVoiceShellIndicatorMutation,
  useVoiceShellLiveMutation,
} from "@/hooks/voice/use-voice-session-mutations";
import { voiceQueryKeys } from "@/lib/query-keys";
import type {
  VoiceCallAuthority,
  VoiceCallPrincipalChanged,
} from "@/lib/auth/auth-service";
import { creditBreakdown } from "@/lib/auth/traycer-subscription-content";
import { useAuthService } from "@/lib/host";
import { appLogger, describeLogError } from "@/lib/logger";
import { useFollowedChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { watchAudioLevel, type AudioLevelWatch } from "@/lib/voice/audio-level";
import { createCallAnalytics } from "@/lib/voice/call-analytics";
import {
  CALL_AWAY_LIMIT_MS,
  CALL_HELD_CARDS_LINE,
  CALL_HOLD_DELAY_MS,
  CALL_HOLD_LINE,
  CALL_UNREAD_REPLY_LINE,
  MAX_SHORT_SESSIONS,
  REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS,
  REMINT_BEFORE_EXPIRY_MS,
  REMINT_CONTEXT_USAGE_RATIO,
  NO_OUTPUT_SENTENCE,
  SHORT_SESSION_MS,
  callFailureLine,
  callUnreachableLine,
  hearOutput,
  isCallEndPhrase,
  usableAcknowledgements,
  type OutputSentence,
} from "@/lib/voice/call";
import {
  createCallCards,
  type CallCardPresence,
  type CallCards,
  type CallUtterance,
} from "@/lib/voice/call-cards";
import {
  createCallConversation,
  type CallConversation,
  type CallReply,
  type CallSpeaker,
} from "@/lib/voice/call-conversation";
import {
  callVoiceRequest,
  confirmCallVoice,
  type CallVoicePlan,
} from "@/lib/voice/call-voice";
import { VoiceEngineError, type VoiceEngine } from "@/lib/voice/engine";
import { createBrowserGptLiveEngine } from "@/lib/voice/gpt-live-engine";
import {
  confirmationWords,
  createSpeechScheduler,
  type SpeechItem,
  type SpeechScheduler,
} from "@/lib/voice/scheduler";
import { spokenReply } from "@/lib/voice/spoken-reply";
import {
  createUtteranceBoundary,
  type UtteranceBoundary,
} from "@/lib/voice/utterance-boundary";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { restoreDefaultAudioSession } from "@/lib/audio-session";
import {
  DEFAULT_CALLED_BOT,
  hasOpenWordsTo,
  ownsLastCall,
  useVoiceSessionStore,
  type CallTarget,
  type LandingCallChat,
  type LandingCallSubmission,
  type VoiceEndReason,
  type VoiceRefusal,
} from "@/stores/voice/voice-session-store";

/** What the person on a call can be waiting for. */
type CallWait = "reply" | "chat" | "card";

/**
 * One vendor session attempt: the engine and what the mint said about it.
 * Every engine event and every async stage checks that the attempt is still
 * the controller's and not cancelled before touching anything; an End, a
 * replacement or an unmount cancels it, and its vendor accounting (the
 * close, the end route) finishes on its own afterwards.
 */
interface Attempt {
  readonly engine: VoiceEngine;
  /** The server's id, owned the moment the mint answers. */
  sessionId: string | null;
  expiresAt: number;
  started: boolean;
  /** When the engine reported started; `0` until then. */
  startedAt: number;
  /** What the mint refused with, so a pre-start failure keeps its reason. */
  failure: AttemptFailure | null;
  cancelled: boolean;
  /** The account the call was started under: its mint and end go under it or not at all. */
  readonly authority: VoiceCallAuthority;
  /**
   * What its voice plays through, until its engine has closed. One that was
   * silenced stays so: the next session's voice is heard through its own.
   */
  player: HTMLAudioElement | null;
  /**
   * The acknowledgement lines the mint named that can be used: the voice's
   * own, which close an utterance, or one it is given to say.
   */
  acknowledgements: ReadonlyArray<string>;
  /** The sentence of this engine's output transcript being heard. */
  sentence: OutputSentence;
}

/**
 * Why an attempt failed before it started:
 * - `credits`: the account cannot pay for a session.
 * - `voice-unavailable`: a renewal's voice is no longer offered.
 * - `voice-unconfirmed`: the answer did not confirm the voice asked for.
 * - `session-changed`: the call's account is no longer the one signed in,
 *   whatever the cause; nothing more of the call is sent or used.
 * - `unavailable`: anything else.
 */
type AttemptFailure =
  | "credits"
  | "unavailable"
  | "voice-unavailable"
  | "voice-unconfirmed"
  | "session-changed";

/** Says that `voice` speaks this call in place of the `replaced` one, if any. */
function noteReplacedVoice(replaced: string | null, voice: string): void {
  if (replaced === null) return;
  useVoiceSessionStore
    .getState()
    .setVoiceNotice({ kind: "replaced", chosen: replaced, voice });
}

/** How a live call that loses its session on `failure` ends. */
function endReasonFor(failure: AttemptFailure | null): VoiceEndReason {
  switch (failure) {
    case "credits":
    case "voice-unavailable":
    case "voice-unconfirmed":
    case "session-changed":
      return failure;
    case "unavailable":
    case null:
      return "connection";
  }
}

/** How a first opening that fails on `failure` is refused. */
function refusalFor(failure: AttemptFailure | null): VoiceRefusal {
  switch (failure) {
    case "credits":
    case "voice-unconfirmed":
    case "session-changed":
      return failure;
    case "voice-unavailable":
    case "unavailable":
    case null:
      return "unavailable";
  }
}

function stopPlayer(player: HTMLAudioElement): void {
  player.pause();
  player.srcObject = null;
}

/** The account signed in now; `null` signed out. */
function signedInAccount(): string | null {
  return useAuthStore.getState().contextMetadata?.userId ?? null;
}

/**
 * Why a call that lost its sign-in ends: the switch's own end when another
 * account now holds the window, else a session change.
 */
function signInLossReason(callAccount: string | null): VoiceEndReason {
  const account = signedInAccount();
  return account !== null && account !== callAccount
    ? "account"
    : "session-changed";
}

/**
 * Owns the call for this window: the microphone, the engine behind the seam,
 * the speech scheduler, and the call's side of the chat it is in. Mounted
 * once, app-wide; a message box's Call and call bar reach it through the
 * store's `driver`.
 *
 * A call is in one open chat, a bot's or a thread's. Each thing the person
 * says, closed by the voice's acknowledgement (one of the lines the mint
 * names), is one message sent into it, verbatim, and each reply the bot
 * addresses to the person there is given to the voice to say
 * (`createCallConversation`). A card the chat raises is read aloud, and what
 * the person says while it waits on them is held to it first
 * (`createCallCards`). Nothing else runs here.
 *
 * Ending is a terminal latch, whatever the reason: the microphone stops
 * first, then the vendor's close and the end route, asynchronously; the
 * bot's turn is left running and its reply lands in the chat unspoken.
 * On the desktop, window close and blur keep the call; lock, sleep and quit
 * end it. The phone ends it when the app goes to the background.
 */
export function CallController(): ReactNode {
  const runnerHost = useRunnerHost();
  const { mutateAsync: mintAsync } = useVoiceSessionMintMutation();
  const { mutateAsync: endAsync } = useVoiceSessionEndMutation();
  const { mutateAsync: answerCardAsync } = useVoiceCardAnswerMutation();
  const { mutateAsync: readCallAvailabilityAsync } =
    useVoiceCallAvailabilityMutation();
  const { mutateAsync: shellLiveAsync } = useVoiceShellLiveMutation();
  const { mutateAsync: shellIndicatorAsync } = useVoiceShellIndicatorMutation();
  const { mutateAsync: microphoneAccessAsync } =
    useVoiceMicrophoneAccessMutation();
  const queryClient = useQueryClient();
  const auth = useAuthService();
  // Whether this deployment offers voice, read once per window before Call
  // is drawn; a dormant mint invalidates it, so the answer is read again.
  // The voices a call may ask for are not taken from it: each call reads
  // them again as it starts, under its own account.
  const availability = useVoiceAvailabilityQuery(true);
  const available = availability.data?.available;
  const availabilityReadAt = availability.dataUpdatedAt;
  // Every read counts, also one that says what the last did: a dormant mint
  // has hidden Call in between.
  useEffect(() => {
    if (available === undefined) return;
    useVoiceSessionStore
      .getState()
      .setAvailability(available ? "live" : "dormant");
  }, [available, availabilityReadAt]);

  const phase = useVoiceSessionStore((state) => state.phase);
  const focus = useVoiceSessionStore((state) => state.focus);

  // One scheduler per window, built at the first call and reset at each
  // call's end.
  const attemptRef = useRef<Attempt | null>(null);
  const [analytics] = useState(createCallAnalytics);
  const landingChatRef = useRef<LandingCallChat | null>(null);
  const landingReadyTimerRef = useRef<number | null>(null);
  const speechRef = useRef<SpeechScheduler | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const boundaryRef = useRef<UtteranceBoundary | null>(null);
  const ensureSpeech = useCallback((): SpeechScheduler => {
    const existing = speechRef.current;
    if (existing !== null) return existing;
    const created = createSpeechScheduler({
      append: (text, delegationId) => {
        const attempt = attemptRef.current;
        if (attempt === null || attempt.cancelled || !attempt.started) {
          return null;
        }
        try {
          return attempt.engine.appendCommentary(text, delegationId);
        } catch (error) {
          appLogger.warn("[voice] append failed", {
            error: describeLogError(error),
          });
          return null;
        }
      },
      setAudible: (audible) => {
        const player = attemptRef.current?.player ?? null;
        if (player !== null) player.muted = !audible;
      },
      acknowledgements: () => attemptRef.current?.acknowledgements ?? [],
      owedAcknowledgement: () => {
        const store = useVoiceSessionStore.getState();
        return boundaryRef.current?.isWaiting() !== true &&
          hasOpenWordsTo(store, store.inputHeard)
          ? (attemptRef.current?.acknowledgements.at(0) ?? null)
          : null;
      },
      ...WINDOW_TIMERS,
    });
    created.subscribe((activity) =>
      useVoiceSessionStore.getState().setActivity(activity),
    );
    speechRef.current = created;
    return created;
  }, []);
  useEffect(
    () => () => {
      speechRef.current?.dispose();
      speechRef.current = null;
    },
    [],
  );

  /** A line of the app's own, said once at the next quiet moment. */
  const lineSerialRef = useRef(0);
  const sayLine = useCallback(
    (
      kind: string,
      text: string,
      onSettled: ((delivered: boolean) => void) | null,
    ): string => {
      lineSerialRef.current += 1;
      const id = `${kind}:${lineSerialRef.current}`;
      const speech = ensureSpeech();
      const line: SpeechItem = {
        id,
        priority: "focused",
        text,
        delegationId: null,
        // Late filler is worse than none: the hold line is said once or not.
        retry: kind !== "hold",
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
        closing: null,
        onDelivered: onSettled === null ? null : () => onSettled(true),
        onGivenUp: onSettled === null ? null : () => onSettled(false),
      };
      // What is said of a reply that was not read stands in the reply's place:
      // after the next one it would be about that.
      if (kind === "unread") speech.enqueueFirst(line);
      else speech.enqueue(line);
      return id;
    },
    [ensureSpeech],
  );
  const sayFailure = useCallback((): void => {
    sayLine("failed", callFailureLine(calledName()), null);
  }, [sayLine]);
  const sayReply = useCallback(
    (reply: CallReply): void => {
      const text = spokenReply(reply.text);
      ensureSpeech().enqueue({
        id: `reply:${reply.blockId}`,
        priority: "focused",
        text,
        delegationId: null,
        retry: true,
        confirmWords: confirmationWords({
          botTitle: null,
          threadTitle: null,
          text,
        }),
        closing: null,
        onDelivered: null,
        // A reply the person has not heard is never passed over in silence.
        onGivenUp: (heard) => {
          if (!heard) sayLine("unread", CALL_UNREAD_REPLY_LINE, null);
        },
      });
    },
    [ensureSpeech, sayLine],
  );

  /** What the person waits on now; one wait for as long as there is any. */
  const waitsRef = useRef(new Set<CallWait>());
  /** An open card can block the reply while the bot waits for an answer. */
  const cardPresenceRef = useRef<CallCardPresence>("none");
  const isAssistantChatRef = useRef(false);
  const heldCardsHintRef = useRef<{ id: string } | "said" | null>(null);
  /** Whether a wait goes on, as the hold line was last told. */
  const isWaitingRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);
  /** The last hold line given to the voice, if any. */
  const holdItemRef = useRef<string | null>(null);
  /** Lets an appended hint finish so the scheduler can confirm its delivery. */
  const withdrawHold = useCallback((onlyHint: boolean): boolean => {
    const id = holdItemRef.current;
    if (id === null) return false;
    const hint = heldCardsHintRef.current;
    if (hint !== "said" && hint?.id === id) {
      if (speechRef.current?.withdrawUnappended(id) !== true) return false;
      heldCardsHintRef.current = null;
      holdItemRef.current = null;
      return true;
    }
    if (!onlyHint) speechRef.current?.withdraw(id);
    return false;
  }, []);
  /**
   * One hold line once a wait has run past the delay, taken back if it is not
   * said by the time it is over.
   */
  const followHold = useCallback((): void => {
    const waits = waitsRef.current;
    const canOfferHint = (): boolean =>
      heldCardsHintRef.current !== "said" &&
      !isAssistantChatRef.current &&
      !waits.has("chat") &&
      !waits.has("card") &&
      cardPresenceRef.current === "held";
    const waiting =
      waits.has("chat") ||
      waits.has("card") ||
      (waits.has("reply") && cardPresenceRef.current !== "open");
    if (waiting === isWaitingRef.current) {
      if (waiting && !canOfferHint() && withdrawHold(true)) {
        // This wait has already run past the delay.
        holdItemRef.current = sayLine("hold", CALL_HOLD_LINE, null);
      }
      return;
    }
    isWaitingRef.current = waiting;
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    withdrawHold(false);
    if (!waiting) return;
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      if (heldCardsHintRef.current === null && canOfferHint()) {
        const id = sayLine("hold", CALL_HELD_CARDS_LINE, (delivered) => {
          const current = heldCardsHintRef.current;
          if (current !== "said" && current?.id === id) {
            heldCardsHintRef.current = delivered ? "said" : null;
          }
        });
        heldCardsHintRef.current = { id };
        holdItemRef.current = id;
      } else {
        holdItemRef.current = sayLine("hold", CALL_HOLD_LINE, null);
      }
    }, CALL_HOLD_DELAY_MS);
  }, [sayLine, withdrawHold]);
  /**
   * The person began or stopped waiting: for the reply of a turn that runs, for
   * a chat that is away to take their words, or for a card to take them.
   */
  const followWait = useCallback(
    (on: CallWait, began: boolean): void => {
      if (began) waitsRef.current.add(on);
      else waitsRef.current.delete(on);
      followHold();
    },
    [followHold],
  );
  const followCardOpen = useCallback(
    (presence: CallCardPresence): void => {
      cardPresenceRef.current = presence;
      followHold();
    },
    [followHold],
  );

  // ---- Sending ---------------------------------------------------------- //
  /**
   * The call's side of its chat, one per call: what one call heard is never
   * another's. The state renders the holder that keeps the chat's session.
   */
  const conversationRef = useRef<CallConversation | null>(null);
  const [conversation, setConversation] = useState<CallConversation | null>(
    null,
  );
  /** The call's side of the cards that chat raises, one per call too. */
  const cardsRef = useRef<CallCards | null>(null);
  const [cards, setCards] = useState<CallCards | null>(null);
  const clampSettingsRef = useRef<CallSpeaker["clampSettings"]>(
    (settings) => settings,
  );
  /** What the person said and is not sent yet, oldest first. */
  const outboxRef = useRef<string[]>([]);
  /**
   * The account signed in when the call started: only that account's words
   * may leave.
   */
  const callAccountRef = useRef<string | null>(null);
  /** The sign-in the call was started under, which its words are sent under. */
  const callAuthorityRef = useRef<VoiceCallAuthority | null>(null);
  /**
   * What the call asks for its voice: settled as the call starts, frozen at
   * its first confirmed session, and read by every mint of the call.
   */
  const voicePlanRef = useRef<CallVoicePlan>({ kind: "legacy" });
  /**
   * The call is closing because its chat is out of reach: the microphone is
   * off, nothing more is sent, and that is being said before the end.
   */
  const closingRef = useRef(false);
  /** Runs while words wait for a chat that is away. */
  const awayTimerRef = useRef<number | null>(null);
  const pumpRef = useRef<() => void>(() => undefined);
  const unreachableRef = useRef<() => void>(() => undefined);
  const endRef = useRef<(reason: VoiceEndReason) => void>(() => undefined);

  const speakerOf = useCallback(
    (userId: string): CallSpeaker => ({
      userId,
      steersByDefault: useVoiceSessionStore.getState().steersByDefault,
      clampSettings: clampSettingsRef.current,
    }),
    [],
  );

  /** Words began or stopped waiting for a chat that is away. */
  const followAway = useCallback(
    (away: boolean): void => {
      followWait("chat", away);
      if (away === (awayTimerRef.current !== null)) return;
      if (awayTimerRef.current !== null) {
        window.clearTimeout(awayTimerRef.current);
        awayTimerRef.current = null;
        return;
      }
      awayTimerRef.current = window.setTimeout(
        () => unreachableRef.current(),
        CALL_AWAY_LIMIT_MS,
      );
    },
    [followWait],
  );

  /** Looks whether anything the person said waits for a chat that is away. */
  const lookForAway = useCallback((): void => {
    const chat = conversationRef.current;
    if (chat === null) return;
    const isHeld =
      outboxRef.current.length > 0 || cardsRef.current?.holdsWords() === true;
    followAway(isHeld && !closingRef.current && !chat.takesWords());
  }, [followAway]);

  const pump = useCallback(() => {
    const chat = conversationRef.current;
    const authority = callAuthorityRef.current;
    const userId = callAccountRef.current;
    if (chat === null || authority === null || userId === null) return;
    lookForAway();
    // Each send can end the call or begin its closing, so every turn of the
    // loop looks again. Words said while the chat is away wait for it.
    while (
      outboxRef.current.length > 0 &&
      !closingRef.current &&
      chat.takesWords()
    ) {
      // Words said while the call's sign-in is suspended wait, in order:
      // every change of the sign-in wakes the pump again (below).
      const standing = auth.voiceCallStanding(authority);
      if (standing === "suspended") return;
      if (standing === "retired" || signedInAccount() !== userId) {
        endRef.current(signInLossReason(userId));
        return;
      }
      const said = outboxRef.current.shift();
      if (said === undefined) return;
      if (!chat.send(said, speakerOf(userId))) {
        unreachableRef.current();
        return;
      }
    }
    // What the cards hold was said after all of that.
    cardsRef.current?.resume();
  }, [auth, lookForAway, speakerOf]);
  useEffect(() => {
    pumpRef.current = pump;
  }, [pump]);

  /** Sends `said` to the bot, after whatever still waits to go. */
  const sendToBot = useCallback((said: string): void => {
    outboxRef.current.push(said);
    pumpRef.current();
  }, []);

  /** What the person's words mean for a card, asked on the call's own session. */
  const routeCardAnswer = useCallback(
    async (request: VoiceAnswerRequest): Promise<VoiceAnswerOutcome | null> => {
      const voiceSessionId = attemptRef.current?.sessionId ?? null;
      const authority = callAuthorityRef.current;
      if (voiceSessionId === null || authority === null) return null;
      try {
        const result = await answerCardAsync({
          voiceSessionId,
          request,
          authority,
        });
        if (result.kind === "ok") return result.answer;
        appLogger.warn("[voice] answer route did not answer", {
          kind: result.kind,
        });
      } catch (error) {
        appLogger.warn("[voice] answer route failed", {
          error: describeLogError(error),
        });
      }
      return null;
    },
    [answerCardAsync],
  );

  const openConversation = useCallback((): void => {
    const opened = createCallConversation({
      onReady: () => pumpRef.current(),
      onReply: sayReply,
      onWaiting: (waiting) =>
        followWait("reply", waiting && !closingRef.current),
      onTurnFailed: sayFailure,
      onUnreachable: () => unreachableRef.current(),
    });
    conversationRef.current = opened;
    setConversation(opened);
    const isAssistantChat =
      useVoiceSessionStore.getState().placedFrom?.epicId ===
      readAssistantTaskId();
    isAssistantChatRef.current = isAssistantChat;
    const openedCards = createCallCards({
      speech: ensureSpeech,
      isAssistantChat,
      inputHeard: () => useVoiceSessionStore.getState().inputHeard,
      takesWords: opened.takesWords,
      route: routeCardAnswer,
      onRouting: (routing) => {
        followWait("card", routing);
        if (!routing) lookForAway();
      },
      toBot: sendToBot,
      onCardOpen: followCardOpen,
      onSettledElsewhere: () => {
        const holdItem = holdItemRef.current;
        if (holdItem !== null) {
          const hint = heldCardsHintRef.current;
          if (hint !== "said" && hint?.id === holdItem) {
            heldCardsHintRef.current = null;
          }
          ensureSpeech().cutShort(holdItem);
        }
      },
    });
    cardsRef.current = openedCards;
    setCards(openedCards);
  }, [
    ensureSpeech,
    followCardOpen,
    followWait,
    lookForAway,
    routeCardAnswer,
    sayFailure,
    sayReply,
    sendToBot,
  ]);

  // ---- Call lifecycle --------------------------------------------------- //
  const micStreamRef = useRef<MediaStream | null>(null);
  const levelWatchRef = useRef<AudioLevelWatch | null>(null);
  const expiryTimerRef = useRef<number | null>(null);
  const remintWhenClearRef = useRef<(() => void) | null>(null);
  // The re-mint path is declared below `connectEngine`, which the engine's
  // own events reach it from; the refs break the cycle.
  const remintRef = useRef<(attempt: Attempt) => Promise<void>>(() =>
    Promise.resolve(),
  );
  /** Consecutive replaced sessions that ended short-lived; a new call starts at none. */
  const shortSessionsRef = useRef(0);
  const requestRemintWhenClearRef = useRef<() => void>(() => undefined);
  /** What the person said, at the boundary: an end phrase, an answer or a send. */
  const utteranceRef = useRef<(utterance: CallUtterance) => void>(
    () => undefined,
  );
  /** Where the person's utterances end; one per window, reset at each call's end. */
  const ensureBoundary = useCallback((): UtteranceBoundary => {
    boundaryRef.current ??= createUtteranceBoundary({
      hasOpenWordsTo: (position) =>
        hasOpenWordsTo(useVoiceSessionStore.getState(), position),
      close: (position) => {
        const store = useVoiceSessionStore.getState();
        const { openSpan, openSpanStart: from } = store;
        const said = store.takeOpenSpanTo(position);
        if (said === null) return;
        const transcript = openSpan.slice(0, position - from);
        utteranceRef.current({ said, transcript, from });
      },
      ...WINDOW_TIMERS,
    });
    return boundaryRef.current;
  }, []);
  /** From a dial until its first engine goes live: nothing can end yet. */
  const firstOpeningRef = useRef(false);

  /** What the shell's voice item shows for this window's live call. */
  const reportShellIndicator = useCallback(() => {
    const { muted } = useVoiceSessionStore.getState();
    void shellIndicatorAsync({ muted }).catch((error: unknown) => {
      appLogger.warn("[voice] shell indicator failed", {
        error: describeLogError(error),
      });
    });
  }, [shellIndicatorAsync]);

  const setShellVoiceLive = useCallback(
    (live: boolean) => {
      void shellLiveAsync(live)
        .then(() => {
          if (live) reportShellIndicator();
        })
        .catch((error: unknown) => {
          appLogger.warn("[voice] shell live flag failed", {
            error: describeLogError(error),
          });
        });
    },
    [reportShellIndicator, shellLiveAsync],
  );
  useEffect(
    () =>
      useVoiceSessionStore.subscribe((state, previous) => {
        if (state.phase !== "live" || state.muted === previous.muted) return;
        reportShellIndicator();
      }),
    [reportShellIndicator],
  );

  /** Stops local capture and playback at once; nothing async. */
  const releaseAudio = useCallback(() => {
    levelWatchRef.current?.stop();
    levelWatchRef.current = null;
    const audio = audioRef.current;
    if (audio !== null) {
      stopPlayer(audio);
      audioRef.current = null;
    }
    const stream = micStreamRef.current;
    if (stream !== null) {
      for (const track of stream.getTracks()) track.stop();
      micStreamRef.current = null;
    }
  }, []);

  const clearTimers = useCallback(() => {
    if (expiryTimerRef.current !== null) {
      window.clearTimeout(expiryTimerRef.current);
      expiryTimerRef.current = null;
    }
    remintWhenClearRef.current?.();
    remintWhenClearRef.current = null;
  }, []);

  /**
   * What the microphone carries, switched locally with no network wait:
   * nothing while the person muted it, or while the call closes.
   */
  const applyCapture = useCallback(() => {
    const { muted } = useVoiceSessionStore.getState();
    const tracks = micStreamRef.current?.getAudioTracks() ?? [];
    for (const track of tracks) track.enabled = !closingRef.current && !muted;
  }, []);

  /**
   * The server's end of `sessionId`, sent under the account the call was
   * started under or not at all: once that account is not the one signed in,
   * the request is refused unsent and never retried as anyone else. Best
   * effort either way: the call is over for the person, and whether and when
   * the vendor session closes is not known here.
   */
  const endRoute = useCallback(
    async (sessionId: string, authority: VoiceCallAuthority): Promise<void> => {
      try {
        const result = await endAsync({ voiceSessionId: sessionId, authority });
        if (result.kind !== "ok") {
          appLogger.warn("[voice] end route did not answer", {
            kind: result.kind,
          });
        }
      } catch (error) {
        appLogger.warn("[voice] end route failed", {
          error: describeLogError(error),
        });
      }
    },
    [endAsync],
  );

  /**
   * The vendor side of an attempt that is no longer the controller's: the
   * peer's close, which ends its player's sound, and then the server's end
   * route, for every attempt that was minted.
   */
  const settleAttempt = useCallback(
    async (attempt: Attempt): Promise<void> => {
      try {
        await attempt.engine.close();
      } catch (error) {
        appLogger.warn("[voice] engine close failed", {
          error: describeLogError(error),
        });
      }
      if (attempt.player !== null) stopPlayer(attempt.player);
      if (attempt.sessionId === null) return;
      await endRoute(attempt.sessionId, attempt.authority);
    },
    [endRoute],
  );

  /**
   * What a call that ends leaves unsent, sent as its last words: what still
   * waited, words for a card not made out yet among it, then what was said
   * since the last boundary, unless that is nothing or only an end phrase.
   * Whatever cannot go now, its chat keeps as "Not sent". Once the sign-in
   * they were said under is gone, or another account holds the window, none
   * are sent or kept: the words were another person's.
   */
  const sendLastWords = useCallback((): void => {
    const chat = conversationRef.current;
    const authority = callAuthorityRef.current;
    const userId = callAccountRef.current;
    if (chat === null || authority === null || userId === null) return;
    const standing = auth.voiceCallStanding(authority);
    if (standing === "retired" || signedInAccount() !== userId) return;
    // The call hears nothing more, so no word of it can hold up the end.
    chat.close();
    const store = useVoiceSessionStore.getState();
    const open = store.takeOpenSpanTo(store.inputHeard);
    const words = [...outboxRef.current, ...(cardsRef.current?.close() ?? [])];
    if (open !== null && !isCallEndPhrase(open)) words.push(open);
    outboxRef.current = [];
    const speaker = speakerOf(userId);
    for (const said of words) {
      if (standing === "live") chat.send(said, speaker);
      else chat.keep(said, speaker);
    }
  }, [auth, speakerOf]);

  /**
   * Everything local a call leaves: capture first, then playback, timers,
   * the scheduler's items, the chat, and the sends still waiting (an end has
   * sent them as its last words by then). Synchronous, so a page going away
   * releases the microphone before it is gone.
   */
  const releaseLocal = useCallback(() => {
    landingChatRef.current = null;
    if (landingReadyTimerRef.current !== null) {
      window.clearTimeout(landingReadyTimerRef.current);
      landingReadyTimerRef.current = null;
    }
    releaseAudio();
    clearTimers();
    followWait("reply", false);
    followAway(false);
    conversationRef.current?.close();
    conversationRef.current = null;
    setConversation(null);
    cardsRef.current?.close();
    cardsRef.current = null;
    setCards(null);
    cardPresenceRef.current = "none";
    isAssistantChatRef.current = false;
    heldCardsHintRef.current = null;
    speechRef.current?.reset();
    boundaryRef.current?.reset();
    outboxRef.current = [];
    closingRef.current = false;
    setShellVoiceLive(false);
  }, [clearTimers, followAway, followWait, releaseAudio, setShellVoiceLive]);
  /**
   * A live call's end, here: the microphone stops, what the call left unsent
   * goes, and then everything else is let go.
   */
  const finishLocal = useCallback(
    (reason: VoiceEndReason | null): void => {
      releaseAudio();
      sendLastWords();
      releaseLocal();
      useVoiceSessionStore.getState().sessionEnded(reason);
      analytics.ended(reason ?? "ended");
    },
    [analytics, releaseAudio, releaseLocal, sendLastWords],
  );
  /** The same, for a dial that never became a call. */
  const refuseLocal = useCallback(
    (refusal: VoiceRefusal) => {
      releaseLocal();
      useVoiceSessionStore.getState().sessionRefused(refusal);
      analytics.failed(refusal);
    },
    [analytics, releaseLocal],
  );

  /**
   * The terminal latch: takes the attempt away so no event of it is heard
   * again, stops the microphone now, sends what the call left unsent, and
   * lets the vendor accounting finish on its own. The bot's turn is left
   * running. Idempotent.
   */
  const end = useCallback(
    (reason: VoiceEndReason) => {
      const store = useVoiceSessionStore.getState();
      const attempt = attemptRef.current;
      if (store.phase === "idle" && attempt === null) return;
      attemptRef.current = null;
      if (attempt !== null) attempt.cancelled = true;
      // The sign-in this end is made under: a switch claims its line for this
      // one and never for a later one that moved in during the teardown.
      const signIn = store.signIn;
      if (reason === "ended") finishLocal(null);
      // Whatever stops the first opening before it goes live ends nothing:
      // the call never began. A change of the call's sign-in session is said
      // as that, as the dial's own checks say it.
      else if (firstOpeningRef.current) {
        refuseLocal(
          reason === "playback" || reason === "session-changed"
            ? reason
            : "unavailable",
        );
      } else finishLocal(reason);
      // A switch of account ends the call to tell the person now signed in
      // why it stopped, so its line is theirs to see.
      if (reason === "account") {
        useVoiceSessionStore.getState().claimLastCallForSignIn(signIn);
      }
      if (attempt !== null) void settleAttempt(attempt);
    },
    [finishLocal, refuseLocal, settleAttempt],
  );
  useEffect(() => {
    endRef.current = end;
  }, [end]);

  // Every change of the call's sign-in standing, acted on in the notification
  // itself. A switch or sign-out that moves the voice store's sign-in has
  // already ended the call through the ownership subscription below, since
  // the store's own listener runs first. A call, dialling or live, whose
  // sign-in is still found retired ends at once, with or without words
  // waiting. Otherwise the pump runs, so words held while the sign-in was
  // suspended are tried again once it is live. Subscribed for the
  // controller's life, so no change can be missed.
  useEffect(() => {
    const subscription = auth.onVoiceCallStandingChange(() => {
      const authority = callAuthorityRef.current;
      if (
        authority !== null &&
        useVoiceSessionStore.getState().phase !== "idle" &&
        auth.voiceCallStanding(authority) === "retired"
      ) {
        endRef.current(signInLossReason(callAccountRef.current));
        return;
      }
      pumpRef.current();
    });
    return () => subscription.dispose();
  }, [auth]);

  // A chat out of reach ends the call: the microphone goes off at once, nothing
  // more is sent, and the call ends once the voice has said why (or given up
  // saying it). What was said by then goes as the call's last words.
  useEffect(() => {
    unreachableRef.current = () => {
      if (closingRef.current) return;
      closingRef.current = true;
      // A hold line still unsaid would promise what the next line takes back.
      followWait("reply", false);
      followAway(false);
      applyCapture();
      outboxRef.current.push(...(cardsRef.current?.close() ?? []));
      const token = useVoiceSessionStore.getState().sessionToken;
      sayLine("unreachable", callUnreachableLine(calledName()), () => {
        if (useVoiceSessionStore.getState().sessionToken !== token) return;
        endRef.current("unreachable");
      });
    };
    utteranceRef.current = (utterance) => {
      if (isCallEndPhrase(utterance.said)) {
        if (!closingRef.current) endRef.current("ended");
        return;
      }
      if (closingRef.current) sendToBot(utterance.said);
      else {
        cardsRef.current?.hear(utterance);
        lookForAway();
      }
    };
  }, [applyCapture, followAway, followWait, lookForAway, sayLine, sendToBot]);

  /**
   * Why a call whose session was lost ends: its sign-in session changing,
   * when that is so, and else the connection it was running on.
   */
  const lostSessionReason = useCallback(
    (authority: VoiceCallAuthority): VoiceEndReason =>
      auth.isVoiceCallAuthorityLive(authority)
        ? "connection"
        : "session-changed",
    [auth],
  );

  /**
   * Opens an engine on the current microphone, under the call's account. A
   * call's mint carries no input; its voice is the call's plan.
   */
  const connectEngine = useCallback(
    async (authority: VoiceCallAuthority): Promise<boolean> => {
      const stream = micStreamRef.current;
      const micTrack = stream?.getAudioTracks()[0] ?? null;
      if (micTrack === null) return false;
      const attempt: Attempt = {
        engine: createBrowserGptLiveEngine(),
        sessionId: null,
        expiresAt: 0,
        started: false,
        startedAt: 0,
        failure: null,
        cancelled: false,
        authority,
        player: null,
        acknowledgements: [],
        sentence: NO_OUTPUT_SENTENCE,
      };
      attemptRef.current = attempt;
      const owns = (): boolean =>
        attemptRef.current === attempt && !attempt.cancelled;
      const closedBeforeStart = (): VoiceEngineError =>
        new VoiceEngineError(
          "PEER_FAILED",
          "The voice session was ended before it started.",
        );
      const mint = async (offerSdp: string, plan: CallVoicePlan) => {
        const result = await mintAsync({
          request: { offerSdp, input: "", ...callVoiceRequest(plan) },
          authority,
        });
        // What refused a dial that is over says nothing about the call now.
        if (result.kind !== "ok" && !owns()) throw closedBeforeStart();
        return result;
      };
      /**
       * The attempt failed before it started: it is taken away and settled.
       * The first opening never was a call, so nothing ended. A replacement
       * is the live call ending, with the reason its mint gave or else the
       * connection it was running on. Either way no other session is asked
       * for: the attempt's id is ended and the call is over.
       */
      const failAttempt = (): false => {
        attemptRef.current = null;
        attempt.cancelled = true;
        // Whatever failed, an attempt whose sign-in session is gone ends for
        // that reason.
        if (!auth.isVoiceCallAuthorityLive(authority)) {
          attempt.failure = "session-changed";
        }
        if (firstOpeningRef.current) refuseLocal(refusalFor(attempt.failure));
        else finishLocal(endReasonFor(attempt.failure));
        void settleAttempt(attempt);
        return false;
      };
      try {
        await attempt.engine.connect({
          micTrack,
          exchangeSdp: async (offerSdp) => {
            if (!owns()) throw closedBeforeStart();
            // The plan the request asks under is the one its answer is held to.
            const plan = voicePlanRef.current;
            const result = await mint(offerSdp, plan);
            switch (result.kind) {
              case "ok": {
                // Owned from this moment: an End during the rest of the
                // handshake still reaches the end route for it. One that came
                // while the mint was out already settled the attempt without
                // an id, so the id just minted is ended here, under the call's
                // own account, and nothing of it reaches the engine.
                attempt.sessionId = result.session.voiceSessionId;
                attempt.expiresAt = result.session.expiresAt;
                if (!owns()) {
                  void endRoute(result.session.voiceSessionId, authority);
                  throw closedBeforeStart();
                }
                // The account can change while the mint is out before
                // anything else has seen it (a sign-out moves the identity
                // before its storage settles): the answer is then not the
                // call's to use, and its id is ended with the attempt.
                if (!auth.isVoiceCallAuthorityLive(authority)) {
                  attempt.failure = "session-changed";
                  throw new VoiceEngineError(
                    "EXCHANGE_FAILED",
                    "the call's account changed while its session was minted",
                  );
                }
                // Nothing is heard before the answer confirms the voice asked
                // for: a session that does not is ended, and the call does not
                // ask again.
                const confirmation = confirmCallVoice(
                  plan,
                  result.session.voiceSelection,
                );
                if (confirmation.kind === "unconfirmed") {
                  attempt.failure = "voice-unconfirmed";
                  throw new VoiceEngineError(
                    "EXCHANGE_FAILED",
                    "voice session mint did not confirm the call's voice",
                  );
                }
                if (confirmation.kind === "confirmed") {
                  // Every renewal asks for exactly this voice from now on.
                  const { voice, replaced } = confirmation;
                  voicePlanRef.current = { kind: "frozen", voice };
                  noteReplacedVoice(replaced, voice);
                }
                // Without a line a sentence can match, no utterance would ever
                // close: a session that names none cannot carry a call, and
                // the id just owned is ended with the attempt.
                attempt.acknowledgements = usableAcknowledgements(
                  result.session.acknowledgementLines ?? [],
                );
                if (attempt.acknowledgements.length === 0) {
                  attempt.failure = "unavailable";
                  throw new VoiceEngineError(
                    "EXCHANGE_FAILED",
                    "voice session mint named no usable acknowledgement lines",
                  );
                }
                return result.session.answerSdp;
              }
              case "dormant":
                // The fallback when the availability read was wrong or stale:
                // hide Call now, and read the answer again.
                useVoiceSessionStore.getState().setAvailability("dormant");
                void queryClient.invalidateQueries({
                  queryKey: voiceQueryKeys.availabilityAll(),
                });
                attempt.failure = "unavailable";
                break;
              case "credits-exhausted":
                attempt.failure = "credits";
                break;
              case "voice-unavailable":
                // Settings lists the voices from the same answer, which still
                // names this one.
                void queryClient.invalidateQueries({
                  queryKey: voiceQueryKeys.availabilityAll(),
                });
                attempt.failure = "voice-unavailable";
                break;
              case "principal-changed":
                attempt.failure = "session-changed";
                break;
              case "unavailable":
              case "unauthorized":
              case "network-error":
                attempt.failure = "unavailable";
                break;
            }
            throw new VoiceEngineError(
              "EXCHANGE_FAILED",
              `voice session mint answered ${result.kind}`,
            );
          },
          onRemoteAudio: (remote) => {
            if (!owns()) return;
            levelWatchRef.current?.stop();
            const audio = attempt.player ?? new Audio();
            attempt.player = audio;
            audioRef.current = audio;
            audio.autoplay = true;
            audio.srcObject = remote;
            // Sound that cannot play is a call nobody can hear: it ends, and
            // says so, rather than confirming deliveries by transcript.
            void audio.play().catch((error: unknown) => {
              appLogger.warn("[voice] remote audio play failed", {
                error: describeLogError(error),
              });
              if (owns()) endRef.current("playback");
            });
            levelWatchRef.current = watchAudioLevel(
              remote,
              (speaking) => {
                if (owns()) speechRef.current?.noteOutputLevel(speaking);
              },
              (healthy) => {
                if (owns()) speechRef.current?.setLevelDetection(healthy);
              },
            );
          },
          events: {
            onInputTranscriptDelta: (text, beganAt) => {
              if (!owns()) return;
              const current = useVoiceSessionStore.getState();
              current.appendInput(text);
              cardsRef.current?.noteInput(beganAt);
              current.pushCaptionLine({ direction: "input", text });
              ensureSpeech().noteInputTranscript();
              ensureBoundary().heard(
                useVoiceSessionStore.getState().inputHeard,
              );
            },
            onOutputTranscriptDelta: (text, endedAt) => {
              ensureBoundary().settle();
              if (!owns()) return;
              cardsRef.current?.noteOutput(endedAt);
              const current = useVoiceSessionStore.getState();
              // The utterance boundary is the voice's acknowledgement after
              // what the person said, one of the lines the mint named. The
              // vendor marks no turn, so it is told by text (`hearOutput`):
              // once the line has ended, what the person said before it, and
              // the last word of it transcribed just after it began, is one
              // message; anything else the voice says closes nothing.
              const heard = hearOutput(
                attempt.sentence,
                attempt.acknowledgements,
                text,
                { position: current.inputHeard, at: Date.now() },
              );
              attempt.sentence = heard.sentence;
              current.pushCaptionLine({ direction: "output", text });
              ensureSpeech().noteOutputTranscript(text);
              if (!attempt.started) return;
              for (const began of heard.closes) {
                ensureBoundary().acknowledged(began);
              }
            },
            // The persona never needs a delegation answered, and the app
            // never answers one: replies are appended under none.
            onDelegationCreated: () => undefined,
            onAppendRefused: (appendId) => {
              if (owns()) speechRef.current?.noteAppendRefused(appendId);
            },
            onUsage: (usage) => {
              // Usage before the session started replaces nothing: a
              // replacement must retire a session that ran.
              if (!owns() || !attempt.started) return;
              if (
                usage.contextUsageRatio !== null &&
                usage.contextUsageRatio >= REMINT_CONTEXT_USAGE_RATIO
              ) {
                requestRemintWhenClearRef.current();
              }
            },
            onClosed: (reason) => {
              // A cancelled attempt is being settled by whoever cancelled it;
              // one that never started is finished by `connect`'s own failure
              // path, with the mint's reason intact.
              if (!owns() || !attempt.started) return;
              attemptRef.current = null;
              attempt.cancelled = true;
              // The vendor or the network ended a session that had time left:
              // a fresh one carries the call on. A session the server closed
              // for credits refuses the re-mint with 402, which ends the call
              // with the reason said.
              if (reason !== "app" && Date.now() < attempt.expiresAt) {
                void remintRef.current(attempt);
                return;
              }
              finishLocal(lostSessionReason(attempt.authority));
              void settleAttempt(attempt);
            },
          },
        });
      } catch (error) {
        // An End or a replacement during the handshake has already finished
        // locally and is settling the attempt (its minted id included).
        if (attempt.cancelled) return false;
        appLogger.warn("[voice] session connect failed", {
          error: describeLogError(error),
        });
        return failAttempt();
      }
      if (!owns() || attempt.sessionId === null) return false;
      // Nothing is published live under an account that is no longer the
      // call's, even when it changed after the answer was taken.
      if (!auth.isVoiceCallAuthorityLive(authority)) {
        attempt.failure = "session-changed";
        return failAttempt();
      }
      attempt.started = true;
      attempt.startedAt = Date.now();
      firstOpeningRef.current = false;
      useVoiceSessionStore.getState().sessionLive({
        id: attempt.sessionId,
        expiresAt: attempt.expiresAt,
        engine: attempt.engine,
      });
      analytics.live();
      ensureSpeech().setReady(true);
      conversationRef.current?.begin();
      cardsRef.current?.begin();
      setShellVoiceLive(true);
      clearTimers();
      const beforeExpiry = (ms: number, run: () => void): void => {
        expiryTimerRef.current = window.setTimeout(
          () => {
            expiryTimerRef.current = null;
            if (owns()) run();
          },
          Math.max(0, attempt.expiresAt - ms - Date.now()),
        );
      };
      beforeExpiry(REMINT_BEFORE_EXPIRY_MS, () => {
        beforeExpiry(REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS, () => {
          void remintRef.current(attempt);
        });
        requestRemintWhenClearRef.current();
      });
      return true;
    },
    [
      analytics,
      auth,
      clearTimers,
      endRoute,
      ensureBoundary,
      ensureSpeech,
      finishLocal,
      lostSessionReason,
      mintAsync,
      queryClient,
      refuseLocal,
      setShellVoiceLive,
      settleAttempt,
    ],
  );

  /**
   * Replaces the vendor session under the same call, one at a time: the old
   * attempt is retired BEFORE the microphone track is offered to a new peer,
   * so two sessions never carry the person's audio at once. The scheduler
   * keeps its items but forgets the old engine's facts.
   */
  const remint = useCallback(
    async (old: Attempt): Promise<void> => {
      if (attemptRef.current === old) attemptRef.current = null;
      old.cancelled = true;
      clearTimers();
      const store = useVoiceSessionStore.getState();
      if (store.phase === "idle") {
        void settleAttempt(old);
        return;
      }
      // A run of sessions that did not outlive their own handshake ceiling
      // is a vendor or server that is not coming back for now.
      const ran = old.started ? Date.now() - old.startedAt : 0;
      shortSessionsRef.current =
        ran < SHORT_SESSION_MS ? shortSessionsRef.current + 1 : 0;
      if (shortSessionsRef.current >= MAX_SHORT_SESSIONS) {
        finishLocal(lostSessionReason(old.authority));
        void settleAttempt(old);
        return;
      }
      ensureSpeech().handoff();
      // The line that ends the call was the one being said.
      if (useVoiceSessionStore.getState().phase === "idle") {
        void settleAttempt(old);
        return;
      }
      store.engineReplacing();
      const generation = useVoiceSessionStore.getState().engineGeneration;
      await settleAttempt(old);
      // The person ended, or another replacement began, while the old one
      // closed: nothing to open.
      const now = useVoiceSessionStore.getState();
      if (
        now.phase !== "connecting" ||
        now.engineGeneration !== generation ||
        micStreamRef.current === null
      ) {
        return;
      }
      await connectEngine(old.authority);
    },
    [
      clearTimers,
      connectEngine,
      ensureSpeech,
      finishLocal,
      lostSessionReason,
      settleAttempt,
    ],
  );

  const requestRemintWhenClear = useCallback(() => {
    if (remintWhenClearRef.current !== null) return;
    const current = ensureSpeech();
    const attempt = attemptRef.current;
    if (attempt === null) return;
    if (current.isClear()) {
      void remint(attempt);
      return;
    }
    const unsubscribe = current.subscribe(() => {
      if (!current.isClear()) return;
      unsubscribe();
      remintWhenClearRef.current = null;
      if (attemptRef.current === attempt) void remint(attempt);
    });
    remintWhenClearRef.current = unsubscribe;
  }, [remint, ensureSpeech]);

  useEffect(() => {
    remintRef.current = remint;
    requestRemintWhenClearRef.current = requestRemintWhenClear;
  }, [remint, requestRemintWhenClear]);

  /**
   * The availability read a call makes as it starts, under its own account:
   * the voices it may ask for come from this answer, never a cached one. A
   * read that throws is a failed read.
   */
  const readCallVoices = useCallback(
    async (
      authority: VoiceCallAuthority,
    ): Promise<VoiceAvailabilityFetchResult | VoiceCallPrincipalChanged> => {
      try {
        return await readCallAvailabilityAsync({ authority });
      } catch (error) {
        appLogger.warn("[voice] call availability read failed", {
          error: describeLogError(error),
        });
        return {
          kind: "network-error",
          detail: "the call's availability read failed",
        };
      }
    },
    [readCallAvailabilityAsync],
  );

  /**
   * Settles what the call asks for its voice from its own availability read:
   * the voice chosen on this device or the default one, or, on a connection
   * that offers no choice, nothing, which the call says. The answer also
   * refreshes the window's cached one. The refusal when the dial cannot go on:
   * a read that failed, an account that changed while it was out, or a
   * deployment that turned voice off (Call hides).
   */
  const callVoiceRefusal = useCallback(
    (
      answer: VoiceAvailabilityFetchResult | VoiceCallPrincipalChanged,
      authority: VoiceCallAuthority,
    ): VoiceRefusal | null => {
      if (
        answer.kind === "principal-changed" ||
        !auth.isVoiceCallAuthorityLive(authority)
      ) {
        return "session-changed";
      }
      if (answer.kind !== "ok") return "unavailable";
      const userId = callAccountRef.current;
      const fresh = {
        available: answer.available,
        voiceSelection: answer.voiceSelection,
      };
      const ofCaller = {
        queryKey: voiceQueryKeys.availabilityAll(),
        predicate: (query: Query) => query.queryKey[3] === userId,
      };
      // A read already out was sent before this answer: it replaces nothing.
      void queryClient.cancelQueries(ofCaller);
      queryClient.setQueriesData(ofCaller, fresh);
      if (!answer.available) {
        useVoiceSessionStore.getState().setAvailability("dormant");
        return "calls-unavailable";
      }
      const capability = answer.voiceSelection;
      voicePlanRef.current =
        capability === null
          ? { kind: "legacy" }
          : {
              kind: "initial",
              chosen: useSettingsStore.getState().callVoice,
              capability,
            };
      if (capability === null) {
        useVoiceSessionStore.getState().setVoiceNotice({ kind: "may-change" });
      }
      return null;
    },
    [auth, queryClient],
  );

  /**
   * Whether the dial goes on to its mint once its availability read is in:
   * a dial ended or replaced meanwhile takes nothing from the answer, and
   * one the answer cannot carry is refused with the reason, minting nothing.
   */
  const beginCallVoice = useCallback(
    (
      answer: VoiceAvailabilityFetchResult | VoiceCallPrincipalChanged,
      authority: VoiceCallAuthority,
      stillStarting: () => boolean,
    ): boolean => {
      if (!stillStarting()) return false;
      const refusal = callVoiceRefusal(answer, authority);
      if (refusal !== null) refuseLocal(refusal);
      return refusal === null;
    },
    [callVoiceRefusal, refuseLocal],
  );

  const prepareMicrophone = useCallback(
    async (stillStarting: () => boolean): Promise<boolean> => {
      let access: MicrophoneAccessStatus;
      try {
        access = await microphoneAccessAsync();
      } catch (error) {
        appLogger.warn("[voice] microphone access request failed", {
          error: describeLogError(error),
        });
        if (stillStarting()) refuseLocal("microphone");
        return false;
      }
      if (!stillStarting()) return false;
      if (access === "denied") {
        refuseLocal("microphone-denied");
        return false;
      }
      let stream: MediaStream;
      try {
        restoreDefaultAudioSession();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: dictationCaptureConstraints(),
        });
      } catch (error) {
        appLogger.warn("[voice] microphone open failed", {
          error: describeLogError(error),
        });
        if (stillStarting()) {
          refuseLocal(
            isPermissionRefusal(error) ? "microphone-denied" : "microphone",
          );
        }
        return false;
      }
      // Ended while the permission prompt was up: the microphone just opened
      // is closed again before anything hears it.
      if (!stillStarting()) {
        for (const track of stream.getTracks()) track.stop();
        return false;
      }
      micStreamRef.current = stream;
      watchCapture(stream, () => {
        if (micStreamRef.current === stream) end("interrupted");
      });
      applyCapture();
      return true;
    },
    [applyCapture, end, microphoneAccessAsync, refuseLocal],
  );

  const dial = useCallback(
    (origin: CallTarget | string, title: string) => {
      end("ended");
      const store = useVoiceSessionStore.getState();
      store.sessionConnecting(origin, title);
      analytics.started(typeof origin === "string" ? "start_page" : "chat");
      const { sessionToken, signIn } = useVoiceSessionStore.getState();
      const current = (): boolean => {
        const now = useVoiceSessionStore.getState();
        return now.phase === "connecting" && now.sessionToken === sessionToken;
      };
      const authority = auth.captureVoiceCallAuthority();
      if (authority === null) {
        refuseLocal("unavailable");
        return { current, authority, signIn };
      }
      callAccountRef.current = signedInAccount();
      callAuthorityRef.current = authority;
      firstOpeningRef.current = true;
      shortSessionsRef.current = 0;
      return { current, authority, signIn };
    },
    [analytics, auth, end, refuseLocal],
  );

  const prepareCall = useCallback(
    async (
      authority: VoiceCallAuthority,
      current: () => boolean,
      beforeCreate: boolean,
    ): Promise<boolean> => {
      const voices = readCallVoices(authority);
      if (beforeCreate) {
        if (!beginCallVoice(await voices, authority, current)) return false;
        const userId = callAccountRef.current;
        const options = queryClient.defaultQueryOptions(
          authUserQueryOptions(auth, false, userId),
        );
        const cached = queryClient
          .getQueryCache()
          .find<AuthenticatedUser | null>({
            queryKey: options.queryKey,
            exact: true,
          });
        const user = cached?.state.data;
        const subscription = user?.userSubscription;
        const staleTime = options.staleTime;
        if (
          cached !== undefined &&
          user?.user.id === userId &&
          subscription?.totalPlanCredits !== undefined &&
          !cached.isStaleByTime(
            typeof staleTime === "function" ? staleTime(cached) : staleTime,
          )
        ) {
          const { totalAvailable, totalConsumed } =
            creditBreakdown(subscription);
          if (totalAvailable <= totalConsumed) {
            refuseLocal("credits");
            return false;
          }
        }
        return prepareMicrophone(current);
      }
      if (!(await prepareMicrophone(current))) return false;
      return beginCallVoice(await voices, authority, current);
    },
    [
      auth,
      beginCallVoice,
      prepareMicrophone,
      queryClient,
      readCallVoices,
      refuseLocal,
    ],
  );

  const start = useCallback(
    async (target: CallTarget, title: string): Promise<void> => {
      if (useVoiceSessionStore.getState().availability !== "live") return;
      const call = dial(target, title);
      if (call.authority === null) return;
      openConversation();
      if (await prepareCall(call.authority, call.current, false))
        await connectEngine(call.authority);
    },
    [connectEngine, dial, openConversation, prepareCall],
  );

  const startLanding = useCallback(
    (
      draftId: string,
      empty: boolean,
      submit: (submission: LandingCallSubmission) => void,
    ) => {
      if (useVoiceSessionStore.getState().availability !== "live") {
        if (!empty)
          submit({ empty, current: () => false, opened: () => undefined });
        return;
      }
      const call = dial(draftId, DEFAULT_CALLED_BOT);
      if (call.authority !== null) setShellVoiceLive(true);
      let chat: LandingCallChat | null = null;
      let prepared = false;
      const replay = (): void => {
        if (!prepared || chat === null || !call.current()) return;
        landingChatRef.current = chat;
        useVoiceSessionStore.getState().focusLandingChat(chat.target);
        landingReadyTimerRef.current = window.setTimeout(() => {
          if (call.current()) refuseLocal("unavailable");
        }, CALL_AWAY_LIMIT_MS);
        openConversation();
      };
      const submission = {
        empty,
        current: call.current,
        opened: (destination: LandingCallChat | null) => {
          if (chat !== null) return;
          const state = useVoiceSessionStore.getState();
          const current = call.current();
          const refused =
            state.refusal !== null && state.signIn === call.signIn;
          if (state.landingDraftId !== draftId || (!current && !refused))
            return;
          if (destination === null) {
            if (current) refuseLocal("unavailable");
            return;
          }
          chat = destination;
          state.placeLandingChat(destination.target);
          replay();
        },
      };
      const preparing =
        call.authority === null
          ? null
          : prepareCall(call.authority, call.current, empty);
      if (!empty) submit(submission);
      void preparing?.then((allowed) => {
        if (!allowed || !call.current()) return;
        prepared = true;
        if (empty) submit(submission);
        else replay();
      });
    },
    [dial, openConversation, prepareCall, refuseLocal, setShellVoiceLive],
  );

  const replayLandingCall = useCallback(
    (state: ChatSessionState) => {
      const chat = landingChatRef.current;
      const authority = callAuthorityRef.current;
      if (chat === null || authority === null) return;
      const readiness = landingChatReadiness(state);
      if (readiness === "refused") {
        refuseLocal("unavailable");
        return;
      }
      if (readiness !== "ready") return;
      const settings =
        chat.emptySettings ??
        state.currentComposerSettings ??
        state.chat?.settings;
      if (!settings?.model) return;
      landingChatRef.current = null;
      if (landingReadyTimerRef.current !== null) {
        window.clearTimeout(landingReadyTimerRef.current);
        landingReadyTimerRef.current = null;
      }
      if (chat.emptySettings !== null)
        state.setCurrentComposerSettings(settings);
      void connectEngine(authority);
    },
    [connectEngine, refuseLocal],
  );

  const setMuted = useCallback(
    (muted: boolean) => {
      useVoiceSessionStore.getState().setMuted(muted);
      applyCapture();
    },
    [applyCapture],
  );

  useEffect(() => {
    const store = useVoiceSessionStore.getState();
    store.setDriver({
      start: (target, title) => {
        void start(target, title);
      },
      startLanding,
      end,
      setMuted,
    });
    return () => {
      useVoiceSessionStore.getState().setDriver(null);
    };
  }, [end, setMuted, start, startLanding]);

  // The shell's voice item, shown while this window is away: its Mute or
  // Unmute and its End act on this window's call as the call bar's do.
  useEffect(() => {
    const subscription = runnerHost.onVoiceTrayAction((action) => {
      if (action.kind === "end") {
        end("ended");
        return;
      }
      if (useVoiceSessionStore.getState().phase === "live") {
        setMuted(action.muted);
      }
    });
    return () => subscription.dispose();
  }, [end, runnerHost, setMuted]);

  // Lock, sleep, the app going to the background, an interruption and the
  // page going away all end the call through the one latch. The cause is
  // what the person reads on return.
  useEffect(() => {
    const subscription = runnerHost.onSystemSuspended((cause) => end(cause));
    const onPageHide = (): void => end("ended");
    window.addEventListener("pagehide", onPageHide);
    return () => {
      subscription.dispose();
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [end, runnerHost]);

  // A call is minted and billed under one account, and every surface draws it
  // only for the sign-in it was placed under. So a call no longer owned by
  // the sign-in now current ends in the same step that moved the sign-in,
  // inside the auth-store write (a switch leaves the shell standing; several
  // identity changes in one commit leave no transition a render could see).
  // The switch's own end when another account now holds the window, else a
  // session change. Only the voice store is written from here.
  useEffect(
    () =>
      useVoiceSessionStore.subscribe((state, previous) => {
        if (
          state.signIn === previous.signIn ||
          state.phase === "idle" ||
          ownsLastCall(state)
        ) {
          return;
        }
        endRef.current(signInLossReason(callAccountRef.current));
      }),
    [],
  );

  // Unmount ends everything; the microphone never outlives the controller.
  useEffect(
    () => () => {
      endRef.current("ended");
    },
    [],
  );

  if (
    phase === "idle" ||
    focus === null ||
    conversation === null ||
    cards === null
  ) {
    return null;
  }
  return (
    <CallSession
      focus={focus}
      conversation={conversation}
      cards={cards}
      clampSettingsRef={clampSettingsRef}
      replayLandingCall={replayLandingCall}
    />
  );
}

const WINDOW_TIMERS = {
  now: (): number => Date.now(),
  setTimer: (fn: () => void, ms: number): unknown => window.setTimeout(fn, ms),
  clearTimer: (handle: unknown): void => {
    if (typeof handle === "number") window.clearTimeout(handle);
  },
};

function landingChatReadiness(
  state: ChatSessionState,
): "pending" | "ready" | "refused" {
  const spoken = state.takesSpokenMessages();
  if (
    state.fatalClose !== null ||
    state.accessVerdict.kind === "refused" ||
    state.access?.canAct === false ||
    (state.snapshotLoaded && state.connectionStatus === "open" && !spoken)
  ) {
    return "refused";
  }
  return state.snapshotLoaded &&
    state.chatRole.kind === "bot" &&
    state.access?.canAct === true &&
    spoken
    ? "ready"
    : "pending";
}

/** The called bot's name, as the call's own lines say it. */
function calledName(): string {
  return useVoiceSessionStore.getState().callTitle ?? DEFAULT_CALLED_BOT;
}

/**
 * Calls `onLost` when the OS takes the microphone away from a live capture:
 * the track ends, or it is muted (a call, Siri, another app's recording)
 * while the page is on screen. Our own mute is `enabled`, which raises
 * neither event.
 */
function watchCapture(stream: MediaStream, onLost: () => void): void {
  const track = stream.getAudioTracks().at(0);
  if (track === undefined) return;
  track.addEventListener("ended", onLost, { once: true });
  track.addEventListener("mute", () => {
    if (document.visibilityState === "visible") onLost();
  });
}

/** A `getUserMedia` refusal: the person (or the OS on their behalf) said no. */
function isPermissionRefusal(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotAllowedError";
}

/**
 * Keeps the called chat's session for as long as the call runs, wherever the
 * person goes, and hands the call the one that replaces it, or that none does.
 */
function CallSession(props: {
  readonly focus: CallTarget;
  readonly conversation: CallConversation;
  readonly cards: CallCards;
  readonly clampSettingsRef: RefObject<CallSpeaker["clampSettings"]>;
  readonly replayLandingCall: (state: ChatSessionState) => void;
}): null {
  const { cards, conversation, clampSettingsRef, replayLandingCall } = props;
  const { epicId, chatId, hostId } = props.focus;
  const session = useFollowedChatSessionHandle(epicId, chatId, hostId);
  const client = useHostClientForHostId(hostId);
  const harnesses = useGuiHarnessesQueryForClient(client, {
    enabled: true,
    subscribed: true,
  }).data?.harnesses;
  const payer = useShownPayer({
    handle: session,
    hostId,
    client,
    resting: undefined,
    active: true,
  });
  const harnessesLine = useHostMethodSchemaVersion(
    hostId,
    "agent.gui.listHarnesses",
  );
  // The clamp a message typed in the chat gets: a permission mode the chat's
  // harness or its host does not offer is not sent.
  useLayoutEffect(() => {
    clampSettingsRef.current = (settings, autoModeProtocolSupported) => {
      const row = harnesses?.find(({ id }) => id === settings.harnessId);
      return {
        ...settings,
        permissionMode: normalizePermissionMode(
          settings.permissionMode,
          row?.supportedPermissionModes ?? null,
          autoModeOfferableHere(harnessesLine, autoModeProtocolSupported),
        ),
      };
    };
  }, [clampSettingsRef, harnesses, harnessesLine]);
  useEffect(() => {
    conversation.followPayer(payer);
  }, [conversation, payer]);
  useEffect(() => {
    if (session === null) {
      conversation.lose();
      return;
    }
    conversation.attach(session.store);
    cards.attach(session.store);
    const stop = session.store.subscribe(replayLandingCall);
    replayLandingCall(session.store.getState());
    return stop;
  }, [cards, conversation, replayLandingCall, session]);
  return null;
}
