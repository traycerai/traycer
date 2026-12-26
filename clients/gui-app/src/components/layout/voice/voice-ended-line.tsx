import type { ReactNode } from "react";
import { X } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useVoiceMicrophoneSettingsMutation } from "@/hooks/voice/use-voice-session-mutations";
import { useOpenLink } from "@/lib/links/open-link";
import {
  callOutcomeLine,
  callOutcomeNeedsCredits,
} from "@/lib/voice/call-outcome-line";
import {
  ownsLastCall,
  useVoiceSessionStore,
} from "@/stores/voice/voice-session-store";

/**
 * The line about how the last call went, with Dismiss. What the person can do
 * about it sits beside the words. Drawn in the message box the call was placed
 * from, where a call that ended while the app was in the background says so on
 * return.
 */
export function VoiceOutcomeLine(): ReactNode {
  const line = useVoiceSessionStore(callOutcomeLine);
  const needsCredits = useVoiceSessionStore(callOutcomeNeedsCredits);
  const refusal = useVoiceSessionStore((s) => s.refusal);
  const owned = useVoiceSessionStore(ownsLastCall);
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
        {line}
      </span>
      {needsCredits ? <GetCreditsButton /> : null}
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
