import type {
  SimulatorSession,
  SimulatorState,
  SimulatorSummary,
} from "@traycer/protocol/host/simulator/schemas";
import type { SimulatorHardwareButton } from "@traycer/protocol/host/simulator/stream-contracts";
import type { SFSymbol } from "expo-symbols";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { toByteArray } from "react-native-quick-base64";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  hostNameFromLabel,
  hostLabelAtSentenceStart,
} from "@/lib/host/host-name";
import {
  hardwareButtonLabel,
  hardwareButtonsForPlatform,
  nextOrientation,
} from "@/lib/simulator-view/simulator-input-encoding";
import { simulatorVersionLabel } from "@/lib/simulator-view/simulator-labels";
import {
  findInstanceForKey,
  findSessionFor,
  findSimulatorForTile,
  type SimulatorInstanceIdentity,
  type SimulatorTileTarget,
} from "@/lib/simulator-view/simulator-tile-target";
import type { ComputerClient } from "../../../client";
import { call, type Remote } from "../../../live/directory/rpc";
import { useReadable } from "../../../live/directory/use-readable";
import { useAppearance } from "../../appearance";
import { useHosts } from "../../create/computers/placement";
import { AppText, IconButton, toast } from "../../parts";
import { storeFile } from "../../resources/files/assets";
import { shareFile } from "../../resources/files/share";
import { confirmDestructive } from "../../settings/controls";
import { useCell } from "../../settings/machine/cell";
import { sayFailed } from "../../settings/machine/hosts/failed";
import { liveOf } from "../../settings/machine/hosts/live";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { Sheet } from "../../shell/sheet";
import { useScreenActive } from "../../shell/stack";
import { useInUse } from "../browser/in-use";
import { connectionKey } from "../connection";
import { useOwner } from "../terminal/computers";
import { hasCopies, openSimulator, reread, serves, type Device } from "./calls";
import { simulatorCatalog } from "./catalog";
import { namesCopy, startOpening, type Opening } from "./opens";
import type { SurfaceFacts } from "./page/protocol";
import { useSimulators } from "./sessions";
import { SimulatorSettings } from "./Settings";
import { SimulatorPage, type PageHandle } from "./SimulatorPage";
import {
  Inventory,
  NotReady,
  SimulatorName,
  Stopped,
  Unavailable,
  Waiting,
} from "./states";

/** A simulator being booted or joined, or one that is there to show. */
export type ShownSimulator =
  | { readonly opening: Opening }
  | {
      readonly device: Device;
      /** Boot it without asking, as the person already has. */
      readonly connect: boolean;
      /** This screen opened its session, so closing the screen's one ends it. */
      readonly opened: boolean;
    };

interface Shared {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly show: (shown: ShownSimulator) => void;
  /** Goes back, unless the person already did. */
  readonly leave: () => void;
}

/** One simulator, from booting to its live screen. */
export function Simulator({
  computer,
  taskId,
  first,
}: {
  computer: ComputerClient;
  taskId: string;
  first: ShownSimulator;
}) {
  const [shown, show] = useState(first);
  const navigator = useNavigator();
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // A session can end before the answer that ended it arrives, so this belongs
  // to the whole screen and not to the live picture.
  const [leave] = useState(() => () => {
    if (here.current) navigator.back();
  });
  const shared: Shared = { computer, taskId, show, leave };
  const { colors } = useAppearance();
  const { name } =
    "opening" in shown ? shown.opening.request.target : shown.device;
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <SimulatorName value={name}>
        {"opening" in shown ? (
          <Booting {...shared} opening={shown.opening} />
        ) : (
          <OnComputer
            key={JSON.stringify([
              shown.device.hostId,
              shown.device.simulatorId,
            ])}
            {...shared}
            {...shown}
          />
        )}
      </SimulatorName>
    </View>
  );
}

function Booting({ opening, show }: Shared & { opening: Opening }) {
  const { target, instance } = opening.request;
  const state = useSyncExternalStore(opening.subscribe, opening.get);
  const arrived = useEffectEvent(show);
  useEffect(() => {
    if (state.kind === "open")
      arrived({
        device: state.device,
        connect: state.connect,
        opened: !state.connect,
      });
  }, [state]);
  if (state.kind === "failed")
    return (
      <Stopped
        symbol="exclamationmark.triangle"
        title={`Couldn't open ${target.name}`}
        detail={state.message}
        retry={() => show({ opening: startOpening(opening.request) })}
      />
    );
  return namesCopy(instance) ? (
    <Waiting title={`Opening ${target.name}…`} />
  ) : (
    <Waiting
      title={`Booting ${target.name}…`}
      detail="This can take a minute."
    />
  );
}

type OnComputerProps = Shared & Extract<ShownSimulator, { device: Device }>;

function OnComputer(props: OnComputerProps) {
  const { computer, taskId, device } = props;
  const { owner, unreachable, retry } = useOwner(computer, device.hostId);
  const remote = owner?.remote ?? null;
  const inFront = useScreenActive();
  const inUse = useInUse();
  const [settings, setSettings] = useState(false);
  const visible = inFront || (inUse && settings);
  const { live, state } = useSimulators(remote, taskId, visible);
  const { hosts } = useHosts(computer);
  const hostName = hostNameFromLabel(
    hosts.find((host) => host.hostId === device.hostId)?.name ?? null,
    device.hostId,
  );
  const [wasLive, setWasLive] = useState(false);
  const [opened, setOpened] = useState(props.opened);

  const copies = remote === null ? null : hasCopies(remote);
  // Nothing is decided about sessions before the computer's version is known:
  // read as an older one, an agent's session would pass for the person's.
  const session =
    remote === null || copies === null
      ? null
      : findSessionFor(state, device.simulatorId, copies, remote.userId);
  if (session !== null && !wasLive) setWasLive(true);

  if (unreachable)
    return (
      <Stopped
        symbol="wifi.exclamationmark"
        title={hostLabelAtSentenceStart(hostName)}
        detail="This computer is unreachable."
        retry={retry}
      />
    );
  if (remote === null) return <Asking hostName={hostName} />;
  const again = () => {
    remote.connection.retry();
    live?.retry();
  };
  if (live?.lifecycle === "unsupported")
    return (
      <Unavailable
        remote={remote}
        hostName={hostName}
        platforms={[]}
        reason={live.errorMessage}
        ask={again}
      />
    );
  if (state === null)
    return live?.lifecycle === "failed" || live?.lifecycle === "closed" ? (
      <Stopped
        symbol="exclamationmark.triangle"
        title={`Couldn't reach the mobile simulators on ${hostName}`}
        detail={live.errorMessage}
        retry={again}
      />
    ) : (
      <Asking hostName={hostName} />
    );
  return (
    <NotReady
      remote={remote}
      hostName={hostName}
      state={state}
      ask={() => live?.refresh()}
    >
      {copies === null ? (
        <Asking hostName={hostName} />
      ) : session === null ? (
        <NotOpen
          {...props}
          remote={remote}
          hostName={hostName}
          state={state}
          copies={copies}
          active={visible}
          wasLive={wasLive}
          onOpened={() => setOpened(true)}
        />
      ) : (
        <Live
          key={connectionKey(remote)}
          {...props}
          remote={remote}
          state={state}
          session={session}
          copies={copies}
          closes={copies || opened}
          visible={visible}
          settings={settings}
          setSettings={setSettings}
        />
      )}
    </NotReady>
  );
}

function Asking({ hostName }: { hostName: string }) {
  return <Waiting title={`Asking ${hostName} about its simulators`} />;
}

/**
 * This task has no session on the simulator. One that is running is joined at
 * once, a cold one waits for the person, and one that just ended is left be.
 */
function NotOpen({
  taskId,
  device,
  connect,
  show,
  remote,
  hostName,
  state,
  copies,
  active,
  wasLive,
  onOpened,
}: OnComputerProps & {
  remote: Remote;
  hostName: string;
  state: SimulatorState;
  copies: boolean;
  active: boolean;
  wasLive: boolean;
  onOpened: () => void;
}) {
  const [connecting, setConnecting] = useState(false);
  const running = useCell(
    active && serves(remote, "simulator.instances") === true
      ? liveOf(remote).simulators
      : null,
  );
  const target = findSimulatorForTile(
    state.simulators,
    device,
    state.sessions,
    // A copy is told from its source only once this has answered. A failed
    // read counts as an answer, or a plain device would lose its way to boot.
    !copies || running.failed ? [] : (running.data?.instances ?? null),
  );

  async function open({ summary, sourceSimulatorId }: SimulatorTileTarget) {
    // A copy that is not running is gone, so another is made of its source.
    const lost = sourceSimulatorId !== null && !summary.booted;
    setConnecting(true);
    try {
      const { simulator, session } = await openSimulator(
        remote,
        {
          epicId: taskId,
          simulatorId: lost ? sourceSimulatorId : summary.simulatorId,
          platform: summary.platform,
          boot: true,
          ...(lost && { instance: "new" }),
        },
        null,
      );
      onOpened();
      // An Android device takes a new id when it boots.
      if (simulator.simulatorId !== device.simulatorId)
        show({
          device: {
            hostId: device.hostId,
            simulatorId: simulator.simulatorId,
            platform: simulator.platform,
            name: simulator.name,
            instanceKey: session.instanceKey ?? null,
          },
          connect: false,
          opened: true,
        });
    } catch (error) {
      sayFailed(error, "Couldn't open the simulator.");
    } finally {
      setConnecting(false);
    }
  }

  const canOpen = serves(remote, "simulator.open") === true;
  const asked = useRef(false);
  const join = useEffectEvent((found: SimulatorTileTarget) => {
    asked.current = true;
    void open(found);
  });
  const ready =
    canOpen &&
    active &&
    !wasLive &&
    target !== null &&
    !state.booting.includes(target.summary.simulatorId) &&
    (connect || target.summary.booted);
  useEffect(() => {
    if (ready && !asked.current) join(target);
  }, [ready, target]);

  return (
    <Inventory
      hostName={hostName}
      name={target?.summary.name ?? device.name}
      state={state}
      target={target}
      connecting={connecting}
      onConnect={canOpen ? (found) => void open(found) : null}
      onOpen={(other: SimulatorSummary) =>
        show({
          device: {
            hostId: device.hostId,
            simulatorId: other.simulatorId,
            platform: other.platform,
            name: other.name,
            instanceKey: null,
          },
          connect: true,
          opened: false,
        })
      }
    />
  );
}

/** What the simulator is called: the task's list knows a copy's own name. */
function useIdentity(
  computer: ComputerClient,
  remote: Remote,
  taskId: string,
  device: Device,
  session: SimulatorSession,
  state: SimulatorState,
): SimulatorInstanceIdentity {
  const { records } = useReadable(
    simulatorCatalog(computer.remote ?? remote, taskId),
  );
  const instanceKey = session.instanceKey ?? null;
  const listed = records.filter(
    (record) =>
      record.hostId === device.hostId &&
      record.endedReason === null &&
      record.instanceKey === instanceKey,
  );
  if (listed.length > 0)
    return {
      name: listed[0].name,
      version: listed[0].version,
      drivenByAgent: listed.some((record) => record.drivenByAgent),
    };
  const copy =
    instanceKey === null
      ? null
      : findInstanceForKey(state.simulators, instanceKey);
  if (copy !== null) return copy;
  const summary = state.simulators.find(
    (simulator) => simulator.simulatorId === device.simulatorId,
  );
  return {
    name: summary?.name ?? device.name,
    version: summary?.version ?? "",
    drivenByAgent: false,
  };
}

function screenshotName(name: string, at: Date): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const stamp = at.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `${slug || "simulator"}-${stamp}.png`;
}

const BUTTONS: Record<SimulatorHardwareButton, SFSymbol> = {
  home: "circle",
  back: "chevron.backward",
  recents: "square",
  appSwitcher: "square.stack",
  power: "power",
};

interface LiveProps extends Shared {
  readonly device: Device;
  readonly remote: Remote;
  readonly state: SimulatorState;
  readonly session: SimulatorSession;
  readonly copies: boolean;
  /** Close also ends the session, not only this screen. */
  readonly closes: boolean;
  readonly visible: boolean;
  readonly settings: boolean;
  readonly setSettings: (open: boolean) => void;
}

function Live(props: LiveProps) {
  const [stopped, setStopped] = useState(false);
  return stopped ? (
    <Stopped
      symbol="exclamationmark.triangle"
      title="Couldn't show this simulator."
      detail={null}
      retry={() => setStopped(false)}
    />
  ) : (
    <LiveScreen {...props} onFailed={() => setStopped(true)} />
  );
}

function LiveScreen({
  computer,
  taskId,
  device,
  leave,
  remote,
  state,
  session,
  copies,
  closes,
  visible,
  settings,
  setSettings,
  onFailed,
}: LiveProps & { onFailed: () => void }) {
  const { simulatorId } = device;
  const { platform } = session;
  const instanceKey = session.instanceKey ?? null;
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const { name, version, drivenByAgent } = useIdentity(
    computer,
    remote,
    taskId,
    device,
    session,
    state,
  );
  const page = useRef<PageHandle>(null);
  const [facts, setFacts] = useState<SurfaceFacts>({
    input: false,
    orientation: "portrait",
  });
  const [busy, setBusy] = useState<"rotate" | "screenshot" | "off" | null>(
    null,
  );
  useEffect(() => () => setSettings(false), [setSettings]);

  async function run(
    kind: NonNullable<typeof busy>,
    action: () => Promise<unknown>,
    failed: string,
  ) {
    setBusy(kind);
    try {
      await action();
    } catch (error) {
      sayFailed(error, failed);
    } finally {
      setBusy(null);
    }
  }

  function rotate() {
    // The picture's own stream turns an iPhone. Android has an action for it.
    if (platform === "ios") return page.current?.send({ type: "rotate" });
    const value = nextOrientation(facts.orientation);
    void run(
      "rotate",
      () =>
        call(
          remote,
          "simulator.action",
          {
            epicId: taskId,
            simulatorId,
            action: { type: "setOrientation", value },
          },
          null,
        ),
      "The simulator didn't take that.",
    );
  }

  function screenshot() {
    void run(
      "screenshot",
      async () => {
        const { pngBase64 } = await call(
          remote,
          "simulator.screenshot",
          { epicId: taskId, simulatorId },
          null,
        );
        const file = await storeFile(
          screenshotName(name, new Date()),
          toByteArray(pngBase64),
        ).catch(() => null);
        if (file === null)
          return toast({
            tone: "error",
            message: "Couldn't save the screenshot.",
          });
        await shareFile(file);
      },
      "Couldn't take a screenshot.",
    );
  }

  const powersOff = copies
    ? instanceKey !== null && serves(remote, "simulator.powerOff") === true
    : serves(remote, "simulator.shutdown") === true;
  function powerOff(confirm: boolean) {
    void run(
      "off",
      async () => {
        if (copies && instanceKey !== null) {
          const answer = await call(
            remote,
            "simulator.powerOff",
            { instanceKey, confirm },
            null,
          );
          if (answer.kind === "confirm-required")
            return confirmDestructive({
              title: `Power off ${name}?`,
              message:
                "An agent is using it right now. Powering it off ends every task's session on it and stops the agent's work there.",
              action: "Power off",
              onConfirm: () => powerOff(true),
            });
        } else
          await call(
            remote,
            "simulator.shutdown",
            { epicId: taskId, simulatorId, platform },
            null,
          );
        reread(remote);
        leave();
      },
      "Couldn't power the simulator off.",
    );
  }

  function close() {
    leave();
    if (!closes || serves(remote, "simulator.close") !== true) return;
    const { sessionId } = session;
    // Without a session this would end an agent's too.
    if (copies && sessionId === undefined) return;
    void call(
      remote,
      "simulator.close",
      {
        epicId: taskId,
        simulatorId,
        shutdown: false,
        ...(copies && { sessionId }),
      },
      null,
    ).then(
      () => reread(remote),
      (error: unknown) => sayFailed(error, "Couldn't close the simulator."),
    );
  }

  const acts = serves(remote, "simulator.action") === true;
  useBar({
    title: name,
    right: [
      {
        label: "More",
        symbol: "ellipsis",
        menu: [
          {
            title: "Simulator settings",
            symbol: "slider.horizontal.3",
            disabled: !acts,
            onPress: () => setSettings(true),
          },
          {
            title: "Close",
            symbol: "xmark",
            onPress: close,
          },
          {
            title: "Power off",
            symbol: "power",
            destructive: true,
            disabled: !powersOff || busy === "off",
            onPress: () =>
              confirmDestructive({
                title: `Power off ${name}?`,
                message: copies
                  ? "Power off ends every task's session on it. A copy is deleted when it powers off."
                  : "The simulator shuts down for everyone viewing it in this task. Apps installed on it stay installed.",
                action: "Power off",
                onConfirm: () => powerOff(false),
              }),
          },
        ],
      },
    ],
  });

  return (
    <>
      <View style={styles.version}>
        <AppText kind="footnote" tone="muted" numberOfLines={1}>
          {simulatorVersionLabel({ platform, version })}
        </AppText>
        {drivenByAgent && (
          <AppText kind="footnote" tone="accent">
            Agent
          </AppText>
        )}
      </View>
      <View style={styles.screen}>
        <SimulatorPage
          ref={page}
          client={remote.streamClient}
          options={{
            epicId: taskId,
            hostId: device.hostId,
            simulatorId,
            platform,
            name,
            appPlatform: "ios",
          }}
          visible={visible}
          onFailed={onFailed}
          onEvent={(event) => {
            if (event.type === "facts") setFacts(event.facts);
            else remote.connection.retry();
          }}
        />
      </View>
      <View
        style={[
          styles.bar,
          { paddingBottom: bottom, borderColor: colors.border },
        ]}
      >
        {hardwareButtonsForPlatform(platform).map((button) => (
          <IconButton
            key={button}
            symbol={BUTTONS[button]}
            label={hardwareButtonLabel(button)}
            disabled={!facts.input}
            onPress={() => page.current?.send({ type: "button", button })}
          />
        ))}
        <Working on={busy === "rotate"}>
          <IconButton
            symbol="rotate.right"
            label="Rotate"
            disabled={
              busy !== null || (platform === "ios" ? !facts.input : !acts)
            }
            onPress={rotate}
          />
        </Working>
        <Working on={busy === "screenshot"}>
          <IconButton
            symbol="camera"
            label="Save a screenshot"
            disabled={
              busy !== null || serves(remote, "simulator.screenshot") !== true
            }
            onPress={screenshot}
          />
        </Working>
      </View>
      {settings && (
        <Sheet
          title="Simulator settings"
          detents="half"
          onClose={() => setSettings(false)}
        >
          <SimulatorSettings
            remote={remote}
            taskId={taskId}
            simulatorId={simulatorId}
            platform={platform}
          />
        </Sheet>
      )}
    </>
  );
}

function Working({ on, children }: { on: boolean; children: ReactNode }) {
  const { colors } = useAppearance();
  return on ? (
    <View style={styles.working}>
      <ActivityIndicator size="small" color={colors.muted} />
    </View>
  ) : (
    children
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  version: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  bar: {
    flexDirection: "row",
    justifyContent: "space-evenly",
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  working: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
