import type { ComponentProps, ReactNode } from "react";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import { useMoveSheetOpen } from "@/hooks/settings/use-move-sheet-open";
import {
  MOVE_INVITATION_TOAST_ID,
  useMoveInvitationIsOutstanding,
} from "@/lib/toast/onboarding-reminder-toast";
import { useOffersBehindSettings } from "@/lib/toast/offers-behind-settings";

/**
 * An offer nobody asked for. While Settings is on screen its whole card is
 * hidden (`sonner.css`), so it covers no control there. That neither answers
 * nor dismisses it: it stands again afterwards.
 */
export function OfferToastContent(
  props: ComponentProps<typeof ActionToastContent>,
): ReactNode {
  const settingsShown = useOffersBehindSettings((state) => state.behind);
  const invitationUp = useMoveInvitationIsOutstanding();
  const sheetOpen = useMoveSheetOpen();
  // An import may have been claimed before sign-in unlocked the invitation.
  // Keep the same toast mounted until the move finishes or is dismissed.
  const invitation =
    props.toastId === MOVE_INVITATION_TOAST_ID ||
    props.toastId.startsWith(`${MOVE_INVITATION_TOAST_ID}:`);
  const behind = settingsShown || (!invitation && (invitationUp || sheetOpen));
  return (
    <div
      data-offer-behind={behind}
      data-move-invitation={invitation || undefined}
    >
      <ActionToastContent {...props} />
    </div>
  );
}
