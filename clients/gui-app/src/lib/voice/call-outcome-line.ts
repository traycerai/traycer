import type {
  VoiceEndReason,
  VoiceRefusal,
  VoiceSessionState,
} from "@/stores/voice/voice-session-store";

type CallOutcome = Pick<
  VoiceSessionState,
  "refusal" | "endReason" | "callTitle"
>;

/**
 * The one line about how the last call went: why it ended, or that it never
 * began, which is not an ending. `null` with nothing to say, as after an End
 * the person pressed.
 */
export function callOutcomeLine(outcome: CallOutcome): string | null {
  if (outcome.refusal !== null) return refusalLine(outcome.refusal);
  if (outcome.endReason === null) return null;
  return endedLine(outcome.endReason, outcome.callTitle ?? "The bot");
}

/** Whether credits are what the call went without. */
export function callOutcomeNeedsCredits(outcome: CallOutcome): boolean {
  return outcome.refusal === "credits" || outcome.endReason === "credits";
}

function refusalLine(refusal: VoiceRefusal): string {
  switch (refusal) {
    case "credits":
      return "Calls need credits.";
    case "microphone":
      return "Call did not start: the microphone is not available.";
    case "microphone-denied":
      return "Calls need the microphone. Allow it in Settings.";
    case "playback":
      return "Call did not start: the sound could not be played.";
    case "unavailable":
      return "Call did not start. Try again in a moment.";
    case "voice-unconfirmed":
      return VOICE_UNCONFIRMED_LINE;
    case "session-changed":
      return SESSION_CHANGED_LINE;
    case "calls-unavailable":
      return "Calls are not available right now.";
  }
}

const VOICE_UNCONFIRMED_LINE =
  "We couldn't confirm the call's voice. Please start a new call.";
const SESSION_CHANGED_LINE =
  "The call's sign-in session changed. Start a new call to continue.";

function endedLine(reason: VoiceEndReason, botTitle: string): string {
  switch (reason) {
    case "credits":
      return "Call ended: out of credits.";
    case "connection":
      return "Call ended: connection lost.";
    case "locked":
      return "Call ended: the screen locked.";
    case "background":
      return "Call ended when you left the app.";
    case "interrupted":
      return "Call ended: a call or another app took the microphone.";
    case "playback":
      return "Call ended: the sound could not be played.";
    case "account":
      return "Call ended when you switched accounts.";
    case "unreachable":
      return `Call ended: ${botTitle} can't be reached right now.`;
    case "voice-unavailable":
      return "This call's voice is no longer available. Start a new call to choose another.";
    case "voice-unconfirmed":
      return VOICE_UNCONFIRMED_LINE;
    case "session-changed":
      return SESSION_CHANGED_LINE;
    case "ended":
      return "Call ended.";
  }
}
