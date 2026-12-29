import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { fullscreenSurface } from "@/lib/sandbox/overlay-owner";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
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

// The tile-open seam and the toast are stood in for. The artifact list is the
// real store's. `request` is the tab's host RPC, which a page link never calls.
const mocks = vi.hoisted(() => ({
  tabClient: { request: vi.fn() },
  openTile:
    vi.fn<
      (intent: TileOpenIntent, provenance: NestedFocusProvenance) => void
    >(),
  toast: vi.fn(),
  twoTilesFit: false,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => mocks.tabClient,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => {
  const navigation = { openTile: mocks.openTile };
  return { useEpicTileNavigation: () => navigation };
});
vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-mobile-layout-form")
  >()),
  readMobileTwoTilesFit: () => mocks.twoTilesFit,
}));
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

/** An html artifact of the open task, at `relativePath` in the tree. */
const htmlAt = (id: string, relativePath: string): ArtifactProjection => ({
  ...artifactProjection(id),
  kind: "html",
  relativePath,
});

/**
 * The open task's artifacts. The page is `a1`, at `a/b`, inside the html
 * artifact `parent`.
 */
const TREE: readonly ArtifactProjection[] = [
  htmlAt("parent", "a"),
  htmlAt("a1", "a/b"),
  htmlAt("sibling", "a/sibling"),
  htmlAt("report", "a/report"),
  htmlAt("top", "top"),
  htmlAt("research-top", "research/top"),
  htmlAt("my-doc", "a/b/my doc"),
  // Nested in the page's artifact: one placed by its parent and folder name,
  // one by its whole path.
  {
    ...artifactProjection("child-by-parent"),
    kind: "html",
    parentId: "a1",
    folderName: "2-child",
  },
  htmlAt("child-by-path", "a/b/3-child"),
  // Loose files, each an artifact of its own.
  {
    ...artifactProjection("notes"),
    layout: "file",
    parentId: "sibling",
    relativePath: "notes.md",
  },
  { ...htmlAt("loose-page", "a/sibling/report.html"), layout: "file" },
  // What some refused hrefs would name if they were read another way.
  htmlAt("x", "x"),
  htmlAt("release", "release"),
];

/** The open task's session. */
let openEpic: OpenedStoreForTest;

function projectArtifacts(artifacts: readonly ArtifactProjection[]): void {
  openEpic.store.setState({
    artifactRecordMode: WHOLE_LIST_MODE,
    artifacts: {
      byId: Object.fromEntries(
        artifacts.map((artifact) => [artifact.id, artifact]),
      ),
      allIds: artifacts.map((artifact) => artifact.id),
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
  const opener: {
    current:
      | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
      | null;
  } = {
    current: null,
  };
  function Frame(): ReactNode {
    opener.current = useHtmlArtifactLinkOpener();
    return null;
  }
  render(
    <TabHostContext value={options.tileHost}>
      <EpicSessionContext value={options.epicSession ? openEpic : null}>
        <HtmlArtifactLinks
          epicId="epic-1"
          viewTabId={options.viewTabId}
          pagePlacement={null}
        >
          <Frame />
        </HtmlArtifactLinks>
      </EpicSessionContext>
    </TabHostContext>,
  );
  const open = opener.current;
  if (open === null) throw new Error("the frame never rendered");
  // The legacy arm never reads it: the page's document stays live throughout.
  const documentSignal = new AbortController().signal;
  return (link) => {
    open(link, documentSignal);
  };
}

/** A frame in an Epic's tab, with a tile host and the Epic session around it. */
const IN_EPIC_TAB = {
  viewTabId: "tab-1",
  tileHost: "tab-host",
  epicSession: true,
} as const;

/** The click opened exactly this artifact's tile, and said nothing. */
function expectOpened(artifactId: string): void {
  expect(mocks.openTile.mock.calls.map(([intent]) => intent.node.id)).toEqual([
    artifactId,
  ]);
  expect(mocks.toast).not.toHaveBeenCalled();
}

/** The click opened no tile, and said this. */
function expectToastOnly(message: string): void {
  expect(mocks.toast.mock.calls).toEqual([[message]]);
  expect(mocks.openTile).not.toHaveBeenCalled();
}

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
  projectArtifacts(TREE);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  mocks.tabClient.request.mockClear();
  mocks.openTile.mockReset();
  mocks.toast.mockClear();
  mocks.twoTilesFit = false;
});

describe("HtmlArtifactLinks", () => {
  it("opens the tile in the click itself, in a tab of its own, asking no host", () => {
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("../sibling/"));

    // Nothing is awaited: the app's own list answered before the click returned.
    expect(mocks.openTile.mock.calls).toEqual([
      [
        {
          node: {
            id: "sibling",
            instanceId: expect.any(String) as string,
            type: "html",
            name: "A spec",
            hostId: "tab-host",
          },
          target: { tabId: "tab-1" },
          gesture: "explicit",
          modifiers: null,
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      ],
    ]);
    expect(mocks.tabClient.request).not.toHaveBeenCalled();
  });

  it.each([
    ["../sibling/index.html", "sibling"],
    ["../../top/", "top"],
    ["../sibling/canvas.json?v=2#part", "sibling"],
    ["../sibling/?v=2", "sibling"],
    ["../sibling/#intro", "sibling"],
    ["/research/top/", "research-top"],
    ["my doc/", "my-doc"],
    ["my%20doc/", "my-doc"],
  ])(
    "opens the artifact %s names from page a/b/index.html",
    (href, artifactId) => {
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn(href));

      expectOpened(artifactId);
    },
  );

  it.each([
    [
      "in full on the page's own origin",
      "traycer-artifact://artifact-a1--m1/a/sibling/index.html",
      TRAYCER_PAGE,
    ],
    [
      "protocol-relative on the page's own origin",
      "//artifact-a1--m1/a/sibling/",
      TRAYCER_PAGE,
    ],
    [
      "in full on the Android origin",
      "https://artifact-a1--m1.traycer-artifact.invalid/a/sibling/",
      ANDROID_PAGE,
    ],
    [
      "relative on the desktop's site, where the mount comes before the tree path",
      "../sibling/index.html",
      DESKTOP_PAGE,
    ],
    ["rooted on the desktop's site", "/a/sibling/", DESKTOP_PAGE],
    [
      "in full through the desktop page's mount",
      "traycer-sandbox://artifact-a1/m/m1/a/sibling/index.html",
      DESKTOP_PAGE,
    ],
    [
      "in full from the desktop site's root",
      "traycer-sandbox://artifact-a1/a/sibling/",
      DESKTOP_PAGE,
    ],
  ])("opens the sibling an href %s names", (_label, href, pageUrl) => {
    const open = mountFrame(IN_EPIC_TAB);

    open(linkAt(href, pageUrl));

    expectOpened("sibling");
  });

  it.each([
    ["by its parent and folder name", "2-child/", "child-by-parent"],
    ["by its whole path", "3-child/", "child-by-path"],
  ])(
    "opens a nested artifact the list places %s",
    (_label, href, artifactId) => {
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn(href));

      expectOpened(artifactId);
    },
  );

  it.each([
    ["a loose markdown file", "../sibling/notes.md", "notes"],
    ["a loose html file", "../sibling/report.html", "loose-page"],
    [
      "the html artifact that holds a linked file",
      "../report/shots/a.png",
      "report",
    ],
  ])("opens %s", (_label, href, artifactId) => {
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn(href));

    expectOpened(artifactId);
  });

  it.each([
    ["nothing", "/nowhere/"],
    ["only the page's own artifact, as for a deleted child", "2-gone/"],
    ["only an enclosing artifact, as for a deleted sibling", "../gone/"],
    ["nothing, for a page file", "../../gone.html"],
    [
      "only the page's own artifact, for a page of its own that is gone",
      "old/gone.html",
    ],
  ])(
    "says the artifact doesn't exist when the link finds %s",
    (_label, href) => {
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn(href));

      expectToastOnly("This artifact doesn't exist");
    },
  );

  it.each([
    ["a file in the page's own artifact", "shots/a.png"],
    ["a missing file that is not a page", "../../gone.png"],
    [
      "a rooted drive path, which names nothing in this task's tree",
      "/C:/repo/secret.txt",
    ],
  ])("says the link couldn't be opened for %s", (_label, href) => {
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn(href));

    expectToastOnly("Couldn't open link");
  });

  it("says the link couldn't be opened, not that the artifact is gone, while the list does not hold the page's artifact", () => {
    projectArtifacts([]);
    const open = mountFrame(IN_EPIC_TAB);

    open(linkOn("../sibling/"));

    expectToastOnly("Couldn't open link");
  });

  it.each([
    { source: "a whole list", pair: "state1" as const, opens: true },
    { source: "an index", pair: "state2Index1" as const, opens: false },
  ])(
    "opens from the list already drawn while the status of a task read as $source is held: $opens",
    ({ pair, opens }) => {
      openEpic.projection.apply(
        { artifactRecordMode: { ...WHOLE_LIST_MODE, pair } },
        1,
      );
      openEpic.projection.apply({ artifactRecordMode: null }, 1);
      const open = mountFrame(IN_EPIC_TAB);

      open(linkOn("../sibling/"));

      if (opens) expectOpened("sibling");
      else expectToastOnly("Loading artifacts…");
    },
  );

  it.each([
    { end: "its session ends", apply: () => openEpic.dispose() },
    {
      end: "access to it is lost",
      apply: () => openEpic.projection.apply({ accessLost: true }, 1),
    },
    {
      end: "it is deleted",
      apply: () =>
        openEpic.projection.apply(
          {
            epicDeleted: {
              deletedByTraycerUserId: null,
              deletedByDisplayName: null,
            },
          },
          1,
        ),
    },
  ])("opens nothing from a task's last list once $end", ({ apply }) => {
    const open = mountFrame(IN_EPIC_TAB);

    apply();
    open(linkOn("../sibling/"));

    expectToastOnly("Couldn't open link");
  });

  it("keeps the page the pane is previewing open when its link opens another artifact", () => {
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
    const open = mountFrame({ ...IN_EPIC_TAB, viewTabId: tabId });

    open(linkOn("../sibling/index.html"));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).map((tile) => tile?.id),
    ).toEqual(["a1", "sibling"]);
  });

  it("lowers a raised card before opening a valid cross-artifact link into the mobile secondary slot, and keeps it up on a failed link", () => {
    mocks.twoTilesFit = true;
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Links");
    let raisedWhenOpening: HTMLElement | null = null;
    const openIntoSecondary = (
      intent: TileOpenIntent,
      provenance: NestedFocusProvenance,
    ): void => {
      raisedWhenOpening = fullscreenSurface();
      openTileWithNavigation(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance,
        mobileTarget: { tabId, slot: "secondary" },
      });
    };
    // Seed the chat tile in the primary slot so opening an artifact into the
    // secondary slot leaves the chat tab visible and selected.
    openTileWithNavigation(
      {
        node: {
          id: "chat-1",
          instanceId: "instance-chat",
          type: "chat",
          name: "Chat",
          hostId: "tab-host",
        },
        target: { tabId },
        gesture: "single",
        modifiers: null,
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      commitWithoutNavigation,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );
    mocks.openTile.mockImplementation(openIntoSecondary);

    const opener: {
      current:
        | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
        | null;
    } = { current: null };
    function Frame(): ReactNode {
      opener.current = useHtmlArtifactLinkOpener();
      return null;
    }
    render(
      <TabHostContext value="tab-host">
        <EpicSessionContext value={openEpic}>
          <HtmlArtifactLinks
            epicId="epic-1"
            viewTabId={tabId}
            pagePlacement={null}
          >
            <ArtifactExpansion title="Card" commentsInline={false}>
              <ArtifactExpandButton appearance="icon" />
              <Frame />
            </ArtifactExpansion>
          </HtmlArtifactLinks>
        </EpicSessionContext>
      </TabHostContext>,
    );

    const signal = new AbortController().signal;
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(screen.getByRole("dialog", { name: "Card" })).toBeTruthy();

    // A missing link toasts and leaves the raised card open.
    act(() => {
      opener.current?.(linkOn("../gone/"), signal);
    });
    expect(screen.getByRole("dialog", { name: "Card" })).toBeTruthy();
    expectToastOnly("This artifact doesn't exist");
    mocks.toast.mockClear();

    // A valid link lowers the card before opening the destination in the
    // secondary slot while the chat tile stays primary.
    act(() => {
      opener.current?.(linkOn("../sibling/index.html"), signal);
    });
    expect(raisedWhenOpening).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Card" })).toBeNull();
    const state = useEpicCanvasStore.getState();
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("missing canvas");
    const primary = selectMobileTile(canvas);
    const secondary = selectMobileSecondaryTile(
      canvas,
      state.mobileSecondaryTileByTabId[tabId],
      primary,
    );
    expect(primary?.ref.id).toBe("chat-1");
    expect(secondary?.ref.id).toBe("sibling");
  });

  it("drops navigation and leaves Card B raised when a link resolves from Card A", () => {
    const openerA: {
      current:
        | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
        | null;
    } = { current: null };
    function FrameA(): ReactNode {
      openerA.current = useHtmlArtifactLinkOpener();
      return null;
    }
    render(
      <TabHostContext value="tab-host">
        <EpicSessionContext value={openEpic}>
          <HtmlArtifactLinks
            epicId="epic-1"
            viewTabId="tab-1"
            pagePlacement={null}
          >
            <ArtifactExpansion title="Card A" commentsInline={false}>
              <ArtifactExpandButton appearance="icon" />
              <FrameA />
            </ArtifactExpansion>
          </HtmlArtifactLinks>
          <HtmlArtifactLinks
            epicId="epic-1"
            viewTabId="tab-1"
            pagePlacement={null}
          >
            <ArtifactExpansion title="Card B" commentsInline={false}>
              <ArtifactExpandButton appearance="icon" />
            </ArtifactExpansion>
          </HtmlArtifactLinks>
        </EpicSessionContext>
      </TabHostContext>,
    );

    const [, expandB] = screen.getAllByRole("button", { name: "Expand" });
    fireEvent.click(expandB);
    expect(screen.getByRole("dialog", { name: "Card B" })).toBeTruthy();

    act(() => {
      openerA.current?.(
        linkOn("../sibling/index.html"),
        new AbortController().signal,
      );
    });

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Card B" })).toBeTruthy();
    expect(fullscreenSurface()).not.toBeNull();
  });

  // With the page's artifact listed, a lookup that found nothing would say the
  // artifact doesn't exist, so this toast means no lookup was made.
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
    ["a path that walks above the artifacts root", "../../../x/", TRAYCER_PAGE],
    ["a rooted path that walks above the root", "/../x/", TRAYCER_PAGE],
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
      "\u00a0/research/top/index.html",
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
    ["an href that names no file", "#", TRAYCER_PAGE],
  ])("refuses %s", (_label, href, pageUrl) => {
    const open = mountFrame(IN_EPIC_TAB);

    open(linkAt(href, pageUrl));

    expectToastOnly("Couldn't open link");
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

      expectToastOnly("Couldn't open link");
    },
  );
});
