/**
 * The artifact record a session handle answers on the legacy arm: a handle the
 * lane source says reads through the index lane, but whose legacy adapter
 * fills the projection from the root document, answers from the projection and
 * never `pending`.
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  deliverTestLegacyEpicSnapshot,
  defaultTestEpicSessionEnvironment,
  fakeArtifactIndexLaneSource,
  installTestEpicSessionEnvironment,
  installTestLegacyEpicStreamFactory,
  openTestEpicTab,
  setTestArtifactIndexLane,
  type ControlledTestEpicStream,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const EPIC_ID = "epic-artifact-record";
const ARTIFACT_ID = "artifact-record-1";

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: "host-a",
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      },
    ],
    readyComputers: ["host-a"],
    pool: "disabled",
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

it("answers from the projection on the legacy arm, though the lane source says the handle reads through the lane", async () => {
  setTestArtifactIndexLane(
    fakeArtifactIndexLaneSource(
      new FakeEpicIndexLane({ autoConnect: true, mode: "sync" }),
    ),
  );
  const streams: ControlledTestEpicStream[] = [];
  installTestLegacyEpicStreamFactory(streams);
  openTestEpicTab("t1", EPIC_ID, "Title");
  __syncEpicParkingOpenTabsForTests();
  getEpicSessionController().attachSurface(EPIC_ID, "t1");
  await waitFor(() => expect(streams).toHaveLength(1));
  act(() => deliverTestLegacyEpicSnapshot(streams[0], "room-a"));
  await waitFor(() =>
    expect(
      getEpicSessionController().readTabSnapshot(EPIC_ID, "t1").handle,
    ).not.toBeNull(),
  );
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  expect(handle.store.getState().installedArm).toBe("legacy");
  expect(handle.readArtifactRecord?.(ARTIFACT_ID)).toEqual({
    state: "unknown",
  });

  act(() =>
    handle.store.setState({
      artifacts: {
        byId: {
          [ARTIFACT_ID]: {
            id: ARTIFACT_ID,
            kind: "spec",
            title: "Doc",
            folderName: "doc",
            parentId: null,
            artifactRoomId: null,
            createdAt: 0,
            updatedAt: 0,
            status: null,
            createdManually: true,
          },
        },
        allIds: [ARTIFACT_ID],
      },
    }),
  );

  expect(handle.readArtifactRecord?.(ARTIFACT_ID)).toEqual({
    state: "live",
    kind: "spec",
  });
});
