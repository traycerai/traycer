import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  serveArtifactShare,
  SHARE_METHODS,
} from "@/components/epic-canvas/artifact-share/__tests__/artifact-share-rig";
import { createArtifactShareServer } from "@/components/epic-canvas/artifact-share/test-support/artifact-share-server";
import { setArtifactSharingDogfoodEnvironment } from "@/lib/artifacts/artifact-sharing-dogfood";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ALPHA,
  BETA,
  fileVersion,
  NO_VERSIONS,
  singlePage,
  tileRef,
  versionButton,
  versionTileHarness,
} from "./artifact-version-tile-harness";

const mocks = vi.hoisted(() => ({
  phone: false,
  client: null as HostClient<HostRpcRegistry> | null,
  sessionClient: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));

vi.mock("@/lib/mobile-app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mobile-app")>()),
  isPhoneLayoutOnly: () => mocks.phone,
}));

// The harness mounts the tile without the session's client, which sharing asks
// through.
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.sessionClient,
}));

const harness = versionTileHarness(mocks);
const { setArtifact, setTextFile, startHost, startFileHost, mountTile } =
  harness;

beforeEach(harness.prepare);
afterEach(() => {
  harness.reset();
  mocks.sessionClient = null;
  mocks.phone = false;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a file tile's share dialog", () => {
  it("has no button in a production install", async () => {
    setTextFile(ALPHA);
    startFileHost(() => singlePage([fileVersion(1, ALPHA)]));
    const server = createArtifactShareServer({});
    const host = serveArtifactShare({
      handle: harness.handle(),
      methods: SHARE_METHODS,
      read: server.read,
      update: server.update,
    });
    mocks.sessionClient = host.client;
    setArtifactSharingDogfoodEnvironment("production");
    const tile = mountTile(tileRef("file"));
    await screen.findByText("alpha notes");

    expect(versionButton()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Share link" })).toBeNull();
    expect(tile.queryClient.isFetching()).toBe(0);
    expect(host.reads).toEqual([]);
  });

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

describe("an open HTML tile's share button", () => {
  const page = (hex: string, capturedAt: number) => ({
    manifest: {
      files: {
        "index.html": {
          sha256: hex.repeat(64),
          byteLength: 10,
          mediaType: "text/html",
        },
      },
      capturedAt,
    },
    entryPath: "index.html",
  });
  const older = page("a", 1);
  const latest = page("b", 2);

  function mountHtml(pinned: boolean, environment: "staging" | "production") {
    startHost({
      listFiles: () => NO_VERSIONS,
      htmlPages: () => ({
        versions: [
          { id: "2".repeat(64), versionNumber: 2, ...latest },
          { id: "1".repeat(64), versionNumber: 1, ...older },
        ],
        nextCursor: null,
        currentVersionNumber: 2,
      }),
    });
    setArtifact({
      kind: "html",
      folderName: "report",
      layout: "folder",
      head: {
        files: {
          "index.html": {
            ...latest.manifest.files["index.html"],
            status: "published",
          },
        },
        capturedAt: latest.manifest.capturedAt,
      },
    });
    const server = createArtifactShareServer({});
    const host = serveArtifactShare({
      handle: harness.handle(),
      methods: SHARE_METHODS,
      read: server.read,
      update: server.update,
    });
    mocks.sessionClient = host.client;
    setArtifactSharingDogfoodEnvironment(environment);
    const tile = mountTile(
      pinned
        ? { ...tileRef("html"), htmlVersion: { ...older, versionNumber: 1 } }
        : tileRef("html"),
    );
    return { ...tile, host };
  }

  it.each([
    { version: "the latest", pinned: false },
    { version: "an older", pinned: true },
  ])("opens the share dialog on $version version", async ({ pinned }) => {
    const tile = mountHtml(pinned, "staging");
    if (pinned) {
      await screen.findByRole("button", {
        name: "HTML version history: v1 of 2",
      });
    }

    await tile.user.click(
      await screen.findByRole("button", { name: "Share link" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Share artifact" }),
    ).toBeTruthy();
  });

  it("is absent in a production install", async () => {
    const tile = mountHtml(false, "production");

    expect(
      await screen.findByRole("button", {
        name: /^HTML version history/,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Share/ })).toBeNull();
    expect(tile.queryClient.isFetching()).toBe(0);
    expect(tile.host.reads).toEqual([]);
  });

  it("is the icon button on a phone", async () => {
    mocks.phone = true;
    const tile = mountHtml(false, "staging");

    await tile.user.click(await screen.findByRole("button", { name: "Share" }));

    expect(screen.queryByRole("button", { name: "Share link" })).toBeNull();
    expect(
      await screen.findByRole("dialog", { name: "Share artifact" }),
    ).toBeTruthy();
  });
});
