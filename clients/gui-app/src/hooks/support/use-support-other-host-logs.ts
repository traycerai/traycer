import { useState, useSyncExternalStore } from "react";
import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import {
  MAX_REPORT_OTHER_HOST_LOGS,
  REPORT_OTHER_HOST_LOG_MAX_RAW_CHARS,
  REPORT_OTHER_HOST_LOG_TAIL_LINES,
  REPORT_OTHER_HOST_VERSION_MAX_CHARS,
} from "@traycer-clients/shared/support/image-attachment-guards";
import { isAdministrableRoute } from "@/components/settings/host-scope/host-scope-model";
import { useDirectoryDiscoveryConcluded } from "@/hooks/host/use-host-discovery-concluded";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import type { HostRpcRegistry } from "@/lib/host";
import {
  getHostBindingSnapshot,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { runnerQueryKeys, supportBridgeQueryScopeId } from "@/lib/query-keys";
import type { DesktopSupportBridge } from "@/lib/windows/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

/**
 * How long one computer gets to answer. A computer that is reachable answers
 * well inside this; one that is not must not hold the report.
 */
export const REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS = 5_000;

/**
 * The longest a report is held for these tails, counted from when it was
 * prepared. Past it the report can be sent, and carries only tails already
 * frozen by then.
 */
export const REPORT_OTHER_HOST_LOGS_HOLD_MS = 10_000;

/** Another computer this app can reach right now. */
interface ReportOtherComputer {
  readonly hostId: string;
  readonly name: string;
  readonly version: string | null;
}

/**
 * Whose computers one report draft reads. A draft takes the first person
 * signed in while it is open and keeps them. Once that person is no longer
 * the one signed in, the draft has no owner again, for good: a sign-out, or
 * another person's sign-in, never hands one person's logs to the next, and
 * signing back in does not bring them back.
 */
interface DraftOwner {
  readonly subscribe: (listener: () => void) => () => void;
  /** The owner's user id, or null before there is one and after it is lost. */
  readonly userId: () => string | null;
}

type DraftOwnerState =
  | { readonly kind: "unset" }
  | { readonly kind: "owned"; readonly userId: string }
  | { readonly kind: "lost" };

function createDraftOwner(): DraftOwner {
  let state: DraftOwnerState = { kind: "unset" };
  const follow = (): void => {
    const metadata = useAuthStore.getState().contextMetadata;
    const signedIn = metadata === null ? null : metadata.userId;
    if (state.kind === "unset" && signedIn !== null) {
      state = { kind: "owned", userId: signedIn };
    } else if (state.kind === "owned" && state.userId !== signedIn) {
      state = { kind: "lost" };
    }
  };
  return {
    subscribe: (listener) =>
      useAuthStore.subscribe(() => {
        follow();
        listener();
      }),
    userId: () => {
      follow();
      return state.kind === "owned" ? state.userId : null;
    },
  };
}

/**
 * The host runtime one report draft reads through: the first one up while the
 * draft is open, kept for the draft's life. An app starts one runtime and
 * keeps it until its window closes, so a draft never has a second to follow;
 * holding the first is what makes that true of a draft wherever it is
 * mounted, and leaves no read to carry from one runtime to another.
 */
interface DraftRuntime {
  readonly subscribe: (listener: () => void) => () => void;
  /** Null until a runtime is up. */
  readonly binding: () => HostRuntimeBinding<HostRpcRegistry> | null;
}

function createDraftRuntime(): DraftRuntime {
  let first: HostRuntimeBinding<HostRpcRegistry> | null = null;
  return {
    subscribe: subscribeHostBindingSnapshot,
    binding: () => {
      first ??= getHostBindingSnapshot();
      return first;
    },
  };
}

/** One other computer's frozen host log tail, as the report ships it. */
export interface SupportOtherHostLog {
  readonly hostId: string;
  readonly name: string;
  /** Null when the computer did not answer the read. */
  readonly lines: readonly string[] | null;
}

/**
 * The other computers a report reads: every remote one this app can dial, the
 * chat's own first so the cap can never be what leaves it out.
 *
 * `chatHostId` is the computer the reported chat runs on, when there is one.
 */
function reportOtherComputers(
  entries: readonly HostDirectoryEntry[],
  chatHostId: string | null,
): readonly ReportOtherComputer[] {
  const reachable = entries.filter(
    (entry) =>
      isRemoteHostDirectoryEntry(entry) &&
      isAdministrableRoute(entry, hasReadyRemoteSession(entry.hostId)),
  );
  return [
    ...reachable.filter((entry) => entry.hostId === chatHostId),
    ...reachable.filter((entry) => entry.hostId !== chatHostId),
  ]
    .slice(0, MAX_REPORT_OTHER_HOST_LOGS)
    .map((entry) => ({
      hostId: entry.hostId,
      name: computerNameFromLabel(entry.label, entry.hostId),
      // A registry row may carry any string here; one too long to send is
      // left out, so it cannot have every computer's tail refused.
      version:
        entry.version !== null &&
        entry.version.length > REPORT_OTHER_HOST_VERSION_MAX_CHARS
          ? null
          : entry.version,
    }));
}

/**
 * The trailing lines of a tail that fit what Electron main accepts. A host
 * answers within both bounds already; this holds one that does not to them,
 * so a single odd answer cannot have the whole freeze refused.
 */
function trailingLinesWithinBounds(answer: readonly string[]): string[] {
  // One entry per physical line, which is what both bounds count.
  const lines = answer.flatMap((entry) => entry.split(/\r\n|\r|\n/));
  const kept: string[] = [];
  let characters = 0;
  for (const line of lines.toReversed()) {
    characters += line.length;
    if (
      kept.length === REPORT_OTHER_HOST_LOG_TAIL_LINES ||
      characters > REPORT_OTHER_HOST_LOG_MAX_RAW_CHARS
    ) {
      break;
    }
    kept.push(line);
  }
  return kept.toReversed();
}

async function readHostLogTail(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  hostId: string,
  signal: AbortSignal,
): Promise<readonly string[] | null> {
  const client = resolveNamedHostClient(binding, hostId);
  if (client === null) return null;
  // Aborted by the query being torn down or by the deadline, whichever comes
  // first; the transport rejects a request whose signal aborts.
  const read = new AbortController();
  const abortRead = (): void => {
    read.abort();
  };
  signal.addEventListener("abort", abortRead);
  const deadline = setTimeout(abortRead, REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS);
  try {
    const tail = await client.requestWithSignal(
      "diagnostics.logs.tail",
      { target: "host", tailLines: REPORT_OTHER_HOST_LOG_TAIL_LINES },
      read.signal,
    );
    return tail.status === "available"
      ? trailingLinesWithinBounds(tail.lines)
      : null;
  } catch (error) {
    // A cancelled read is the query being torn down, not a computer that did
    // not answer: it must not freeze as one.
    if (signal.aborted) throw error;
    return null;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", abortRead);
  }
}

/**
 * The other computers one report draft reads, listed once for its owner. It
 * runs once discovery has concluded and reads the directory itself, inside
 * that run, so the answer is never taken from a list that has not caught up
 * with the conclusion. It is keyed by the draft alone and never stale, so the
 * computers are the ones there when the report was prepared, whatever the
 * directory, the host runtime or the sign-in does afterwards.
 */
function supportOtherHostRosterQueryOptions(args: {
  readonly support: DesktopSupportBridge | null;
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly draftId: number;
  readonly chatHostId: string | null;
  readonly owner: DraftOwner;
  readonly ownerUserId: string | null;
  readonly discoveryConcluded: boolean;
}) {
  const { support, binding, draftId, chatHostId, owner, ownerUserId } = args;
  // The key names the draft; everything else here is that draft's own and is
  // read once.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    queryKey: runnerQueryKeys.supportOtherHostRoster(
      supportBridgeQueryScopeId(support),
      draftId,
    ),
    queryFn: async (): Promise<readonly ReportOtherComputer[]> => {
      if (binding === null) throw new Error("Host directory unavailable");
      const computers = reportOtherComputers(
        await binding.directory.list(),
        chatHostId,
      );
      if (owner.userId() !== ownerUserId) {
        throw new Error("The signed-in person changed");
      }
      return computers;
    },
    enabled:
      binding !== null && ownerUserId !== null && args.discoveryConcluded,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/**
 * Reads the host log tail of each of `computers` and freezes them onto one
 * report. Keyed by the report and never stale, so it runs once per report,
 * like the local tails beside them.
 *
 * A bare query, not `useHostQueries`: that hook reads one computer and caches
 * under its host key, and this reads several into one result that belongs to
 * the report and must not be served from, or served to, the Settings tail.
 */
function supportOtherHostLogsQueryOptions(args: {
  readonly support: DesktopSupportBridge | null;
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly draftId: number;
  readonly reportId: string | null;
  readonly computers: readonly ReportOtherComputer[];
  readonly owner: DraftOwner;
  readonly ownerUserId: string | null;
  readonly discoveryConcluded: boolean;
}) {
  const { support, binding, draftId, reportId, computers, owner, ownerUserId } =
    args;
  // `binding` only resolves clients, and `computers` is the draft's one
  // roster, which the key's draft id already names.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    queryKey: runnerQueryKeys.supportOtherHostLogs(
      supportBridgeQueryScopeId(support),
      draftId,
      reportId,
    ),
    queryFn: async ({ signal }): Promise<readonly SupportOtherHostLog[]> => {
      if (support === null || reportId === null) {
        throw new Error("Support bridge unavailable");
      }
      const logs = await Promise.all(
        computers.map(async (computer) => ({
          hostId: computer.hostId,
          version: computer.version,
          lines: await readHostLogTail(binding, computer.hostId, signal),
        })),
      );
      // Nothing read for one person is frozen onto the report once they are
      // no longer the one signed in.
      if (owner.userId() !== ownerUserId) {
        throw new Error("The signed-in person changed");
      }
      // A freeze is kept for the life of the report, so reads cut short by
      // the draft's host runtime going away are not frozen as computers that
      // did not answer: the report goes without these tails.
      if (getHostBindingSnapshot() !== binding) {
        throw new Error("The host runtime went away");
      }
      const frozen = await support.freezeOtherHostLogs({
        draftId,
        reportId,
        logs,
      });
      const frozenLinesByHostId = new Map(
        frozen.logs.map((log) => [log.hostId, log.lines]),
      );
      return computers.map((computer) => ({
        hostId: computer.hostId,
        name: computer.name,
        lines: frozenLinesByHostId.get(computer.hostId) ?? null,
      }));
    },
    // Listed computers come from the draft's runtime, so it is up. Its
    // discovery is withdrawn when the sign-in goes, and nothing is read then.
    enabled:
      support !== null &&
      reportId !== null &&
      computers.length > 0 &&
      args.discoveryConcluded,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

const NO_COMPUTERS: readonly ReportOtherComputer[] = [];

export interface SupportOtherHostLogs {
  /**
   * The tails query, or null when the draft has no other computer to read,
   * which is when the consent panel shows no row for them.
   */
  readonly query: UseQueryResult<readonly SupportOtherHostLog[]> | null;
  /**
   * True once the tails are frozen onto the report. A report includes them
   * only then, so one sent after the hold ran out cannot pick up tails that
   * land later.
   */
  readonly frozen: boolean;
  /**
   * Whether the draft's owner is still the person signed in, read when
   * called. A report is built some time after the render that enabled its
   * button, and must not include the tails if the sign-in changed in between.
   */
  readonly ownerHeld: () => boolean;
  /**
   * True while a report set to include these tails is held: discovery of the
   * account's computers has not concluded, or a tail is still being read.
   * Nothing is sent meanwhile, so what ships does not depend on how quickly
   * the person pressed the button, and the row was on screen before anything
   * rode along. False once {@link REPORT_OTHER_HOST_LOGS_HOLD_MS} has passed,
   * whatever is still outstanding, and false for a report that could not be
   * prepared.
   */
  readonly pending: boolean;
}

/**
 * The other connected computers' host log tails for one report draft.
 * `prepared` is the draft's local freeze once it has landed: the report it
 * minted and when.
 */
export function useSupportOtherHostLogs(args: {
  readonly support: DesktopSupportBridge | null;
  readonly draftId: number;
  readonly prepared:
    | { readonly reportId: string; readonly preparedAtMs: number }
    | undefined;
  readonly chatHostId: string | null;
  /** Whether the report is set to include these tails. */
  readonly included: boolean;
}): SupportOtherHostLogs {
  // The report dialog renders above `HostRuntimeProvider`, so that it
  // survives a crash of everything below it; the binding's context does not
  // reach it. Read from the provider's own snapshot, and followed until one
  // is up, so a dialog opened while the app is still starting sees it arrive.
  const [runtime] = useState(createDraftRuntime);
  const binding = useSyncExternalStore(runtime.subscribe, runtime.binding);
  const [owner] = useState(createDraftOwner);
  const ownerUserId = useSyncExternalStore(owner.subscribe, owner.userId);
  const discoveryConcluded = useDirectoryDiscoveryConcluded(
    binding === null ? null : binding.directory,
  );
  const { prepared } = args;
  const holdOver = useDeadlineReached(
    prepared === undefined
      ? null
      : prepared.preparedAtMs + REPORT_OTHER_HOST_LOGS_HOLD_MS,
  );
  const roster = useQuery(
    supportOtherHostRosterQueryOptions({
      support: args.support,
      binding,
      draftId: args.draftId,
      chatHostId: args.chatHostId,
      owner,
      ownerUserId,
      discoveryConcluded,
    }),
  );
  // Without an owner the draft shows and sends no other computer's tail.
  const computers =
    ownerUserId === null ? NO_COMPUTERS : (roster.data ?? NO_COMPUTERS);
  const query = useQuery(
    supportOtherHostLogsQueryOptions({
      support: args.support,
      binding,
      draftId: args.draftId,
      reportId: prepared === undefined ? null : prepared.reportId,
      computers,
      owner,
      ownerUserId,
      discoveryConcluded,
    }),
  );
  const hasRow = computers.length > 0;
  // With none listed yet, only a runtime that is up can still list them.
  const outstanding = hasRow
    ? query.isPending || query.isFetching
    : binding !== null && roster.isPending;
  return {
    query: hasRow ? query : null,
    frozen: hasRow && query.isSuccess,
    ownerHeld: () => owner.userId() !== null,
    pending:
      args.included &&
      prepared !== undefined &&
      ownerUserId !== null &&
      !holdOver &&
      outstanding,
  };
}
