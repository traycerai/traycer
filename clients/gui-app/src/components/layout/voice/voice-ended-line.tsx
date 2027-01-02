import type { ReactNode } from "react";
import { X } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useCallBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import {
  useBuyingOffer,
  useOpenBillingPage,
} from "@/hooks/buying/use-buying-offer";
import { useVoiceMicrophoneSettingsMutation } from "@/hooks/voice/use-voice-session-mutations";
import { creditLine } from "@/lib/buying/buying-offer";
import {
  callOutcomeLine,
  callOutcomeNeedsCredits,
} from "@/lib/voice/call-outcome-line";
import {
  ownsLastCall,
  useVoiceSessionStore,
} from "@/stores/voice/voice-session-store";

/**
 * Show the outcome in the originating composer, including on return from
 * the background.
 */
export function VoiceOutcomeLine(): ReactNode {
  const line = useVoiceSessionStore(callOutcomeLine);
  const needsCredits = useVoiceSessionStore(callOutcomeNeedsCredits);
  const refusal = useVoiceSessionStore((s) => s.refusal);
  const owned = useVoiceSessionStore(ownsLastCall);
  const offer = useBuyingOffer();
  const clearRefusal = useVoiceSessionStore((s) => s.clearRefusal);
  const clearEndReason = useVoiceSessionStore((s) => s.clearEndReason);
  if (!owned || line === null) return null;
  const refused = refusal !== null;
  return (
    <output
      data-testid="voice-outcome"
      data-state={refused ? "refused" : "ended"}
      className="flex min-w-0 flex-1 items-center gap-2 text-ui-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1" data-testid="voice-outcome-line">
        {needsCredits ? creditLine(line, null, offer) : line}
      </span>
      {needsCredits && offer === "link" ? <GetCreditsButton /> : null}
      {refusal === "microphone-denied" ? <MicrophoneSettingsButton /> : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        data-testid="voice-outcome-dismiss"
        onClick={refused ? clearRefusal : clearEndReason}
      >
        <X aria-hidden="true" />
      </Button>
    </output>
  );
}

function GetCreditsButton(): ReactNode {
  const billingUrl = useCallBillingUrl();
  const openBillingPage = useOpenBillingPage();
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      data-testid="voice-outcome-get-credits"
      onClick={(event) => openBillingPage(billingUrl, event)}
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
