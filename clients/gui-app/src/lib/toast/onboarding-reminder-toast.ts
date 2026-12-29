import { toast } from "sonner";
import { create } from "zustand";

export const ONBOARDING_REMINDER_TOAST_ID = "traycer-getting-started";
/**
 * The move's invitation, under an id of its own: it is not the reminder's
 * other wording, and a reminder shown later must never stand in its place.
 */
export const MOVE_INVITATION_TOAST_ID = "traycer-move-invitation";
let identityGeneration = 0;
const useInvitation = create(() => ({ outstanding: false }));

/** A retained reminder's actions expire with the identity that created it. */
export function captureOnboardingReminderIdentity(): () => boolean {
  const captured = identityGeneration;
  return () => captured === identityGeneration;
}

/**
 * Whether a move invitation is on screen with no answer from the person yet.
 *
 * It lives beside the toast's own identity rather than in the component that
 * published it, because the toast outlives that component: the Start page is
 * left and comes back, and the invitation stays up throughout. A reminder
 * mounted in between must still know it is not its turn.
 */
export function moveInvitationIsOutstanding(): boolean {
  return useInvitation.getState().outstanding;
}

/** {@link moveInvitationIsOutstanding}, for a component to follow. */
export function useMoveInvitationIsOutstanding(): boolean {
  return useInvitation((state) => state.outstanding);
}

/** The invitation is up. */
export function markMoveInvitationShown(): void {
  useInvitation.setState({ outstanding: true });
}

/** The person answered it: pressed it, said Not now, or ×'d it. */
export function markMoveInvitationAnswered(): void {
  useInvitation.setState({ outstanding: false });
}

/** Navigation retains the reminder; identity teardown retires it and its actions. */
export function retireOnboardingReminder(): void {
  identityGeneration += 1;
  useInvitation.setState({ outstanding: false });
  toast.dismiss(ONBOARDING_REMINDER_TOAST_ID);
  toast.dismiss(MOVE_INVITATION_TOAST_ID);
}
