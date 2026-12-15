import { describe, expect, it } from "vitest";
import { InMemoryHostFleetSource } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { HostDirectoryService } from "@/lib/host/host-directory-service";

const IDENTITY_KEY = "user-1";

function directoryEntry(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "remote",
    websocketUrl: `wss://${hostId}.example.invalid/rpc`,
    version: "0.0.0-test",
    transportDialability: "dialable",
  };
}

function buildWorld() {
  // What the cloud registry currently says this account owns. The CLI
  // registering a host is a write to THIS, observed by whoever polls next.
  const registry: { current: readonly string[] } = { current: ["host-a"] };
  // What the next directory poll comes back as: the listing, or the fetcher
  // saying it had no bearer (`signed-out`) or could not ask (`failed`).
  const fetchKind: { current: "hosts" | "signed-out" | "failed" } = {
    current: "hosts",
  };

  const fleet = new InMemoryHostFleetSource({
    revision: 0,
    identityGeneration: 0,
    localHostId: null,
    hosts: registry.current.map((hostId) => ({
      hostId,
      kind: "remote" as const,
      teamOwned: false,
      route: "relay",
    })),
  });

  // The shell's half: republish the membership it can see. A real shell reads
  // its own source; the point is that it is driven by `refreshHostFleet()`,
  // not by anything the renderer invents.
  let fleetRefreshCount = 0;
  const runnerHost = createFakeRunnerHost({
    refreshHostFleet: () => {
      fleetRefreshCount += 1;
      fleet.publish(
        0,
        null,
        registry.current.map((hostId) => ({
          hostId,
          kind: "remote" as const,
          teamOwned: false,
          route: "relay",
        })),
      );
      return Promise.resolve({ kind: "published" as const });
    },
  });

  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => {
      if (fetchKind.current === "signed-out") {
        return Promise.resolve({ kind: "signed-out" as const });
      }
      if (fetchKind.current === "failed") {
        return Promise.resolve({ kind: "failed" as const });
      }
      return Promise.resolve({
        kind: "hosts" as const,
        entries: registry.current.map(directoryEntry),
      });
    },
    localHostIdSeeder: () => Promise.resolve(null),
    onRegistryPollTick: null,
    authContextId: () => IDENTITY_KEY,
    credentialGeneration: () => 1,
  });

  return {
    registry,
    fetchKind,
    fleet,
    directory,
    fleetRefreshes: () => fleetRefreshCount,
  };
}

describe("registry polls refresh the selection authority fleet", () => {
  it("announces once for the added id, not again on a no-change poll", async () => {
    const world = buildWorld();

    // First fetch finds hosts: one announce. Correct rather than noise - main's
    // fleet can be as stale at cold start as at any other moment.
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(1);

    // Same membership: nothing was added, so nothing is announced.
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(1);

    world.registry.current = ["host-a", "host-b"];
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(2);
  });

  it("removes a departed host from the selection fleet", async () => {
    const world = buildWorld();
    world.registry.current = ["host-a", "host-b"];
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(1);

    // A sandbox leaves the registry on the server's own schedule (a destroy
    // that answered 202, the day-30 freeze): nothing in this client asked,
    // so the poll that sees it gone is the only thing that can tell main.
    world.registry.current = ["host-a"];
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(2);
    // The refresh republished main's membership without the removed host.
    expect(world.fleet.snapshot().hosts.map((host) => host.hostId)).toEqual([
      "host-a",
    ]);

    // Same membership again: the removal is announced once, not every poll.
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(2);
  });

  it("a host added and another removed in the same poll announces once", async () => {
    const world = buildWorld();
    world.registry.current = ["host-a", "host-b"];
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(1);

    world.registry.current = ["host-a", "host-c"];
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(2);
  });

  it("does not read a signed-out poll as every host removed", async () => {
    const world = buildWorld();
    world.registry.current = ["host-a", "host-b"];
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(1);

    // `signed-out` commits an EMPTY set. Without the `hosts` check that
    // would read as host-a and host-b both removed and refetch main's fleet
    // on every sign-out the poll observes.
    world.fetchKind.current = "signed-out";
    const afterSignOut = await world.directory.refresh();
    expect(afterSignOut).toEqual([]);
    expect(world.fleetRefreshes()).toBe(1);
  });

  it("does not announce for a failed poll, which keeps the last-known hosts", async () => {
    const world = buildWorld();
    world.registry.current = ["host-a", "host-b"];
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(1);

    world.fetchKind.current = "failed";
    await world.directory.refresh();
    expect(world.fleetRefreshes()).toBe(1);
  });
});
