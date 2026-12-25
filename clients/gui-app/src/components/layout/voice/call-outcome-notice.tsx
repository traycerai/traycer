import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";
import { useReturnToCall } from "@/components/layout/voice/use-return-to-call";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useOpenLink } from "@/lib/links/open-link";
import { onceNothingRaised } from "@/lib/sandbox/overlay-owner";
import {
  callOutcomeLine,
  callOutcomeNeedsCredits,
} from "@/lib/voice/call-outcome-line";
import { callInBoxOnScreen } from "@/stores/voice/call-bar-on-screen-store";
import {
  ownsLastCall,
  useVoiceSessionStore,
} from "@/stores/voice/voice-session-store";

/**
 * Says how a call went when it stopped by itself with no message box on screen
 * to say so. A press returns to the conversation, whose box keeps the line.
 */
export function CallOutcomeNotice(): null {
  const returnToCall = useReturnToCall();
  const billingUrl = usePlatformBillingUrl();
  const openLink = useOpenLink();

  const showOutcomeOf = useEffectEvent((sessionToken: number) => {
    const state = useVoiceSessionStore.getState();
    const line = callOutcomeLine(state);
    if (
      line === null ||
      state.sessionToken !== sessionToken ||
      !ownsLastCall(state)
    ) {
      return;
    }
    const id = toast(
      <button
        type="button"
        data-notification-toast-action=""
        aria-label={`${line} Return to the conversation.`}
        className="min-w-0 text-left"
        onClick={() => {
          toast.dismiss(id);
          returnToCall();
        }}
      >
        {line}
      </button>,
      {
        action: callOutcomeNeedsCredits(state)
          ? {
              label: "Get credits",
              onClick: (event) => void openLink(billingUrl, "account", event),
            }
          : undefined,
      },
    );
  });

  useEffect(() => {
    let stopWaiting = (): void => undefined;
    const unsubscribe = useVoiceSessionStore.subscribe((state, previous) => {
      if (state.phase !== "idle" || previous.phase === "idle") return;
      // Read before the box trades its call bar for the line.
      if (callInBoxOnScreen()) return;
      stopWaiting();
      // A raised surface covers the notice too.
      stopWaiting = onceNothingRaised(() => showOutcomeOf(state.sessionToken));
    });
    return () => {
      unsubscribe();
      stopWaiting();
    };
  }, []);

  return null;
}
