import { create } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { VoiceEngine } from "@/lib/voice/engine";
import type { SpeechActivity } from "@/lib/voice/scheduler";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";

/**
 * The call's one state, in memory only. A call has no record of its own in the
 * product: what the person says and what the bot answers are the messages of
 * the chat it is with, and the only durable thing the call itself leaves is
 * the server's billing row. Nothing here is persisted, and the call's end
 * clears its transient state.
 */

/** Who a call is with: one chat, a bot's or a thread's, on the host that serves it. */
export interface CallTarget {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

/** The destination of a Call press that first creates a task. */
export interface LandingCallChat {
  readonly target: CallTarget;
  readonly emptySettings: ChatRunSettings | null;
}

export interface LandingCallSubmission {
  readonly empty: boolean;
  readonly current: () => boolean;
  readonly opened: (chat: LandingCallChat | null) => void;
}

export const DEFAULT_CALLED_BOT = "the bot";

export type VoicePhase = "idle" | "connecting" | "live";

/** Why the last call ended, for the one line about it. */
export type VoiceEndReason =
  /** The person ended it, or the shell is going away. */
  | "ended"
  | "credits"
  | "connection"
  | "locked"
  /** The app went to the background (the phone, where the screen lock is one). */
  | "background"
  /** A call or another app took the sound while the call was live. */
  | "interrupted"
  /** The voice's sound could not be played, so nothing could be heard. */
  | "playback"
  /** Another account took over the window; the call was the outgoing one's. */
  | "account"
  /** A send was refused: the bot cannot be reached now. */
  | "unreachable"
  /** A renewal found the call's voice no longer offered; it never changes voice mid-call. */
  | "voice-unavailable"
  /** The server's answer did not confirm the voice the call asked for. */
  | "voice-unconfirmed"
  /**
   * The call's account is no longer the one signed in, whatever the cause:
   * a new sign-in, a sign-out (finished or not), or the window going away.
   */
  | "session-changed";

/** Why a call never began; nothing ended, so this is not a `VoiceEndReason`. */
export type VoiceRefusal =
  /** The mint answered that the account has no credits for voice. */
  | "credits"
  | "microphone"
  /** The person refused the microphone; only the OS settings repair it. */
  | "microphone-denied"
  /** The voice's sound could not be played, so nothing could be heard. */
  | "playback"
  | "unavailable"
  /** The server's answer did not confirm the voice the call asked for. */
  | "voice-unconfirmed"
  /** The call's account is no longer the one signed in. */
  | "session-changed"
  /**
   * The deployment answered that it offers no calls now; Call hides for this
   * window.
   */
  | "calls-unavailable";

/**
 * What the call in progress has to say about its voice, which the person did
 * not ask for.
 */
export type CallVoiceNotice =
  /** The chosen voice is not offered now, so the server's default speaks. */
  | {
      readonly kind: "replaced";
      readonly chosen: string;
      readonly voice: string;
    }
  /**
   * The connection offers no choice of voice, so nothing keeps the call's
   * voice the same when its session is renewed.
   */
  | { readonly kind: "may-change" };

export type VoiceAvailability =
  /** The server has not said yet: Call waits. */
  | "unknown"
  | "live"
  /** The server offers no voice: Call hides for this window. */
  | "dormant";

export interface VoiceSessionRecord {
  readonly id: string;
  /** Epoch milliseconds, from the mint. */
  readonly expiresAt: number;
  readonly engine: VoiceEngine;
}

/** What the call controls ask of the controller that owns the call. */
export interface VoiceSessionDriver {
  /** Calls `target`, whose bot the call names `title`. */
  readonly start: (target: CallTarget, title: string) => void;
  readonly startLanding: (
    draftId: string,
    empty: boolean,
    submit: (call: LandingCallSubmission) => void,
  ) => void;
  /** `unreachable` when the app gives way to its no-computer screen. */
  readonly end: (reason: "ended" | "unreachable") => void;
  readonly setMuted: (muted: boolean) => void;
}

/** A line the captions draw; nothing beyond the last few is kept. */
export interface CaptionLine {
  /** Unique within the call, for the list's keys. */
  readonly id: number;
  readonly direction: "input" | "output";
  readonly text: string;
}

/** What a caller pushes: the line's id is the store's. */
export type CaptionDelta = Omit<CaptionLine, "id">;

const CAPTION_LINES_KEPT = 4;

export interface VoiceSessionState {
  readonly phase: VoicePhase;
  readonly endReason: VoiceEndReason | null;
  readonly refusal: VoiceRefusal | null;
  readonly availability: VoiceAvailability;
  readonly session: VoiceSessionRecord | null;
  /**
   * The call's lifetime: bumped when a call starts and when it ends, never by
   * an engine replacement. What finishes late for one call checks it before
   * touching the state of the next.
   */
  readonly sessionToken: number;
  /** The engine's generation within the call: bumped by every attempt. */
  readonly engineGeneration: number;
  /** Who the call is with; `null` with no call. */
  readonly focus: CallTarget | null;
  /**
   * The called bot's name, as the call and its ended line say it. Set at the
   * dial, kept after the end until the line about it is dismissed.
   */
  readonly callTitle: string | null;
  /**
   * The chat whose message box placed the call, which draws its bar. Kept
   * after the end, as `callTitle` is, for the line about it.
   */
  readonly placedFrom: CallTarget | null;
  /** The box that placed a call before it had a chat. */
  readonly landingDraftId: string | null;
  /** What the person said since the last utterance boundary, as transcribed. */
  readonly openSpan: string;
  /**
   * How much the person has said on this call, in transcript characters: a
   * position in what was said, which an utterance boundary can name.
   */
  readonly inputHeard: number;
  /** The position where `openSpan` begins. */
  readonly openSpanStart: number;
  readonly activity: SpeechActivity;
  readonly captions: boolean;
  readonly captionLines: ReadonlyArray<CaptionLine>;
  readonly muted: boolean;
  readonly driver: VoiceSessionDriver | null;
  /** `null` while the call speaks in the voice asked for. */
  readonly voiceNotice: CallVoiceNotice | null;
  /**
   * Whether Enter in the message box the call was placed from steers a running
   * turn, or queues, as that box last said.
   */
  readonly steersByDefault: boolean;
  /**
   * The sign-in now current, as an opaque count: it moves only when the
   * signed-in identity is retired (a confirmed sign-out or a switch of
   * account), never on an unverified session, a failed sign-out or a
   * replacement of the same account's credentials. In memory only.
   */
  readonly signIn: number;
  /**
   * The sign-in the last call was placed under. What it leaves (its line,
   * title and placement) is drawn only while this is still `signIn`: see
   * {@link ownsLastCall}.
   */
  readonly lastCallSignIn: number;

  readonly setAvailability: (availability: VoiceAvailability) => void;
  readonly setVoiceNotice: (notice: CallVoiceNotice) => void;
  readonly setSteersByDefault: (steersByDefault: boolean) => void;
  /** A new call begins with `focus`: a new token and a new engine generation. */
  readonly sessionConnecting: (
    origin: CallTarget | string,
    title: string,
  ) => void;
  readonly placeLandingChat: (target: CallTarget) => void;
  readonly focusLandingChat: (target: CallTarget) => void;
  /** The engine is being replaced under the same call: a new generation only. */
  readonly engineReplacing: () => void;
  readonly sessionLive: (session: VoiceSessionRecord) => void;
  /** The call is over: its focus, words and captions are forgotten. */
  readonly sessionEnded: (reason: VoiceEndReason | null) => void;
  /** A dial that never became a call: the same reset, with the refusal said. */
  readonly sessionRefused: (refusal: VoiceRefusal) => void;
  /** The line about the last end was read; it leaves. */
  readonly clearEndReason: () => void;
  /** The line about the refusal was read; Call returns. */
  readonly clearRefusal: () => void;
  readonly appendInput: (text: string) => void;
  /**
   * Takes what was said since the last boundary up to `position` (an
   * `inputHeard` reading); `null` with nothing said there.
   */
  readonly takeOpenSpanTo: (position: number) => string | null;
  readonly setActivity: (activity: SpeechActivity) => void;
  readonly setCaptions: (on: boolean) => void;
  readonly pushCaptionLine: (line: CaptionDelta) => void;
  readonly setMuted: (muted: boolean) => void;
  readonly setDriver: (driver: VoiceSessionDriver | null) => void;
  /**
   * The signed-in identity was retired: the sign-in moves on, and an idle
   * store forgets the last call's line, title and placement. A call in
   * progress is left to its controller; whatever it leaves is the old
   * sign-in's and is not drawn.
   */
  readonly retireSignIn: () => void;
  /**
   * What the last call left belongs to `signIn`: for the end a switch of
   * account itself makes, which tells the person now signed in why the call
   * stopped. Nothing is claimed once a later retirement has moved the sign-in
   * past `signIn`: the line was that sign-in's, and the next one does not see
   * it.
   */
  readonly claimLastCallForSignIn: (signIn: number) => void;
}

const CLEAR_ACTIVITY: SpeechActivity = {
  inputActiveUntil: null,
  outputPlaying: false,
  ackPending: false,
};

const NO_CAPTIONS: ReadonlyArray<CaptionLine> = [];

/** Whether anything said before `position` is still open: past the last boundary, and not only space. */
export function hasOpenWordsTo(
  state: VoiceSessionState,
  position: number,
): boolean {
  const length = Math.max(0, position - state.openSpanStart);
  return state.openSpan.slice(0, length).trim().length > 0;
}

/** What every way out of a call leaves behind, whatever the line says about it. */
function idleSession(state: VoiceSessionState): Partial<VoiceSessionState> {
  return {
    phase: "idle",
    session: null,
    sessionToken: state.sessionToken + 1,
    focus: null,
    openSpan: "",
    inputHeard: 0,
    openSpanStart: 0,
    activity: CLEAR_ACTIVITY,
    captionLines: NO_CAPTIONS,
    muted: false,
    voiceNotice: null,
  };
}

export const useVoiceSessionStore = create<VoiceSessionState>()((set, get) => ({
  phase: "idle",
  endReason: null,
  refusal: null,
  availability: "unknown",
  session: null,
  sessionToken: 0,
  engineGeneration: 0,
  focus: null,
  callTitle: null,
  placedFrom: null,
  landingDraftId: null,
  openSpan: "",
  inputHeard: 0,
  openSpanStart: 0,
  activity: CLEAR_ACTIVITY,
  captions: false,
  captionLines: NO_CAPTIONS,
  muted: false,
  driver: null,
  voiceNotice: null,
  steersByDefault: false,
  signIn: 0,
  lastCallSignIn: 0,

  setAvailability: (availability) => set({ availability }),
  setVoiceNotice: (voiceNotice) => set({ voiceNotice }),
  setSteersByDefault: (steersByDefault) => set({ steersByDefault }),
  sessionConnecting: (origin, title) => {
    const focus = typeof origin === "string" ? null : origin;
    set({
      phase: "connecting",
      endReason: null,
      refusal: null,
      session: null,
      focus,
      callTitle: title,
      placedFrom: focus,
      landingDraftId: typeof origin === "string" ? origin : null,
      openSpan: "",
      inputHeard: 0,
      openSpanStart: 0,
      sessionToken: get().sessionToken + 1,
      engineGeneration: get().engineGeneration + 1,
      voiceNotice: null,
      lastCallSignIn: get().signIn,
    });
  },
  placeLandingChat: (placedFrom) => set({ placedFrom, landingDraftId: null }),
  focusLandingChat: (focus) => set({ focus }),
  engineReplacing: () =>
    set({
      phase: "connecting",
      session: null,
      engineGeneration: get().engineGeneration + 1,
    }),
  sessionLive: (session) =>
    set({
      phase: "live",
      session,
      availability: "live",
      endReason: null,
      refusal: null,
    }),
  sessionEnded: (reason) =>
    set({
      ...idleSession(get()),
      endReason: reason,
      refusal: null,
    }),
  sessionRefused: (refusal) =>
    set({ ...idleSession(get()), endReason: null, refusal }),
  clearEndReason: () => {
    if (get().endReason === null) return;
    set({ endReason: null });
  },
  clearRefusal: () => {
    if (get().refusal === null) return;
    set({ refusal: null });
  },
  appendInput: (text) => {
    if (text.length === 0) return;
    set({
      openSpan: get().openSpan + text,
      inputHeard: get().inputHeard + text.length,
    });
  },
  takeOpenSpanTo: (position) => {
    const { openSpan, openSpanStart } = get();
    const length = position - openSpanStart;
    if (length <= 0) return null;
    // The deltas carry their own spacing: joined as they arrived, only the
    // ends trimmed.
    const said = openSpan.slice(0, length).trim();
    set({ openSpan: openSpan.slice(length), openSpanStart: position });
    return said.length === 0 ? null : said;
  },
  setActivity: (activity) => {
    const current = get().activity;
    if (
      current.inputActiveUntil === activity.inputActiveUntil &&
      current.outputPlaying === activity.outputPlaying &&
      current.ackPending === activity.ackPending
    ) {
      return;
    }
    set({ activity });
  },
  setCaptions: (captions) =>
    set({
      captions,
      captionLines: captions ? get().captionLines : NO_CAPTIONS,
    }),
  pushCaptionLine: (line) => {
    if (!get().captions) return;
    const lines = get().captionLines;
    const last = lines.at(-1);
    // Deltas of one utterance extend its line; a change of speaker starts one.
    const next =
      last !== undefined && last.direction === line.direction
        ? [...lines.slice(0, -1), { ...last, text: last.text + line.text }]
        : [...lines, { ...line, id: (last?.id ?? 0) + 1 }];
    set({ captionLines: next.slice(-CAPTION_LINES_KEPT) });
  },
  setMuted: (muted) => set({ muted }),
  setDriver: (driver) => set({ driver }),
  retireSignIn: () => {
    const signIn = get().signIn + 1;
    if (get().phase !== "idle") {
      set({ signIn });
      return;
    }
    set({
      signIn,
      endReason: null,
      refusal: null,
      callTitle: null,
      placedFrom: null,
      landingDraftId: null,
    });
  },
  claimLastCallForSignIn: (signIn) => {
    if (get().signIn !== signIn) return;
    set({ lastCallSignIn: signIn });
  },
}));

/**
 * Whether what the last call left (its line, title and placement) is the
 * current sign-in's to see. Every surface that draws any
 * of it reads it through here, so a line from one sign-in is never drawn
 * under the next, whatever order the retirement and a late write arrive in.
 */
export function ownsLastCall(state: VoiceSessionState): boolean {
  return state.lastCallSignIn === state.signIn;
}

/** The account whose bearer this window holds, `null` for none. */
function bearerAccountOf(state: AuthState): string | null {
  return admitsLocalPlane(state.status)
    ? (state.contextMetadata?.userId ?? null)
    : null;
}

/**
 * One listener for the window, installed at import: the sign-in moves at the
 * auth-store write itself, with nothing mounted, so a lost sign-in or a
 * switch of account is never missed and the shell's unmount, the call
 * controller's own switch handling and a late answer to a dial are all judged
 * against the sign-in already current.
 *
 * A call belongs to the sign-in it was placed under, and that sign-in ends
 * when this window's bearer goes, for whatever reason, or another account
 * takes the window. The store holds no bearer, but its status tracks one:
 * `AuthService` commits a null bearer only in `applySignedOut`, which then
 * projects `signed-out` (sign-out, a credentials read fault, a failed
 * attempt, the no-local-host verdict fallback), and in `dispose`, which ends
 * the window's auth runtime and projects nothing. Every `signed-out` comes
 * from that commit, whatever its cause. `signing-in` keeps the bearer, so the
 * projection after it decides. A same-account bearer replacement does not
 * move the store and keeps the sign-in, so a rotation by another window or
 * the CLI leaves a live call running.
 *
 * It is subscribed at import and never unsubscribed. The call controller
 * imports this module and subscribes its own auth-store listener (through
 * the auth service) only when it mounts, so in every notification the
 * sign-in has moved before the controller looks. A new identity generation
 * in the auth service writes no auth store and moves nothing here.
 */
let heldAccount = bearerAccountOf(useAuthStore.getState());
useAuthStore.subscribe((state) => {
  if (state.status === "signing-in") return;
  const next = bearerAccountOf(state);
  const ended = heldAccount !== null && next !== heldAccount;
  heldAccount = next;
  if (ended) useVoiceSessionStore.getState().retireSignIn();
});
