/** History served on a fake clock, for tests of when a task list reads. */
import {
  directOwnerPermission,
  emptyLocalHistory,
  makeBinding,
  mountServingPeer,
  receivedUnsupportedMethodError,
  serverHistoryTaskLight,
  settledPoolHistoryPage,
  TEAM_HOST_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { vi } from "vitest";
import { act } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type {
  ListTasksRequest,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

/** Long enough for an answered request to reach the screen. */
const SETTLE_MS = 100;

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
  readonly serve: (next: Reply) => void;
}

/** A pool-served History on a fake clock, whose replies the test can change. */
async function historyServer(initial: Reply): Promise<HistoryServer> {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  let reply = initial;
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => "history-on-screen",
    handlers: {
      "epic.listTasks": (params) => reply(params),
      "epic.localHistory.read": () => emptyLocalHistory,
      // As a peer this old answers: Home then pins from the list's own page.
      "epic.listPinned": () => {
        throw receivedUnsupportedMethodError(
          "history-on-screen",
          "epic.listPinned",
        );
      },
    },
  });
  const binding = await makeBinding(
    queryClient,
    messenger,
    TEAM_HOST_ID,
    undefined,
  );
  for (const hostId of [TEAM_HOST_ID, POOL_HOST_ID])
    recordNegotiatedHostManifest(hostId, {
      "epic.listTasks": { major: 1, minor: 11 },
    });
  await mountServingPeer(
    { kind: "computer", hostId: TEAM_HOST_ID },
    [],
    TEAM_HOST_ID,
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
    serve: (next: Reply) => {
      reply = next;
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
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reply: Reply = async (params) => {
    await gate;
    return answer(params);
  };
  return {
    reply,
    release: async () => {
      release();
      await tick(SETTLE_MS);
    },
  };
}

export {
  SETTLE_MS,
  historyServer,
  heldReply,
  onePage,
  row,
  tick,
  type HistoryServer,
  type Reply,
};
