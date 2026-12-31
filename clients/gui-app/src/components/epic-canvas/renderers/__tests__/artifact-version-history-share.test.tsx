/** The Share button in a Markdown artifact's corner. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  serveArtifactShare,
  SHARE_METHODS,
} from "@/components/epic-canvas/artifact-share/__tests__/artifact-share-rig";
import { createArtifactShareServer } from "@/components/epic-canvas/artifact-share/test-support/artifact-share-server";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ArtifactVersionHistoryEntryPoint } from "@/components/epic-canvas/renderers/artifact-version-history";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { setArtifactSharingDogfoodEnvironment } from "@/lib/artifacts/artifact-sharing-dogfood";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

// The corner asks for the tab's client only once history is open.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

let handle: OpenedStoreForTest;

beforeEach(() => {
  handle = openSeededArtifactStore("epic-corner-share", [], null);
});

afterEach(() => {
  cleanup();
  handle.store.getState().dispose();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function mountCorner(environment: "staging" | "production") {
  const server = createArtifactShareServer({});
  const host = serveArtifactShare({
    handle,
    // Version history beside Share: what else the corner holds.
    methods: [
      ...SHARE_METHODS,
      "epic.artifactVersions.list",
      "epic.artifactVersions.getBlob",
    ],
    read: server.read,
    update: server.update,
  });
  setArtifactSharingDogfoodEnvironment(environment);
  render(
    <TabHostContext.Provider value={mockLocalHostEntry.hostId}>
      <ArtifactVersionHistoryEntryPoint artifactId="artifact-1" />
    </TabHostContext.Provider>,
    { wrapper: host.Wrapper },
  );
  return host;
}

describe("a Markdown artifact's Share button", () => {
  it("opens the share dialog in a staging install", async () => {
    mountCorner("staging");

    fireEvent.click(await screen.findByRole("button", { name: "Share" }));

    expect(
      await screen.findByRole("dialog", { name: "Share artifact" }),
    ).toBeTruthy();
  });

  it("is absent in a production install", () => {
    const host = mountCorner("production");

    expect(screen.getByTestId("artifact-version-history-entry")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(host.queryClient.isFetching()).toBe(0);
    expect(host.reads).toEqual([]);
  });
});
