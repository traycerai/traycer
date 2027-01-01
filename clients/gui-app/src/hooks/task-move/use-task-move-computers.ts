import { queryOptions, useQueries } from "@tanstack/react-query";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import type { EpicMoveSourceFactsResponse } from "@traycer/protocol/host/epic/task-move";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { displayPersonName } from "@/lib/identity/person-name";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import type {
  SourceComputer,
  TargetComputer,
} from "@/lib/task-move/task-move-overview";

/**
 * Ask twice on a timeout. Silence alone does not establish that a computer is off.
 */
const ANSWER_TIMEOUT_MS = 10_000;

const SOURCE_METHOD = "epic.move.sourceFacts";

type SourceAnswer =
  | { readonly state: "ok"; readonly facts: EpicMoveSourceFactsResponse }
  | { readonly state: "missed" | "outdated" | "error" };

function withinTimeout<T>(work: Promise<T>): Promise<T | null> {
  let timer: number | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = window.setTimeout(() => resolve(null), ANSWER_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => {
    window.clearTimeout(timer);
  });
}

function classifySourceFactsError(
  error: unknown,
): "outdated" | "missed" | "error" {
  if (
    error instanceof HostTransportFailureError ||
    error instanceof RetryableTransportError ||
    error instanceof HostRequestAbortedError
  ) {
    return "missed";
  }
  if (error instanceof HostRpcError) {
    return isUnservedMethodCode(error.code) ? "outdated" : "error";
  }
  return "missed";
}

async function askSourceFacts(
  client: HostClient<HostRpcRegistry>,
  taskId: string,
): Promise<SourceAnswer> {
  try {
    const facts = await withinTimeout(
      client.request(SOURCE_METHOD, { epicId: taskId }),
    );
    return facts === null ? { state: "missed" } : { state: "ok", facts };
  } catch (error) {
    return { state: classifySourceFactsError(error) };
  }
}

/**
 * Read-only local Git warnings and per-chat dependency facts (`epic.move.sourceFacts`)
 * from each reachable source computer.
 */
export function useTaskMoveSourceComputers(
  taskId: string,
  hostIds: ReadonlyArray<string>,
): {
  readonly sources: ReadonlyArray<SourceComputer>;
  readonly isRefetching: boolean;
} {
  const binding = useHostBinding();
  const viewerId = useCloudChatViewerId();
  const directory = useHostDirectoryList().data;
  const entries = new Map(directory?.map((host) => [host.hostId, host]));
  const answers = useQueries({
    queries: hostIds.map((hostId) =>
      // `binding` is the session of the viewer the key already names.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions({
        queryKey: taskMoveQueryKeys.sourceFacts(viewerId, hostId, taskId),
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
        gcTime: 0,
        queryFn: async (): Promise<SourceAnswer> => {
          if (readHostMethodSupport(hostId, SOURCE_METHOD) === false) {
            return { state: "outdated" };
          }
          const client = resolveNamedHostClient(binding, hostId);
          if (client === null) return { state: "missed" };
          const first = await askSourceFacts(client, taskId);
          return first.state === "missed"
            ? askSourceFacts(client, taskId)
            : first;
        },
      }),
    ),
  });
  const isRefetching = answers.some(
    (answer) => answer.isFetching && answer.data !== undefined,
  );
  const sources = hostIds.map((hostId, index): SourceComputer => {
    const entry = entries.get(hostId);
    const label = entry?.label ?? "your other computer";
    const answer = answers[index]?.data;
    if (answer === undefined) return { hostId, label, state: "checking" };
    if (answer.state === "ok") {
      return { hostId, label, state: "ok", facts: answer.facts };
    }
    if (answer.state === "outdated")
      return { hostId, label, state: "outdated" };
    // Both failed RPCs and missed replies can come from a stopped local host.
    // Re-evaluate the live directory even while the failed answer is cached.
    const off = entry && hostUnavailability(entry) === "offline";
    return { hostId, label, state: off ? "off" : "error" };
  });
  return { sources, isRefetching };
}

function canQueryTargetAccounts(host: EnvironmentHostSummary): boolean {
  if (!host.reachable) return false;
  if (host.kind !== "sandbox") return true;
  return host.sandboxState === null || host.sandboxState === "awake";
}

/**
 * Destination computers and sandboxes. Queries provider accounts only on
 * reachable physical computers and awake sandboxes so asleep sandboxes stay asleep.
 */
export function useTaskMoveTargetComputers(
  hosts: ReadonlyArray<EnvironmentHostSummary>,
): ReadonlyArray<TargetComputer> {
  const binding = useHostBinding();
  const viewerId = useCloudChatViewerId();
  const accounts = useQueries({
    queries: hosts.map((host) =>
      // `binding` is the session of the viewer the key already names.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions({
        queryKey: taskMoveQueryKeys.targetAccounts(viewerId, host.hostId),
        enabled: canQueryTargetAccounts(host),
        retry: false,
        staleTime: 0,
        queryFn: async (): Promise<ReadonlySet<string> | null> => {
          const client = resolveNamedHostClient(binding, host.hostId);
          if (client === null) return null;
          const answer = await withinTimeout(
            client.request("providers.list", { native: null }),
          );
          if (answer === null) return null;
          return new Set(
            answer.providers
              .filter((provider) => provider.profiles.length > 0)
              .map((provider) => provider.providerId),
          );
        },
      }),
    ),
  });
  return hosts.map((host, index): TargetComputer => {
    const sandbox = host.kind === "sandbox";
    const name = displayPersonName(host.hostLabel);
    const fallback = sandbox ? "Sandbox" : "Computer";
    return {
      hostId: host.hostId,
      label: name && name !== host.hostId ? name : fallback,
      sandbox,
      off: !host.reachable,
      sandboxState: sandbox
        ? (host.sandboxState ?? (host.reachable ? "awake" : "suspended"))
        : null,
      providerIds: accounts[index]?.data ?? null,
    };
  });
}
