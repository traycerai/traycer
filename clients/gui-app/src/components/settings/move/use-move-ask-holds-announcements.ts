import { useThisComputer } from "@/components/settings/move/this-computer";
import { useMoveInvitation } from "@/components/settings/move/use-move-invitation";
import { useMoveInvitationIsOutstanding } from "@/lib/toast/onboarding-reminder-toast";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";

/**
 * Whether this computer's move ask holds the feature announcements back: one
 * ask at a time, as they already wait for the tour and the first-task guide.
 *
 * The ask is owed while `useMoveInvitation` says so or is still reading, stands
 * while its invitation is up, whatever is read meanwhile, and goes on while the
 * move sheet is open. Without the hold, a person who skips the tour gets
 * an announcement beside the move note, and following the note opens the
 * sheet with the announcement over its footer: the toaster paints at the
 * same bottom-right corner, above every sheet (`components/ui/sonner.tsx`).
 *
 * Held, never dropped: the announcement's claim is not taken while held, so
 * it shows once the move is answered and the sheet closes. A computer that
 * is not asked holds nothing: the sign-ins an announcement offers to import can
 * be what the invitation waits for.
 */
export function useMoveAskHoldsAnnouncements(enabled: boolean): boolean {
  const computer = useThisComputer();
  const invitation = useMoveInvitation(computer, enabled);
  const invitationIsUp = useMoveInvitationIsOutstanding();
  const sheetOpen = useMoveSheetStore((state) => state.target !== null);
  const onePlanOpen = useOnePlanMoveStore((state) => state.request !== null);
  if (sheetOpen || onePlanOpen) return true;
  if (enabled && invitationIsUp) return true;
  return invitation !== "not_asked";
}
