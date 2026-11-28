import { screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";
import {
  ALPHA,
  ARTIFACT_ID,
  BETA,
  GAMMA,
  HOST_ID,
  NO_VERSIONS,
  checkedRowLabels,
  fileVersion,
  mountTile,
  mountTileIn,
  openVersionMenu,
  rowLabels,
  singlePage,
  tileRef,
  versionButton,
  versionTileHarness,
} from "./artifact-version-tile-harness";

const mocks = vi.hoisted(() => ({
  artifacts: { byId: {}, allIds: [] } as ArtifactsSlice,
  client: null as HostClient<HostRpcRegistry> | null,
}));

// The tab's host client is the boundary: a real `HostClient` over an in-memory
// host, so the tile's own hooks, queries and byte reads run as shipped.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));

// The open epic's projection, which the tile only reads its artifact from.
vi.mock("@/lib/epic-selectors", () => ({
  useArtifactById: (id: string | null) =>
    id !== null && Object.hasOwn(mocks.artifacts.byId, id)
      ? mocks.artifacts.byId[id]
      : null,
  useEpicArtifactBodyLease: () => undefined,
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: <T,>(
    selector: (state: { artifacts: ArtifactsSlice }) => T,
  ): T => selector({ artifacts: mocks.artifacts }),
}));

const TIME_OF_DAY = /\d{1,2}:\d{2}/;

async function chooseVersion(user: UserEvent, name: RegExp): Promise<void> {
  await openVersionMenu(user);
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

const harness = versionTileHarness(mocks);
const { setArtifact, setTextFile, startFileHost } = harness;

beforeEach(harness.prepare);
afterEach(harness.reset);

describe("a file tile's version history", () => {
  it("lists a twice-replaced file's versions, shows each pick's bytes and keeps the pick on the tab until Latest", async () => {
    const v1 = fileVersion(1, ALPHA);
    const v2 = fileVersion(2, BETA);
    const v3 = fileVersion(3, GAMMA);
    const history = [v1];
    setTextFile(ALPHA);
    startFileHost(() => singlePage(history.toReversed()));
    const tile = mountTile(tileRef("file"));
    await screen.findByText("alpha notes");
    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 1 · Latest/ });
    await tile.user.keyboard("{Escape}");

    for (const replacement of [v2, v3]) {
      history.push(replacement);
      setTextFile(replacement.object);
      tile.reproject();
    }
    await screen.findByText("gamma notes, final");
    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 3 · Latest/ });
    expect(rowLabels()).toEqual([
      "Version 3 · Latest",
      "Version 2",
      "Version 1",
    ]);
    for (const row of screen.getAllByRole("menuitemradio")) {
      expect(row.textContent).toMatch(TIME_OF_DAY);
    }
    expect(checkedRowLabels()).toEqual(["Version 3 · Latest"]);

    await tile.user.click(
      screen.getByRole("menuitemradio", { name: /Version 2/ }),
    );
    await screen.findByText("beta notes, revised");
    expect(versionButton().textContent).toBe("v2 of 3");
    expect(tile.keptTile().fileVersion).toEqual(v2);

    await chooseVersion(tile.user, /Version 1/);
    await screen.findByText("alpha notes");
    expect(versionButton().textContent).toBe("v1 of 3");
    expect(tile.keptTile().fileVersion).toEqual(v1);

    await chooseVersion(tile.user, /Latest/);
    await screen.findByText("gamma notes, final");
    expect(versionButton().textContent).toBe("Latest");
    expect(tile.keptTile().fileVersion).toBeUndefined();
  });

  it("checks the picked row, not another version that holds the same bytes", async () => {
    // Version 3 put version 1's bytes back, and version 4 replaced them again.
    const versions = [
      fileVersion(4, GAMMA),
      fileVersion(3, ALPHA),
      fileVersion(2, BETA),
      fileVersion(1, ALPHA),
    ];
    setTextFile(GAMMA);
    startFileHost(() => singlePage(versions));
    const tile = mountTile(tileRef("file"));
    await screen.findByText("gamma notes, final");

    await chooseVersion(tile.user, /Version 1/);
    await screen.findByText("alpha notes");
    await openVersionMenu(tile.user);

    expect(checkedRowLabels()).toEqual(["Version 1"]);
  });

  it("pages by the host's cursor past a short page, keeping the current version as the Latest row on every page", async () => {
    const cursor = "4".repeat(64);
    const host = startFileHost((before) =>
      before === undefined
        ? {
            // Two versions for a limit of twenty, and older ones still to come.
            versions: [fileVersion(5, GAMMA), fileVersion(4, BETA)],
            nextCursor: cursor,
            currentVersionNumber: 5,
          }
        : {
            versions: [fileVersion(3, ALPHA), fileVersion(2, BETA)],
            nextCursor: null,
            currentVersionNumber: 5,
          },
    );
    setTextFile(GAMMA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("gamma notes, final");
    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 4/ });
    expect(rowLabels()).toEqual(["Version 5 · Latest", "Version 4"]);
    expect(
      screen.queryByRole("menuitem", { name: "Newest versions" }),
    ).toBeNull();

    await tile.user.click(
      screen.getByRole("menuitem", { name: "Older versions" }),
    );
    await screen.findByRole("menuitemradio", { name: /Version 3/ });
    expect(host.fileListRequests.at(-1)).toEqual({
      artifactId: ARTIFACT_ID,
      before: cursor,
    });
    expect(rowLabels()).toEqual([
      "Version 5 · Latest",
      "Version 3",
      "Version 2",
    ]);
    expect(
      screen.queryByRole("menuitem", { name: "Older versions" }),
    ).toBeNull();

    await tile.user.click(
      screen.getByRole("menuitem", { name: "Newest versions" }),
    );
    await screen.findByRole("menuitemradio", { name: /Version 4/ });
    expect(rowLabels()).toEqual(["Version 5 · Latest", "Version 4"]);

    // A pick from the older page stays checked once the list leaves its page.
    await tile.user.click(
      screen.getByRole("menuitem", { name: "Older versions" }),
    );
    await tile.user.click(
      await screen.findByRole("menuitemradio", { name: /Version 3/ }),
    );
    await screen.findByText("alpha notes");
    expect(versionButton().textContent).toBe("v3 of 5");
    await openVersionMenu(tile.user);
    await tile.user.click(
      screen.getByRole("menuitem", { name: "Newest versions" }),
    );
    await screen.findByRole("menuitemradio", { name: /Version 4/ });
    expect(rowLabels()).toEqual([
      "Version 5 · Latest",
      "Version 3",
      "Version 4",
    ]);
    expect(checkedRowLabels()).toEqual(["Version 3"]);
  });

  it("reads a saved pin on the version that is now current as Latest", async () => {
    const current = fileVersion(3, GAMMA);
    setTextFile(GAMMA);
    startFileHost(() => singlePage([current, fileVersion(2, BETA)]));
    const tile = mountTile({ ...tileRef("file"), fileVersion: current });

    await screen.findByRole("button", {
      name: "File version history: Latest",
    });
    await screen.findByText("gamma notes, final");
    await openVersionMenu(tile.user);

    expect(rowLabels()).toEqual(["Version 3 · Latest", "Version 2"]);
    expect(checkedRowLabels()).toEqual(["Version 3 · Latest"]);
  });

  it("opens a saved pin's menu on a host without the method without asking for the list", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["epic.readArtifactObject"]);
    const host = startFileHost(() => NO_VERSIONS);
    setTextFile(GAMMA);
    const tile = mountTile({
      ...tileRef("file"),
      fileVersion: fileVersion(1, ALPHA),
    });
    await screen.findByText("alpha notes");

    await openVersionMenu(tile.user);
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));

    expect(rowLabels()).toEqual(["Latest", "Version 1"]);
    expect(checkedRowLabels()).toEqual(["Version 1"]);
    expect(host.fileListRequests).toEqual([]);
  });

  it("plays a saved older recording from the cloud, though the live file is not uploaded yet", async () => {
    const recording = (hex: string): Omit<ArtifactObjectRef, "status"> => ({
      sha256: hex.repeat(64),
      byteLength: 8,
      mediaType: "video/mp4",
    });
    const older = fileVersion(1, recording("d"));
    setArtifact({
      kind: "file",
      folderName: "demo.mp4",
      object: { ...recording("e"), status: "queued" },
    });
    startFileHost(() => ({
      versions: [older],
      nextCursor: null,
      currentVersionNumber: null,
    }));

    mountTile({ ...tileRef("file"), fileVersion: older });

    await waitFor(() => {
      expect(document.querySelector("video")?.getAttribute("src")).toBe(
        `https://cdn.example/${older.object.sha256}`,
      );
    });
  });

  it("offers no picker and asks for no list on a host without the method, still showing the file", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["epic.readArtifactObject"]);
    const host = startFileHost(() => NO_VERSIONS);
    setTextFile(ALPHA);

    const tile = mountTile(tileRef("file"));
    await screen.findByText("alpha notes");
    // Every query the tile started has answered.
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));

    expect(
      screen.queryByRole("button", { name: /File version history/ }),
    ).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(host.fileListRequests).toEqual([]);
  });

  it("offers no picker and asks for no list outside a view tab", async () => {
    const host = startFileHost(() => NO_VERSIONS);
    setTextFile(ALPHA);

    const tile = mountTileIn(tileRef("file"), "preview");
    await screen.findByText("alpha notes");
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));

    expect(
      screen.queryByRole("button", { name: /File version history/ }),
    ).toBeNull();
    expect(host.fileListRequests).toEqual([]);
  });

  it("offers only Latest when the host lists no versions", async () => {
    startFileHost(() => NO_VERSIONS);
    setTextFile(ALPHA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("alpha notes");
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
    expect(versionButton().textContent).toBe("Latest");

    await openVersionMenu(tile.user);

    expect(rowLabels()).toEqual(["Latest"]);
    expect(checkedRowLabels()).toEqual(["Latest"]);
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
  });

  it("keeps showing the live file when the list fails, and lists again on Retry", async () => {
    let failing = true;
    startFileHost(() => {
      if (failing) throw new Error("list failed");
      return singlePage([fileVersion(2, BETA), fileVersion(1, ALPHA)]);
    });
    setTextFile(BETA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("beta notes, revised");
    // The list has failed before the menu is first opened.
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
    await openVersionMenu(tile.user);
    const retry = await screen.findByRole("menuitem", {
      name: "Couldn't load versions. Retry",
    });
    expect(screen.getByText("beta notes, revised")).toBeTruthy();

    failing = false;
    await tile.user.click(retry);

    await screen.findByRole("menuitemradio", { name: /Version 1/ });
    expect(rowLabels()).toEqual(["Version 2 · Latest", "Version 1"]);
  });
});
