// The task records Traycer cloud holds (its host list, browser catalog,
// simulator catalog, task contexts, agent graph and the agent a reference names) are asked of the peer the
// requester names: the pool when its handshake lists the method, refused
// before anything leaves when it does not, a computer as before. The element
// edit behind the canvas stays a computer's.
import { afterEach, describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import { createRequestContextFixture } from "../../test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "../../host-transport/negotiated-manifest-registry";
import { HostRpcError } from "../../host-transport/host-messenger";
import { HostClient } from "../host-client";
import type { HostDirectoryEntry } from "../host-directory";
import {
  NO_SERVING_PEER_DECISION,
  createHostRpcTierPlan,
  decideHostStreamDispatch,
} from "../host-rpc-routing";
import { MockHostMessenger } from "../mock/mock-host-messenger";
import { localEntry, poolEntry } from "./routing-entry-fixtures";

const UNARY_TASK_RECORDS = [
  "browser.catalog.read",
  "epic.getTaskContexts",
  "epic.listTaskHosts",
  "simulator.catalog.read",
  "agent.resolveReference",
] as const;
type TaskRecordMethod = (typeof UNARY_TASK_RECORDS)[number];

afterEach(resetNegotiatedManifests);

/** A real client over a recording transport: the call reaches it only if routing sends it. */
function clientOverRecordingTransport(): {
  readonly spine: HostClient<HostRpcRegistry>;
  readonly hostsSentTo: () => string[];
} {
  const down = (method: string) => () => {
    throw new HostRpcError({
      code: "RPC_ERROR",
      message: "The host is a recording stand-in.",
      requestId: "req",
      method,
      fatalDetails: null,
    });
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req",
    handlers: {
      "browser.catalog.read": down("browser.catalog.read"),
      "epic.getTaskContexts": down("epic.getTaskContexts"),
      "epic.listTaskHosts": down("epic.listTaskHosts"),
      "simulator.catalog.read": down("simulator.catalog.read"),
      "agent.resolveReference": down("agent.resolveReference"),
      "epic.editArtboard": down("epic.editArtboard"),
    },
  });
  const directory = new Map<string, HostDirectoryEntry>(
    [localEntry, poolEntry].map((entry) => [entry.hostId, entry]),
  );
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => directory.get(hostId) ?? null,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => NO_SERVING_PEER_DECISION,
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    spine,
    hostsSentTo: () =>
      messenger.calls.map((call) => call.authority.endpoint.hostId),
  };
}

const REQUESTS: Record<TaskRecordMethod, unknown> = {
  "browser.catalog.read": { epicId: "epic-1" },
  "epic.getTaskContexts": { taskIds: ["task-1"] },
  "epic.listTaskHosts": { taskId: "task-1" },
  "simulator.catalog.read": { epicId: "epic-1" },
  "agent.resolveReference": { taskId: "task-1", text: "agent-1" },
};

async function call(
  spine: HostClient<HostRpcRegistry>,
  hostId: string,
  method: TaskRecordMethod,
): Promise<unknown> {
  const requester = spine.createRequesterForHostId(hostId);
  const settled = await requester
    .request(method, REQUESTS[method] as never)
    .then(
      () => null,
      (error: unknown) => error,
    );
  return settled;
}

describe("the task records Traycer cloud holds", () => {
  it.each(UNARY_TASK_RECORDS)(
    "sends %s to the pool when its handshake lists it",
    async (method) => {
      recordNegotiatedHostMethods(poolEntry.hostId, [method]);
      const { spine, hostsSentTo } = clientOverRecordingTransport();

      await call(spine, poolEntry.hostId, method);

      expect(hostsSentTo()).toEqual([poolEntry.hostId]);
    },
  );

  it.each(UNARY_TASK_RECORDS)(
    "refuses %s to a pool whose handshake lacks it, and sends nothing",
    async (method) => {
      recordNegotiatedHostMethods(poolEntry.hostId, ["host.status"]);
      const { spine, hostsSentTo } = clientOverRecordingTransport();

      const error = await call(spine, poolEntry.hostId, method);

      expect(error).toMatchObject({ code: "E_HOST_UNSUPPORTED" });
      expect(hostsSentTo()).toEqual([]);
    },
  );

  it.each(UNARY_TASK_RECORDS)(
    "sends %s to the computer that requests it",
    async (method) => {
      recordNegotiatedHostMethods(localEntry.hostId, [method]);
      const { spine, hostsSentTo } = clientOverRecordingTransport();

      await call(spine, localEntry.hostId, method);

      expect(hostsSentTo()).toEqual([localEntry.hostId]);
    },
  );

  it("refuses the canvas's element edit to a pool requester as needing a computer, and sends nothing", async () => {
    recordNegotiatedHostMethods(poolEntry.hostId, ["epic.editArtboard"]);
    const { spine, hostsSentTo } = clientOverRecordingTransport();

    const error = await spine
      .createRequesterForHostId(poolEntry.hostId)
      .request("epic.editArtboard", {} as never)
      .then(
        () => null,
        (rejected: unknown) => rejected,
      );

    expect(error).toMatchObject({ code: "E_COMPUTER_NEEDED" });
    expect(hostsSentTo()).toEqual([]);
  });
});

describe("the agent graph feed", () => {
  const METHOD = "host.communicationGraph.subscribe";

  it("opens on the pool when its handshake lists the feed", () => {
    expect(
      decideHostStreamDispatch(
        METHOD,
        poolEntry,
        new Set([METHOD]),
        createHostRpcTierPlan(poolEntry),
        null,
        NO_SERVING_PEER_DECISION,
      ),
    ).toEqual({ kind: "dispatch", entry: poolEntry });
  });

  it("is refused to a pool whose handshake lacks it", () => {
    expect(
      decideHostStreamDispatch(
        METHOD,
        poolEntry,
        new Set<string>(),
        createHostRpcTierPlan(poolEntry),
        null,
        NO_SERVING_PEER_DECISION,
      ),
    ).toMatchObject({ kind: "refuse", code: "E_HOST_UNSUPPORTED" });
  });

  it("opens on the computer that requests it", () => {
    expect(
      decideHostStreamDispatch(
        METHOD,
        localEntry,
        new Set([METHOD]),
        createHostRpcTierPlan(poolEntry),
        null,
        NO_SERVING_PEER_DECISION,
      ),
    ).toEqual({ kind: "dispatch", entry: localEntry });
  });
});
