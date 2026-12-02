import type { ReactNode } from "react";
import { X } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useVoiceMicrophoneSettingsMutation } from "@/hooks/voice/use-voice-session-mutations";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import {
  ownsLastCall,
  useVoiceSessionStore,
  type VoiceEndReason,
  type VoiceRefusal,
} from "@/stores/voice/voice-session-store";

/**
 * Where the line is drawn: `composer` in the message box the call was placed
 * from, in place of its field; `bar` as a band of its own under the phone's
 * header; `view` in the phone's call view, its ended state.
 */
export type VoiceOutcomeLineSurface = "composer" | "bar" | "view";

/**
 * The one line about how the last call went, with Dismiss: why it ended, or
 * that it never began, which is not an ending. What the person can do about
 * it sits beside the words. Drawn by the message box's call bar on desktop and
 * by the call view and the bar on the phone, where a call that ended in the background says so
 * on return.
 */
export function VoiceOutcomeLine(props: {
  readonly surface: VoiceOutcomeLineSurface;
}): ReactNode {
  const refusal = useVoiceSessionStore((s) => s.refusal);
  const endReason = useVoiceSessionStore((s) => s.endReason);
  const pausedCopy = useVoiceSessionStore((s) => s.pausedCopy);
  const callTitle = useVoiceSessionStore((s) => s.callTitle);
  const owned = useVoiceSessionStore(ownsLastCall);
  const clearRefusal = useVoiceSessionStore((s) => s.clearRefusal);
  const clearEndReason = useVoiceSessionStore((s) => s.clearEndReason);
  if (!owned) return null;
  if (refusal !== null) {
    return (
      <OutcomeFrame
        state="refused"
        surface={props.surface}
        line={
          refusal === "paused" && pausedCopy !== null
            ? pausedCopy
            : refusalLine(refusal, callTitle ?? "the bot")
        }
        onDismiss={clearRefusal}
      >
        {refusal === "credits" ? <GetCreditsButton /> : null}
        {refusal === "microphone-denied" ? <MicrophoneSettingsButton /> : null}
      </OutcomeFrame>
    );
  }
  if (endReason === null) return null;
  return (
    <OutcomeFrame
      state="ended"
      surface={props.surface}
      line={endedLine(endReason, callTitle ?? "The bot")}
      onDismiss={clearEndReason}
    >
      {endReason === "credits" ? <GetCreditsButton /> : null}
    </OutcomeFrame>
  );
}

function OutcomeFrame(props: {
  readonly state: "ended" | "refused";
  readonly surface: VoiceOutcomeLineSurface;
  readonly line: string;
  readonly onDismiss: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <output
      data-testid="voice-outcome"
      data-state={props.state}
      className={cn(
        "flex items-center gap-2 text-ui-xs text-muted-foreground",
        props.surface === "composer" && "w-full min-w-0",
        props.surface === "bar" &&
          "w-full border-b border-border bg-background px-3 py-1.5",
        props.surface === "view" && "w-full text-ui-sm",
      )}
    >
      <span
        className={cn("min-w-0 flex-1", props.surface !== "view" && "truncate")}
        data-testid="voice-outcome-line"
      >
        {props.line}
      </span>
      {props.children}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        data-testid="voice-outcome-dismiss"
        onClick={props.onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </output>
  );
}

/** The billing page of the account the app has selected. */
function GetCreditsButton(): ReactNode {
  const billingUrl = usePlatformBillingUrl();
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      data-testid="voice-outcome-get-credits"
      onClick={(event) => void openLink(billingUrl, "account", event)}
    >
      Get credits
    </Button>
  );
}

/** A refused microphone's way out: the OS settings page, the only place it is undone. */
function MicrophoneSettingsButton(): ReactNode {
  const openSettings = useVoiceMicrophoneSettingsMutation();
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      data-testid="voice-outcome-microphone-settings"
      disabled={openSettings.isPending}
      onClick={() => openSettings.mutate()}
    >
      Open Settings
      {openSettings.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}

function refusalLine(refusal: VoiceRefusal, botTitle: string): string {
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
    case "paused":
      return "This bot is paused.";
    case "update":
      return `Calls need an update on ${botTitle}'s host.`;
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
