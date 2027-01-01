import { afterEach, describe, expect, it, vi } from "vitest";
import {
  QueryObserver,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  HostClient,
  type HostQueryInvalidationOptions,
  type IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { buildHostKeyRotationSweep } from "@/lib/host/host-key-rotation-sweep";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { appLogger } from "@/lib/logger";
import { hostRpcRegistry } from "@/lib/host";
import { hostQueryKeys, queryKeys } from "@/lib/query-keys";
import {
  markWorktreeChangedStreamOpen,
  resetWorktreeChangedCoverageForTests,
} from "@/lib/worktree/worktree-changed-coverage";

const HOST_ID = "h1";
function worktreeListingKey(hostId: string, activityPaths: string[] | null) {
  return hostQueryKeys.method<HostRpcRegistry, "worktree.listAllForHost">(
    hostId,
    "worktree.listAllForHost",
    {
      includeActivity: false,
      activityPaths,
      cursor: null,
      limit: null,
      forceRefresh: false,
    },
  );
}

function rotationEntry(publicKey: string) {
  return {
    ...mockRemoteHostEntry,
    publicKey,
    relayFuseGrace: false,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable" as const,
      viewerReachability: "ok" as const,
      clientCloud: "ok" as const,
      updateState: "current" as const,
      appVersion: null,
      lastSeenAt: null,
    },
  };
}

function worktreeActivityKey(hostId: string, activityPath: string) {
  return hostQueryKeys.method<HostRpcRegistry, "worktree.listAllForHost">(
    hostId,
    "worktree.listAllForHost",
    {
      includeActivity: true,
      activityPaths: [activityPath],
      cursor: null,
      limit: null,
      forceRefresh: false,
    },
  );
}

/** Same builder shape as `use-host-query.ts` (`queryKeys.hostMethod`). */
const listModelsKey = queryKeys.hostMethod<
  HostRpcRegistry,
  "agent.gui.listModels"
>(HOST_ID, "agent.gui.listModels", {
  harnessId: "claude",
  workingDirectory: null,
});

const listCommandsKey = queryKeys.hostMethod<
  HostRpcRegistry,
  "agent.gui.listCommands"
>(HOST_ID, "agent.gui.listCommands", {
  harnessId: "claude",
  workingDirectory: null,
  workingDirectories: [],
  profileId: null,
});

// Confirm ordinary host queries still refetch while catalogs stay cached.
const controlKey = queryKeys.hostMethod<HostRpcRegistry, "git.getCapabilities">(
  HOST_ID,
  "git.getCapabilities",
  {
    hostId: HOST_ID,
    runningDir: "/repo",
    ignoreWhitespace: false,
  },
);

// Recovery and same-host rebinding must skip cache-only catalogs even
// with refetchActive enabled. Refetching them spawns provider CLIs.
describe("createHostQueryInvalidator / invalidateHostScope", () => {
  const stops: Array<() => void> = [];

  afterEach(() => {
    for (const stop of stops.splice(0)) {
      stop();
    }
    resetWorktreeChangedCoverageForTests();
  });

  it("a reconnect sweep leaves a covered base listing intact while refetching other host keys and uncovered worktree reads", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);
    const coveredListing = mountCountedQuery(
      queryClient,
      worktreeListingKey(HOST_ID, null),
      {
        staleTime: 0,
        impl: () => Promise.resolve({ worktrees: [], nextCursor: null }),
      },
    );
    const uncoveredListing = mountCountedQuery(
      queryClient,
      worktreeListingKey(HOST_ID, ["/wt/unmanaged"]),
      {
        staleTime: 0,
        impl: () => Promise.resolve({ worktrees: [], nextCursor: null }),
      },
    );
    const otherHostKey = mountCountedQuery(
      queryClient,
      queryKeys.hostMethod<HostRpcRegistry, "git.getCapabilities">(
        HOST_ID,
        "git.getCapabilities",
        { hostId: HOST_ID, runningDir: "/repo", ignoreWhitespace: false },
      ),
      {
        staleTime: 0,
        impl: () => Promise.resolve({ capabilities: [] }),
      },
    );
    stops.push(coveredListing.stop, uncoveredListing.stop, otherHostKey.stop);
    await waitUntil(
      () =>
        coveredListing.fetches.count === 1 &&
        queryClient.getQueryState(worktreeListingKey(HOST_ID, null))?.status ===
          "success" &&
        uncoveredListing.fetches.count === 1 &&
        queryClient.getQueryState(
          worktreeListingKey(HOST_ID, ["/wt/unmanaged"]),
        )?.status === "success" &&
        otherHostKey.fetches.count === 1 &&
        queryClient.getQueryState(controlKey)?.status === "success",
    );
    markWorktreeChangedStreamOpen(HOST_ID);

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });

    await waitUntil(
      () =>
        uncoveredListing.fetches.count === 2 &&
        otherHostKey.fetches.count === 2,
    );
    await settle(20);
    expect(coveredListing.fetches.count).toBe(1);
    expect(
      queryClient.getQueryState(worktreeListingKey(HOST_ID, null))
        ?.isInvalidated,
    ).toBe(false);
    expect(uncoveredListing.fetches.count).toBe(2);
    expect(otherHostKey.fetches.count).toBe(2);
  });

  it("a reconnect sweep retries a failed covered base listing", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);
    const listing = mountCountedQuery(
      queryClient,
      worktreeListingKey(HOST_ID, null),
      {
        staleTime: 0,
        impl: () => Promise.reject(new Error("listing unavailable")),
      },
    );
    stops.push(listing.stop);
    await waitUntil(
      () =>
        queryClient.getQueryState(worktreeListingKey(HOST_ID, null))?.status ===
        "error",
    );
    markWorktreeChangedStreamOpen(HOST_ID);
    listing.setImpl(() => Promise.resolve({ worktrees: [], nextCursor: null }));

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });

    await waitUntil(() => listing.fetches.count === 2);
    await waitUntil(
      () =>
        queryClient.getQueryState(worktreeListingKey(HOST_ID, null))?.status ===
        "success",
    );
    expect(listing.fetches.count).toBe(2);
  });

  it("a key rotation sweeps a successful replay-covered worktree listing that availability recovery leaves alone", async () => {
    const rotatedHostId = mockRemoteHostEntry.hostId;
    const queryClient = createAppQueryClient();
    const underlyingInvalidator = createHostQueryInvalidator(queryClient);
    const invalidationOptions: Array<{
      readonly hostId: string | null;
      readonly options: HostQueryInvalidationOptions;
    }> = [];
    const invalidator: IHostQueryInvalidator = {
      invalidateHostScope: (hostId, options) => {
        invalidationOptions.push({ hostId, options });
        underlyingInvalidator.invalidateHostScope(hostId, options);
      },
    };
    const key = worktreeListingKey(rotatedHostId, null);
    const listing = mountCountedQuery(queryClient, key, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ worktrees: [], nextCursor: null }),
    });
    stops.push(listing.stop);
    await waitUntil(
      () =>
        listing.fetches.count === 1 &&
        queryClient.getQueryState(key)?.status === "success",
    );
    markWorktreeChangedStreamOpen(rotatedHostId);

    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator,
      findHostById: (hostId) =>
        hostId === rotatedHostId ? mockRemoteHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-rotation",
        handlers: {},
      }),
    });
    client.notifyHostAvailabilityRecovered(rotatedHostId, "reconnect");
    await Promise.resolve();
    await settle(20);
    expect(listing.fetches.count).toBe(1);

    const sweepHostKeyRotation = buildHostKeyRotationSweep({
      sweepHostScope: (hostId) =>
        client.invalidateHostScopeAfterKeyRotation(hostId),
    });
    sweepHostKeyRotation([rotationEntry("old-key")]);
    sweepHostKeyRotation([rotationEntry("rotated-key")]);

    await waitUntil(() => invalidationOptions.length === 2);
    expect(invalidationOptions[1]).toEqual({
      hostId: rotatedHostId,
      options: {
        refetchActive: true,
        recovery: "reconnect",
        ignoreWorktreeReplayCoverage: true,
      },
    });
    await waitUntil(() => listing.fetches.count === 2);
    expect(listing.fetches.count).toBe(2);
  });

  it("spares successful covered path activity on reconnect, retries failed activity, and sweeps uncovered hosts", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);
    const coveredGood = mountCountedQuery(
      queryClient,
      worktreeActivityKey(HOST_ID, "/wt/good"),
      {
        staleTime: 0,
        impl: () => Promise.resolve({ worktrees: [], nextCursor: null }),
      },
    );
    const coveredFailed = mountCountedQuery(
      queryClient,
      worktreeActivityKey(HOST_ID, "/wt/failed"),
      {
        staleTime: 0,
        impl: () => Promise.reject(new Error("activity unavailable")),
      },
    );
    const oldHost = "old-host";
    const uncovered = mountCountedQuery(
      queryClient,
      worktreeActivityKey(oldHost, "/wt/old"),
      {
        staleTime: 0,
        impl: () => Promise.resolve({ worktrees: [], nextCursor: null }),
      },
    );
    stops.push(coveredGood.stop, coveredFailed.stop, uncovered.stop);
    await waitUntil(
      () =>
        coveredGood.fetches.count === 1 &&
        queryClient.getQueryState(worktreeActivityKey(HOST_ID, "/wt/good"))
          ?.status === "success" &&
        coveredFailed.fetches.count === 1 &&
        queryClient.getQueryState(worktreeActivityKey(HOST_ID, "/wt/failed"))
          ?.status === "error" &&
        uncovered.fetches.count === 1 &&
        queryClient.getQueryState(worktreeActivityKey(oldHost, "/wt/old"))
          ?.status === "success",
    );
    markWorktreeChangedStreamOpen(HOST_ID);

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });
    invalidator.invalidateHostScope(oldHost, {
      refetchActive: true,
      recovery: "reconnect",
    });

    await waitUntil(
      () => coveredFailed.fetches.count === 2 && uncovered.fetches.count === 2,
    );
    await settle(20);
    expect(coveredGood.fetches.count).toBe(1);
    expect(coveredFailed.fetches.count).toBe(2);
    expect(uncovered.fetches.count).toBe(2);
  });

  it("with refetchActive: true, refetches non-catalog host queries and leaves catalog methods entirely untouched", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);

    const models = mountCountedQuery(queryClient, listModelsKey, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ models: ["a"] }),
    });
    const commands = mountCountedQuery(queryClient, listCommandsKey, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ commands: ["c"] }),
    });
    const control = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: [] }),
    });
    stops.push(models.stop, commands.stop, control.stop);

    await waitUntil(() => models.fetches.count === 1);
    await waitUntil(() => commands.fetches.count === 1);
    await waitUntil(() => control.fetches.count === 1);

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });

    // Check both catalogs since a blanket refetch also wakes the control.
    await waitUntil(() => control.fetches.count === 2);
    expect(control.fetches.count).toBe(2);

    // Give a short window for a buggy active-refetch of catalogs to show up.
    await settle(20);
    expect(models.fetches.count).toBe(1);
    expect(commands.fetches.count).toBe(1);

    expect(queryClient.getQueryState(listModelsKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(listCommandsKey)?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryState(controlKey)?.isInvalidated).toBe(false);
  });

  // TanStack treats an invalidated entry as stale even with infinite
  // staleTime. Suppressing immediate refetch only postpones the probes
  // until the picker mounts an enabled observer per harness.
  it("an invalidated cache-only entry DOES refetch on the next mount (the cost the carve-out avoids)", async () => {
    const queryClient = createAppQueryClient();

    const models = mountCountedQuery(queryClient, listModelsKey, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ models: ["a"] }),
    });
    stops.push(models.stop);
    await waitUntil(() => models.fetches.count === 1);

    // Establish that a clean entry survives remount without refetching.
    models.stop();
    const clean = mountCountedQuery(queryClient, listModelsKey, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ models: ["a"] }),
    });
    stops.push(clean.stop);
    await settle(30);
    expect(clean.fetches.count).toBe(0);

    // Now flag it exactly as a `refetchType: "none"` sweep would have, and
    // remount: the picker re-probes despite staleTime: Infinity.
    clean.stop();
    await queryClient.invalidateQueries({
      queryKey: listModelsKey,
      refetchType: "none",
    });
    expect(queryClient.getQueryState(listModelsKey)?.isInvalidated).toBe(true);

    const afterInvalidation = mountCountedQuery(queryClient, listModelsKey, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ models: ["a"] }),
    });
    stops.push(afterInvalidation.stop);
    await waitUntil(() => afterInvalidation.fetches.count === 1);
    expect(afterInvalidation.fetches.count).toBe(1);
  });

  it("with refetchActive: false, marks every host-scoped query stale without refetching", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);

    const models = mountCountedQuery(queryClient, listModelsKey, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ models: ["a"] }),
    });
    const commands = mountCountedQuery(queryClient, listCommandsKey, {
      staleTime: Infinity,
      impl: () => Promise.resolve({ commands: ["c"] }),
    });
    const control = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: [] }),
    });
    stops.push(models.stop, commands.stop, control.stop);

    await waitUntil(() => models.fetches.count === 1);
    await waitUntil(() => commands.fetches.count === 1);
    await waitUntil(() => control.fetches.count === 1);

    invalidator.invalidateHostScope(HOST_ID, { refetchActive: false });

    await settle(20);
    expect(models.fetches.count).toBe(1);
    expect(commands.fetches.count).toBe(1);
    expect(control.fetches.count).toBe(1);

    expect(queryClient.getQueryState(listModelsKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listCommandsKey)?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(controlKey)?.isInvalidated).toBe(true);
  });

  it("with refetchActive: true, does not refetch a cloud epic-tasks key while still refetching an ordinary host key", async () => {
    // The bind-path force-refetch is the broadest host-scope sweep; force-
    // refetching the cloud epic-tasks history drops optimistically-inserted
    // local-first epics (cloud-query-keys.ts). This pin is the bind-path
    // enforcement of that documented invariant.
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);

    const epicTasksKey = queryKeys.cloudEpicTasks(HOST_ID, "fingerprint-1", {
      limit: 20,
      filters: null,
      sort: "recent",
      extensionPhaseVersion: "1.0.0",
      extensionEpicVersion: "1.0.0",
    });
    const epicTasks = mountCountedQuery(queryClient, epicTasksKey, {
      staleTime: Infinity,
      impl: () =>
        Promise.resolve({
          tasks: [],
          nextCursor: undefined,
          hasMore: false,
        }),
    });
    const control = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: [] }),
    });
    stops.push(epicTasks.stop, control.stop);

    await waitUntil(() => epicTasks.fetches.count === 1);
    await waitUntil(() => control.fetches.count === 1);

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });

    await waitUntil(() => control.fetches.count === 2);
    expect(control.fetches.count).toBe(2);

    await settle(20);
    expect(epicTasks.fetches.count).toBe(1);
    expect(queryClient.getQueryState(epicTasksKey)?.isInvalidated).toBe(false);
  });

  it("does not auto-refetch an errored catalog on refetchActive: true; intent edge recovers it", async () => {
    // Skip failed catalogs on recovery to avoid spawning CLIs on each rebind.
    // harnessCatalogEntryNeedsRefresh treats idle errors as due for retry
    // when the picker opens or the selection changes.
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);

    const models = mountCountedQuery(queryClient, listModelsKey, {
      staleTime: Infinity,
      impl: () => Promise.reject(new Error("catalog probe failed")),
    });
    const control = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: [] }),
    });
    stops.push(models.stop, control.stop);

    await waitUntil(() => models.fetches.count === 1);
    await waitUntil(
      () => queryClient.getQueryState(listModelsKey)?.status === "error",
    );
    await waitUntil(() => control.fetches.count === 1);
    expect(queryClient.getQueryState(listModelsKey)?.error).toBeTruthy();

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });

    await waitUntil(() => control.fetches.count === 2);
    expect(control.fetches.count).toBe(2);

    await settle(20);
    // Use fetch count here. TanStack already marks rejected queries
    // invalidated, so only successful entries reveal a change to that flag.
    expect(models.fetches.count).toBe(1);
    expect(queryClient.getQueryState(listModelsKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listModelsKey)?.status).toBe("error");

    // Intent edge: flip the probe to succeed and refetch (picker open /
    // harnessCatalogEntryNeedsRefresh path). Entry recovers.
    models.setImpl(() =>
      Promise.resolve({
        harnessId: "claude",
        models: [{ id: "m1", label: "Model 1" }],
      }),
    );
    await models.observer.refetch();

    await waitUntil(
      () => queryClient.getQueryState(listModelsKey)?.status === "success",
    );
    expect(models.fetches.count).toBe(2);
    expect(queryClient.getQueryState(listModelsKey)?.error).toBeNull();
    expect(queryClient.getQueryState(listModelsKey)?.data).toEqual({
      harnessId: "claude",
      models: [{ id: "m1", label: "Model 1" }],
    });
  });
});

// Measure real fetches. Recovery leaves healthy in-flight reads alone and
// retries failed reads. Settled reads refresh on reconnect but not on stall.
describe("createHostQueryInvalidator / what a recovery sweep re-asks", () => {
  const stops: Array<() => void> = [];

  afterEach(() => {
    for (const stop of stops.splice(0)) {
      stop();
    }
  });

  it.each(["stall", "reconnect"] as const)(
    "a %s sweep neither cancels nor re-issues a read still on its first attempt",
    async (recovery) => {
      const queryClient = createAppQueryClient();
      const invalidator = createHostQueryInvalidator(queryClient);
      const answer = deferred();
      const read = mountCountedQuery(queryClient, controlKey, {
        staleTime: 0,
        impl: () => answer.promise,
      });
      stops.push(read.stop);
      await waitUntil(() => read.fetches.count === 1);
      expect(queryClient.getQueryState(controlKey)?.fetchStatus).toBe(
        "fetching",
      );

      invalidator.invalidateHostScope(HOST_ID, {
        refetchActive: true,
        recovery,
      });
      await settle(20);

      // Not re-issued, and not even marked stale.
      expect(read.fetches.count).toBe(1);
      expect(queryClient.getQueryState(controlKey)?.isInvalidated).toBe(false);
      // Not cancelled either: the attempt already in flight is the one whose
      // answer lands. A cancel would have dropped it and left the read pending.
      answer.resolve({ capabilities: ["kept"] });
      await waitUntil(
        () => queryClient.getQueryState(controlKey)?.status === "success",
      );
      expect(queryClient.getQueryData(controlKey)).toEqual({
        capabilities: ["kept"],
      });
      expect(read.fetches.count).toBe(1);
    },
  );

  it("a reconnect sweep leaves a settled read's in-flight refetch alone too", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);
    const read = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: ["first"] }),
    });
    stops.push(read.stop);
    await waitUntil(
      () => queryClient.getQueryState(controlKey)?.status === "success",
    );

    const answer = deferred();
    read.setImpl(() => answer.promise);
    void read.observer.refetch();
    await waitUntil(() => read.fetches.count === 2);

    // A reconnect re-asks every SETTLED read. This one has data, but its
    // current attempt is in flight and has not failed, so it is not settled.
    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });
    await settle(20);
    expect(read.fetches.count).toBe(2);

    answer.resolve({ capabilities: ["second"] });
    await waitUntil(() => {
      const data: unknown = queryClient.getQueryData(controlKey);
      return (
        JSON.stringify(data) === JSON.stringify({ capabilities: ["second"] })
      );
    });
    expect(read.fetches.count).toBe(2);
  });

  it("a stall sweep leaves a read that failed alone while its next attempt is in flight", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);
    const read = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: ["first"] }),
    });
    stops.push(read.stop);
    await waitUntil(
      () => queryClient.getQueryState(controlKey)?.status === "success",
    );
    // A background refetch fails, so the read is `error` with its data kept.
    read.setImpl(() => Promise.reject(new Error("host stalled")));
    await read.observer.refetch();
    expect(queryClient.getQueryState(controlKey)?.status).toBe("error");

    const answer = deferred();
    read.setImpl(() => answer.promise);
    void read.observer.refetch();
    await waitUntil(() => read.fetches.count === 3);
    // Still `error` - a query with data keeps its status until an attempt
    // settles - but the attempt now in flight has not failed. A stall sweep
    // reaches failed reads, and this is the one it has to leave alone.
    expect(queryClient.getQueryState(controlKey)).toMatchObject({
      status: "error",
      fetchStatus: "fetching",
      fetchFailureCount: 0,
    });

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "stall",
    });
    await settle(20);
    expect(read.fetches.count).toBe(3);

    answer.resolve({ capabilities: ["recovered"] });
    await waitUntil(
      () => queryClient.getQueryState(controlKey)?.status === "success",
    );
    expect(read.fetches.count).toBe(3);
  });

  it.each(["stall", "reconnect"] as const)(
    "a %s sweep cancels a read parked in retry backoff and re-issues it at once",
    async (recovery) => {
      const queryClient = createAppQueryClient();
      const invalidator = createHostQueryInvalidator(queryClient);
      const key = capabilitiesKey("/backoff");
      // One failure, then a retry TanStack would not start for a minute: the
      // read sits in backoff as `fetching` with one failure counted.
      const read = mountRetryingQuery(queryClient, key, {
        retryDelayMs: 60_000,
        impl: (attempt) =>
          attempt === 1
            ? Promise.reject(new Error("transport dropped"))
            : Promise.resolve({ capabilities: ["retried"] }),
      });
      stops.push(read.stop);
      await waitUntil(() => {
        const state = queryClient.getQueryState(key);
        return (
          state?.fetchStatus === "fetching" && state.fetchFailureCount === 1
        );
      });
      expect(read.fetches.count).toBe(1);

      invalidator.invalidateHostScope(HOST_ID, {
        refetchActive: true,
        recovery,
      });

      // Re-issued by the sweep, not by the backoff timer a minute away.
      await waitUntil(() => read.fetches.count === 2);
      await waitUntil(
        () => queryClient.getQueryState(key)?.status === "success",
      );
      expect(queryClient.getQueryData(key)).toEqual({
        capabilities: ["retried"],
      });
    },
  );

  it.each(["stall", "reconnect"] as const)(
    "a %s sweep re-issues a read that failed",
    async (recovery) => {
      const queryClient = createAppQueryClient();
      const invalidator = createHostQueryInvalidator(queryClient);
      const read = mountCountedQuery(queryClient, controlKey, {
        staleTime: 0,
        impl: () => Promise.reject(new Error("host stalled")),
      });
      stops.push(read.stop);
      await waitUntil(
        () => queryClient.getQueryState(controlKey)?.status === "error",
      );
      expect(queryClient.getQueryState(controlKey)?.fetchStatus).toBe("idle");

      read.setImpl(() => Promise.resolve({ capabilities: ["recovered"] }));
      invalidator.invalidateHostScope(HOST_ID, {
        refetchActive: true,
        recovery,
      });

      await waitUntil(() => read.fetches.count === 2);
      await waitUntil(
        () => queryClient.getQueryState(controlKey)?.status === "success",
      );
    },
  );

  it("a stall sweep leaves a settled read alone", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);
    const read = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: [] }),
    });
    stops.push(read.stop);
    await waitUntil(
      () => queryClient.getQueryState(controlKey)?.status === "success",
    );

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "stall",
    });
    await settle(20);

    // The socket survived, so the process that answered this read is the one
    // answering now: nothing to re-ask, and nothing to mark stale.
    expect(read.fetches.count).toBe(1);
    expect(queryClient.getQueryState(controlKey)?.isInvalidated).toBe(false);
  });

  it("a reconnect sweep re-issues a settled read", async () => {
    const queryClient = createAppQueryClient();
    const invalidator = createHostQueryInvalidator(queryClient);
    const read = mountCountedQuery(queryClient, controlKey, {
      staleTime: 0,
      impl: () => Promise.resolve({ capabilities: [] }),
    });
    stops.push(read.stop);
    await waitUntil(
      () => queryClient.getQueryState(controlKey)?.status === "success",
    );

    invalidator.invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "reconnect",
    });

    // The host may have restarted behind the new socket.
    await waitUntil(() => read.fetches.count === 2);
  });

  it("logs each sweep with its kind and the reads it left in flight", async () => {
    const infoSpy = vi.spyOn(appLogger, "info");
    const answer = deferred();
    try {
      const queryClient = createAppQueryClient();
      const invalidator = createHostQueryInvalidator(queryClient);
      const inFlight = mountCountedQuery(
        queryClient,
        capabilitiesKey("/in-flight"),
        { staleTime: 0, impl: () => answer.promise },
      );
      const failed = mountCountedQuery(
        queryClient,
        capabilitiesKey("/failed"),
        { staleTime: 0, impl: () => Promise.reject(new Error("stalled")) },
      );
      const settledRead = mountCountedQuery(
        queryClient,
        capabilitiesKey("/settled"),
        { staleTime: 0, impl: () => Promise.resolve({ capabilities: [] }) },
      );
      stops.push(inFlight.stop, failed.stop, settledRead.stop);
      await waitUntil(
        () =>
          inFlight.fetches.count === 1 &&
          queryClient.getQueryState(capabilitiesKey("/failed"))?.status ===
            "error" &&
          queryClient.getQueryState(capabilitiesKey("/settled"))?.status ===
            "success",
      );

      invalidator.invalidateHostScope(HOST_ID, {
        refetchActive: true,
        recovery: "stall",
      });

      const sweeps = infoSpy.mock.calls.filter(
        ([message]) => message === "[stream] host-scope sweep",
      );
      expect(sweeps).toEqual([
        [
          "[stream] host-scope sweep",
          { hostId: HOST_ID, recovery: "stall", refetching: 1, inFlight: 1 },
        ],
      ]);
    } finally {
      answer.resolve({ capabilities: [] });
      infoSpy.mockRestore();
    }
  });
});

type FetchImpl = () => Promise<unknown>;

function mountCountedQuery(
  queryClient: QueryClient,
  queryKey: QueryKey,
  options: {
    readonly staleTime: number;
    readonly impl: FetchImpl;
  },
): {
  readonly fetches: { count: number };
  readonly observer: QueryObserver<unknown, Error, unknown, unknown>;
  readonly setImpl: (impl: FetchImpl) => void;
  readonly stop: () => void;
} {
  const fetches = { count: 0 };
  let impl: FetchImpl = options.impl;
  // Named function (not an inline queryFn) so @tanstack/query/exhaustive-deps
  // doesn't demand the test's fetch counter in the queryKey - the counter is
  // observation instrumentation, not query input.
  const countingQueryFn = (): Promise<unknown> => {
    fetches.count += 1;
    return impl();
  };
  const observer = new QueryObserver(queryClient, {
    queryKey,
    staleTime: options.staleTime,
    retry: false,
    queryFn: countingQueryFn,
  });
  const stop = observer.subscribe(() => undefined);
  return {
    fetches,
    observer,
    setImpl: (next: FetchImpl) => {
      impl = next;
    },
    stop,
  };
}

async function waitUntil(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out waiting for query state");
}

function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Another non-exempt host-scoped key, one per `runningDir`. */
function capabilitiesKey(runningDir: string): QueryKey {
  return queryKeys.hostMethod<HostRpcRegistry, "git.getCapabilities">(
    HOST_ID,
    "git.getCapabilities",
    { hostId: HOST_ID, runningDir, ignoreWhitespace: false },
  );
}

function deferred(): {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
} {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((settleWith) => {
    resolve = settleWith;
  });
  return { promise, resolve };
}

/**
 * `mountCountedQuery` with one TanStack retry after `retryDelayMs`, so a read
 * can be parked in retry backoff. `impl` receives the 1-based attempt number.
 */
function mountRetryingQuery(
  queryClient: QueryClient,
  queryKey: QueryKey,
  options: {
    readonly retryDelayMs: number;
    readonly impl: (attempt: number) => Promise<unknown>;
  },
): {
  readonly fetches: { count: number };
  readonly stop: () => void;
} {
  const fetches = { count: 0 };
  const countingQueryFn = (): Promise<unknown> => {
    fetches.count += 1;
    return options.impl(fetches.count);
  };
  const observer = new QueryObserver(queryClient, {
    queryKey,
    staleTime: 0,
    retry: 1,
    retryDelay: options.retryDelayMs,
    queryFn: countingQueryFn,
  });
  const stop = observer.subscribe(() => undefined);
  return { fetches, stop };
}
