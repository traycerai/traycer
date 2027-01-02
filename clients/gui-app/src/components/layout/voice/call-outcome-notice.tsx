import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";
import { useReturnToCall } from "@/components/layout/voice/use-return-to-call";
import { useCallBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import {
  useBuyingOffer,
  useOpenBillingPage,
} from "@/hooks/buying/use-buying-offer";
import { ADD_CREDIT_ON_WEBSITE } from "@/lib/buying/buying-offer";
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
 * Both go when the next call starts.
 */
export function CallOutcomeNotice(): null {
  const returnToCall = useReturnToCall();
  const billingUrl = useCallBillingUrl();
  const offer = useBuyingOffer();
  const openBillingPage = useOpenBillingPage();

  const showOutcomeOf = useEffectEvent((sessionToken: number) => {
    const state = useVoiceSessionStore.getState();
    const outcome = callOutcomeLine(state);
    if (
      outcome === null ||
      state.sessionToken !== sessionToken ||
      !ownsLastCall(state)
    ) {
      return null;
    }
    const needsCredits = callOutcomeNeedsCredits(state);
    const id = toast(
      <button
        type="button"
        data-notification-toast-action=""
        aria-label={`${outcome} Return to the conversation.`}
        className="min-w-0 text-left"
        onClick={() => {
          toast.dismiss(id);
          returnToCall();
        }}
      >
        {outcome}
      </button>,
      {
        // Beside the button, which leads to the conversation and not to buying.
        description:
          needsCredits && offer === "words" ? (
            <span data-toast-words-only="">{ADD_CREDIT_ON_WEBSITE}</span>
          ) : undefined,
        action:
          needsCredits && offer === "link"
            ? {
                label: "Get credits",
                onClick: (event) => openBillingPage(billingUrl, event),
              }
            : undefined,
      },
    );
    return id;
  });

  useEffect(() => {
    let stopWaiting = (): void => undefined;
    let shown: string | number | null = null;
    const unsubscribe = useVoiceSessionStore.subscribe((state, previous) => {
      const wasIdle = previous.phase === "idle";
      if (state.phase !== "idle") {
        // A press now would open the new call's conversation.
        if (wasIdle && shown !== null) toast.dismiss(shown);
        return;
      }
      if (wasIdle) return;
      // Read before the box trades its call bar for the line.
      if (callInBoxOnScreen()) return;
      stopWaiting();
      // A raised surface covers the notice too.
      stopWaiting = onceNothingRaised(() => {
        shown = showOutcomeOf(state.sessionToken);
      });
    });
    return () => {
      unsubscribe();
      stopWaiting();
    };
  }, []);

  return null;
}
