import { acquirePagedCloudSubscription } from "@/lib/comm-graph/__tests__/cloud-registry-fixtures";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useHeldCommGraphEvents } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import {
  __resetCommGraphCloudRegistryForTests,
  getCommGraphCloudSubscriptionManager,
  releaseCommGraphCloudSubscription,
  useCommGraphCloudTask,
  type CommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";

function taskOf(epicId: string): CommGraphCloudTask {
  return renderHook(() => useCommGraphCloudTask(epicId)).result.current;
}

/** A graph of the task is opened and closed again. */
function openAndClose(epicId: string): void {
  const claim = {};
  const task = taskOf(epicId);
  getCommGraphCloudSubscriptionManager(task);
  acquirePagedCloudSubscription(
    task,
    claim,
    () => ({ close: () => undefined }),
    [],
  );
  releaseCommGraphCloudSubscription(task, claim);
}

describe("useHeldCommGraphEvents", () => {
  beforeEach(__resetCommGraphCloudRegistryForTests);
  afterEach(__resetCommGraphCloudRegistryForTests);

  it("leaves nothing behind of a feed that only it looked at", () => {
    const { unmount } = renderHook(() => useHeldCommGraphEvents("looked-at"));
    const manager = getCommGraphCloudSubscriptionManager(taskOf("looked-at"));

    unmount();

    expect(manager.isDisposed()).toBe(true);
  });

  it("keeps a closed graph's feed while other tasks' graphs open and close", async () => {
    openAndClose("looked-at");
    renderHook(() => useHeldCommGraphEvents("looked-at"));
    const manager = getCommGraphCloudSubscriptionManager(taskOf("looked-at"));

    ["second", "third", "fourth"].forEach(openAndClose);
    // The registry lets go of the oldest closed feed in a microtask.
    await Promise.resolve();

    expect(manager.isDisposed()).toBe(false);
  });
});
