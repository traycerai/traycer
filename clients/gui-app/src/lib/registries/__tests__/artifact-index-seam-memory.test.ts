/**
 * The rows an index session holds, counted in the process's memory telemetry
 * for as long as the session is open. Driven through
 * `openArtifactIndexSession`, the seam the session controller opens every
 * task's index session through, against the fake serving computer.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { openArtifactIndexSession } from "@/lib/registries/artifact-index-seam";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { collectReplicaMemoryTelemetry } from "@/stores/replica-memory/memory-telemetry";
import {
  ensureProcessMemoryRuntime,
  resetProcessMemoryRuntimeForTests,
} from "@/stores/replica-memory/process-memory-accountant";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
  indexPinOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

const ROOT_ROWS = 5;
const PINNED = ["a00001", "a00003"];

function indexRows(): number {
  return collectReplicaMemoryTelemetry(
    ensureProcessMemoryRuntime(createRendererRuntimeEnvironment()),
  ).artifactIndexRows;
}

/** Resolves once the session's store holds the root rows and every pin's answer. */
function populated(session: ArtifactIndexSession): Promise<void> {
  const holdsEverything = (): boolean => {
    const state = session.store.getState();
    const level = indexLevelOf(state, canonicalIndexLevelKey(ROOT_LEVEL));
    return (
      level?.ranges.some((range) => range.rows.length === ROOT_ROWS) === true &&
      PINNED.every((id) => (indexPinOf(state, id)?.answer ?? null) !== null)
    );
  };
  if (holdsEverything()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = session.store.subscribe(() => {
      if (!holdsEverything()) return;
      unsubscribe();
      resolve();
    });
  });
}

function openSessionHolding(epicId: string): ArtifactIndexSession {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(rootEntries(ROOT_ROWS));
  const session = openArtifactIndexSession(epicId, lane, null, null);
  session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: ROOT_ROWS });
  for (const id of PINNED) session.acquirePin(id, "row");
  return session;
}

describe("artifactIndexRows in memory telemetry", () => {
  beforeEach(() => {
    resetProcessMemoryRuntimeForTests();
  });
  afterEach(() => {
    resetProcessMemoryRuntimeForTests();
  });

  it("counts a session's held range rows and pins while it is open, and none after it is disposed", async () => {
    expect(indexRows()).toBe(0);

    const session = openSessionHolding("epic-rows");
    await populated(session);

    expect(indexRows()).toBe(ROOT_ROWS + PINNED.length);

    session.dispose();

    expect(indexRows()).toBe(0);
  });

  it("sums the sessions of every open task, and drops only the one disposed", async () => {
    const first = openSessionHolding("epic-rows-a");
    const second = openSessionHolding("epic-rows-b");
    await Promise.all([populated(first), populated(second)]);

    expect(indexRows()).toBe(2 * (ROOT_ROWS + PINNED.length));

    first.dispose();

    expect(indexRows()).toBe(ROOT_ROWS + PINNED.length);

    second.dispose();
  });
});
