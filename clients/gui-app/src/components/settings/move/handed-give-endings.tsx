import { useEffect, type ReactNode } from "react";
import { toast } from "sonner";
import { giveNotFinishedLine } from "@/components/settings/panels/team-give-copy";
import {
  useGiveAttempt,
  useStatusAnswersAtMount,
} from "@/components/settings/panels/use-give-attempt";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useHandedGivesStore,
  type HandedGive,
} from "@/stores/settings/handed-gives-store";

/**
 * The gives handed over by a card that unmounted before their ending was
 * known. Each is followed by the same rule the card follows. One that did not
 * finish is said once, in the dialog's words; one that did says nothing, since
 * its receipt belongs to the card.
 */
export function HandedGiveEndings(): ReactNode {
  const gives = useHandedGivesStore((state) => state.gives);
  return gives.map((give) => (
    <HandedGiveEnding key={give.holder} give={give} />
  ));
}

function HandedGiveEnding(props: { readonly give: HandedGive }): ReactNode {
  const { give } = props;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const signedIn = userId === give.userId;
  const client = useHostClientForHostId(give.hostId);
  const auth = useHostBinding()?.auth ?? null;
  const answersBefore = useStatusAnswersAtMount(client);
  const { confirmed, ended, unseen } = useGiveAttempt(
    client,
    signedIn
      ? {
          attemptId: give.attemptId,
          answersBefore,
          team: { environmentId: give.environmentId, teamId: give.teamId },
          auth,
          userId: give.userId,
          hostId: give.hostId,
        }
      : null,
  );
  useEffect(() => {
    // A give under another sign-in is not this person's to hear about.
    if (!signedIn) {
      useHandedGivesStore.getState().settle(give);
      return;
    }
    // A lost start that never began has no ending to wait for.
    if (!confirmed && !ended && !unseen) return;
    if (ended) toast.error(giveNotFinishedLine(give.teamLabel));
    useHandedGivesStore.getState().settle(give);
  }, [give, signedIn, confirmed, ended, unseen]);
  return null;
}
