import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLiveFlag } from "../environment/configuration-source";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  environmentPendingInvitationSchema,
  invitationLandingSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  EnvironmentAcceptRequest,
  EnvironmentPendingInvitation,
} from "@traycer/protocol/environment/environment-operations";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import {
  scopedAuthn,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SettingsPageLoading } from "../settings-page-loading";
import { INVITATION_GONE, inviteAcceptTitle } from "./copy";
import { dataHandlingNoticeText } from "./data-handling-notice-text";
import { InviteAcceptGrant } from "./invite-accept";
import { PeopleDialog, PeopleFailure } from "./people-dialog";
import { teamPath, usePeopleRead, useRefreshPeople } from "./people-service";
import { InvitationResult } from "./invitation-result";

type AcceptProps = {
  identity: DirectoryIdentity;
  pending: EnvironmentPendingInvitation;
  onClose: () => void;
  onAccepted: () => void;
};

function Accept({ identity, pending, onClose, onAccepted }: AcceptProps) {
  const source = useEnvironmentCloud();
  const refresh = useRefreshPeople(identity);
  const { teamId, seatId, invitationId, teamName, role, paidPlan } = pending;
  // A replay needs the original body. Status alone cannot return the landing.
  const [payload] = useState<EnvironmentAcceptRequest>(() => ({
    operationId: crypto.randomUUID(),
    fingerprint: crypto.randomUUID(),
    teamId,
    seatId,
    invitationId,
    actor: {
      personId: identity.userId,
      actingAs: identity.actingEnvironmentId ?? null,
      seatId,
    },
  }));
  const slot = useWriteSlot<"accept">();
  const current = useLiveFlag(!identity.actingEnvironmentId);
  const accept = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async () => {
      if (!current()) throw new Error(SETTINGS_REFUSED_MESSAGE);
      const result = await scopedAuthn(openCloud(source), identity, {
        method: "scoped.environment.accept",
        path: teamPath(teamId) + "/accept",
        payload,
        schema: invitationLandingSchema,
      });
      if (
        result.invitationId !== invitationId ||
        result.seatId !== seatId ||
        result.teamId !== teamId
      )
        throw new Error(SETTINGS_REFUSED_MESSAGE);
      return result;
    },
    onSuccess: () => refresh().catch(() => undefined),
  });
  const gone =
    accept.error instanceof EnvironmentCloudError &&
    accept.error.kind === "invalid";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !accept.isPending) {
          if (accept.isSuccess) onAccepted();
          else onClose();
        }
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        {accept.isSuccess ? (
          <InvitationResult
            identity={identity}
            pending={pending}
            landing={accept.data}
            onClose={onAccepted}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{inviteAcceptTitle(teamName)}</DialogTitle>
              <DialogDescription className="sr-only">
                {inviteAcceptTitle(teamName)}
              </DialogDescription>
            </DialogHeader>
            {gone ? (
              <p role="alert">{INVITATION_GONE}</p>
            ) : (
              <>
                {accept.isError ? <PeopleFailure retry={null} /> : null}
                <InviteAcceptGrant
                  scoped
                  role={role}
                  paidPlan={paidPlan}
                  noticeText={dataHandlingNoticeText()}
                  accepting={accept.isPending}
                  onAccept={() => {
                    const release = slot.take("accept");
                    if (release)
                      void accept
                        .mutateAsync()
                        .catch(() => undefined)
                        .finally(release);
                  }}
                />
              </>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Inbox({ identity }: { identity: DirectoryIdentity }) {
  const query = usePeopleRead(
    identity,
    "scoped.environment.accept",
    "api/v3/environments/invitations",
    environmentPendingInvitationSchema.array(),
  );
  const [pending, setPending] = useState<EnvironmentPendingInvitation | null>(
    null,
  );
  const close = () => setPending(null);
  return (
    <>
      {query.isError ? (
        <PeopleFailure retry={() => void query.refetch()} />
      ) : (
        query.data?.map((row) => (
          <div
            className="flex items-center justify-between gap-2 text-ui-sm"
            key={row.invitationId}
          >
            {row.teamName}
            <Button size="sm" variant="outline" onClick={() => setPending(row)}>
              Review
            </Button>
          </div>
        ))
      )}
      {pending ? (
        <Accept
          identity={identity}
          pending={pending}
          onAccepted={close}
          onClose={close}
        />
      ) : null}
    </>
  );
}

export function PendingEnvironmentInvitations({
  identity,
}: {
  identity: DirectoryIdentity;
}) {
  if (identity.actingEnvironmentId) return null;
  return (
    <Inbox
      key={JSON.stringify([identity.userId, identity.actingEnvironmentId])}
      identity={identity}
    />
  );
}

export function TeamInvitation(props: {
  identity: DirectoryIdentity;
  slug: string;
  onAccepted: () => void;
  onClose: () => void;
}) {
  const query = usePeopleRead(
    props.identity,
    "scoped.environment.accept",
    teamPath(props.slug) + "/pending",
    environmentPendingInvitationSchema,
  );
  const gone =
    query.error instanceof EnvironmentCloudError &&
    query.error.kind === "invalid";
  if (query.data?.teamName === props.slug)
    return (
      <Accept key={query.data.invitationId} {...props} pending={query.data} />
    );
  return (
    <PeopleDialog
      title={inviteAcceptTitle(props.slug)}
      description={props.slug}
      onClose={props.onClose}
    >
      {query.isPending ? <SettingsPageLoading /> : null}
      {gone ? <p role="alert">{INVITATION_GONE}</p> : null}
      {!query.isPending && !gone ? (
        <PeopleFailure retry={() => void query.refetch()} />
      ) : null}
    </PeopleDialog>
  );
}
