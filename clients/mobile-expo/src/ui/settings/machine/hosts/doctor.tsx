import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, Text } from "react-native";
import { busyRestartVerdictSentence } from "@/components/host/host-restart-copy";
import {
  doctorFixRoute,
  fixActionLabel,
} from "@/components/settings/panels/host-doctor-actions";
import {
  describeCliShellFailure,
  describeOverviewDegrade,
  splitDoctorIssuesByVantage,
} from "@/components/settings/panels/host-overview-model";
import { newTransitionId } from "@/components/settings/panels/host-overview-transition-id";
import type { HostDoctorIssue } from "@traycer/protocol/host/maintenance/index";
import { useAppearance } from "../../../appearance";
import { toast } from "../../../shell/toast";
import { Group, Note, Page, Row, rpc, type Remote } from "../../controls";
import { HostGate } from "../access";
import { copyValue } from "./facts";
import { sayFailed } from "./failed";
import type { Answer } from "./live";
import { useHost, type HostState } from "./state";
import { useHostWork } from "./work";

const LOG_LINES = 200;

/** A computer's own check of its Traycer, run when the page opens. */
export function DoctorPage({ hostId, name }: { hostId: string; name: string }) {
  const host = useHost(hostId, name);
  return host.supports("host.doctor") ? (
    <HostGate target={host.target}>
      {(remote) => <Doctor host={host} remote={remote} />}
    </HostGate>
  ) : (
    <Page>
      <Note>{describeOverviewDegrade("unsupported", host.name)}</Note>
    </Page>
  );
}

function Doctor({ host, remote }: { host: HostState; remote: Remote }) {
  const [report, setReport] = useState<Answer<"host.doctor"> | null>(null);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = useCallback(async () => {
    setRunning(true);
    setFailed(false);
    try {
      setReport(await rpc(remote, "host.doctor", {}));
    } catch (error) {
      setFailed(true);
      sayFailed(error, "Couldn't run Doctor.");
    } finally {
      setRunning(false);
    }
  }, [remote]);
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    void run();
  }, [run]);
  const { name } = host;
  const again = (
    <Group>
      <Row
        label="Re-run Doctor"
        symbol="arrow.clockwise"
        chevron={false}
        busy={running}
        onPress={() => void run()}
      />
    </Group>
  );
  if (report === null)
    return (
      <Page>
        <Note>
          {failed
            ? `Couldn't run Doctor on ${name}. The host may have gone away mid-check.`
            : "Running Doctor…"}
        </Note>
        {failed && again}
      </Page>
    );
  if (report.status !== "ok")
    return (
      <Page>
        <Note>{describeCliShellFailure(report.status, name)}</Note>
        {again}
      </Page>
    );
  const { actionable, disprovenByTransport } = splitDoctorIssuesByVantage(
    report.issues,
    report.triviallyGreenIssueCodes,
  );
  const answered = disprovenByTransport.length;
  return (
    <Page refresh={run}>
      <Group>
        <Row
          label={
            actionable.length === 0
              ? "Doctor: no issues detected."
              : `Diagnostics found ${actionable.length} issue${actionable.length === 1 ? "" : "s"}.`
          }
          symbol={
            actionable.length === 0
              ? "checkmark.circle"
              : "exclamationmark.triangle"
          }
        />
      </Group>
      {actionable.map((issue) => (
        <Issue key={issue.code} host={host} remote={remote} issue={issue} />
      ))}
      {answered > 0 && (
        <Group
          title={`${answered} check${answered === 1 ? "" : "s"} this connection already answers`}
          footer={`Doctor ran on ${name} and reported these, but the connection carrying its report contradicts them — this app is talking to the very listener they say is unavailable. Listed for completeness, not as something to fix.`}
        >
          {disprovenByTransport.map((issue) => (
            <Row key={issue.code} label={issue.title} detail={issue.message} />
          ))}
        </Group>
      )}
      {again}
    </Page>
  );
}

function Issue({
  host,
  remote,
  issue,
}: {
  host: HostState;
  remote: Remote;
  issue: HostDoctorIssue;
}) {
  const { name } = host;
  const { work, patch, now } = useHostWork(host.hostId);
  const armed = useRef<string | null>(null);
  const [details, setDetails] = useState(false);
  const [log, setLog] = useState<readonly string[] | null>(null);
  const [reading, setReading] = useState(false);
  const { fixAction, terminalCommand } = issue;
  const isLogs = fixAction === "host-logs";
  const route =
    fixAction === null
      ? null
      : doctorFixRoute({
          fixAction,
          isLocalMachine: false,
          hasLocalBridge: false,
          rpcRestartSupported: host.supports("host.restart"),
          bridgeRestartRoute: false,
        });

  const restart = async () => {
    if (now().restart) return;
    const transitionId = armed.current ?? newTransitionId();
    armed.current = transitionId;
    patch({ restart: true });
    try {
      const answer = await rpc(remote, "host.restart", { transitionId });
      armed.current = null;
      toast(
        answer.outcome === "busy"
          ? {
              message: `Not restarted. ${busyRestartVerdictSentence(answer.verdict)}`,
            }
          : { message: "Host restart requested", tone: "success" },
      );
    } catch (error) {
      sayFailed(error, "Couldn't restart this host.");
    } finally {
      patch({ restart: false });
    }
  };
  const showLogs = async () => {
    setReading(true);
    try {
      const answer = await rpc(remote, "diagnostics.logs.tail", {
        target: "host",
        tailLines: LOG_LINES,
      });
      setLog(answer.status === "available" ? answer.lines : []);
    } catch (error) {
      sayFailed(error, "Couldn't read this host's log.");
    } finally {
      setReading(false);
    }
  };

  const runsThere =
    route !== "copy-command"
      ? undefined
      : terminalCommand === null
        ? `This repair has to run on ${name} itself, and Doctor didn't supply a command for it.`
        : `This repair has to run on ${name} itself — copy the command and run it there.`;
  return (
    <Group footer={runsThere}>
      <Row
        label={issue.title}
        detail={issue.message}
        symbol="exclamationmark.triangle"
      />
      {fixAction !== null &&
        isLogs &&
        host.supports("diagnostics.logs.tail") && (
          <Row
            label={fixActionLabel(fixAction)}
            chevron={false}
            busy={reading}
            onPress={() => void showLogs()}
          />
        )}
      {fixAction !== null && !isLogs && route === "rpc" && (
        <Row
          label={fixActionLabel(fixAction)}
          chevron={false}
          busy={work.restart}
          disabled={!host.canEdit}
          onPress={() => void restart()}
        />
      )}
      {terminalCommand !== null && (
        <Row
          label="Copy command"
          symbol="doc.on.doc"
          chevron={false}
          onPress={() => copyValue(terminalCommand, "Command copied")}
        />
      )}
      {(terminalCommand !== null || issue.details !== null) && (
        <Row
          label={details ? "Hide details" : "Show details"}
          chevron={false}
          onPress={() => setDetails((shown) => !shown)}
        />
      )}
      {details && terminalCommand !== null && <Mono text={terminalCommand} />}
      {details && issue.details !== null && (
        <Mono text={JSON.stringify(issue.details, null, 2)} />
      )}
      {isLogs && log !== null && (
        <Mono
          text={
            log.length === 0
              ? "This host's log is empty or no longer there."
              : log.join("\n")
          }
        />
      )}
    </Group>
  );
}

/** Text from the computer as it stands, in its own scrolling box. */
export function Mono({ text }: { text: string }) {
  const { colors } = useAppearance();
  return (
    <ScrollView
      nestedScrollEnabled
      style={{ maxHeight: 280, backgroundColor: colors.surface }}
      contentContainerStyle={{ padding: 12 }}
    >
      <Text
        selectable
        style={{
          color: colors.text,
          fontFamily: "Menlo",
          fontSize: 12,
          lineHeight: 17,
        }}
      >
        {text}
      </Text>
    </ScrollView>
  );
}
