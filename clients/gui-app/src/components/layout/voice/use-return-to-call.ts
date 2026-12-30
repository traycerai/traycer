import { useNavigate } from "@tanstack/react-router";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { routeNotificationForHost } from "@/lib/notifications";
import { yieldFullscreen } from "@/lib/sandbox/overlay-owner";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * Opens the chat the call was placed from, on its own computer, as a
 * notification about that chat does: a tile already showing it takes the
 * focus, and its task opens when none does.
 */
export function useReturnToCall(): () => void {
  const navigate = useNavigate();
  const effectiveHostId = useEffectiveHostId();
  return () => {
    const { placedFrom, landingDraftId } = useVoiceSessionStore.getState();
    if (landingDraftId !== null) {
      yieldFullscreen();
      if (
        useLandingDraftStore
          .getState()
          .drafts.some(({ id }) => id === landingDraftId)
      )
        openLandingDraft(navigate, landingDraftId);
      else void navigate({ to: "/" });
      return;
    }
    if (placedFrom === null) return;
    // A raised surface would stay over the conversation.
    yieldFullscreen();
    routeNotificationForHost(
      navigate,
      {
        kind: "chat",
        epicId: placedFrom.epicId,
        chatId: placedFrom.chatId,
        hostId: placedFrom.hostId,
        messageId: undefined,
        eventId: undefined,
      },
      Date.now(),
      { originHostId: placedFrom.hostId, effectiveHostId },
    );
  };
}
