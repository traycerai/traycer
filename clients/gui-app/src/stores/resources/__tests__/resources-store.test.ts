import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __setBrowserDocumentHiddenForTests,
  setDesktopWindowOnScreen,
} from "@/lib/dom/document-visibility";
import type {
  EpicResourceSnapshotWireV15,
  HostTreeResourceSnapshotWireV15,
  OtherResourceSnapshotWireV15,
  OwnerResourceSnapshotWireV15,
  ResourceProcessSnapshotWireV15,
  ResourceOwnerKindWire,
  RestrictedResourceSnapshotWireV15,
} from "@traycer/protocol/host/resources/subscribe";
import type {
  ResourcesProjectionPayload,
  ResourcesStreamCallbacks,
} from "@traycer-clients/shared/host-transport/resources-stream-client";
import {
  createResourcesStore,
  resourceOwnerKey,
  type AppResourceUsage,
  type ResourcesStreamClientFactory,
} from "@/stores/resources/resources-store";
import { resourcesRegistry } from "@/stores/resources/resources-registry";
import { RESOURCES_SUSPEND_GRACE_MS } from "@/stores/resources/resources-window-suspension";

function makeProcess(
  over: Partial<ResourceProcessSnapshotWireV15>,
): ResourceProcessSnapshotWireV15 {
  return {
    pid: 1,
    parentPid: null,
    rootPid: 1,
    name: "bash",
    command: "/bin/bash",
    cpuPercent: 10,
    rssBytes: 1_000,
    pssBytes: null,
    privateBytes: null,
    descriptor: null,
    ...over,
  };
}

function makeOwner(
  kind: ResourceOwnerKindWire,
  ownerId: string,
  over: Partial<OwnerResourceSnapshotWireV15>,
): OwnerResourceSnapshotWireV15 {
  return {
    owner: { kind, hostId: "host-1", epicId: "epic-1", ownerId },
    sampledAt: 1_000,
    rootPids: [1],
    harnessId: null,
    managedCommand: null,
    activeProcessName: "bash",
    processCount: 2,
    cpuPercent: 10,
    rssBytes: 1_000,
    pssBytes: null,
    privateBytes: null,
    processes: [makeProcess({})],
    ...over,
  };
}

function makeEpic(
  over: Partial<EpicResourceSnapshotWireV15>,
): EpicResourceSnapshotWireV15 {
  return {
    hostId: "host-1",
    epicId: "epic-1",
    sampledAt: 1_000,
    ownerCount: 1,
    processCount: 2,
    cpuPercent: 10,
    rssBytes: 1_000,
    pssBytes: null,
    privateBytes: null,
    ...over,
  };
}

function makeApp(over: Partial<AppResourceUsage>): AppResourceUsage {
  return {
    sampledAt: 1_000,
    hostTotalMemoryBytes: 16_000,
    hostCpuCount: 16,
    process: makeProcess({
      pid: 10,
      rootPid: 10,
      name: "traycer-host",
      command: "traycer-host",
      cpuPercent: 2,
      rssBytes: 500,
    }),
    processCount: 1,
    cpuPercent: 2,
    rssBytes: 500,
    pssBytes: null,
    privateBytes: null,
    ...over,
  };
}

function makeHostTree(
  over: Partial<HostTreeResourceSnapshotWireV15>,
): HostTreeResourceSnapshotWireV15 {
  return {
    sampledAt: 1_000,
    processCount: 4,
    cpuPercent: 25,
    rssBytes: 2_500,
    pssBytes: null,
    privateBytes: null,
    ...over,
  };
}

function makeOther(
  over: Partial<OtherResourceSnapshotWireV15>,
): OtherResourceSnapshotWireV15 {
  return {
    sampledAt: 1_000,
    rootPids: [20],
    processCount: 1,
    cpuPercent: 5,
    rssBytes: 400,
    pssBytes: null,
    privateBytes: null,
    processes: [makeProcess({ pid: 20, rootPid: 20 })],
    ...over,
  };
}

function makeRestricted(
  over: Partial<RestrictedResourceSnapshotWireV15>,
): RestrictedResourceSnapshotWireV15 {
  return {
    sampledAt: 1_000,
    processCount: 1,
    cpuPercent: 5,
    rssBytes: 400,
    pssBytes: null,
    privateBytes: null,
    ...over,
  };
}

function projection(
  over: Partial<ResourcesProjectionPayload>,
): ResourcesProjectionPayload {
  return {
    epicId: "epic-1",
    sampledAt: 1_000,
    app: null,
    owners: [],
    epic: null,
    epics: [],
    hostTree: undefined,
    other: undefined,
    restricted: undefined,
    ...over,
  };
}

interface FakeClient {
  readonly factory: ResourcesStreamClientFactory;
  callbacks(): ResourcesStreamCallbacks;
  isClosed(): boolean;
}

function makeFakeClient(): FakeClient {
  let captured: ResourcesStreamCallbacks | null = null;
  let closed = false;
  return {
    factory: (_scope, callbacks) => {
      captured = callbacks;
      return {
        close: () => {
          closed = true;
        },
        setDemand: () => undefined,
        refreshNames: () => undefined,
      };
    },
    callbacks: () => {
      if (captured === null) throw new Error("callbacks not wired");
      return captured;
    },
    isClosed: () => closed,
  };
}

interface ReopeningClient {
  readonly factory: ResourcesStreamClientFactory;
  readonly opened: {
    readonly callbacks: ResourcesStreamCallbacks;
    readonly demands: string[];
    closed: boolean;
  }[];
}

/**
 * A factory that records every client it opens. A client reports its own close
 * on the way out, as the stream does.
 */
function makeReopeningClient(): ReopeningClient {
  const opened: ReopeningClient["opened"] = [];
  const factory: ResourcesStreamClientFactory = (_scope, callbacks) => {
    const client = {
      callbacks,
      demands: [] as string[],
      closed: false,
    };
    opened.push(client);
    return {
      close: () => {
        client.closed = true;
        callbacks.onConnectionStatus("closed", null);
      },
      setDemand: (demand) => {
        client.demands.push(demand);
      },
      refreshNames: () => undefined,
    };
  };
  return { factory, opened };
}

function populated(): ResourcesProjectionPayload {
  return projection({
    app: makeApp({}),
    hostTree: makeHostTree({}),
    owners: [makeOwner("terminal", "s1", {})],
  });
}

describe("createResourcesStore suspend and resume", () => {
  function openPopulated() {
    const fake = makeReopeningClient();
    const handle = createResourcesStore({
      scope: { kind: "global" },
      streamClientFactory: fake.factory,
    });
    fake.opened[0].callbacks.onConnectionStatus("open", null);
    fake.opened[0].callbacks.onSnapshot(populated());
    return { fake, handle };
  }

  it("closes the client and keeps what it last showed, deaf to that client", () => {
    const { fake, handle } = openPopulated();
    const shown = handle.store.getState();

    handle.suspend();
    expect(fake.opened[0].closed).toBe(true);
    // The close it caused, then a late frame and a late status.
    fake.opened[0].callbacks.onUpdate(
      projection({ sampledAt: 2_000, owners: [] }),
    );
    fake.opened[0].callbacks.onConnectionStatus("closed", null);

    const state = handle.store.getState();
    expect(state.connectionStatus).toBe("open");
    expect(state.sampledAt).toBe(1_000);
    expect(state.owners).toBe(shown.owners);
    expect(state.owners.size).toBe(1);
    expect(state.app).toBe(shown.app);
    expect(state.hostTree).toBe(shown.hostTree);
    handle.dispose();
  });

  it("resumes on a new client with the remembered demand, whose snapshot replaces the kept one", () => {
    const { fake, handle } = openPopulated();
    handle.setDemand("interactive");
    handle.suspend();

    handle.resume();

    expect(fake.opened).toHaveLength(2);
    expect(fake.opened[1].demands).toEqual(["interactive"]);
    fake.opened[1].callbacks.onSnapshot(
      projection({ sampledAt: 3_000, owners: [] }),
    );
    // The first client stays ignored after the reopen.
    fake.opened[0].callbacks.onUpdate(populated());
    expect(handle.store.getState().sampledAt).toBe(3_000);
    expect(handle.store.getState().owners.size).toBe(0);
    handle.dispose();
  });

  it("opens nothing for a store disposed while suspended", () => {
    const { fake, handle } = openPopulated();
    handle.suspend();

    handle.dispose();
    handle.resume();

    expect(fake.opened).toHaveLength(1);
  });
});

describe("resourcesRegistry follows the window's resources suspension", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    resourcesRegistry.disposeAll();
    __setBrowserDocumentHiddenForTests(false);
    setDesktopWindowOnScreen(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function acquireEpic(epicId: string, clientToken: string) {
    const fake = makeReopeningClient();
    resourcesRegistry.acquire(epicId, clientToken, "host-a", () =>
      createResourcesStore({
        scope: { kind: "epic", epicId },
        streamClientFactory: fake.factory,
      }),
    );
    return fake;
  }

  function acquireGlobal(clientToken: string) {
    const fake = makeReopeningClient();
    resourcesRegistry.acquireGlobal(clientToken, "host-a", () =>
      createResourcesStore({
        scope: { kind: "global" },
        streamClientFactory: fake.factory,
      }),
    );
    return fake;
  }

  /** Per store, whether each client it opened is closed. */
  function clients(fakes: ReadonlyArray<ReopeningClient>) {
    return fakes.map((fake) => fake.opened.map((c) => c.closed));
  }

  function hidePastGrace(): void {
    __setBrowserDocumentHiddenForTests(true);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);
  }

  it.each([
    ["Page Visibility", __setBrowserDocumentHiddenForTests],
    [
      "the desktop shell",
      (hidden: boolean) => setDesktopWindowOnScreen(!hidden),
    ],
  ])(
    "suspends the global and every epic entry once %s has said hidden for the grace, and resumes them",
    (_input, setHidden) => {
      const fakes = [
        acquireGlobal("token"),
        acquireEpic("epic-1", "token"),
        acquireEpic("epic-2", "token"),
      ];

      setHidden(true);
      vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);
      expect(clients(fakes)).toEqual([[true], [true], [true]]);

      setHidden(false);
      expect(clients(fakes)).toEqual([
        [true, false],
        [true, false],
        [true, false],
      ]);
    },
  );

  it("leaves every stream as it was for a hide shorter than the grace", () => {
    const fakes = [acquireGlobal("token"), acquireEpic("epic-1", "token")];

    __setBrowserDocumentHiddenForTests(true);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS - 1);
    __setBrowserDocumentHiddenForTests(false);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);

    expect(clients(fakes)).toEqual([[false], [false]]);
  });

  it("opens no stream for a store acquired while suspended, until the window is seen", () => {
    acquireGlobal("token");
    hidePastGrace();

    const epic = acquireEpic("epic-1", "token");
    expect(epic.opened).toHaveLength(0);

    __setBrowserDocumentHiddenForTests(false);
    expect(clients([epic])).toEqual([[false]]);
  });

  it("rebuilds an entry for a new client without opening it while suspended", () => {
    acquireGlobal("token");
    acquireEpic("epic-1", "token");
    hidePastGrace();

    const rebuilt = [acquireGlobal("next"), acquireEpic("epic-1", "next")];
    expect(clients(rebuilt)).toEqual([[], []]);

    __setBrowserDocumentHiddenForTests(false);
    expect(clients(rebuilt)).toEqual([[false], [false]]);
  });

  it("states an interactive demand taken while suspended on the resumed stream", () => {
    const global = acquireGlobal("token");
    hidePastGrace();

    const release = resourcesRegistry.holdInteractiveGlobalDemand();
    __setBrowserDocumentHiddenForTests(false);

    expect(global.opened[1].demands).toEqual(["interactive"]);
    release();
  });

  it("leaves the resumed stream at background for a demand released while suspended", () => {
    const release = resourcesRegistry.holdInteractiveGlobalDemand();
    const global = acquireGlobal("token");
    expect(global.opened[0].demands).toEqual(["interactive"]);
    hidePastGrace();

    release();
    __setBrowserDocumentHiddenForTests(false);

    // A new client starts at background, so nothing is stated.
    expect(global.opened[1].demands).toEqual([]);
  });

  it("keeps the streams of a visible window that has no focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const global = acquireGlobal("token");

    window.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);

    expect(clients([global])).toEqual([[false]]);
  });

  it("follows the suspension again for the first entry after disposeAll", () => {
    acquireGlobal("token");
    resourcesRegistry.disposeAll();
    hidePastGrace();

    const next = acquireGlobal("token");
    expect(next.opened).toHaveLength(0);

    __setBrowserDocumentHiddenForTests(false);
    expect(clients([next])).toEqual([[false]]);
  });
});

describe("createResourcesStore", () => {
  it("populates owners + epic + sampledAt from the initial snapshot", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });

    fake.callbacks().onSnapshot(
      projection({
        sampledAt: 1_000,
        owners: [makeOwner("terminal", "s1", { cpuPercent: 12 })],
        epic: makeEpic({ cpuPercent: 12 }),
      }),
    );

    const state = handle.store.getState();
    expect(state.sampledAt).toBe(1_000);
    expect(
      state.owners.get(resourceOwnerKey("terminal", "s1", "host-1"))
        ?.cpuPercent,
    ).toBe(12);
    expect(
      state.owners.get(resourceOwnerKey("terminal", "s1", "host-1"))
        ?.processes[0].name,
    ).toBe("bash");
    expect(state.epic?.cpuPercent).toBe(12);
    handle.dispose();
  });

  it("treats a missing owner as absent (undefined), not zero", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });

    fake
      .callbacks()
      .onSnapshot(projection({ owners: [makeOwner("terminal", "s1", {})] }));
    // A later projection drops the owner entirely (no longer tracked).
    fake.callbacks().onUpdate(projection({ sampledAt: 2_000, owners: [] }));

    const state = handle.store.getState();
    expect(
      state.owners.get(resourceOwnerKey("terminal", "s1", "host-1")),
    ).toBeUndefined();
    expect(state.owners.size).toBe(0);
    handle.dispose();
  });

  it("includes host app usage in the epic aggregate totals", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });

    fake.callbacks().onSnapshot(
      projection({
        app: makeApp({ cpuPercent: 2, rssBytes: 500 }),
        owners: [
          makeOwner("terminal", "term-1", {
            rootPids: [101],
            processCount: 2,
            cpuPercent: 10,
            rssBytes: 100,
          }),
        ],
      }),
    );

    expect(handle.store.getState().app?.process?.name).toBe("traycer-host");
    handle.dispose();
  });

  it("keeps the app identity while the host's processor count is unchanged, and swaps it when the count moves", () => {
    // The processor count is the denominator of every CPU share, so a change
    // in it alone must reach subscribers even though every sampled figure is
    // the same.
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });

    fake.callbacks().onSnapshot(projection({ app: makeApp({}) }));
    const first = handle.store.getState().app;

    fake
      .callbacks()
      .onUpdate(
        projection({ sampledAt: 2_000, app: makeApp({ sampledAt: 2_000 }) }),
      );
    expect(handle.store.getState().app).toBe(first);

    fake.callbacks().onUpdate(
      projection({
        sampledAt: 3_000,
        app: makeApp({ sampledAt: 3_000, hostCpuCount: 8 }),
      }),
    );
    expect(handle.store.getState().app?.hostCpuCount).toBe(8);
    expect(handle.store.getState().app).not.toBe(first);
    handle.dispose();
  });

  it("replaces the epic aggregate on update", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });

    fake
      .callbacks()
      .onSnapshot(projection({ epic: makeEpic({ cpuPercent: 10 }) }));
    fake
      .callbacks()
      .onUpdate(
        projection({ sampledAt: 2_000, epic: makeEpic({ cpuPercent: 80 }) }),
      );

    expect(handle.store.getState().epic?.cpuPercent).toBe(80);
    handle.dispose();
  });

  it("merges 1.2 host-tree and Other snapshots without churning unchanged identities", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "global" },
      streamClientFactory: fake.factory,
    });
    const hostTree = makeHostTree({});
    const other = makeOther({});

    fake.callbacks().onSnapshot(projection({ hostTree, other }));
    expect(handle.store.getState().hostTree).toBe(hostTree);
    expect(handle.store.getState().other).toBe(other);

    fake.callbacks().onUpdate(
      projection({
        sampledAt: 2_000,
        hostTree: makeHostTree({ sampledAt: 2_000 }),
        other: makeOther({ sampledAt: 2_000 }),
      }),
    );
    expect(handle.store.getState().hostTree).toBe(hostTree);
    expect(handle.store.getState().other).toBe(other);

    fake.callbacks().onUpdate(
      projection({
        sampledAt: 3_000,
        hostTree: makeHostTree({ sampledAt: 3_000, cpuPercent: 30 }),
        other: makeOther({ sampledAt: 3_000, rssBytes: 500 }),
      }),
    );
    expect(handle.store.getState().hostTree?.cpuPercent).toBe(30);
    expect(handle.store.getState().other?.rssBytes).toBe(500);
    handle.dispose();
  });

  it("preserves restricted/owner/process identity across non-null pssBytes and privateBytes readings, and swaps it when they move", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });
    const key = resourceOwnerKey("terminal", "s1", "host-1");

    fake.callbacks().onSnapshot(
      projection({
        restricted: makeRestricted({ pssBytes: 5_000, privateBytes: 4_000 }),
        owners: [
          makeOwner("terminal", "s1", {
            pssBytes: 2_000,
            privateBytes: 1_500,
            processes: [makeProcess({ pssBytes: 200, privateBytes: 150 })],
          }),
        ],
      }),
    );
    const restricted1 = handle.store.getState().restricted;
    const owner1 = handle.store.getState().owners.get(key);
    const process1 = owner1?.processes[0];

    // Same tick, identical readings -> every reference is preserved.
    fake.callbacks().onUpdate(
      projection({
        sampledAt: 2_000,
        restricted: makeRestricted({ pssBytes: 5_000, privateBytes: 4_000 }),
        owners: [
          makeOwner("terminal", "s1", {
            sampledAt: 2_000,
            pssBytes: 2_000,
            privateBytes: 1_500,
            processes: [makeProcess({ pssBytes: 200, privateBytes: 150 })],
          }),
        ],
      }),
    );
    expect(handle.store.getState().restricted).toBe(restricted1);
    expect(handle.store.getState().owners.get(key)).toBe(owner1);
    expect(handle.store.getState().owners.get(key)?.processes[0]).toBe(
      process1,
    );

    // Restricted's pssBytes moves alone -> fresh reference, new value visible,
    // owner untouched.
    fake.callbacks().onUpdate(
      projection({
        sampledAt: 3_000,
        restricted: makeRestricted({ pssBytes: 6_000, privateBytes: 4_000 }),
        owners: [
          makeOwner("terminal", "s1", {
            sampledAt: 3_000,
            pssBytes: 2_000,
            privateBytes: 1_500,
            processes: [makeProcess({ pssBytes: 200, privateBytes: 150 })],
          }),
        ],
      }),
    );
    const restricted3 = handle.store.getState().restricted;
    expect(restricted3).not.toBe(restricted1);
    expect(restricted3?.pssBytes).toBe(6_000);
    expect(handle.store.getState().owners.get(key)).toBe(owner1);

    // Owner's privateBytes moves alone -> fresh owner reference, restricted
    // untouched.
    fake.callbacks().onUpdate(
      projection({
        sampledAt: 4_000,
        restricted: makeRestricted({ pssBytes: 6_000, privateBytes: 4_000 }),
        owners: [
          makeOwner("terminal", "s1", {
            sampledAt: 4_000,
            pssBytes: 2_000,
            privateBytes: 1_600,
            processes: [makeProcess({ pssBytes: 200, privateBytes: 150 })],
          }),
        ],
      }),
    );
    const owner4 = handle.store.getState().owners.get(key);
    expect(owner4).not.toBe(owner1);
    expect(owner4?.privateBytes).toBe(1_600);
    expect(handle.store.getState().restricted).toBe(restricted3);

    // Only the nested process's pssBytes moves -> owner reference swaps again.
    fake.callbacks().onUpdate(
      projection({
        sampledAt: 5_000,
        restricted: makeRestricted({ pssBytes: 6_000, privateBytes: 4_000 }),
        owners: [
          makeOwner("terminal", "s1", {
            sampledAt: 5_000,
            pssBytes: 2_000,
            privateBytes: 1_600,
            processes: [makeProcess({ pssBytes: 300, privateBytes: 150 })],
          }),
        ],
      }),
    );
    const owner5 = handle.store.getState().owners.get(key);
    expect(owner5).not.toBe(owner4);
    expect(owner5?.processes[0]?.pssBytes).toBe(300);
    handle.dispose();
  });

  it("preserves owner object identity when only sampledAt moves, and swaps it when metrics change", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });
    const key = resourceOwnerKey("terminal", "s1", "host-1");

    fake.callbacks().onSnapshot(
      projection({
        owners: [makeOwner("terminal", "s1", { cpuPercent: 10 })],
      }),
    );
    const first = handle.store.getState().owners.get(key);

    // New tick, same displayable metrics -> identity preserved (no chip churn).
    fake.callbacks().onUpdate(
      projection({
        sampledAt: 2_000,
        owners: [
          makeOwner("terminal", "s1", { cpuPercent: 10, sampledAt: 2_000 }),
        ],
      }),
    );
    expect(handle.store.getState().owners.get(key)).toBe(first);

    // Metrics moved -> fresh reference.
    fake.callbacks().onUpdate(
      projection({
        sampledAt: 3_000,
        owners: [
          makeOwner("terminal", "s1", { cpuPercent: 55, sampledAt: 3_000 }),
        ],
      }),
    );
    const third = handle.store.getState().owners.get(key);
    expect(third).not.toBe(first);
    expect(third?.cpuPercent).toBe(55);
    handle.dispose();
  });

  it("swaps owner identity when only a process descriptor changes", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });
    const key = resourceOwnerKey("terminal", "s1", "host-1");

    fake.callbacks().onSnapshot(
      projection({
        owners: [
          makeOwner("terminal", "s1", {
            processes: [makeProcess({ pid: 10, descriptor: null })],
          }),
        ],
      }),
    );
    const first = handle.store.getState().owners.get(key);

    fake.callbacks().onUpdate(
      projection({
        sampledAt: 2_000,
        owners: [
          makeOwner("terminal", "s1", {
            sampledAt: 2_000,
            processes: [
              makeProcess({
                pid: 10,
                descriptor: {
                  family: "chromium",
                  runtime: "sessions",
                  role: "browser",
                },
              }),
            ],
          }),
        ],
      }),
    );

    const updated = handle.store.getState().owners.get(key);
    expect(updated).not.toBe(first);
    expect(updated?.processes[0]?.descriptor).toEqual({
      family: "chromium",
      runtime: "sessions",
      role: "browser",
    });
    handle.dispose();
  });

  it("keeps same-id terminals on different hosts as distinct live owners", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });
    fake.callbacks().onSnapshot(
      projection({
        owners: [
          makeOwner("terminal", "shared", {
            owner: {
              kind: "terminal",
              hostId: "host-a",
              epicId: "epic-1",
              ownerId: "shared",
            },
            cpuPercent: 10,
          }),
          makeOwner("terminal", "shared", {
            owner: {
              kind: "terminal",
              hostId: "host-b",
              epicId: "epic-1",
              ownerId: "shared",
            },
            cpuPercent: 90,
          }),
        ],
      }),
    );
    const state = handle.store.getState();
    expect(
      state.owners.get(resourceOwnerKey("terminal", "shared", "host-a"))
        ?.cpuPercent,
    ).toBe(10);
    expect(
      state.owners.get(resourceOwnerKey("terminal", "shared", "host-b"))
        ?.cpuPercent,
    ).toBe(90);
    expect(state.owners.size).toBe(2);
    handle.dispose();
  });

  it("tracks connection status and closes the client on dispose", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "epic", epicId: "epic-1" },
      streamClientFactory: fake.factory,
    });

    expect(handle.store.getState().connectionStatus).toBe("connecting");
    fake.callbacks().onConnectionStatus("open", null);
    expect(handle.store.getState().connectionStatus).toBe("open");

    handle.dispose();
    expect(fake.isClosed()).toBe(true);
  });
});

describe("resourcesRegistry", () => {
  afterEach(() => {
    resourcesRegistry.disposeAll();
  });

  it("lease-counts a shared entry and disposes only when the last lease is released", () => {
    const fake = makeFakeClient();
    const token = { id: "token" };
    const acquire = () =>
      resourcesRegistry.acquire(token.id, token, "host-a", () =>
        createResourcesStore({
          scope: { kind: "epic", epicId: token.id },
          streamClientFactory: fake.factory,
        }),
      );

    const first = acquire();
    const second = acquire();
    expect(second).toBe(first);

    resourcesRegistry.release(token.id);
    expect(resourcesRegistry.get(token.id)).toBe(first);
    expect(fake.isClosed()).toBe(false);

    resourcesRegistry.release(token.id);
    expect(resourcesRegistry.get(token.id)).toBeNull();
    expect(fake.isClosed()).toBe(true);
  });

  it("rebuilds the store against a new client token (host swap)", () => {
    const first = makeFakeClient();
    const second = makeFakeClient();

    const handleA = resourcesRegistry.acquire(
      "epic-1",
      "token-a",
      "host-a",
      () =>
        createResourcesStore({
          scope: { kind: "epic", epicId: "epic-1" },
          streamClientFactory: first.factory,
        }),
    );
    const handleB = resourcesRegistry.acquire(
      "epic-1",
      "token-b",
      "host-a",
      () =>
        createResourcesStore({
          scope: { kind: "epic", epicId: "epic-1" },
          streamClientFactory: second.factory,
        }),
    );

    expect(handleB).not.toBe(handleA);
    expect(first.isClosed()).toBe(true);
    expect(resourcesRegistry.get("epic-1")).toBe(handleB);
  });

  // Summing entries opened against different machines produces totals no
  // computer ever had. An aggregate that cannot name ONE host is not merely
  // unattributed - it is not publishable, so the fallback yields nothing.
  it("publishes nothing when per-epic entries disagree about their host", () => {
    const first = makeFakeClient();
    const second = makeFakeClient();
    resourcesRegistry.acquire("epic-1", "token-a", "host-a", () =>
      createResourcesStore({
        scope: { kind: "epic", epicId: "epic-1" },
        streamClientFactory: first.factory,
      }),
    );
    resourcesRegistry.acquire("epic-2", "token-b", "host-b", () =>
      createResourcesStore({
        scope: { kind: "epic", epicId: "epic-2" },
        streamClientFactory: second.factory,
      }),
    );

    const projection = resourcesRegistry.getGlobalProjection();

    expect(projection.hostId).toBeNull();
    expect(projection.owners).toEqual([]);
    expect(projection.entries).toEqual([]);
    expect(projection.app).toBeNull();
  });

  it("aggregates live entries globally and charges the app snapshot only once", () => {
    const first = makeFakeClient();
    const second = makeFakeClient();
    resourcesRegistry.acquire("epic-1", "token-a", "host-a", () =>
      createResourcesStore({
        scope: { kind: "epic", epicId: "epic-1" },
        streamClientFactory: first.factory,
      }),
    );
    resourcesRegistry.acquire("epic-2", "token-b", "host-a", () =>
      createResourcesStore({
        scope: { kind: "epic", epicId: "epic-2" },
        streamClientFactory: second.factory,
      }),
    );

    first.callbacks().onSnapshot(
      projection({
        app: makeApp({ sampledAt: 1_000, cpuPercent: 5, rssBytes: 500 }),
        restricted: {
          sampledAt: 1_000,
          processCount: 1,
          cpuPercent: 3,
          rssBytes: 300,
          pssBytes: null,
          privateBytes: null,
        },
        owners: [
          makeOwner("terminal", "term-1", {
            cpuPercent: 10,
            rssBytes: 100,
          }),
        ],
      }),
    );
    second.callbacks().onSnapshot(
      projection({
        epicId: "epic-2",
        app: makeApp({ sampledAt: 2_000, cpuPercent: 7, rssBytes: 700 }),
        restricted: {
          sampledAt: 2_000,
          processCount: 1,
          cpuPercent: 10,
          rssBytes: 100,
          pssBytes: null,
          privateBytes: null,
        },
        owners: [
          makeOwner("chat", "chat-1", {
            cpuPercent: 3,
            rssBytes: 300,
          }),
        ],
      }),
    );

    const global = resourcesRegistry.getGlobalProjection();
    expect(global.entries).toHaveLength(2);
    // Only the latest app snapshot is exposed (charged once, not summed per epic).
    expect(global.app?.sampledAt).toBe(2_000);
    expect(global.owners).toHaveLength(2);
    expect(global.entries.every((entry) => entry.restricted !== null)).toBe(
      true,
    );
    // Each epic's value means "outside this epic" and overlaps the owners
    // already combined above, so no one epic-relative bucket is globally safe.
    expect(global.restricted).toBeNull();
  });
});

describe("global scope support", () => {
  afterEach(() => {
    resourcesRegistry.disposeAll();
  });

  it("starts unknown and records the verdict the stream publishes", () => {
    const fake = makeFakeClient();
    const handle = createResourcesStore({
      scope: { kind: "global" },
      streamClientFactory: fake.factory,
    });

    expect(handle.store.getState().scopeSupport).toBe("unknown");

    fake.callbacks().onScopeSupport("unsupported");
    expect(handle.store.getState().scopeSupport).toBe("unsupported");

    handle.dispose();
  });

  // A remote session that is already ready but does not advertise the method
  // rejects the subscribe synchronously, and `LogicalStream.onStatusChange`
  // REPLAYS that terminal close the moment a handler is installed — which the
  // typed wrapper does in its constructor. So the verdict lands while
  // `streamClientFactory` is still running. Nothing follows a terminal close to
  // republish it, so losing it here strands the surface forever.
  it("keeps a verdict published while the stream was still being constructed", () => {
    const handle = createResourcesStore({
      scope: { kind: "global" },
      streamClientFactory: (_scope, callbacks) => {
        callbacks.onScopeSupport("unsupported");
        callbacks.onConnectionStatus("closed", {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "INCOMPATIBLE",
            reason: "host does not advertise resources.subscribe",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        });
        return {
          close: () => undefined,
          setDemand: () => undefined,
          refreshNames: () => undefined,
        };
      },
    });

    expect(handle.store.getState().scopeSupport).toBe("unsupported");
    expect(handle.store.getState().connectionStatus).toBe("closed");

    handle.dispose();
  });

  it("reads unknown with no global entry to ask", () => {
    expect(resourcesRegistry.getGlobalScopeSupport("host-a")).toBe("unknown");
  });

  it("repeats the verdict for the host the stream was opened against", () => {
    const fake = makeFakeClient();
    resourcesRegistry.acquireGlobal("token-a", "host-a", () =>
      createResourcesStore({
        scope: { kind: "global" },
        streamClientFactory: fake.factory,
      }),
    );
    fake.callbacks().onScopeSupport("unsupported");

    expect(resourcesRegistry.getGlobalScopeSupport("host-a")).toBe(
      "unsupported",
    );
  });

  // The entry is a module singleton that outlives a swap, so the verdict it
  // holds routinely belongs to the machine we just STOPPED watching. Repeating
  // it for whoever asks would print "cannot report its processes" under the
  // name of a host that never said any such thing.
  it("refuses to repeat one host's verdict for another", () => {
    const fake = makeFakeClient();
    resourcesRegistry.acquireGlobal("token-a", "host-a", () =>
      createResourcesStore({
        scope: { kind: "global" },
        streamClientFactory: fake.factory,
      }),
    );
    fake.callbacks().onScopeSupport("unsupported");

    expect(resourcesRegistry.getGlobalScopeSupport("host-b")).toBe("unknown");
  });

  // Two unnamed things are not the same thing. An entry whose mount could not
  // name its host, asked about a scope that has not resolved one either, would
  // match on `null === null` and convict a machine neither side identified.
  // Following the ACTIVE host nothing on screen names a machine, so no
  // incompatible notice is shown — the surface just renders the projection. An
  // `@1.0` host's global entry outranks the per-epic fallback purely by
  // existing, so leaving it in place publishes emptiness from a stream that
  // will never carry anything, while the per-epic streams on the very same
  // transport hold that host's real numbers. That read as "Waiting for resource
  // data." forever.
  it("falls back to the per-epic entries when the global stream cannot serve the scope", () => {
    const globalFake = makeFakeClient();
    const epicFake = makeFakeClient();
    resourcesRegistry.acquireGlobal("token-global", "host-a", () =>
      createResourcesStore({
        scope: { kind: "global" },
        streamClientFactory: globalFake.factory,
      }),
    );
    resourcesRegistry.acquire("epic-1", "token-epic", "host-a", () =>
      createResourcesStore({
        scope: { kind: "epic", epicId: "epic-1" },
        streamClientFactory: epicFake.factory,
      }),
    );
    epicFake.callbacks().onSnapshot(
      projection({
        sampledAt: 1_000,
        owners: [makeOwner("terminal", "term-1", { cpuPercent: 11 })],
      }),
    );

    // While the global stream has not judged itself, it still owns the answer -
    // and it is empty, because an `@1.0` host answered about `__global__`.
    expect(resourcesRegistry.getGlobalProjection().owners).toHaveLength(0);

    globalFake.callbacks().onScopeSupport("unsupported");

    const projected = resourcesRegistry.getGlobalProjection();
    expect(projected.owners).toHaveLength(1);
    expect(projected.owners[0].cpuPercent).toBe(11);
    expect(projected.hostId).toBe("host-a");
  });

  it("does not match an unnamed entry to an unnamed claim", () => {
    const fake = makeFakeClient();
    resourcesRegistry.acquireGlobal("token-a", null, () =>
      createResourcesStore({
        scope: { kind: "global" },
        streamClientFactory: fake.factory,
      }),
    );
    fake.callbacks().onScopeSupport("unsupported");

    expect(resourcesRegistry.getGlobalScopeSupport(null)).toBe("unknown");
  });
});
