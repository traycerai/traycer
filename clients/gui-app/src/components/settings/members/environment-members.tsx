import type { Capabilities } from "@traycer/protocol/environment/multi-environment";
import { useState, type ReactNode, type ComponentProps } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { Button } from "@/components/ui/button";
import { EnumSelect } from "@/components/settings/settings-enum-select";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";

export type EnvironmentRole = JoinedEnvironment["role"];
const roles = { Editor: "Editor", Viewer: "Viewer" };
export interface EnvironmentMember {
  readonly id: string;
  readonly name: string;
  readonly role: EnvironmentRole;
}
export interface RosterPerson extends EnvironmentMember {
  readonly teamRole: string;
}
interface Request {
  readonly id: string;
  readonly name: string;
}
interface MemberActions {
  readonly onRole: (id: string, role: EnvironmentRole) => void;
  readonly onRemove: (id: string) => void;
  readonly onAdd: () => void;
}

export function RoleSelect(props: {
  readonly name: string;
  readonly role: EnvironmentRole;
  readonly onChange: (role: EnvironmentRole) => void;
}) {
  return (
    <EnumSelect
      ariaLabel={`Role for ${props.name}`}
      value={props.role}
      labels={roles}
      isValue={(value): value is EnvironmentRole =>
        value === "Editor" || value === "Viewer"
      }
      onValueChange={props.onChange}
    />
  );
}

export function AccessRequest(props: {
  readonly request: Request;
  readonly environment: string;
  readonly answer: (id: string, role: EnvironmentRole | null) => void;
}) {
  const [role, setRole] = useState<EnvironmentRole>("Viewer");
  const { request, answer } = props;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/40 p-3">
      <div className="min-w-0">
        <p className="font-medium">{request.name} asked to join</p>
        <p className="text-ui-xs text-muted-foreground">
          Sent to {props.environment}’s Editors
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <RoleSelect name={request.name} role={role} onChange={setRole} />
        <Button size="sm" onClick={() => answer(request.id, role)}>
          Add
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => answer(request.id, null)}
        >
          Decline
        </Button>
      </div>
    </div>
  );
}

export function VacantEnvironment(props: {
  readonly team: string;
  readonly name: string;
  readonly onAppoint: () => void;
}) {
  return (
    <SettingsPanelShell
      title="Members"
      description={`${props.team} / ${props.name}`}
      descriptionIncludesScope
    >
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 text-ui-sm">
        <div>
          <p className="font-medium">The last Editor left {props.name}</p>
          <p className="mt-1 text-muted-foreground">
            An admin of {props.team} can add an Editor to manage members and
            answer join requests.
          </p>
        </div>
        <Button size="sm" onClick={props.onAppoint}>
          Add an Editor
        </Button>
      </div>
    </SettingsPanelShell>
  );
}

export function EnvironmentMembers(props: {
  readonly home: JoinedEnvironment;
  readonly teamCapabilities: Capabilities;
  readonly everyone: boolean;
  readonly viewerId: string;
  readonly members: readonly RosterPerson[];
  readonly actions: MemberActions | null;
  readonly onManageTeam: ComponentProps<typeof Button>["onClick"] | null;
  readonly canChange?: boolean;
  readonly onLeave?: () => void;
  readonly controls?: ReactNode;
  readonly onDetails: (id: string) => void;
}) {
  const { home, members, viewerId, teamCapabilities } = props;
  const canManageTeam =
    teamCapabilities.includes("manageTeamRoles") ||
    teamCapabilities.includes("inviteToTeam") ||
    teamCapabilities.includes("removeFromTeam");
  if (!home.capabilities.includes("readPeople")) return null;
  const actions =
    props.canChange !== false && home.capabilities.includes("managePeople")
      ? props.actions
      : null;
  return (
    <SettingsPanelShell
      title="Members"
      descriptionIncludesScope
      bodyClassName="border-none bg-transparent"
      description={
        <>
          {environmentLabel(home)} ·{" "}
          {props.everyone ? "Everyone" : "People I choose"}
          <br />
          Editors can add and remove people and answer join requests.
        </>
      }
      headerAction={
        actions && !props.everyone ? (
          <Button size="sm" onClick={actions.onAdd}>
            Add people
          </Button>
        ) : undefined
      }
    >
      <div className="grid gap-4 text-ui-sm">
        {props.controls}
        <div
          role="table"
          aria-label={`${home.name} members`}
          className="overflow-hidden rounded-xl border border-border/60 bg-card/40"
        >
          <div
            role="row"
            className="grid grid-cols-2 border-b border-border/60 px-3 py-2 font-medium"
          >
            <span role="columnheader">
              {home.name} · {members.length}{" "}
              {members.length === 1 ? "person" : "people"}
            </span>
            <span
              role="columnheader"
              className="text-ui-xs text-muted-foreground"
            >
              Role in {home.name}
            </span>
          </div>
          {members.map((member) => (
            <div
              key={member.id}
              role="row"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2 last:border-b-0"
            >
              <div role="cell" className="min-w-0">
                <p className="font-medium">
                  {member.name}
                  {member.id === viewerId ? " · you" : null}
                </p>
                <p className="text-ui-xs text-muted-foreground">
                  {member.teamRole} in {home.owner}
                </p>
              </div>
              <div role="cell" className="flex flex-wrap items-center gap-2">
                {actions ? (
                  <RoleSelect
                    name={member.name}
                    role={member.role}
                    onChange={(role) => actions.onRole(member.id, role)}
                  />
                ) : (
                  member.role
                )}
                {actions && member.id !== viewerId ? (
                  <Button
                    variant="muted-destructive"
                    size="sm"
                    onClick={() => actions.onRemove(member.id)}
                  >
                    Remove from {home.name}
                  </Button>
                ) : null}
                {member.id === viewerId && props.onLeave ? (
                  <Button
                    size="sm"
                    variant="muted-destructive"
                    onClick={props.onLeave}
                  >
                    Leave {home.name}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => props.onDetails(member.id)}
                >
                  Details
                </Button>
              </div>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
          Removing someone here keeps them in {home.owner}.
          {canManageTeam && props.onManageTeam ? (
            <Button size="sm" variant="outline" onClick={props.onManageTeam}>
              Manage {home.owner} members
            </Button>
          ) : null}
        </div>
      </div>
    </SettingsPanelShell>
  );
}
