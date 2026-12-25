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

interface HistoryServer {
  readonly queryClient: QueryClient;
  readonly binding: HostRuntimeBinding<typeof hostRpcRegistry>;
  readonly reads: () => ReadonlyArray<ListTasksRequest>;
  readonly pinnedReads: () => number;
  readonly serve: (next: Reply) => void;
  readonly serveLocalHistory: (next: () => LocalHistoryReadResponse) => void;
  readonly servePinned: (next: () => Promise<ListPinnedTasksResponse>) => void;
  /** Runs the clock no further than the reads in flight need to land. */
  readonly settle: () => Promise<void>;
}

/** Who answers the list: the pool, beside a team computer, or a computer. */
interface Serving {
  readonly hostId: string;
  readonly localHostId: string | null;
  readonly answeringHostIds: ReadonlyArray<string>;
}

/** A pool-served History on a fake clock, whose replies the test can change. */
function historyServer(initial: Reply): Promise<HistoryServer> {
  return servedHistory(initial, {
    hostId: TEAM_HOST_ID,
    localHostId: TEAM_HOST_ID,
    answeringHostIds: [TEAM_HOST_ID, POOL_HOST_ID],
  });
}

/** {@link historyServer}, with the person's own computer answering. */
function computerHistoryServer(initial: Reply): Promise<HistoryServer> {
  return servedHistory(initial, {
    hostId: PERSONAL_HOST_ID,
    localHostId: null,
    answeringHostIds: [PERSONAL_HOST_ID],
  });
}

async function servedHistory(
  initial: Reply,
  serving: Serving,
): Promise<HistoryServer> {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  let reply = initial;
  let localHistory = () => emptyLocalHistory;
  // As a peer this old answers: Home then pins from the list's own page.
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
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 1 },
    });
  await mountServingPeer(
    { kind: "computer", hostId: serving.hostId },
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
      await act(() =>
        vi.waitFor(() => expect(queryClient.isFetching()).toBe(0)),
      );
      await tick(0);
    },
  };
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
    /** Returns once every held read has its answer and the screen has it. */
    release: async () => {
      open();
      await act(async () => {
        await Promise.allSettled(answered);
      });
      await tick(0);
    },
  };
}

export {
  computerHistoryServer,
  historyServer,
  heldReply,
  onePage,
  row,
  tick,
  type HistoryServer,
  type Reply,
};
