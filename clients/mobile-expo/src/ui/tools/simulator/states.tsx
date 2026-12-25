import type {
  SimulatorPlatformAvailability,
  SimulatorState,
  SimulatorSummary,
} from "@traycer/protocol/host/simulator/schemas";
import type { SFSymbol } from "expo-symbols";
import { createContext, type ReactNode, use, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from "react-native";
import {
  simulatorPlatformLabel,
  simulatorVersionLabel,
} from "@/lib/simulator-view/simulator-labels";
import { orderSimulators } from "@/lib/simulator-view/simulator-sessions-coordinator";
import type { SimulatorTileTarget } from "@/lib/simulator-view/simulator-tile-target";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { call, type Remote } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { AppText, EmptyState, Group, PrimaryButton, Row } from "../../parts";
import { useCell } from "../../settings/machine/cell";
import { sayFailed } from "../../settings/machine/hosts/failed";
import { liveOf } from "../../settings/machine/hosts/live";
import { useBar } from "../../shell/bar";
import { reread, serves } from "./calls";

/** The simulator a screen is about, which titles it until its picture shows. */
export const SimulatorName = createContext("Simulator");

function Centered({ children }: { children: ReactNode }) {
  useBar({ title: use(SimulatorName) });
  return (
    <ScrollView
      alwaysBounceVertical={false}
      contentContainerStyle={styles.centered}
    >
      {children}
    </ScrollView>
  );
}

export function Waiting({ title, detail }: { title: string; detail?: string }) {
  return (
    <Centered>
      <ActivityIndicator />
      <AppText
        kind="subhead"
        tone="muted"
        accessibilityLiveRegion="polite"
        style={styles.words}
      >
        {title}
      </AppText>
      {detail !== undefined && (
        <AppText kind="footnote" tone="muted" style={styles.words}>
          {detail}
        </AppText>
      )}
    </Centered>
  );
}

export function Stopped({
  title,
  detail,
  symbol,
  retry,
}: {
  title: string;
  detail: string | null;
  symbol: SFSymbol;
  retry: (() => void) | null;
}) {
  return (
    <Centered>
      <EmptyState
        symbol={symbol}
        title={title}
        detail={detail ?? undefined}
        action={
          retry === null ? undefined : { label: "Try again", onPress: retry }
        }
      />
    </Centered>
  );
}

/** The computer runs neither platform, or cannot show either to this app. */
export function Unavailable({
  remote,
  hostName,
  platforms,
  reason,
  ask,
}: {
  remote: Remote;
  hostName: string;
  platforms: readonly SimulatorPlatformAvailability[];
  reason: string | null;
  /** Asks again on the stream this state came from. */
  ask: () => void;
}) {
  const known = serves(remote, "simulator.status") === true;
  const status = useCell(known ? liveOf(remote).simulatorStatus : null);
  const missing = platforms.filter(
    (platform) => !platform.available && platform.reason !== null,
  );
  return (
    <Centered>
      <EmptyState
        symbol="exclamationmark.triangle"
        title={`${hostLabelAtSentenceStart(hostName)} can't run simulators`}
        detail={reason ?? undefined}
        action={{
          label: "Check again",
          busy: status.loading,
          onPress: () => {
            ask();
            void status.refresh();
            reread(remote);
          },
        }}
      />
      {missing.length > 0 && (
        <Group style={styles.wide}>
          {missing.map((platform) => (
            <Row
              key={platform.platform}
              title={simulatorPlatformLabel(platform.platform)}
              subtitle={platform.reason ?? undefined}
            />
          ))}
        </Group>
      )}
    </Centered>
  );
}

/** Turns the computer's simulators on. The first time also downloads them. */
export function useSimulatorSwitch(remote: Remote) {
  const live = liveOf(remote);
  const config = useCell(
    serves(remote, "config.simulator.get") === true
      ? live.simulatorConfig
      : null,
  );
  const [writing, setWriting] = useState(false);
  async function write(enabled: boolean) {
    setWriting(true);
    try {
      const saved = await call(
        remote,
        "config.simulator.set",
        { enabled },
        null,
      );
      live.simulatorConfig.set(() => saved);
    } catch (error) {
      sayFailed(error, "Couldn't change the mobile simulators setting.");
    } finally {
      setWriting(false);
      if (serves(remote, "simulator.status") === true)
        void live.simulatorStatus.reread();
      reread(remote);
    }
  }
  return {
    enabled: config.data?.enabled === true,
    writing,
    write:
      serves(remote, "config.simulator.set") === true
        ? (enabled: boolean) => void write(enabled)
        : null,
  };
}

function SetUp({
  remote,
  hostName,
  platforms,
}: {
  remote: Remote;
  hostName: string;
  platforms: readonly SimulatorPlatformAvailability[];
}) {
  const { enabled, writing, write } = useSimulatorSwitch(remote);
  const { colors } = useAppearance();
  const available = platforms
    .filter((platform) => platform.available)
    .map((platform) => simulatorPlatformLabel(platform.platform));
  const what =
    available.length === 0
      ? "simulators"
      : `${available.join(" and ")} simulators`;
  const label = `Mobile simulators on ${hostName}`;
  return (
    <Centered>
      <EmptyState
        symbol="iphone"
        title={`Mobile simulators are off on ${hostName}`}
        detail={`Turn them on to run ${what} on that computer and work with them here. The first time, ${hostName} downloads the simulator tools (under 60 MB) and keeps them until you remove them in its settings.`}
      />
      <Group
        style={styles.wide}
        footer={
          write === null
            ? "This computer needs an update before it can turn mobile simulators on."
            : undefined
        }
      >
        <Row
          title={label}
          trailing={
            <>
              {writing && <ActivityIndicator color={colors.muted} />}
              <Switch
                accessibilityLabel={label}
                value={enabled}
                disabled={write === null || writing}
                trackColor={{ true: colors.success }}
                onValueChange={(on) => write?.(on)}
              />
            </>
          }
        />
      </Group>
    </Centered>
  );
}

function Installing({
  hostName,
  progress,
}: {
  hostName: string;
  progress: number | null;
}) {
  const { colors } = useAppearance();
  const percent = progress === null ? null : Math.round(progress * 100);
  return (
    <Centered>
      <EmptyState
        symbol="arrow.down.circle"
        title={`Setting up mobile simulators on ${hostName}`}
        detail={
          percent === null
            ? "Downloading the simulator tools."
            : `Downloading the simulator tools, ${percent}% done.`
        }
      >
        {percent === null ? (
          <ActivityIndicator color={colors.muted} />
        ) : (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={`Simulator tools download on ${hostName}`}
            accessibilityValue={{ min: 0, max: 100, now: percent }}
            style={[styles.track, { backgroundColor: colors.fill }]}
          >
            <View
              style={[
                styles.track,
                { width: `${percent}%`, backgroundColor: colors.primary },
              ]}
            />
          </View>
        )}
      </EmptyState>
    </Centered>
  );
}

/** What the computer says of its simulators until they are ready to show. */
export function NotReady({
  remote,
  hostName,
  state,
  ask,
  children,
}: {
  remote: Remote;
  hostName: string;
  state: SimulatorState;
  /** Has the computer look for its tools and simulators again. */
  ask: () => void;
  children: ReactNode;
}) {
  const { platforms, packState, hubState } = state;
  if (
    packState.kind === "unsupported" ||
    platforms.every((platform) => !platform.available)
  )
    return (
      <Unavailable
        remote={remote}
        hostName={hostName}
        platforms={platforms}
        reason={packState.kind === "unsupported" ? packState.reason : null}
        ask={ask}
      />
    );
  switch (packState.kind) {
    case "off":
      return (
        <SetUp remote={remote} hostName={hostName} platforms={platforms} />
      );
    case "installing":
      return <Installing hostName={hostName} progress={packState.progress} />;
    case "failed":
      return (
        <Stopped
          symbol="exclamationmark.triangle"
          title={`Couldn't set up mobile simulators on ${hostName}`}
          detail={packState.reason}
          retry={ask}
        />
      );
    case "ready":
      if (hubState.kind !== "failed") return children;
      return (
        <Stopped
          symbol="exclamationmark.triangle"
          title={`Mobile simulators stopped on ${hostName}`}
          detail={hubState.lastError}
          retry={ask}
        />
      );
  }
}

/** A copy goes with its last session, so one that is not running is gone. */
const isLostCopy = ({ sourceSimulatorId, summary }: SimulatorTileTarget) =>
  sourceSimulatorId !== null && !summary.booted;

function targetSentence(target: SimulatorTileTarget): string {
  if (isLostCopy(target))
    return "This copy is gone. Booting makes another, which can take a minute.";
  if (target.summary.booted) return "Running, not yet open in this task.";
  return "Powered off. Connecting boots it, which can take a minute.";
}

function connectLabel(target: SimulatorTileTarget): string {
  if (isLostCopy(target)) return "Boot another copy";
  return target.summary.booted ? "Connect" : "Boot and connect";
}

/** The simulator is not open in this task: open it, or another one. */
export function Inventory({
  hostName,
  name,
  state,
  target,
  connecting,
  onConnect,
  onOpen,
}: {
  hostName: string;
  name: string;
  state: SimulatorState;
  /** Null when the computer no longer lists it. */
  target: SimulatorTileTarget | null;
  connecting: boolean;
  /** Null when the computer cannot open one. */
  onConnect: ((target: SimulatorTileTarget) => void) | null;
  onOpen: (simulator: SimulatorSummary) => void;
}) {
  const { colors } = useAppearance();
  const others = orderSimulators(state.simulators).filter(
    (simulator) => simulator.simulatorId !== target?.summary.simulatorId,
  );
  return (
    <Centered>
      <EmptyState
        symbol="iphone"
        title={name}
        detail={
          target === null
            ? `${hostLabelAtSentenceStart(hostName)} no longer lists this simulator. Pick another below.`
            : targetSentence(target)
        }
      >
        {target !== null && (
          <PrimaryButton
            label={connectLabel(target)}
            busy={
              connecting || state.booting.includes(target.summary.simulatorId)
            }
            disabled={onConnect === null}
            onPress={() => onConnect?.(target)}
          />
        )}
      </EmptyState>
      {others.length > 0 && (
        <Group title={`Other simulators on ${hostName}`} style={styles.wide}>
          {others.map((simulator) => {
            const booting = state.booting.includes(simulator.simulatorId);
            return (
              <Row
                key={simulator.simulatorId}
                symbol="iphone"
                title={simulator.name}
                subtitle={simulatorVersionLabel(simulator)}
                value={!booting && simulator.booted ? "Running" : undefined}
                trailing={
                  booting ? (
                    <ActivityIndicator color={colors.muted} />
                  ) : undefined
                }
                disabled={onConnect === null || booting}
                onPress={() => onOpen(simulator)}
              />
            );
          })}
        </Group>
      )}
    </Centered>
  );
}

const styles = StyleSheet.create({
  centered: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingVertical: 24,
  },
  words: { textAlign: "center", marginHorizontal: 32 },
  wide: { alignSelf: "stretch" },
  track: { width: 220, height: 4, borderRadius: 2, overflow: "hidden" },
});
