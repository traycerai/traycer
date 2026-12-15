import { expect, it, onTestFinished } from "vitest";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { retainedTopLevelSurfaceKeys } from "@/stores/tabs/top-level-surface-retention";
import { createManagedDataByteBudget } from "../managed-data-byte-budget";
import { getRetentionProfile } from "../retention-profile";

it("keeps a loaded task beyond the five mounted surfaces until byte pressure evicts it", () => {
  const registry = getOpenEpicRegistry();
  __setAgentActivityPlaneAnsweringForTests();
  onTestFinished(() => {
    registry.disposeAll();
    __resetAgentActivityStoreForTests();
  });
  const ids = ["a", "b", "c", "d", "e", "f", "g"];
  const mounted = retainedTopLevelSurfaceKeys(ids, ["g"], [...ids].reverse());
  const handles = ids.map((id) => newEmptyEpicSession(id, "test-host"));
  for (const id of ids) {
    if (!mounted.includes(id)) registry.releaseMounted(id);
  }
  const warm = registry.peek("a");
  const start = performance.now();
  const returned =
    warm === null
      ? newEmptyEpicSession("a", "test-host")
      : registry.acquireMounted("a", () => {
          throw new Error("Live task rebuilt");
        });
  const elapsed = performance.now() - start;
  registry.releaseMounted("a");
  const before = registry.size();
  expect(returned).toBe(handles[0]);
  expect(registry.peek("b")).toBe(handles[1]);

  // Charge 24 MiB per session so seven need one eviction under the 160 MiB budget.
  const budget = createManagedDataByteBudget({
    readAccountedBytes: () => registry.size() * 24 * 1024 * 1024,
    readLimitBytes: () => getRetentionProfile().maxManagedDataBytes,
    evictOldestChat: () => false,
    evictOldestTask: () => registry.evictOldestEligibleForByteBudget(),
    scheduleMicrotask: (run) => run(),
  });
  budget.noteSettlement();
  process.stdout.write(
    `task return mounted=${mounted.length} before=${before} after=${registry.size()} sameStore=${returned === handles[0]} returnMs=${elapsed.toFixed(2)}\n`,
  );
  expect(mounted).toEqual(["c", "d", "e", "f", "g"]);
  expect(registry.peek("b")).toBeNull();
  expect(ids.filter((id) => registry.peek(id) !== null)).toEqual([
    "a",
    ...mounted,
  ]);
  expect(returned.store.getState().snapshotLoaded).toBe(true);
});
