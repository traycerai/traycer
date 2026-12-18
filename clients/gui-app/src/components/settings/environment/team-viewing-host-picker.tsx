import type { ReactNode } from "react";
import { HostChoiceRefreshButton } from "@/components/settings/host-scope/host-refresh-buttons";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import type { HostChoice } from "@/components/settings/host-scope/host-choice-model";
import { useHostChoiceRecents } from "@/components/settings/host-scope/host-choice-recents";
import { HostChoiceSelect } from "@/components/settings/host-scope/host-choice-select";
import { formatPlatform } from "@/components/settings/host-scope/host-scope-model";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import {
  canSwitchViewingHost,
  useTeamViewingHost,
  type TeamViewingHost,
} from "@/hooks/environment/team/use-team-viewing-host";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { useConfigurationSource } from "./configuration-source";
import { TeamReadFailed } from "./team-read-failed";

function shouldShowHostListRetry(scope: TeamViewingHost): boolean {
  return (
    scope.hosts.isError &&
    environmentReadData({ data: true, error: scope.hosts.error }) === true
  );
}

/**
 * Every team live-fact card selects the same viewing host, and names it the
 * same way: `as reported by <host> · Use another host`, the verb only while
 * another selectable host exists to switch to.
 *
 * A host is viewed whenever one can be selected, so no viewed host means
 * there is nothing to pick: the card's own line is the whole remedy then, and
 * no picker is drawn. The host list polls, so a picker appears as soon as a
 * selectable host does.
 */
export function TeamViewingHostPicker(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly configurationName: string;
}): ReactNode {
  const scope = useTeamViewingHost();
  const viewing = scope.viewingHost;
  const showRetry = shouldShowHostListRetry(scope);
  if (viewing === null && !showRetry) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-ui-xs text-muted-foreground">
      {viewing === null ? null : (
        <>
          <span className="min-w-0 truncate">
            as reported by{" "}
            {hostNameFromLabel(viewing.hostLabel, viewing.hostId)}
          </span>
          {canSwitchViewingHost(scope) ? (
            <>
              <span aria-hidden>·</span>
              <HostChoiceSelect
                open={props.open}
                onOpenChange={props.onOpenChange}
                label="Use another host"
                ariaLabel="Use another host"
                className="max-w-full"
              >
                <TeamViewingChoices
                  scope={scope}
                  ownerLabel={props.configurationName}
                  viewingId={viewing.hostId}
                  onDismiss={() => props.onOpenChange(false)}
                />
              </HostChoiceSelect>
            </>
          ) : null}
        </>
      )}
      {showRetry ? (
        <TeamReadFailed
          message="Couldn't refresh hosts."
          onRetry={() => void scope.hosts.refetch()}
        />
      ) : null}
    </div>
  );
}

function TeamViewingChoices(props: {
  readonly scope: TeamViewingHost;
  readonly ownerLabel: string;
  readonly viewingId: string;
  readonly onDismiss: () => void;
}): ReactNode {
  const { scope, viewingId, onDismiss } = props;
  const source = useConfigurationSource();
  const rows = environmentReadData(scope.hosts)?.hosts ?? [];
  const { recentIds, recordAccepted } = useHostChoiceRecents(
    source.kind === "pool"
      ? JSON.stringify(["team-viewing", source.environmentId])
      : null,
    rows,
  );
  const hosts = new Map(rows.map((host) => [host.hostId, host]));
  const localId = readLocalHostIdSnapshot();
  const choices = Array.from(hosts.values(), (host): HostChoice => {
    const ready = scope.canSelectHost(host.hostId);
    const local = host.hostId === localId;
    let description = local ? "This computer" : "Remote computer";
    if (host.kind === "sandbox") description = "Sandbox";
    return {
      hostId: host.hostId,
      name: hostNameFromLabel(host.hostLabel, host.hostId),
      kind: host.kind === "sandbox" ? "sandbox" : "computer",
      ownerKey: source.kind === "pool" ? source.environmentId : "unknown",
      ownerLabel: props.ownerLabel,
      ready,
      offline: host.kind === "personal" && !ready,
      local,
      inTask: false,
      disabled: !ready,
      immediate: false,
      detail: ready ? description : `${description} · Offline`,
      consequence: null,
      qualifiers: {
        platform: formatPlatform(host.hostPlatform),
        lastSeenAt:
          host.lastReportedAt === null
            ? null
            : new Date(host.lastReportedAt).toJSON(),
        registeredAt:
          host.boundAt === null ? null : new Date(host.boundAt).toJSON(),
      },
    };
  });
  return (
    <HostChoiceList
      choices={choices}
      selectedId={viewingId}
      recentIds={recentIds}
      heading="View a host"
      alwaysShowSearch={false}
      onChoose={(hostId: string) => {
        if (!scope.selectHost(hostId)) return;
        recordAccepted(hostId);
        onDismiss();
      }}
      refreshControl={
        <HostChoiceRefreshButton
          onRefresh={() =>
            scope.hosts.refetch({ cancelRefetch: false }).then(() => undefined)
          }
          refreshing={scope.hosts.isFetching}
        />
      }
      onDismiss={onDismiss}
      renderRow={null}
      footer={null}
    />
  );
}
