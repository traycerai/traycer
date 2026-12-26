import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  FleetRefreshOutcome,
  LocalHostSnapshot,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  RemoteHostFetcher,
  RemoteHostFetchOutcome,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  HostDirectoryService,
  type HostDirectoryServiceOptions,
} from "@/lib/host/host-directory-service";
import { lastLocalHostIdKey } from "@/lib/persist";
import {
  setSettingsHostSelection,
  settingsHostSelection,
} from "@/stores/settings/__tests__/settings-host-scope-test-support";

/**
 * Mirrors `host-directory-service.test.ts`'s own `LAST_LOCAL_HOST_ID_STORAGE_KEY`
 * — the persisted key `HostDirectoryService` reads at construction
 * (`loadPersistedLocalHostId`) and writes through `adoptLocalHostId`.
 */
const LAST_LOCAL_HOST_ID_STORAGE_KEY = lastLocalHostIdKey();

/**
 * The registry's twin of "this machine" — a `kind: "remote"` row whose
 * `hostId` matches the id persisted on disk from an earlier, `hasLocalHost:
 * true` launch of this same machine. Used to prove a `hasLocalHost: false`
 * shell (mobile, or a desktop launched in the `none` lifecycle mode) never
 * treats a leftover persisted id as "mine" and rewrites this row into the
 * non-dialable local placeholder `bootingLocalEntry` produces.
 */
const PERSISTED_LOCAL_HOST_ID = "leftover-local-host-id";
const registryTwinOfPersistedId: HostDirectoryEntry = {
  hostId: PERSISTED_LOCAL_HOST_ID,
  label: "Leftover Local Host (registry copy)",
  kind: "remote",
  websocketUrl: "wss://relay.traycer.invalid/attach",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

const localSnapshot: LocalHostSnapshot = {
  hostId: "fresh-local-host-id",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "1.2.3",
  pid: 4242,
  systemHostName: "hardiks-macbook",
  displayName: "hardiks-macbook",
  availability: "available",
};

function makeHost(
  hasLocalHost: boolean,
  localHost: LocalHostSnapshot | null,
): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost,
    traycerCli: undefined,
  });
}

const directories: HostDirectoryService[] = [];

function makeDirectory(
  options: Omit<HostDirectoryServiceOptions, "onRegistryPollTick"> &
    Partial<Pick<HostDirectoryServiceOptions, "onRegistryPollTick">>,
): HostDirectoryService {
  const directory = new HostDirectoryService({
    onRegistryPollTick: null,
    ...options,
  });
  directories.push(directory);
  return directory;
}

beforeEach(() => {
  window.localStorage.removeItem(LAST_LOCAL_HOST_ID_STORAGE_KEY);
});

afterEach(() => {
  for (const directory of directories.splice(0)) {
    directory.dispose();
  }
  window.localStorage.removeItem(LAST_LOCAL_HOST_ID_STORAGE_KEY);
  useSettingsHostScopeStore.getState().reset();
  vi.useRealTimers();
});

describe("HostDirectoryService with hasLocalHost: false and a persisted local host id", () => {
  it("never calls the local-host id seeder", async () => {
    window.localStorage.setItem(
      LAST_LOCAL_HOST_ID_STORAGE_KEY,
      PERSISTED_LOCAL_HOST_ID,
    );
    const host = makeHost(false, null);
    const seeder = vi.fn(() => Promise.resolve(PERSISTED_LOCAL_HOST_ID));
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: seeder,
      remoteFetcher: null,
    });

    await directory.start();

    expect(seeder).not.toHaveBeenCalled();
    expect(directory.getLocalHostId()).toBeNull();
  });

  // No standalone "getLocalEntry() returns null" test: `makeHost(false,
  // null)` never delivers a snapshot, and `localEntry` starts life `null` and
  // is only ever assigned inside the snapshot handler
  // (`host-directory-service.ts:424`), so that check would hold trivially
  // even with every `hasLocalHost` gate reverted. The test below is the real
  // proof — it pushes a snapshot that WOULD populate `localEntry` and asserts
  // the gate still yields null; reverting `host-directory-service.ts:424` to
  // an unconditional `toLocalEntry(snapshot)` turns it red.

  it("publishes the registry's twin of the persisted id under its REGISTRY (remote) kind, not rewritten into a booting-local placeholder", async () => {
    window.localStorage.setItem(
      LAST_LOCAL_HOST_ID_STORAGE_KEY,
      PERSISTED_LOCAL_HOST_ID,
    );
    const host = makeHost(false, null);
    const remoteFetcher: RemoteHostFetcher = () =>
      Promise.resolve({
        kind: "hosts",
        entries: [registryTwinOfPersistedId],
      });
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher,
    });

    await directory.start();

    const published = directory.findById(PERSISTED_LOCAL_HOST_ID);
    expect(published).not.toBeNull();
    // Unchanged shape: still the registry's own remote-kind row, with its
    // dialable websocket URL - never `bootingLocalEntry`'s `kind: "local"`,
    // `websocketUrl: null` placeholder.
    expect(published?.kind).toBe("remote");
    expect(published?.websocketUrl).toBe(
      registryTwinOfPersistedId.websocketUrl,
    );
    expect(published).toEqual(registryTwinOfPersistedId);
  });

  it("a non-null onLocalHostChange snapshot creates no local entry and adopts nothing", async () => {
    window.localStorage.setItem(
      LAST_LOCAL_HOST_ID_STORAGE_KEY,
      PERSISTED_LOCAL_HOST_ID,
    );
    const host = makeHost(false, null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();

    const changes: Array<{ count: number; hasLocal: boolean }> = [];
    directory.onChange((entries, local) => {
      changes.push({ count: entries.length, hasLocal: local !== null });
    });

    // Simulates the shell delivering a live local snapshot anyway (a stray
    // event, or a bridge that fires regardless of `hasLocalHost`). A
    // `hasLocalHost: false` shell must ignore it entirely: no directory row
    // for it, and no adoption of its id as "this machine's".
    host.setLocalHost(localSnapshot);

    expect(directory.getLocalEntry()).toBeNull();
    expect(directory.getLocalHostId()).toBeNull();
    expect(directory.findById(localSnapshot.hostId)).toBeNull();
    // The handler still fires unconditionally (it always calls `emit()`),
    // but `hasLocalHost` gates both the entry projection and the id
    // adoption, so the fanned-out snapshot carries no local entry and no
    // rows moved.
    expect(changes).toEqual([{ count: 0, hasLocal: false }]);
  });

  it("does not migrate the Settings host-scope store", async () => {
    window.localStorage.setItem(
      LAST_LOCAL_HOST_ID_STORAGE_KEY,
      PERSISTED_LOCAL_HOST_ID,
    );
    // Primed as though a PREVIOUS (hasLocalHost: true) launch of this machine
    // had scoped Settings to the persisted id - the holder `adoptLocalHostId`
    // migrates when a re-enrollment fires.
    setSettingsHostSelection(PERSISTED_LOCAL_HOST_ID);
    const host = makeHost(false, null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });

    await directory.start();
    host.setLocalHost(localSnapshot);

    expect(settingsHostSelection()?.hostId ?? null).toBe(
      PERSISTED_LOCAL_HOST_ID,
    );
  });
});

/**
 * Emit-count parity: `hasLocalHost` changes the PAYLOAD a snapshot event
 * fans out (whether it carries a local entry), never the number of `emit()`
 * calls it triggers. The mechanism: `onLocalHostChange`'s callback inside
 * `HostDirectoryService.startSeeded` calls `this.emit()` unconditionally on
 * every snapshot, whatever `hasLocalHost` says; `adoptLocalHostId` (the id
 * seeder's resolution path) never emits at all. So a `hasLocalHost: false`
 * shell fires exactly once per snapshot too - it just reports zero entries
 * and no local host, not zero emits.
 */
async function emitsForOneSnapshot(
  hasLocalHost: boolean,
): Promise<Array<{ count: number; hasLocal: boolean }>> {
  const host = makeHost(hasLocalHost, null);
  const directory = makeDirectory({
    authContextId: null,
    credentialGeneration: null,
    runnerHost: host,
    localHostIdSeeder: null,
    remoteFetcher: null,
  });
  await directory.start();

  const records: Array<{ count: number; hasLocal: boolean }> = [];
  directory.onChange((entries, local) => {
    records.push({ count: entries.length, hasLocal: local !== null });
  });

  host.setLocalHost(localSnapshot);

  return records;
}

describe("HostDirectoryService - emit-count parity across hasLocalHost", () => {
  it("hasLocalHost: false fires one emit, reporting zero entries and no local host", async () => {
    const records = await emitsForOneSnapshot(false);
    expect(records).toEqual([{ count: 0, hasLocal: false }]);
  });

  it("hasLocalHost: true fires one emit, reporting the local entry", async () => {
    const records = await emitsForOneSnapshot(true);
    expect(records).toEqual([{ count: 1, hasLocal: true }]);
  });
});

/**
 * The control arm: identical persisted-id setup, but `hasLocalHost: true` -
 * today's existing behavior must be unchanged. Paired with the suite above so
 * a regression in either direction (the `false` arm wrongly adopting, or this
 * `true` arm silently losing its seeding/adoption/migration) is caught.
 */
describe("HostDirectoryService with hasLocalHost: true and a persisted local host id (control)", () => {
  it("calls the local-host id seeder", async () => {
    window.localStorage.setItem(
      LAST_LOCAL_HOST_ID_STORAGE_KEY,
      PERSISTED_LOCAL_HOST_ID,
    );
    const host = makeHost(true, null);
    const seeder = vi.fn(() => Promise.resolve(PERSISTED_LOCAL_HOST_ID));
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: seeder,
      remoteFetcher: null,
    });

    await directory.start();

    expect(seeder).toHaveBeenCalled();
    expect(directory.getLocalHostId()).toBe(PERSISTED_LOCAL_HOST_ID);
  });

  it("creates a local entry from a live snapshot", async () => {
    const host = makeHost(true, localSnapshot);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });

    await directory.start();

    expect(directory.getLocalEntry()?.hostId).toBe(localSnapshot.hostId);
    expect(directory.getLocalEntry()?.kind).toBe("local");
  });

  it("migrates the Settings host-scope store on re-enrollment", async () => {
    window.localStorage.setItem(
      LAST_LOCAL_HOST_ID_STORAGE_KEY,
      PERSISTED_LOCAL_HOST_ID,
    );
    setSettingsHostSelection(PERSISTED_LOCAL_HOST_ID);
    const host = makeHost(true, null);
    // The shell answers with a DIFFERENT id than the persisted one - a
    // re-enrollment (reinstall/replacement) discovered on this launch.
    const seeder = vi.fn(() => Promise.resolve("re-enrolled-host-id"));
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: seeder,
      remoteFetcher: null,
    });

    await directory.start();

    expect(directory.getLocalHostId()).toBe("re-enrolled-host-id");
    expect(settingsHostSelection()?.hostId ?? null).toBe("re-enrolled-host-id");
  });
});

/**
 * The window narrator reads `hasConcludedDiscovery()` against the selection
 * authority's fleet, through `useSyncExternalStore`, so on any render and not
 * only on an emit. A shell with no local host must not conclude on a listing
 * that names hosts until the fleet refresh it triggers has settled.
 */
describe("HostDirectoryService - announcing a concluded listing against the fleet refresh", () => {
  const listedHost: HostDirectoryEntry = {
    ...registryTwinOfPersistedId,
    hostId: "listed-host-id",
  };
  const hostsFetcher: RemoteHostFetcher = () =>
    Promise.resolve({ kind: "hosts", entries: [listedHost] });

  async function startedDirectory(
    host: MockRunnerHost,
  ): Promise<HostDirectoryService> {
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: hostsFetcher,
    });
    await directory.startSeeded();
    return directory;
  }

  function recordConcluded(directory: HostDirectoryService): boolean[] {
    const observed: boolean[] = [];
    directory.onChange(() => {
      observed.push(directory.hasConcludedDiscovery());
    });
    return observed;
  }

  /** Every fleet refresh is held until the test settles it, by call order. */
  function heldFleetRefresh(host: MockRunnerHost): {
    readonly calls: () => number;
    readonly release: (call: number) => void;
    readonly settle: (call: number, outcome: FleetRefreshOutcome) => void;
  } {
    const settles: ((outcome: FleetRefreshOutcome) => void)[] = [];
    vi.spyOn(host, "refreshHostFleet").mockImplementation(
      () =>
        new Promise<FleetRefreshOutcome>((resolve) => {
          settles.push(resolve);
        }),
    );
    const settle = (call: number, outcome: FleetRefreshOutcome): void => {
      const resolve = settles.at(call);
      if (resolve === undefined) throw new Error(`no fleet refresh ${call}`);
      resolve(outcome);
    };
    return {
      calls: () => settles.length,
      release: (call) => {
        settle(call, { kind: "published" });
      },
      settle,
    };
  }

  /** A directory for user-1 whose credential generation the test advances. */
  async function rotatingDirectory(
    host: MockRunnerHost,
    outcomes: RemoteHostFetchOutcome[],
  ): Promise<{
    readonly directory: HostDirectoryService;
    readonly rotate: () => void;
  }> {
    let generation = 0;
    const directory = makeDirectory({
      authContextId: () => "user-1",
      credentialGeneration: () => generation,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: () => {
        const next = outcomes.shift();
        if (next === undefined) throw new Error("unexpected registry fetch");
        return Promise.resolve(next);
      },
    });
    await directory.startSeeded();
    return {
      directory,
      rotate: () => {
        generation += 1;
      },
    };
  }

  it("an unchanged listing while a concluded era's fleet read is in flight does not discard its unavailable", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const addedHost: HostDirectoryEntry = {
      ...listedHost,
      hostId: "added-host-id",
    };
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost, addedHost] },
      { kind: "hosts", entries: [listedHost, addedHost] },
      { kind: "hosts", entries: [listedHost, addedHost] },
    ]);
    const concluding = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    fleet.release(0);
    await concluding;

    await directory.refresh();
    expect(fleet.calls()).toBe(2);
    await directory.refresh();
    expect(fleet.calls()).toBe(2);
    fleet.settle(1, { kind: "unavailable" });
    await vi.waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(true);
    });
    await directory.refresh();

    expect(fleet.calls()).toBe(3);
    fleet.release(2);
    await vi.waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(false);
    });
  });

  it("a no-local-host shell holds the announcement until the fleet refresh resolves", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const directory = await startedDirectory(host);
    const observed = recordConcluded(directory);

    const refreshed = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });

    expect(observed).not.toContain(true);
    expect(directory.hasConcludedDiscovery()).toBe(false);

    fleet.release(0);
    await refreshed;

    expect(observed).toContain(true);
    expect(directory.hasConcludedDiscovery()).toBe(true);
  });

  it("an unchanged listing from a newer credential holds until its own fleet refresh settles", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory, rotate } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost] },
    ]);

    void directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    rotate();
    const newer = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(2);
    });

    expect(directory.hasConcludedDiscovery()).toBe(false);

    fleet.release(1);
    await newer;

    expect(directory.hasConcludedDiscovery()).toBe(true);
  });

  it("an older credential's fleet refresh settling while a newer one is held does not conclude", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory, rotate } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost] },
    ]);

    const older = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    rotate();
    void directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(2);
    });
    fleet.release(0);
    await older;

    expect(directory.hasConcludedDiscovery()).toBe(false);
  });

  it("a newer credential's sign-out during the held fleet refresh withdraws the conclusion", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory, rotate } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "signed-out" },
    ]);

    const held = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    rotate();
    await directory.refresh();
    fleet.release(0);
    await held;

    expect(directory.hasConcludedDiscovery()).toBe(false);
  });

  it("a same-era withdrawal after the in-flight slot is invalidated is not overwritten by the held fleet refresh", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "signed-out" },
    ]);

    const held = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    directory.invalidateInFlightRefresh();
    await directory.refresh();
    fleet.release(0);
    await held;

    expect(directory.hasConcludedDiscovery()).toBe(false);
  });

  it("an unavailable fleet refresh concludes discovery as a failure", async () => {
    const host = makeHost(false, null);
    vi.spyOn(host, "refreshHostFleet").mockResolvedValue({
      kind: "unavailable",
    });
    const directory = await startedDirectory(host);
    const observed = recordConcluded(directory);

    await directory.refresh();

    expect(observed).toContain(true);
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(directory.hasFailedDiscovery()).toBe(true);
  });

  it("with no identity, a published fleet is not re-requested on an unchanged listing", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const directory = await startedDirectory(host);

    const first = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    fleet.release(0);
    await first;
    await directory.refresh();

    expect(fleet.calls()).toBe(1);
  });

  it("a superseded fleet refresh concludes nothing", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const directory = await startedDirectory(host);

    const refreshed = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    fleet.settle(0, { kind: "superseded" });
    await refreshed;

    expect(directory.hasConcludedDiscovery()).toBe(false);
    expect(directory.hasFailedDiscovery()).toBe(false);
  });

  it("an unchanged listing after an unavailable fleet re-requests it, and a published one ends the failure", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost] },
    ]);

    const first = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    fleet.settle(0, { kind: "unavailable" });
    await first;
    expect(directory.hasFailedDiscovery()).toBe(true);

    await directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(2);
    });
    expect(directory.hasFailedDiscovery()).toBe(true);
    fleet.settle(1, { kind: "published" });

    await vi.waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(false);
    });
    expect(directory.hasConcludedDiscovery()).toBe(true);
  });

  it("an unavailable fleet keeps the identity's fleet stale across a withdrawal, so the next listing re-requests it", async () => {
    const host = makeHost(true, null);
    const fleet = heldFleetRefresh(host);
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "signed-out" },
      { kind: "hosts", entries: [] },
    ]);

    await directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    fleet.settle(0, { kind: "unavailable" });
    await vi.waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(true);
    });
    await directory.refresh();
    expect(directory.hasConcludedDiscovery()).toBe(false);
    expect(fleet.calls()).toBe(1);

    await directory.refresh();

    expect(fleet.calls()).toBe(2);
  });

  it("an unavailable fleet from an older commit neither concludes nor marks the fleet stale", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost] },
    ]);

    const older = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    directory.invalidateInFlightRefresh();
    const newer = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(2);
    });
    fleet.settle(0, { kind: "unavailable" });
    await older;

    expect(directory.hasConcludedDiscovery()).toBe(false);

    fleet.settle(1, { kind: "published" });
    await newer;
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(directory.hasFailedDiscovery()).toBe(false);

    await directory.refresh();

    expect(fleet.calls()).toBe(2);
  });

  it("a failed registry read from an older credential generation that lands after a newer commit is discarded", async () => {
    const host = makeHost(false, null);
    let generation = 0;
    let resolveOlderFetch: (outcome: RemoteHostFetchOutcome) => void = () => {
      throw new Error("the older fetch has not started");
    };
    let fetches = 0;
    const directory = makeDirectory({
      authContextId: () => "user-1",
      credentialGeneration: () => generation,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: () => {
        fetches += 1;
        if (fetches > 1) {
          return Promise.resolve({ kind: "hosts", entries: [listedHost] });
        }
        return new Promise<RemoteHostFetchOutcome>((resolve) => {
          resolveOlderFetch = resolve;
        });
      },
    });
    await directory.startSeeded();

    const older = directory.refresh();
    await vi.waitFor(() => {
      expect(fetches).toBe(1);
    });
    generation += 1;
    await directory.refresh();
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(directory.hasFailedDiscovery()).toBe(false);

    resolveOlderFetch({ kind: "failed" });
    await older;

    expect(directory.hasFailedDiscovery()).toBe(false);
    expect(directory.hasConcludedDiscovery()).toBe(true);
  });

  it("a failed registry read after a good listing marks failure, and the next unchanged listing re-requests the fleet", async () => {
    const host = makeHost(true, null);
    const fleetRefresh = vi.spyOn(host, "refreshHostFleet");
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "failed" },
      { kind: "hosts", entries: [listedHost] },
    ]);

    await directory.refresh();
    expect(directory.hasFailedDiscovery()).toBe(false);
    const requestsAfterListing = fleetRefresh.mock.calls.length;

    await directory.refresh();
    expect(directory.hasFailedDiscovery()).toBe(true);
    expect(fleetRefresh).toHaveBeenCalledTimes(requestsAfterListing);

    await directory.refresh();
    expect(fleetRefresh).toHaveBeenCalledTimes(requestsAfterListing + 1);
    await vi.waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(false);
    });
    expect(directory.hasConcludedDiscovery()).toBe(true);
  });

  it("a listing the fleet holds ends a known failure, and tells its subscribers, without asking the fleet to read again", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    // The same rows either side of the failure, so neither the rows nor the
    // observed-listing flag change when the failure ends.
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts-in-fleet", entries: [listedHost] },
      { kind: "failed" },
      { kind: "hosts-in-fleet", entries: [listedHost] },
    ]);
    await directory.refresh();
    await directory.refresh();
    expect(directory.hasFailedDiscovery()).toBe(true);
    const failedAtEmit: boolean[] = [];
    directory.onChange(() => {
      failedAtEmit.push(directory.hasFailedDiscovery());
    });

    await directory.refresh();

    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(failedAtEmit).toEqual([false]);
    expect(fleet.calls()).toBe(0);
  });

  it("a held listing retires a fleet refresh still in flight, so its unavailable does not fail the listing", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const addedHost: HostDirectoryEntry = {
      ...listedHost,
      hostId: "added-host-id",
    };
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts-in-fleet", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost, addedHost] },
      { kind: "hosts-in-fleet", entries: [listedHost, addedHost] },
      { kind: "hosts", entries: [listedHost, addedHost] },
    ]);
    await directory.refresh();
    await directory.refresh();
    expect(fleet.calls()).toBe(1);
    await directory.refresh();

    fleet.settle(0, { kind: "unavailable" });
    // Queued behind the settled request's continuation, so this listing
    // commits after whatever that request did - and an unavailable it
    // applied would have marked the fleet stale and asked again here.
    await directory.refresh();

    expect(directory.hasFailedDiscovery()).toBe(false);
    expect(fleet.calls()).toBe(1);
  });

  it("a held listing clears the stale fleet mark, so the next unchanged listing asks for nothing", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts-in-fleet", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost] },
    ]);
    const first = directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    fleet.settle(0, { kind: "unavailable" });
    await first;
    expect(directory.hasFailedDiscovery()).toBe(true);

    await directory.refresh();
    await directory.refresh();

    expect(fleet.calls()).toBe(1);
    expect(directory.hasFailedDiscovery()).toBe(false);
  });

  it("a held listing is no proof for the next one: a later failed read still fails discovery", async () => {
    const host = makeHost(false, null);
    const fleet = heldFleetRefresh(host);
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts-in-fleet", entries: [listedHost] },
      { kind: "failed" },
    ]);
    await directory.refresh();
    expect(directory.hasFailedDiscovery()).toBe(false);

    await directory.refresh();

    expect(directory.hasFailedDiscovery()).toBe(true);
    expect(fleet.calls()).toBe(0);
  });

  it("a shell with a local host reads the outcome of a membership-change request too", async () => {
    const host = makeHost(true, null);
    const fleet = heldFleetRefresh(host);
    const secondHost: HostDirectoryEntry = {
      ...listedHost,
      hostId: "second-listed-host-id",
    };
    const { directory } = await rotatingDirectory(host, [
      { kind: "hosts", entries: [listedHost] },
      { kind: "hosts", entries: [listedHost, secondHost] },
      { kind: "hosts", entries: [listedHost, secondHost] },
    ]);

    await directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(1);
    });
    fleet.settle(0, { kind: "published" });

    await directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(2);
    });
    fleet.settle(1, { kind: "unavailable" });
    await vi.waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(true);
    });

    await directory.refresh();
    await vi.waitFor(() => {
      expect(fleet.calls()).toBe(3);
    });
    fleet.settle(2, { kind: "published" });
    await vi.waitFor(() => {
      expect(directory.hasFailedDiscovery()).toBe(false);
    });
  });

  it("a shell with a local host announces without waiting on the fleet refresh", async () => {
    const host = makeHost(true, null);
    const fleetRefresh = vi
      .spyOn(host, "refreshHostFleet")
      .mockImplementation(
        () => new Promise<FleetRefreshOutcome>(() => undefined),
      );
    const directory = await startedDirectory(host);
    const observed = recordConcluded(directory);

    await directory.refresh();

    expect(fleetRefresh).toHaveBeenCalled();
    expect(observed).toContain(true);
  });
});

describe("HostDirectoryService - failed reads on a shell without a local host", () => {
  const recovered: HostDirectoryEntry = {
    ...registryTwinOfPersistedId,
    hostId: "retry-host",
  };

  it("retries a failed first read after one second and stops retrying after a commit", async () => {
    vi.useFakeTimers();
    const outcomes: RemoteHostFetchOutcome[] = [
      { kind: "failed" },
      { kind: "hosts", entries: [recovered] },
    ];
    const fetcher: RemoteHostFetcher = vi.fn(
      (): Promise<RemoteHostFetchOutcome> =>
        Promise.resolve(
          outcomes.shift() ?? { kind: "hosts", entries: [recovered] },
        ),
    );
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(false, null),
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    await directory.start();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(directory.findById(recovered.hostId)).toEqual(recovered);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("backs repeated failures off through the capped retry waits", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => Promise.resolve({ kind: "failed" } as const));
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(false, null),
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    for (const [wait, expected] of [
      [1_000, 2],
      [2_000, 3],
      [4_000, 4],
      [8_000, 5],
      [15_000, 6],
      [30_000, 7],
      [30_000, 8],
    ]) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(fetcher).toHaveBeenCalledTimes(expected - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(expected);
    }
  });

  it("leaves retries to the shell when a desktop host rides registry pushes", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => Promise.resolve({ kind: "failed" } as const));
    const host = makeHost(true, localSnapshot);
    vi.spyOn(host, "onRegisteredHostsChange").mockReturnValue({
      dispose: vi.fn(),
    });
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("network return interrupts a waiting retry, and does nothing when there is no retry", async () => {
    vi.useFakeTimers();
    const outcomes: RemoteHostFetchOutcome[] = [
      { kind: "failed" },
      { kind: "failed" },
      { kind: "failed" },
      { kind: "failed" },
      { kind: "failed" },
      { kind: "failed" },
      { kind: "hosts", entries: [recovered] },
    ];
    const fetcher: RemoteHostFetcher = vi.fn(
      (): Promise<RemoteHostFetchOutcome> =>
        Promise.resolve(
          outcomes.shift() ?? { kind: "hosts", entries: [recovered] },
        ),
    );
    const host = makeHost(false, null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    for (const delay of [1_000, 2_000, 4_000, 8_000, 15_000]) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(fetcher).toHaveBeenCalledTimes(6);
    host.emitNetworkPathChanged();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(7));
    await vi.advanceTimersByTimeAsync(0);
    expect(directory.findById(recovered.hostId)).toEqual(recovered);
    host.emitNetworkPathChanged();
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(7);
  });

  it("leaves a read already in flight alone when the network returns", async () => {
    let settle: (outcome: RemoteHostFetchOutcome) => void = () => undefined;
    const pending = new Promise<RemoteHostFetchOutcome>((resolve) => {
      settle = resolve;
    });
    const fetcher = vi
      .fn<RemoteHostFetcher>()
      .mockImplementationOnce(() => pending);
    const host = makeHost(false, null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.startSeeded();
    host.emitNetworkPathChanged();
    expect(fetcher).toHaveBeenCalledTimes(1);
    settle({ kind: "failed" });
    await vi.waitFor(() => expect(directory.hasFailedDiscovery()).toBe(true));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("drops remembered rows and emits before the replacement account's read answers", async () => {
    let identity: string | null = "user-a";
    const pending: Array<(outcome: RemoteHostFetchOutcome) => void> = [];
    const directory = makeDirectory({
      authContextId: () => identity,
      credentialGeneration: () => 1,
      runnerHost: makeHost(false, null),
      localHostIdSeeder: null,
      remoteFetcher: () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    });
    await directory.startSeeded();
    directory.seedRememberedRows("user-a", [recovered]);
    const snapshots: string[][] = [];
    directory.onChange((entries) =>
      snapshots.push(entries.map((item) => item.hostId)),
    );

    identity = "user-b";
    const replacementRead = directory.refresh();

    expect(pending).toHaveLength(2);
    expect(await directory.list()).toEqual([]);
    expect(snapshots).toContainEqual([]);
    pending[1]?.({ kind: "hosts", entries: [] });
    await replacementRead;
    pending[0]?.({ kind: "failed" });
  });

  it("cancels the pending retry on disposal", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => Promise.resolve({ kind: "failed" } as const));
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(false, null),
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    directory.dispose();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
