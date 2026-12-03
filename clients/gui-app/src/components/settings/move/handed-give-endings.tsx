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
 * How a give whose card is not showing says its ending: the receipt's own
 * line when given, the dialog's not-finished line otherwise.
 */
function sayHandedGiveEnding(give: HandedGive, given: boolean): void {
  if (given) toast.success(give.line);
  else toast.error(giveNotFinishedLine(give.teamLabel));
}

/**
 * The gives handed over by a card that unmounted before their ending was
 * known. Each is followed by the same rule the card follows and said once.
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
  const { confirmed, ended } = useGiveAttempt(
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
    if (!confirmed && !ended) return;
    sayHandedGiveEnding(give, confirmed);
    useHandedGivesStore.getState().settle(give);
  }, [give, signedIn, confirmed, ended]);
  return null;
}
