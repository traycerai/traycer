import { useThisComputer } from "@/components/settings/move/this-computer";
import { useMoveInvitation } from "@/components/settings/move/use-move-invitation";
import { useMoveInvitationIsOutstanding } from "@/lib/toast/onboarding-reminder-toast";
import { useMoveSheetOpen } from "@/hooks/settings/use-move-sheet-open";

/**
 * An open sheet always blocks announcements because toasts cover the footer.
 * When enabled, also wait for pending or active invitations. Earlier offers
 * stay mounted but hidden in OfferToastContent during the interruption.
 * When no invitation is due, allow offers to import the sign-ins that
 * can make the invitation possible.
 */
export function useMoveAskHoldsAnnouncements(enabled: boolean): boolean {
  const computer = useThisComputer();
  const invitation = useMoveInvitation(computer, enabled);
  const invitationIsUp = useMoveInvitationIsOutstanding();
  const sheetOpen = useMoveSheetOpen();
  if (sheetOpen) return true;
  if (enabled && invitationIsUp) return true;
  return invitation !== "not_asked";
}
