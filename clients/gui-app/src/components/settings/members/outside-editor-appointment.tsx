import { useState } from "react";
import type { Discovery } from "@traycer/protocol/environment/environment-operations";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import {
  operationIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { VacantEnvironment } from "./environment-members";
import { ChoosePerson } from "./choose-person";
import { PeopleFailure } from "./people-dialog";
import {
  negotiated,
  usePeopleIdentity,
  usePeopleWrite,
  useTeamSeat,
} from "./people-service";

type Props = {
  teamId: string;
  entry: Pick<Discovery, "environmentId" | "name" | "capabilities">;
};

export function OutsideEditorAppointment(props: Props) {
  const identity = usePeopleIdentity();
  if (
    !identity ||
    identity.actingEnvironmentId ||
    !props.entry.capabilities.includes("appointEditor") ||
    !negotiated(identity, "scoped.environment.request") ||
    !negotiated(identity, "scoped.environment.members")
  )
    return null;
  return (
    <Appoint
      key={JSON.stringify([
        identity.userId,
        identity.actingEnvironmentId,
        props.teamId,
        props.entry.environmentId,
      ])}
      {...props}
      identity={identity}
    />
  );
}

function Appoint({
  teamId,
  entry,
  identity,
}: Props & { identity: DirectoryIdentity }) {
  const scope = useTeamSeat(identity, teamId);
  const [open, setOpen] = useState(false);
  const write = usePeopleWrite(identity);
  if (!scope) return null;
  const close = () => setOpen(false);
  const choose = (seatId: string) => {
    void write
      .run({
        method: "scoped.environment.request",
        path: environmentPath(entry.environmentId) + "/discovery",
        payload: {
          ...operationIdentity(identity, scope.owner),
          kind: "appointEditor",
          environmentId: entry.environmentId,
          seatId,
        },
      })
      .then(close, () => undefined);
  };
  const retry = write.retry;
  return (
    <>
      <VacantEnvironment
        name={entry.name}
        team={scope.team}
        onAppoint={() => setOpen(true)}
      />
      {open ? (
        <ChoosePerson
          scope={scope}
          name={entry.name}
          appointment
          exclude={new Set<string>()}
          busy={write.busy}
          onClose={close}
          onChoose={choose}
          failure={
            write.error ? (
              <PeopleFailure
                retry={
                  retry ? () => void retry().then(close, () => undefined) : null
                }
              />
            ) : null
          }
        />
      ) : null}
    </>
  );
}
