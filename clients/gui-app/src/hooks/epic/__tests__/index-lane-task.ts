/**
 * A task read through the artifact index lane, for suites of its readers: the
 * fake lane stands in for the serving computer, the real session controller,
 * registry and stores sit above it. A suite adds the `vi.mock` calls the
 * worked example `epic-session-provider.artifact-index.test.tsx` names.
 */
import { createElement, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { createAppQueryClient } from "@/lib/query-client";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  fakeArtifactIndexLaneSource,
  setTestArtifactIndexLane,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

export const TASK_EPIC_ID = "epic-index-lane";

const noStreamClient: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const openedProjections: OpenedStoreForTest[] = [];

export function resetIndexLaneTask(): void {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
}

export function disposeIndexLaneTask(): void {
  for (const handle of openedProjections.splice(0)) handle.dispose();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  useSelectionAuthorityStore.getState().reset();
}

/** The task's lane, holding `entries`, turned on for the sessions this test opens. */
export function indexLaneWith(
  entries: readonly FakeIndexEntry[],
): FakeEpicIndexLane {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  setTestArtifactIndexLane(fakeArtifactIndexLaneSource(lane));
  return lane;
}

/**
 * The task's tab, with its projection handle open and empty beneath the
 * index session the tab publishes: a reader reaches both, as in the app, and
 * only the pin can answer for an artifact.
 */
export function InIndexLaneTask(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [projection] = useState((): OpenedStoreForTest => {
    const opened = openStoreForTest({
      epicId: TASK_EPIC_ID,
      userId: null,
      factories: { streamClientFactory: noStreamClient, laneSelection: null },
      writeCommand: null,
    });
    openedProjections.push(opened);
    return opened;
  });
  const [queryClient] = useState(createAppQueryClient);
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(TestEpicSessionTab, {
      epicId: TASK_EPIC_ID,
      tabId: "tab-index-lane",
      children: createElement(
        EpicSessionContext.Provider,
        { value: projection },
        props.children,
      ),
    }),
  );
}

/** Runs a change on the serving computer, and lets the app hear it. */
export function onTheLane(change: () => void): void {
  act(() => {
    change();
  });
}

/**
 * Opens the task on the lane so its index session is published and warm, then
 * unmounts the tab: a later render of the task reuses that session, and a test
 * can hold or drop the lane before anything pins.
 */
export async function attachIndexLane(lane: FakeEpicIndexLane): Promise<void> {
  render(createElement(InIndexLaneTask, { children: null }));
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  await waitFor(() => expect(lane.sessions).toHaveLength(1));
  cleanup();
}
