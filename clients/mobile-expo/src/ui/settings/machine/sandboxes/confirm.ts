import { Alert } from "react-native";
import {
  sandboxDestroySessionsSentence,
  sandboxStopDestroySentence,
} from "@/components/hosts/sandbox-confirm-model";
import {
  sandboxRetentionIsWithdrawn,
  sandboxSessionPills,
  type SandboxPageConfiguration,
  type SandboxSessionReport,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  teamPossessive,
  WAKE_STRING_MEMORY,
  wakeString,
} from "@/lib/sandboxes/sandbox-strings";
import { suspendAskedSessions } from "@/lib/sandboxes/suspend-asked-sessions";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type {
  SandboxCatalogue,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { confirmDestructive } from "../../controls";
import { maySuspendAnyway } from "./model";
import type { SuspendPress } from "./service";

const SESSIONS_CAPTION =
  "Known running agents and Task terminals. Other sessions may also keep this sandbox awake.";

/** What a question about one sandbox is worded from. */
export interface Asked {
  readonly row: SandboxSummary;
  readonly name: string;
  readonly report: SandboxSessionReport;
  readonly credits: SandboxPageConfiguration | null;
  readonly catalogue: SandboxCatalogue | null;
}

const joined = (parts: readonly (string | null)[], by: string) =>
  parts.filter((part) => part !== null && part !== "").join(by);

function storageOf(credits: SandboxPageConfiguration | null): string | null {
  if (credits === null) return null;
  return credits.kind === "personal"
    ? "your credits"
    : `${teamPossessive(credits.teamName)} credits`;
}

/** What a Suspend of this sandbox keeps, or null where nothing says. */
export function wakeOf(
  row: SandboxSummary,
  catalogue: SandboxCatalogue | null,
): string | null {
  const provider = catalogue?.providers.find(
    (candidate) =>
      candidate.provider === row.provider && candidate.os.includes(row.os),
  );
  return provider === undefined ? null : wakeString(provider.suspendFidelity);
}

/** The sessions open on it, by name, over what the list may leave out. */
function sessionLines(report: SandboxSessionReport, caption: string): string {
  const names = sandboxSessionPills(report).map((pill) => pill.label);
  return names.length === 0 ? "" : `${names.join(", ")}\n${caption}`;
}

export function askSuspend(
  asked: Asked,
  onConfirm: (press: SuspendPress | null) => void,
) {
  const { row, name, report } = asked;
  const named =
    report.kind === "live" && maySuspendAnyway(row)
      ? suspendAskedSessions(report.sessions, report.shells)
      : null;
  if (named !== null && named.length > 0) {
    askSuspendAnyway(asked, () => onConfirm({ kind: "asked", asked: named }));
    return;
  }
  const storage = storageOf(asked.credits);
  const wake = wakeOf(row, asked.catalogue);
  const text = joined(
    [
      wake === null ? null : `${wake}.`,
      "Finish or stop running agent turns and shells before suspending.",
      storage === null ? null : `Storage uses ${storage}.`,
    ],
    " ",
  );
  Alert.alert(
    `Suspend ${name}?`,
    joined([text, sessionLines(report, SESSIONS_CAPTION)], "\n\n"),
    [
      { text: "Cancel", style: "cancel" },
      { text: "Suspend", onPress: () => onConfirm(null) },
    ],
  );
}

export function askSuspendAnyway(asked: Asked, onConfirm: () => void) {
  const storage = storageOf(asked.credits);
  confirmDestructive({
    title: `Suspend ${asked.name} anyway?`,
    message: joined(
      [
        wakeOf(asked.row, asked.catalogue) === WAKE_STRING_MEMORY
          ? "Agents and terminals pause and carry on after Resume. If their memory can't be restored, they stop and unsaved work is lost."
          : "This sandbox is still running and charges continue. Active agents and terminals may stop. Unsaved work may be lost.",
        sessionLines(
          asked.report,
          storage === null
            ? "Storage charges continue while suspended."
            : `Storage uses ${storage} while suspended.`,
        ),
      ],
      "\n\n",
    ),
    action: "Suspend anyway",
    onConfirm,
  });
}

export function askStop(asked: Asked, now: number, onConfirm: () => void) {
  const { row, name, report } = asked;
  const storage = storageOf(asked.credits);
  const pod = row.kind === "automation";
  const text = pod
    ? "Running shells stop. Files are kept. The next shell starts it again."
    : joined(
        [
          "Finish or stop running agent turns and shells before stopping. Start boots the sandbox again.",
          storage === null
            ? "The disk is kept at the lower storage rate."
            : `The disk is kept at the lower storage rate on ${storage}.`,
          sandboxRetentionIsWithdrawn(row)
            ? null
            : sandboxStopDestroySentence(row.destroyAfterRestingMinutes, now),
        ],
        " ",
      );
  confirmDestructive({
    title: `Stop ${name}?`,
    message: joined(
      [
        text,
        sessionLines(
          report,
          pod ? "Other shells may also be running." : SESSIONS_CAPTION,
        ),
      ],
      "\n\n",
    ),
    action: "Stop",
    onConfirm,
  });
}

/** A state with no process left to end. */
function restsWithNothing(state: HostSandboxState | null): boolean {
  return state === "stopped" || state === "released" || state === "failed";
}

/**
 * What a Destroy says before the name is typed. A pod's shells are not in its
 * host's session list, and `registered`, the account's word on the host, can
 * see a pod wake before its row does.
 */
export function destroyWarning(
  row: SandboxSummary,
  report: SandboxSessionReport,
  registered: HostSandboxState | null,
): string {
  const pod = row.kind === "automation";
  const runsNothing =
    restsWithNothing(row.state) && (!pod || restsWithNothing(registered));
  const sessions = sandboxDestroySessionsSentence(report, runsNothing);
  if (!pod || runsNothing) return sessions;
  const shells = "Destroying this pod ends any running shells.";
  return report.kind === "live" && report.count > 0
    ? `${sessions} ${shells}`
    : shells;
}
