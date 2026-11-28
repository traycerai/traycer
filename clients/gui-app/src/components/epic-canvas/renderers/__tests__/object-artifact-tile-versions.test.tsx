import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  EpicListFileArtifactVersionsResponse,
  FileArtifactVersion,
} from "@traycer/protocol/host/epic/file-artifact-versions";
import type {
  EpicListHtmlArtifactVersionsResponse,
  HtmlArtifactVersion,
  HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-1";
const HOST_ID = "host-1";
const INSTANCE_ID = "instance-1";
const ARTIFACT_ID = "artifact-1";
const TIME_OF_DAY = /\d{1,2}:\d{2}/;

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

// jsdom runs no frame; the html cases read only the version button above it.
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: () => <div data-testid="sandbox-frame" />,
}));

function setArtifact(
  overrides: Partial<ArtifactProjection> &
    Pick<ArtifactProjection, "kind" | "folderName">,
): void {
  mocks.artifacts = {
    allIds: [ARTIFACT_ID],
    byId: {
      [ARTIFACT_ID]: {
        id: ARTIFACT_ID,
        title: "Untitled",
        parentId: null,
        artifactRoomId: null,
        createdAt: 0,
        updatedAt: 0,
        status: null,
        createdManually: false,
        ...overrides,
      },
    },
  };
}

const TEXT_BY_SHA = new Map<string, string>();

function textObject(hex: string, text: string) {
  const sha256 = hex.repeat(64);
  TEXT_BY_SHA.set(sha256, text);
  return { sha256, byteLength: text.length, mediaType: "text/plain" };
}

const ALPHA = textObject("a", "alpha notes");
const BETA = textObject("b", "beta notes, revised");
const GAMMA = textObject("c", "gamma notes, final");

function fileVersion(
  versionNumber: number,
  object: FileArtifactVersion["object"],
): FileArtifactVersion {
  return {
    id: String(versionNumber).repeat(64),
    versionNumber,
    object,
    capturedAt: Date.UTC(2026, 9, versionNumber, 12, 30),
  };
}

function setTextFile(object: FileArtifactVersion["object"]): void {
  setArtifact({
    kind: "file",
    folderName: "notes.txt",
    object: { ...object, status: "published" },
  });
}

type FileList = (
  before: string | undefined,
) =>
  | EpicListFileArtifactVersionsResponse
  | Promise<EpicListFileArtifactVersionsResponse>;

const NO_VERSIONS: EpicListFileArtifactVersionsResponse = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

/** One page holding every version, newest first; the newest is current. */
function singlePage(
  versions: FileArtifactVersion[],
): EpicListFileArtifactVersionsResponse {
  return {
    versions,
    nextCursor: null,
    currentVersionNumber: versions[0].versionNumber,
  };
}

function startHost(options: {
  readonly listFiles: FileList;
  readonly htmlPages: (
    before: string | undefined,
  ) =>
    | EpicListHtmlArtifactVersionsResponse
    | Promise<EpicListHtmlArtifactVersionsResponse>;
}) {
  const fileListRequests: Array<{
    readonly artifactId: string;
    readonly before: string | undefined;
  }> = [];
  const fixture = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "epic.listFileArtifactVersions": (params) => {
        fileListRequests.push({
          artifactId: params.artifactId,
          before: params.before,
        });
        return options.listFiles(params.before);
      },
      "epic.listHtmlArtifactVersions": (params) =>
        options.htmlPages(params.before),
      "epic.readArtifactObject": (params) => {
        if (params.want.kind === "url") {
          return {
            kind: "url",
            url: `https://cdn.example/${params.sha256}`,
            expiresAt: Date.now() + 60 * 60 * 1000,
          };
        }
        const text = TEXT_BY_SHA.get(params.sha256);
        if (text === undefined) {
          return { kind: "unavailable", reason: "missing" };
        }
        return {
          kind: "bytes",
          bytesBase64: btoa(text),
          offset: 0,
          totalBytes: text.length,
          mediaType: "text/plain",
        };
      },
    },
  });
  mocks.client = fixture.client;
  return { fileListRequests };
}

function startFileHost(listFiles: FileList) {
  return startHost({
    listFiles,
    htmlPages: () => ({
      versions: [],
      nextCursor: null,
      currentVersionNumber: null,
    }),
  });
}

/** The tile as the canvas mounts it: its node is the one the tab holds. */
function CanvasTile({ tabId }: { readonly tabId: string }) {
  const node = useEpicCanvasStore(
    (state) => state.canvasByTabId[tabId]?.tilesByInstanceId[INSTANCE_ID],
  );
  if (node?.type !== "file" && node?.type !== "html") return null;
  return <ObjectArtifactTile node={node} epicId={EPIC_ID} />;
}

function openTab(node: EpicArtifactRef): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  useEpicCanvasStore.getState().openTileInTab(tabId, node);
  return tabId;
}

function tileRef(type: "file" | "html"): EpicArtifactRef {
  return {
    id: ARTIFACT_ID,
    instanceId: INSTANCE_ID,
    type,
    name: "node",
    hostId: HOST_ID,
  };
}

function mountTile(node: EpicArtifactRef) {
  return mountTileIn(node, "view-tab");
}

/** `preview` mounts the tile outside any view tab, where no pick can be kept. */
function mountTileIn(node: EpicArtifactRef, surface: "view-tab" | "preview") {
  const tabId = openTab(node);
  // The app's own defaults, so a cached list stays fresh as long as it does
  // there. Without the retry, a failed list settles on its first answer.
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <EpicViewTabContext.Provider
          value={surface === "view-tab" ? tabId : null}
        >
          <TabHostContext.Provider value={HOST_ID}>
            <CanvasTile tabId={tabId} />
          </TabHostContext.Provider>
        </EpicViewTabContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    user: userEvent.setup(),
    queryClient,
    /** The projection changed under the open tile. */
    reproject: () => view.rerender(tree()),
    keptTile: () => {
      const tile =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          INSTANCE_ID
        ];
      if (tile?.type !== "file" && tile?.type !== "html")
        throw new Error("Expected the artifact tile to stay open.");
      return tile;
    },
  };
}

function versionButton(): HTMLElement {
  return screen.getByRole("button", { name: /File version history/ });
}

async function openVersionMenu(user: UserEvent): Promise<void> {
  await user.click(versionButton());
  await screen.findByRole("menu");
}

/** Each radio row's version line, without its capture time. */
function rowLabels(): string[] {
  return screen
    .getAllByRole("menuitemradio")
    .map(
      (row) =>
        /Version \d+( · Latest)?|Saved version|Latest/.exec(
          String(row.textContent),
        )?.[0] ?? "",
    );
}

function checkedRowLabels(): string[] {
  const labels = rowLabels();
  return screen
    .getAllByRole("menuitemradio")
    .flatMap((row, index) =>
      row.getAttribute("aria-checked") === "true" ? [labels[index]] : [],
    );
}

/** The open's own read disables paging until it answers. */
async function showOlderVersions(tile: {
  readonly user: UserEvent;
  readonly queryClient: { readonly isFetching: () => number };
}): Promise<void> {
  await tile.user.click(
    screen.getByRole("button", { name: /version history/ }),
  );
  await screen.findByRole("menuitem", { name: "Older versions" });
  await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
  await tile.user.click(
    screen.getByRole("menuitem", { name: "Older versions" }),
  );
}

async function chooseVersion(user: UserEvent, name: RegExp): Promise<void> {
  await openVersionMenu(user);
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

beforeEach(() => {
  // jsdom implements neither, and the viewer mints one per file it shows.
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => "blob:test/file",
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: () => undefined,
  });
  recordNegotiatedHostMethods(HOST_ID, [
    "epic.readArtifactObject",
    "epic.listFileArtifactVersions",
    "epic.listHtmlArtifactVersions",
  ]);
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  mocks.artifacts = { byId: {}, allIds: [] };
  mocks.client = null;
});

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
    tile.reproject();
    await screen.findByText("beta notes, revised");
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
    history.push(fileVersion(2, BETA), fileVersion(3, ALPHA));
    setTextFile(ALPHA);
    tile.reproject();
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
    const tile = mountTile({ ...tileRef("file"), fileVersion: pinned });
    await screen.findByRole("button", {
      name: "File version history: v1 of 2",
    });

    history.push(fileVersion(3, GAMMA));
    setTextFile(GAMMA);
    tile.reproject();

    await screen.findByRole("button", {
      name: "File version history: v1 of 3",
    });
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

    await showOlderVersions(tile);
    await waitFor(() =>
      expect(host.fileListRequests.at(-1)?.before).toBe(cursor),
    );
    await tile.user.keyboard("{Escape}");

    expect(versionButton().textContent).toBe("v4 of 5");
    // The page was still on its way for that reading.
    expect(tile.queryClient.isFetching()).toBe(1);
    older.resolve({
      versions: [fileVersion(3, ALPHA)],
      nextCursor: null,
      currentVersionNumber: 5,
    });
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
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
    setArtifact({
      kind: "html",
      folderName: "report",
      layout: "folder",
      head: {
        files: {
          "index.html": {
            sha256: "d".repeat(64),
            byteLength: 10,
            mediaType: "text/html",
            status: "published",
          },
        },
        capturedAt: 4,
      },
    });
    const tile = mountTile({ ...tileRef("html"), htmlVersion: pin });
    return { ...tile, fileListRequests: host.fileListRequests };
  }

  function htmlButton(): HTMLElement {
    return screen.getByRole("button", { name: /HTML version history/ });
  }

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

    await showOlderVersions(tile);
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

  it("leaves a pin no page lists on its saved number", async () => {
    const unlisted = { ...bundle(0, "e"), versionNumber: 5 };
    const tile = mountHtmlPin(unlisted, () => Promise.resolve(OLDER_PAGE));
    await screen.findByRole("button", {
      name: "HTML version history: v5 of 4",
    });

    await showOlderVersions(tile);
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

    await showOlderVersions(tile);
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(1));
    await tile.user.keyboard("{Escape}");

    expect(htmlButton().textContent).toBe("v3 of 4");
    expect(tile.queryClient.isFetching()).toBe(1);
    older.resolve(OLDER_PAGE);
    await waitFor(() => expect(tile.queryClient.isFetching()).toBe(0));
  });
});
