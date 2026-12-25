import type { EnvironmentHistoryResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { readConfigurationHistory } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  detailsTime,
  recoveryForHost,
} from "@/components/settings/details/details-copy";
import { serializeDetailsExport } from "@/components/settings/details/details-export";
import { FAILURE_REASONS } from "@/components/settings/personal/personal-page-status";
import { WAITING_FOR_CONNECTION } from "@/lib/connection-copy";
import { ownValue } from "@/lib/own-value";
import {
  HOST_DESTROYED_OUTCOME,
  type DetailsHistory,
  type DetailsHistoryEntry,
  type DetailsHostStatus,
  type DetailsStatus,
  type DetailsSubject,
} from "@/lib/settings-details-entry";
import { shareText } from "../../../../native/files";
import type { AccountReads } from "../../accountReads";

const FILE_NAME = "traycer-settings-diagnostics.json";

const STATE_LABELS: Readonly<Record<string, string>> = {
  applied: "Applied",
  received: "Received",
  pending: "Applying",
  applying: "Applying",
  saved: "Saved",
  waiting_resume: "applies when it resumes",
  unsupported: "Update needed",
  requested: "Cleanup requested",
  cleanup_requested: "Cleanup requested",
  confirmed: "Destroyed",
  destroyed: "Destroyed",
  failed: "Not applied",
  not_applied: "Not applied",
  not_used: "Not used",
  offline: WAITING_FOR_CONNECTION,
  unconfirmed: "Hasn't confirmed",
  revoked: "Access revoked",
};

type HostAnswer = EnvironmentHistoryResponse["hostStates"][number];

export interface SettingsEvidence {
  readonly status: DetailsStatus;
  readonly history: DetailsHistory;
}

const notApplied = ({ state }: { readonly state: string }) =>
  state === "not_applied" || state === "failed";

/** What the account's computers have done with the change. */
export function nowSummary(hosts: readonly DetailsHostStatus[]): string {
  const used = hosts.filter((host) => host.state !== "not_used");
  const failed = used.find(notApplied);
  if (failed !== undefined) {
    const count = used.filter(
      (host) => host.hostId === failed.hostId && notApplied(host),
    ).length;
    return `${count} not applied on ${failed.name}`;
  }
  const applying = used.find((host) => host.state !== "applied");
  if (applying !== undefined) return `Applying on ${applying.name}…`;
  const count = new Set(used.map((host) => host.hostId)).size;
  if (count === 0) return "Not on any host";
  return count === 1 ? "Applied on 1 host" : `Applied on ${count} hosts`;
}

/** Raw reason codes go to the diagnostics; the page words the ones it can. */
function shownReason(host: HostAnswer, kind: string | null): string | null {
  if (kind !== "pack_policy" || host.reason === null || !notApplied(host))
    return null;
  return ownValue(FAILURE_REASONS, host.reason) ?? null;
}

function evidenceOf(
  subject: DetailsSubject,
  answer: EnvironmentHistoryResponse,
  codes: boolean,
): SettingsEvidence {
  const kind = subject.key === "" ? null : subject.kind;
  const entries =
    answer.readerScope === "status_only"
      ? []
      : answer.entries.map((entry) => ({ ...entry, hosts: [] }));
  const latest = entries.toSorted((a, b) => b.at - a.at).at(0);
  const hosts = answer.hostStates.map((host) => ({
    hostId: host.hostId,
    name: host.hostName,
    item: null,
    state: host.state,
    reason: codes ? host.reason : shownReason(host, kind),
    at: host.at,
    lastReportedAt: host.lastReportedAt,
    recovery:
      host.state === "not_used"
        ? null
        : recoveryForHost(host.state, host.reason, host.hostId, kind),
  }));
  return {
    status: {
      summary: nowSummary(hosts),
      currentVersion: null,
      changedBy:
        latest === undefined || latest.outcome === HOST_DESTROYED_OUTCOME
          ? null
          : (latest.actor?.label ?? null),
      changedAt: latest?.at ?? null,
      reason: null,
      hosts,
    },
    history: { readerScope: answer.readerScope, entries },
  };
}

async function read(
  account: AccountReads | null,
  subject: DetailsSubject,
  codes: boolean,
): Promise<SettingsEvidence> {
  if (account === null) throw new Error("Sign in again to save diagnostics.");
  const { environmentId, kind, key } = subject;
  const answer = await readConfigurationHistory(account.cloud, {
    environmentId,
    subject: key === "" ? null : { kind, key },
  });
  return evidenceOf(subject, answer, codes);
}

/** Where a setting stands on each computer, and the changes this person may see. */
export function readEvidence(
  account: AccountReads | null,
  subject: DetailsSubject,
): Promise<SettingsEvidence> {
  return read(account, subject, false);
}

/** Reads again first, so the file holds only what this person may still see. */
export async function shareDiagnostics(
  account: AccountReads | null,
  subject: DetailsSubject,
  title: string,
): Promise<void> {
  const { status, history } = await read(account, subject, true);
  await shareText({
    name: FILE_NAME,
    text: serializeDetailsExport({
      subject,
      title,
      exportedAt: Date.now(),
      status,
      history,
    }),
  });
}

export function hostStateLine(host: DetailsHostStatus): string {
  const state = [
    ownValue(STATE_LABELS, host.state) ?? "Status unknown",
    host.at === null ? null : detailsTime(host.at),
    host.reason,
  ].filter((part) => part !== null);
  const line = state.join(" · ");
  return host.lastReportedAt === null
    ? line
    : `${line}\nLast reported ${detailsTime(host.lastReportedAt)}`;
}

export function historyLines(entry: DetailsHistoryEntry): {
  readonly label: string;
  readonly detail: string;
} {
  const { actor, operation, outcome } = entry;
  const at = detailsTime(entry.at);
  if (outcome === HOST_DESTROYED_OUTCOME && actor !== null)
    return {
      label: `${actor.label} was destroyed, so its copy is gone.`,
      detail: at,
    };
  return {
    label: outcome === "" ? operation : `${operation} · ${outcome}`,
    detail: `${actor?.label ?? "Traycer"} · ${at}`,
  };
}
