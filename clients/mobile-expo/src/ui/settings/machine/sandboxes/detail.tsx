import { useEffect, useMemo, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  sandboxHeaderNeedsRepair,
  sandboxOperationalLine,
} from "@/components/hosts/sandbox-card-model";
import {
  sandboxRowName,
  type SandboxPageConfiguration,
  type SandboxRowMenuGroup,
} from "@/lib/sandboxes/sandbox-row-lines";
import { sandboxRowNeed } from "@/lib/sandboxes/sandbox-row-need";
import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { useAppearance } from "../../../appearance";
import { Group, Note, Page, Pending, Row } from "../../controls";
import { useSettings } from "../../frame";
import { useCell, usePeek, type CellReading } from "../cell";
import { useOpenHost } from "../hosts/open";
import {
  ActivityGroup,
  CopyDiagnostics,
  RunningGroup,
  useSandboxHistory,
  type SandboxHistory,
} from "./activity";
import { CostGroups, useCosts } from "./costs";
import { FactsGroup, IdleGroup, Notices } from "./facts";
import { menuSymbol, useRepairSetup, useSandboxMenu } from "./menu";
import {
  configurationOfRow,
  rowView,
  useActivity,
  useConfigurations,
  useHostFacts,
  useListedAgainOnReturn,
  useResumePending,
  useMinute,
  useNamedRows,
  useSandboxService,
  useSettingsFacts,
  useStarting,
  type HostFacts,
  type NamedRow,
  type RowView,
} from "./model";
import { Dot, ReadFailed, StatusLine } from "./parts";
import { headerCost } from "./rates";
import { SecretsGroups } from "./secrets";

const PERSONAL: SandboxPageConfiguration = { kind: "personal" };

/** One sandbox's own page: what it is, what it costs, and what can be done. */
export function SandboxPage({ sandboxId }: { sandboxId: string }) {
  const service = useSandboxService();
  const { back } = useSettings();
  const listed = useCell(service.fleet.sandboxes);
  const row = listed.data?.find((item) => item.id === sandboxId) ?? null;
  const seen = useRef(false);
  const left = listed.data !== null && row === null;
  useEffect(() => {
    if (row !== null) seen.current = true;
    else if (left && seen.current) back();
  }, [row, left, back]);
  return (
    <Page refresh={service.refresh}>
      {row === null ? (
        <Missing listed={listed} destroyed={false} />
      ) : (
        <Everything listed={row} stale={listed.failed} own />
      )}
    </Page>
  );
}

/**
 * The groups a sandbox's own Hosts page shows under the host's, which names its
 * sessions itself.
 */
export function SandboxHostGroups({ hostId }: { hostId: string }) {
  const service = useSandboxService();
  const listed = useCell(service.fleet.sandboxes);
  const host = usePeek(service.fleet.hosts)?.find(
    (item) => item.hostId === hostId,
  );
  const row = listed.data?.find((item) => item.hostId === hostId) ?? null;
  return row === null ? (
    <Missing listed={listed} destroyed={host?.sandboxState === "destroyed"} />
  ) : (
    <Everything listed={row} stale={listed.failed} own={false} />
  );
}

/**
 * The list leaves out a destroyed sandbox that the account's hosts still name.
 * Any other one missing from it is a list that has yet to catch up.
 */
function Missing({
  listed,
  destroyed,
}: {
  listed: CellReading<readonly SandboxSummary[]>;
  destroyed: boolean;
}) {
  if (listed.data === null)
    return listed.failed ? (
      <ReadFailed
        label="Couldn't load this sandbox's details."
        error={listed.error}
        busy={listed.loading}
        onRetry={() => void listed.refresh()}
      />
    ) : (
      <Pending label="this sandbox" reading={listed} />
    );
  if (destroyed) return <Note>This sandbox was destroyed.</Note>;
  return (
    <Group>
      <Row
        label="Not in your sandbox list."
        detail="Refresh"
        symbol="arrow.clockwise"
        chevron={false}
        busy={listed.loading}
        onPress={() => void listed.refresh()}
      />
    </Group>
  );
}

function Everything({
  listed,
  stale,
  own,
}: {
  listed: SandboxSummary;
  /** The newest read of the list failed, so `listed` may be out of date. */
  stale: boolean;
  /** This is the sandbox's own page rather than its host's. */
  own: boolean;
}) {
  const now = useMinute();
  useListedAgainOnReturn(listed.hostId);
  const row = useMemo(
    () => (stale ? { ...listed, guestConfigured: null } : listed),
    [listed, stale],
  );
  const sandbox = useOneSandbox(row, now);
  const { view } = sandbox;
  const history = useSandboxHistory(row, view);
  const ofTeam = view.input.credits?.kind === "team";
  return (
    <>
      <Status row={row} view={view} cost={sandbox.cost} />
      <Verbs sandbox={sandbox} history={history} own={own} />
      {own && <RunningGroup row={row} host={sandbox.host} now={now} />}
      <ActivityGroup row={row} view={view} history={history} />
      <IdleGroup row={row} view={view} stale={stale} />
      <CostGroups row={row} ofTeam={ofTeam} now={now} />
      <SecretsGroups row={row} view={view} now={now} />
      <FactsGroup
        row={row}
        view={view}
        history={history}
        stale={stale}
        now={now}
      />
    </>
  );
}

interface OneSandbox {
  readonly named: NamedRow;
  readonly view: RowView;
  readonly host: HostFacts;
  readonly cost: SandboxCost | null;
  /** Its host can repair its setup. */
  readonly repairs: boolean;
}

function useOneSandbox(row: SandboxSummary, now: number): OneSandbox {
  const { remote } = useSettings();
  const configurations = useConfigurations();
  const configuration = configurationOfRow(row, configurations) ?? PERSONAL;
  const rows = useNamedRows(configuration, configurations);
  const listed = rows.find((item) => item.row.id === row.id);
  const named = {
    row,
    pod: listed?.pod ?? null,
    name: listed?.name ?? sandboxRowName(row, null),
  };
  const host = useHostFacts(row, true, now);
  const resuming = useResumePending(row);
  const settings = useSettingsFacts(row, true);
  const cost =
    useCosts().data?.sandboxes.find((item) => item.sandboxId === row.id) ??
    null;
  const view = rowView({
    row,
    pod: named.pod,
    activity: useActivity(row.id),
    starting: useStarting(row.id),
    configuration,
    configurations,
    host,
    resuming,
    settings,
    cost,
    viewerUserId: remote?.userId ?? null,
    now,
  });
  return { named, view, host, cost, repairs: settings.repairs };
}

function Status({
  row,
  view,
  cost,
}: {
  row: SandboxSummary;
  view: RowView;
  cost: SandboxCost | null;
}) {
  const { colors } = useAppearance();
  const { status } = view;
  const { credits, now, outcome } = view.input;
  const need = sandboxRowNeed(view.input);
  const about = sandboxOperationalLine(row.state, row.frozen);
  const { rate, today } = headerCost(row, credits, cost, now);
  const color =
    status.state.tone === "destructive" ? colors.error : colors.text;
  return (
    <>
      <Group footer={need ?? about}>
        <View style={styles.status}>
          <Dot dot={status.dot} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.state, { color }]}
            >
              {outcome?.kind === "cancel-failed"
                ? "Couldn't cancel the wait. Try again."
                : status.state.text}
            </Text>
            {status.next !== null && <StatusLine line={status.next} />}
          </View>
          <View style={styles.cost}>
            {rate !== null && (
              <Text style={[styles.state, { color: colors.muted }]}>
                {rate}
              </Text>
            )}
            {today !== null && (
              <Text style={[styles.today, { color: colors.muted }]}>
                {today}
              </Text>
            )}
          </View>
        </View>
      </Group>
      <Notices row={row} now={now} />
    </>
  );
}

/** Its verbs, in the reference's groups, with Destroy last. */
function Verbs({
  sandbox: { named, view, repairs },
  history,
  own,
}: {
  sandbox: OneSandbox;
  history: SandboxHistory;
  own: boolean;
}) {
  const { row } = named;
  const groups = useSandboxMenu(named, view);
  const repair = useRepairSetup();
  const disabled = view.busy && view.wait === null;
  const offersRepair =
    sandboxHeaderNeedsRepair(row, row.state, row.frozen, repairs) &&
    !groups.flat().some(({ item }) => item === "repair-setup");
  const draw = (group: SandboxRowMenuGroup, index: number) => (
    <Group key={index}>
      {group.map((entry) => (
        <Row
          key={entry.item}
          label={entry.label}
          symbol={menuSymbol(entry.item)}
          destructive={entry.item === "destroy"}
          chevron={false}
          disabled={disabled}
          onPress={entry.run}
        />
      ))}
    </Group>
  );
  const destroys = (group: SandboxRowMenuGroup) =>
    group.some(({ item }) => item === "destroy");
  return (
    <>
      {offersRepair && (
        <Group>
          <Row
            label="Repair setup"
            symbol={menuSymbol("repair-setup")}
            chevron={false}
            disabled={disabled}
            onPress={() => repair(row)}
          />
        </Group>
      )}
      {groups.filter((group) => group.length > 0 && !destroys(group)).map(draw)}
      <Group>
        {own && <MoreInHosts named={named} />}
        <CopyDiagnostics row={row} history={history} />
      </Group>
      {groups.filter(destroys).map(draw)}
    </>
  );
}

/** Opens its Hosts page, which also has its ports, updates and overrides. */
function MoreInHosts({ named: { row, name } }: { named: NamedRow }) {
  const service = useSandboxService();
  const openHost = useOpenHost();
  const listed = usePeek(service.fleet.hosts)?.some(
    (host) => host.hostId === row.hostId,
  );
  if (listed !== true) return null;
  return (
    <Row
      label="More in Hosts"
      symbol="desktopcomputer"
      onPress={() => openHost(row.hostId, name, null)}
    />
  );
}

const styles = StyleSheet.create({
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  state: { fontSize: 17, lineHeight: 22 },
  cost: { alignItems: "flex-end", gap: 2 },
  today: { fontSize: 13, lineHeight: 18 },
});
