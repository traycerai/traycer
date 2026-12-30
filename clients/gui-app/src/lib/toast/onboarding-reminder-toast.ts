import { toast } from "sonner";
import { create } from "zustand";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

export const ONBOARDING_REMINDER_TOAST_ID = "traycer-getting-started";
export const MOVE_INVITATION_TOAST_ID = "traycer-move-invitation";

interface Publication {
  readonly id: string;
  readonly userId: string | null;
  readonly hostId: string | null;
}

const usePublications = create<{
  invitation: Publication | null;
  reminder: Publication | null;
}>(() => ({ invitation: null, reminder: null }));

let nextId = 0;

/** Sonner merges a reused id into the exiting card, including its onDismiss. */
export function publishOnboardingToast(
  kind: "invitation" | "reminder",
  userId: string | null,
  hostId: string | null,
) {
  const prefix =
    kind === "invitation"
      ? MOVE_INVITATION_TOAST_ID
      : ONBOARDING_REMINDER_TOAST_ID;
  const publication = { id: `${prefix}:${++nextId}`, userId, hostId };
  const previous = usePublications.getState()[kind];
  usePublications.setState({ [kind]: publication });
  if (previous !== null) toast.dismiss(previous.id);

  const current = (): boolean =>
    usePublications.getState()[kind] === publication;
  return {
    id: publication.id,
    current,
    retire: (): void => {
      if (!current()) return;
      usePublications.setState({ [kind]: null });
      toast.dismiss(publication.id);
    },
  };
}

export function useMoveInvitationPublication(): Publication | null {
  return usePublications((state) => state.invitation);
}

export function useMoveInvitationIsOutstanding(): boolean {
  return useMoveInvitationPublication() !== null;
}

/** A child's effect can already have published for the incoming account. */
export function retireOnboardingReminder(): void {
  const userId = signedInUserId(useAuthStore.getState());
  for (const kind of ["invitation", "reminder"] as const) {
    const card = usePublications.getState()[kind];
    if (card === null || (userId !== null && card.userId === userId)) continue;
    usePublications.setState({ [kind]: null });
    toast.dismiss(card.id);
  }
}
