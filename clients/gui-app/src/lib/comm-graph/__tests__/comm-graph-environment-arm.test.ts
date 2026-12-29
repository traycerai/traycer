import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type {
  HostCommunicationGraphCloudFeedEvent,
  HostCommunicationGraphFeedPageResponseV10,
} from "@traycer/protocol/host/epic/communication-graph";
import { afterEach, expect, it, vi } from "vitest";
import { GraphTestCalls } from "./graph-test-signals";
import {
  pairCursor,
  pairEvent,
  pairPosition,
} from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import {
  PagedEnvironmentGraphArm,
  type PagedArmSnapshot,
} from "@/lib/comm-graph/comm-graph-environment-arm";
import { CommGraphCloudSubscriptionManager } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import type { StretchPosition } from "@/lib/comm-graph/held-stretch-reader";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const PAGE = "environment.communicationGraph.readPage";
const TAIL = "environment.communicationGraph.subscribe";
const HEAD = "ffffffff-ffff-7fff-bfff-ffffffffffff";
const EPIC = "task";
const ENVIRONMENT = "team";
const LIVE = { kind: "live" } as const;
const FIRST = { kind: "first" } as const;

function message(id: number) {
  return pairEvent({
    id,
    from: "sender",
    to: "receiver",
    messageText: `Message ${id}`,
    originRefId: `receipt-${id}`,
  });
}

function page(
  head: number,
  ...ids: number[]
): HostCommunicationGraphFeedPageResponseV10 {
  return {
    events: ids.map((id) => ({
      ...message(id),
      peerEnd: null,
    })),
    resumeCursor: { ingestVersion: head, eventId: HEAD },
    next: null,
    taskId: EPIC,
    chats: [],
  };
}

function openingAtFirst(): HostCommunicationGraphFeedPageResponseV10 {
  return {
    ...page(1000, ...Array.from({ length: 251 }, (_, index) => index + 1)),
    next: pairPosition(251),
  };
}

class Streams extends FakeStreamClient {
  readonly opened = new GraphTestCalls<string>();
  readOpen: (() => unknown) | null = null;

  override subscribeWithParamsProvider(
    method: string,
    params: (version: SchemaVersion | null) => unknown,
  ) {
    this.readOpen = () => params(null);
    const session = super.subscribeWithParamsProvider(method, params);
    this.opened.record(method);
    return session;
  }

  frame(input: {
    readonly headVersion: number;
    readonly generation: number;
    readonly events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
    readonly caughtUp: boolean;
  }): void {
    const cursor = input.events.at(-1);
    this.sessions.at(-1)?.emit(
      {
        kind: "events",
        hasBinaryPayload: false,
        epicId: EPIC,
        cursor:
          cursor === undefined
            ? null
            : { ingestVersion: cursor.ingestVersion, eventId: cursor.eventId },
        ...input,
      },
      null,
    );
  }
}

const arms: PagedEnvironmentGraphArm[] = [];
afterEach(() => {
  for (const arm of arms.splice(0)) arm.dispose();
});

function poolWire(handlers: MockHandlerMap<HostRpcRegistry>) {
  const pool = poolHostDirectoryEntry("wss://pool.invalid/rpc");
  if (pool === null) throw new Error("Missing test pool");
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "page",
    handlers,
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === pool.hostId ? pool : null),
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "viewer" }),
  );
  const request = vi.spyOn(client, "requestForWithOptions");
  const streams = new Streams(true);
  return { client: client.createRequester(pool), messenger, request, streams };
}

function open(
  handlers: MockHandlerMap<HostRpcRegistry>,
  position: StretchPosition,
) {
  const { client, messenger, request, streams } = poolWire(handlers);
  const listeners = new Set<(snapshot: PagedArmSnapshot) => void>();
  const snapshots: PagedArmSnapshot[] = [];
  const onRows = vi.fn<(rows: ReadonlyArray<StretchRow> | null) => void>();
  const arm = new PagedEnvironmentGraphArm(
    {
      client,
      streams,
      epicId: EPIC,
      environmentId: ENVIRONMENT,
      poolHostId: POOL_HOST_ID,
      isKnownChat: () => true,
      onRows,
    },
    position,
    () => {
      const snapshot = arm.getSnapshot();
      snapshots.push(snapshot);
      for (const listener of listeners) listener(snapshot);
    },
  );
  arms.push(arm);
  return {
    arm,
    client,
    messenger,
    streams,
    onRows,
    snapshots,
    request,
    observe(listener: (snapshot: PagedArmSnapshot) => void): void {
      listeners.add(listener);
    },
    when(
      wanted: (snapshot: PagedArmSnapshot) => boolean,
    ): Promise<PagedArmSnapshot> {
      const state = arm.getSnapshot();
      if (wanted(state)) return Promise.resolve(state);
      return new Promise((resolve) => {
        const listener = (snapshot: PagedArmSnapshot): void => {
          if (!wanted(snapshot)) return;
          listeners.delete(listener);
          resolve(snapshot);
        };
        listeners.add(listener);
      });
    },
  };
}

it("opens only after the newest page and resumes from its exact applied pair", async () => {
  const head =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const view = open({ [PAGE]: () => head.promise }, LIVE);
  expect(view.streams.subscribes).toEqual([]);
  head.resolve(page(7, 7));
  const shown = await view.when((snapshot) => snapshot.state === "ready");
  expect(
    view.messenger.calls.map(({ method, params }) => ({ method, params })),
  ).toEqual([
    {
      method: PAGE,
      params: {
        epicId: EPIC,
        environmentId: ENVIRONMENT,
        direction: "before",
        cursor: null,
        includeCursor: false,
        maxRows: 500,
        maxBytes: 524_288,
      },
    },
  ]);
  expect(view.streams.subscribes).toEqual([
    {
      method: TAIL,
      params: {
        epicId: EPIC,
        environmentId: ENVIRONMENT,
        sinceCursor: { ingestVersion: 7, eventId: HEAD },
      },
    },
  ]);
  view.streams.frame({
    headVersion: 8,
    generation: 0,
    events: [message(8)],
    caughtUp: false,
  });
  view.streams.sessions[0].emitStatus("reconnecting");
  expect(view.streams.readOpen?.()).toMatchObject({
    sinceCursor: pairCursor(8),
  });
  view.streams.sessions[0].emitStatus("open");
  view.streams.frame({
    headVersion: 8,
    generation: 0,
    events: [{ ...message(9), ingestVersion: 8 }],
    caughtUp: true,
  });

  const state = view.arm.getSnapshot();
  expect(state.lifetime).toBe(shown.lifetime);
  expect(state.window?.stretch.rows.map((row) => row.id)).toEqual([7, 8, 9]);
  expect(
    view.onRows.mock.calls.map(([rows]) => rows?.map((row) => row.id)),
  ).toEqual([[8], [9]]);
  expect(view.arm.appliedThrough).toEqual({ ingestVersion: 8, eventId: HEAD });
  expect(view.streams.readOpen?.()).toMatchObject({
    sinceCursor: { ingestVersion: 8, eventId: pairCursor(9).eventId },
  });
});

it("cancels the other half of a failed opening before it can establish a lifetime", async () => {
  const before =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const after =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const pages = new GraphTestCalls<"before" | "after">();
  const view = open(
    {
      [PAGE]: ({ direction }) => {
        pages.record(direction);
        return direction === "before" ? before.promise : after.promise;
      },
    },
    { kind: "at", place: pairPosition(10) },
  );
  await pages.whenCount(2, "both directions of the first team page");
  expect(view.messenger.calls).toHaveLength(2);
  const pending = view.messenger.calls.find(
    ({ params }) =>
      typeof params === "object" &&
      params !== null &&
      "direction" in params &&
      params.direction === "after",
  );
  before.reject(new Error("Team opening unavailable"));
  await view.when(({ state }) => state === "failed");
  expect(pending?.authority.abortSignal?.aborted).toBe(true);
  after.resolve(page(20, 20));
  await after.promise;
  expect(view.arm.getSnapshot()).toMatchObject({
    window: null,
    lifetime: null,
  });
  expect(view.streams.sessions).toHaveLength(0);
  view.arm.retry();
  await pages.whenCount(4, "both directions of the retried team page");
  expect(view.messenger.calls).toHaveLength(4);
});

it("retains the ready window after a failed seek and retries that arm", async () => {
  const needed =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const read = vi
    .fn<
      () =>
        | HostCommunicationGraphFeedPageResponseV10
        | Promise<HostCommunicationGraphFeedPageResponseV10>
    >()
    .mockImplementationOnce(openingAtFirst)
    .mockImplementationOnce(() => needed.promise);
  const view = open({ [PAGE]: read }, FIRST);
  const shown = await view.when((snapshot) => snapshot.state === "ready");
  view.arm.ask(LIVE, null);
  needed.reject(new Error("Pool timeout"));
  const failed = await view.when((snapshot) => snapshot.state === "failed");
  expect(failed.window).toBe(shown.window);
  expect(failed.lifetime).toBe(shown.lifetime);

  read.mockReturnValueOnce(page(1000, 1000));
  view.arm.retry();
  await view.streams.opened.whenCount(
    2,
    "the team tail to reopen after retrying the seek",
  );
  expect(view.streams.sessions).toHaveLength(2);
  expect(view.arm.getSnapshot()).toMatchObject({
    state: "loading",
    window: shown.window,
  });
  view.streams.frame({
    headVersion: 1000,
    generation: 0,
    events: [],
    caughtUp: true,
  });
  const ready = await view.when((snapshot) => snapshot.state === "ready");
  expect(ready.window?.position).toBe(LIVE);
  expect(ready.window?.stretch.rows.map((row) => row.id)).toEqual([1000]);
  expect(ready.lifetime).toBe(shown.lifetime);
});

it.each([false, true])(
  "waits for a catch-up after retrying a terminal tail failure, previously caught up: %s",
  async (initiallyCaughtUp) => {
    const view = open({ [PAGE]: () => page(10, 10) }, LIVE);
    await view.when((snapshot) => snapshot.state === "ready");
    if (initiallyCaughtUp) {
      view.streams.frame({
        headVersion: 10,
        generation: 0,
        events: [],
        caughtUp: true,
      });
    }
    view.streams.sessions[0].emitFatalWithCode(
      "CLIENT_CLOSED",
      "Pool stream stopped",
    );
    await view.when((snapshot) => snapshot.state === "failed");
    view.arm.retry();
    expect(view.arm.getSnapshot().state).toBe("loading");
    view.streams.frame({
      headVersion: 11,
      generation: 0,
      events: [message(11)],
      caughtUp: true,
    });
    expect(
      view.arm.getSnapshot().window?.stretch.rows.map(({ id }) => id),
    ).toEqual([10, 11]);
  },
);

it("opens a new page for a refused arm on a replacement pool client", async () => {
  const view = open({ [PAGE]: () => page(1, 1) }, LIVE);
  await view.when((snapshot) => snapshot.state === "ready");
  view.streams.sessions[0].emitFatalWithCode("FORBIDDEN", "Not attached");
  expect(view.arm.getSnapshot().state).toBe("withdrawn");
  const streams = new Streams(true);
  view.arm.bind({ client: view.client, streams });
  expect(view.arm.getSnapshot().state).toBe("loading");
  await view.when((snapshot) => snapshot.state === "ready");
  expect(view.request).toHaveBeenCalledTimes(2);
  expect(streams.readOpen?.()).toMatchObject({
    sinceCursor: { ingestVersion: 1, eventId: HEAD },
  });
});

it("publishes the recovered stretch after an overflow restarts a failed page", async () => {
  const view = open(
    {
      [PAGE]: vi
        .fn(() => page(4001, 4001))
        .mockImplementationOnce(openingAtFirst)
        .mockImplementationOnce(() => {
          throw new Error("Page timed out");
        }),
    },
    FIRST,
  );
  await view.when((snapshot) => snapshot.state === "ready");
  view.arm.ask(LIVE, null);
  await view.when((snapshot) => snapshot.state === "failed");

  for (let first = 1001; first <= 4001; first += 1000) {
    const count = Math.min(1000, 4002 - first);
    view.streams.frame({
      headVersion: 4001,
      generation: 0,
      events: Array.from({ length: count }, (_, at) => message(first + at)),
      caughtUp: first === 4001,
    });
  }

  await view.streams.opened.whenCount(
    2,
    "the team tail to reopen after overflow",
  );
  expect(view.streams.subscribes).toHaveLength(2);
  expect(view.arm.getSnapshot().state).toBe("loading");
  view.streams.frame({
    headVersion: 4001,
    generation: 0,
    events: [],
    caughtUp: true,
  });
  const recovered = view.arm.getSnapshot();
  expect(recovered.state).toBe("ready");
  expect(recovered.window?.position).toBe(LIVE);
  expect(recovered.window?.stretch.rows.map((row) => row.id)).toEqual([4001]);
});

it("clears the old feed before starting over on a lower head", async () => {
  const newPage =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const read = vi
    .fn<
      () =>
        | HostCommunicationGraphFeedPageResponseV10
        | Promise<HostCommunicationGraphFeedPageResponseV10>
    >()
    .mockReturnValueOnce(page(10, 10))
    .mockImplementationOnce(() => newPage.promise);
  const view = open({ [PAGE]: read }, LIVE);
  const shown = await view.when((snapshot) => snapshot.state === "ready");
  view.streams.frame({
    headVersion: 3,
    generation: 0,
    events: [],
    caughtUp: true,
  });
  expect(view.arm.getSnapshot()).toMatchObject({
    state: "loading",
    window: null,
    lifetime: null,
  });
  expect(view.snapshots.at(-1)).toBe(view.arm.getSnapshot());
  expect(view.streams.sessions[0].closed).toBe(true);
  newPage.resolve(page(3, 3));
  const rebased = await view.when((snapshot) => snapshot.state === "ready");
  expect(rebased.lifetime).not.toBe(shown.lifetime);
  expect(rebased.window?.stretch.rows.map((row) => row.id)).toEqual([3]);
  expect(view.streams.readOpen?.()).toMatchObject({
    sinceCursor: { ingestVersion: 3, eventId: HEAD },
  });
});

it.each(["change", "rows"])(
  "does not read again when the last claim is released by %s during a reset",
  async (callback) => {
    const view = open({ [PAGE]: () => page(10, 10) }, LIVE);
    await view.when((snapshot) => snapshot.state === "ready");
    if (callback === "change") {
      view.observe(({ lifetime }) => {
        if (lifetime === null) view.arm.dispose();
      });
    } else {
      view.onRows.mockImplementation((rows) => {
        if (rows === null) view.arm.dispose();
      });
    }
    view.streams.frame({
      headVersion: 3,
      generation: 0,
      events: [],
      caughtUp: true,
    });

    expect(view.request).toHaveBeenCalledTimes(1);
    expect(view.streams.sessions[0].closed).toBe(true);
  },
);

it("leaves a refused first arm out and rereads it after attachment", async () => {
  const read = vi
    .fn(() => page(0))
    .mockImplementationOnce(() => {
      throw new HostRpcError({
        code: "FORBIDDEN",
        message: "The task does not belong to this team",
        requestId: "page",
        method: PAGE,
        fatalDetails: null,
      });
    });
  const view = open({ [PAGE]: read }, LIVE);
  const refused = await view.when((snapshot) => snapshot.state === "withdrawn");
  expect(refused.window).toBeNull();
  expect(view.streams.subscribes).toEqual([]);
  view.arm.reattach();
  await view.when((snapshot) => snapshot.state === "ready");
  expect(view.streams.readOpen?.()).toMatchObject({
    sinceCursor: { ingestVersion: 0, eventId: HEAD },
  });
});

it("opens a fresh page on attachment before a late refusal from the old arm", async () => {
  const read = vi.fn(() => page(2, 2)).mockReturnValueOnce(page(1, 1));
  const view = open({ [PAGE]: read }, LIVE);
  const old = await view.when((snapshot) => snapshot.state === "ready");
  const oldTail = view.streams.sessions[0];

  view.arm.reattach();
  expect(view.arm.getSnapshot().window).toBeNull();
  oldTail.emitFatalWithCode("FORBIDDEN", "Previous task attachment");
  const fresh = await view.when((snapshot) => snapshot.state === "ready");

  expect(fresh.lifetime).not.toBe(old.lifetime);
  expect(fresh.window?.stretch.rows.map((row) => row.id)).toEqual([2]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(view.streams.readOpen?.()).toMatchObject({
    sinceCursor: { ingestVersion: 2, eventId: HEAD },
  });
});

it("keeps rows across generations and withdraws them when membership ends", async () => {
  const view = open({ [PAGE]: () => page(1, 1) }, LIVE);
  const shown = await view.when((snapshot) => snapshot.state === "ready");
  view.streams.frame({
    headVersion: 1,
    generation: 1,
    events: [],
    caughtUp: true,
  });
  expect(view.arm.getSnapshot().window).toBe(shown.window);

  const closing = view.snapshots.length;
  view.streams.sessions[0].emitFatalWithCode(
    "TEAM_MEMBER_REMOVED",
    "Left the team",
  );
  expect(view.snapshots.slice(closing)).toMatchObject([
    { state: "withdrawn", window: null, lifetime: null },
  ]);
  expect(view.streams.sessions[0].closed).toBe(true);
  expect(view.onRows).toHaveBeenCalledWith(null);
});

it("withdraws the arm when a speculative page is refused after the picture is ready", async () => {
  const extra =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const view = open(
    {
      [PAGE]: ({ cursor }) =>
        cursor === null ? openingAtFirst() : extra.promise,
    },
    FIRST,
  );
  const shown = await view.when((snapshot) => snapshot.state === "ready");
  view.arm.ask(FIRST, "newer");
  expect(view.arm.getSnapshot().window).toBe(shown.window);
  extra.reject(
    new HostRpcError({
      code: "FORBIDDEN",
      message: "The task was detached",
      requestId: "page",
      method: PAGE,
      fatalDetails: null,
    }),
  );
  const withdrawn = await view.when(
    (snapshot) => snapshot.state === "withdrawn",
  );
  expect(withdrawn.window).toBeNull();
  expect(view.streams.sessions[0].closed).toBe(true);
});

it("closes the tail and ignores an outstanding seek when released", async () => {
  const asked = Promise.withResolvers<void>();
  const pending =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const view = open(
    {
      [PAGE]: ({ direction }) => {
        if (direction === "after") return openingAtFirst();
        asked.resolve();
        return pending.promise;
      },
    },
    FIRST,
  );
  await view.when((snapshot) => snapshot.state === "ready");
  view.arm.ask(LIVE, null);
  await asked.promise;
  const signal = view.messenger.calls.at(-1)?.authority.abortSignal;
  expect(signal?.aborted).toBe(false);
  view.arm.dispose();
  expect(signal?.aborted).toBe(true);
  expect(view.streams.sessions[0].closed).toBe(true);
  pending.resolve(page(1000, 1000));
  await pending.promise;
  expect(view.arm.getSnapshot().window).toBeNull();
  expect(view.streams.subscribes).toHaveLength(1);
});

it("keeps the last combined picture until a new arm can prove Home", async () => {
  const second =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const third =
    Promise.withResolvers<HostCommunicationGraphFeedPageResponseV10>();
  const { client, streams } = poolWire({
    [PAGE]: ({ environmentId }) => {
      if (environmentId === "one") return page(30, 10, 30);
      return environmentId === "two" ? second.promise : third.promise;
    },
  });
  const manager = new CommGraphCloudSubscriptionManager(
    EPIC,
    {
      open: () => {
        throw new Error("No person feed");
      },
      read: () => Promise.reject(new Error("No person feed")),
      isKnownChat: () => true,
    },
    () => undefined,
    0,
  );
  const claim = {};
  const watched: Array<number | null> = [];
  manager.watchRows((rows) =>
    watched.push(...(rows?.map((row) => row.id) ?? [null])),
  );
  function discover(environmentIds: ReadonlyArray<string>): void {
    manager.setCompositionSources(claim, {
      authorized: true,
      allowedEnvironmentIds: environmentIds,
      unavailable: true,
      armsPending: false,
      armsDiscoveryFailed: false,
      directory: {
        client,
        streams,
        environmentIds,
        poolHostId: POOL_HOST_ID,
        viewerId: "viewer",
      },
    });
  }
  function nextReady(): Promise<void> {
    return new Promise((resolve) => {
      const stop = manager.subscribe(() => {
        if (manager.getComposedGraph().state !== "ready") return;
        stop();
        resolve();
      });
    });
  }
  try {
    const first = nextReady();
    discover(["one"]);
    await first;
    const shown = manager.getComposedGraph().picture;
    expect(shown?.range.rows.map((row) => row.id)).toEqual([10, 30]);
    expect(shown?.position).toBeNull();

    discover(["one", "two"]);
    manager.seek(COMM_GRAPH_FIRST_POSITION, "newer");
    expect(manager.getComposedGraph()).toMatchObject({
      state: "loading",
      picture: shown,
    });
    streams.frame({
      headVersion: 31,
      events: [message(31)],
      caughtUp: true,
      generation: 0,
    });
    expect(watched).toEqual([31]);
    expect(manager.getComposedGraph().picture).toBe(shown);

    const settled = nextReady();
    second.resolve(page(20, 5, 20));
    await settled;
    expect(manager.getComposedGraph().picture).toMatchObject({
      position: { id: 5 },
      range: {
        rows: [{ id: 5 }, { id: 10 }, { id: 20 }, { id: 30 }, { id: 31 }],
      },
    });
    expect(streams.subscribes).toHaveLength(2);

    discover(["one", "two", "three"]);
    streams.sessions[1].emitFatalWithCode(
      "TEAM_MEMBER_REMOVED",
      "Left the team",
    );
    expect(manager.getComposedGraph().state).toBe("loading");
    const withdrawn = manager.getComposedGraph().picture;
    expect(withdrawn?.position).toMatchObject({ id: 5 });
    expect(withdrawn?.range.rows.map((row) => row.id)).toEqual([10, 30, 31]);
  } finally {
    manager.dispose();
  }
});
