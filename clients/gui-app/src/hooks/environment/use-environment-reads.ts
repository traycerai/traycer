import { useEnvironmentStatusQuery } from "@/hooks/environment/use-environment-status-lifecycle";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentNoticesResponse,
  EnvironmentReviewResponse,
  EnvironmentReviewResponseV11,
  EnvironmentStatusResponseV12,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { readNotices } from "@traycer-clients/shared/environment/environment-review";
import { useEnvironmentCloudOwnRead } from "@/hooks/environment/use-environment-cloud";
import {
  environmentIdOfRead,
  ownConfigurationReadMatches,
} from "@/hooks/environment/environment-host-list-key";
import { askAgain } from "@/hooks/environment/revision-rereads";
import { useConfigurationRevisionCheck } from "@/hooks/environment/use-configuration-revision";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  useHostAnnouncesEnvironmentStatus,
  useProvidersChangedHost,
} from "@/hooks/providers/use-providers-changed-host";
import type { HostRpcRegistry } from "@/lib/host";
import { environmentStatusMoveRunning } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  DELTA_FED_READS,
  SECRET_READS,
  STOP_CLEANUP_READS,
} from "@/lib/environment/delta-fed-reads";
import { beginStatusMove } from "@/lib/environment/revision-reads";
import { hostQueryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";

/**
 * An environment's lists that show what its computers report. The connectors
 * are among them because the service answers part of that list from a copy
 * that can miss a change made just before the read.
 */
const COMPUTER_REPORTED_READS = [
  "environment.configuration.mcpServers.list",
  "environment.configuration.guide.get",
] as const;

/** A rotation re-reads itself while computers still have to report. */
const COMPUTER_REPORTED_SECRET_READS = [
  "environment.secrets.list",
  "environment.secrets.versions",
] as const;

/*
 * A host's own environment reads, through the client the caller names: the
 * picked host on its Overview, the window's host on a Personal page. Each
 * answers `supported` from the host's handshake (`null` until it is known,
 * `false` for a version without the method) and the read's data, `null`
 * until it arrives. A read mounts only on a supported host.
 */

export interface EnvironmentRead<Data> {
  readonly supported: boolean | null;
  readonly data: Data | null;
  readonly isError: boolean;
}

/**
 * `environment.status`, re-read while mounted at the cadence its policy
 * declares: the steady one, and the move's own while this computer's move
 * into Personal is still running, since this read is that move's only
 * progress (`host-method-policy-table.ts`).
 */
export function useEnvironmentStatusRead(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  enabled: boolean,
): EnvironmentRead<EnvironmentStatusResponseV14> {
  const supported = useHostMethodSupport(hostId, "environment.status");
  const query = useEnvironmentStatusQuery(hostId, {
    client,
    options: { enabled: enabled && supported === true, poll: true },
  });
  useRereadWhatStatusMoves(hostId, query.data ?? null, enabled);
  return { supported, data: query.data ?? null, isError: query.isError };
}

/**
 * {@link useEnvironmentStatusRead} for a reader mounted as long as the window
 * is. It leaves the clock only while the host itself says when its status
 * changed, the last read succeeded and no move is running: a move's progress
 * is in the status without being announced. In every other case it polls as
 * {@link useEnvironmentStatusRead} does.
 */
export function useAnnouncedEnvironmentStatusRead(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  enabled: boolean,
): EnvironmentRead<EnvironmentStatusResponseV14> {
  const supported = useHostMethodSupport(hostId, "environment.status");
  const reads = enabled && supported === true;
  useProvidersChangedHost(reads ? hostId : null);
  const announced = useHostAnnouncesEnvironmentStatus(hostId);
  const atRest = useEnvironmentStatusAtRest(hostId);
  const query = useEnvironmentStatusQuery(hostId, {
    client,
    options: { enabled: reads, poll: !(announced && atRest) },
  });
  useRereadWhatStatusMoves(hostId, query.data ?? null, enabled);
  return { supported, data: query.data ?? null, isError: query.isError };
}

/** Whether the last read of `hostId`'s status succeeded and names no running move. */
function useEnvironmentStatusAtRest(hostId: string | null): boolean {
  const queryClient = useQueryClient();
  const queryKey = hostQueryKeys.method<HostRpcRegistry, "environment.status">(
    hostId,
    "environment.status",
    {},
  );
  const readAtRest = (): boolean => {
    const state =
      queryClient.getQueryState<EnvironmentStatusResponseV14>(queryKey);
    return (
      state?.status === "success" &&
      state.data !== undefined &&
      !environmentStatusMoveRunning(state.data)
    );
  };
  return useSyncExternalStore(
    useQueryEntrySubscribe(queryKey),
    readAtRest,
    readAtRest,
  );
}

/** Re-reads the other reads that a new status says have moved. */
function useRereadWhatStatusMoves(
  hostId: string | null,
  status: EnvironmentStatusResponseV14 | null,
  enabled: boolean,
): void {
  const personal = usePersonalEnvironment(
    enabled && status?.principal?.kind === "personal",
  );
  useRereadOnRevision(hostId, status, personal.environmentId);
  useRereadOnStopCleanup(hostId, status);
}

/**
 * What a stopped computer still owes: once sharing has stopped, `items` are
 * exactly the removals not finished yet. `null` while it shares.
 */
function owedRemovals(status: EnvironmentStatusResponseV12): string | null {
  if (status.stoppedAt === null) return null;
  return JSON.stringify(
    status.items.map((item) => [item.kind, item.key, item.status]),
  );
}

/**
 * Re-reads {@link STOP_CLEANUP_READS} when what a stop owes this computer
 * changes: a stop made here or elsewhere, or a removal it owed finishing. A
 * finished removal leaves `items` without moving either revision, so the
 * revision watch above never sees it. The first status a reader sees only
 * records it.
 */
function useRereadOnStopCleanup(
  hostId: string | null,
  status: EnvironmentStatusResponseV12 | null,
): void {
  const queryClient = useQueryClient();
  const seen = useRef<{
    readonly hostId: string | null;
    readonly owed: string | null;
  } | null>(null);
  const owed = status === null ? undefined : owedRemovals(status);
  useEffect(() => {
    if (owed === undefined || hostId === null) return;
    const previous = seen.current;
    seen.current = { hostId, owed };
    if (previous === null || previous.hostId !== hostId) return;
    if (previous.owed === owed) return;
    for (const method of STOP_CLEANUP_READS) {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(
          readServingTierHostId(method, hostId, null, null),
          method,
        ),
      });
    }
  }, [hostId, owed, queryClient]);
}

/**
 * Re-reads what a computer's status can have moved, when it reports a
 * new revision of its settings: a change made in the dashboard reaches the host
 * as a revision, and these reads are not re-read otherwise.
 *
 * - The host's own {@link DELTA_FED_READS}, and the environment lists that show
 *   what computers report ({@link COMPUTER_REPORTED_READS}), on every host that
 *   read them (`personalEnvironmentId`, `null` on a host that runs no Personal).
 *   They move as the computer applies a revision, which no revision tells.
 * - The secrets list and the versions of every environment, though they name
 *   the environment rather than the host.
 * - Everything else follows the environment's own revision. The status names no
 *   environment, so its number proves nothing: the service is asked at once for
 *   the environments on screen, and its answer re-reads what moved or what
 *   failed to be read since. A page without a revision poll has no other way to
 *   learn either.
 *
 * Of a computer's mounted readers one acts for all, and a disabled one counts:
 * it sees the status another query brings in, and can be the only reader of
 * this hook on a page. It knows no Personal, so what names Personal is left to
 * the others. The first status a reader sees for a host only records the
 * revision.
 */
function useRereadOnRevision(
  hostId: string | null,
  status: EnvironmentStatusResponseV12 | null,
  personalEnvironmentId: string | null,
): void {
  const queryClient = useQueryClient();
  const checkRevision = useConfigurationRevisionCheck();
  const seen = useRef<{
    readonly hostId: string | null;
    readonly revision: string;
  } | null>(null);
  const revision =
    status === null
      ? null
      : `${status.receivedRevision ?? "none"}:${status.appliedRevision ?? "none"}`;
  useEffect(() => {
    if (revision === null || hostId === null) return;
    const previous = seen.current;
    seen.current = { hostId, revision };
    if (previous === null || previous.hostId !== hostId) return;
    if (previous.revision === revision) return;
    // Every reader sees the same answer. A later one that names an earlier
    // move's revision again is a move of its own.
    const answeredAt = queryClient.getQueryState(
      hostQueryKeys.method<HostRpcRegistry, "environment.status">(
        hostId,
        "environment.status",
        {},
      ),
    )?.dataUpdatedAt;
    const begins = (...work: readonly string[]): boolean =>
      beginStatusMove(
        queryClient,
        JSON.stringify(work),
        JSON.stringify([revision, answeredAt]),
      );
    const scopes = DELTA_FED_READS.map((method) =>
      hostQueryKeys.methodScope(
        readServingTierHostId(method, hostId, null, null),
        method,
      ),
    );
    const readsComputer = begins("computer", hostId);
    const personalId =
      personalEnvironmentId !== null &&
      begins("personal", hostId, personalEnvironmentId)
        ? personalEnvironmentId
        : null;
    askAgain(queryClient, (query) => {
      const { queryKey } = query;
      const matches = (method: keyof HostRpcRegistry & string): boolean =>
        hostQueryKeys.matchesMethodOnAnyHost(queryKey, method);
      return (
        (readsComputer &&
          (scopes.some((scope) =>
            scope.every((part, index) => queryKey[index] === part),
          ) ||
            COMPUTER_REPORTED_SECRET_READS.some(matches) ||
            // The check below asks for none that is off screen.
            (!query.isActive() && matches("environment.secrets.rotation")))) ||
        (personalId !== null &&
          ownConfigurationReadMatches(
            queryKey,
            personalId,
            COMPUTER_REPORTED_READS,
          ))
      );
    });
    const environments = new Set(
      queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.isActive())
        .map(({ queryKey }) => environmentIdOfRead(queryKey, SECRET_READS)),
    ).add(personalEnvironmentId);
    for (const environmentId of environments) {
      if (environmentId !== null && begins("check", hostId, environmentId))
        checkRevision(environmentId);
    }
  }, [hostId, revision, personalEnvironmentId, queryClient, checkRevision]);
}

export function useEnvironmentNoticesRead(
  enabled: boolean,
): EnvironmentRead<EnvironmentNoticesResponse> {
  const personal = usePersonalEnvironment(enabled);
  const environmentId = personal.environmentId;
  const query = useEnvironmentCloudOwnRead({
    method: "environment.notices",
    params: { environmentId: environmentId ?? "" },
    read: async (cloud) => ({
      notices: await readNotices(cloud, environmentId ?? ""),
    }),
    enabled: enabled && environmentId !== null,
  });
  return { supported: true, data: query.data ?? null, isError: query.isError };
}

export type EnvironmentReviewSheet = Omit<
  EnvironmentReviewResponseV11,
  "entries"
> & {
  /** Until then, and from an older host, its three facts read null. */
  readonly recorded: boolean;
};

function isReviewV11(
  review: EnvironmentReviewResponse,
): review is EnvironmentReviewResponseV11 {
  return "shownAt" in review && "evidence" in review;
}

/**
 * The host's record of the retrospective sheet. With that host unreachable, or
 * its read failed, the three facts read null; its `entries` are never read.
 */
export function useEnvironmentReviewRead(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  enabled: boolean,
): EnvironmentRead<EnvironmentReviewSheet> {
  const supported = useHostMethodSupport(hostId, "environment.review");
  const record = useHostQuery<HostRpcRegistry, "environment.review">({
    cacheKeyIdentity: undefined,
    client,
    method: "environment.review",
    params: {},
    options: { enabled: enabled && supported === true },
  });
  // Waits only for a record read under way; one that cannot be sent reads null.
  const recordPending =
    record.data === undefined && record.fetchStatus === "fetching";
  const recorded =
    record.data !== undefined && isReviewV11(record.data) ? record.data : null;
  const data: EnvironmentReviewSheet | null =
    !enabled || recordPending
      ? null
      : {
          shownAt: recorded?.shownAt ?? null,
          acknowledgedAt: recorded?.acknowledgedAt ?? null,
          evidence: recorded?.evidence ?? { version: null, at: null },
          recorded: recorded !== null,
        };
  return { supported: true, data, isError: false };
}
