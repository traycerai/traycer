import {
  buildCloudDetailMetaLine,
  buildLocalDetailViewModel,
  DETAIL_HOSTS_PREVIEW_CAP,
  resolveTargetSectionForEnvironmentSwitch,
  type EnvironmentHostPreviewItem,
} from "@/components/settings/environments/environments-page-model";
import type { HostListRowItem } from "@/components/settings/hosts/hosts-page-model";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { Group, MainButton, Note, Page, Pending, Row } from "../../controls";
import { pickOf, type Environment } from "../../environments";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { AddHost } from "../hosts/add";
import { HostRow } from "../hosts/parts";
import { useOpenHost } from "../hosts/open";
import {
  useFleet,
  useInventory,
  usePersonal,
  useScopeHosts,
} from "../inventory";
import { useOpenMove } from "../move/open";
import { useLocalItems } from "./model";

type LocalPick = Extract<EnvironmentPick, { readonly kind: "local" }>;

export function EnvironmentDetail({
  environment,
}: {
  environment: Environment;
}) {
  const pick = pickOf(environment);
  if (pick.kind === "unresolved") return null;
  return pick.kind === "local" ? (
    <LocalDetail environment={environment} pick={pick} />
  ) : (
    <CloudDetail environment={environment} />
  );
}

/** Makes `environment` the one Settings shows and opens its first page. */
function useEnter(environment: Environment): () => void {
  const { environments, open, back } = useSettings();
  return () => {
    const pick = pickOf(environment);
    if (pick.kind === "unresolved") return;
    environments.select(environment.id);
    // Leaves the preview and the list, so Back returns to the Settings list.
    back();
    back();
    open(resolveTargetSectionForEnvironmentSwitch(pick, null), null);
  };
}

const RANK = { awake: 3, suspended: 4, offline: 5, excluded: 6 } as const;

function rank(host: HostListRowItem): number {
  if (host.kind === "computer") return host.isOnline ? 1 : 2;
  return RANK[host.sandboxBucket ?? "offline"];
}

function previewItem(
  host: HostListRowItem,
  pick: EnvironmentPick,
  label: string,
): EnvironmentHostPreviewItem {
  const status =
    host.sandboxBucket === "suspended"
      ? "suspended"
      : !host.isOnline
        ? "offline"
        : host.kind === "sandbox"
          ? "awake"
          : "online";
  return {
    hostId: host.hostId,
    name: host.name,
    shortId: host.shortId,
    isDuplicateName: host.isDuplicateName,
    kind: host.kind,
    platformLabel: host.platformLabel,
    isThisMac: false,
    status,
    statusLabel: status,
    canUpdate: host.canUpdate,
    environmentPick: pick,
    environmentLabel: label,
  };
}

function CloudDetail({ environment }: { environment: Environment }) {
  const { environments, open, present } = useSettings();
  const fleet = useFleet();
  const listed = useCell(fleet.environments);
  const pick = pickOf(environment);
  const inventory = useInventory(pick);
  const enter = useEnter(environment);
  const openHost = useOpenHost();
  const row = listed.data?.find(
    (candidate) => candidate.environmentId === environment.id,
  );
  const known = inventory.state === "ready";
  const { metaLine } = buildCloudDetailMetaLine({
    env:
      environment.kind === "team"
        ? { kind: "team", environmentId: environment.id }
        : { kind: "personal" },
    team: row && {
      environmentId: row.environmentId,
      label: row.label,
      effectiveRole: row.effectiveRole,
      hostCount: row.hostCount,
      memberCount: row.memberCount ?? null,
    },
    hosts: known
      ? inventory.envHosts.map((host) =>
          previewItem(host, pick, environment.label),
        )
      : undefined,
    memberCount: row?.memberCount ?? null,
  });
  const current = environments.selected?.id === environment.id;
  const preview = [...inventory.envHosts]
    .sort((left, right) => rank(left) - rank(right))
    .slice(0, DETAIL_HOSTS_PREVIEW_CAP);
  const total = inventory.envHosts.length;
  return (
    <Page refresh={inventory.refresh}>
      <Group>
        <Row
          label={environment.label}
          detail={metaLine}
          symbol={environment.kind === "team" ? "person.2" : "cloud"}
          value={current ? "Current" : undefined}
        />
      </Group>
      {!current && (
        <MainButton
          label={`Open ${environment.label}’s settings`}
          busy={false}
          disabled={false}
          onPress={enter}
        />
      )}
      {inventory.state !== "ready" ? (
        <Pending
          label="hosts"
          reading={{
            failed: inventory.state === "failed",
            refresh: async () => {
              await inventory.refresh();
            },
          }}
        />
      ) : (
        <Group title="Hosts">
          {preview.map((host) => (
            <HostRow
              key={host.hostId}
              host={host}
              status={null}
              onPress={() =>
                openHost(host.hostId, host.displayLabel, environment)
              }
            />
          ))}
          {total === 0 && <Row label="No hosts yet" />}
          {total > preview.length && (
            <Row
              label={
                current
                  ? `All ${total} hosts`
                  : `Open ${environment.label}’s ${total} hosts`
              }
              onPress={() => {
                environments.select(environment.id);
                open("host", null);
              }}
            />
          )}
          {total === 0 && (
            <Row
              label="Add a host"
              symbol="plus"
              onPress={() =>
                present({
                  title: "Add host",
                  detents: [1],
                  body: <AddHost onOpen={openHost} />,
                })
              }
            />
          )}
        </Group>
      )}
    </Page>
  );
}

function LocalDetail({
  environment,
  pick,
}: {
  environment: Environment;
  pick: LocalPick;
}) {
  const { environments } = useSettings();
  const scope = useScopeHosts();
  const personal = usePersonal(scope.hosts);
  const items = useLocalItems(scope.hosts, personal.localRows);
  const enter = useEnter(environment);
  const openMove = useOpenMove();
  const item = items.find((candidate) => candidate.hostId === pick.hostId);
  const view = buildLocalDetailViewModel(pick, item, "");
  const current = environments.selected?.id === environment.id;
  const finishing = item?.pickerRow.verb === "finish_moving";
  return (
    <Page>
      <Group>
        <Row
          label={view.displayName}
          detail={view.metaLine}
          symbol="laptopcomputer"
          value={current ? "Current" : undefined}
        />
      </Group>
      {!current && (
        <MainButton
          label={`Open ${view.displayName}’s settings`}
          busy={false}
          disabled={view.openSettingsDisabled}
          onPress={enter}
        />
      )}
      <Group>
        <Row
          label={finishing ? "Finish moving" : view.moveButtonLabel}
          symbol="arrow.up.right"
          disabled={!finishing && view.moveButtonDisabled}
          onPress={() => openMove(pick.hostId, view.displayName)}
        />
      </Group>
      {item === undefined && (
        <Note>{`Can’t reach ${environment.label} from here.`}</Note>
      )}
    </Page>
  );
}
