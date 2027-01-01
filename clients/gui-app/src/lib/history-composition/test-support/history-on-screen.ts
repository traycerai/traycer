/** History served on a fake clock, for tests of when a task list reads. */
import {
  directOwnerPermission,
  emptyLocalHistory,
  makeBinding,
  mountServingPeer,
  PERSONAL_HOST_ID,
  receivedUnsupportedMethodError,
  serverHistoryTaskLight,
  settledPoolHistoryPage,
  TEAM_HOST_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { expect, vi } from "vitest";
import { act } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type {
  ListPinnedTasksResponse,
  ListTasksRequest,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

type Reply = (params: ListTasksRequest) => Promise<ListTasksResponse>;

function row(id: string) {
  return serverHistoryTaskLight(id, null, directOwnerPermission());
}

function onePage(): Promise<ListTasksResponse> {
  return Promise.resolve(
    settledPoolHistoryPage([row("listed")], false, undefined),
  );
}

type LocalHistoryReply = () =>
  | LocalHistoryReadResponse
  | Promise<LocalHistoryReadResponse>;

interface HistoryServer {
  readonly queryClient: QueryClient;
  readonly binding: HostRuntimeBinding<typeof hostRpcRegistry>;
  readonly reads: () => ReadonlyArray<ListTasksRequest>;
  readonly pinnedReads: () => number;
  readonly serve: (next: Reply) => void;
  readonly serveLocalHistory: (next: LocalHistoryReply) => void;
  readonly servePinned: (next: () => Promise<ListPinnedTasksResponse>) => void;
  /** Runs the clock no further than the reads in flight need to land. */
  readonly settle: () => Promise<void>;
  /** For {@link heldReply}'s `release`, with nothing else left held. */
  readonly expectIdle: () => void;
}

/** Who answers the list: the pool, beside a team computer, or a computer. */
interface Serving {
  readonly hostId: string;
  readonly localHostId: string | null;
  readonly answeringHostIds: ReadonlyArray<string>;
  readonly listTasksMinor: number;
  readonly queryClient: QueryClient;
}

/** Retrying nothing, so a read a test fails has failed at once. */
function unretryingQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

/** The pool, beside a team computer. */
function poolServing(
  queryClient: QueryClient,
  listTasksMinor: number,
): Serving {
  return {
    hostId: TEAM_HOST_ID,
    localHostId: TEAM_HOST_ID,
    answeringHostIds: [TEAM_HOST_ID, POOL_HOST_ID],
    listTasksMinor,
    queryClient,
  };
}

/** A pool-served History on a fake clock, whose replies the test can change. */
function historyServer(initial: Reply): Promise<HistoryServer> {
  return servedHistory(initial, poolServing(unretryingQueryClient(), 11));
}

/** A 1.13 pool-served History for tests of facet-omitting ticks. */
function historyServerWithFacetOmission(
  initial: Reply,
): Promise<HistoryServer> {
  return servedHistory(initial, poolServing(unretryingQueryClient(), 13));
}

/** {@link historyServer}, retrying failed reads as the app does. */
function historyServerWithAppRetries(initial: Reply): Promise<HistoryServer> {
  return servedHistory(initial, poolServing(createAppQueryClient(), 11));
}

/** {@link historyServer}, with the person's own computer answering. */
function computerHistoryServer(initial: Reply): Promise<HistoryServer> {
  return servedHistory(initial, {
    hostId: PERSONAL_HOST_ID,
    localHostId: null,
    answeringHostIds: [PERSONAL_HOST_ID],
    listTasksMinor: 11,
    queryClient: unretryingQueryClient(),
  });
}

/** {@link historyServer}, for a person with no computer at all. */
function historyServerWithoutComputer(initial: Reply): Promise<HistoryServer> {
  return servedHistory(initial, {
    hostId: POOL_HOST_ID,
    localHostId: null,
    answeringHostIds: [POOL_HOST_ID],
    listTasksMinor: 11,
    queryClient: unretryingQueryClient(),
  });
}

async function servedHistory(
  initial: Reply,
  serving: Serving,
): Promise<HistoryServer> {
  const { queryClient } = serving;
  let reply = initial;
  let localHistory: LocalHistoryReply = () => emptyLocalHistory;
  // As a peer this old answers: the Start Page then pins from the list's own page.
  let pinned = (): Promise<ListPinnedTasksResponse> =>
    Promise.reject(
      receivedUnsupportedMethodError("history-on-screen", "epic.listPinned"),
    );
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => "history-on-screen",
    handlers: {
      "epic.listTasks": (params) => reply(params),
      "epic.localHistory.read": () => localHistory(),
      "epic.listPinned": () => pinned(),
      // Unanswered, these two fail and, with the app's retries, are still
      // being read when a test waits for its list.
      "worktree.listAllForHost": () => ({ worktrees: [], nextCursor: null }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
      // Unanswered, a row's notification marks are asked again on their own
      // schedule.
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
    },
  });
  const binding = await makeBinding(
    queryClient,
    messenger,
    serving.localHostId,
    undefined,
  );
  for (const hostId of serving.answeringHostIds)
    recordNegotiatedHostManifest(hostId, {
      "epic.listTasks": { major: 1, minor: serving.listTasksMinor },
      "epic.localHistory.read": { major: 1, minor: 1 },
    });
  await mountServingPeer(
    serving.hostId === POOL_HOST_ID
      ? { kind: "pool" }
      : { kind: "computer", hostId: serving.hostId },
    [],
    serving.localHostId,
  );
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
  const reads = () =>
    messenger.calls
      .filter((call) => call.method === "epic.listTasks")
      .map((call) => call.params as ListTasksRequest);
  return {
    queryClient,
    binding,
    reads,
    pinnedReads: () =>
      messenger.calls.filter((call) => call.method === "epic.listPinned")
        .length,
    serve: (next) => {
      reply = next;
    },
    serveLocalHistory: (next) => {
      localHistory = next;
    },
    servePinned: (next) => {
      pinned = next;
    },
    settle: async () => {
      await tick(0);
      await committed(() => expect(queryClient.isFetching()).toBe(0));
    },
    expectIdle: () => {
      expect(queryClient.isFetching()).toBe(0);
      expect(queryClient.isMutating()).toBe(0);
    },
  };
}

/** Returns once `landed` passes and its observers have been told. */
async function committed(landed: () => void): Promise<void> {
  await act(() => vi.waitFor(landed));
  // The query cache tells observers on a timer it set as the state changed.
  await tick(0);
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** A reply the test releases, with the read it answers left in flight. */
function heldReply(answer: Reply) {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const answered: Array<Promise<ListTasksResponse>> = [];
  const reply: Reply = (params) => {
    const answering = gate.then(() => answer(params));
    answered.push(answering);
    return answering;
  };
  return {
    reply,
    /**
     * Answers every held read, and returns once `landed` passes: what the
     * answers were to change, or nothing left in flight.
     */
    release: async (landed: () => void) => {
      open();
      await act(async () => {
        await Promise.allSettled(answered);
      });
      await committed(landed);
    },
  };
}

export {
  committed,
  computerHistoryServer,
  historyServer,
  historyServerWithFacetOmission,
  historyServerWithAppRetries,
  historyServerWithoutComputer,
  heldReply,
  onePage,
  row,
  tick,
  type HistoryServer,
  type Reply,
};
