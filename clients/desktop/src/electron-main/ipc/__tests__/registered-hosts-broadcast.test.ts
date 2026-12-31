import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import type { RegisteredHostsPush } from "../../../ipc-contracts/host-types";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { AuthorityIdentitySource } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { AuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { IpcHostLifecycle } from "../runner-ipc-bridge";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopHostFleetSource } from "../../selection/desktop-selection-ports";
import {
  createRegisteredHostsPublisher,
  registerRegisteredHostsBroadcast,
  type RegisteredHostsBroadcastBridge,
} from "../registered-hosts-broadcast";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

const silentLog: AuthorityLog = {
  debug: () => undefined,
  warn: () => undefined,
};

/**
 * A never-changing identity - this module's cadence half only ever calls
 * `fleet.refresh()`, which is stubbed out below in every test, so nothing
 * here needs to model a real identity transition.
 */
const identity: AuthorityIdentitySource = {
  current: () => ({ identityKey: null, generation: 0 }),
  onChanged: () => ({ dispose: () => undefined }),
};

/**
 * Minimal `IpcHostLifecycle` double. `DesktopHostFleetSource`'s constructor
 * calls `host.on("change", ...)` (and `dispose()` calls `host.off(...)`), so
 * this needs the full structural shape - but every method is a no-op because
 * nothing in this suite ever drives a local-host change.
 */
const host: IpcHostLifecycle = {
  getSnapshot: () => null,
  on: () => undefined,
  off: () => undefined,
  notifyRespawning: () => undefined,
  pidMetadataFile: "/tmp/registered-hosts-broadcast-test/pid.json",
  identityEnrollmentFile:
    "/tmp/registered-hosts-broadcast-test/enrollment.json",
  isDisposed: false,
  reloadSnapshotFromDisk: async () => null,
  noteEndpointAnswered: () => undefined,
  ensureWatcherInstalled: () => undefined,
  onLifecycleRecordsChanged: () => () => undefined,
  getRecentLogTail: async () => null,
};

/**
 * `registerRegisteredHostsBroadcast`'s cadence half only ever calls
 * `fleet.refresh()` (see the module's own doc comment - it deliberately does
 * NOT fetch). `DesktopHostFleetSource` is a concrete class with private
 * members, so it cannot be faked structurally the way the bridge below is -
 * a real instance is constructed, then `refresh()` is stubbed per test with
 * `vi.spyOn` so nothing here ever reaches the network fetcher.
 */
function buildFleet(): DesktopHostFleetSource {
  return new DesktopHostFleetSource({
    authnBaseUrl: "http://localhost:5005",
    identity,
    authSession: new DesktopAuthSession(),
    host,
    listRegisteredHosts: async (): Promise<HostListFetchResult> => {
      throw new Error(
        "must not be called - registerRegisteredHostsBroadcast only drives refresh(), which every test here stubs",
      );
    },
    publishRegistryResponse: () => undefined,
    now: () => Date.now(),
    log: silentLog,
  });
}

describe("registerRegisteredHostsBroadcast", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drives fleet.refresh() on every 60s tick, repeatedly - not just once (a rearm regression must be visible)", async () => {
    const bridge: RegisteredHostsBroadcastBridge = {
      disposeFns: [],
      fanOut: vi.fn(),
    };
    const fleet = buildFleet();
    const refreshSpy = vi
      .spyOn(fleet, "refresh")
      .mockResolvedValue({ kind: "published" });

    registerRegisteredHostsBroadcast(bridge, fleet);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshSpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshSpy).toHaveBeenCalledTimes(3);
  });

  it("the disposer stops the interval - dispose, advance, no further refresh() calls", async () => {
    const bridge: RegisteredHostsBroadcastBridge = {
      disposeFns: [],
      fanOut: vi.fn(),
    };
    const fleet = buildFleet();
    const refreshSpy = vi
      .spyOn(fleet, "refresh")
      .mockResolvedValue({ kind: "published" });

    registerRegisteredHostsBroadcast(bridge, fleet);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    expect(bridge.disposeFns).toHaveLength(1);
    for (const dispose of bridge.disposeFns) dispose();

    await vi.advanceTimersByTimeAsync(180_000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });
});

describe("createRegisteredHostsPublisher", () => {
  // `RegisteredHostsBroadcastBridge` is declared with ONLY `fanOut` +
  // `disposeFns` (see the module under test) - there is no per-window send
  // method on this surface for the publisher to reach for instead, so the
  // strongest claim provable AT THIS LAYER is that the publisher's entire
  // observable effect is one `fanOut` call with the exact payload. Whether
  // `fanOut` itself actually reaches every window is a property of
  // `RunnerIpcBridge.fanOut`'s own implementation, which lives outside this
  // module and is not exercised here.
  it("fans out the exact push on the registeredHostsChange channel through bridge.fanOut - the app-wide broadcast primitive", () => {
    const fanOut = vi.fn();
    const bridge: RegisteredHostsBroadcastBridge = {
      disposeFns: [],
      fanOut,
    };
    const publish = createRegisteredHostsPublisher(bridge);
    const push: RegisteredHostsPush = {
      identityKey: "user-a",
      response: { hosts: [] },
    };

    publish(push);

    expect(fanOut).toHaveBeenCalledTimes(1);
    expect(fanOut).toHaveBeenCalledWith(
      RunnerHostEvent.registeredHostsChange,
      push,
    );
  });

  it("projects registration order only for opted-in windows while retaining the current payload", () => {
    const fanOutDirectory = vi.fn();
    const bridge: RegisteredHostsBroadcastBridge = {
      disposeFns: [],
      fanOut: vi.fn(),
      fanOutDirectory,
    };
    const host: HostListItem = {
      hostId: "host-a",
      owner: { kind: "user", id: "user-a" },
      displayName: "Computer A",
      platform: null,
      kind: "personal",
      publicKey: "public-key",
      registrationRevision: "12",
      createdAt: "2026-01-01T00:00:00.000Z",
      status: {
        connectivity: "connectable",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: null,
        lastSeenAt: null,
      },
      updatePolicy: "manual",
    };
    const push: RegisteredHostsPush = {
      identityKey: "user-a",
      response: { hosts: [host] },
    };

    createRegisteredHostsPublisher(bridge)(push);

    expect(fanOutDirectory).toHaveBeenCalledWith(
      RunnerHostEvent.registeredHostsChange,
      push,
      {
        ...push,
        response: {
          hosts: [
            {
              hostId: host.hostId,
              owner: host.owner,
              displayName: host.displayName,
              platform: host.platform,
              kind: host.kind,
              publicKey: host.publicKey,
              createdAt: host.createdAt,
              status: host.status,
              updatePolicy: host.updatePolicy,
            },
          ],
        },
      },
    );
  });
});
