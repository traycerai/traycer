import { useState, type ReactNode } from "react";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import {
  INVITATION_GONE,
  inviteAcceptTitle,
} from "@/components/settings/members/copy";
import { dataHandlingNoticeText } from "@/components/settings/members/data-handling-notice-text";
import { InviteAcceptGrant } from "@/components/settings/members/invite-accept";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useEnvironmentInvitationAcceptMutation } from "@/hooks/environment/use-environment-invitations";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/**
 * The Environment dropdown's `Review` on an invited team: the grant, the
 * seat line and Accept. Accepting joins the team and picks it, as the act of
 * the Accept press: a pick made while the answer is on its way stays, and
 * the membership still finishes. An invitation withdrawn meanwhile says so
 * instead.
 */
export function InviteAcceptDialog(props: {
  readonly invitation: EnvironmentInvitation | null;
  readonly onClose: () => void;
  /** The team is joined; the dialog has picked it if nothing was picked since. */
  readonly onAccepted: () => void;
}): ReactNode {
  const accept = useEnvironmentInvitationAcceptMutation();
  const [gone, setGone] = useState(false);
  const invitation = props.invitation;
  const close = (open: boolean): void => {
    if (open) return;
    setGone(false);
    props.onClose();
  };
  const submit = (): void => {
    if (invitation === null) return;
    const { environmentId } = invitation;
    const act = useSettingsEnvironmentPickStore.getState().startFollow();
    accept.mutate(
      { environmentId },
      {
        onSuccess: (response) => {
          if (response.outcome === "not_found") {
            setGone(true);
            return;
          }
          setGone(false);
          useSettingsEnvironmentPickStore
            .getState()
            .followPick(act, { kind: "team", environmentId });
          props.onAccepted();
        },
      },
    );
  };
  return (
    <Dialog open={invitation !== null} onOpenChange={close}>
      {invitation === null ? null : (
        <DialogContent
          className="sm:max-w-lg"
          data-testid="invite-accept-dialog"
        >
          <DialogHeader>
            <DialogTitle>{inviteAcceptTitle(invitation.teamName)}</DialogTitle>
            <DialogDescription className="sr-only">
              {inviteAcceptTitle(invitation.teamName)}
            </DialogDescription>
          </DialogHeader>
          {gone ? (
            <p
              className="max-w-[72ch] text-ui-sm text-destructive"
              data-testid="invite-accept-gone"
              role="status"
            >
              {INVITATION_GONE}
            </p>
          ) : (
            <InviteAcceptGrant
              role={invitation.role}
              noticeText={dataHandlingNoticeText()}
              paidPlan={invitation.paidPlan}
              accepting={accept.isPending}
              onAccept={submit}
            />
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
