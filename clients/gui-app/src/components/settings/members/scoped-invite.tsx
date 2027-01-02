import { useState } from "react";
import type {
  EnvironmentInviteOptions,
  EnvironmentInviteRequest,
} from "@traycer/protocol/environment/environment-operations";
import { environmentInviteOptionsSchema } from "@traycer/protocol/environment/operation-codecs";
import { sameOwner } from "@traycer/protocol/environment/directory";
import { operationIdentity } from "@/hooks/environment/scoped-authn";
import type { EnvironmentRole } from "./environment-members";

import { Checkbox } from "@/components/ui/checkbox";
import { RoleSelect } from "./environment-members";
import { PeopleFailure } from "./people-dialog";
import {
  teamPath,
  PendingOperation,
  StalePreview,
  useRefreshPeople,
  usePeopleRead,
  usePeopleWrite,
  type PeopleScope,
} from "./people-service";
import { invitationChoices } from "./people-intent";
import { InviteDialog } from "./invite-dialog";
import { InviteSeatLine } from "./invite-seat-line";

import type { TeamRole, MembersInviteOutcome } from "./types";

function Destinations(props: {
  team: string;
  role: TeamRole;
  options: EnvironmentInviteOptions;
  chosen: ReadonlyMap<string, EnvironmentRole>;
  choose: (id: string, role: EnvironmentRole | null) => void;
}) {
  const implied = props.role === "viewer" ? "Viewer" : "Editor";
  return (
    <section className="grid gap-2 text-ui-sm">
      <h3 className="font-medium">Environments in {props.team}</h3>
      <p className="text-ui-xs text-muted-foreground">
        Choose Editor or Viewer for each environment. Editors can add and remove
        people and answer join requests.
      </p>
      {props.options.options.map(
        ({ destination, name, automatic, editable }) => {
          const id = destination.environmentId;
          const chosen = editable ? props.chosen.get(id) : undefined;
          const selected = automatic || Boolean(chosen);
          return (
            <div
              key={id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={selected}
                  disabled={automatic || !editable}
                  onCheckedChange={(checked) =>
                    props.choose(id, checked === true ? implied : null)
                  }
                />
                {name}
              </label>
              {selected && editable ? (
                <RoleSelect
                  name={name}
                  role={chosen ?? implied}
                  onChange={(role) => props.choose(id, role)}
                />
              ) : null}
              {selected && !editable ? implied : null}
              {automatic ? (
                <p className="w-full text-ui-xs text-muted-foreground">
                  Everyone in {props.team} joins {name}.
                </p>
              ) : null}
              {!automatic && !editable ? (
                <p className="w-full text-ui-xs text-muted-foreground">
                  Only {name} Editors can add people.
                </p>
              ) : null}
            </div>
          );
        },
      )}
    </section>
  );
}

const roles = { admin: "ADMIN", editor: "EDITOR", viewer: "VIEWER" } as const;

function validDestinations(
  options: EnvironmentInviteOptions,
  scope: PeopleScope,
) {
  const ids = new Set<string>();
  for (const { destination } of options.options) {
    if (
      !sameOwner(destination.owner, scope.owner.owner) ||
      destination.directoryRevision !== scope.owner.directoryRevision ||
      ids.has(destination.environmentId)
    )
      return false;
    ids.add(destination.environmentId);
  }
  return true;
}

export function ScopedInvite({
  environmentId,
  scope,
  close,
}: {
  environmentId: string;
  scope: PeopleScope;
  close: () => void;
}) {
  const { identity, team, owner, teamId } = scope;
  const [chosen, setChosen] = useState(new Map<string, EnvironmentRole>());
  const path = teamPath(teamId) + "/invite";
  const query = usePeopleRead(
    identity,
    "scoped.environment.invite",
    path,
    environmentInviteOptionsSchema,
  );
  const write = usePeopleWrite(identity);
  const refresh = useRefreshPeople(identity);
  const options = query.data;
  const retry = write.retry;
  const valid =
    options &&
    !query.isError &&
    options.teamId === teamId &&
    options.directoryRevision === owner.directoryRevision &&
    validDestinations(options, scope);
  const reload = () =>
    void refresh()
      .then(write.reset)
      .catch(() => undefined);
  const original = identity.directory.authorized.find(
    (row) => row.isDefault && sameOwner(row.owner, owner.owner),
  );
  const choose = (id: string, role: EnvironmentRole | null) => {
    const next = new Map(chosen);
    if (role) next.set(id, role);
    else next.delete(id);
    setChosen(next);
  };
  const invite = async ({
    role,
    email,
  }: {
    role: TeamRole;
    email: string;
  }): Promise<MembersInviteOutcome | null> => {
    if (!valid || write.stale || retry) return null;
    const choices = invitationChoices(
      options,
      role,
      chosen,
      original?.environmentId ?? null,
    );
    const payload: EnvironmentInviteRequest = {
      ...operationIdentity(identity, owner),
      teamId,
      expectedDirectoryRevision: options.directoryRevision,
      paymentMethodId: null,
      recipients: [{ email, role: roles[role], choices }],
    };
    try {
      await write.run({ method: "scoped.environment.invite", path, payload });
      return { outcome: "sent", seatDelta: null };
    } catch (error) {
      if (error instanceof StalePreview || error instanceof PendingOperation)
        return null;
      return { outcome: "failed" };
    }
  };
  return (
    <InviteDialog
      open
      teamName={team}
      busy={write.busy}
      blocked={!valid || write.stale || Boolean(retry)}
      onOpenChange={(open) => {
        if (!open && !write.busy) close();
      }}
      onInvite={invite}
      seatLine={
        <InviteSeatLine
          key={owner.directoryRevision}
          environmentId={environmentId}
        />
      }
      renderDestinations={(role) => {
        if (retry)
          return (
            <PeopleFailure
              retry={() => void retry().then(close, () => undefined)}
            />
          );
        if (write.stale) return <PeopleFailure retry={reload} />;
        if (!valid)
          return query.isPending ? (
            <div aria-busy />
          ) : (
            <PeopleFailure retry={reload} />
          );
        return (
          <Destinations
            team={team}
            role={role}
            options={options}
            chosen={chosen}
            choose={choose}
          />
        );
      }}
    />
  );
}
