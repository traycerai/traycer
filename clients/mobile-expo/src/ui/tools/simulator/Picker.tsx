import type {
  SimulatorInstanceChoice,
  SimulatorSummary,
} from "@traycer/protocol/host/simulator/schemas";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, SectionList, StyleSheet, View } from "react-native";
import { isBrowserDeviceOffline } from "@/components/epic-canvas/sidebar/browser-device-availability";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
} from "@/lib/host/host-name";
import {
  fresherSimulatorRead,
  splitSimulatorDevices,
  type SimulatorRunningCopy,
} from "@/lib/simulator-view/simulator-device-split";
import { simulatorVersionLabel } from "@/lib/simulator-view/simulator-labels";
import type { ComputerClient } from "../../../client";
import type { Remote } from "../../../live/directory/rpc";
import { openTask } from "../../../live/directory/task";
import { useReadable } from "../../../live/directory/use-readable";
import { HostPicker } from "../../create/computers/HostPicker";
import { useHosts } from "../../create/computers/placement";
import {
  AppText,
  EmptyState,
  haptic,
  IconButton,
  MenuButton,
  Row,
  SkeletonRows,
} from "../../parts";
import { useCell } from "../../settings/machine/cell";
import { liveOf } from "../../settings/machine/hosts/live";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { useOwner } from "../terminal/computers";
import { devicesOf, hasCopies, serves } from "./calls";
import type { OpenRequest } from "./opens";
import { useSimulatorSwitch } from "./states";

type Target = OpenRequest["target"];

interface DeviceRow {
  readonly key: string;
  readonly target: Target;
  readonly detail: string;
  /** What a tap does. */
  readonly verb: "Watch" | "Open" | "Boot";
  readonly instance: SimulatorInstanceChoice;
}

function runningRow(copy: SimulatorRunningCopy): DeviceRow {
  if (copy.kind === "device")
    return {
      key: copy.device.simulatorId,
      target: copy.device,
      detail: simulatorVersionLabel(copy.device),
      verb: "Open",
      instance: copy.device.simulatorId,
    };
  const { instance } = copy;
  const version = simulatorVersionLabel(instance);
  return {
    key: instance.instanceKey,
    target: instance,
    detail:
      instance.cloneOfName === null
        ? version
        : `Copy of ${instance.cloneOfName} · ${version}`,
    verb: instance.drivenByAgent ? "Watch" : "Open",
    instance: instance.instanceKey,
  };
}

const coldRow = (device: SimulatorSummary): DeviceRow => ({
  key: device.simulatorId,
  target: device,
  detail: simulatorVersionLabel(device),
  verb: "Boot",
  instance: "auto",
});

interface PickerProps {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly onPick: (request: OpenRequest) => void;
}

/** A simulator to open in the task, from any computer. For a sheet. */
export function SimulatorPicker(props: PickerProps) {
  const { computer, taskId } = props;
  const { rows } = useReadable(openTask(computer, taskId));
  const { hosts } = useHosts(computer);
  const navigator = useNavigator();
  const [chosen, choose] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const inTask = useMemo(
    () => new Set(rows.flatMap((row) => row.hostId ?? [])),
    [rows],
  );
  const [only] = inTask;
  const hostId =
    chosen ?? (inTask.size === 1 ? only : (computer.remote?.hostId ?? ""));
  const { owner, unreachable, retry } = useOwner(computer, hostId);
  useBar({
    title: "Add simulator",
    search: { placeholder: "Search devices", onChange: setQuery },
  });
  const host = hosts.find((option) => option.hostId === hostId);
  const hostName = hostNameFromLabel(host?.name ?? null, hostId);
  const computerRow = (
    <Row
      symbol="desktopcomputer"
      title="Computer"
      value={hostName}
      trailing="chevron"
      onPress={() =>
        navigator.push({
          title: "Computer",
          render: () => (
            <HostPicker
              computer={computer}
              selected={hostId}
              inTask={inTask}
              wakes={null}
              onPick={choose}
            />
          ),
        })
      }
    />
  );
  const name = hostLabelAtSentenceStart(hostName);
  const remote = owner?.remote ?? null;
  if (remote === null || isBrowserDeviceOffline(host))
    return (
      <Devices
        header={computerRow}
        empty={
          isBrowserDeviceOffline(host) ? (
            <EmptyState symbol="wifi.slash" title={`${name} is offline.`} />
          ) : unreachable ? (
            <Unreached hostName={hostName} retry={retry} />
          ) : (
            <SkeletonRows count={4} />
          )
        }
        sections={[]}
        footer={null}
        copies={false}
        onPick={() => undefined}
      />
    );
  return (
    <OnComputer
      key={hostId}
      {...props}
      remote={remote}
      hostName={hostName}
      query={query}
      header={computerRow}
    />
  );
}

function Unreached({
  hostName,
  retry,
}: {
  hostName: string;
  retry: () => void;
}) {
  return (
    <EmptyState
      symbol="exclamationmark.triangle"
      title={`Couldn't reach ${hostName}.`}
      action={{ label: "Try again", onPress: retry }}
    />
  );
}

function OnComputer({
  computer,
  taskId,
  onPick,
  remote,
  hostName,
  query,
  header,
}: PickerProps & {
  remote: Remote;
  hostName: string;
  query: string;
  header: ReactElement;
}) {
  const navigator = useNavigator();
  const active = useScreenActive();
  const name = hostLabelAtSentenceStart(hostName);
  const lists = serves(remote, "simulator.list");
  const copies = hasCopies(remote);
  const cell = devicesOf(remote, taskId);
  const devices = useCell(active && lists === true ? cell : null);
  const running = useCell(
    active && copies === true ? liveOf(remote).simulators : null,
  );
  const status = useCell(
    active && serves(remote, "simulator.status") === true
      ? liveOf(remote).simulatorStatus
      : null,
  );
  // Turning simulators on answers before the tools are there, so the devices
  // are asked for again each time the tools' own state moves.
  const pack = status.data?.packState.kind ?? null;
  const seen = useRef(pack);
  useEffect(() => {
    if (pack === null || pack === seen.current) return;
    if (seen.current !== null) void cell.reread();
    seen.current = pack;
  }, [pack, cell]);

  const state = devices.data ?? cell.getSnapshot().data;
  const instances = copies === true ? (running.data?.instances ?? null) : null;
  const sections = useMemo(() => {
    if (state === null) return [];
    const split = splitSimulatorDevices({
      simulators: state.simulators,
      instances,
      fresher: fresherSimulatorRead({
        devicesUpdatedAt: devices.at ?? 0,
        instancesUpdatedAt: running.at ?? 0,
      }),
    });
    const words = query.trim().toLowerCase();
    const matching = (rows: readonly DeviceRow[]) =>
      rows.filter(({ target }) =>
        `${target.name} ${simulatorVersionLabel(target)}`
          .toLowerCase()
          .includes(words),
      );
    return [
      {
        title: "Running",
        none: "Nothing running.",
        data: matching(split.running.map(runningRow)),
      },
      {
        title: "Not running",
        none: "No other devices.",
        data: matching(split.cold.map(coldRow)),
      },
    ];
  }, [state, instances, devices.at, running.at, query]);

  let note = null;
  if (lists === false)
    note = (
      <EmptyState
        symbol="arrow.down.circle"
        title={`${name} needs an update before it can run simulators.`}
      />
    );
  else if (devices.failed || (copies === true && running.failed))
    note = (
      <Unreached
        hostName={hostName}
        retry={() => {
          remote.connection.retry();
          void devices.refresh();
          void running.refresh();
        }}
      />
    );
  else if (state?.platforms.every((platform) => !platform.available) === true)
    note = (
      <EmptyState symbol="iphone" title={`${name} can't run simulators.`} />
    );
  return (
    <Devices
      header={
        <>
          {header}
          {state?.packState.kind === "off" && (
            <TurnOn remote={remote} hostName={hostName} />
          )}
        </>
      }
      sections={note === null ? sections : []}
      empty={note ?? <SkeletonRows count={4} />}
      footer={
        state === null || copies === true
          ? null
          : copies === false
            ? `${name} needs an update before it can boot another copy.`
            : `Asking ${hostName} about mobile simulators.`
      }
      copies={instances !== null}
      onPick={(row, instance) => {
        const { simulatorId, platform, name, version } = row.target;
        haptic("tap");
        onPick({
          computer,
          taskId,
          hostId: remote.hostId,
          hostName,
          target: { simulatorId, platform, name, version },
          instance,
        });
        navigator.back();
      }}
    />
  );
}

function TurnOn({ remote, hostName }: { remote: Remote; hostName: string }) {
  const { writing, write } = useSimulatorSwitch(remote);
  return (
    <Row
      symbol="iphone.slash"
      title={`Simulators on ${hostName} are off.`}
      value={write === null || writing ? undefined : "Turn on"}
      trailing={writing && <ActivityIndicator />}
      disabled={writing}
      onPress={write === null ? undefined : () => write(true)}
    />
  );
}

interface Section {
  readonly title: string;
  /** Said when the section has no rows. */
  readonly none: string;
  readonly data: readonly DeviceRow[];
}

function Devices({
  header,
  empty,
  sections,
  footer,
  copies,
  onPick,
}: {
  header: ReactElement;
  /** Drawn in place of the sections while there are none. */
  empty: ReactElement;
  sections: readonly Section[];
  footer: string | null;
  /** The computer can boot a second copy of a running simulator. */
  copies: boolean;
  onPick: (row: DeviceRow, instance: SimulatorInstanceChoice) => void;
}) {
  return (
    <SectionList
      sections={sections}
      keyExtractor={(row) => row.key}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      stickySectionHeadersEnabled={false}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={
        footer === null ? undefined : (
          <AppText kind="footnote" tone="muted" style={styles.words}>
            {footer}
          </AppText>
        )
      }
      renderSectionHeader={({ section }) => (
        <AppText
          kind="footnote"
          tone="muted"
          weight="600"
          accessibilityRole="header"
          style={styles.words}
        >
          {section.title}
        </AppText>
      )}
      renderSectionFooter={({ section }) =>
        section.data.length === 0 ? (
          <AppText kind="subhead" tone="muted" style={styles.none}>
            {section.none}
          </AppText>
        ) : null
      }
      renderItem={({ item }) => (
        <View style={styles.device}>
          <View style={styles.grow}>
            <Row
              symbol="iphone"
              title={item.target.name}
              subtitle={item.detail}
              value={item.verb}
              onPress={() => onPick(item, item.instance)}
            />
          </View>
          {item.verb !== "Boot" && (
            <MenuButton
              items={[
                {
                  title: "Boot another",
                  symbol: "plus.square.on.square",
                  disabled: !copies,
                  onPress: () => onPick(item, "new"),
                },
              ]}
            >
              <IconButton
                symbol="ellipsis"
                label={`More for ${item.target.name}`}
                onPress={null}
              />
            </MenuButton>
          )}
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  words: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 6 },
  device: { flexDirection: "row", alignItems: "center" },
  grow: { flex: 1 },
  none: { paddingHorizontal: 16, paddingVertical: 8 },
});
