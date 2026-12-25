import { useState } from "react";
import {
  SIMULATOR_IDLE_MINUTES_MAX,
  SIMULATOR_IDLE_MINUTES_MIN,
  type SimulatorStatusResponse,
} from "@traycer/protocol/host/simulator/schemas";
import {
  simulatorSetupPlatforms,
  simulatorSetupPromptContent,
} from "@/lib/simulator-view/simulator-setup-agent";
import {
  simulatorIdleCountdownLabel,
  simulatorVersionLabel,
} from "@/lib/simulator-view/simulator-labels";
import { simulatorVerbsAreV11 } from "@/lib/simulator-view/simulator-host-version";
import { formatHostProgressBytes } from "@/lib/host/host-progress-copy";
import { openTarget } from "../../../shell/targets";
import {
  confirmDestructive,
  Field,
  Group,
  Note,
  Page,
  Pending,
  Row,
  rpc,
  Toggle,
  type Remote,
} from "../../controls";
import { useSettings } from "../../frame";
import { HostGate } from "../access";
import { useCell } from "../cell";
import {
  enabledRowDescription,
  PLATFORM_LABELS,
  type SimulatorStatusPhase,
} from "../reference/simulators";
import { useTitlesOf } from "../worktrees/titles";
import { sayFailed } from "./failed";
import { liveOf, type Answer } from "./live";
import { draftOnHost } from "./setup-draft";
import { useHost, type HostState } from "./state";

type Instance = Answer<"simulator.instances">["instances"][number];

const SETTING_FAILED = "Couldn't change the mobile simulators setting.";

/** The iOS Simulators and Android Emulators one computer can run. */
export function SimulatorsPage({
  hostId,
  name,
}: {
  hostId: string;
  name: string;
}) {
  const host = useHost(hostId, name);
  return (
    <Page refresh={host.refresh}>
      <HostGate target={host.target}>
        {(remote) =>
          host.supports("config.simulator.get") &&
          host.supports("config.simulator.set") ? (
            <Simulators host={host} remote={remote} />
          ) : (
            <Note>
              {`${host.name} needs an update before it can run mobile simulators.`}
            </Note>
          )
        }
      </HostGate>
    </Page>
  );
}

function Simulators({ host, remote }: { host: HostState; remote: Remote }) {
  const { name, canEdit } = host;
  const live = liveOf(remote);
  const config = useCell(live.simulatorConfig);
  const answersStatus = host.supports("simulator.status");
  const status = useCell(answersStatus ? live.simulatorStatus : null);
  const [writing, setWriting] = useState<"setting" | "remove" | null>(null);

  if (config.data === null && !config.failed)
    return <Pending label="mobile simulators" reading={config} />;

  const write = async (action: () => Promise<unknown>, failed: string) => {
    try {
      await action();
      await Promise.all([
        live.simulatorConfig.reread(),
        answersStatus ? live.simulatorStatus.reread() : null,
      ]);
    } catch (error) {
      sayFailed(error, failed);
    } finally {
      setWriting(null);
    }
  };
  const setEnabled = (enabled: boolean) => {
    setWriting("setting");
    void write(
      () => rpc(remote, "config.simulator.set", { enabled }),
      SETTING_FAILED,
    );
  };
  const enabled = config.data?.enabled === true;
  const locked = !canEdit || config.failed || writing !== null;
  const phase: SimulatorStatusPhase = !answersStatus
    ? "unadvertised"
    : status.failed
      ? "failed"
      : status.data === null
        ? "checking"
        : "read";
  const unsupported = status.data?.packState.kind === "unsupported";
  const mayWriteIdle =
    simulatorVerbsAreV11(remote.unaryVersion("config.simulator.set")) === true;
  const idleMinutes = config.data?.idleMinutes ?? null;
  return (
    <>
      <Group
        footer={
          !enabled && status.data !== null && unsupported
            ? simulatorSetupPlatforms(status.data).length > 0
              ? `Set up a platform on ${name} to turn this on.`
              : `${name} can't run mobile simulators.`
            : undefined
        }
      >
        <Toggle
          label="Use mobile simulators"
          detail={enabledRowDescription({
            rowDescription:
              "Run this host's mobile simulators in a tile and let agents drive them. Turning this on downloads the simulator tools once, under 60 MB.",
            switches: {
              enabled,
              locked,
              unreadable: config.failed,
              writing: writing === "setting",
              write: () => undefined,
            },
            status: status.data,
            statusPhase: phase,
            hostName: name,
          })}
          value={enabled}
          disabled={
            locked ||
            (!enabled &&
              (phase === "checking" || phase === "failed" || unsupported))
          }
          onChange={setEnabled}
        />
      </Group>
      {answersStatus && (
        <Platforms
          host={host}
          status={status.data}
          failed={status.failed}
          listed={enabled}
          checking={status.loading}
          onCheck={() => {
            if (status.failed) host.retry();
            void live.simulatorStatus.reread();
            if (host.supports("simulator.instances"))
              void live.simulators.reread();
          }}
        />
      )}
      {enabled && host.supports("simulator.instances") && (
        <Running host={host} remote={remote} />
      )}
      {enabled && mayWriteIdle && idleMinutes !== null && (
        <IdleMinutes
          key={idleMinutes}
          minutes={idleMinutes}
          disabled={!canEdit || writing !== null}
          onChange={(minutes) => {
            setWriting("setting");
            void write(
              () =>
                rpc(remote, "config.simulator.set", {
                  enabled: null,
                  idleMinutes: minutes,
                }),
              SETTING_FAILED,
            );
          }}
        />
      )}
      {status.data !== null &&
        (enabled || (status.data.installed ?? null) !== null) && (
          <Tools
            name={name}
            status={status.data}
            locked={locked}
            writing={writing}
            removable={host.supports("simulator.removeTools")}
            onRetry={() => setEnabled(true)}
            onRemove={() => {
              setWriting("remove");
              void write(
                () => rpc(remote, "simulator.removeTools", {}),
                "Couldn't remove the simulator tools.",
              );
            }}
          />
        )}
    </>
  );
}

function Platforms({
  host,
  status,
  failed,
  listed,
  checking,
  onCheck,
}: {
  host: HostState;
  status: SimulatorStatusResponse | null;
  failed: boolean;
  listed: boolean;
  checking: boolean;
  onCheck: () => void;
}) {
  const { startTask } = useSettings();
  const { hostId, name } = host;
  const missing =
    failed || status?.platforms.some(({ available }) => !available) === true;
  const settable =
    status !== null && simulatorSetupPlatforms(status).length > 0;
  if (!listed && !missing && !settable) return null;
  return (
    <Group
      title={listed ? "Platforms" : undefined}
      footer={listed && failed ? "Couldn't ask this host." : undefined}
    >
      {listed &&
        status?.platforms.map(({ platform, available, reason }) => (
          <Row
            key={platform}
            label={PLATFORM_LABELS[platform]}
            detail={
              available ? undefined : (reason ?? "Not available on this host.")
            }
            value={available ? "Available" : undefined}
          />
        ))}
      {settable && (
        <Row
          label="Set up with an agent"
          symbol="wand.and.stars"
          onPress={() => {
            draftOnHost(
              hostId,
              simulatorSetupPromptContent({ hostId, hostName: name, status }),
            );
            startTask();
          }}
        />
      )}
      {missing && (
        <Row
          label="Check again"
          symbol="arrow.clockwise"
          chevron={false}
          busy={checking}
          onPress={onCheck}
        />
      )}
    </Group>
  );
}

function Running({ host, remote }: { host: HostState; remote: Remote }) {
  const reading = useCell(liveOf(remote).simulators);
  const instances = reading.data?.instances ?? [];
  const titles = useTitlesOf(remote, [
    ...new Set(
      instances.flatMap(({ tasks }) => tasks.map(({ epicId }) => epicId)),
    ),
  ]);
  if (instances.length === 0)
    return (
      <Group title="Running now">
        <Row
          label={
            reading.failed
              ? "Couldn't ask this host."
              : reading.data === null
                ? "Asking this host…"
                : "No simulators are running on this host."
          }
        />
      </Group>
    );
  return (
    <>
      {instances.map((instance, index) => (
        <RunningSimulator
          key={instance.instanceKey}
          host={host}
          remote={remote}
          instance={instance}
          titles={titles}
          readAt={reading.at ?? 0}
          title={index === 0 ? "Running now" : undefined}
          footer={
            index === instances.length - 1
              ? "Power off ends every task's session on it. A copy is deleted when it powers off."
              : undefined
          }
        />
      ))}
    </>
  );
}

function RunningSimulator({
  host,
  remote,
  instance,
  titles,
  readAt,
  title,
  footer,
}: {
  host: HostState;
  remote: Remote;
  instance: Instance;
  titles: ReadonlyMap<string, string>;
  readAt: number;
  title: string | undefined;
  footer: string | undefined;
}) {
  const { instanceKey, name, cloneOfName, tasks, otherTaskCount } = instance;
  const [busy, setBusy] = useState<"keep" | "off" | null>(null);
  const act = async (
    kind: "keep" | "off",
    action: () => Promise<unknown>,
    failed: string,
  ) => {
    setBusy(kind);
    try {
      await action();
    } catch (error) {
      sayFailed(error, failed);
    } finally {
      await liveOf(remote).simulators.reread();
      setBusy(null);
    }
  };
  const powerOff = (confirm: boolean) =>
    act(
      "off",
      async () => {
        const answer = await rpc(remote, "simulator.powerOff", {
          instanceKey,
          confirm,
        });
        if (answer.kind !== "confirm-required") return;
        confirmDestructive({
          title: `Power off ${name}?`,
          message:
            "An agent is using it right now. Powering it off ends every task's session on it and stops the agent's work there.",
          action: "Power off",
          onConfirm: () => void powerOff(true),
        });
      },
      "Couldn't power the simulator off.",
    );
  const version = simulatorVersionLabel(instance);
  return (
    <Group title={title} footer={footer}>
      <Row
        label={name}
        detail={[
          cloneOfName === null
            ? version
            : `Copy of ${cloneOfName} · ${version}`,
          instance.drivenByAgent ? "Agent" : null,
          simulatorIdleCountdownLabel(instance.idleUntil, readAt),
        ]
          .filter((part) => part !== null)
          .join(" · ")}
        symbol="iphone"
      />
      {tasks.map(({ epicId }) => {
        const label = titles.get(epicId) ?? epicId.slice(0, 8);
        return (
          <Row
            key={epicId}
            label={`Open in ${label}`}
            onPress={() =>
              openTarget({
                kind: "chat",
                taskId: epicId,
                title: titles.get(epicId) ?? null,
                chatId: null,
                focus: null,
              })
            }
          />
        );
      })}
      {tasks.length === 0 && otherTaskCount === 0 && (
        <Row label="Open in no task" />
      )}
      {otherTaskCount > 0 && <Row label={`+${otherTaskCount} other`} />}
      {instance.bootedByTraycer &&
        host.supports("simulator.setKeepRunning") && (
          <Toggle
            label="Keep running"
            value={instance.keepRunning}
            disabled={busy !== null}
            onChange={(keepRunning) =>
              void act(
                "keep",
                () =>
                  rpc(remote, "simulator.setKeepRunning", {
                    instanceKey,
                    keepRunning,
                  }),
                "Couldn't change whether the simulator keeps running.",
              )
            }
          />
        )}
      {host.supports("simulator.powerOff") && (
        <Row
          label="Power off"
          destructive
          busy={busy === "off"}
          disabled={busy !== null}
          onPress={() => void powerOff(false)}
        />
      )}
    </Group>
  );
}

function IdleMinutes({
  minutes,
  disabled,
  onChange,
}: {
  minutes: number;
  disabled: boolean;
  onChange: (minutes: number) => void;
}) {
  const [draft, setDraft] = useState(String(minutes));
  const commit = () => {
    const next = Number(draft);
    if (
      Number.isInteger(next) &&
      next >= SIMULATOR_IDLE_MINUTES_MIN &&
      next <= SIMULATOR_IDLE_MINUTES_MAX
    ) {
      if (next !== minutes) onChange(next);
    } else setDraft(String(minutes));
  };
  return (
    <Group
      title="Power off when idle"
      footer="Minutes a simulator Traycer started stays on with nothing using it."
    >
      <Field
        label="Minutes before an idle simulator powers off"
        value={draft}
        keyboard="number-pad"
        disabled={disabled}
        onChange={setDraft}
        onSubmit={commit}
        onBlur={commit}
      />
    </Group>
  );
}

function toolsLine(status: SimulatorStatusResponse, name: string): string {
  const { packState, packVersion, installed } = status;
  switch (packState.kind) {
    case "off":
      return installed === null || installed === undefined
        ? `Not downloaded. Turning mobile simulators on downloads them to ${name}.`
        : `Downloaded, ${formatHostProgressBytes(installed.sizeBytes)}. Mobile simulators are off.`;
    case "installing":
      return packState.progress === null
        ? "Downloading."
        : `Downloading, ${Math.round(packState.progress * 100)}% done.`;
    case "ready":
      return packVersion === null ? "Installed." : `Installed. ${packVersion}`;
    case "failed":
      return packState.reason ?? "The download failed.";
    case "unsupported":
      return "Not needed: this host can't run either platform.";
  }
}

function Tools({
  name,
  status,
  locked,
  writing,
  removable,
  onRetry,
  onRemove,
}: {
  name: string;
  status: SimulatorStatusResponse;
  locked: boolean;
  writing: "setting" | "remove" | null;
  removable: boolean;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const { packState } = status;
  return (
    <Group
      title="Simulator tools"
      footer="Downloaded to this host when mobile simulators are on."
    >
      <Row
        label={toolsLine(status, name)}
        busy={packState.kind === "installing"}
      />
      {packState.kind === "failed" && (
        <Row
          label="Try again"
          symbol="arrow.clockwise"
          chevron={false}
          busy={writing === "setting"}
          disabled={locked}
          onPress={onRetry}
        />
      )}
      {removable &&
        packState.kind === "off" &&
        (status.installed ?? null) !== null && (
          <Row
            label="Remove"
            destructive
            busy={writing === "remove"}
            disabled={locked}
            onPress={() =>
              confirmDestructive({
                title: "Remove simulator tools?",
                message: `Remove the simulator tools from ${name}? Turning mobile simulators on downloads them again.`,
                action: "Remove",
                onConfirm: onRemove,
              })
            }
          />
        )}
    </Group>
  );
}
