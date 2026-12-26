/**
 * A component under an open task tab reaches the task's artifact index
 * session through `EpicSessionProvider`, and reads a pin from the lane.
 */
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  permissiveArtifactIndexLaneSource,
  setTestArtifactIndexLane,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-provider-index";

function PinProbe(): ReactElement {
  const view = useArtifactPin("doc", "row");
  const session = useArtifactIndexSession();
  return (
    <div>
      <p role="status">{view === null ? "none" : view.state}</p>
      <p role="note">{view?.state === "live" ? view.row.artifact.title : ""}</p>
      <p role="log">{session === null ? "no session" : "session"}</p>
    </div>
  );
}

describe("EpicSessionProvider: the artifact index session", () => {
  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
  });
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    useSelectionAuthorityStore.getState().reset();
  });

  it("reads a pin live from the lane under a tab whose session is served by it", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf("doc", { title: "Design doc" })]);
    setTestArtifactIndexLane(permissiveArtifactIndexLaneSource(lane));

    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId="tab-provider-index">
        <PinProbe />
      </TestEpicSessionTab>,
    );

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("live"),
    );
    expect(screen.getByRole("note").textContent).toBe("Design doc");
    expect(screen.getByRole("log").textContent).toBe("session");
  });
});
