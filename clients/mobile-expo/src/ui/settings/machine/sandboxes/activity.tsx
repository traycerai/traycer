import * as Clipboard from "expo-clipboard";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { namedHostSessions } from "@/lib/host/named-host-sessions";
import {
  formatSandboxDate,
  sandboxLiveSessionsLine,
  sandboxRowAwake,
  sandboxSessionPills,
  sandboxSessionsLine,
} from "@/lib/sandboxes/sandbox-row-lines";
import { sentenceCase } from "@/lib/sandboxes/sandbox-strings";
import { SANDBOX_COST_REFRESH_MS } from "@traycer-clients/shared/host-client/sandbox-cost-list";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { toast } from "../../../shell/toast";
import { Group, Row } from "../../controls";
import { useCell } from "../cell";
import { useSessionOpener } from "../sessions";
import { wakeOf } from "./confirm";
import { useCosts } from "./costs";
import { operationFailureLines, refusalCode } from "./failure";
import { diagnosticsOf, historyOf, type HistoryInput } from "./history";
import {
  useActivity,
  useConfigurations,
  useSandboxService,
  type HostFacts,
  type RowView,
} from "./model";

const SESSIONS_SHOWN = 3;
const EVENTS_SHOWN = 4;
/** One press of Show earlier draws at most this many more. */
const EARLIER = 50;

/** What runs on an awake sandbox, as its host says. */
export function RunningGroup({
  row,
  host: { report },
  now,
}: {
  row: SandboxSummary;
  host: HostFacts;
  now: number;
}) {
  const [all, setAll] = useState(false);
  const opener = useSessionOpener(row.hostId);
  if (!sandboxRowAwake(row)) return null;
  const named = new Map(
    report.kind === "live"
      ? namedHostSessions(report.sessions).map((session) => [
          session.key,
          session,
        ])
      : [],
  );
  const pills = sandboxSessionPills(report);
  const sessions = [
    ...pills.filter(({ key }) => named.has(key)),
    ...pills.filter(({ key }) => !named.has(key)),
  ];
  const shown = all ? sessions : sessions.slice(0, SESSIONS_SHOWN);
  return (
    <Group title="Running">
      {sessions.length === 0 && (
        <Row
          label={
            report.kind === "live"
              ? sandboxLiveSessionsLine(report.count)
              : sandboxSessionsLine(report, now)
          }
        />
      )}
      {shown.map(({ key, label, working }) => {
        const session = named.get(key);
        return (
          <Row
            key={key}
            label={label}
            symbol={
              key.startsWith("agent:") && session?.kind !== "terminal-agent"
                ? "bubble.left"
                : "terminal"
            }
            value={working ? "Working" : undefined}
            onPress={
              session === undefined ? undefined : (opener(session) ?? undefined)
            }
          />
        );
      })}
      {shown.length < sessions.length && (
        <Row
          label={`Show all ${sessions.length}`}
          chevron={false}
          onPress={() => setAll(true)}
        />
      )}
    </Group>
  );
}

export interface SandboxHistory {
  readonly input: HistoryInput;
  /** Its charges are still being read for the first time. */
  readonly loading: boolean;
}

/**
 * What a sandbox's history is made from: its row and its own charges, read
 * again when it changes state and each minute while it is charged. Its host is
 * not asked, so this works for one that is asleep.
 */
export function useSandboxHistory(
  row: SandboxSummary,
  view: RowView,
): SandboxHistory {
  const service = useSandboxService();
  const configurations = useConfigurations();
  const cell = service.ledger.of(row.id);
  const ledger = useCell(cell);
  const catalogue = useCell(service.catalogue).data;
  const listed =
    useCosts().data?.sandboxes.find((cost) => cost.sandboxId === row.id) ??
    null;
  const charged = (listed?.currentRateMillicreditsPerHour ?? 0) > 0;
  useEffect(() => {
    if (!charged) return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void cell.refresh();
    }, SANDBOX_COST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [cell, charged]);
  const stands = `${row.state} ${row.frozen} ${row.lastTransitionAt}`;
  const stood = useRef(stands);
  useEffect(() => {
    if (stood.current === stands) return;
    stood.current = stands;
    void cell.reread();
  }, [cell, stands]);

  const cost = ledger.data?.cost ?? listed;
  const { credits, viewerUserId, now } = view.input;
  // Before the environments are read, a team's sandbox can look like one's own.
  const personal =
    configurations.environments.length > 0 && credits?.kind === "personal";
  const input = useMemo(
    () => ({
      summary: row,
      cost,
      wakeString: wakeOf(row, catalogue),
      viewerUserId,
      personal,
      now,
    }),
    [row, cost, catalogue, viewerUserId, personal, now],
  );
  return { input, loading: ledger.data === null && !ledger.failed };
}

/** Its last operation where that failed, then what happened, newest first. */
export function ActivityGroup({
  row,
  view,
  history: { input },
}: {
  row: SandboxSummary;
  view: RowView;
  history: SandboxHistory;
}) {
  const { failure } = useActivity(row.id);
  const [shown, setShown] = useState(EVENTS_SHOWN);
  const events = useMemo(() => historyOf(input), [input]);
  if (failure === null && events.length === 0) return null;
  const [failed = "", ...why] =
    failure === null
      ? []
      : operationFailureLines(
          failure,
          row.displayName,
          view.input.credits,
          view.offersCredits,
        );
  const earlier = events.length - shown;
  return (
    <Group title="Activity">
      {failure !== null && <Row label={failed} detail={why.join("\n")} />}
      {events
        .slice(-shown)
        .reverse()
        .map(({ at, label, value }, index) => (
          <Row
            key={events.length - index}
            label={label}
            detail={[
              at === null ? "" : formatSandboxDate(at, true),
              sentenceCase(value),
            ]
              .filter((part) => part !== "")
              .join("\n")}
          />
        ))}
      {earlier > 0 && (
        <Row
          label={`Show ${Math.min(earlier, EARLIER)} earlier`}
          chevron={false}
          onPress={() => setShown(shown + EARLIER)}
        />
      )}
    </Group>
  );
}

/** Copies what support needs to look into a sandbox. */
export function CopyDiagnostics({
  row,
  history: { input, loading },
}: {
  row: SandboxSummary;
  history: SandboxHistory;
}) {
  const { failure } = useActivity(row.id);
  return (
    <Row
      label="Copy diagnostics"
      symbol="doc.on.doc"
      chevron={false}
      disabled={loading}
      onPress={() => {
        const text = JSON.stringify(
          diagnosticsOf(
            { ...input, now: Date.now() },
            refusalCode(failure?.error ?? null),
          ),
          null,
          2,
        );
        Clipboard.setStringAsync(text).then(
          () => toast({ message: "Diagnostics copied", tone: "success" }),
          () =>
            toast({ message: "Couldn't copy the diagnostics.", tone: "error" }),
        );
      }}
    />
  );
}
