import { authorizedHomes } from "@/components/environments/authorized-homes";
import { environmentLabel } from "@/components/environments/environment-view";
import { canInstallComputer } from "@/hooks/environment/computer-placement";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import { TeamComputerUnattendedSetup } from "./team-computer-unattended-setup";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useState, type ReactNode } from "react";
import type { TeamComputer } from "@traycer-clients/shared/host-client/team-computers";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  mayChangeConfiguration,
  useCanEditConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  usePickedTeamHandle,
  usePickedTeamLabel,
} from "@/components/settings/environment/team-pick-label";
import { useTeamComputers } from "@/hooks/auth/use-team-computers";
import { AddComputerDialog } from "./add-computer-dialog";
import { TeamComputerClaimDialog } from "./team-computer-claim-dialog";
import { MEMBERS } from "@/components/settings/environment/members-page.definitions";
import { Button } from "@/components/ui/button";

export function TeamComputersSection(props: {
  readonly environmentId: string;
}): ReactNode {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return (
    <TeamComputers
      key={JSON.stringify([userId, props.environmentId])}
      environmentId={props.environmentId}
    />
  );
}

function useTeamInstall(id: string) {
  const metadata = useAuthStore((state) => state.contextMetadata);
  const teams = useAuthStore((state) => state.shareableTeams);
  const canEdit = useCanEditConfiguration();
  const teamName = usePickedTeamLabel(id) ?? "this team";
  const teamHandle = usePickedTeamHandle(id);
  if (metadata?.directoryIncomplete) return null;
  if (!metadata?.directory)
    return canEdit && teamHandle !== null
      ? { teamName, teamSelector: teamHandle, named: false }
      : null;
  const identity = scopedIdentity(metadata);
  if (!identity || !canInstallComputer(identity, id)) return null;
  const home = authorizedHomes(identity.directory, teams, identity.userId).find(
    (row) => row.id === id && !row.personal,
  );
  return home
    ? { teamName: environmentLabel(home), teamSelector: id, named: true }
    : null;
}

function TeamComputers(props: { readonly environmentId: string }): ReactNode {
  const { read, claim } = useTeamComputers(props.environmentId);
  const install = useTeamInstall(props.environmentId);

  const source = useConfigurationSource();
  const mayClaim =
    source.kind === "pool" &&
    source.environmentId === props.environmentId &&
    mayChangeConfiguration(source.effectiveRole);
  const [claiming, setClaiming] = useState<TeamComputer | null>(null);
  const computers = (read.data ?? []).filter(
    (host) => host.hostKind === "personal",
  );
  const busy = claim.isPending;
  let contents: ReactNode;
  if (read.isPending) {
    contents = (
      <p role="status" className="text-ui-sm text-muted-foreground">
        Reading computers…
      </p>
    );
  } else if (read.isError) {
    contents = (
      <p role="alert" className="text-ui-sm">
        {read.error.message}
      </p>
    );
  } else {
    contents =
      computers.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          This team has no computers.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-3">
          {computers.map((host) => (
            <TeamComputerRow
              key={host.hostId}
              host={host}
              busy={busy}
              onClaim={
                mayClaim
                  ? () => {
                      claim.reset();
                      setClaiming(host);
                    }
                  : null
              }
            />
          ))}
        </ul>
      );
  }
  return (
    <section
      aria-label={MEMBERS.definitions.computers.label}
      data-settings-anchor={MEMBERS.definitions.computers.anchor}
      className="flex min-w-0 flex-col gap-4 border-t border-border pt-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui-base font-medium">
          {MEMBERS.definitions.computers.label}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={read.isFetching}
            onClick={() => {
              void read.refetch();
            }}
          >
            {read.isFetching ? (
              <AgentSpinningDots
                className={undefined}
                testId="team-computers-refresh-progress"
                variant={undefined}
              />
            ) : null}
            Refresh
          </Button>
          {install ? (
            <AddComputerDialog
              {...install}
              unattended={
                <TeamComputerUnattendedSetup
                  environmentId={props.environmentId}
                />
              }
              testId="team-computers-add"
            />
          ) : null}
        </div>
      </div>
      {contents}
      <TeamComputerClaimDialog
        follow
        environmentId={props.environmentId}
        computer={claiming}
        claim={claim}
        onClose={() => setClaiming(null)}
      />
    </section>
  );
}

function TeamComputerRow(props: {
  readonly host: TeamComputer;
  readonly busy: boolean;
  readonly onClaim: (() => void) | null;
}): ReactNode {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="min-w-0 break-words text-ui-sm">
        {props.host.hostName ?? "Unnamed computer"}
        {props.host.purgePending ? " · Unavailable" : null}
      </span>
      {props.onClaim !== null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.busy || props.host.purgePending}
          onClick={props.onClaim}
        >
          Claim this computer
        </Button>
      ) : null}
    </li>
  );
}
