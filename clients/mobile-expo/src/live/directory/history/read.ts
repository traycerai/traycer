import {
  MAX_HISTORY_ENVIRONMENT_IDS,
  ORGANIZATION_HISTORY_V14_FLOOR,
  UnsupportedHistoryFilterError,
  negotiatedOrganizationHistorySupportsV14,
  type UnsupportedHistoryFilterReason,
} from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import { negotiatedOrganizationHistorySortsByCreated } from "@/lib/cloud-epic-tasks-query/created-sort-admission";
import {
  historyPageMethod,
  type ListCloudTasksRequest,
} from "@/lib/cloud-epic-tasks-query/query";
import {
  ORGANIZATION_HISTORY_TASK_KINDS_FLOOR,
  negotiatedOrganizationHistorySupportsTaskKinds,
} from "@/lib/cloud-epic-tasks-query/task-kinds-filter-admission";
import type { HistoryHostContribution } from "@/lib/history-composition/compose-history-page";
import {
  historyPageFromAddress,
  type HistoryListedPage,
} from "@/lib/history-composition/history-row-peer";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { CloudTaskFilters } from "@traycer/protocol/host/organization/schemas";
import { call, callFrom, type Remote } from "../rpc";

const ORGANIZATION_HISTORY = "organization.history";

export interface PageRead {
  /** Null reads the first page. */
  readonly cursor: string | null;
  /** The first page is what the computer has at once, then what the cloud says. */
  readonly phase: "initial" | "revalidate" | null;
}

interface OrganizationNeeds {
  readonly floor: SchemaVersion | null;
  readonly refusal: UnsupportedHistoryFilterReason;
  /** The answer must say it applied the filters an older server drops. */
  readonly acknowledged: boolean;
}

function organizationNeeds(
  filters: CloudTaskFilters | null,
): OrganizationNeeds {
  const environments = filters?.environmentIds?.length ?? 0;
  if (environments > MAX_HISTORY_ENVIRONMENT_IDS)
    throw new UnsupportedHistoryFilterError("too-many-environments");
  const kinds = (filters?.taskKinds?.length ?? 0) > 0;
  if (environments === 0 && filters?.taskKindsMatchSeparate !== true)
    return {
      floor: kinds ? ORGANIZATION_HISTORY_TASK_KINDS_FLOOR.version : null,
      refusal: "task-kinds",
      acknowledged: false,
    };
  const labels = (filters?.labelNames?.length ?? 0) > 0;
  const withLabels = labels ? "combined-type-labels" : "task-kinds";
  return {
    floor: ORGANIZATION_HISTORY_V14_FLOOR.version,
    refusal: environments > 0 ? "environment" : withLabels,
    acknowledged: true,
  };
}

async function readOrganizationPage(
  peer: Remote,
  request: ListCloudTasksRequest,
  cursor: string | null,
  signal: AbortSignal,
): Promise<HistoryListedPage> {
  const needs = organizationNeeds(request.filters);
  const version = peer.unaryVersion(ORGANIZATION_HISTORY);
  if (
    (needs.acknowledged &&
      !negotiatedOrganizationHistorySupportsV14(version)) ||
    (!needs.acknowledged &&
      needs.floor !== null &&
      !negotiatedOrganizationHistorySupportsTaskKinds(version))
  )
    throw new UnsupportedHistoryFilterError(needs.refusal);
  if (version === null)
    throw new Error("Update this device to filter by labels or groups.");
  if (
    request.sort === "created-desc" &&
    !negotiatedOrganizationHistorySortsByCreated(version)
  )
    throw new Error(
      "Update this device to use Newest created with labels or groups.",
    );
  const params = cursor === null ? request : { ...request, cursor };
  const answer = await (
    needs.floor === null
      ? call(peer, ORGANIZATION_HISTORY, params, signal)
      : callFrom(peer, ORGANIZATION_HISTORY, needs.floor, params, signal)
  ).catch((error: unknown) => {
    throw error instanceof HostMethodVersionUnsatisfiedError
      ? new UnsupportedHistoryFilterError(needs.refusal)
      : error;
  });
  if (needs.acknowledged && answer.appliedFilterContract !== "v1.4")
    throw new UnsupportedHistoryFilterError(needs.refusal);
  return historyPageFromAddress(answer, peer.hostId);
}

/** One page of the account's tasks, from the peer that answers for them. */
export async function readHistoryPage(
  peer: Remote,
  request: ListCloudTasksRequest,
  { cursor, phase }: PageRead,
  signal: AbortSignal,
): Promise<HistoryListedPage> {
  if (historyPageMethod(request) === ORGANIZATION_HISTORY)
    return readOrganizationPage(peer, request, cursor, signal);
  const page = await call(
    peer,
    "epic.listTasks",
    {
      ...request,
      ...(cursor === null ? {} : { cursor }),
      ...(phase === null ? {} : { localFirstPhase: phase }),
    },
    signal,
  );
  return historyPageFromAddress(page, peer.hostId);
}

/**
 * What only this computer knows of the list: tasks kept on it alone, and tasks
 * deleted on it that the cloud may still name. Rejects only when `signal` ends.
 */
export async function readLocalHistory(
  remote: Remote,
  filters: ListCloudTasksRequest["filters"],
  signal: AbortSignal,
): Promise<HistoryHostContribution> {
  let awaitComplete = false;
  for (;;) {
    const read = await call(
      remote,
      "epic.localHistory.read",
      { filters, awaitComplete },
      signal,
    ).catch((error: unknown) => {
      if (signal.aborted) throw error;
      return null;
    });
    if (read?.complete === true) return { kind: "contributed", read };
    // `awaitComplete` holds the second answer until the computer's store has opened.
    if (read === null || !read.willComplete) return { kind: "absent" };
    awaitComplete = true;
  }
}
