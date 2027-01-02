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

import {
  directoryWithoutPeople,
  negotiated,
  usePeopleIdentity,
  useScopedPeople,
} from "./people-service";
import { TeamInvitation } from "./pending-environment-invitations";
import { PeopleDialog, PeopleFailure } from "./people-dialog";

type Props = {
  readonly invitation: EnvironmentInvitation | null;
  readonly onClose: () => void;
  readonly onAccepted: () => void;
};

export function InviteAcceptDialog(props: Props): ReactNode {
  const identity = usePeopleIdentity();
  const scoped = useScopedPeople();
  if (!scoped) return <InvitationReview {...props} allowLegacyAccept />;
  if (
    identity &&
    !identity.actingEnvironmentId &&
    !negotiated(identity, "scoped.environment.accept")
  )
    // Pending seats are absent from the accepted directory. The legacy
    // inbox itself filters to compatible Default invitations.
    return (
      <InvitationReview
        {...props}
        allowLegacyAccept={directoryWithoutPeople(identity)}
      />
    );
  if (!props.invitation) return null;
  const slug = props.invitation.teamName;
  if (!identity || identity.actingEnvironmentId)
    return (
      <PeopleDialog
        title={inviteAcceptTitle(slug)}
        description={slug}
        onClose={props.onClose}
      >
        <PeopleFailure retry={null} />
      </PeopleDialog>
    );
  return (
    <TeamInvitation
      key={JSON.stringify([
        identity.userId,
        identity.actingEnvironmentId,
        slug,
      ])}
      identity={identity}
      slug={slug}
      onAccepted={props.onAccepted}
      onClose={props.onClose}
    />
  );
}

/**
 * The Environment dropdown's `Review` on an invited team: the grant, the
 * seat line and Accept. Accepting joins the team and picks it, as the act of
 * the Accept press: a pick made while the answer is on its way stays, and
 * the membership still finishes. An invitation withdrawn meanwhile says so
 * instead.
 */
function InvitationReview(
  props: Props & { allowLegacyAccept: boolean },
): ReactNode {
  const accept = useEnvironmentInvitationAcceptMutation();
  const [gone, setGone] = useState(false);
  const invitation = props.invitation;
  const close = (open: boolean): void => {
    if (open) return;
    setGone(false);
    props.onClose();
  };
  const submit = (): void => {
    if (!props.allowLegacyAccept || invitation === null) return;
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
          {!props.allowLegacyAccept ? <PeopleFailure retry={null} /> : null}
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
              onAccept={props.allowLegacyAccept ? submit : null}
            />
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
