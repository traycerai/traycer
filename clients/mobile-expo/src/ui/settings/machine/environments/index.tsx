import { useMemo, useState } from "react";
import { ActivityIndicator, Linking } from "react-native";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import {
  formatHostDisplayName,
  formatHostsCountWord,
  formatMembersWord,
  hostMatchesSearch,
  LOCAL_COLLAPSED_THRESHOLD,
  SEARCH_HOSTS_CAP,
  TEAMS_COLLAPSED_COUNT,
  TEAMS_COLLAPSED_THRESHOLD,
  type LocalEnvironmentRowItem,
} from "@/components/settings/environments/environments-page-model";
import {
  buildHostsPageRows,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import { inviteAcceptTitle } from "@/components/settings/members/copy";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import { Group, Note, Page, Row, useGrouped } from "../../controls";
import type { Environment } from "../../environments";
import { usePageSearch, useSettings } from "../../frame";
import { useCell, useCells } from "../cell";
import { AddHost } from "../hosts/add";
import { hostSymbol } from "../hosts/parts";
import { useOpenHost } from "../hosts/open";
import { useFleet, usePersonal, useScopeHosts } from "../inventory";
import { EnvironmentDetail } from "./detail";
import { Invitation } from "./invitation";
import { localItemEnvironment, useLocalItems } from "./model";

function environmentOf(row: SettingsEnvironment): Environment {
  return {
    id: row.environmentId,
    label: row.kind === "personal" ? "Personal" : row.label,
    kind: row.kind,
    role: row.effectiveRole,
    hostId: null,
  };
}

function shownLocal(
  items: readonly LocalEnvironmentRowItem[],
  expanded: boolean,
): readonly LocalEnvironmentRowItem[] {
  if (expanded || items.length <= LOCAL_COLLAPSED_THRESHOLD) return items;
  const online = items.filter((item) => item.isOnline);
  return online.length > 0 && online.length < items.length
    ? online
    : items.slice(0, LOCAL_COLLAPSED_THRESHOLD);
}

function useCreateTeam(): () => void {
  const { account } = useSettings();
  return () => {
    if (account === null) return;
    void Linking.openURL(`${account.platformUrl}/settings?create-team=1`);
  };
}

export function EnvironmentsPanel() {
  const { environments, push, present } = useSettings();
  const fleet = useFleet();
  const [query, setQuery] = useState("");
  usePageSearch("Find an environment or host", setQuery);
  const normalized = query.trim().toLowerCase();
  const scope = useScopeHosts();
  const personal = usePersonal(scope.hosts);
  const listed = useCell(fleet.environments);
  const invitations = useCell(fleet.invitations);
  const createTeam = useCreateTeam();
  const localItems = useLocalItems(scope.hosts, personal.localRows);
  const [allTeams, setAllTeams] = useState(false);
  const [allLocal, setAllLocal] = useState(false);

  const show = (environment: Environment) =>
    push({
      title: environment.label,
      body: <EnvironmentDetail environment={environment} />,
    });
  const review = (invitation: EnvironmentInvitation) =>
    present({
      title: inviteAcceptTitle(invitation.teamName),
      detents: [0.6, 1],
      body: (
        <Invitation
          invitation={invitation}
          onAccepted={() => environments.select(invitation.environmentId)}
        />
      ),
    });
  const refresh = async () => {
    await Promise.all([
      listed.refresh(),
      invitations.refresh(),
      scope.refresh(),
      personal.environmentId === null
        ? undefined
        : fleet.summaries.of(personal.environmentId).refresh(),
    ]);
    await fleet.placements.refresh();
  };

  if (normalized.length > 0)
    return (
      <Page refresh={refresh}>
        <Found
          query={normalized}
          environments={listed.data ?? []}
          localItems={localItems}
          failed={listed.failed || personal.state === "failed"}
          onShow={show}
        />
      </Page>
    );

  const selected = environments.selected?.id ?? null;
  const own = listed.data?.find((row) => row.kind === "personal") ?? null;
  const teams = (listed.data ?? []).filter((row) => row.kind === "team");
  const shownTeams =
    allTeams || teams.length <= TEAMS_COLLAPSED_THRESHOLD
      ? teams
      : teams.slice(0, TEAMS_COLLAPSED_COUNT);
  const local = shownLocal(localItems, allLocal);
  const hidden = localItems.filter((item) => !local.includes(item));
  const waiting = invitations.data ?? [];

  return (
    <Page refresh={refresh}>
      <Group>
        <Row
          label="Personal"
          detail={[
            "Cloud",
            personal.state === "ready"
              ? formatHostsCountWord(personal.running.length)
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          symbol="cloud"
          value={own?.environmentId === selected ? "Current" : undefined}
          disabled={own === null}
          onPress={own === null ? undefined : () => show(environmentOf(own))}
        />
      </Group>
      <Group title={teams.length > 0 ? `Teams · ${teams.length}` : "Teams"}>
        {listed.data === null && listed.failed && (
          <>
            <Row label="Your teams couldn’t be read from here." />
            <Row
              label="Try again"
              symbol="arrow.clockwise"
              chevron={false}
              busy={listed.loading}
              onPress={() => void listed.refresh()}
            />
            <ConnectComputer />
          </>
        )}
        {listed.data === null && !listed.failed && (
          <ActivityIndicator
            style={{ padding: 16 }}
            accessibilityLabel="Reading your teams"
          />
        )}
        {shownTeams.map((team) => (
          <Row
            key={team.environmentId}
            label={team.label}
            detail={[
              formatMembersWord(team.memberCount ?? null),
              formatHostsCountWord(team.hostCount),
            ]
              .filter(Boolean)
              .join(" · ")}
            symbol="person.2"
            value={team.environmentId === selected ? "Current" : undefined}
            onPress={() => show(environmentOf(team))}
          />
        ))}
        {shownTeams.length < teams.length && (
          <Row
            label={`${teams.length - shownTeams.length} more teams`}
            symbol="chevron.down"
            chevron={false}
            onPress={() => setAllTeams(true)}
          />
        )}
        <Row
          label="Create team"
          symbol="plus"
          chevron={false}
          onPress={createTeam}
        />
      </Group>
      {waiting.length > 0 && (
        <Group title={`Invitations · ${waiting.length}`}>
          {waiting.map((invitation) => (
            <Row
              key={invitation.environmentId}
              label={invitation.teamName}
              detail="Invited you · not yours to edit until you accept"
              symbol="envelope"
              value="Review"
              onPress={() => review(invitation)}
            />
          ))}
        </Group>
      )}
      {(localItems.length > 0 || personal.state === "failed") && (
        <Group
          title={
            localItems.length > 0 ? `Local · ${localItems.length}` : "Local"
          }
        >
          {local.map((item) => (
            <Row
              key={item.hostId}
              label={formatHostDisplayName(item)}
              detail={item.subtitle}
              symbol="laptopcomputer"
              value={
                item.hostId === selected
                  ? "Current"
                  : item.pickerRow.verb === "finish_moving"
                    ? "Finish moving"
                    : undefined
              }
              onPress={() => show(localItemEnvironment(item))}
            />
          ))}
          {hidden.length > 0 && (
            <Row
              label={
                hidden.every((item) => !item.isOnline)
                  ? `${hidden.length} offline`
                  : `Show ${hidden.length} more`
              }
              symbol="chevron.down"
              chevron={false}
              onPress={() => setAllLocal(true)}
            />
          )}
          {personal.state === "failed" && (
            <Row
              label="Couldn’t load your hosts"
              detail="Try again"
              symbol="arrow.clockwise"
              chevron={false}
              onPress={() => void refresh()}
            />
          )}
        </Group>
      )}
    </Page>
  );
}

function ConnectComputer() {
  const { present } = useSettings();
  const openHost = useOpenHost();
  return (
    <Row
      label="Connect a computer"
      symbol="plus"
      onPress={() =>
        present({
          title: "Add host",
          detents: [1],
          body: <AddHost onOpen={openHost} />,
        })
      }
    />
  );
}

interface FoundHost {
  readonly row: HostListRowItem;
  readonly environment: Environment;
}

/** Every environment's hosts, read only while a search is typed. */
function useAllHosts(environments: readonly SettingsEnvironment[]): {
  readonly hosts: readonly FoundHost[];
  readonly loading: boolean;
  readonly failed: boolean;
  readonly retry: () => void;
} {
  const fleet = useFleet();
  const scope = useScopeHosts();
  const sandboxes = useCell(fleet.sandboxes);
  const cells = useMemo(
    () =>
      environments.map((row) => ({
        environment: environmentOf(row),
        cell: fleet.summaries.of(row.environmentId),
      })),
    [environments, fleet],
  );
  const states = useCells(
    useMemo(() => cells.map(({ cell }) => cell), [cells]),
  );
  const hosts = useMemo(
    () =>
      cells.flatMap(({ environment }, index): readonly FoundHost[] => {
        const records = states[index]?.data;
        if (!records) return [];
        const { envHosts } = buildHostsPageRows({
          isTeamEnvironment: environment.kind === "team",
          envRecords: records,
          fallbackMembers: [],
          stillLocalRows: [],
          scopeHosts: scope.hosts,
          listedSandboxes:
            sandboxes.data === null
              ? null
              : listedSandboxRows({ sandboxes: sandboxes.data }),
          summaryByHostId: null,
        });
        return envHosts.map((row) => ({ row, environment }));
      }),
    [cells, states, scope.hosts, sandboxes.data],
  );
  return {
    hosts,
    loading: states.some((state) => state.data === null && !state.failed),
    failed: states.some((state) => state.failed),
    retry: () => {
      for (const { cell } of cells)
        if (cell.getSnapshot().failed) void cell.refresh();
    },
  };
}

function Found({
  query,
  environments,
  localItems,
  failed,
  onShow,
}: {
  query: string;
  environments: readonly SettingsEnvironment[];
  localItems: readonly LocalEnvironmentRowItem[];
  failed: boolean;
  onShow: (environment: Environment) => void;
}) {
  const { colors } = useGrouped();
  const openHost = useOpenHost();
  const all = useAllHosts(environments);
  const found = [
    ...environments
      .map(environmentOf)
      .filter((row) => row.label.toLowerCase().includes(query))
      .map((environment) => ({ environment, subtitle: "Cloud" })),
    ...localItems
      .filter((item) => hostMatchesSearch(item, query))
      .map((item) => ({
        environment: localItemEnvironment(item),
        subtitle: item.subtitle,
      })),
  ];
  const hosts = all.hosts.filter(({ row }) => hostMatchesSearch(row, query));
  return (
    <>
      {found.length > 0 && (
        <Group title="Environments">
          {found.map(({ environment, subtitle }) => (
            <Row
              key={environment.id}
              label={environment.label}
              detail={environment.kind === "team" ? "Team" : subtitle}
              symbol={
                environment.kind === "team"
                  ? "person.2"
                  : environment.kind === "local"
                    ? "laptopcomputer"
                    : "cloud"
              }
              onPress={() => onShow(environment)}
            />
          ))}
        </Group>
      )}
      {hosts.length > 0 && (
        <Group
          title={`Hosts · ${hosts.length}`}
          footer={
            hosts.length > SEARCH_HOSTS_CAP
              ? `${hosts.length - SEARCH_HOSTS_CAP} more · keep typing`
              : undefined
          }
        >
          {hosts.slice(0, SEARCH_HOSTS_CAP).map(({ row, environment }) => (
            <Row
              key={`${environment.id}/${row.hostId}`}
              label={row.displayLabel}
              detail={`In ${environment.label} · ${
                row.kind === "sandbox"
                  ? "Sandbox"
                  : (row.platformLabel ?? "Computer")
              }`}
              symbol={hostSymbol(row)}
              onPress={() =>
                openHost(row.hostId, row.displayLabel, environment)
              }
            />
          ))}
        </Group>
      )}
      {(failed || all.failed) && (
        <Group>
          <Row
            label="Some hosts could not be searched."
            detail="Try again"
            symbol="arrow.clockwise"
            chevron={false}
            onPress={all.retry}
          />
        </Group>
      )}
      {all.loading ? (
        <ActivityIndicator
          accessibilityLabel="Searching hosts"
          color={colors.muted}
        />
      ) : (
        found.length === 0 &&
        hosts.length === 0 &&
        !failed &&
        !all.failed && <Note>No environment or host matches</Note>
      )}
    </>
  );
}
