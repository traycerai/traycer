import { useState } from "react";
import { LOG_LEVELS, type LogLevel } from "@traycer/protocol/config/log-level";
import type { DiagnosticsLogTarget } from "@traycer/protocol/host/diagnostics/schemas";
import { toast } from "../../../shell/toast";
import {
  Choice,
  Group,
  Note,
  Page,
  Pending,
  Row,
  rpc,
  useReading,
  type Remote,
} from "../../controls";
import { useSettings } from "../../frame";
import { HostGate } from "../access";
import { useCell } from "../cell";
import { Mono } from "./doctor";
import { copyValue } from "./facts";
import { sayFailed } from "./failed";
import { liveOf } from "./live";
import { useHost, type HostState } from "./state";

const TAIL_LINES = 100;

/** How much a computer writes to its logs, and the end of each one. */
export function DiagnosticsPage({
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
        {(remote) => <Everything host={host} remote={remote} />}
      </HostGate>
    </Page>
  );
}

function Everything({ host, remote }: { host: HostState; remote: Remote }) {
  const levels = host.supports("config.logLevels.get");
  const logs = host.supports("diagnostics.logs.list");
  if (!levels && !logs)
    return (
      <Note>{`Update ${host.name} to see its logs and log levels here.`}</Note>
    );
  return (
    <>
      {levels ? (
        <Levels host={host} remote={remote} />
      ) : (
        <Note>{`Update ${host.name} to change its log levels here.`}</Note>
      )}
      {logs && <Logs host={host} remote={remote} />}
    </>
  );
}

type Scope = "cli" | "host";

const LEVEL_NAMES: Record<LogLevel, string> = {
  trace: "Trace",
  debug: "Debug",
  info: "Info (default)",
  warn: "Warn",
  error: "Error",
};
const SCOPES = [
  {
    scope: "cli",
    label: "CLI log level",
    detail:
      "Verbosity of the Traycer CLI's logs. Applies to every Traycer host on this computer.",
  },
  {
    scope: "host",
    label: "Host log level",
    detail:
      "Verbosity of the background host process's logs. Applies to every Traycer host on this computer.",
  },
] as const;

function Levels({ host, remote }: { host: HostState; remote: Remote }) {
  const { logLevels } = liveOf(remote);
  const reading = useCell(logLevels);
  const [saving, setSaving] = useState<Scope | "all" | null>(null);
  const data =
    reading.data === null
      ? null
      : { cli: reading.data.cliLogLevel, host: reading.data.hostLogLevel };
  if (data === null)
    return reading.failed ? (
      <Note>{`Log levels for ${host.name} aren't readable right now.`}</Note>
    ) : (
      <Pending label="log levels" reading={reading} />
    );
  const write = (scope: Scope, level: LogLevel) =>
    rpc(remote, "config.logLevels.set", { scope, level });
  const change = async (scope: Scope, level: LogLevel) => {
    setSaving(scope);
    try {
      await write(scope, level);
      await logLevels.reread();
    } catch (error) {
      sayFailed(error, "Couldn't change the log level.");
    } finally {
      setSaving(null);
    }
  };
  const raised = SCOPES.filter(({ scope }) => data[scope] !== "info");
  const reset = async () => {
    setSaving("all");
    const answers = await Promise.allSettled(
      raised.map(({ scope }) => write(scope, "info")),
    );
    const failed = answers.filter(
      (answer) => answer.status === "rejected",
    ).length;
    await logLevels.reread();
    setSaving(null);
    if (failed > 0)
      toast({
        message:
          raised.length > 1
            ? `Couldn't reset ${failed} of ${raised.length} log levels`
            : "Couldn't change the log level.",
        tone: "error",
      });
  };
  return (
    <Group
      title="Log detail"
      footer="Both levels default to Info - raise one to Debug when capturing a problem for support, then set it back."
    >
      {SCOPES.map(({ scope, label, detail }) => (
        <Choice
          key={scope}
          label={label}
          detail={detail}
          options={LOG_LEVELS}
          value={data[scope]}
          display={(level) => LEVEL_NAMES[level]}
          disabled={saving !== null || !host.canEdit}
          onChange={(level) => void change(scope, level)}
        />
      ))}
      {raised.length > 0 && (
        <Row
          label="Reset all to Info"
          chevron={false}
          busy={saving === "all"}
          disabled={saving !== null || !host.canEdit}
          onPress={() => void reset()}
        />
      )}
    </Group>
  );
}

function Logs({ host, remote }: { host: HostState; remote: Remote }) {
  const reading = useCell(liveOf(remote).logs);
  const { push } = useSettings();
  if (reading.data === null)
    return <Pending label="log details" reading={reading} />;
  const { logs } = reading.data;
  return (
    <Group title="Recent logs">
      {logs.length === 0 && <Row label={`No log files on ${host.name}.`} />}
      {logs.map(({ target, label, path }) => (
        <Row
          key={target}
          label={label}
          symbol="doc.text"
          onPress={() =>
            push({
              title: label,
              body: <LogPage remote={remote} target={target} path={path} />,
            })
          }
        />
      ))}
    </Group>
  );
}

function LogPage({
  remote,
  target,
  path,
}: {
  remote: Remote;
  target: DiagnosticsLogTarget;
  path: string;
}) {
  const tail = useReading(`${remote.hostId}:${target}`, () =>
    rpc(remote, "diagnostics.logs.tail", { target, tailLines: TAIL_LINES }),
  );
  const text =
    tail.data?.status === "available" ? tail.data.lines.join("\n") : "";
  return (
    <Page refresh={tail.refresh}>
      <Group footer={path}>
        <Row
          label="Copy log"
          symbol="doc.on.doc"
          chevron={false}
          disabled={text.length === 0}
          onPress={() => copyValue(text, "Copied log")}
        />
        <Row
          label="Copy path"
          symbol="folder"
          chevron={false}
          onPress={() => copyValue(path, "Copied path")}
        />
      </Group>
      {tail.data === null ? (
        <Pending label="log output" reading={tail} />
      ) : (
        <Group title={`Last ${TAIL_LINES} lines`}>
          <Mono
            text={
              tail.data.status !== "available"
                ? "This log file is no longer there."
                : text.length === 0
                  ? "Log file is empty."
                  : text
            }
          />
        </Group>
      )}
    </Page>
  );
}
