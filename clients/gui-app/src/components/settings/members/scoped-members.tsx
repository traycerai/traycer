import { SettingsPickerContext } from "../environments/settings-picker-context";
import { use, useState, type ReactNode } from "react";
import { SettingsPageLoading } from "../settings-page-loading";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import {
  rosterListSchema,
  joinRequestListSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  RosterMember,
  RequestAnswer,
} from "@traycer/protocol/environment/environment-operations";
import {
  operationIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { useDashboardPageOpener } from "@/components/settings/host-scope/use-dashboard-page-opener";
import { Button } from "@/components/ui/button";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { isTeamRole } from "./types";
import { INVITE_LABEL, MEMBER_UNLOADED, ROLE_LABELS } from "./copy";
import { seatsManagementUrl } from "./dashboard-urls";
import { ChoosePerson } from "./choose-person";
import {
  AccessRequest,
  EnvironmentMembers,
  type EnvironmentRole,
  type RosterPerson,
} from "./environment-members";
import { OutsideEditorAppointment } from "./outside-editor-appointment";
import { version } from "@/hooks/environment/environment-version";
import { PeopleDialog, PeopleFailure } from "./people-dialog";
import {
  negotiated,
  useTeamSeat,
  usePeopleRead,
  usePeopleWrite,
  type HomeEntry,
  type PeopleScope,
} from "./people-service";
import { RosterReview, type Review } from "./roster-preview";
import { ScopedInvite } from "./scoped-invite";

type Context = {
  entry: HomeEntry;
  scope: PeopleScope;
  home: JoinedEnvironment;
};
type Sheet = Review | "add" | { details: RosterPerson };

function memberRow(row: RosterMember): RosterPerson {
  const role = row.teamRole.toLowerCase();
  return {
    id: row.seatId,
    name: row.name ?? MEMBER_UNLOADED,
    teamRole: isTeamRole(role) ? ROLE_LABELS[role] : MEMBER_UNLOADED,
    role: row.role === "editor" ? "Editor" : "Viewer",
  };
}

export function ScopedMembersPanel({
  identity,
  environmentId,
  children,
}: {
  identity: DirectoryIdentity;
  environmentId: string;
  children?: ReactNode;
}) {
  const picker = use(SettingsPickerContext);
  const entry = identity.directory.authorized.find(
    (row) => row.environmentId === environmentId,
  );
  const scope = useTeamSeat(
    identity,
    entry?.owner.kind === "team" ? entry.owner.teamId : "",
  );
  if (
    picker?.selected.id !== environmentId ||
    !picker.selected.role ||
    !entry ||
    !scope ||
    entry.directoryRevision !== scope.owner.directoryRevision ||
    !entry.capabilities.includes("readPeople") ||
    !entry.capabilities.includes("read") ||
    !negotiated(identity, "scoped.environment.members")
  )
    return <PeopleFailure retry={null} />;
  const home: JoinedEnvironment = {
    id: environmentId,
    ownerId: scope.teamId,
    personal: false,
    generation: entry.generation,
    everyone: entry.audience === "everyone",
    name: entry.name,
    owner: scope.team,
    ownerCount: scope.owner.total,
    isDefault: entry.isDefault,
    role: entry.role === "editor" ? "Editor" : "Viewer",
    capabilities: entry.capabilities,
  };
  return (
    <>
      <Roster
        key={JSON.stringify([
          identity.userId,
          identity.actingEnvironmentId,
          scope.teamId,
          scope.owner.seatId,
          entry.environmentId,
          entry.generation,
        ])}
        entry={entry}
        scope={scope}
        home={home}
      />
      {children}
    </>
  );
}

function Requests({ scope, entry }: { scope: PeopleScope; entry: HomeEntry }) {
  const path = environmentPath(entry.environmentId) + "/requests";
  const query = usePeopleRead(
    scope.identity,
    "scoped.environment.request",
    path,
    joinRequestListSchema,
  );
  const write = usePeopleWrite(scope.identity);
  const requests =
    query.data?.filter(
      (row) =>
        row.environmentId === entry.environmentId && row.state === "pending",
    ) ?? [];
  const answer = (requestId: string, role: EnvironmentRole | null) => {
    if (!requests.some((row) => row.requestId === requestId)) return;
    const base = {
      ...operationIdentity(scope.identity, scope.owner),
      target: version(entry),
      requestId,
    };
    const payload: RequestAnswer = role
      ? { ...base, answer: "approve", role: role.toLowerCase() }
      : { ...base, answer: "decline" };
    void write
      .run({
        method: "scoped.environment.request",
        path: path + "/" + encodeURIComponent(requestId),
        payload,
      })
      .catch(() => undefined);
  };
  const retry = write.retry;
  if (query.isError)
    return <PeopleFailure retry={() => void query.refetch()} />;
  return (
    <>
      {write.error ? (
        <PeopleFailure
          retry={retry ? () => void retry().catch(() => undefined) : null}
        />
      ) : null}
      <fieldset disabled={write.busy || Boolean(retry)} className="grid gap-2">
        {requests.map((row) => (
          <AccessRequest
            key={row.requestId}
            environment={entry.name}
            request={{ id: row.requestId, name: row.name ?? MEMBER_UNLOADED }}
            answer={answer}
          />
        ))}
      </fieldset>
    </>
  );
}

function Controls({
  entry,
  scope,
  preview,
  review,
  invite,
}: {
  entry: HomeEntry;
  scope: PeopleScope;
  preview: boolean;
  review: (item: Review) => void;
  invite: (() => void) | null;
}) {
  const { identity } = scope;
  const everyone = entry.audience === "everyone";
  const audience = () =>
    review({
      person: "",
      change: {
        kind: "audience",
        audience: everyone ? "chosen" : "everyone",
      },
    });
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {preview && entry.capabilities.includes("changeAudience") ? (
          <Button variant="outline" size="sm" onClick={audience}>
            {everyone ? "People I choose" : "Everyone in " + scope.team}
          </Button>
        ) : null}
        {invite ? (
          <Button size="sm" onClick={invite}>
            {INVITE_LABEL}
          </Button>
        ) : null}
      </div>
      {!identity.actingEnvironmentId &&
      entry.capabilities.includes("answerRequests") &&
      negotiated(identity, "scoped.environment.request") ? (
        <Requests scope={scope} entry={entry} />
      ) : null}
    </>
  );
}

function Roster(props: Context) {
  const { identity, owner } = props.scope;
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [inviting, setInviting] = useState(false);
  const canInvite =
    !identity.actingEnvironmentId &&
    owner.capabilities.includes("inviteToTeam") &&
    negotiated(identity, "scoped.environment.invite");
  return (
    <>
      <RosterContents
        {...props}
        sheet={sheet}
        setSheet={setSheet}
        invite={canInvite ? () => setInviting(true) : null}
      />
      {canInvite && inviting ? (
        <ScopedInvite
          scope={props.scope}
          environmentId={props.home.id}
          close={() => setInviting(false)}
        />
      ) : null}
    </>
  );
}

function RosterContents({
  scope,
  entry,
  home,
  sheet,
  setSheet,
  invite,
}: Context & {
  sheet: Sheet | null;
  setSheet: (sheet: Sheet | null) => void;
  invite: (() => void) | null;
}) {
  const { identity, owner } = scope;
  const manage = useDashboardPageOpener(
    (url) => seatsManagementUrl(url, scope.team) ?? url,
  );
  const query = usePeopleRead(
    identity,
    "scoped.environment.members",
    environmentPath(home.id) + "/roster",
    rosterListSchema,
  );
  if (query.isError)
    return <PeopleFailure retry={() => void query.refetch()} />;
  if (!query.data) return <SettingsPageLoading />;
  if (query.data.some((row) => row.role !== "editor" && row.role !== "viewer"))
    return <PeopleFailure retry={() => void query.refetch()} />;
  const members = query.data.map(memberRow);
  const self = members.find((member) => member.id === owner.seatId);
  if (!self || self.role !== home.role)
    return <PeopleFailure retry={() => void query.refetch()} />;
  const person = (seatId: string) =>
    members.find((row) => row.id === seatId)?.name ?? MEMBER_UNLOADED;
  const preview =
    !identity.actingEnvironmentId &&
    negotiated(identity, "scoped.environment.previewMembers");
  const close = () => setSheet(null);
  return (
    <>
      {entry.capabilities.includes("appointEditor") &&
      !members.some((row) => row.role === "Editor") ? (
        <OutsideEditorAppointment teamId={scope.teamId} entry={entry} />
      ) : null}
      <EnvironmentMembers
        home={home}
        members={members}
        viewerId={owner.seatId ?? ""}
        everyone={entry.audience === "everyone"}
        teamCapabilities={owner.capabilities}
        onManageTeam={manage}
        canChange={preview}
        onLeave={
          preview
            ? () =>
                setSheet({
                  person: self.name,
                  change: { kind: "leave" },
                })
            : undefined
        }
        onDetails={(id) => {
          const details = members.find((row) => row.id === id);
          if (details) setSheet({ details });
        }}
        actions={{
          onRole: (seatId, role) =>
            setSheet({
              person: person(seatId),
              change: {
                kind: "role",
                seatId,
                role: role.toLowerCase(),
              },
            }),
          onRemove: (seatId) =>
            setSheet({
              person: person(seatId),
              change: { kind: "remove", seatId },
            }),
          onAdd: () => setSheet("add"),
        }}
        controls={
          <Controls
            scope={scope}
            entry={entry}
            review={setSheet}
            invite={invite}
            preview={preview}
          />
        }
      />
      {sheet === "add" ? (
        <ChoosePerson
          scope={scope}
          name={home.name}
          appointment={false}
          exclude={new Set(members.map((row) => row.id))}
          onClose={close}
          busy={false}
          failure={null}
          onChoose={(seatId, name, role) =>
            setSheet({
              person: name,
              change: {
                kind: "add",
                role: role.toLowerCase(),
                seatId,
              },
            })
          }
        />
      ) : null}
      {sheet && sheet !== "add" ? (
        <MemberSheet
          key={JSON.stringify(version(entry))}
          sheet={sheet}
          entry={entry}
          members={members}
          scope={scope}
          name={home.name}
          onClose={close}
        />
      ) : null}
    </>
  );
}

function MemberSheet({
  sheet,
  scope,
  name,
  entry,
  members,
  onClose,
}: {
  sheet: Exclude<Sheet, "add">;
  scope: PeopleScope;
  name: string;
  entry: HomeEntry;
  members: RosterPerson[];
  onClose: () => void;
}) {
  if ("details" in sheet) {
    const details = members.find((row) => row.id === sheet.details.id);
    if (!details) return null;
    return (
      <PeopleDialog
        title={details.name}
        description={scope.team + " / " + name}
        onClose={onClose}
      >
        <p>
          {details.teamRole} in {scope.team}
        </p>
        <p>
          Role in {name} · {details.role}
        </p>
      </PeopleDialog>
    );
  }
  const { change } = sheet;
  const target =
    "seatId" in change ? members.find((row) => row.id === change.seatId) : null;
  if (
    !negotiated(scope.identity, "scoped.environment.previewMembers") ||
    ((change.kind === "role" || change.kind === "remove") && !target) ||
    (change.kind !== "leave" &&
      !entry.capabilities.includes(
        change.kind === "audience" ? "changeAudience" : "managePeople",
      ))
  )
    return (
      <PeopleDialog title="Members" description={name} onClose={onClose}>
        <PeopleFailure retry={null} />
      </PeopleDialog>
    );
  return (
    <RosterReview
      change={change}
      entry={entry}
      person={target?.name ?? sheet.person}
      name={name}
      scope={scope}
      currentCount={members.length}
      everyone={entry.audience === "everyone"}
      onClose={onClose}
    />
  );
}
