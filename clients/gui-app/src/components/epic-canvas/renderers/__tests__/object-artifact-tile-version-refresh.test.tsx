import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { EpicListFileArtifactVersionsResponse } from "@traycer/protocol/host/epic/file-artifact-versions";
import type {
  EpicListHtmlArtifactVersionsResponse,
  HtmlArtifactVersion,
  HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import {
  ALPHA,
  ARTIFACT_ID,
  BETA,
  GAMMA,
  NO_HTML_VERSIONS,
  NO_VERSIONS,
  checkedRowLabels,
  fileVersion,
  openVersionMenu,
  rowLabels,
  showOlderVersions,
  singlePage,
  tileRef,
  versionButton,
  versionTileHarness,
} from "./artifact-version-tile-harness";

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

// The tab's host client is the boundary: a real `HostClient` over an in-memory
// host, so the tile's own hooks, queries and byte reads run as shipped.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));

// jsdom runs no frame; the html cases read only the version button above it.
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: () => <div data-testid="sandbox-frame" />,
}));

const harness = versionTileHarness(mocks);
const {
  setHtmlPage,
  writeTextFile,
  setTextFile,
  startHost,
  startFileHost,
  mountTile,
} = harness;

beforeEach(harness.prepare);
afterEach(() => {
  vi.useRealTimers();
  harness.reset();
});

/** Moves the fake clock on, letting the reads it fires answer and draw. */
function passTime(ms: number): Promise<void> {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("a file tile's version list as it is read again", () => {
  it("lists the versions a revert hid once the menu opens, though the reverted bytes' list is still fresh", async () => {
    const history = [fileVersion(1, ALPHA)];
    setTextFile(ALPHA);
    startFileHost(() => singlePage(history.toReversed()));
    const tile = mountTile(tileRef("file"));
    await screen.findByText("alpha notes");
    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 1 · Latest/ });
    await tile.user.keyboard("{Escape}");

    // The history records each state after the file has already changed, so
    // the list asked for the replacement does not hold it yet.
    setTextFile(BETA);
    await screen.findByText("beta notes, revised");
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
    history.push(fileVersion(2, BETA), fileVersion(3, ALPHA));
    setTextFile(ALPHA);
    await screen.findByText("alpha notes");

    await openVersionMenu(tile.user);

    await screen.findByRole("menuitemradio", { name: /Version 2/ });
    expect(rowLabels()).toEqual([
      "Version 3 · Latest",
      "Version 2",
      "Version 1",
    ]);
  });

  it("moves a pinned button's total when the file is replaced, without the menu being opened", async () => {
    const pinned = fileVersion(1, ALPHA);
    const history = [pinned, fileVersion(2, BETA)];
    setTextFile(BETA);
    startFileHost(() => singlePage(history.toReversed()));
    mountTile({ ...tileRef("file"), fileVersion: pinned });
    await screen.findByRole("button", {
      name: "File version history: v1 of 2",
    });

    history.push(fileVersion(3, GAMMA));
    setTextFile(GAMMA);

    await screen.findByRole("button", {
      name: "File version history: v1 of 3",
    });
  });

  it("moves a pinned button to v3 of 4 after a change the server accepts late, then asks no more", async () => {
    vi.useFakeTimers();
    let answer = singlePage([fileVersion(3, ALPHA)]);
    const host = startFileHost(() => answer);
    setTextFile(ALPHA);
    mountTile({ ...tileRef("file"), fileVersion: fileVersion(3, ALPHA) });
    await passTime(100);

    // On show here before the server has it, so its list has not moved.
    writeTextFile(ARTIFACT_ID, BETA, "queued");
    await passTime(100);
    expect(versionButton().textContent).toBe("v3");
    const readsUnaccepted = host.fileListRequests.length;
    await passTime(60_000);
    expect(host.fileListRequests).toHaveLength(readsUnaccepted);

    answer = {
      versions: [fileVersion(3, ALPHA)],
      nextCursor: null,
      currentVersionNumber: null,
    };
    writeTextFile(ARTIFACT_ID, BETA, "published");
    await passTime(100);
    expect(host.fileListRequests).toHaveLength(readsUnaccepted + 1);

    await passTime(59_000);
    expect(host.fileListRequests).toHaveLength(readsUnaccepted + 1);
    await passTime(1_000);
    // Still in no version, so the tile waits another minute.
    expect(host.fileListRequests).toHaveLength(readsUnaccepted + 2);
    expect(versionButton().textContent).toBe("v3");

    answer = singlePage([fileVersion(4, BETA), fileVersion(3, ALPHA)]);
    await passTime(60_000);
    expect(versionButton().textContent).toBe("v3 of 4");
    const readsOnceNamed = host.fileListRequests.length;
    await passTime(10 * 60_000);
    expect(host.fileListRequests).toHaveLength(readsOnceNamed);
  });

  it("does not restart a list read still in flight when the menu is opened again", async () => {
    const page = singlePage([fileVersion(2, BETA), fileVersion(1, ALPHA)]);
    const held = Promise.withResolvers<EpicListFileArtifactVersionsResponse>();
    let answered = false;
    const host = startFileHost(() => {
      if (answered) return held.promise;
      answered = true;
      return page;
    });
    setTextFile(BETA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("beta notes, revised");
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));

    await openVersionMenu(tile.user);
    await waitFor(() => expect(host.fileListRequests).toHaveLength(2));
    await tile.user.keyboard("{Escape}");
    await openVersionMenu(tile.user);
    held.resolve(page);
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));

    expect(host.fileListRequests).toHaveLength(2);
  });

  it("keeps the total on a pinned button while the next page is still loading", async () => {
    const cursor = "4".repeat(64);
    const pinned = fileVersion(4, BETA);
    const older = Promise.withResolvers<EpicListFileArtifactVersionsResponse>();
    const host = startFileHost((before) =>
      before === undefined
        ? {
            versions: [fileVersion(5, GAMMA), pinned],
            nextCursor: cursor,
            currentVersionNumber: 5,
          }
        : older.promise,
    );
    setTextFile(GAMMA);
    const tile = mountTile({ ...tileRef("file"), fileVersion: pinned });
    await screen.findByText("beta notes, revised");
    await screen.findByRole("button", {
      name: "File version history: v4 of 5",
    });

    await showOlderVersions(tile.user);
    await waitFor(() =>
      expect(host.fileListRequests.at(-1)?.before).toBe(cursor),
    );
    await tile.user.keyboard("{Escape}");

    expect(versionButton().textContent).toBe("v4 of 5");
    // The page was still on its way for that reading.
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(1));
    older.resolve({
      versions: [fileVersion(3, ALPHA)],
      nextCursor: null,
      currentVersionNumber: 5,
    });
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
  });

  it("never lists one artifact's versions for the next one a reused tile shows", async () => {
    const otherId = "artifact-2";
    const unanswered =
      Promise.withResolvers<EpicListFileArtifactVersionsResponse>();
    const host = startHost({
      listFiles: (_before, artifactId) =>
        artifactId === ARTIFACT_ID
          ? singlePage([fileVersion(2, BETA), fileVersion(1, ALPHA)])
          : unanswered.promise,
      htmlPages: () => NO_HTML_VERSIONS,
    });
    setTextFile(BETA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("beta notes, revised");
    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 1/ });
    await tile.user.keyboard("{Escape}");

    writeTextFile(otherId, GAMMA, "published");
    tile.reuseFor({
      ...tileRef("file"),
      id: otherId,
      instanceId: "instance-2",
    });
    await screen.findByText("gamma notes, final");
    await waitFor(() =>
      expect(host.fileListRequests.at(-1)?.artifactId).toBe(otherId),
    );
    await openVersionMenu(tile.user);

    // No row of the first artifact's is there to be picked as this one's pin.
    expect(rowLabels()).toEqual(["Latest"]);
  });

  it("does not show the replaced content's list while the new content's is still loading", async () => {
    const unanswered =
      Promise.withResolvers<EpicListFileArtifactVersionsResponse>();
    let replaced = false;
    startFileHost(() =>
      replaced
        ? unanswered.promise
        : singlePage([fileVersion(2, BETA), fileVersion(1, ALPHA)]),
    );
    setTextFile(BETA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("beta notes, revised");
    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 1/ });
    await tile.user.keyboard("{Escape}");

    replaced = true;
    setTextFile(GAMMA);
    await screen.findByText("gamma notes, final");
    await openVersionMenu(tile.user);

    expect(rowLabels()).toEqual(["Latest"]);
  });

  it("keeps a pin on show when the version the host calls current does not hold the live file's bytes", async () => {
    const pinned = fileVersion(2, BETA);
    // The host's current version lags the file the task now holds, so the live
    // bytes have no number.
    startFileHost(() => singlePage([pinned, fileVersion(1, ALPHA)]));
    setTextFile(GAMMA);
    const tile = mountTile({ ...tileRef("file"), fileVersion: pinned });
    await screen.findByText("beta notes, revised");

    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 1/ });

    expect(checkedRowLabels()).toEqual(["Version 2"]);
    expect(rowLabels()).toEqual(["Latest", "Version 2", "Version 1"]);
    await tile.user.keyboard("{Escape}");
    expect(versionButton().textContent).toBe("v2");
    await screen.findByText("beta notes, revised");
  });

  it("keeps Latest unnumbered on an older page once the newest page's current version held other bytes", async () => {
    const cursor = "4".repeat(64);
    startFileHost((before) =>
      before === undefined
        ? {
            versions: [fileVersion(5, BETA), fileVersion(4, ALPHA)],
            nextCursor: cursor,
            currentVersionNumber: 5,
          }
        : {
            versions: [fileVersion(3, ALPHA)],
            nextCursor: null,
            currentVersionNumber: 5,
          },
    );
    setTextFile(GAMMA);
    const tile = mountTile({
      ...tileRef("file"),
      fileVersion: fileVersion(4, ALPHA),
    });
    await screen.findByText("alpha notes");
    await openVersionMenu(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 5/ });
    expect(rowLabels()).toEqual(["Latest", "Version 5", "Version 4"]);
    await tile.user.keyboard("{Escape}");

    await showOlderVersions(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 3/ });

    expect(rowLabels()).toEqual(["Latest", "Version 4", "Version 3"]);
    await tile.user.keyboard("{Escape}");
    expect(versionButton().textContent).toBe("v4");
  });

  it("keeps a pin's own bytes on show when the host calls its number current, off the shown page, over other live bytes", async () => {
    startFileHost(() => ({
      versions: [fileVersion(5, ALPHA), fileVersion(4, ALPHA)],
      nextCursor: "4".repeat(64),
      currentVersionNumber: 2,
    }));
    setTextFile(GAMMA);
    const tile = mountTile({
      ...tileRef("file"),
      fileVersion: fileVersion(2, BETA),
    });
    // Until the list answers, any pin is on show.
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));

    await screen.findByText("beta notes, revised");
    // No page lists the version called current, so it numbers nothing as live.
    expect(versionButton().textContent).toBe("v2");
  });

  it("pages while the read the menu's opening started is still in flight", async () => {
    const cursor = "4".repeat(64);
    const newest: EpicListFileArtifactVersionsResponse = {
      versions: [fileVersion(5, GAMMA), fileVersion(4, BETA)],
      nextCursor: cursor,
      currentVersionNumber: 5,
    };
    const reread =
      Promise.withResolvers<EpicListFileArtifactVersionsResponse>();
    let answered = false;
    const host = startFileHost((before) => {
      if (before !== undefined) return NO_VERSIONS;
      if (answered) return reread.promise;
      answered = true;
      return newest;
    });
    setTextFile(GAMMA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("gamma notes, final");
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
    await openVersionMenu(tile.user);
    await waitFor(() => expect(host.fileListRequests).toHaveLength(2));
    const older = screen.getByRole("menuitem", { name: "Older versions" });
    expect(older.getAttribute("aria-disabled")).toBeNull();

    await tile.user.click(older);

    await waitFor(() =>
      expect(host.fileListRequests.at(-1)?.before).toBe(cursor),
    );
  });

  it("disables both page choices while a page is loading", async () => {
    const cursor = "4".repeat(64);
    const older = Promise.withResolvers<EpicListFileArtifactVersionsResponse>();
    startFileHost((before) =>
      before === undefined
        ? {
            versions: [fileVersion(5, GAMMA), fileVersion(4, BETA)],
            nextCursor: cursor,
            currentVersionNumber: 5,
          }
        : older.promise,
    );
    setTextFile(GAMMA);
    const tile = mountTile(tileRef("file"));
    await screen.findByText("gamma notes, final");

    await showOlderVersions(tile.user);

    for (const name of ["Newest versions", "Older versions"]) {
      const choice = await screen.findByRole("menuitem", { name });
      expect(choice.getAttribute("aria-disabled")).toBe("true");
    }
    older.resolve({
      versions: [fileVersion(3, ALPHA)],
      nextCursor: null,
      currentVersionNumber: 5,
    });
    await screen.findByRole("menuitemradio", { name: /Version 3/ });
    expect(
      screen
        .getByRole("menuitem", { name: "Newest versions" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });
});

describe("an html tile's pinned version number", () => {
  function bundle(
    capturedAt: number,
    hex: string,
  ): HtmlArtifactVersionSelection {
    return {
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
    };
  }

  function htmlVersion(
    versionNumber: number,
    selection: HtmlArtifactVersionSelection,
  ): HtmlArtifactVersion {
    return {
      id: String(versionNumber).repeat(64),
      versionNumber,
      entryPath: selection.entryPath,
      manifest: selection.manifest,
    };
  }

  const PINNED = bundle(3, "c");
  const LIVE = bundle(4, "d");
  const CURSOR = "3".repeat(64);
  const NEWEST_PAGE: EpicListHtmlArtifactVersionsResponse = {
    versions: [htmlVersion(4, LIVE), htmlVersion(3, PINNED)],
    nextCursor: CURSOR,
    currentVersionNumber: 4,
  };
  const OLDER_PAGE: EpicListHtmlArtifactVersionsResponse = {
    versions: [htmlVersion(2, bundle(2, "b")), htmlVersion(1, bundle(1, "a"))],
    nextCursor: null,
    currentVersionNumber: 4,
  };

  /** A tile on `pin`, over a page whose live bundle is `LIVE`. */
  function mountHtmlPin(
    pin: HtmlArtifactVersionSelection,
    olderPage: () => Promise<EpicListHtmlArtifactVersionsResponse>,
  ) {
    const host = startHost({
      listFiles: () => NO_VERSIONS,
      htmlPages: (before) => (before === undefined ? NEWEST_PAGE : olderPage()),
    });
    setHtmlPage(LIVE);
    const tile = mountTile({ ...tileRef("html"), htmlVersion: pin });
    return { ...tile, fileListRequests: host.fileListRequests };
  }

  function htmlButton(): HTMLElement {
    return screen.getByRole("button", { name: /HTML version history/ });
  }

  it("keeps a numbered pin's own number when the list names only another version with its files", async () => {
    // Same files as version 3, under an instant no listed version has.
    mountHtmlPin({ ...bundle(9, "c"), versionNumber: 2 }, () =>
      Promise.resolve(OLDER_PAGE),
    );

    await screen.findByRole("button", {
      name: "HTML version history: v2 of 4",
    });
  });

  it("numbers the pin as listed on every page, and keeps that number on the tab", async () => {
    const tile = mountHtmlPin({ ...PINNED, versionNumber: 5 }, () =>
      Promise.resolve(OLDER_PAGE),
    );
    await screen.findByRole("button", {
      name: "HTML version history: v3 of 4",
    });
    await tile.user.click(htmlButton());
    expect(checkedRowLabels()).toEqual(["Version 3"]);
    await tile.user.keyboard("{Escape}");

    await showOlderVersions(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 2/ });
    expect(checkedRowLabels()).toEqual(["Version 3"]);
    await tile.user.keyboard("{Escape}");

    expect(htmlButton().textContent).toBe("v3 of 4");
    const kept = tile.keptTile();
    expect(kept.htmlVersion).toEqual({ ...PINNED, versionNumber: 3 });
    // What a restart would reopen.
    expect(parseTileRef(serializeTileRef(kept))).toEqual(kept);
    // An html tile has no file versions to ask for.
    expect(tile.fileListRequests).toEqual([]);
  });

  it("keeps a pin on show when the version the host calls current is not the live bundle", async () => {
    // The history has not recorded the live bundle yet, so it still calls the
    // pinned capture current.
    startHost({
      listFiles: () => NO_VERSIONS,
      htmlPages: (before) =>
        before === undefined
          ? {
              versions: [
                htmlVersion(3, PINNED),
                htmlVersion(2, bundle(2, "b")),
              ],
              nextCursor: CURSOR,
              currentVersionNumber: 3,
            }
          : {
              versions: [htmlVersion(1, bundle(1, "a"))],
              nextCursor: null,
              currentVersionNumber: 3,
            },
    });
    setHtmlPage(LIVE);
    const tile = mountTile({
      ...tileRef("html"),
      htmlVersion: { ...PINNED, versionNumber: 3 },
    });
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));

    await tile.user.click(htmlButton());
    await screen.findByRole("menuitemradio", { name: /Version 2/ });

    expect(checkedRowLabels()).toEqual(["Version 3"]);
    expect(rowLabels()).toEqual(["Latest", "Version 3", "Version 2"]);
    await tile.user.keyboard("{Escape}");
    expect(htmlButton().textContent).toBe("v3");

    // An older page does not list the version the host calls current, which
    // the newest page already showed to hold another bundle.
    await showOlderVersions(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 1/ });

    expect(rowLabels()).toEqual(["Latest", "Version 3", "Version 1"]);
    await tile.user.keyboard("{Escape}");
    expect(htmlButton().textContent).toBe("v3");
  });

  it("reads a numbered pin on the current version as Latest, though the page is timed differently, and keeps the pin", async () => {
    const listed = bundle(5, "d");
    startHost({
      listFiles: () => NO_VERSIONS,
      htmlPages: () => ({
        versions: [htmlVersion(4, listed), htmlVersion(3, PINNED)],
        nextCursor: null,
        currentVersionNumber: 4,
      }),
    });
    setHtmlPage(LIVE);
    const pin = { ...listed, versionNumber: 4 };
    const tile = mountTile({ ...tileRef("html"), htmlVersion: pin });

    await screen.findByRole("button", {
      name: "HTML version history: Latest",
    });
    await tile.user.click(htmlButton());
    expect(rowLabels()).toEqual(["Version 4 · Latest", "Version 3"]);
    expect(checkedRowLabels()).toEqual(["Version 4 · Latest"]);
    expect(tile.keptTile().htmlVersion).toEqual(pin);
  });

  it("moves a pinned button to v3 of 4 once the live page is listed, though a read on the way fails", async () => {
    vi.useFakeTimers();
    let reads = 0;
    let answer = (): Promise<EpicListHtmlArtifactVersionsResponse> =>
      Promise.resolve({
        versions: [htmlVersion(3, PINNED)],
        nextCursor: null,
        currentVersionNumber: null,
      });
    startHost({
      listFiles: () => NO_VERSIONS,
      htmlPages: () => {
        reads += 1;
        return answer();
      },
    });
    setHtmlPage(LIVE);
    mountTile({
      ...tileRef("html"),
      htmlVersion: { ...PINNED, versionNumber: 3 },
    });
    await passTime(100);
    expect(htmlButton().textContent).toBe("v3");
    const readsOnMount = reads;

    await passTime(59_000);
    expect(reads).toBe(readsOnMount);
    answer = () => Promise.reject(new Error("The list could not be read"));
    await passTime(1_000);
    expect(reads).toBe(readsOnMount + 1);

    answer = () => Promise.resolve({ ...NEWEST_PAGE, nextCursor: null });
    await passTime(60_000);
    expect(htmlButton().textContent).toBe("v3 of 4");
    const readsOnceNamed = reads;
    await passTime(10 * 60_000);
    expect(reads).toBe(readsOnceNamed);
  });

  it("lets go of a chat card's capture once the page serves its files, so the tab follows the next save", async () => {
    // The live page's files, under the instant the card captured them.
    const tile = mountHtmlPin(bundle(9, "d"), () =>
      Promise.resolve(OLDER_PAGE),
    );

    await screen.findByRole("button", {
      name: "HTML version history: Latest",
    });
    await waitFor(() => expect(tile.keptTile().htmlVersion).toBeUndefined());
  });

  it("leaves a pin no page lists on its saved number", async () => {
    const unlisted = { ...bundle(0, "e"), versionNumber: 5 };
    const tile = mountHtmlPin(unlisted, () => Promise.resolve(OLDER_PAGE));
    await screen.findByRole("button", {
      name: "HTML version history: v5 of 4",
    });

    await showOlderVersions(tile.user);
    await screen.findByRole("menuitemradio", { name: /Version 2/ });
    await tile.user.keyboard("{Escape}");

    expect(htmlButton().textContent).toBe("v5 of 4");
    expect(tile.keptTile().htmlVersion).toEqual(unlisted);
  });

  it("keeps the total on a pinned button while the next page is still loading", async () => {
    const older = Promise.withResolvers<EpicListHtmlArtifactVersionsResponse>();
    const tile = mountHtmlPin(
      { ...PINNED, versionNumber: 3 },
      () => older.promise,
    );
    await screen.findByRole("button", {
      name: "HTML version history: v3 of 4",
    });

    await showOlderVersions(tile.user);
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(1));
    await tile.user.keyboard("{Escape}");

    expect(htmlButton().textContent).toBe("v3 of 4");
    expect(tile.queryClient.isFetching()).toBe(1);
    older.resolve(OLDER_PAGE);
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
  });
});
