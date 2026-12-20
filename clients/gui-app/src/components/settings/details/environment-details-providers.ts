import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { ENVIRONMENT_ITEM_KINDS } from "@traycer/protocol/host/environment-schemas";
import type {
  DetailsEntry,
  DetailsHistory,
  DetailsHistoryEntry,
  DetailsHostStatus,
  DetailsProviderContext,
  DetailsStatus,
  DetailsSubject,
} from "@/lib/settings-details-entry";
import {
  HOST_DESTROYED_OUTCOME,
  registerDetailsProvider,
} from "@/lib/settings-details-entry";
import {
  detailsTime,
  recoveryForHost,
} from "@/components/settings/details/details-copy";

import { FAILURE_REASONS } from "@/components/settings/personal/personal-page-status";
import { ownValue } from "@/lib/own-value";
import { loadSecretDetails } from "@/components/settings/details/secret-details-status";
import { sandboxDetailsProvider } from "@/lib/sandboxes/sandbox-details-provider";

type HistoryResponse = ResponseOfMethod<HostRpcRegistry, "environment.history">;
type HistorySubject = RequestOfMethod<
  HostRpcRegistry,
  "environment.history"
>["subject"];

const TITLES: Readonly<Record<string, string>> = {
  secret: "Secrets",
  member: "Member details",
  plan: "Plan details",
  host_settings: "Settings",
  move: "Move to Personal",
};

function historySubject(subject: DetailsSubject): HistorySubject {
  if (subject.key.length === 0) return null;
  return { kind: subject.kind, key: subject.key };
}

/**
 * Why a computer has not applied the environment's CLI version, in the words
 * its own page uses for the code. Every other subject keeps its code for
 * Export diagnostics only.
 */
function notAppliedReason(
  host: HistoryResponse["hostStates"][number],
  itemKind: string | null,
): string | null {
  if (itemKind !== "pack_policy" || host.reason === null) return null;
  if (host.state !== "not_applied" && host.state !== "failed") return null;
  return ownValue(FAILURE_REASONS, host.reason) ?? null;
}

/** A host's state for the read; a subject with no key names no item. */
function hostStatus(
  host: HistoryResponse["hostStates"][number],
  itemKind: string | null,
): DetailsHostStatus {
  return {
    hostId: host.hostId,
    name: host.hostName,
    item: null,
    state: host.state,
    reason: notAppliedReason(host, itemKind),
    at: host.at,
    lastReportedAt: host.lastReportedAt,
    recovery:
      host.state === "not_used"
        ? null
        : recoveryForHost(host.state, host.reason, host.hostId, itemKind),
  };
}

/**
 * The drawer's `Now`: `<n> not applied on <host>` while a host reports an
 * item it couldn't apply, `Applying on <host>…` while one has an item on its
 * way, else `Applied on <n> hosts`.
 */
export function detailsNowSummary(hosts: readonly DetailsHostStatus[]): string {
  const usedHosts = hosts.filter((host) => host.state !== "not_used");
  const failed = usedHosts.find(
    (host) => host.state === "not_applied" || host.state === "failed",
  );
  if (failed !== undefined) {
    const count = usedHosts.filter(
      (host) =>
        host.hostId === failed.hostId &&
        (host.state === "not_applied" || host.state === "failed"),
    ).length;
    return `${count} not applied on ${failed.name}`;
  }
  const applying = usedHosts.find((host) => host.state !== "applied");
  if (applying !== undefined) return `Applying on ${applying.name}…`;
  const count = new Set(usedHosts.map((host) => host.hostId)).size;
  if (count === 0) return "Not on any host";
  return count === 1 ? "Applied on 1 host" : `Applied on ${count} hosts`;
}

function detailsHistory(history: HistoryResponse): DetailsHistory {
  return {
    readerScope: history.readerScope,
    entries:
      history.readerScope === "status_only"
        ? []
        : history.entries.map((entry) => ({
            at: entry.at,
            actor: entry.actor,
            operation: entry.operation,
            outcome: entry.outcome,
            hosts: [],
          })),
  };
}

/**
 * A member's `Now`, which is about a person and names no host: `Removing`
 * while their removal is pending (Q3 retired the per-host wait on a member
 * receipt), else the role they hold, since when, and who changed it.
 *
 * The role comes from the subject, not from the read: a member's change entry
 * is `put` / `delete` with the role inside the item's value, and
 * `environment.history` ships no values. Nothing is claimed that was not read,
 * so with no entry, or no role on the subject, the member's `Now` says nothing.
 */
function memberNowSummary(
  subject: DetailsSubject,
  entries: readonly DetailsHistoryEntry[],
): string | null {
  const latest = entries.toSorted((a, b) => b.at - a.at).at(0);
  if (latest === undefined) return null;
  if (latest.operation === "delete") return "Removing";
  const roleLabel = subject.roleLabel ?? null;
  if (roleLabel === null) return null;
  const since = `${roleLabel} since ${detailsTime(latest.at)}`;
  return latest.actor === null
    ? since
    : `${since}, changed by ${latest.actor.label}`;
}

/** All reads here run inside the drawer's Query, including the fresh export read.
 * Host names come from the history's host states, read through its `shown`;
 * actor labels are as authn sent them.
 */
async function environmentDetailsProvider(
  subject: DetailsSubject,
  context: DetailsProviderContext,
): Promise<DetailsEntry> {
  return loadEnvironmentDetails(subject, context, false);
}

/**
 * Who changed the subject, where the newest entry names one. A lifecycle event
 * names its SUBJECT in `actor`, not a person: a host the cleanup ran against
 * is what changed, never who changed it. The guard is on the producer, so the
 * export carries no such provenance either.
 */
function changedByOf(latest: DetailsHistoryEntry | undefined): string | null {
  if (latest === undefined || latest.outcome === HOST_DESTROYED_OUTCOME)
    return null;
  return latest.actor?.label ?? null;
}

async function loadEnvironmentDetails(
  subject: DetailsSubject,
  context: DetailsProviderContext,
  diagnostics: boolean,
): Promise<DetailsEntry> {
  const response = await context.environmentAnswers.history({
    environmentId: subject.environmentId,
    subject: historySubject(subject),
  });
  const history = detailsHistory(response);
  const latest = history.entries.toSorted((a, b) => b.at - a.at).at(0);
  let title = TITLES[subject.kind] ?? "Settings";
  const hosts = response.hostStates.map((host) =>
    hostStatus(host, historySubject(subject)?.kind ?? null),
  );
  if (diagnostics)
    hosts.forEach((host, index) => {
      hosts[index] = {
        ...host,
        reason: response.hostStates[index]?.reason ?? null,
      };
    });
  let status: DetailsStatus = {
    summary: detailsNowSummary(hosts),
    currentVersion: null,
    changedBy: changedByOf(latest),
    changedAt: latest?.at ?? null,
    reason: null,
    hosts,
  };
  // One member, named by the subject's key. The roles notice opens the drawer
  // with no key, and `environment.history` then answers for the whole
  // configuration, where the newest `delete` is as likely to be a secret's as
  // a member's: that drawer keeps the delivery summary and claims nothing
  // about a person.
  //
  // A reader the server answers with `status_only` is given no entries at
  // all, so nothing here can say anything about the role or who set it. That
  // reader keeps the delivery summary they have always had, because a `Now`
  // heading with an empty line under it reads as a broken panel — where a
  // readable history with no entry for this person says nothing rather than
  // putting a host's state where their role belongs.
  if (
    subject.kind === "member" &&
    subject.key.length > 0 &&
    history.readerScope !== "status_only"
  ) {
    // A member is not a setting delivered to hosts: their `Now` is their own
    // role, and it carries the time and the actor, so the change line below it
    // would only repeat them.
    const summary = memberNowSummary(subject, history.entries);
    status = {
      ...status,
      summary: summary ?? "",
      changedBy: null,
      changedAt: null,
      hosts: [],
    };
  }
  if (subject.kind === "secret") {
    const secret = await loadSecretDetails(subject, context, status);
    title = secret.title;
    status = secret.status;
  }

  return {
    subject,
    title,
    status: () => status,
    history: () => history,
    exportDiagnostics: async () => {
      // Retrieval rechecks the reader's authorization, even while the drawer stays open.
      const fresh = await loadEnvironmentDetails(subject, context, true);
      return {
        subject,
        title: fresh.title,
        exportedAt: Date.now(),
        status: fresh.status(),
        history: fresh.history(),
      };
    },
  };
}

for (const kind of [
  ...ENVIRONMENT_ITEM_KINDS,
  "plan",
  "host_settings",
  "move",
]) {
  registerDetailsProvider(kind, environmentDetailsProvider);
}
// A sandbox's evidence is the control plane's row and cost ledger.
registerDetailsProvider("sandbox", sandboxDetailsProvider);
