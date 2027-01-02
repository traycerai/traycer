/** What an artifact tab says while nothing confirms that its artifact exists. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { PendingArtifactTabBody } from "../pending-artifact-tab-body";

vi.mock("@/hooks/host/use-host-credential-status", () => ({
  useHostNeedsSignIn: () => false,
}));

const CONNECT = "Connect to open this artifact.";

let task: OpenedStoreForTest;

function renderBody(unconfirmed: boolean): void {
  render(
    <EpicSessionContext.Provider value={task}>
      <PendingArtifactTabBody hostId="host-a" unconfirmed={unconfirmed} />
    </EpicSessionContext.Provider>,
  );
}

const shown = () => screen.getByRole("status").textContent;

beforeEach(() => {
  task = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
});

afterEach(() => {
  cleanup();
  task.dispose();
});

describe("PendingArtifactTabBody", () => {
  it("asks for a connection while the computer lacks the artifact and has no cloud, and loads once it is back", () => {
    task.store.setState({
      hasFreshCloudSyncStatus: true,
      cloudSyncStatus: "disconnected",
    });
    renderBody(true);
    expect(shown()).toBe(CONNECT);

    act(() => task.store.setState({ cloudSyncStatus: "connected" }));
    expect(shown()).toBe("Loading…");
  });

  it("keeps loading while the computer only sends a change again, which the cloud may have answered", () => {
    task.store.setState({
      hasFreshCloudSyncStatus: true,
      cloudSyncStatus: "reconnecting",
    });
    renderBody(true);
    expect(shown()).toBe("Loading…");
  });

  it("keeps loading while only the computer's live updates are delayed", () => {
    task.store.setState({
      hasFreshCloudSyncStatus: true,
      cloudSyncStatus: "connected",
      liveUpdatesDelayed: true,
    });
    renderBody(true);
    expect(shown()).toBe("Loading…");
  });

  it("keeps loading while the computer has not said whether it is connected", () => {
    task.store.setState({
      hasFreshCloudSyncStatus: false,
      cloudSyncStatus: "disconnected",
    });
    renderBody(true);
    expect(shown()).toBe("Loading…");
  });

  it("keeps loading without a cloud while the computer's own answer is still to come", () => {
    task.store.setState({
      hasFreshCloudSyncStatus: true,
      cloudSyncStatus: "disconnected",
    });
    renderBody(false);
    expect(shown()).toBe("Loading…");
  });
});
