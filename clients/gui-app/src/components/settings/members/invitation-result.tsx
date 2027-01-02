import type {
  Discovery,
  EnvironmentPendingInvitation,
  InvitationLanding,
} from "@traycer/protocol/environment/environment-operations";
import { discoveryListSchema } from "@traycer/protocol/environment/operation-codecs";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import {
  operationIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ROLE_LABELS } from "./copy";
import { PeopleFailure } from "./people-dialog";
import {
  negotiated,
  usePeopleWrite,
  usePeopleRead,
  useRefreshPeople,
  teamPath,
  useTeamSeat,
  type PeopleScope,
} from "./people-service";

function canRequestAccess(identity: DirectoryIdentity, row: Discovery) {
  return (
    !identity.actingEnvironmentId &&
    (row.ownRequest === "pending" || row.capabilities.includes("askToJoin")) &&
    negotiated(identity, "scoped.environment.request")
  );
}

export function RequestAccess({
  scope,
  row,
  omitted,
}: {
  scope: PeopleScope;
  row: Discovery;
  omitted: boolean;
}) {
  const { identity, owner } = scope;
  const write = usePeopleWrite(identity);
  const retry = write.retry;
  const pending = row.ownRequest === "pending";
  const askable = canRequestAccess(identity, row);
  if (!askable && !omitted && !row.capabilities.includes("discover"))
    return null;
  const submit = () => {
    const base = {
      ...operationIdentity(identity, owner),
      environmentId: row.environmentId,
    };
    void write
      .run({
        method: "scoped.environment.request",
        path: environmentPath(row.environmentId) + "/discovery",
        payload:
          row.ownRequest === "pending"
            ? { ...base, kind: "cancelRequest", requestId: row.ownRequestId }
            : { ...base, kind: "askToJoin" },
      })
      .catch(() => undefined);
  };
  return (
    <div className="grid gap-2 p-3">
      <p className="font-medium">{row.name}</p>
      {omitted ? (
        <p className="text-muted-foreground">
          {pending
            ? "The invitation changed before you joined. Your access is pending."
            : "The invitation changed before you joined."}
        </p>
      ) : null}
      {write.error ? (
        <PeopleFailure
          retry={retry ? () => void retry().catch(() => undefined) : null}
        />
      ) : null}
      {askable ? (
        <Button
          className="justify-self-end"
          variant="outline"
          size="sm"
          disabled={write.busy || Boolean(retry)}
          onClick={submit}
        >
          {pending ? "Cancel request" : "Ask to join"}
        </Button>
      ) : null}
    </div>
  );
}

type Props = {
  identity: DirectoryIdentity;
  pending: EnvironmentPendingInvitation;
  landing: InvitationLanding;
  onClose: () => void;
};

function Destinations({
  scope,
  landing,
  onClose,
}: {
  scope: PeopleScope;
  landing: InvitationLanding;
  onClose: () => void;
}) {
  const { identity, teamId } = scope;
  const query = usePeopleRead(
    identity,
    "scoped.directory.discovery",
    teamPath(teamId) + "/discovery",
    discoveryListSchema,
  );
  const outside = new Set(query.data?.map((row) => row.environmentId));
  const homes = identity.directory.authorized.filter(
    (row) =>
      !outside.has(row.environmentId) &&
      row.owner.kind === "team" &&
      row.owner.teamId === teamId &&
      row.capabilities.includes("read") &&
      row.directoryRevision === scope.owner.directoryRevision,
  );
  const open = (environmentId: string) => {
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId });
    onClose();
    navigateToSettingsSection("host");
  };
  const omitted = new Set(
    landing.results
      .filter((result) => result.kind === "omitted")
      .map((result) => result.environmentId),
  );
  const missing = Array.from(omitted).some(
    (id) => !query.data?.some((row) => row.environmentId === id),
  );
  return (
    <div className="divide-y divide-border rounded-xl border border-border text-ui-sm">
      {missing && !query.isFetching ? (
        <p className="p-3 text-muted-foreground">
          The invitation changed before you joined.
        </p>
      ) : null}
      {homes.length === 0 ? (
        <p className="p-3 font-medium">You&apos;re not in an environment yet</p>
      ) : null}
      {landing.results.map((result) => {
        if (result.kind !== "landed") return null;
        const home = homes.find(
          (row) => row.environmentId === result.environmentId,
        );
        if (!home) return null;
        return (
          <div key={home.environmentId} className="grid gap-2 p-3">
            <p className="font-medium">{home.name}</p>
            <p className="text-muted-foreground">
              {result.role === "editor"
                ? "You joined as an Editor."
                : "You joined as a Viewer."}
            </p>
            <Button
              className="justify-self-end"
              variant="outline"
              size="sm"
              onClick={() => open(home.environmentId)}
            >
              Open settings
            </Button>
          </div>
        );
      })}
      {query.isError ? (
        <PeopleFailure retry={() => void query.refetch()} />
      ) : (
        query.data?.map((row) => (
          <RequestAccess
            key={row.environmentId}
            scope={scope}
            row={row}
            omitted={omitted.has(row.environmentId)}
          />
        ))
      )}
    </div>
  );
}

export function InvitationResult({
  identity,
  pending,
  landing,
  onClose,
}: Props) {
  const scope = useTeamSeat(identity, pending.teamId);
  const refresh = useRefreshPeople(identity);
  return (
    <>
      <DialogHeader>
        <DialogTitle>You joined {pending.teamName}</DialogTitle>
        <DialogDescription>
          Your team role is {ROLE_LABELS[pending.role]}.
        </DialogDescription>
      </DialogHeader>
      {scope ? (
        <Destinations scope={scope} landing={landing} onClose={onClose} />
      ) : (
        <PeopleFailure retry={() => void refresh()} />
      )}
    </>
  );
}
