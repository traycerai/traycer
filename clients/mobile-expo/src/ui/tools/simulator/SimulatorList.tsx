import { memo, useEffect, useMemo, useRef, useState } from "react";
import { SectionList, StyleSheet, View } from "react-native";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import {
  simulatorIdleCountdownLabel,
  simulatorSessionEndedLabel,
  simulatorVersionLabel,
} from "@/lib/simulator-view/simulator-labels";
import {
  simulatorPendingOpensForEpic,
  useSimulatorPendingOpensStore,
} from "@/stores/epics/simulator-pending-opens-store";
import type { ComputerClient } from "../../../client";
import type { Remote } from "../../../live/directory/rpc";
import { useReadable } from "../../../live/directory/use-readable";
import { useHosts } from "../../create/computers/placement";
import {
  AppText,
  EmptyState,
  Row,
  SkeletonRows,
  type SwipeAction,
} from "../../parts";
import { sayFailed } from "../../settings/machine/hosts/failed";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { ListRow } from "../ListRow";
import { closeSessions, simulatorCatalog } from "./catalog";
import {
  openingOf,
  startOpening,
  type Opening,
  type OpenRequest,
} from "./opens";
import { SimulatorPicker } from "./Picker";
import {
  simulatorGroups,
  type SimulatorGroup,
  type SimulatorRow,
} from "./rows";

interface ListProps {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly onOpen: (opening: Opening) => void;
}

/** The simulators the task has open, on every computer. */
export function SimulatorList(props: ListProps) {
  const { remote } = props.computer;
  return remote === null ? (
    <EmptyState symbol="iphone" title="No simulator open." />
  ) : (
    <LiveList key={remote.hostId} {...props} remote={remote} />
  );
}

const TICK_MS = 30_000;

/** The time, moving only while a countdown shows. */
function useNow(counting: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [counting]);
  return now;
}

function LiveList({
  computer,
  taskId,
  onOpen,
  remote,
}: ListProps & { remote: Remote }) {
  const navigator = useNavigator();
  const active = useScreenActive();
  const catalog = simulatorCatalog(remote, taskId);
  const { status, scope, records } = useReadable(catalog);
  const { hosts } = useHosts(computer);
  const byRequestId = useSimulatorPendingOpensStore(
    (state) => state.byRequestId,
  );
  const groups = useMemo(
    () =>
      simulatorGroups({
        records: scope === "cloud" ? records : [],
        pending: simulatorPendingOpensForEpic(byRequestId, taskId),
        hosts,
      }),
    [scope, records, byRequestId, taskId, hosts],
  );
  const now = useNow(
    active &&
      groups.some((group) =>
        group.data.some((row) => row.kind === "live" && row.idleUntil !== null),
      ),
  );
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());

  async function close(row: SimulatorRow) {
    if (row.kind === "pending" || closing.has(row.key)) return;
    setClosing((held) => new Set(held).add(row.key));
    try {
      await closeSessions({
        computer,
        reader: remote,
        taskId,
        hostId: row.hostId,
        records: row.records,
      });
    } catch (error) {
      sayFailed(error, "Couldn't close the simulator.");
    } finally {
      setClosing((held) => {
        const next = new Set(held);
        next.delete(row.key);
        return next;
      });
    }
  }
  function open(row: SimulatorRow, hostName: string) {
    if (row.kind === "ended") return;
    if (row.kind === "pending") {
      const opening = openingOf(row.requestId);
      if (opening !== null) onOpen(opening);
      return;
    }
    const { hostId, simulatorId, platform, name, version, instanceKey } = row;
    onOpen(
      startOpening({
        computer,
        taskId,
        hostId,
        hostName,
        target: { simulatorId, platform, name, version },
        instance: instanceKey,
      }),
    );
  }
  // The rows keep one press each, so an update draws only what changed.
  const press = useRef({ open, close });
  press.current = { open, close };
  const [openRow] = useState(
    () => (row: SimulatorRow, hostName: string) =>
      press.current.open(row, hostName),
  );
  const [closeRow] = useState(
    () => (row: SimulatorRow) => void press.current.close(row),
  );

  function add() {
    let picked: OpenRequest | null = null;
    navigator.present({
      title: "Add simulator",
      detents: "full",
      render: () => (
        <SimulatorPicker
          computer={computer}
          taskId={taskId}
          onPick={(request) => {
            picked = request;
          }}
        />
      ),
      // The picker closes itself, so the simulator opens once it is gone.
      onClose: () => {
        if (picked !== null) onOpen(startOpening(picked));
      },
    });
  }
  function retry() {
    remote.connection.retry();
    catalog.refresh();
  }

  let feedback = null;
  if (scope === "not-ready")
    feedback = (
      <EmptyState
        symbol="iphone"
        title="Simulators you open don't show in this list yet."
      />
    );
  else if (groups.length === 0)
    feedback =
      status === "loading" ? (
        <SkeletonRows count={3} />
      ) : status === "error" ? (
        <EmptyState
          symbol="exclamationmark.triangle"
          title="Couldn't load simulators."
          action={{ label: "Retry", onPress: retry }}
        />
      ) : (
        <EmptyState symbol="iphone" title="No simulator open." />
      );
  else if (status === "error")
    feedback = (
      <Row
        symbol="exclamationmark.triangle"
        title="Couldn't load simulators."
        value="Retry"
        onPress={retry}
      />
    );

  return (
    <SectionList
      sections={groups}
      keyExtractor={(row) => row.key}
      extraData={[closing, now]}
      contentInsetAdjustmentBehavior="automatic"
      stickySectionHeadersEnabled={false}
      ListHeaderComponent={
        <>
          <Row
            symbol="plus"
            title="Add simulator"
            tone="accent"
            onPress={add}
          />
          {feedback}
        </>
      }
      renderSectionHeader={({ section }) => <GroupHeader group={section} />}
      renderItem={({ item, section }) => (
        <SimulatorLine
          row={item}
          hostName={section.name}
          detail={detailOf(item, now)}
          closing={closing.has(item.key)}
          onOpen={openRow}
          onClose={closeRow}
        />
      )}
    />
  );
}

function detailOf(row: SimulatorRow, now: number): string {
  if (row.kind === "pending") return row.attaching ? "Opening" : "Booting";
  if (row.kind === "ended") return simulatorSessionEndedLabel(row.reason);
  const countdown = simulatorIdleCountdownLabel(row.idleUntil, now);
  const version = simulatorVersionLabel(row);
  return countdown === null ? version : `${version} · ${countdown}`;
}

function GroupHeader({ group }: { group: SimulatorGroup }) {
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={`Simulators on ${group.name}${
        group.offline ? ", offline" : ""
      }`}
      style={styles.header}
    >
      <AppText
        kind="footnote"
        tone="muted"
        weight="600"
        numberOfLines={1}
        style={styles.name}
      >
        {hostLabelAtSentenceStart(group.name)}
      </AppText>
      {group.offline && (
        <AppText kind="footnote" tone="muted">
          Offline
        </AppText>
      )}
    </View>
  );
}

const SimulatorLine = memo(function SimulatorLine({
  row,
  hostName,
  detail,
  closing,
  onOpen,
  onClose,
}: {
  row: SimulatorRow;
  hostName: string;
  detail: string;
  closing: boolean;
  onOpen: (row: SimulatorRow, hostName: string) => void;
  onClose: (row: SimulatorRow) => void;
}) {
  const { kind, name } = row;
  const agent = kind === "live" && row.drivenByAgent;
  const actions: SwipeAction[] =
    kind === "pending" || closing
      ? []
      : [
          {
            title: kind === "ended" ? "Dismiss" : "Close",
            symbol: "xmark",
            destructive: kind === "live",
            onPress: () => onClose(row),
          },
        ];
  return (
    <ListRow
      symbol="iphone"
      title={name}
      detail={detail}
      note={agent ? "Agent" : null}
      actions={actions}
      off={closing}
      busy={closing || kind === "pending"}
      selected={false}
      onPress={kind === "ended" ? null : () => onOpen(row, hostName)}
    >
      {agent && (
        <AppText kind="footnote" tone="accent">
          Agent
        </AppText>
      )}
    </ListRow>
  );
});

const styles = StyleSheet.create({
  name: { flex: 1 },
  header: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
  },
});
