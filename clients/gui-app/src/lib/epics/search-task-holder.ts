import type { QueryClient } from "@tanstack/react-query";
import {
  isConfirmedAbsentTaskContext,
  isFoundTaskContext,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isPoolHostDirectoryEntry,
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { v4 as uuidv4 } from "uuid";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import type { HostRpcRegistry } from "@/lib/host";
import {
  findTaskHolder,
  type AskedComputer,
  type ListedTaskHost,
  type TaskHolderAnswer,
  type TaskHolderOutcome,
} from "@/lib/epics/find-task-holder";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** Each question to a computer opens a connection to it. */
const COMPUTERS_ASKED_AT_ONCE = 4;

/**
 * One fresh `epic.getTaskContexts` read of one task from the host `client`
 * names. `askId` keys it, so an answer to an earlier question is never reused.
 */
function readTaskContextNow(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry>,
  read: {
    readonly hostId: string;
    readonly taskId: string;
    readonly askId: string;
  },
): Promise<GetTaskContextsResponse> {
  const params = { taskIds: [read.taskId] };
  return queryClient.fetchQuery({
    queryKey: [
      ...hostQueryKeys.scope(read.hostId),
      "operation",
      "access-notice",
      read.askId,
      "epic.getTaskContexts",
      params,
    ],
    queryFn: ({ signal }) =>
      client.requestWithSignal("epic.getTaskContexts", params, signal),
    networkMode: "always",
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

function taskHolderAnswer(
  { tasks, localHomedTaskIds }: GetTaskContextsResponse,
  taskId: string,
): TaskHolderAnswer {
  const result = Object.hasOwn(tasks, taskId) ? tasks[taskId] : undefined;
  if (isFoundTaskContext(result))
    return localHomedTaskIds?.includes(taskId) === true
      ? "lives-here"
      : "found";
  if (isConfirmedAbsentTaskContext(result)) return "absent";
  if (result?.reason === "denied") return "denied";
  return result?.reason === "not-found-or-not-permitted"
    ? "absent"
    : "unanswered";
}

function hostName(label: string | null, hostId: string): string | null {
  const name = hostNameFromLabel(label, hostId);
  return name === UNNAMED_HOST_LABEL ? null : name;
}

/**
 * Asks Traycer cloud and every computer of the person for a task the server
 * in use refused, within one time limit. Aborting `signal` ends the questions;
 * the promise then never settles.
 */
export function searchTaskHolder(
  search: {
    readonly queryClient: QueryClient;
    readonly taskId: string;
    readonly refusedHostIds: ReadonlySet<string>;
    /** The cloud knows the task and only a computer can serve it. */
    readonly heldByComputer: boolean;
  },
  signal: AbortSignal,
): Promise<TaskHolderOutcome> {
  const { queryClient, taskId, refusedHostIds } = search;
  const binding = getHostBindingSnapshot();
  if (
    binding === null ||
    !authorizesCloudCapability(useAuthStore.getState().status)
  )
    return Promise.resolve({ kind: "not-found", computers: [] });
  const { directory, hostClient } = binding;
  const askId = uuidv4();
  const hasCloud = directory.findById(POOL_HOST_ID) !== null;
  const cloudClient = hostClient.createRequesterForHostId(POOL_HOST_ID);
  let cloudAnswer: TaskHolderAnswer | null = null;
  let computers: ReadonlyMap<string, AskedComputer> = new Map();
  let listed: ReadonlyArray<ListedTaskHost> = [];

  /** Whether the list still is the one the computers were asked from. */
  const computersComplete = (): boolean => {
    const entries = computersOf(directory.snapshot());
    return (
      directory.hasSettledFleet() &&
      !directory.hasFailedDiscovery() &&
      !directory.isRefreshing() &&
      computers.size === entries.length &&
      entries.every(
        (entry) =>
          computers.get(entry.hostId)?.reachable === isReachable(entry),
      )
    );
  };

  return new Promise((resolve) => {
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      window.clearTimeout(deadline);
      signal.removeEventListener("abort", end);
      void queryClient.cancelQueries({
        predicate: ({ queryKey }) => queryKey.includes(askId),
      });
    };
    const decide = (over: boolean): void => {
      if (ended) return;
      const outcome = findTaskHolder({
        cloud: hasCloud
          ? {
              hostId: POOL_HOST_ID,
              answer: cloudAnswer,
              refused: refusedHostIds.has(POOL_HOST_ID),
            }
          : null,
        computers: [...computers.values()],
        computersComplete: computersComplete(),
        listed,
        over,
      });
      if (outcome === null) return;
      end();
      resolve(outcome);
    };
    const deadline = window.setTimeout(
      () => decide(true),
      ESTABLISHING_DEADLINE_MS,
    );
    signal.addEventListener("abort", end);

    const ask = async (
      hostId: string,
      client: HostClient<HostRpcRegistry>,
    ): Promise<TaskHolderAnswer> => {
      try {
        return taskHolderAnswer(
          await readTaskContextNow(queryClient, client, {
            hostId,
            taskId,
            askId,
          }),
          taskId,
        );
      } catch {
        return "unanswered";
      }
    };
    const askCloud = async (): Promise<void> => {
      if (!hasCloud) return;
      cloudAnswer = await ask(POOL_HOST_ID, cloudClient);
      decide(false);
    };
    const askComputer = async (entry: HostDirectoryEntry): Promise<void> => {
      const { hostId } = entry;
      const computer = computers.get(hostId);
      if (ended || computer === undefined || computer.answer !== null) return;
      const client = buildDialableHostClient(hostClient, entry);
      const answer = client === null ? "unanswered" : await ask(hostId, client);
      computers = new Map(computers).set(hostId, { ...computer, answer });
      decide(false);
    };
    const askComputers = async (): Promise<void> => {
      // Read now: the list of a cold load may not have arrived, and a computer
      // may have come online since the last read.
      await directory.refresh().catch(() => undefined);
      const entries = computersOf(directory.snapshot());
      computers = new Map(
        entries.map((entry) => [
          entry.hostId,
          askedComputerOf(entry, refusedHostIds),
        ]),
      );
      decide(false);
      await mapWithConcurrency(entries, COMPUTERS_ASKED_AT_ONCE, askComputer);
    };
    const readListedHosts = async (): Promise<void> => {
      if (!search.heldByComputer || !hasCloud) return;
      const params = { taskId };
      const { hosts } = await queryClient.fetchQuery({
        queryKey: [
          ...hostQueryKeys.scope(POOL_HOST_ID),
          "operation",
          "access-notice",
          askId,
          "epic.listTaskHosts",
          params,
        ],
        queryFn: (context) =>
          cloudClient.requestWithSignal(
            "epic.listTaskHosts",
            params,
            context.signal,
          ),
        networkMode: "always",
        retry: false,
        staleTime: 0,
        gcTime: 0,
      });
      listed = hosts
        .filter(({ sandboxEnd }) => sandboxEnd === null)
        .map(({ hostId, label }) => ({
          hostId,
          name: hostName(directory.findById(hostId)?.label ?? label, hostId),
        }));
      decide(false);
    };
    void Promise.allSettled([
      askCloud(),
      askComputers(),
      readListedHosts(),
    ]).then(() => decide(true));
  });
}

function computersOf(
  entries: ReadonlyArray<HostDirectoryEntry>,
): ReadonlyArray<HostDirectoryEntry> {
  return entries.filter((entry) => !isPoolHostDirectoryEntry(entry));
}

function isReachable(entry: HostDirectoryEntry): boolean {
  return entry.transportDialability === "dialable";
}

function askedComputerOf(
  entry: HostDirectoryEntry,
  refusedHostIds: ReadonlySet<string>,
): AskedComputer {
  const reachable = isReachable(entry);
  const asked = reachable ? null : "unanswered";
  return {
    hostId: entry.hostId,
    name: hostName(entry.label, entry.hostId),
    team: isTeamComputer(entry),
    reachable,
    answer: refusedHostIds.has(entry.hostId) ? "refused" : asked,
  };
}
