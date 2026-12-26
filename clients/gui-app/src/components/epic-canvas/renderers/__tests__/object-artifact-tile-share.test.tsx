import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  serveArtifactShare,
  SHARE_METHODS,
} from "@/components/epic-canvas/artifact-share/__tests__/artifact-share-rig";
import { createArtifactShareServer } from "@/components/epic-canvas/artifact-share/test-support/artifact-share-server";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ALPHA,
  BETA,
  fileVersion,
  singlePage,
  tileRef,
  versionButton,
  versionTileHarness,
} from "./artifact-version-tile-harness";

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  sessionClient: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));

// The harness mounts the tile without the session's client, which sharing asks
// through.
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.sessionClient,
}));

const harness = versionTileHarness(mocks);
const { setTextFile, startFileHost, mountTile } = harness;

beforeEach(harness.prepare);
afterEach(() => {
  harness.reset();
  mocks.sessionClient = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a file tile's share dialog", () => {
  it("outlasts a new version of the file, with what was typed into it", async () => {
    setTextFile(ALPHA);
    startFileHost(() => singlePage([fileVersion(1, ALPHA)]));
    const server = createArtifactShareServer({});
    mocks.sessionClient = serveArtifactShare({
      handle: harness.handle(),
      methods: SHARE_METHODS,
      read: server.read,
      update: server.update,
    }).client;
    const tile = mountTile(tileRef("file"));
    await screen.findByText("alpha notes");
    const viewerControl = versionButton();
    await tile.user.click(
      await screen.findByRole("button", { name: "Share link" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Share artifact",
    });
    await tile.user.type(
      await within(dialog).findByRole("textbox", { name: "Email address" }),
      "ada@example.com{Enter}",
    );

    setTextFile(BETA);
    await screen.findByText("beta notes, revised");

    // The viewer, and its toolbar with it, started over.
    expect(viewerControl.isConnected).toBe(false);
    expect(screen.getByRole("dialog", { name: "Share artifact" })).toBe(dialog);
    expect(
      within(dialog).getByRole("list", { name: "Pending invites" }).textContent,
    ).toBe("ada@example.com");
  });
});
