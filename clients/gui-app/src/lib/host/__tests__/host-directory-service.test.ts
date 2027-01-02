import { hostDirectoryVerdict } from "@/hooks/agent/host-directory-verdict";
import {
  observeHostDirectory,
  readHostRegistrationEpoch,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import { registeredHost } from "../test-support/listed-computer-entries";
import {
  DirectoryIssue,
  type DirectoryRead as ScopedRead,
} from "@traycer-clients/shared/host-client/ordered-directory";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { buildHostKeyRotationSweep } from "../host-key-rotation-sweep";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useHostCredentialStatusStore } from "@/stores/host/host-credential-status-store";
import { localHostCredential } from "@/lib/host/test-support/local-host-credential";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import type {
  LocalHostSnapshot,
  RegisteredHostsChange,
} from "@traycer-clients/shared/platform/runner-host";
import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRegistryUrl,
  isConfirmedHostDeath,
  hostListItemToDirectoryEntry,
  isRemoteHostDirectoryEntry,
  RELAY_FUSE_MAX_ATTACH_MS,
  type RemoteHostFetchOutcome,
  type RemoteHostFetcher,
  type DirectoryRead,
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
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";

// Mirror the shared 60 s registry polling interval used by Settings.
const HOST_DIRECTORY_REFRESH_POLL_MS = 60_000;
const LAST_LOCAL_HOST_ID_STORAGE_KEY = lastLocalHostIdKey();

const localSnapshot: LocalHostSnapshot = {
  hostId: "desktop-pid-123",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "1.2.3",
  pid: 4242,
  systemHostName: "hardiks-macbook",
  displayName: "hardiks-macbook",
  availability: "available",
};

const rememberedRemoteHostEntry: HostDirectoryEntry = {
  hostId: "remembered-remote-host",
  label: "Remembered Remote",
  kind: "remote",
  websocketUrl: "wss://remembered-remote.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

const secondRemoteHostEntry: HostDirectoryEntry = {
  hostId: "second-remote-host",
  label: "Second Remote",
  kind: "remote",
  websocketUrl: "wss://second-remote.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

function makeHost(localHost: LocalHostSnapshot | null): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

/**
 * The mock runner has no shell registry cadence. Override its null
 * subscription so the push cases can drive the real listener.
 */
function makeHostWithRegistryPush(localHost: LocalHostSnapshot | null): {
  readonly host: MockRunnerHost;
  readonly push: (change: RegisteredHostsChange) => void;
  readonly disposeCount: () => number;
} {
  const host = makeHost(localHost);
  const handlers = new Set<(push: RegisteredHostsChange) => void>();
  let disposeCalls = 0;
  host.onRegisteredHostsChange = (
    handler: (push: RegisteredHostsChange) => void,
  ): { dispose: () => void } => {
    handlers.add(handler);
    return {
      dispose: () => {
        handlers.delete(handler);
        disposeCalls += 1;
      },
    };
  };
  return {
    host,
    push: (change) => {
      for (const handler of handlers) handler(change);
    },
    disposeCount: () => disposeCalls,
  };
}

const directories: HostDirectoryService[] = [];

function makeDirectory(
  options: Omit<HostDirectoryServiceOptions, "onRegistryPollTick"> &
    Partial<Pick<HostDirectoryServiceOptions, "onRegistryPollTick">>,
): HostDirectoryService {
  // Only tests of the composition callback need a poll listener.
  const directory = new HostDirectoryService({
    onRegistryPollTick: null,
    ...options,
  });
  directories.push(directory);
  return directory;
}

function setDocumentHidden(hidden: boolean): void {
  __setBrowserDocumentHiddenForTests(hidden);
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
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
  __setBrowserDocumentHiddenForTests(false);
  vi.useRealTimers();
});

/** A `RemoteHostFetcher` that returns queued outcomes in order and counts calls. */
function queuedFetcher(outcomes: readonly RemoteHostFetchOutcome[]): {
  readonly fetcher: RemoteHostFetcher;
  readonly callCount: () => number;
} {
  const queue = [...outcomes];
  let calls = 0;
  const fetcher: RemoteHostFetcher = () => {
    calls += 1;
    const next = queue.shift();
    if (next === undefined) {
      throw new Error("queuedFetcher exhausted");
    }
    return Promise.resolve(next);
  };
  return { fetcher, callCount: () => calls };
}

/** A pending `RemoteHostFetchOutcome` the test settles by hand. */
function deferredOutcome(): {
  readonly promise: Promise<RemoteHostFetchOutcome>;
  readonly settle: (outcome: RemoteHostFetchOutcome) => void;
} {
  let resolveOutcome: (outcome: RemoteHostFetchOutcome) => void = () =>
    undefined;
  const promise = new Promise<RemoteHostFetchOutcome>((resolve) => {
    resolveOutcome = resolve;
  });
  // Through a wrapper rather than handing `resolveOutcome` out directly: the
  // assignment happens inside the executor, so a direct reference reads as
  // the initializer to control-flow analysis.
  return { promise, settle: (outcome) => resolveOutcome(outcome) };
}

/**
 * A `RemoteHostFetcher` where each call returns a promise the test resolves
 * explicitly, by call index - for pinning identity-scoping ordering (a caller
 * mid-flight, an identity switch, a late resolution) that `queuedFetcher`'s
 * synchronous resolution can't express.
 */
function deferredFetcher(): {
  readonly fetcher: RemoteHostFetcher;
  readonly callCount: () => number;
  readonly resolve: (
    callIndex: number,
    outcome: RemoteHostFetchOutcome,
  ) => void;
} {
  const resolvers = new Map<
    number,
    (outcome: RemoteHostFetchOutcome) => void
  >();
  let calls = 0;
  const fetcher: RemoteHostFetcher = () =>
    new Promise<RemoteHostFetchOutcome>((resolve) => {
      resolvers.set(calls, resolve);
      calls += 1;
    });
  return {
    fetcher,
    callCount: () => calls,
    resolve: (callIndex, outcome) => {
      const resolver = resolvers.get(callIndex);
      if (resolver === undefined) {
        throw new Error(`deferredFetcher: no call at index ${callIndex} yet`);
      }
      resolver(outcome);
    },
  };
}

const accountAHostEntry: HostDirectoryEntry = {
  hostId: "account-a-host",
  label: "Account A Host",
  kind: "remote",
  websocketUrl: "wss://account-a.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

const accountBHostEntry: HostDirectoryEntry = {
  hostId: "account-b-host",
  label: "Account B Host",
  kind: "remote",
  websocketUrl: "wss://account-b.traycer.invalid/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

describe("sandbox listing probes", () => {
  const host = sandboxHostEntry("sandbox", null);

  async function startDirectory(remoteFetcher: RemoteHostFetcher) {
    vi.useFakeTimers();
    const directory = makeDirectory({
      authContextId: () => "viewer",
      credentialGeneration: null,
      runnerHost: makeHost(null),
      localHostIdSeeder: null,
      remoteFetcher,
    });
    await directory.start();
    return directory;
  }

  it.each([
    { when: "before", accept: true, state: "awake" },
    { when: "during", accept: true, state: "destroying" },
    { when: "before", accept: false, state: "destroying" },
  ])(
    "a destroy answer $when a probe leaves the sandbox $state when acceptance is $accept",
    async ({ when, accept, state }) => {
      const { fetcher } = queuedFetcher([
        { kind: "hosts", entries: [host] },
        { kind: "hosts", entries: [{ ...host, label: "New listing" }] },
      ]);
      const directory = await startDirectory(fetcher);
      const note = () =>
        directory.noteAnsweredSandboxState(host.hostId, "destroying");
      if (when === "before") note();
      const decide = vi.fn(() => accept);
      expect(directory.refreshIf(decide)).toBe(true);
      if (when === "during") note();
      await vi.advanceTimersByTimeAsync(0);

      expect(decide).toHaveBeenCalledOnce();
      expect(directory.findById(host.hostId)).toMatchObject({
        label: accept ? "New listing" : host.label,
        sandbox: { state },
      });
    },
  );

  it.each(["arrival", "joined miss"])(
    "a probe started as a shared read settles leaves the %s follow-up due",
    async (kind) => {
      const empty = { kind: "hosts", entries: [] } as const;
      const { fetcher, callCount } = queuedFetcher([
        empty,
        empty,
        empty,
        { kind: "hosts", entries: [host] },
      ]);
      const directory = await startDirectory(fetcher);
      const missing = () => directory.findById(host.hostId) === null;
      const shared = directory.refresh();
      if (kind === "arrival") void directory.refresh({ missing });
      else directory.refreshAfterJoinedMiss(missing);

      let started = false;
      const subscription = directory.onRefreshStateChange((refreshing) => {
        if (refreshing) return;
        subscription.dispose();
        started = directory.refreshIf(() => false);
      });
      await shared;
      await vi.advanceTimersByTimeAsync(0);

      expect(started).toBe(true);
      expect(callCount()).toBe(4);
      expect(missing()).toBe(false);
    },
  );
});

describe("HostDirectoryService", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("P2 FIX - tells listeners when the shell seed adopts a local host id, on a machine whose host has not announced", async () => {
    // The seed is the ONE `adoptLocalHostId` caller with no emit behind it -
    // `onLocalHostChange` emits immediately after its own call, and the poll
    // path's `emitIfSnapshotChanged` can decline. It is also a real state
    // change: `snapshot()` reads `lastKnownLocalHostId` to neutralise this
    // machine's registry twin into a `bootingLocalEntry`.
    //
    // A machine with NO local snapshot is the population that matters, and it
    // is also the cold start: nothing has announced, so the durable id is the
    // only thing that can answer "which host is mine" - and a consumer that
    // subscribed and was never told still believes the answer is null.
    const host = makeHost(null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: () => Promise.resolve("desktop-pid-123"),
      remoteFetcher: null,
    });
    await directory.start();

    expect(directory.getLocalHostId()).toBe("desktop-pid-123");
    // The live entry is null here and always was - which is exactly why a
    // consumer reading `getLocalEntry()?.hostId` cannot see this machine.
    expect(directory.getLocalEntry()).toBeNull();
  });

  it("P2 FIX - and on the POLL reseed, where the merged snapshot is unchanged and emitIfSnapshotChanged would otherwise decline", async () => {
    // The start path happens to be covered already (the local-host
    // subscription emits right after the seed), so this is the arm that
    // actually needs the emit: the host announces itself to the SHELL later,
    // the poll picks the id up, and nothing else about the merged snapshot
    // moves - no local entry, no remote rows - so the poll's own
    // change-gated emit correctly declines and every consumer is left
    // believing this machine has no id.
    vi.useFakeTimers();
    const host = makeHost(null);
    let seededId: string | null = null;
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: () => Promise.resolve(seededId),
      remoteFetcher: null,
    });

    await directory.start();
    expect(directory.getLocalHostId()).toBeNull();

    let notifications = 0;
    directory.onChange(() => {
      notifications += 1;
    });

    // The shell can answer now. Nothing else has changed.
    seededId = "desktop-pid-123";
    await vi.advanceTimersByTimeAsync(HOST_DIRECTORY_REFRESH_POLL_MS);

    expect(directory.getLocalHostId()).toBe("desktop-pid-123");
    expect(await directory.list()).toEqual([]);
    expect(notifications).toBe(1);
  });

  it("seeds the local entry from the runner-host onLocalHostChange subscription", async () => {
    const host = makeHost(localSnapshot);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();

    const entries = await directory.list();
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("local");
    expect(entries[0].hostId).toBe(localSnapshot.hostId);
    expect(entries[0].label).toBe(localSnapshot.displayName);
    expect(entries[0].websocketUrl).toBe(localSnapshot.websocketUrl);
  });

  it("uses a customized local host display name when the runner snapshot provides one", async () => {
    const renamedSnapshot: LocalHostSnapshot = {
      ...localSnapshot,
      displayName: "Design Studio",
      availability: "available",
    };
    const host = makeHost(renamedSnapshot);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();

    expect(directory.getLocalEntry()?.label).toBe("Design Studio");
  });

  it("composes local snapshots with the configured remote fetcher", async () => {
    const host = makeHost(localSnapshot);
    const remoteFetcher: RemoteHostFetcher = () =>
      Promise.resolve({ kind: "hosts", entries: [mockRemoteHostEntry] });
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher,
    });
    await directory.start();

    const entries = await directory.list();
    expect(entries.map((e) => e.kind)).toEqual(["local", "remote"]);
  });

  it("publishes a refresh when only a physical remote host's owner changes", async () => {
    const host = makeHost(null);
    let owner: HostOwnerPrincipal = { kind: "user", id: "user-a" };
    let isListed = true;
    const remoteFetcher: RemoteHostFetcher = () =>
      Promise.resolve({
        kind: "hosts",
        entries: isListed
          ? [
              hostListItemToDirectoryEntry(
                { ...registeredHost, owner },
                "wss://relay.test/attach",
              ),
            ]
          : [],
      });
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher,
    });
    await directory.start();

    const initialSnapshot = directory.snapshot();
    expect(directory.snapshot()).toBe(initialSnapshot);
    const published: HostDirectoryEntry[][] = [];
    directory.onChange((entries) => published.push([...entries]));
    owner = { kind: "team", id: "team-a", name: "Alpha" };
    await directory.refresh();
    const refreshedSnapshot = directory.snapshot();

    expect(published).toHaveLength(1);
    expect(published[0][0]).toMatchObject({
      hostId: "team-host",
      sandbox: null,
      owner: { kind: "team", id: "team-a", name: "Alpha" },
    });
    expect(refreshedSnapshot).not.toBe(initialSnapshot);
    expect(directory.findById("team-host")).toMatchObject({
      owner: { kind: "team", id: "team-a", name: "Alpha" },
    });
    expect(directory.snapshot()).toBe(refreshedSnapshot);

    isListed = false;
    await directory.refresh();
    const removedSnapshot = directory.snapshot();
    expect(removedSnapshot).not.toBe(refreshedSnapshot);
    expect(directory.findById("team-host")).toBeNull();

    isListed = true;
    await directory.refresh();
    const readdedSnapshot = directory.snapshot();
    expect(readdedSnapshot).not.toBe(removedSnapshot);
    expect(directory.findById("team-host")).toMatchObject({
      hostId: "team-host",
      owner: { kind: "team", id: "team-a", name: "Alpha" },
    });
    expect(directory.snapshot()).toBe(readdedSnapshot);
  });

  it("carries the registry twin's owner through every local directory read and refresh", async () => {
    const host = makeHost(localSnapshot);
    const registeredHost: HostListItem = {
      hostId: localSnapshot.hostId,
      displayName: "Registry twin",
      platform: "macOS",
      kind: "personal",
      publicKey: "a".repeat(64),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatePolicy: "manual",
      status: {
        connectivity: "connectable",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.5.0",
        lastSeenAt: null,
      },
    };
    let owner: HostOwnerPrincipal = { kind: "user", id: "user-a" };
    const remoteFetcher: RemoteHostFetcher = () =>
      Promise.resolve({
        kind: "hosts",
        entries: [
          hostListItemToDirectoryEntry(
            { ...registeredHost, owner },
            "wss://relay.test/attach",
          ),
        ],
      });
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher,
    });
    await directory.start();

    const initial = directory.getLocalEntry();
    if (initial === null) throw new Error("the local entry should be present");
    expect(initial).toMatchObject({
      kind: "local",
      owner: { kind: "user", id: "user-a" },
      websocketUrl: localSnapshot.websocketUrl,
    });
    expect(directory.findById(localSnapshot.hostId)).toEqual(initial);
    expect(
      (await directory.list()).find(
        (entry) => entry.hostId === localSnapshot.hostId,
      ),
    ).toEqual(initial);
    expect(directory.getDefaultEntry()).toEqual(initial);

    const published: HostDirectoryEntry[][] = [];
    directory.onChange((entries) => published.push([...entries]));
    owner = { kind: "team", id: "team-a", name: "Alpha" };
    await directory.refresh();

    const updated = directory.getLocalEntry();
    expect(updated).toEqual({
      ...initial,
      owner: { kind: "team", id: "team-a", name: "Alpha" },
    });
    expect(directory.findById(localSnapshot.hostId)).toEqual(updated);
    expect(
      (await directory.list()).find(
        (entry) => entry.hostId === localSnapshot.hostId,
      ),
    ).toEqual(updated);
    expect(directory.getDefaultEntry()).toEqual(updated);
    expect(published).toHaveLength(1);
    expect(
      published[0]?.find((entry) => entry.hostId === localSnapshot.hostId),
    ).toEqual(updated);
  });

  it("deduplicates the registered remote copy of the local host", async () => {
    const host = makeHost(localSnapshot);
    const registeredLocalHostEntry: HostDirectoryEntry = {
      hostId: localSnapshot.hostId,
      label: "Registry copy",
      kind: "remote",
      websocketUrl: "wss://relay.traycer.invalid/attach",
      version: localSnapshot.version,
      transportDialability: "dialable",
    };
    const remoteFetcher: RemoteHostFetcher = () =>
      Promise.resolve({
        kind: "hosts",
        entries: [registeredLocalHostEntry, mockRemoteHostEntry],
      });
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher,
    });
    await directory.start();

    const entries = await directory.list();
    expect(entries.map((entry) => entry.hostId)).toEqual([
      localSnapshot.hostId,
      mockRemoteHostEntry.hostId,
    ]);
    expect(directory.findById(localSnapshot.hostId)?.kind).toBe("local");
    expect(directory.getDefaultEntry()?.hostId).toBe(localSnapshot.hostId);
  });

  it("defaults to the shared stubbed remote fetcher when none is supplied", async () => {
    const host = makeHost(null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();

    expect(await directory.list()).toEqual([]);
  });

  it("prefers the local entry as the default when one exists", async () => {
    const host = makeHost(localSnapshot);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: () =>
        Promise.resolve({ kind: "hosts", entries: [mockRemoteHostEntry] }),
    });
    await directory.start();

    const def = directory.getDefaultEntry();
    expect(def).not.toBeNull();
    expect(def?.kind).toBe("local");
  });

  it("falls back to the single remote entry when no local host exists and the directory has exactly one entry", async () => {
    const host = makeHost(null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: () =>
        Promise.resolve({ kind: "hosts", entries: [mockRemoteHostEntry] }),
    });
    await directory.start();

    const def = directory.getDefaultEntry();
    expect(def?.hostId).toBe(mockRemoteHostEntry.hostId);
    expect(directory.getCardinality()).toBe("one");
  });

  it("does NOT auto-default to a remote entry when the mobile directory has multiple entries (Flow 6)", async () => {
    // Multiple mobile entries require an explicit choice in the host picker.
    const host = makeHost(null);
    const secondRemote: HostDirectoryEntry = {
      hostId: "mock-remote-2",
      label: "Second Remote",
      kind: "remote",
      websocketUrl: "wss://mock-remote-2.traycer.invalid/rpc",
      version: "0.0.0-mock",
      transportDialability: "dialable",
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: () =>
        Promise.resolve({
          kind: "hosts",
          entries: [mockRemoteHostEntry, secondRemote],
        }),
    });
    await directory.start();

    expect(directory.getCardinality()).toBe("many");
    expect(directory.getDefaultEntry()).toBeNull();
  });

  it("reports cardinality 'zero' when the directory has no local or remote entries", async () => {
    const host = makeHost(null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();

    expect(directory.getCardinality()).toBe("zero");
    expect(directory.getDefaultEntry()).toBeNull();
  });

  it("reports cardinality 'unknown' until a registry listing has actually been delivered", async () => {
    // A failed first fetch gives no evidence that the user owns zero hosts.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "failed" },
      { kind: "hosts", entries: [] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    expect(directory.getCardinality()).toBe("unknown");
    await directory.start();
    expect(directory.getCardinality()).toBe("unknown");

    const emits: number[] = [];
    directory.onChange((entries) => {
      emits.push(entries.length);
    });
    await directory.refresh();

    expect(directory.getCardinality()).toBe("zero");
    // The FIRST listing changes no entry when the registry is empty, so the
    // snapshot-equality guard would swallow the emit that moves the readiness
    // gate off its searching state. The second is the failed first fetch
    // ending: that listing re-requests the fleet, and its `published` clears
    // the failure the narrator reads.
    expect(emits).toEqual([0, 0]);
    expect(directory.hasFailedDiscovery()).toBe(false);
  });

  it("treats a 'not-asked' fetch as no news: it concludes nothing, fails nothing, changes no row and emits nothing", async () => {
    // The fetcher sent no request (a session whose account check has not
    // answered yet). That is neither a listing nor a failed read, so it must
    // not put the narrator's "could not load" answer up before a first
    // listing, and must not disturb a concluded one afterwards.
    const host = makeHost(null);
    const { fetcher, callCount } = queuedFetcher([
      { kind: "not-asked" },
      { kind: "not-asked" },
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "not-asked" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    const emits: number[] = [];
    directory.onChange((entries) => {
      emits.push(entries.length);
    });

    await directory.refresh();

    expect(callCount()).toBe(2);
    expect(directory.hasConcludedDiscovery()).toBe(false);
    expect(directory.hasFailedDiscovery()).toBe(false);
    expect(directory.getCardinality()).toBe("unknown");
    expect(await directory.list()).toEqual([]);
    expect(emits).toEqual([]);

    await directory.refresh();
    expect(directory.hasConcludedDiscovery()).toBe(true);
    const concludedRows = await directory.list();
    expect(concludedRows.map((entry) => entry.hostId)).toEqual([
      mockRemoteHostEntry.hostId,
    ]);
    emits.length = 0;

    await directory.refresh();

    expect(callCount()).toBe(4);
    expect(await directory.list()).toEqual(concludedRows);
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(directory.hasFailedDiscovery()).toBe(false);
    expect(directory.getCardinality()).toBe("one");
    expect(emits).toEqual([]);
  });

  describe("a 'not-asked' fetch across an account switch", () => {
    const eraOf = (identity: string) => ({
      identity,
      credentialGeneration: 0,
    });

    async function directoryHoldingAccountAHosts(
      account: { current: string },
      outcomes: readonly RemoteHostFetchOutcome[],
    ): Promise<HostDirectoryService> {
      const { fetcher } = queuedFetcher([
        { kind: "hosts", entries: [accountAHostEntry] },
        ...outcomes,
      ]);
      const directory = makeDirectory({
        authContextId: () => account.current,
        credentialGeneration: () => 0,
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });
      await directory.refreshForEra(eraOf("account-a"));
      expect(directory.findById(accountAHostEntry.hostId)).not.toBeNull();
      return directory;
    }

    it("drops the previous account's rows when the CURRENT account's read was not asked, without concluding or failing", async () => {
      const account = { current: "account-a" };
      const directory = await directoryHoldingAccountAHosts(account, [
        { kind: "not-asked" },
      ]);
      account.current = "account-b";
      const emits: number[] = [];
      directory.onChange((entries) => {
        emits.push(entries.length);
      });

      await directory.refreshForEra(eraOf("account-b"));

      expect(await directory.list()).toEqual([]);
      expect(directory.findById(accountAHostEntry.hostId)).toBeNull();
      expect(directory.hasConcludedDiscovery()).toBe(false);
      expect(directory.hasFailedDiscovery()).toBe(false);
      expect(emits).toEqual([0]);
    });

    it("leaves the rows alone when the era that was not asked is no longer the current account", async () => {
      const account = { current: "account-a" };
      const directory = await directoryHoldingAccountAHosts(account, [
        { kind: "not-asked" },
      ]);
      account.current = "account-b";
      const emits: number[] = [];
      directory.onChange((entries) => {
        emits.push(entries.length);
      });

      // An older switch's refresh answering after the account moved on: its
      // identity is neither the last commit's nor the current one's, so only
      // the "is this the current account" check keeps it from dropping rows.
      await directory.refreshForEra(eraOf("account-c"));

      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
      ]);
      expect(emits).toEqual([]);
    });
  });

  it("does not treat a bearer-less 'signed-out' fetch as a delivered listing", async () => {
    // `signed-out` is the fetcher saying it had nothing to ask WITH. On a
    // shell whose auth is still settling that is a race, not the registry's
    // answer - so the directory stays unknown rather than claiming empty.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "signed-out" },
      { kind: "hosts", entries: [mockRemoteHostEntry] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.getCardinality()).toBe("unknown");

    await directory.refresh();

    expect(directory.getCardinality()).toBe("one");
  });

  it("withholds a settled fleet while the registry is unanswered, even though the local host makes the snapshot non-empty", async () => {
    // The distinction `list()` cannot draw, for callers that destroy durable
    // state on absence. A machine running a local host renders one ordinary
    // row whether or not the registry was ever reached, so a FAILED first
    // fetch looks exactly like a one-host account - and every remote host
    // reads as deregistered.
    const host = makeHost(localSnapshot);
    const { fetcher } = queuedFetcher([
      { kind: "failed" },
      { kind: "hosts", entries: [mockRemoteHostEntry] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    // Non-empty, and still no answer about the fleet.
    expect((await directory.list()).length).toBe(1);
    expect(directory.hasSettledFleet()).toBe(false);

    await directory.refresh();

    expect(directory.hasSettledFleet()).toBe(true);
    expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
      localSnapshot.hostId,
      mockRemoteHostEntry.hostId,
    ]);
  });

  it("counts a FAILED fetch as a concluded attempt while the fleet stays unsettled, and emits the crossing once", async () => {
    // The two flags part company here, and only here. A registry that cannot
    // be reached never DELIVERS, so `hasSettledFleet()` is false for the whole
    // outage - correctly, since the contents really are unknown. But the
    // attempt finished, and a surface that waits for discovery has to be able
    // to stop waiting and narrate the failure; gating that wait on the
    // settled-fleet flag instead would hold a start-in-progress over an
    // offline shell until the outage ended.
    //
    // The EMIT is half the fix, and this case is built to actually SEE it. The
    // crossing is driven from an explicit `refresh()` rather than from
    // `start()`, because `start()` awaits the initial refresh AND the local
    // snapshot subscription emits inside it - so a listener registered around
    // `start()` either misses the transition entirely or cannot tell it apart
    // from the shell's own emission. Opening with `signed-out` leaves the flag
    // false (nothing was asked) so the first FAILED refresh below is a genuine
    // false -> true crossing with the listener already watching.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "signed-out" },
      { kind: "failed" },
      { kind: "failed" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.hasConcludedDiscovery()).toBe(false);

    const emits: number[] = [];
    directory.onChange((entries) => {
      emits.push(entries.length);
    });
    await directory.refresh();

    expect(directory.hasSettledFleet()).toBe(false);
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(emits).toEqual([0]);

    await directory.refresh();

    // Still concluded, still unsettled - and SILENT this time. Gating the emit
    // on the flip rather than on the outcome is what keeps a failing 60s poll
    // from fanning out to every consumer of the snapshot on every tick.
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(directory.hasSettledFleet()).toBe(false);
    expect(emits).toEqual([0]);
  });

  it("re-arms the concluded answer for a new identity rather than inheriting the previous account's", async () => {
    // This service outlives the identity and nothing clears state on the switch
    // itself, so a conclusion reached under account A would otherwise stand for
    // account B until B's own first outcome committed. That window is exactly
    // when the authority has wiped its fleet, so a surface waiting on this
    // would stop waiting at the worst moment - and the failed arm's
    // flip-gated emit would swallow B's crossing on top, because the raw flag
    // never went false.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([{ kind: "failed" }, { kind: "failed" }]);
    let identity: string | null = "user-a";
    const directory = makeDirectory({
      authContextId: () => identity,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.hasConcludedDiscovery()).toBe(true);

    const emits: number[] = [];
    directory.onChange((entries) => {
      emits.push(entries.length);
    });
    identity = "user-b";

    // The switch alone re-arms it: nothing has asked on B's behalf yet.
    expect(directory.hasConcludedDiscovery()).toBe(false);

    await directory.refresh();

    // B's own attempt concludes, and its crossing is announced - which a raw
    // `hasConcludedRemoteAttempt` comparison would have swallowed.
    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(emits).toEqual([0]);
  });

  it("announces the conclusion crossing when a new identity's listing lands on a byte-identical empty directory", async () => {
    // The commit path's mirror of the failed arm's flip-gated emit, and the one
    // shape that hides from every other signal: account A owns nothing and has
    // been observed, the session switches to B, and B's own listing is empty
    // too. The rows are byte-identical, `hasObservedRemoteListing` is `true`
    // either side, so the compared emit sees nothing - while the SCOPED answer
    // goes false (re-armed by the switch) -> true (B's attempt concluded).
    // Without the crossing folded into the unconditional emit, that transition
    // reaches no subscriber and a caller waiting on it waits forever.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [] },
      { kind: "hosts", entries: [] },
    ]);
    let identity: string | null = "user-a";
    const directory = makeDirectory({
      authContextId: () => identity,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(directory.hasSettledFleet()).toBe(true);

    const emits: number[] = [];
    directory.onChange((entries) => {
      emits.push(entries.length);
    });
    identity = "user-b";

    // Re-armed by the switch alone, with the rows and the listing flag
    // untouched - which is exactly why nothing else can carry the crossing.
    expect(directory.hasConcludedDiscovery()).toBe(false);

    await directory.refresh();

    expect(directory.hasConcludedDiscovery()).toBe(true);
    expect(emits).toEqual([0]);
  });

  it("keeps a delivered listing a concluded attempt too - the weaker claim never disagrees", async () => {
    // The control for the case above: `hasConcludedDiscovery()` is weaker than
    // `hasSettledFleet()` in every state, never stronger, so no caller can
    // read fleet membership out of it by accident.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.hasSettledFleet()).toBe(true);
    expect(directory.hasConcludedDiscovery()).toBe(true);
  });

  it("un-concludes with the settled fleet when a fetch comes back signed-out", async () => {
    // `signed-out` is the fetcher reporting it had no bearer to ask WITH, so
    // nothing was asked and nothing concluded. Both flags withdraw together;
    // treating it as a conclusion would narrate a failure over auth that is
    // merely still settling - the same lie from the other direction.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "signed-out" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.hasConcludedDiscovery()).toBe(true);

    await directory.refresh();

    expect(directory.hasConcludedDiscovery()).toBe(false);
    expect(directory.hasSettledFleet()).toBe(false);
  });

  it("lists no computers until the list is read, though this machine is there", async () => {
    const { fetcher } = queuedFetcher([{ kind: "failed" }]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(localSnapshot),
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(await directory.list()).toHaveLength(1);
    expect(directory.listedEntries()).toBeNull();
  });

  it("lists this machine without an owner after an answer with no row for it, and with the owner of its row after one that has it", async () => {
    const owner: HostOwnerPrincipal = {
      kind: "team",
      id: "team-a",
      name: "Alpha",
    };
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [] },
      {
        kind: "hosts",
        entries: [
          { ...mockRemoteHostEntry, hostId: localSnapshot.hostId, owner },
        ],
      },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(localSnapshot),
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    const unclaimed = directory.listedEntries();
    expect(unclaimed).toMatchObject([
      { hostId: localSnapshot.hostId, owner: null },
    ]);
    expect(directory.listedEntries()).toBe(unclaimed);

    await directory.refresh();

    expect(directory.listedEntries()).toMatchObject([
      { hostId: localSnapshot.hostId, owner },
    ]);
  });

  it("lists no computers again once a fetch comes back signed-out", async () => {
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "signed-out" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(localSnapshot),
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    expect(directory.listedEntries()).toHaveLength(2);

    await directory.refresh();

    expect(directory.listedEntries()).toBeNull();
  });

  it("lists no computers for another account until its own list is read, though that has the same rows", async () => {
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "hosts", entries: [mockRemoteHostEntry] },
    ]);
    let identity = "user-a";
    const directory = makeDirectory({
      authContextId: () => identity,
      credentialGeneration: null,
      runnerHost: makeHost(localSnapshot),
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    expect(directory.listedEntries()).toHaveLength(2);

    identity = "user-b";

    expect(directory.listedEntries()).toBeNull();

    await directory.refresh();

    expect(directory.listedEntries()).toHaveLength(2);
  });

  it("withdraws the settled fleet when a later fetch comes back signed-out", async () => {
    // Same rule as the cardinality arm below: a bearer rotating out is not the
    // registry saying those hosts are gone, so the fleet re-closes rather than
    // presenting its cleared remote set as an answer.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "signed-out" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.hasSettledFleet()).toBe(true);

    await directory.refresh();

    expect(directory.hasSettledFleet()).toBe(false);
  });

  it("un-settles the directory when a later fetch comes back signed-out", async () => {
    // A mid-rotation 401 must not turn a known listing into a claim that
    // the user has no hosts.
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "signed-out" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    expect(directory.getCardinality()).toBe("one");

    const emits: number[] = [];
    directory.onChange((entries) => {
      emits.push(entries.length);
    });
    await directory.refresh();

    expect(directory.getCardinality()).toBe("unknown");
    expect(await directory.list()).toEqual([]);
    expect(emits).toEqual([0]);
  });

  it("publishes one refresh-pending window per in-flight fetch, however many callers ask", async () => {
    const host = makeHost(null);
    const deferred = deferredOutcome();
    let calls = 0;
    const remoteFetcher: RemoteHostFetcher = () => {
      calls += 1;
      return calls === 1
        ? Promise.resolve({ kind: "hosts", entries: [] })
        : deferred.promise;
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher,
    });
    await directory.start();

    const observed: boolean[] = [];
    directory.onRefreshStateChange((refreshing) => {
      observed.push(refreshing);
    });
    expect(directory.isRefreshing()).toBe(false);

    const inFlight = directory.refresh();
    expect(directory.isRefreshing()).toBe(true);
    expect(observed).toEqual([true]);
    // `refresh()` coalesces, so a second caller (a poll tick landing on the
    // user's tap) must not announce a second pending window it cannot end.
    void directory.refresh();
    expect(observed).toEqual([true]);

    deferred.settle({ kind: "hosts", entries: [mockRemoteHostEntry] });
    await inFlight;

    expect(directory.isRefreshing()).toBe(false);
    expect(observed).toEqual([true, false]);
    expect(directory.getCardinality()).toBe("one");
  });

  it("ends the refresh-pending window when the in-flight request is invalidated", async () => {
    // Dropping the in-flight request on a credential rotation is the OTHER way
    // `isRefreshing()` goes false, and the manual Refresh affordance is driven
    // by this subscription alone - without the emit it stays locked in its
    // pending state until the orphaned request happens to settle, which is a
    // fetch timeout away.
    const host = makeHost(null);
    const deferred = deferredOutcome();
    let calls = 0;
    const remoteFetcher: RemoteHostFetcher = () => {
      calls += 1;
      return calls === 1
        ? Promise.resolve({ kind: "hosts", entries: [] })
        : deferred.promise;
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher,
    });
    await directory.start();

    const observed: boolean[] = [];
    directory.onRefreshStateChange((refreshing) => {
      observed.push(refreshing);
    });

    const orphaned = directory.refresh();
    expect(observed).toEqual([true]);

    directory.invalidateInFlightRefresh();
    expect(directory.isRefreshing()).toBe(false);
    expect(observed).toEqual([true, false]);

    // The orphaned request still settles, and must not announce a window it no
    // longer owns as anything other than the current answer.
    deferred.settle({ kind: "hosts", entries: [mockRemoteHostEntry] });
    await orphaned;
    expect(observed).toEqual([true, false, false]);
  });

  it("collapses a REJECTED fetcher into the failed outcome - refresh() resolves, prior remote entries are retained, and the next refresh recovers", async () => {
    const host = makeHost(localSnapshot);
    const calls = { count: 0 };
    const fetcher: RemoteHostFetcher = () => {
      calls.count += 1;
      if (calls.count === 1) {
        return Promise.resolve({
          kind: "hosts",
          entries: [rememberedRemoteHostEntry],
        });
      }
      if (calls.count === 2) {
        return Promise.reject(new Error("ipc bridge rejected"));
      }
      return Promise.resolve({
        kind: "hosts",
        entries: [rememberedRemoteHostEntry, secondRemoteHostEntry],
      });
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    // The rejecting fetch takes the designed failed-outcome path: the promise
    // resolves and the last-known remote entries survive.
    const retained = await directory.refresh();
    expect(retained.map((entry) => entry.hostId)).toContain(
      rememberedRemoteHostEntry.hostId,
    );

    const recovered = await directory.refresh();
    expect(recovered.map((entry) => entry.hostId)).toContain(
      secondRemoteHostEntry.hostId,
    );
  });

  it("a fetcher that rejects on the FIRST refresh still lets start() resolve instead of tearing the host runtime down", async () => {
    const host = makeHost(localSnapshot);
    const calls = { count: 0 };
    const fetcher: RemoteHostFetcher = () => {
      calls.count += 1;
      if (calls.count === 1) {
        return Promise.reject(new Error("ipc bridge rejected at startup"));
      }
      return Promise.resolve({
        kind: "hosts",
        entries: [rememberedRemoteHostEntry],
      });
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    await expect(directory.start()).resolves.toBeUndefined();

    // The service is fully operational afterwards: the next refresh merges
    // the remote entries as usual.
    const entries = await directory.refresh();
    expect(entries.map((entry) => entry.hostId)).toContain(
      rememberedRemoteHostEntry.hostId,
    );
  });

  it("refreshes the local entry when the runner emits an update", async () => {
    const host = makeHost(null);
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

    host.setLocalHost(localSnapshot);
    host.setLocalHost(null);

    expect(changes).toEqual([
      { count: 1, hasLocal: true },
      { count: 0, hasLocal: false },
    ]);
  });

  it("forgets a sign-in report on host stop, restart or address change", async () => {
    const host = makeHost(localSnapshot);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();
    const computer = localHostCredential(localSnapshot.hostId);
    const report = () =>
      useHostCredentialStatusStore.getState().reports[localSnapshot.hostId];
    computer.report("needs-reauth", false);
    host.setLocalHost({ ...localSnapshot, displayName: "renamed" });
    expect(report()).toBeDefined();
    host.setLocalHost(null);
    expect(report()).toBeUndefined();
    host.setLocalHost(localSnapshot);
    computer.report("needs-reauth", false);
    host.setLocalHost({ ...localSnapshot, pid: localSnapshot.pid + 1 });
    expect(report()).toBeUndefined();
    computer.report("needs-reauth", false);
    host.setLocalHost({
      ...localSnapshot,
      pid: localSnapshot.pid + 1,
      websocketUrl: "ws://127.0.0.1:4918/rpc",
    });
    expect(report()).toBeUndefined();
  });

  it("makes a new released-host instance when the local host id is published under another pid, and not for the same pid", async () => {
    const host = makeHost(localSnapshot);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();
    const first = processReleasedHosts.currentInstance(localSnapshot.hostId);

    host.setLocalHost({ ...localSnapshot, displayName: "renamed" });
    expect(processReleasedHosts.isCurrent(first)).toBe(true);

    host.setLocalHost({ ...localSnapshot, pid: localSnapshot.pid + 1 });
    expect(processReleasedHosts.isCurrent(first)).toBe(false);
    // An answer the first process's socket delivers now marks nothing.
    processReleasedHosts.refusedNamingReason(first, false);
    expect(processReleasedHosts.namedReason(localSnapshot.hostId)).toBe(false);
  });

  it("reflects the current local snapshot even when start() runs after the host already has one", async () => {
    // Mirrors the desktop-bridge timing where the preload has captured the
    // current snapshot before `gui-app` starts the directory service. The
    // service must observe the replay emitted by `onLocalHostChange` on
    // subscribe and list the local entry immediately - without any separate
    // `getLocalHost()` accessor.
    const host = makeHost(null);
    host.setLocalHost(localSnapshot);

    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: null,
    });
    await directory.start();

    const entries = await directory.list();
    expect(entries).toHaveLength(1);
    expect(entries[0].hostId).toBe(localSnapshot.hostId);
    expect(directory.getLocalEntry()?.hostId).toBe(localSnapshot.hostId);
  });

  it("resolves entries by id across local and remote", async () => {
    const host = makeHost(localSnapshot);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: () =>
        Promise.resolve({ kind: "hosts", entries: [mockRemoteHostEntry] }),
    });
    await directory.start();

    expect(directory.findById(localSnapshot.hostId)?.kind).toBe("local");
    expect(directory.findById(mockRemoteHostEntry.hostId)?.kind).toBe("remote");
    expect(directory.findById("missing")).toBeNull();
  });

  it("polls remote hosts every 15s while visible", async () => {
    vi.useFakeTimers();
    const host = makeHost(null);
    let remoteEntries: readonly HostDirectoryEntry[] = [];
    let fetchCalls = 0;
    const fetcher: RemoteHostFetcher = () => {
      fetchCalls += 1;
      return Promise.resolve({ kind: "hosts", entries: remoteEntries });
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    await directory.start();
    expect(fetchCalls).toBe(1);
    expect(await directory.list()).toEqual([]);

    remoteEntries = [mockRemoteHostEntry];
    await vi.advanceTimersByTimeAsync(HOST_DIRECTORY_REFRESH_POLL_MS);

    expect(fetchCalls).toBe(2);
    expect(directory.findById(mockRemoteHostEntry.hostId)).not.toBeNull();
  });

  it("pauses interval refreshes while hidden and refreshes immediately on visibility return", async () => {
    vi.useFakeTimers();
    setDocumentHidden(false);
    const host = makeHost(null);
    let remoteEntries: readonly HostDirectoryEntry[] = [];
    let fetchCalls = 0;
    const fetcher: RemoteHostFetcher = () => {
      fetchCalls += 1;
      return Promise.resolve({ kind: "hosts", entries: remoteEntries });
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    await directory.start();
    setDocumentHidden(true);
    remoteEntries = [mockRemoteHostEntry];

    await vi.advanceTimersByTimeAsync(HOST_DIRECTORY_REFRESH_POLL_MS * 2);

    expect(fetchCalls).toBe(1);
    expect(directory.findById(mockRemoteHostEntry.hostId)).toBeNull();

    setDocumentHidden(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await flushPromises();

    expect(fetchCalls).toBe(2);
    expect(directory.findById(mockRemoteHostEntry.hostId)).not.toBeNull();
  });

  it("rearms the poll interval on a visibility-triggered refresh instead of also firing the stale pre-hidden schedule", async () => {
    vi.useFakeTimers();
    setDocumentHidden(false);
    const host = makeHost(null);
    let fetchCalls = 0;
    const fetcher: RemoteHostFetcher = () => {
      fetchCalls += 1;
      return Promise.resolve({ kind: "hosts", entries: [] });
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    await directory.start();
    expect(fetchCalls).toBe(1);

    // Hide then show partway through the poll window - fireOnShow refreshes
    // once and rearms the interval from this point.
    await vi.advanceTimersByTimeAsync(HOST_DIRECTORY_REFRESH_POLL_MS / 2);
    setDocumentHidden(true);
    setDocumentHidden(false);
    await flushPromises();
    expect(fetchCalls).toBe(2);

    // The stale pre-reset schedule would have fired here too; the rearmed
    // schedule must not fire until a full window from the resume point.
    await vi.advanceTimersByTimeAsync(HOST_DIRECTORY_REFRESH_POLL_MS / 2 + 1);
    expect(fetchCalls).toBe(2);

    await vi.advanceTimersByTimeAsync(HOST_DIRECTORY_REFRESH_POLL_MS / 2);
    expect(fetchCalls).toBe(3);
  });

  it("does not notify onChange when a poll delivers a field-identical snapshot, and still notifies when one actually changes", async () => {
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      // Fresh objects with identical fields must not wake every consumer
      // or remount terminals through the reachability gate.
      { kind: "hosts", entries: [{ ...mockRemoteHostEntry }] },
      {
        kind: "hosts",
        entries: [{ ...mockRemoteHostEntry, label: "Renamed" }],
      },
      { kind: "hosts", entries: [mockRemoteHostEntry, secondRemoteHostEntry] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    const observed: Array<readonly HostDirectoryEntry[]> = [];
    directory.onChange((entries) => {
      observed.push(entries);
    });

    await directory.refresh();
    expect(observed).toEqual([]);

    // A changed FIELD on the same host must still reach every consumer -
    // without this leg a "never emit" regression would pass the case above.
    await directory.refresh();
    expect(observed).toHaveLength(1);
    expect(observed[0]?.[0]?.label).toBe("Renamed");

    // As must a changed set of hosts.
    await directory.refresh();
    expect(observed).toHaveLength(2);
    expect(observed[1]).toHaveLength(2);
  });

  // The rotation sweep depends on key-only changes emitting here.
  // Its own tests use a directory double and cannot catch a missed emit.
  // The REAL projection (`hostListItemToDirectoryEntry`), not a hand-built
  // `RemoteHostDirectoryEntry`, so a change to what the projector reads as
  // "the key" is caught here too.
  it("fans out onChange when a poll's ONLY change is a remote entry's public key", async () => {
    const item = {
      hostId: "rotating-registry-host",
      displayName: "Rotating Registry Host",
      platform: "Ubuntu",
      kind: "personal",
      publicKey: "pk-generation-1",
      createdAt: "2026-07-01T12:00:00.000Z",
      status: {
        connectivity: "connectable",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.4.2",
        lastSeenAt: "2026-07-03T12:00:00.000Z",
      },
      updatePolicy: "manual",
    } as const;
    const relayUrl = "wss://relay.example.test/attach";
    const beforeRotation = hostListItemToDirectoryEntry(item, relayUrl);
    // Same row in every other respect - `connectable`, so the derived
    // unavailability verdict and the relay-fuse-grace flag (always `false`
    // off `offline`) cannot be what moves the comparison. Only `publicKey`
    // differs between the two projections below.
    const afterRotation = hostListItemToDirectoryEntry(
      { ...item, publicKey: "pk-generation-2" },
      relayUrl,
    );
    expect(
      isRemoteHostDirectoryEntry(beforeRotation) &&
        isRemoteHostDirectoryEntry(afterRotation) &&
        beforeRotation.label === afterRotation.label &&
        beforeRotation.kind === afterRotation.kind &&
        beforeRotation.websocketUrl === afterRotation.websocketUrl &&
        beforeRotation.version === afterRotation.version &&
        beforeRotation.transportDialability ===
          afterRotation.transportDialability &&
        beforeRotation.relayFuseGrace === afterRotation.relayFuseGrace,
    ).toBe(true);

    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [beforeRotation] },
      { kind: "hosts", entries: [afterRotation] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    const observed: Array<readonly HostDirectoryEntry[]> = [];
    directory.onChange((entries) => {
      observed.push(entries);
    });

    await directory.refresh();

    expect(observed).toHaveLength(1);
    const emitted = observed[0]?.find(
      (entry) => entry.hostId === "rotating-registry-host",
    );
    expect(
      emitted !== undefined && isRemoteHostDirectoryEntry(emitted)
        ? emitted.publicKey
        : null,
    ).toBe("pk-generation-2");
  });

  it("notifies onChange when a poll adds a host even though the previously emitted entries are unchanged", async () => {
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "hosts", entries: [mockRemoteHostEntry, secondRemoteHostEntry] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    const observed: Array<readonly HostDirectoryEntry[]> = [];
    directory.onChange((entries) => {
      observed.push(entries);
    });

    await directory.refresh();

    expect(observed).toHaveLength(1);
    expect(observed[0]?.map((entry) => entry.hostId)).toEqual([
      mockRemoteHostEntry.hostId,
      secondRemoteHostEntry.hostId,
    ]);
  });

  it("keeps the no-change emit suppression armed against the LAST EMITTED snapshot, not the last poll", async () => {
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      {
        kind: "hosts",
        entries: [{ ...mockRemoteHostEntry, label: "Renamed" }],
      },
      {
        kind: "hosts",
        entries: [{ ...mockRemoteHostEntry, label: "Renamed" }],
      },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    const observed: Array<readonly HostDirectoryEntry[]> = [];
    directory.onChange((entries) => {
      observed.push(entries);
    });

    // Change, then hold. The second poll re-delivers the CHANGED value, which
    // is now the emitted baseline - it must not emit a second time.
    await directory.refresh();
    await directory.refresh();

    expect(observed).toHaveLength(1);
  });

  it("notifies onChange when an offline row's ONLY change is its relay-fuse grace aging past the cap", async () => {
    // The registry row itself never changes: same host, same `offline`
    // verdict, same `lastSeenAt`. What changes is the clock - the projection
    // recomputes `relayFuseGrace` from recency on every fetch, so once
    // `lastSeenAt` ages past RELAY_FUSE_MAX_ATTACH_MS the flag flips while
    // every other compared field (including the derived verdict) stays
    // identical. Swallowing that emission left every consumer holding
    // `relayFuseGrace: true` forever - recovery dials permitted indefinitely
    // past the documented 4h cap.
    const lastSeenAt = "2026-07-03T12:00:00.000Z";
    const lastSeenMs = Date.parse(lastSeenAt);
    const item = {
      hostId: "fuse-aging-host",
      displayName: "Fuse Aging Host",
      platform: "Ubuntu",
      kind: "personal",
      publicKey: "pk-fuse-aging-host",
      createdAt: "2026-07-01T12:00:00.000Z",
      status: {
        connectivity: "offline",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.4.2",
        lastSeenAt,
      },
      updatePolicy: "manual",
    } as const;
    // The SAME registry row projected at two moments, by the REAL projection
    // (not hand-flipped flags): one minute after last-seen, then one tick
    // past the fuse cap.
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValue(lastSeenMs + 60_000);
    const inGrace = hostListItemToDirectoryEntry(
      item,
      "wss://relay.example.test/attach",
    );
    nowSpy.mockReturnValue(lastSeenMs + RELAY_FUSE_MAX_ATTACH_MS + 1);
    const aged = hostListItemToDirectoryEntry(
      item,
      "wss://relay.example.test/attach",
    );
    nowSpy.mockRestore();
    expect(inGrace.relayFuseGrace).toBe(true);
    expect(aged.relayFuseGrace).toBe(false);

    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [inGrace] },
      { kind: "hosts", entries: [aged] },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    const observed: Array<readonly HostDirectoryEntry[]> = [];
    directory.onChange((entries) => {
      observed.push(entries);
    });

    await directory.refresh();

    expect(observed).toHaveLength(1);
    const emitted = observed[0]?.find(
      (entry) => entry.hostId === "fuse-aging-host",
    );
    expect(
      emitted !== undefined && isRemoteHostDirectoryEntry(emitted)
        ? emitted.relayFuseGrace
        : null,
    ).toBe(false);
  });

  it("retains the last-known remote entries when a refresh fails (T20 / audit P4)", async () => {
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "failed" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();

    await directory.refresh();

    expect(await directory.list()).toHaveLength(1);
  });

  it("clears remote entries when a refresh reports signed-out", async () => {
    const host = makeHost(null);
    const { fetcher } = queuedFetcher([
      { kind: "hosts", entries: [mockRemoteHostEntry] },
      { kind: "signed-out" },
    ]);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });
    await directory.start();
    expect(await directory.list()).toHaveLength(1);

    await directory.refresh();

    expect(await directory.list()).toEqual([]);
  });

  it("coalesces concurrent refresh() calls onto a single fetch", async () => {
    const host = makeHost(null);
    let calls = 0;
    const pending: {
      resolve: ((outcome: RemoteHostFetchOutcome) => void) | null;
    } = { resolve: null };
    const fetcher: RemoteHostFetcher = () => {
      calls += 1;
      return new Promise<RemoteHostFetchOutcome>((resolve) => {
        pending.resolve = resolve;
      });
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    const startPromise = directory.start();
    const refreshA = directory.refresh();
    const refreshB = directory.refresh();

    expect(calls).toBe(1);
    pending.resolve?.({ kind: "hosts", entries: [mockRemoteHostEntry] });

    await Promise.all([startPromise, refreshA, refreshB]);

    expect(calls).toBe(1);
    expect(await directory.list()).toHaveLength(1);
  });

  it("coalesces overlapping explicit and interval refresh triggers onto a single fetch", async () => {
    vi.useFakeTimers();
    const host = makeHost(null);
    let calls = 0;
    const pending: {
      resolve: ((outcome: RemoteHostFetchOutcome) => void) | null;
    } = { resolve: null };
    const fetcher: RemoteHostFetcher = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({ kind: "hosts", entries: [] });
      }
      return new Promise<RemoteHostFetchOutcome>((resolve) => {
        pending.resolve = resolve;
      });
    };
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      remoteFetcher: fetcher,
    });

    await directory.start();
    const explicitRefresh = directory.refresh();
    expect(calls).toBe(2);

    await vi.advanceTimersByTimeAsync(HOST_DIRECTORY_REFRESH_POLL_MS);
    expect(calls).toBe(2);

    pending.resolve?.({ kind: "hosts", entries: [mockRemoteHostEntry] });
    await explicitRefresh;
    await flushPromises();

    expect(calls).toBe(2);
    expect(await directory.list()).toHaveLength(1);
  });

  describe("machine-owned host id vs the registry twin", () => {
    /**
     * The registry also lists this machine's own host. During a local restart
     * (reinstall/update) the local snapshot is null, so the registry's
     * remote-kind twin - "available" by presence lease, dialable on paper, but
     * reached through the relay - is the only entry carrying that id. Binding
     * it renders the dead-end unavailable card and disables the local
     * provisioning lifecycle.
     */
    const ownRegistryTwin: HostDirectoryEntry = {
      hostId: localSnapshot.hostId,
      label: "hardiks-macbook",
      kind: "remote",
      websocketUrl: "wss://relay.traycer.invalid/attach",
      version: "1.2.2",
      transportDialability: "dialable",
    };

    it("presents the machine's own registry twin as a non-dialable local entry", async () => {
      window.localStorage.setItem(
        LAST_LOCAL_HOST_ID_STORAGE_KEY,
        localSnapshot.hostId,
      );
      const host = makeHost(null);
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () =>
          Promise.resolve({
            kind: "hosts",
            entries: [ownRegistryTwin, secondRemoteHostEntry],
          }),
      });
      await directory.start();

      const entries = await directory.list();
      expect(entries).toHaveLength(2);
      // `kind: local` keeps `localTarget` true so the provisioning/Retry card
      // stays reachable; `websocketUrl: null` is what refuses the relay.
      expect(entries[0]).toEqual({
        hostId: localSnapshot.hostId,
        label: "hardiks-macbook",
        kind: "local",
        owner: null,
        websocketUrl: null,
        version: "1.2.2",
        // Not the twin's presence lease: `not-dialable` is the truth, and it
        // is what leaves a `not-dialable -> dialable` edge for dialability
        // subscribers (e.g. landing-terminal tombstone recovery) when the real
        // host finally publishes.
        transportDialability: "not-dialable",
      });
      expect(entries[1]).toEqual(secondRemoteHostEntry);
    });

    it("re-covers the id through the local arm the moment the host publishes", async () => {
      window.localStorage.setItem(
        LAST_LOCAL_HOST_ID_STORAGE_KEY,
        localSnapshot.hostId,
      );
      const host = makeHost(null);
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () =>
          Promise.resolve({ kind: "hosts", entries: [ownRegistryTwin] }),
      });
      await directory.start();
      expect((await directory.list())[0].websocketUrl).toBeNull();

      host.setLocalHost(localSnapshot);

      const entries = await directory.list();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        hostId: localSnapshot.hostId,
        kind: "local",
        websocketUrl: localSnapshot.websocketUrl,
      });
    });

    it("learns the machine's host id from the live snapshot and persists it across launches", async () => {
      const firstLaunchHost = makeHost(localSnapshot);
      const firstLaunch = makeDirectory({
        runnerHost: firstLaunchHost,
        authContextId: null,
        credentialGeneration: null,
        localHostIdSeeder: null,
        remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      });
      await firstLaunch.start();
      expect(window.localStorage.getItem(LAST_LOCAL_HOST_ID_STORAGE_KEY)).toBe(
        localSnapshot.hostId,
      );

      // Next launch: the host is still restarting (no snapshot), but the
      // learned id already neutralises the registry twin.
      const secondLaunchHost = makeHost(null);
      const secondLaunch = makeDirectory({
        runnerHost: secondLaunchHost,
        authContextId: null,
        credentialGeneration: null,
        localHostIdSeeder: null,
        remoteFetcher: () =>
          Promise.resolve({ kind: "hosts", entries: [ownRegistryTwin] }),
      });
      await secondLaunch.start();
      expect((await secondLaunch.list())[0]).toMatchObject({
        kind: "local",
        websocketUrl: null,
      });
    });

    /**
     * Regression: the FIRST launch of the build that
     * introduced the persisted key has nothing stored, and that launch is
     * exactly the reinstall this guard exists for - the host is down, so no
     * snapshot seeds it either. Without the shell's durable pid metadata the
     * twin would go unrecognised on the one launch that needed it most.
     */
    it("seeds the id from the shell's pid metadata when nothing is persisted yet", async () => {
      expect(
        window.localStorage.getItem(LAST_LOCAL_HOST_ID_STORAGE_KEY),
      ).toBeNull();
      const host = new MockRunnerHost({
        signInUrl: "https://auth.traycer.invalid/sign-in",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        lastKnownLocalHostId: localSnapshot.hostId,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      });
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () =>
          Promise.resolve({ kind: "hosts", entries: [ownRegistryTwin] }),
      });
      await directory.start();

      expect((await directory.list())[0]).toMatchObject({
        hostId: localSnapshot.hostId,
        kind: "local",
        websocketUrl: null,
      });
      // Seeding also persists, so the next launch needs no shell round-trip.
      expect(window.localStorage.getItem(LAST_LOCAL_HOST_ID_STORAGE_KEY)).toBe(
        localSnapshot.hostId,
      );
    });

    /**
     * Regression: seeding introduced an await BEFORE
     * the local-host subscription is installed, so a provider unmounting or
     * swapping its runner mid-flight can `dispose()` while nothing is
     * registered. Resuming past that point would install a listener no
     * `dispose()` can remove - an orphan dispatching stale callbacks for the
     * life of the page.
     */
    it("abandons startup when disposed while the shell seed is in flight", async () => {
      let releaseSeed: () => void = () => undefined;
      const host = new MockRunnerHost({
        signInUrl: "https://auth.traycer.invalid/sign-in",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      });
      const seedGate = new Promise<void>((resolve) => {
        releaseSeed = resolve;
      });
      vi.spyOn(host, "getLastKnownLocalHostId").mockImplementation(async () => {
        await seedGate;
        return localSnapshot.hostId;
      });
      const onLocalHostChange = vi.spyOn(host, "onLocalHostChange");
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      });

      const startPromise = directory.start();
      directory.dispose();
      releaseSeed();
      await startPromise;

      expect(onLocalHostChange).not.toHaveBeenCalled();
    });

    /**
     * Regression: the host can be re-enrolled while
     * the renderer is not running. Treating the persisted value as
     * authoritative would neutralise the OBSOLETE twin while this machine's
     * current registry entry stayed remote-kind and relay-dialable.
     */
    it("prefers the shell's id over a stale persisted one after re-enrollment", async () => {
      window.localStorage.setItem(
        LAST_LOCAL_HOST_ID_STORAGE_KEY,
        "stale-host-id-from-a-previous-enrollment",
      );
      const reEnrolledTwin: HostDirectoryEntry = {
        ...ownRegistryTwin,
        hostId: "re-enrolled-host-id",
      };
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: makeHost(null),
        localHostIdSeeder: () => Promise.resolve("re-enrolled-host-id"),
        remoteFetcher: () =>
          Promise.resolve({ kind: "hosts", entries: [reEnrolledTwin] }),
      });
      await directory.start();

      expect((await directory.list())[0]).toMatchObject({
        hostId: "re-enrolled-host-id",
        kind: "local",
        websocketUrl: null,
      });
      expect(window.localStorage.getItem(LAST_LOCAL_HOST_ID_STORAGE_KEY)).toBe(
        "re-enrolled-host-id",
      );
    });

    it("migrates a pinned Settings scope of the old local id on re-enrollment", async () => {
      // The Settings viewing scope is a holder like the persisted and live
      // selections: left behind, it keeps administering the dead registry
      // twin, then reads `vanished` once the twin deregisters.
      window.localStorage.setItem(
        LAST_LOCAL_HOST_ID_STORAGE_KEY,
        localSnapshot.hostId,
      );
      setSettingsHostSelection(localSnapshot.hostId);
      const host = makeHost(localSnapshot);
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      });
      await directory.start();

      host.setLocalHost({
        ...localSnapshot,
        hostId: "re-enrolled-host-id",
      });
      await flushPromises();

      expect(settingsHostSelection()?.hostId ?? null).toBe(
        "re-enrolled-host-id",
      );
    });

    it("leaves a genuine remote Settings pin unchanged on re-enrollment", async () => {
      window.localStorage.setItem(
        LAST_LOCAL_HOST_ID_STORAGE_KEY,
        localSnapshot.hostId,
      );
      setSettingsHostSelection("some-other-remote-host");
      const host = makeHost(localSnapshot);
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      });
      await directory.start();

      host.setLocalHost({
        ...localSnapshot,
        hostId: "re-enrolled-host-id",
      });
      await flushPromises();

      expect(settingsHostSelection()?.hostId ?? null).toBe(
        "some-other-remote-host",
      );
    });

    it("leaves other machines' remote hosts untouched", async () => {
      window.localStorage.setItem(
        LAST_LOCAL_HOST_ID_STORAGE_KEY,
        localSnapshot.hostId,
      );
      const host = makeHost(null);
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () =>
          Promise.resolve({
            kind: "hosts",
            entries: [rememberedRemoteHostEntry, secondRemoteHostEntry],
          }),
      });
      await directory.start();

      expect(await directory.list()).toEqual([
        rememberedRemoteHostEntry,
        secondRemoteHostEntry,
      ]);
    });
  });

  describe("identity-scoped refresh (auth context switch mid-flight)", () => {
    it("does not join a new identity's mandatory refresh to a stale identity's in-flight promise (the reviewer's P0 probe)", async () => {
      let currentAccount: string | null = "account-a";
      const { fetcher, callCount, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => currentAccount,
        credentialGeneration: null,
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      // Account A's poll goes in flight and does not resolve yet.
      const aRefresh = directory.refresh();
      expect(callCount()).toBe(1);

      // A second caller still under A, while A's flight is pending, DOES join
      // - same identity, same memo slot. No new fetcher call.
      const aRefreshJoined = directory.refresh();
      expect(callCount()).toBe(1);

      // The account switch. B's refresh must NOT join A's still-pending
      // flight just because one is in flight - the memo is keyed by identity,
      // not by "is anything in flight".
      currentAccount = "account-b";
      const bRefresh = directory.refresh();
      expect(callCount()).toBe(2);

      resolve(1, { kind: "hosts", entries: [accountBHostEntry] });
      await bRefresh;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);

      // A third caller under B, after B's own flight has settled and cleared
      // its slot, gets a fresh fetch - proving the slot was cleared by B's OWN
      // settle, not left dangling or falsely reused.
      const bRefreshAgain = directory.refresh();
      expect(callCount()).toBe(3);
      resolve(2, { kind: "hosts", entries: [accountBHostEntry] });
      await bRefreshAgain;

      // Let A's stale flight resolve too, late, so nothing is left dangling.
      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      await aRefresh;
      await aRefreshJoined;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);
    });

    it("discards a refresh that resolves after the identity has moved on, even though it started legally", async () => {
      let currentAccount: string | null = "account-a";
      const { fetcher, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => currentAccount,
        credentialGeneration: null,
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      // A's refresh starts legally - A is current when it is issued.
      const aRefresh = directory.refresh();

      // The switch happens while A's fetch is still in flight.
      currentAccount = "account-b";
      const bRefresh = directory.refresh();

      // B's refresh resolves and commits FIRST.
      resolve(1, { kind: "hosts", entries: [accountBHostEntry] });
      await bRefresh;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);

      // A's fetch NOW resolves - after the switch, carrying A's hosts. A
      // keyed memo alone would not stop this: `performRefresh` must re-check
      // the identity at commit time and discard the write, because the read
      // was issued for an identity that is no longer current.
      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      await aRefresh;

      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);
    });

    it("drops a previous account's retained hosts when the new identity's first read fails", async () => {
      let currentAccount: string | null = "account-a";
      const { fetcher, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => currentAccount,
        credentialGeneration: null,
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      // Account A commits its directory.
      const aRefresh = directory.refresh();
      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      await aRefresh;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
      ]);

      // Direct A -> B switch; B's FIRST read fails. "Retain last-known on
      // failure" is only safe for the SAME identity - keeping the list here
      // would show A's machines (and keep A's selection bindable) under B's
      // signed-in session until some later read happened to succeed.
      currentAccount = "account-b";
      const bRefresh = directory.refresh();
      resolve(1, { kind: "failed" });
      await bRefresh;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([]);

      // A later successful read populates B's own list...
      const bRetry = directory.refresh();
      resolve(2, { kind: "hosts", entries: [accountBHostEntry] });
      await bRetry;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);

      // ...and a same-identity blip keeps its retention semantics: B's next
      // failure retains B's list, exactly as before.
      const bBlip = directory.refresh();
      resolve(3, { kind: "failed" });
      await bBlip;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);
    });

    it("un-settles the directory when it drops a previous account's hosts", async () => {
      // The drop empties the directory without the registry having answered
      // for the NEW identity, so the emptiness is `unknown` - the searching
      // surface - not `zero`. Reporting `zero` here tells an account that has
      // never been read that it owns no hosts, which is the same lie the
      // unknown state exists to prevent, reached through the identity door.
      let currentAccount: string | null = "account-a";
      const { fetcher, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => currentAccount,
        credentialGeneration: null,
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      const aRefresh = directory.refresh();
      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      await aRefresh;
      expect(directory.getCardinality()).toBe("one");

      const emits: number[] = [];
      directory.onChange((entries) => {
        emits.push(entries.length);
      });

      currentAccount = "account-b";
      const bRefresh = directory.refresh();
      resolve(1, { kind: "failed" });
      await bRefresh;

      expect(directory.getCardinality()).toBe("unknown");
      // The gate moves between two surfaces over a directory that is empty
      // either way, so the snapshot-equality guard must not swallow the emit
      // that redraws it.
      expect(emits).toEqual([0]);

      const bRetry = directory.refresh();
      resolve(2, { kind: "hosts", entries: [accountBHostEntry] });
      await bRetry;
      expect(directory.getCardinality()).toBe("one");
    });

    it("un-settles the directory when the previous account owned no hosts at all", async () => {
      // The empty-list boundary. An account that legitimately owns NOTHING
      // commits `{hosts: []}`: there are no rows to drop, so a reset keyed on
      // row count never runs - and its OBSERVATION survives into the next
      // account, which then reads an unanswered registry as "you own no
      // hosts". The observed listing is foreign state exactly as the rows are.
      let currentAccount: string | null = "account-a";
      const { fetcher, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => currentAccount,
        credentialGeneration: null,
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      const aRefresh = directory.refresh();
      resolve(0, { kind: "hosts", entries: [] });
      await aRefresh;
      expect(directory.getCardinality()).toBe("zero");

      const emits: number[] = [];
      directory.onChange((entries) => {
        emits.push(entries.length);
      });

      currentAccount = "account-b";
      const bRefresh = directory.refresh();
      resolve(1, { kind: "failed" });
      await bRefresh;

      expect(directory.getCardinality()).toBe("unknown");
      // Nothing about the snapshot moved - it was empty before and after - so
      // the redraw depends entirely on the un-observe emitting on its own.
      expect(emits).toEqual([0]);

      const bRetry = directory.refresh();
      resolve(2, { kind: "hosts", entries: [accountBHostEntry] });
      await bRetry;
      expect(directory.getCardinality()).toBe("one");
    });

    it("does not let an old-bearer 401 clear the directory under a new identity", async () => {
      let currentAccount: string | null = "account-a";
      const { fetcher, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => currentAccount,
        credentialGeneration: null,
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      // A's fetch is in flight when the switch happens.
      const aRefresh = directory.refresh();
      currentAccount = "account-b";
      const bRefresh = directory.refresh();

      // B's refresh legitimately loads B's hosts.
      resolve(1, { kind: "hosts", entries: [accountBHostEntry] });
      await bRefresh;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);

      // A's expired bearer earns a 401 - `signed-out` - and resolves late,
      // after the switch. Without the commit guard this clears the directory
      // exactly as a successful empty `hosts` result would, erasing the list
      // B had just legitimately loaded.
      resolve(0, { kind: "signed-out" });
      await aRefresh;

      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountBHostEntry.hostId,
      ]);
    });
  });

  describe("credential-scoped destructive commits (same-user bearer rotation)", () => {
    // The counter these fence on is the REAL one, driven by a real rotation
    // through `DefaultRequestContextProvider` — not a local variable the test
    // increments where it thinks a rotation would be.
    //
    // An identity counter misses same-user rotations. See
    // auth-era-composition.test.ts for AuthService through fetch coverage.
    function signedInProvider(): DefaultRequestContextProvider {
      const provider = new DefaultRequestContextProvider({
        origin: "renderer",
      });
      const user = createAuthenticatedUserFixture({});
      (user.user as { id: string }).id = "account-a";
      provider.setSignedIn({
        user,
        bearerToken: "bearer-a1",
        operationId: undefined,
        externalAbortSignal: undefined,
      });
      return provider;
    }

    it("drops the in-flight refresh on rotation (a fresh fetcher call, not a join) and fences the old bearer's late sign-out clear by the exact credential", async () => {
      const provider = signedInProvider();
      const { fetcher, callCount, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => "account-a",
        credentialGeneration: () => provider.getCredentialGeneration(),
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      // Prime the directory with a legitimately loaded host so a wrongful
      // clear below is observable.
      const primed = directory.refresh();
      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      await primed;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
      ]);

      // The old bearer's poll goes in flight and does not resolve yet.
      const oldBearerPoll = directory.refresh();
      expect(callCount()).toBe(2);

      // Rotation: same user, new credential, through the real provider - the
      // generation moves because a bearer was replaced, not because the test
      // said so. `HostRuntime.onBearerRotated` drops the in-flight memo: a
      // joined promise from the OLD bearer must not satisfy a caller under
      // the new one.
      directory.invalidateInFlightRefresh();
      provider.rotateCurrentBearer({
        userId: "account-a",
        bearerToken: "bearer-a2",
      });

      // A refresh issued right after rotation must be a NEW fetcher call,
      // not a join onto the old bearer's dropped flight - proving the memo
      // was actually cleared, not merely rekeyed.
      const newBearerPoll = directory.refresh();
      expect(callCount()).toBe(3);
      resolve(2, { kind: "hosts", entries: [accountAHostEntry] });
      await newBearerPoll;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
      ]);

      // The old bearer's poll NOW resolves, late, with the 401 its expired
      // token earned. The user id still matches ("account-a" throughout), so
      // a user-id-only fence would let this clear the directory the new
      // credential just legitimately filled. The credential fence must
      // discard it instead: the generation this refresh was issued under no
      // longer matches the one the rotation left behind.
      resolve(1, { kind: "signed-out" });
      await oldBearerPoll;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
      ]);
    });

    it("does not let a caller in a NEW credential era join a request issued in the old one, even with the memo left in place", async () => {
      const provider = signedInProvider();
      const { fetcher, callCount, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => "account-a",
        credentialGeneration: () => provider.getCredentialGeneration(),
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      const oldEraRefresh = directory.refresh();
      expect(callCount()).toBe(1);

      // Deliberately NOT calling `invalidateInFlightRefresh()` - that is the
      // runtime's rotation hook, and this asserts the memo KEY on its own.
      // Both guards cover this, and either alone is enough; the key is what
      // holds if a future caller reaches the directory without going through
      // the rotation listener.
      provider.rotateCurrentBearer({
        userId: "account-a",
        bearerToken: "bearer-a2",
      });

      const newEraRefresh = directory.refresh();
      expect(callCount()).toBe(2);

      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      resolve(1, { kind: "hosts", entries: [accountAHostEntry] });
      await Promise.all([oldEraRefresh, newEraRefresh]);
    });

    it("still commits a constructive (hosts) outcome that resolves after a mid-flight rotation, when nothing newer has landed - a valid answer beats a stale directory", async () => {
      const provider = signedInProvider();
      const { fetcher, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => "account-a",
        credentialGeneration: () => provider.getCredentialGeneration(),
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      // Issued under the pre-rotation generation, and deliberately NOT dropped
      // by `invalidateInFlightRefresh()` here - this is the case the asymmetry
      // is about: a rotation happens while this refresh is in flight, but it
      // still describes the right account's hosts, so it must not be fenced
      // the way a `signed-out` clear is. (The ordering watermark does not bite
      // either: no newer-generation commit has landed for it to be beneath.)
      const inFlight = directory.refresh();
      provider.rotateCurrentBearer({
        userId: "account-a",
        bearerToken: "bearer-a2",
      });
      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      await inFlight;

      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
      ]);
    });

    it("discards a constructive (hosts) outcome that resolves AFTER a newer credential's refresh already committed - reordered reads must not overwrite the newer list", async () => {
      const provider = signedInProvider();
      const { fetcher, callCount, resolve } = deferredFetcher();
      const directory = makeDirectory({
        authContextId: () => "account-a",
        credentialGeneration: () => provider.getCredentialGeneration(),
        runnerHost: makeHost(null),
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
      });

      // The old bearer's poll goes in flight and stalls (a slow response is
      // all the reorder needs).
      const oldBearerPoll = directory.refresh();
      expect(callCount()).toBe(1);

      // Same-user rotation through the real provider, with the runtime's
      // rotation hook dropping the in-flight memo - the same sequence the
      // destructive-fence test drives.
      directory.invalidateInFlightRefresh();
      provider.rotateCurrentBearer({
        userId: "account-a",
        bearerToken: "bearer-a2",
      });

      // The post-rotation refresh races ahead and commits FIRST, and its list
      // is genuinely newer: a second host registered between the two reads.
      const newBearerPoll = directory.refresh();
      expect(callCount()).toBe(2);
      resolve(1, {
        kind: "hosts",
        entries: [accountAHostEntry, accountBHostEntry],
      });
      await newBearerPoll;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
        accountBHostEntry.hostId,
      ]);

      // NOW the old bearer's read resolves - constructive, same user, but a
      // snapshot from before the newer commit. An identity-only fence lets it
      // through, silently dropping the newly registered host until the next
      // poll. The ordering watermark must discard it instead.
      resolve(0, { kind: "hosts", entries: [accountAHostEntry] });
      await oldBearerPoll;
      expect((await directory.list()).map((entry) => entry.hostId)).toEqual([
        accountAHostEntry.hostId,
        accountBHostEntry.hostId,
      ]);
    });
  });

  describe("getLocalHostId() (redesign P1.2)", () => {
    it("returns the newly re-enrolled id, not the old one, after adoptLocalHostId runs", async () => {
      const host = makeHost(localSnapshot);
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: null,
      });
      await directory.start();
      expect(directory.getLocalHostId()).toBe(localSnapshot.hostId);

      host.setLocalHost({
        ...localSnapshot,
        hostId: "re-enrolled-host-id",
      });

      expect(directory.getLocalHostId()).toBe("re-enrolled-host-id");
    });
  });

  describe("registry push cadence (redesign P4.1/F22 - shell owns the registry cadence)", () => {
    it("arms NO interval of its own when the shell offers a registry push subscription - F22's one-timer deliverable", async () => {
      const { host } = makeHostWithRegistryPush(null);
      const setIntervalSpy = vi.spyOn(window, "setInterval");
      const directory = makeDirectory({
        authContextId: () => "user-a",
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      });

      await directory.start();

      expect(setIntervalSpy).not.toHaveBeenCalled();
    });

    it("arms the poll interval exactly as before when the shell has no registry cadence (onRegisteredHostsChange returns null - browser/dev, and the mock shell by default)", async () => {
      const host = makeHost(null);
      const setIntervalSpy = vi.spyOn(window, "setInterval");
      const onRegistryPollTick = vi.fn();
      const directory = makeDirectory({
        authContextId: () => "user-a",
        credentialGeneration: () => 1,
        onRegistryPollTick,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      });

      await directory.start();

      expect(setIntervalSpy).toHaveBeenCalledTimes(1);

      // The phone stages the result of its own read. Ticking here would
      // immediately invalidate that query and start another read.
      const release = directory.stageNativeListing(
        { identity: "user-a", credentialGeneration: 1 },
        1,
        [],
      );
      expect(release).not.toBeNull();
      release?.();
      expect(onRegistryPollTick).not.toHaveBeenCalled();
    });

    it("a push with a MATCHING identityKey drives both refresh() and onRegistryPollTick()", async () => {
      const { host, push } = makeHostWithRegistryPush(null);
      let fetchCalls = 0;
      const reads: (DirectoryRead | void)[] = [];
      const fetcher: RemoteHostFetcher = (_era, read) => {
        reads.push(read);
        fetchCalls += 1;
        return Promise.resolve({ kind: "hosts", entries: [] });
      };
      const onRegistryPollTick = vi.fn();
      const directory = makeDirectory({
        authContextId: () => "user-a",
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
        onRegistryPollTick,
      });
      await directory.start();
      const fetchCallsAfterStart = fetchCalls;

      push({ identityKey: "user-a", response: { hosts: [] } });
      await flushPromises();

      expect(fetchCalls).toBe(fetchCallsAfterStart + 1);
      expect(onRegistryPollTick).toHaveBeenCalledTimes(1);
      expect(reads.at(-1)).toBe("registry-directory:ring");
    });

    it("a push arriving while the window is HIDDEN is held, and acted on once when the window becomes visible", async () => {
      // Hidden desktop windows must defer registry fetches even when
      // main supplies the ticks.
      const { host, push } = makeHostWithRegistryPush(null);
      let fetchCalls = 0;
      const reads: (DirectoryRead | void)[] = [];
      const fetcher: RemoteHostFetcher = (_era, read) => {
        reads.push(read);
        fetchCalls += 1;
        return Promise.resolve({ kind: "hosts", entries: [] });
      };
      const onRegistryPollTick = vi.fn();
      const directory = makeDirectory({
        authContextId: () => "user-a",
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
        onRegistryPollTick,
      });
      await directory.start();
      const fetchCallsAfterStart = fetchCalls;

      setDocumentHidden(true);
      push({ identityKey: "user-a", response: { hosts: [] } });
      push({ identityKey: "user-a", response: { hosts: [] } });
      await flushPromises();
      // Nothing while hidden.
      expect(fetchCalls).toBe(fetchCallsAfterStart);
      expect(onRegistryPollTick).not.toHaveBeenCalled();

      // Resume: ONE catch-up, not one per missed push.
      setDocumentHidden(false);
      document.dispatchEvent(new Event("visibilitychange"));
      await flushPromises();
      expect(fetchCalls).toBe(fetchCallsAfterStart + 1);
      expect(onRegistryPollTick).toHaveBeenCalledTimes(1);
      expect(reads.at(-1)).toBe("registry-directory:focus");

      // A resume with nothing missed does nothing.
      document.dispatchEvent(new Event("visibilitychange"));
      await flushPromises();
      expect(fetchCalls).toBe(fetchCallsAfterStart + 1);
    });

    it("a push whose identityKey does NOT match authContextId() drives NEITHER refresh() nor onRegistryPollTick() (cross-account fence)", async () => {
      const { host, push } = makeHostWithRegistryPush(null);
      let fetchCalls = 0;
      const fetcher: RemoteHostFetcher = () => {
        fetchCalls += 1;
        return Promise.resolve({ kind: "hosts", entries: [] });
      };
      const onRegistryPollTick = vi.fn();
      const directory = makeDirectory({
        authContextId: () => "user-a",
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
        onRegistryPollTick,
      });
      await directory.start();
      const fetchCallsAfterStart = fetchCalls;

      push({ identityKey: "user-b", response: { hosts: [] } });
      await flushPromises();

      expect(fetchCalls).toBe(fetchCallsAfterStart);
      expect(onRegistryPollTick).not.toHaveBeenCalled();
    });

    it("a push with identityKey: null while signed out (authContextId() returns null) IS accepted - null is a real account state, not unknown", async () => {
      const { host, push } = makeHostWithRegistryPush(null);
      let fetchCalls = 0;
      const fetcher: RemoteHostFetcher = () => {
        fetchCalls += 1;
        return Promise.resolve({ kind: "signed-out" });
      };
      const onRegistryPollTick = vi.fn();
      const directory = makeDirectory({
        authContextId: () => null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: fetcher,
        onRegistryPollTick,
      });
      await directory.start();
      const fetchCallsAfterStart = fetchCalls;

      push({ identityKey: null, response: { hosts: [] } });
      await flushPromises();

      expect(fetchCalls).toBe(fetchCallsAfterStart + 1);
      expect(onRegistryPollTick).toHaveBeenCalledTimes(1);
    });

    it("dispose() disposes the shell registry-push subscription", async () => {
      const { host, disposeCount } = makeHostWithRegistryPush(null);
      const directory = makeDirectory({
        authContextId: null,
        credentialGeneration: null,
        runnerHost: host,
        localHostIdSeeder: null,
        remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
      });
      await directory.start();
      expect(disposeCount()).toBe(0);

      directory.dispose();

      expect(disposeCount()).toBe(1);
    });
  });
});

/**
 * `start()` asks the shell for this machine's durable host id a single time.
 * The ask crosses an IPC boundary with `retry: false`, its answer is cacheable
 * for a minute, and on a fresh profile there is no persisted fallback - so
 * `null` is an ordinary outcome, and it used to be permanent for the life of
 * the app instance. A null id means `snapshot()` cannot recognise the
 * registry's twin of this machine, so the twin is published verbatim:
 * `kind: "remote"`, relay URL, and whatever its presence lease says. Right
 * after the host was down - precisely when this path runs - that lease reads
 * expired, and the row for the user's own working machine is a remote host
 * marked unavailable. Every chat it owns locks to a published copy, and
 * nothing re-asks.
 *
 * These tests pin CONVERGENCE rather than ordering: whichever input is late,
 * the directory has to arrive at the truth on its own.
 */
describe("HostDirectoryService boot-ordering convergence", () => {
  const LOCAL_HOST_ID = "desktop-pid-123";

  /** The registry's view of THIS machine while its host is down. */
  const expiredOwnTwin: HostDirectoryEntry = {
    hostId: LOCAL_HOST_ID,
    label: "hardiks-macbook",
    kind: "remote",
    websocketUrl: "wss://relay.traycer.invalid/attach",
    version: "1.2.3",
    transportDialability: "not-dialable",
  };

  it("re-asks for this machine's id when the first ask came back null, and stops claiming its own host is a dead remote", async () => {
    // The shell cannot answer yet (host still booting, or the IPC query
    // resolved null and cached it).
    let shellHostId: string | null = null;
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(null),
      remoteFetcher: (): Promise<RemoteHostFetchOutcome> =>
        Promise.resolve({ kind: "hosts", entries: [expiredOwnTwin] }),
      localHostIdSeeder: () => Promise.resolve(shellHostId),
    });

    await directory.start();

    // The latched state: our own machine, presented as an unavailable REMOTE
    // row. Both of `useHostReachability`'s protections miss this shape - the
    // directory is not empty, and the row is not a local one - so it reports
    // `unreachable` and locks the user's chats.
    const beforeReseed = await directory.list();
    expect(beforeReseed).toHaveLength(1);
    expect(beforeReseed[0].kind).toBe("remote");
    expect(beforeReseed[0].transportDialability).toBe("not-dialable");

    // The shell can answer now. Nothing else about the world changed - no new
    // snapshot, no registry change - so only a re-ask can converge this.
    shellHostId = LOCAL_HOST_ID;
    await directory.refresh();

    const afterReseed = await directory.list();
    expect(afterReseed).toHaveLength(1);
    // Recognised as this machine: non-dialable (so nothing can reach for the
    // relay against our own host) and LOCAL, which is the shape
    // `useHostReachability` reads as "not published yet" rather than "dead",
    // and which keeps the local provisioning lifecycle armed.
    expect(afterReseed[0].kind).toBe("local");
    expect(afterReseed[0].websocketUrl).toBeNull();
  });

  it("stops re-asking once the id is known", async () => {
    const seeder = vi.fn(() => Promise.resolve(LOCAL_HOST_ID));
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: makeHost(null),
      remoteFetcher: (): Promise<RemoteHostFetchOutcome> =>
        Promise.resolve({ kind: "hosts", entries: [expiredOwnTwin] }),
      localHostIdSeeder: seeder,
    });

    await directory.start();
    const asksAfterStart = seeder.mock.calls.length;
    await directory.refresh();
    await directory.refresh();

    // Self-retiring: the repair costs one ask, not one per poll forever.
    expect(seeder.mock.calls.length).toBe(asksAfterStart);
  });

  it("converges to the live local host whenever its snapshot finally arrives", async () => {
    const host = makeHost(null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      remoteFetcher: (): Promise<RemoteHostFetchOutcome> =>
        Promise.resolve({ kind: "hosts", entries: [expiredOwnTwin] }),
      localHostIdSeeder: () => Promise.resolve(LOCAL_HOST_ID),
    });

    await directory.start();
    expect((await directory.list())[0].websocketUrl).toBeNull();

    // The late local row must supersede its registry twin and be dialable.
    host.setLocalHost(localSnapshot);

    const converged = await directory.list();
    expect(converged).toHaveLength(1);
    expect(converged[0]).toMatchObject({
      hostId: LOCAL_HOST_ID,
      kind: "local",
      transportDialability: "dialable",
      websocketUrl: localSnapshot.websocketUrl,
    });
  });

  it("projects a busy shell verdict into a DIALABLE local entry", async () => {
    // A busy shell is still dialable. Consumers derive unavailability
    // from toLocalEntry's transport projection.
    const host = makeHost(null);
    const directory = makeDirectory({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: host,
      remoteFetcher: (): Promise<RemoteHostFetchOutcome> =>
        Promise.resolve({ kind: "hosts", entries: [] }),
      localHostIdSeeder: () => Promise.resolve(LOCAL_HOST_ID),
    });
    await directory.start();

    host.setLocalHost({ ...localSnapshot, availability: "busy" });

    expect((await directory.list())[0]).toMatchObject({
      kind: "local",
      transportDialability: "dialable",
      websocketUrl: localSnapshot.websocketUrl,
    });
  });
});

describe("scoped directory", () => {
  afterEach(clearHostKeyPinStore);
  const owner = { kind: "user", id: "alice" } as const;
  const first = {
    ...registeredHost,
    owner,
    publicKey: staticKeyHex("A"),
    pqPublicKey: pqKeyWire("K"),
    registrationRevision: "7",
  };
  const next = { ...first, registrationRevision: "19" };

  async function open(local: LocalHostSnapshot | null) {
    const runnerHost = makeHost(local);
    const era = { identity: "alice", credentialGeneration: 0 };
    const directory = makeDirectory({
      runnerHost,
      authContextId: () => era.identity,
      credentialGeneration: () => era.credentialGeneration,
      localHostIdSeeder: null,
      remoteFetcher: () => Promise.resolve({ kind: "not-asked" }),
    });
    await directory.start();
    let read = 0;
    const login = new AbortController();
    const authority = {
      userId: owner.id,
      signal: login.signal,
      canAccess: () => true,
    };
    const coherent = { ...authority, coverage: "coherent" as const };
    const registry = hostRegistryUrl(runnerHost.authnBaseUrl);
    const live: ScopedRead["live"] = {
      current: () => true,
      bearer: () => "current",
      changed(view) {
        directory.stageNativeListing({ ...era }, ++read, view)?.();
      },
    };
    const begin = (full: boolean) =>
      new DirectoryIssue(
        registry,
        {
          authority: full ? coherent : authority,
          current: () => true,
          info: () => {},
          live,
        },
        false,
      );
    const list = async (rows: readonly HostListItem[], full: boolean) => {
      const issue = begin(full);
      try {
        return await issue.accept(rows);
      } finally {
        issue.finish();
      }
    };
    return {
      directory,
      era,
      login,
      runnerHost,
      list,
      begin,
      registry,
      coherent,
    };
  }

  it("reports a native probe already published by the fleet without publishing twice", async () => {
    const { list } = await open(null);
    const era = { identity: "alice", credentialGeneration: 0 };
    let probe = false;
    const directory: HostDirectoryService = makeDirectory({
      runnerHost: makeHost(null),
      authContextId: () => era.identity,
      credentialGeneration: () => era.credentialGeneration,
      localHostIdSeeder: null,
      remoteFetcher: async () => {
        if (!probe) return { kind: "not-asked" };
        const view = await list([first], true);
        if (view.kind !== "complete")
          throw new Error("Expected a complete listing");
        directory.stageNativeListing(era, 1, view)?.();
        return { kind: "directory", view, published: true };
      },
    });
    await directory.start();
    const seen: string[] = [];
    directory.onChange((rows) => {
      for (const row of rows) seen.push(row.hostId);
    });
    const accepted = Promise.withResolvers<boolean>();
    probe = true;
    expect(
      directory.refreshIf((entries, published) => {
        accepted.resolve(
          published && entries.some((entry) => entry.hostId === first.hostId),
        );
        return true;
      }),
    ).toBe(true);
    expect(await accepted.promise).toBe(true);
    expect(seen).toEqual([first.hostId]);
  });

  it("publishes one usable transition per admission, including the first number", async () => {
    const { directory, list } = await open(null);
    const { registrationRevision: _revision, ...legacy } = first;
    const peer = { ...legacy, hostId: "neighbor" };
    await list([legacy, peer], true);
    observeHostDirectory(directory);
    const initial = readHostRegistrationEpoch(first.hostId);
    const neighbor = readHostRegistrationEpoch(peer.hostId);
    const seen: string[] = [];
    directory.onChange((rows) => {
      const row = rows.find((entry) => entry.hostId === first.hostId);
      seen.push(row?.websocketUrl ? directory.getCardinality() : "no route");
    });
    vi.useFakeTimers();
    for (const row of [legacy, first, first, next, next]) {
      await list([row, peer], true);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(seen).toEqual(["many", "many"]);
    expect(readHostRegistrationEpoch(first.hostId)).toBe(initial + 2);
    expect(readHostRegistrationEpoch(peer.hostId)).toBe(neighbor);
  });

  it.each(["omission", "regression", "missing key"] as const)(
    "keeps the withheld label without declaring death after %s",
    async (reason) => {
      const { directory, list } = await open(null);
      const neighbor = { ...first, hostId: "neighbor" };
      await list([next, neighbor], false);
      const rows =
        reason === "omission"
          ? []
          : [
              reason === "regression"
                ? first
                : { ...next, registrationRevision: "21", pqPublicKey: null },
            ];
      await list([...rows, neighbor], false);
      const held = directory.findById(first.hostId);
      if (!held) throw new Error("missing retained display");
      expect(held.websocketUrl).toBeNull();
      expect(isConfirmedHostDeath(held, false)).toBe(false);
      expect(
        hostDirectoryVerdict({
          hostId: first.hostId,
          directory: directory.snapshot(),
          directoryLoading: false,
          hasReadySession: false,
          poolRestartExpected: false,
          listingUnsettled: directory.awaitsFirstListing(),
        }),
      ).toMatchObject({
        status: "checking",
        hostLabel: first.displayName,
        unavailability: null,
      });
      expect(directory.findById(neighbor.hostId)?.websocketUrl).toBeTruthy();
    },
  );

  it.each(["new", "returning"])(
    "withdraws confirmed zero once when another reader admits a %s computer",
    async (arrival) => {
      const { directory, list, registry, coherent } = await open(null);
      vi.useFakeTimers();
      if (arrival === "returning") await list([first], true);
      await list([], true);
      await vi.advanceTimersByTimeAsync(0);
      expect(directory.getCardinality()).toBe("zero");
      const counts: string[] = [];
      directory.onChange(() => counts.push(directory.getCardinality()));
      const peer = new DirectoryIssue(
        registry,
        {
          authority: coherent,
          caller: {},
          current: () => true,
          info: () => {},
        },
        false,
      );
      const answer = await peer.accept([first]);
      peer.finish();
      expect(answer.kind).toBe("complete");
      expect(directory.completeHostIds()).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(counts).toEqual(["unknown"]);
    },
  );

  it("names one access across new numbers, and another once it ended, even for the same listing", async () => {
    const { directory, list } = await open(null);
    const accessNow = () => directory.findById(first.hostId)?.access;
    await list([first], true);
    const access = accessNow();
    expect(access).toBeTypeOf("number");
    await list([next], true);
    expect(accessNow()).toBe(access);
    await list([], true);
    expect(accessNow()).toBeUndefined();
    await list([next], true);
    expect(accessNow()).toBeTypeOf("number");
    expect(accessNow()).not.toBe(access);
  });

  it("knows that a computer registered again before its own listing says so", async () => {
    const { directory, list, registry, coherent } = await open(null);
    await list([first], true);
    const shown = directory.findById(first.hostId);
    if (!shown) throw new Error("missing row");
    expect(directory.hasMovedOn(shown)).toBe(false);

    const elsewhere = new DirectoryIssue(
      registry,
      { authority: coherent, caller: {}, current: () => true, info: () => {} },
      false,
    );
    await elsewhere.accept([next]);
    elsewhere.finish();

    expect(directory.hasMovedOn(shown)).toBe(true);
    await list([next], true);
    const listed = directory.findById(first.hostId);
    if (!listed) throw new Error("missing row");
    expect(listed.access).toBe(shown.access);
    expect(directory.hasMovedOn(listed)).toBe(false);
  });

  it("announces confirmed zero after an empty partial answer and revokes it with the login", async () => {
    const { directory, list, login } = await open(null);
    await list([], false);
    expect(directory.getCardinality()).toBe("unknown");
    expect(directory.knownHostIds()).toEqual([]);
    expect(directory.completeHostIds()).toBeNull();
    const counts: string[] = [];
    directory.onChange(() => counts.push(directory.getCardinality()));
    await list([], true);
    expect(counts).toEqual(["zero"]);
    expect(directory.completeHostIds()).toEqual([]);
    login.abort();
    expect(directory.getCardinality()).toBe("unknown");
  });

  it("rechecks the original row after a newer independent settlement, and sweeps a return to the same keys once", async () => {
    const { directory, list, begin, registry } = await open(null);
    const swept: string[] = [];
    const sweep = buildHostKeyRotationSweep({
      sweepHostScope: (id) => swept.push(id),
    });
    directory.onChange(sweep);
    await list([first], false);
    expect(directory.findById(first.hostId)).toMatchObject({
      registrationRevision: "7",
    });
    expect(directory.getDefaultEntry()).toBeNull();
    expect(directory.getCardinality()).toBe("unknown");
    const other = {
      ...first,
      publicKey: staticKeyHex("B"),
      registrationRevision: "12",
    };
    const peer = new DirectoryIssue(
      registry,
      {
        authority: {
          userId: owner.id,
          signal: new AbortController().signal,
          canAccess: () => true,
        },
        current: () => true,
        info: () => {},
      },
      false,
    );
    const publication = Promise.withResolvers<void>();
    const sub = directory.onChange(() => publication.resolve());
    await peer.accept([other]);
    peer.finish();
    expect(directory.findById(first.hostId)).toMatchObject({
      label: first.displayName,
      websocketUrl: null,
      transportDialability: "not-dialable",
    });
    await publication.promise;
    sub.dispose();
    const late = begin(false);
    await list([next], false);
    await late.accept([first]);
    late.finish();
    for (const publicKey of [first.publicKey, other.publicKey]) {
      const { registrationRevision: _number, ...legacy } = first;
      await list([{ ...legacy, publicKey }], false);
      await list([next], false);
    }
    expect(directory.findById(first.hostId)).toMatchObject({
      registrationRevision: "19",
      owner,
    });
    expect(swept).toEqual([first.hostId]);
  });

  it("settles an omission only while the listing covers it, even beside a blocked row", async () => {
    const { directory, list, registry, coherent } = await open(null);
    const rows = [{ ...first, publicKey: "invalid" }];
    await list(rows, false);
    expect(directory.hasSettledOmission("other")).toBe(false);
    const changed = vi.fn();
    const subscription = directory.onChange(changed);
    await list(rows, true);
    expect(directory.hasSettledFleet()).toBe(false);
    expect(directory.hasSettledOmission(first.hostId)).toBe(false);
    expect(directory.hasSettledOmission("other")).toBe(true);
    expect(changed).toHaveBeenCalled();
    const peer = new DirectoryIssue(
      registry,
      { authority: coherent, caller: {}, current: () => true, info: () => {} },
      false,
    );
    try {
      await peer.accept([{ ...first, hostId: "other", publicKey: "invalid" }]);
      expect(directory.hasSettledOmission("other")).toBe(false);
    } finally {
      peer.finish();
      subscription.dispose();
    }
  });

  it("keeps only authorized display across renewal and local restarts", async () => {
    const { directory, era, list, runnerHost } = await open(localSnapshot);
    vi.useFakeTimers({ toFake: ["Date"] });
    const observedAt = Date.now();
    const twin = { ...first, hostId: localSnapshot.hostId };
    await list([twin], false);
    era.credentialGeneration++;
    vi.setSystemTime(observedAt + 3000);
    await list(
      [
        {
          ...twin,
          registrationRevision: "15",
          pqPublicKey: null,
          displayName: "unverified",
        },
      ],
      false,
    );
    expect(directory.getLocalEntry()?.owner).toEqual(owner);
    runnerHost.setLocalHost(null);
    expect(directory.findById(twin.hostId)).toMatchObject({
      kind: "local",
      owner,
      label: twin.displayName,
      observedAt,
      websocketUrl: null,
      withheld: true,
    });
    const verdict = (hostId: string) =>
      hostDirectoryVerdict({
        hostId,
        directory: directory.snapshot(),
        directoryLoading: false,
        hasReadySession: false,
        poolRestartExpected: false,
        listingUnsettled: !directory.hasSettledOmission(hostId),
      }).status;
    expect(verdict("other")).toBe("checking");
    expect(verdict(twin.hostId)).toBe("checking");
    runnerHost.setLocalHost(localSnapshot);
    expect(directory.getLocalEntry()?.owner).toEqual(owner);
    era.identity = "bob";
    expect(directory.getLocalEntry()?.owner).toBeNull();
    runnerHost.setLocalHost(null);
    expect(directory.findById(twin.hostId)).toBeNull();
  });

  it("retains a newly supplied PQ key through a late null and respects a later confirmed omission", async () => {
    const { directory, list, begin } = await open(null);
    const legacy = { ...first, pqPublicKey: null };
    await list([legacy], true);
    const late = begin(true);
    await list([first], true);
    await late.accept([legacy]);
    late.finish();
    expect(directory.findById(first.hostId)).toMatchObject({
      pqPublicKey: first.pqPublicKey,
    });
    const stale = begin(true);
    await list([], true);
    await stale.accept([first]);
    stale.finish();
    expect(directory.completeHostIds()).toEqual([]);
  });
});
