import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useHeldCommGraphEvents } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import {
  __resetCommGraphCloudRegistryForTests,
  acquireCommGraphCloudSubscription,
  getCommGraphCloudSubscriptionManager,
  releaseCommGraphCloudSubscription,
} from "@/lib/comm-graph/comm-graph-cloud-registry";

/** A graph of the task is opened and closed again. */
function openAndClose(epicId: string): void {
  const claim = {};
  getCommGraphCloudSubscriptionManager(epicId);
  acquireCommGraphCloudSubscription(
    epicId,
    claim,
    () => ({ close: () => undefined }),
    [],
  );
  releaseCommGraphCloudSubscription(epicId, claim);
}

describe("useHeldCommGraphEvents", () => {
  beforeEach(__resetCommGraphCloudRegistryForTests);
  afterEach(__resetCommGraphCloudRegistryForTests);

  it("leaves nothing behind of a feed that only it looked at", () => {
    const { unmount } = renderHook(() => useHeldCommGraphEvents("looked-at"));
    const manager = getCommGraphCloudSubscriptionManager("looked-at");

    unmount();

    expect(manager.isDisposed()).toBe(true);
  });

  it("keeps a closed graph's feed while other tasks' graphs open and close", async () => {
    openAndClose("looked-at");
    renderHook(() => useHeldCommGraphEvents("looked-at"));
    const manager = getCommGraphCloudSubscriptionManager("looked-at");

    ["second", "third", "fourth"].forEach(openAndClose);
    // The registry lets go of the oldest closed feed in a microtask.
    await Promise.resolve();

    expect(manager.isDisposed()).toBe(false);
  });
});
