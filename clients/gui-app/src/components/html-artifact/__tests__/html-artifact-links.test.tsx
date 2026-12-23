import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchResolveArtifactByPathArgs } from "@/lib/host/resolve-artifact-by-path";
import type { ProjectedSidebarNodeOpenArgs } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import { artifactProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { HtmlArtifactLinks } from "../html-artifact-links";
import { useHtmlArtifactLinkOpener } from "../html-artifact-link-context";

// Only the host boundary is mocked: the RPCs, the tile-open seam and the
// toast. The resolver that turns a link into an artifact path is the real one.
const mocks = vi.hoisted(() => ({
  tabClient: { request: vi.fn() },
  openTile: vi.fn(),
  toast: vi.fn(),
  resolveArtifactByPath:
    vi.fn<
      (
        args: FetchResolveArtifactByPathArgs,
      ) => Promise<ResolveArtifactByPathResult | null>
    >(),
  fetchWorkspaceFileExists:
    vi.fn<(args: { readonly workspacePath: string }) => Promise<boolean>>(),
  openProjectedSidebarNodeInTabWhenAvailable:
    vi.fn<(args: ProjectedSidebarNodeOpenArgs) => () => void>(),
  worktrees: vi.fn<() => WorktreeList>(),
}));

interface WorktreeList {
  readonly data:
    | {
        readonly rows: readonly {
          readonly runningDir: string;
          readonly disabledReason: null;
        }[];
      }
    | undefined;
  readonly isError: boolean;
}

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => mocks.tabClient,
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: () => mocks.worktrees(),
}));
vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: (args: { readonly workspacePath: string }) =>
    mocks.fetchWorkspaceFileExists(args),
}));
vi.mock("@/lib/host/resolve-artifact-by-path", () => ({
  fetchResolveArtifactByPath: (args: FetchResolveArtifactByPathArgs) =>
    mocks.resolveArtifactByPath(args),
}));
vi.mock("@/components/epic-canvas/sidebar/open-projected-sidebar-node", () => ({
  openProjectedSidebarNodeInTabWhenAvailable: (
    args: ProjectedSidebarNodeOpenArgs,
  ) => mocks.openProjectedSidebarNodeInTabWhenAvailable(args),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => {
  const navigation = { openTile: mocks.openTile };
  return { useEpicTileNavigation: () => navigation };
});
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(() => Promise.resolve()),
  useOpenLinkWithPending: () => ({
    isPending: false,
    openLink: vi.fn(() => Promise.resolve()),
  }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("sonner", () => ({ toast: mocks.toast }));

const PAGE_PATH = "a/b/index.html";
const TRAYCER_PAGE = "traycer-artifact://artifact-a1--m1/a/b/index.html";
const ANDROID_PAGE =
  "https://artifact-a1--m1.traycer-artifact.invalid/a/b/index.html";
// The desktop's site is shared by the artifact's mounts; the page's mount is
// in the path, ahead of the tree path.
const DESKTOP_PAGE = "traycer-sandbox://artifact-a1/m/m1/a/b/index.html";

/** A link clicked on page a/b/index.html, served at `pageUrl`. */
const linkAt = (href: string, pageUrl: string) => ({
  href,
  pagePath: PAGE_PATH,
  pageUrl,
});
const linkOn = (href: string) => linkAt(href, TRAYCER_PAGE);

/** The open task's session. */
let openEpic: OpenedStoreForTest;

/** Lists the open task's html artifacts by id, each at its path in the tree. */
function projectArtifacts(treePaths: Readonly<Record<string, string>>): void {
  openEpic.store.setState({
    artifacts: {
      byId: Object.fromEntries(
        Object.entries(treePaths).map(
          ([id, relativePath]): [string, ArtifactProjection] => [
            id,
            { ...artifactProjection(id), kind: "html", relativePath },
          ],
        ),
      ),
      allIds: Object.keys(treePaths),
    },
  });
}

/** Renders the provider around a frame stand-in and returns what the frame calls on a click. */
function mountFrame(options: {
  readonly viewTabId: string | null;
  readonly tileHost: string | null;
  /** Whether the Epic session the tree is read through is around the frame. */
  readonly epicSession: boolean;
}): (link: SandboxArtifactLink) => void {
  const opener: { current: ((link: SandboxArtifactLink) => void) | null } = {
    current: null,
  };
  function Frame(): ReactNode {
    opener.current = useHtmlArtifactLinkOpener();
    return null;
  }
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <TabHostContext value={options.tileHost}>
        <EpicSessionContext value={options.epicSession ? openEpic : null}>
          <HtmlArtifactLinks epicId="epic-1" viewTabId={options.viewTabId}>
            <Frame />
          </HtmlArtifactLinks>
        </EpicSessionContext>
      </TabHostContext>
    </QueryClientProvider>,
  );
  if (opener.current === null) throw new Error("the frame never rendered");
  return opener.current;
}

/** A frame in an Epic's tab, with a tile host and the Epic session around it. */
const IN_EPIC_TAB = {
  viewTabId: "tab-1",
  tileHost: "tab-host",
  epicSession: true,
} as const;

afterEach(() => {
  cleanup();
  openEpic.dispose();
});

beforeEach(() => {
  openEpic = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  mocks.worktrees.mockReset();
  mocks.worktrees.mockReturnValue({
    data: { rows: [{ runningDir: "/tab/repo", disabledReason: null }] },
    isError: false,
  });
  mocks.openTile.mockReset();
  mocks.toast.mockClear();
  mocks.resolveArtifactByPath.mockReset();
  mocks.resolveArtifactByPath.mockResolvedValue(null);
  mocks.fetchWorkspaceFileExists.mockReset();
  mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockImplementation(
    (args) => {
      args.openNode({
        id: "artifact-target",
        instanceId: "instance-target",
        type: "html",
        name: "Target",
        hostId: "tab-host",
      });
      return () => undefined;
    },
  );
});

describe("HtmlArtifactLinks", () => {
  const FOUND: ResolveArtifactByPathResult = {
    artifactId: "artifact-target",
    kind: "html",
  };

  it.each([
    ["../sibling/index.html", "a/sibling"],
    ["../../top/", "top"],
    ["../sibling/canvas.json?v=2#part", "a/sibling"],
    ["../sibling/?v=2", "a/sibling"],
    ["../sibling/#intro", "a/sibling"],
    ["/research/top/", "research/top"],
    ["my doc/", "a/b/my doc"],
    ["my%20doc/", "a/b/my doc"],
  ])(
    "opens the artifact %s names from page a/b/index.html in a tile",
    async (href, treePath) => {
      projectArtifacts({ "artifact-target": treePath });
      mocks.resolveArtifactByPath.mockResolvedValue(FOUND);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn(href));
      await vi.waitFor(() => expect(mocks.openTile).toHaveBeenCalled());

      expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          hostId: "tab-host",
          epicId: "epic-1",
          filePath: `epics/epic-1/artifacts/${treePath}/index.md`,
        }),
      );
      expect(mocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({ target: { tabId: "tab-1" } }),
        "user",
      );
      expect(mocks.toast).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["still loading", false],
    ["failing", true],
  ])(
    "opens a link while the Epic's worktree list is %s, which the tree lookup never reads",
    async (_label, isError) => {
      mocks.worktrees.mockReturnValue({ data: undefined, isError });
      mocks.resolveArtifactByPath.mockResolvedValue(FOUND);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn("../sibling/index.html"));
      await vi.waitFor(() => expect(mocks.openTile).toHaveBeenCalled());

      expect(mocks.toast).not.toHaveBeenCalled();
    },
  );

  // The page is artifact `a1` at `a/b`, inside the html artifact `parent`.
  it.each<[string, string, ResolveArtifactByPathResult | null]>([
    ["nothing", "../missing/index.html", null],
    ["nothing, as for a deleted page file", "../gone.html", null],
    [
      "the page's own artifact, as for a deleted child",
      "2-child/",
      { artifactId: "a1", kind: "html" },
    ],
    [
      "an enclosing artifact, as for a deleted sibling",
      "../sibling/",
      { artifactId: "parent", kind: "html" },
    ],
  ])(
    "says the artifact doesn't exist when the host answers a link to one with %s",
    async (_label, href, answer) => {
      projectArtifacts({ a1: "a/b", parent: "a" });
      mocks.resolveArtifactByPath.mockResolvedValue(answer);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn(href));
      await vi.waitFor(() =>
        expect(mocks.toast).toHaveBeenCalledWith("This artifact doesn't exist"),
      );

      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it("toasts for a file in the page's own artifact, which the host answers with that artifact", async () => {
    projectArtifacts({ a1: "a/b" });
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "a1",
      kind: "html",
    });
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("shots/a.png"));
    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link"),
    );

    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("says the link couldn't be opened, not that the artifact is gone, when the host call fails", async () => {
    mocks.resolveArtifactByPath.mockRejectedValue(new Error("unreachable"));
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("../sibling/"));
    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link"),
    );

    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("keeps the page the pane is previewing open when its link opens another artifact", async () => {
    // The real tile opening, without the route write.
    const openForReal = (
      intent: TileOpenIntent,
      provenance: NestedFocusProvenance,
    ): void => {
      openTileWithNavigation(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance,
      });
    };
    mocks.openTile.mockImplementation(openForReal);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Links");
    // The page, as one click on its row leaves it: the pane's preview tab.
    openForReal(
      {
        node: {
          id: "a1",
          instanceId: "instance-page",
          type: "html",
          name: "Page",
          hostId: "tab-host",
        },
        target: { tabId },
        gesture: "single",
        modifiers: null,
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      "user",
    );
    projectArtifacts({ a1: "a/b", "artifact-target": "a/sibling" });
    mocks.resolveArtifactByPath.mockResolvedValue(FOUND);
    const open = mountFrame({ ...IN_EPIC_TAB, viewTabId: tabId });
    const openArtifactIds = (): readonly (string | undefined)[] => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      return Object.values(canvas?.tilesByInstanceId ?? {}).map(
        (tile) => tile?.id,
      );
    };

    open(linkOn("../sibling/index.html"));
    await vi.waitFor(() =>
      expect(openArtifactIds()).toContain("artifact-target"),
    );

    expect(openArtifactIds()).toEqual(["a1", "artifact-target"]);
  });

  it("opens an href written out in full on the page's own origin, read from the tree root", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue(FOUND);
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("traycer-artifact://artifact-a1--m1/a/sibling/index.html"));
    await vi.waitFor(() => expect(mocks.openTile).toHaveBeenCalled());

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: "epics/epic-1/artifacts/a/sibling/index.md",
      }),
    );
  });

  it("opens the same on the Android origin", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue(FOUND);
    const open = mountFrame(IN_EPIC_TAB);

    open(
      linkAt(
        "https://artifact-a1--m1.traycer-artifact.invalid/a/sibling/",
        ANDROID_PAGE,
      ),
    );
    await vi.waitFor(() => expect(mocks.openTile).toHaveBeenCalled());

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: "epics/epic-1/artifacts/a/sibling/index.md",
      }),
    );
  });

  it.each([
    ["a relative href", "../sibling/index.html"],
    ["a rooted href", "/a/sibling/"],
    [
      "an href written out in full through the page's mount",
      "traycer-sandbox://artifact-a1/m/m1/a/sibling/index.html",
    ],
    [
      "an href written out in full from the site's root",
      "traycer-sandbox://artifact-a1/a/sibling/",
    ],
  ])(
    "opens %s on the desktop's site, where the mount comes before the tree path",
    async (_label, href) => {
      mocks.resolveArtifactByPath.mockResolvedValue(FOUND);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkAt(href, DESKTOP_PAGE));
      await vi.waitFor(() => expect(mocks.openTile).toHaveBeenCalled());

      expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: "epics/epic-1/artifacts/a/sibling/index.md",
        }),
      );
    },
  );

  it("opens a protocol-relative href on the page's own origin", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue(FOUND);
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("//artifact-a1--m1/a/sibling/"));
    await vi.waitFor(() => expect(mocks.openTile).toHaveBeenCalled());

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: "epics/epic-1/artifacts/a/sibling/index.md",
      }),
    );
  });

  it.each([
    [
      "another artifact's address",
      "traycer-artifact://artifact-zz--m1/a/sibling/index.html",
      TRAYCER_PAGE,
    ],
    [
      "another artifact's Android address",
      "https://artifact-zz--m1.traycer-artifact.invalid/a/sibling/",
      ANDROID_PAGE,
    ],
    [
      "another artifact's desktop address",
      "traycer-sandbox://artifact-zz/m/m1/a/sibling/",
      DESKTOP_PAGE,
    ],
    [
      "a full URL that walks above the root",
      "traycer-artifact://artifact-a1--m1/../x/",
      TRAYCER_PAGE,
    ],
  ])(
    "toasts for %s, with no probe, lookup or tile",
    async (_label, href, pageUrl) => {
      mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkAt(href, pageUrl));
      await vi.waitFor(() =>
        expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link"),
      );

      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
      expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it.each(["../../../x/", "/../x/"])(
    "toasts %s, which walks above the artifacts root, without the resolver or a workspace probe, even where a file of that name exists",
    async (href) => {
      mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn(href));
      await vi.waitFor(() =>
        expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link"),
      );

      expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  // The host does not resolve a loose markdown file from the `notes.md/index.md`
  // spelling the resolver sends (T199), so the request is made and answers null.
  it("toasts for a loose markdown file, asking for exactly the spelling the host cannot resolve, without racing a workspace file", async () => {
    mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("../sibling/notes.md"));
    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link"),
    );

    expect(mocks.resolveArtifactByPath.mock.calls).toEqual([
      [
        expect.objectContaining({
          filePath: "epics/epic-1/artifacts/a/sibling/notes.md/index.md",
        }),
      ],
    ]);
    expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a loose html file",
      "../sibling/report.html",
      "a/sibling/report.html",
      "a/sibling/report.html",
    ],
    [
      "a file inside another html artifact's folder, which the host answers with that artifact",
      "../report/shots/a.png",
      "a/report/shots/a.png",
      "a/report",
    ],
  ])(
    "opens %s, asking the host for exactly its spelling and not probing the workspace",
    async (_label, href, treePath, answeredAt) => {
      projectArtifacts({ a1: "a/b", "artifact-target": answeredAt });
      const filePath = `epics/epic-1/artifacts/${treePath}/index.md`;
      mocks.resolveArtifactByPath.mockImplementation((args) =>
        Promise.resolve(args.filePath === filePath ? FOUND : null),
      );
      mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn(href));
      await vi.waitFor(() => expect(mocks.openTile).toHaveBeenCalled());

      expect(mocks.resolveArtifactByPath.mock.calls).toEqual([
        [expect.objectContaining({ filePath })],
      ]);
      expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
      expect(mocks.toast).not.toHaveBeenCalled();
    },
  );

  it("asks only this task's tree about a rooted drive path, and toasts when it is missing", async () => {
    mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("/C:/repo/secret.txt"));
    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link"),
    );

    expect(mocks.resolveArtifactByPath.mock.calls).toEqual([
      [
        expect.objectContaining({
          epicId: "epic-1",
          filePath: "epics/epic-1/artifacts/C:/repo/secret.txt/index.md",
        }),
      ],
    ]);
    expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a backslash after the origin",
      "https://artifact-a1--m1.traycer-artifact.invalid\\research/top/index.html",
      ANDROID_PAGE,
    ],
    [
      "an extra slash after the scheme",
      "https:///artifact-a1--m1.traycer-artifact.invalid/research/top/index.html",
      ANDROID_PAGE,
    ],
    [
      "a leading backslash, which the frame reads as a slash",
      "\\research/top/index.html",
      ANDROID_PAGE,
    ],
    ["an encoded backslash", "%5Cresearch/top/index.html", TRAYCER_PAGE],
    [
      "encoded slashes, which the frame keeps as part of a name",
      "..%2F..%2Ftop/index.html",
      TRAYCER_PAGE,
    ],
    [
      "a tab inside a name, which the frame drops",
      "../si\tbling/index.html",
      TRAYCER_PAGE,
    ],
    [
      "a line feed inside a name, which the frame drops",
      "../si\nbling/index.html",
      TRAYCER_PAGE,
    ],
    [
      "a leading no-break space, which the frame keeps as a name",
      " /research/top/index.html",
      TRAYCER_PAGE,
    ],
    [
      "a space before a query, which the frame keeps in the name",
      "/top ?x=1",
      TRAYCER_PAGE,
    ],
    [
      "a space before a fragment, which the frame keeps in the name",
      "/top #part",
      TRAYCER_PAGE,
    ],
    [
      "a protocol-relative address after a leading space, whose host the tree would read as a folder",
      " //artifact-a1--m1/top/",
      TRAYCER_PAGE,
    ],
    [
      "a colon and digits ending a name, which the tree would read as a line",
      "/release:2026",
      TRAYCER_PAGE,
    ],
    [
      "a name whose escape does not decode, which the address never spells",
      "/bad%ZZ/",
      TRAYCER_PAGE,
    ],
    [
      "this task's artifact path on disk",
      "/Users/u/.traycer/epics/epic-1/artifacts/a/sibling/index.html",
      TRAYCER_PAGE,
    ],
    [
      "another Epic's artifact path on disk",
      "/Users/u/.traycer/epics/epic-2/artifacts/x/index.html",
      TRAYCER_PAGE,
    ],
  ])(
    "toasts for %s, with no lookup, probe or tile",
    async (_label, href, pageUrl) => {
      mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkAt(href, pageUrl));
      await vi.waitFor(() =>
        expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link"),
      );

      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
      expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it("toasts for a href that names no file", () => {
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("#"));

    expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
  });

  it.each([
    ["no tab to open a tile in", null, "tab-host", true],
    ["no tile host", "tab-1", null, true],
    ["no Epic session", "tab-1", "tab-host", false],
  ])(
    "answers a click with the toast when there is %s",
    (_l, viewTabId, tileHost, epicSession) => {
      const open = mountFrame({ viewTabId, tileHost, epicSession });

      open(linkOn("../sibling/index.html"));

      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );
});
