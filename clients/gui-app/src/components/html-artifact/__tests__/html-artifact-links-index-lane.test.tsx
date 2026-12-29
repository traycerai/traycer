/**
 * A link clicked in a mounted html artifact page under the real
 * `HtmlArtifactLinks` and `useHtmlArtifactLinkOpener`, on a task read through
 * the index lane. The page's tile computer is unreachable or unrelated (its id
 * is not the serving one): the destination is resolved by
 * `epic.index.resolvePaths` on the computer serving the task alone, over an
 * empty projection, and the legacy tab-host RPCs and workspace probes are
 * never reached.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  useIndexPagePlacement,
  type PagePlacement,
} from "@/hooks/epic/use-index-artifact-content";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  holdFirstStanding,
  type FirstIndexStanding,
  type StartingTask,
} from "@/lib/host/test-support/first-index-standing";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import {
  claimFullscreen,
  fullscreenSurface,
  hasFullscreenClaim,
  releaseFullscreen,
  type FullscreenClaim,
} from "@/lib/sandbox/overlay-owner";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useHtmlArtifactLinkOpener } from "../html-artifact-link-context";
import { HtmlArtifactLinks } from "../html-artifact-links";

const EPIC_ID = "epic-html-link";
const OTHER_EPIC_ID = "epic-html-link-other";
const TAB_ID = "tab-html-link";
const OTHER_TAB_ID = "tab-html-link-other";
const TILE_HOST_ID = "host-tile-unrelated";

const PAGE_PATH = "a/b/index.html";
const PAGE_URL = "traycer-artifact://artifact-a1--m1/a/b/index.html";

const SIBLING = "a/sibling";
const SIBLING_LINK = "../sibling/index.html";

const spies = vi.hoisted(() => ({
  openTile: vi.fn<EpicTileNavigation["openTile"]>(() => null),
  toast: vi.fn<(message: string) => void>(),
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
  // The tile computer's own client and the legacy readers it would feed.
  tileClientAvailable: true,
  legacy: {
    tabRequest: vi.fn(),
    resolveArtifactByPath: vi.fn(),
    workspaceFileExists: vi.fn(),
    worktrees: vi.fn(),
    openProjectedSidebarNode: vi.fn(),
  },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: spies.openTile }),
}));
vi.mock("sonner", () => ({ toast: (message: string) => spies.toast(message) }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
// The tile's computer has no client; every other id is the serving computer.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === TILE_HOST_ID ? null : spies.hostClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});
// The legacy arm's readers: spies, so the indexed arm is shown to reach none.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () =>
    spies.tileClientAvailable ? { request: spies.legacy.tabRequest } : null,
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: spies.legacy.worktrees,
}));
vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: spies.legacy.workspaceFileExists,
}));
vi.mock("@/lib/host/resolve-artifact-by-path", () => ({
  fetchResolveArtifactByPath: spies.legacy.resolveArtifactByPath,
}));
vi.mock("@/components/epic-canvas/sidebar/open-projected-sidebar-node", () => ({
  openProjectedSidebarNodeInTabWhenAvailable:
    spies.legacy.openProjectedSidebarNode,
}));

let rig: IndexLaneRig;

/**
 * The mounted frame's opener, bound to the frame's own document signal, and
 * that document, kept current by an effect. A frame's unmount ends its
 * document, as the bridge host's disposal does.
 */
const frame: {
  open: ((link: SandboxArtifactLink) => void) | null;
  document: AbortController | null;
} = {
  open: null,
  document: null,
};

interface PageProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly visible: boolean;
  /** A new key is a new frame under the same links provider. */
  readonly frameKey: number;
  /** The tile's computer; `null` is a page with no tile host around it. */
  readonly tileHost: string | null;
  /** Where the page is held to be; `null` is no check. */
  readonly pagePlacement: PagePlacement | null;
}

function Frame(): ReactNode {
  const open = useHtmlArtifactLinkOpener();
  const [document] = useState(() => new AbortController());
  useEffect(
    () => () => {
      document.abort();
    },
    [document],
  );
  useEffect(() => {
    frame.open = (link) => {
      open(link, document.signal);
    };
    frame.document = document;
  });
  return null;
}

function Page(props: PageProps): ReactNode {
  return (
    <TabHostContext value={props.tileHost}>
      <PaneVisibilityContext value={props.visible}>
        <HtmlArtifactLinks
          epicId={props.epicId}
          viewTabId={props.viewTabId}
          pagePlacement={props.pagePlacement}
        >
          <Frame key={props.frameKey} />
        </HtmlArtifactLinks>
      </PaneVisibilityContext>
    </TabHostContext>
  );
}

/** The page mounts only under an open task session, as in the app. */
function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

const FIRST_PAGE: PageProps = {
  epicId: EPIC_ID,
  viewTabId: TAB_ID,
  visible: true,
  frameKey: 0,
  tileHost: TILE_HOST_ID,
  pagePlacement: null,
};

function ui(props: PageProps): ReactNode {
  return (
    <WhenSessionOpen>
      <Page {...props} />
    </WhenSessionOpen>
  );
}

async function mountPage(): Promise<RenderResult> {
  return mountWith(FIRST_PAGE);
}

async function mountWith(page: PageProps): Promise<RenderResult> {
  const view = render(ui(page), { wrapper: rig.Wrapper });
  await confirmedSession();
  await waitFor(() => {
    expect(frame.open).not.toBeNull();
  });
  return view;
}

function servingHostId(): string | null {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return handle === null ? null : getEpicSessionHandleHostId(handle);
}

async function confirmedSession(): Promise<string> {
  return waitFor(() => {
    const readiness = readHostReadiness(rig.questions.hostClient);
    if (!readiness.canExecute)
      throw new Error("the serving computer is not ready");
    if (
      servingHostId() === null ||
      servingHostId() !== readiness.hostId ||
      servingHostId() !== mockLocalHostEntry.hostId
    ) {
      throw new Error("the session is not served by the requester's computer");
    }
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    const confirmation =
      session === null ? null : epicIndexConfirmationOf(session);
    if (confirmation === null) throw new Error("no confirmed index session");
    return confirmation;
  });
}

function placementHolding(holds: () => boolean): PagePlacement {
  return { holds };
}

/** While set, a path ask waits here before the client sends it, as a queued one does. */
const dispatchHold: { gate: Promise<void> | null } = { gate: null };

function sendingAfterTheHold(
  original: HostClient<import("@/lib/host").HostRpcRegistry>,
): HostClient<import("@/lib/host").HostRpcRegistry> {
  return new Proxy(original, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property !== "requestWithOptions" || typeof value !== "function")
        return value;
      return (method: string, params: unknown, options: unknown): unknown => {
        const held = dispatchHold.gate;
        const send = (): unknown =>
          Reflect.apply(value, target, [method, params, options]);
        return method === "epic.index.resolvePaths" && held !== null
          ? held.then(send)
          : send();
      };
    },
  });
}

function link(href: string): SandboxArtifactLink {
  return { href, pagePath: PAGE_PATH, pageUrl: PAGE_URL };
}

function click(href: string): void {
  if (frame.open === null) throw new Error("the frame never rendered");
  frame.open(link(href));
}

function pageArtifact(
  id: string,
  kind: "html" | "canvas",
): EpicIndexResolvedPath {
  return {
    result: "artifact",
    artifactId: id,
    artifactKind: kind,
    title: `Page ${id}`,
    naming: "confirmed",
    object: { coverage: "unavailable" },
  };
}

/** A bundle file's path names the HTML artifact that owns it, by local coverage. */
function bundleOwner(id: string): EpicIndexResolvedPath {
  return {
    result: "artifact",
    artifactId: id,
    artifactKind: "html",
    title: "Bundle owner",
    naming: "local",
    object: {
      coverage: "local",
      object: {
        sha256: "d".repeat(64),
        byteLength: 8,
        mediaType: "application/octet-stream",
        status: "published",
      },
    },
  };
}

/** Each asked path answers as mapped; a path not mapped is absent. */
function answerPaths(
  resolvedByPath: Readonly<Record<string, EpicIndexResolvedPath>>,
): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({
      path,
      resolved: resolvedByPath[path] ?? { result: "notFound" },
    })),
  }));
}

function asked(): ReadonlyArray<unknown> {
  return rig.questions.allRequests();
}

function askedFor(path: string): unknown {
  return { epicId: EPIC_ID, paths: [path] };
}

async function idle(): Promise<void> {
  await act(async () => {
    await waitFor(() => {
      expect(rig.queryClient.isFetching()).toBe(0);
    });
  });
}

function mockPhoneViewport(): () => void {
  const realMatchMedia = window.matchMedia.bind(window);
  const spy = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query): MediaQueryList =>
      Object.defineProperty(realMatchMedia(query), "matches", {
        configurable: true,
        value: query === "(width < 768px)",
      }),
    );
  return () => spy.mockRestore();
}

function expectNoLegacyRead(): void {
  expect(spies.legacy.tabRequest).not.toHaveBeenCalled();
  expect(spies.legacy.resolveArtifactByPath).not.toHaveBeenCalled();
  expect(spies.legacy.workspaceFileExists).not.toHaveBeenCalled();
  expect(spies.legacy.openProjectedSidebarNode).not.toHaveBeenCalled();
  expect(spies.legacy.worktrees).not.toHaveBeenCalled();
}

async function requestsSeen(count: number): Promise<void> {
  await waitFor(() => {
    expect(rig.questions.requests("resolvePaths")).toHaveLength(count);
  });
}

async function openedOnce(): Promise<void> {
  await waitFor(() => {
    expect(spies.openTile).toHaveBeenCalledTimes(1);
  });
}

async function failedOnce(): Promise<void> {
  await waitFor(() => {
    expect(spies.toast).toHaveBeenCalledTimes(1);
  });
  expect(spies.toast).toHaveBeenLastCalledWith("Couldn't open link");
}

function openedNode(): unknown {
  return spies.openTile.mock.calls[0][0].node;
}

beforeEach(() => {
  window.localStorage.clear();
  frame.open = null;
  frame.document = null;
  spies.openTile.mockClear();
  spies.toast.mockClear();
  spies.tileClientAvailable = true;
  for (const spy of Object.values(spies.legacy)) spy.mockReset();
  // The legacy arm, were it reached, would find and open the page.
  spies.legacy.resolveArtifactByPath.mockResolvedValue({
    artifactId: "legacy-artifact",
    kind: "html",
  });
  spies.legacy.workspaceFileExists.mockResolvedValue(true);
  spies.legacy.worktrees.mockReturnValue({
    data: { rows: [{ runningDir: "/tab/repo", disabledReason: null }] },
    isError: false,
  });
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  dispatchHold.gate = null;
  const gated = sendingAfterTheHold(rig.questions.hostClient);
  spies.hostClient = gated;
  setTestEpicSessionHostClientResolver(() => gated);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  spies.hostClient = null;
});

describe("a link in an html artifact page, on a task read through the index lane", () => {
  describe("opening the destination", () => {
    it.each([
      {
        name: "a relative entry document",
        href: SIBLING_LINK,
        asks: SIBLING,
        resolved: pageArtifact("sibling-html", "html"),
        id: "sibling-html",
        type: "html",
      },
      {
        name: "a relative canvas entry",
        href: "../sibling/canvas.json",
        asks: SIBLING,
        resolved: pageArtifact("sibling-canvas", "canvas"),
        id: "sibling-canvas",
        type: "canvas",
      },
      {
        name: "a rooted folder",
        href: "/research/top/",
        asks: "research/top",
        resolved: pageArtifact("top-html", "html"),
        id: "top-html",
        type: "html",
      },
      {
        name: "a rooted entry document",
        href: "/research/top/index.html",
        asks: "research/top",
        resolved: pageArtifact("top-entry", "html"),
        id: "top-entry",
        type: "html",
      },
      {
        name: "a bundle file",
        href: "files/data.bin",
        asks: "a/b/files/data.bin",
        resolved: bundleOwner("bundle-owner"),
        id: "bundle-owner",
        type: "html",
      },
    ] as const)(
      "opens $name by the ID the serving computer returns, with no legacy read",
      async ({ href, asks, resolved, id, type }) => {
        answerPaths({ [asks]: resolved });
        await mountPage();

        click(href);

        await openedOnce();
        expect(spies.openTile.mock.calls[0][0]).toMatchObject({
          node: { id, type, hostId: servingHostId() },
          target: { tabId: TAB_ID },
        });
        expect(servingHostId()).not.toBe(TILE_HOST_ID);
        expect(asked()).toEqual([askedFor(asks)]);
        expect(spies.toast).not.toHaveBeenCalled();
        expectNoLegacyRead();
      },
    );

    it("opens on the answering computer though the page has no tile host and the tile's computer is offline", async () => {
      answerPaths({ [SIBLING]: pageArtifact("offline-target", "html") });
      spies.tileClientAvailable = false;
      await mountWith({ ...FIRST_PAGE, tileHost: null });

      click(SIBLING_LINK);

      await openedOnce();
      expect(openedNode()).toMatchObject({
        id: "offline-target",
        hostId: mockLocalHostEntry.hostId,
      });
      expect(asked()).toEqual([askedFor(SIBLING)]);
      expectNoLegacyRead();
    });
  });

  describe("a link the frame and the tree would read differently", () => {
    it.each([
      ["another origin", "https://example.com/a/sibling/"],
      ["a protocol-relative other origin", "//other.example/a/sibling/"],
      ["a path above the tree's root", "../../../outside/"],
      ["a backslash separator", "..\\sibling\\"],
      ["an encoded separator", "..%2F..%2Fsibling/"],
      ["a control character", "../si\tbling/"],
      [
        "another task's artifact path on disk",
        `/Users/me/.traycer/epics/${OTHER_EPIC_ID}/artifacts/a/sibling/`,
      ],
      [
        "another task's artifacts marker under the page's folder",
        `epics/${OTHER_EPIC_ID}/artifacts/a/sibling/`,
      ],
    ])("never asks about %s", async (_name, href) => {
      answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
      await mountPage();

      click(href);

      expect(spies.toast).toHaveBeenCalledTimes(1);
      expect(spies.toast).toHaveBeenCalledWith("Couldn't open link");
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(asked()).toEqual([]);
      expectNoLegacyRead();
    });

    it("never asks about a page whose task is not the session's", async () => {
      answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
      const view = await mountPage();
      view.rerender(ui({ ...FIRST_PAGE, epicId: OTHER_EPIC_ID }));

      click(SIBLING_LINK);

      expect(spies.toast).toHaveBeenCalledTimes(1);
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(asked()).toEqual([]);
      expectNoLegacyRead();
    });
  });

  describe("a click made before the task's index first stands", () => {
    let start: FirstIndexStanding | null = null;

    afterEach(() => {
      start?.restore();
      start = null;
    });

    it.each<StartingTask>(["unnamed", "unconfirmed"])(
      "says the artifacts are loading, in a task whose mode is %s, and opens nothing once the index stands",
      async (task) => {
        answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
        const starting = holdFirstStanding(rig.lane, EPIC_ID, task);
        start = starting;
        render(ui(FIRST_PAGE), { wrapper: rig.Wrapper });
        await starting.opened();
        await waitFor(() => {
          expect(frame.open).not.toBeNull();
        });

        click(SIBLING_LINK);
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Loading artifacts…",
        );
        act(starting.stand);
        await confirmedSession();
        await waitFor(() => {
          expect(rig.queryClient.isFetching()).toBe(0);
        });

        expect(spies.toast).toHaveBeenCalledTimes(1);
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(asked()).toEqual([]);
        expectNoLegacyRead();

        // The page is live: a click made now opens.
        click(SIBLING_LINK);
        await openedOnce();
      },
    );

    it("says the artifacts are loading for a click made as the index moves to another authority before the task does, and opens nothing once that one stands", async () => {
      answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
      await mountPage();
      act(() => {
        rig.lane.changeAuthorityEpoch("epoch-2");
      });
      expect(
        getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
      ).toBeNull();

      click(SIBLING_LINK);
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Loading artifacts…");
      act(() => {
        rig.serveCurrentEpoch();
      });
      await confirmedSession();
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });

      expect(spies.toast).toHaveBeenCalledTimes(1);
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(asked()).toEqual([]);
    });
  });

  describe("failing closed", () => {
    it.each([
      { name: "unconfirmed", resolved: { result: "unconfirmed" } },
      { name: "ambiguous", resolved: { result: "ambiguous" } },
      { name: "notFound", resolved: { result: "notFound" } },
    ] satisfies ReadonlyArray<{
      readonly name: string;
      readonly resolved: EpicIndexResolvedPath;
    }>)(
      "reports a $name path and opens nothing, though the legacy lookup would find it",
      async ({ resolved }) => {
        answerPaths({ [SIBLING]: resolved });
        await mountPage();

        click(SIBLING_LINK);

        await failedOnce();
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(asked()).toEqual([askedFor(SIBLING)]);
        expectNoLegacyRead();
      },
    );

    it.each(["notOpen", "loading"] as const)(
      "reports an unavailable %s answer and opens nothing, though the legacy lookup would find it",
      async (reason) => {
        rig.questions.answer("resolvePaths", { kind: "unavailable", reason });
        await mountPage();

        click(SIBLING_LINK);

        await failedOnce();
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
        expectNoLegacyRead();
      },
    );

    it("reports the link and asks nothing while the serving computer has no endpoint", async () => {
      answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
      await mountPage();
      act(() => {
        rig.questions.setEndpoint(false);
      });

      click(SIBLING_LINK);

      await failedOnce();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
      expectNoLegacyRead();
    });
  });

  describe("a page that is no longer where its artifact is placed", () => {
    it("reports the link and asks nothing when the page is not current as the link is opened", async () => {
      answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
      await mountWith({
        ...FIRST_PAGE,
        pagePlacement: placementHolding(() => false),
      });

      click(SIBLING_LINK);

      await failedOnce();
      expect(asked()).toEqual([]);
      expect(spies.openTile).not.toHaveBeenCalled();
      expectNoLegacyRead();
    });

    it("reports a link, and opens nothing from its answer, that arrives after the page stopped being current", async () => {
      let placed = true;
      answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
      const held = rig.questions.holdNext("resolvePaths");
      await mountWith({
        ...FIRST_PAGE,
        pagePlacement: placementHolding(() => placed),
      });
      click(SIBLING_LINK);
      await requestsSeen(1);

      placed = false;
      await act(async () => {
        held.release({
          kind: "answer",
          paths: [
            {
              path: SIBLING,
              resolved: pageArtifact("held-target", "html"),
            },
          ],
        });
        await waitFor(() => {
          expect(rig.queryClient.isFetching()).toBe(0);
        });
      });

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
    });

    describe("a rooted link, which names the same place from any folder", () => {
      const ROOTED = "/research/top/";
      const TOP = "research/top";

      it("asks and opens though the page does not hold its placement", async () => {
        answerPaths({ [TOP]: pageArtifact("top-html", "html") });
        await mountWith({
          ...FIRST_PAGE,
          pagePlacement: placementHolding(() => false),
        });

        click(ROOTED);

        await openedOnce();
        expect(openedNode()).toMatchObject({ id: "top-html" });
        expect(asked()).toEqual([askedFor(TOP)]);
        expect(spies.toast).not.toHaveBeenCalled();
      });

      it("opens an answer that arrives after the page stopped holding its placement", async () => {
        let placed = true;
        answerPaths({ [TOP]: pageArtifact("top-html", "html") });
        const held = rig.questions.holdNext("resolvePaths");
        await mountWith({
          ...FIRST_PAGE,
          pagePlacement: placementHolding(() => placed),
        });
        click(ROOTED);
        await requestsSeen(1);

        placed = false;
        await act(async () => {
          held.release({
            kind: "answer",
            paths: [{ path: TOP, resolved: pageArtifact("held-top", "html") }],
          });
          await waitFor(() => {
            expect(rig.queryClient.isFetching()).toBe(0);
          });
        });

        await openedOnce();
        expect(openedNode()).toMatchObject({ id: "held-top" });
      });

      it("opens nothing for a click whose document has ended", async () => {
        answerPaths({ [TOP]: pageArtifact("top-html", "html") });
        await mountWith({
          ...FIRST_PAGE,
          pagePlacement: placementHolding(() => false),
        });
        if (frame.document === null)
          throw new Error("the frame never rendered");
        frame.document.abort();

        click(ROOTED);

        expect(asked()).toEqual([]);
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).not.toHaveBeenCalled();
      });
    });

    it("opens the destination as before while the page stays current", async () => {
      answerPaths({ [SIBLING]: pageArtifact("sibling-html", "html") });
      await mountWith({
        ...FIRST_PAGE,
        pagePlacement: placementHolding(() => true),
      });

      click(SIBLING_LINK);

      await openedOnce();
      expect(openedNode()).toMatchObject({ id: "sibling-html" });
      expect(spies.toast).not.toHaveBeenCalled();
    });
  });

  describe("an answer held while the page changes", () => {
    /** Holds the first click's answer; `release` completes it with its target. */
    async function clickHeld(): Promise<{
      readonly view: RenderResult;
      readonly release: () => Promise<void>;
    }> {
      answerPaths({
        [SIBLING]: pageArtifact("control-target", "html"),
        "research/top": pageArtifact("later-target", "html"),
      });
      const held = rig.questions.holdNext("resolvePaths");
      const view = await mountPage();
      click(SIBLING_LINK);
      await requestsSeen(1);
      return {
        view,
        release: async () => {
          await act(async () => {
            held.release({
              kind: "answer",
              paths: [
                {
                  path: SIBLING,
                  resolved: pageArtifact("held-target", "html"),
                },
              ],
            });
            await waitFor(() => {
              expect(rig.queryClient.isFetching()).toBe(0);
            });
          });
        },
      };
    }

    it("opens nothing from it after a later valid click, only the later click's own destination", async () => {
      const { release } = await clickHeld();

      click("/research/top/");
      await release();

      await openedOnce();
      expect(openedNode()).toMatchObject({ id: "later-target" });
      expect(spies.toast).not.toHaveBeenCalled();
      expectNoLegacyRead();
    });

    it("opens nothing from it after a later invalid click, which reports once", async () => {
      const { release } = await clickHeld();

      click("https://example.com/a/sibling/");
      await release();

      expect(spies.toast).toHaveBeenCalledTimes(1);
      expect(spies.openTile).not.toHaveBeenCalled();
      expectNoLegacyRead();
    });

    it.each([
      {
        name: "the committed tab changes",
        changed: { ...FIRST_PAGE, viewTabId: OTHER_TAB_ID },
      },
      {
        name: "the committed task changes",
        changed: { ...FIRST_PAGE, epicId: OTHER_EPIC_ID },
      },
      {
        name: "the pane is hidden while the page stays mounted",
        changed: { ...FIRST_PAGE, visible: false },
      },
    ])(
      "opens nothing from it once $name, and opens a fresh click once the page is back",
      async ({ changed }) => {
        const { view, release } = await clickHeld();

        view.rerender(ui(changed));
        await release();

        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).not.toHaveBeenCalled();

        view.rerender(ui(FIRST_PAGE));
        click(SIBLING_LINK);

        await openedOnce();
        expect(openedNode()).toMatchObject({ id: "control-target" });
        expectNoLegacyRead();
      },
    );

    it("opens nothing from it once a keyed replacement frame ends the old document, and opens a fresh click from the new one", async () => {
      const { view, release } = await clickHeld();
      const old = frame.document;
      if (old === null) throw new Error("the frame never rendered");
      expect(old.signal.aborted).toBe(false);

      view.rerender(ui({ ...FIRST_PAGE, frameKey: 1 }));
      expect(old.signal.aborted).toBe(true);
      await release();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();

      click(SIBLING_LINK);

      await openedOnce();
      expect(openedNode()).toMatchObject({ id: "control-target" });
      expect(frame.document?.signal.aborted).toBe(false);
      expectNoLegacyRead();
    });

    it("ignores a click through the opener of a frame whose tab has since changed", async () => {
      const { view, release } = await clickHeld();
      const stale = frame.open;
      if (stale === null) throw new Error("the frame never rendered");

      view.rerender(ui({ ...FIRST_PAGE, viewTabId: OTHER_TAB_ID }));
      stale(link("/research/top/"));
      await release();

      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
    });

    it("reports the click as the index loses its confirmation, opens nothing from it, and opens a fresh click under the new one", async () => {
      const { release } = await clickHeld();

      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      const atHold = spies.toast.mock.calls.length;
      await release();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
      expect(atHold).toBe(1);

      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedSession();
      click(SIBLING_LINK);

      await openedOnce();
      expect(openedNode()).toMatchObject({ id: "control-target" });
      expectNoLegacyRead();
    });
  });

  describe.each(["html", "canvas"] as const)(
    "a %s page, placed by its own artifact's pin",
    (kind) => {
      const PAGE_ID = "b";
      const ROOTED = "/research/top/";

      /** The page's artifact, in the folder `folder`. */
      function pageIn(folder: string): FakeIndexEntry {
        const page = entryOf(PAGE_ID, { kind, parentId: folder });
        return { ...page, artifact: { ...page.artifact, layout: "folder" } };
      }

      /** As the artifact's tile does: it holds the pin its page is placed by. */
      function PlacedPage(props: { readonly visible: boolean }): ReactNode {
        useArtifactPin(PAGE_ID, "content");
        const pagePlacement = useIndexPagePlacement(PAGE_ID, {
          treePath: "a/b",
        });
        return (
          <Page
            {...FIRST_PAGE}
            visible={props.visible}
            pagePlacement={pagePlacement}
          />
        );
      }

      const placed = (visible: boolean): ReactNode => (
        <WhenSessionOpen>
          <PlacedPage visible={visible} />
        </WhenSessionOpen>
      );

      function taskSession() {
        const session =
          getEpicSessionController().readArtifactIndexSession(EPIC_ID);
        if (session === null) throw new Error("the task has no index session");
        return session;
      }

      async function placementAnswered(): Promise<void> {
        await waitFor(() => {
          expect(taskSession().pinAnswerConfirmed(PAGE_ID)).toBe(true);
        });
      }

      async function mountPlaced(): Promise<RenderResult> {
        rig.lane.upsert([entryOf("a", {}), entryOf("a2", {}), pageIn("a")]);
        answerPaths({
          [SIBLING]: pageArtifact("sibling-page", kind),
          "research/top": pageArtifact("top-page", kind),
        });
        const view = render(placed(true), { wrapper: rig.Wrapper });
        await confirmedSession();
        await placementAnswered();
        await waitFor(() => {
          expect(frame.open).not.toBeNull();
        });
        return view;
      }

      function setConfirmed(confirmed: boolean): void {
        act(() => {
          rig.lane.setIndexConfirmed(confirmed);
        });
      }

      function expectReportedOnce(reportsAtLoss: number): void {
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
        expect(reportsAtLoss).toBe(1);
        expectNoLegacyRead();
      }

      it("opens a relative link from the folder the page is in", async () => {
        await mountPlaced();

        click(SIBLING_LINK);

        await openedOnce();
        expect(openedNode()).toMatchObject({ id: "sibling-page", type: kind });
        expect(asked()).toEqual([askedFor(SIBLING)]);
        expect(spies.toast).not.toHaveBeenCalled();
      });

      it.each([
        { link: "relative", href: SIBLING_LINK },
        { link: "rooted", href: ROOTED },
      ])(
        "reports a $link link clicked in a hold at once, and asks nothing",
        async ({ href }) => {
          await mountPlaced();
          setConfirmed(false);

          click(href);
          const atPress = spies.toast.mock.calls.length;
          setConfirmed(true);
          await confirmedSession();
          await idle();

          expectReportedOnce(atPress);
          expect(asked()).toEqual([]);
        },
      );

      it("reports a click as a hold takes its answer, and opens nothing from the answer after the hold", async () => {
        await mountPlaced();
        const held = rig.questions.holdNext("resolvePaths");
        click(SIBLING_LINK);
        await requestsSeen(1);

        setConfirmed(false);
        const atHold = spies.toast.mock.calls.length;
        setConfirmed(true);
        await confirmedSession();
        held.release({
          kind: "answer",
          paths: [{ path: SIBLING, resolved: pageArtifact("late", kind) }],
        });
        await idle();

        expectReportedOnce(atHold);
        expect(asked()).toEqual([askedFor(SIBLING)]);
      });

      it("reports a click as its page leaves the folder, sends no ask still to go out, and opens nothing once the page is back", async () => {
        await mountPlaced();
        const release = Promise.withResolvers<void>();
        dispatchHold.gate = release.promise;
        click(SIBLING_LINK);

        act(() => {
          rig.lane.upsert([pageIn("a2")]);
        });
        const atMove = spies.toast.mock.calls.length;
        act(() => {
          rig.lane.upsert([pageIn("a")]);
        });
        release.resolve();
        await idle();

        expectReportedOnce(atMove);
        expect(asked()).toEqual([]);
      });

      it("reports a relative link while the page's place has not been answered since a hold, and opens a rooted one", async () => {
        await mountPlaced();
        setConfirmed(false);
        rig.lane.mode = "queued";
        setConfirmed(true);
        await confirmedSession();
        expect(taskSession().pinAnswerConfirmed(PAGE_ID)).toBe(false);

        click(SIBLING_LINK);
        const atPress = spies.toast.mock.calls.length;
        await idle();
        expectReportedOnce(atPress);
        expect(asked()).toEqual([]);

        click(ROOTED);
        await openedOnce();
        expect(openedNode()).toMatchObject({ id: "top-page" });

        act(() => {
          rig.lane.flush();
        });
        await placementAnswered();
        click(SIBLING_LINK);
        await waitFor(() => {
          expect(spies.openTile).toHaveBeenCalledTimes(2);
        });
        expect(spies.toast).toHaveBeenCalledTimes(1);
      });

      it.each([
        {
          end: "its pane is hidden",
          leave: (view: RenderResult) => {
            view.rerender(placed(false));
          },
        },
        {
          end: "its document ends",
          leave: () => {
            frame.document?.abort();
          },
        },
        {
          end: "its page closes",
          leave: (view: RenderResult) => {
            view.unmount();
          },
        },
      ])("says nothing of a hold to a click once $end", async ({ leave }) => {
        const view = await mountPlaced();
        const held = rig.questions.holdNext("resolvePaths");
        click(SIBLING_LINK);
        await requestsSeen(1);

        leave(view);
        setConfirmed(false);
        setConfirmed(true);
        held.release({
          kind: "answer",
          paths: [{ path: SIBLING, resolved: pageArtifact("late", kind) }],
        });
        await idle();

        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).not.toHaveBeenCalled();
      });
    },
  );

  describe("when clicked from inside a raised ArtifactExpansion", () => {
    async function mountRaisedPage(): Promise<RenderResult> {
      const view = render(
        <WhenSessionOpen>
          <TabHostContext value={TILE_HOST_ID}>
            <PaneVisibilityContext value>
              <HtmlArtifactLinks
                epicId={EPIC_ID}
                viewTabId={TAB_ID}
                pagePlacement={null}
              >
                <ArtifactExpansion title="Card" commentsInline={false}>
                  <ArtifactExpandButton appearance="icon" />
                  <Frame />
                </ArtifactExpansion>
              </HtmlArtifactLinks>
            </PaneVisibilityContext>
          </TabHostContext>
        </WhenSessionOpen>,
        { wrapper: rig.Wrapper },
      );
      await confirmedSession();
      await waitFor(() => {
        expect(frame.open).not.toBeNull();
      });
      return view;
    }

    it("lowers that raise before opening a resolved link, and keeps it up on a failed link", async () => {
      await mountRaisedPage();
      let raisedWhenOpening: HTMLElement | null = null;
      spies.openTile.mockImplementationOnce(() => {
        raisedWhenOpening = fullscreenSurface();
        return null;
      });

      fireEvent.click(screen.getByRole("button", { name: "Expand" }));
      expect(screen.getByRole("dialog", { name: "Card" })).toBeTruthy();

      const missing = rig.questions.holdNext("resolvePaths");
      click("../missing/index.html");
      await requestsSeen(1);
      missing.release({
        kind: "answer",
        paths: [{ path: "a/missing", resolved: { result: "notFound" } }],
      });
      await failedOnce();
      expect(screen.getByRole("dialog", { name: "Card" })).toBeTruthy();
      expect(spies.openTile).not.toHaveBeenCalled();

      const valid = rig.questions.holdNext("resolvePaths");
      click(SIBLING_LINK);
      await requestsSeen(2);
      valid.release({
        kind: "answer",
        paths: [
          { path: SIBLING, resolved: pageArtifact("sibling-id", "html") },
        ],
      });
      await openedOnce();
      expect(raisedWhenOpening).toBeNull();
      expect(screen.queryByRole("dialog", { name: "Card" })).toBeNull();
    });

    it("collapses and opens into the real single-pane placement when a delayed lookup settles after close and re-raise of the same card", async () => {
      const restoreViewport = mockPhoneViewport();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Links");
      try {
        openTileWithNavigation(
          {
            node: {
              id: "chat-1",
              instanceId: "instance-chat",
              type: "chat",
              name: "Chat",
              hostId: TILE_HOST_ID,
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
        let raisedWhenOpening: HTMLElement | null = null;
        spies.openTile.mockImplementationOnce((intent, provenance) => {
          raisedWhenOpening = fullscreenSurface();
          return openTileWithNavigation(intent, commitWithoutNavigation, {
            ...MANUAL_TILE_OPEN,
            provenance,
          });
        });

        render(
          <WhenSessionOpen>
            <TabHostContext value={TILE_HOST_ID}>
              <PaneVisibilityContext value>
                <HtmlArtifactLinks
                  epicId={EPIC_ID}
                  viewTabId={tabId}
                  pagePlacement={null}
                >
                  <ArtifactExpansion title="Card" commentsInline={false}>
                    <ArtifactExpandButton appearance="icon" />
                    <Frame />
                  </ArtifactExpansion>
                </HtmlArtifactLinks>
              </PaneVisibilityContext>
            </TabHostContext>
          </WhenSessionOpen>,
          { wrapper: rig.Wrapper },
        );
        await confirmedSession();
        await waitFor(() => {
          expect(frame.open).not.toBeNull();
        });

        fireEvent.click(screen.getByRole("button", { name: "Expand" }));
        expect(screen.getByRole("dialog", { name: "Card" })).toBeTruthy();

        const held = rig.questions.holdNext("resolvePaths");
        click(SIBLING_LINK);
        await requestsSeen(1);

        // Close and re-expand the same card while the lookup is still in flight.
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.queryByRole("dialog", { name: "Card" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Expand" }));
        expect(screen.getByRole("dialog", { name: "Card" })).toBeTruthy();

        held.release({
          kind: "answer",
          paths: [
            { path: SIBLING, resolved: pageArtifact("sibling-id", "html") },
          ],
        });
        await openedOnce();
        expect(raisedWhenOpening).toBeNull();
        expect(screen.queryByRole("dialog", { name: "Card" })).toBeNull();
        const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (canvas === undefined) throw new Error("missing canvas");
        expect(selectMobileTile(canvas)?.ref.id).toBe("sibling-id");
      } finally {
        restoreViewport();
      }
    });

    it("drops Card A's delayed link on a single-tile phone after Card B is raised, keeping chat selected and Card B up", async () => {
      const restoreViewport = mockPhoneViewport();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Links");
      openTileWithNavigation(
        {
          node: {
            id: "chat-1",
            instanceId: "instance-chat",
            type: "chat",
            name: "Chat",
            hostId: TILE_HOST_ID,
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
      spies.openTile.mockImplementation((intent, provenance) =>
        openTileWithNavigation(intent, commitWithoutNavigation, {
          ...MANUAL_TILE_OPEN,
          provenance,
        }),
      );

      try {
        render(
          <WhenSessionOpen>
            <TabHostContext value={TILE_HOST_ID}>
              <PaneVisibilityContext value>
                <HtmlArtifactLinks
                  epicId={EPIC_ID}
                  viewTabId={tabId}
                  pagePlacement={null}
                >
                  <ArtifactExpansion title="Card A" commentsInline={false}>
                    <ArtifactExpandButton appearance="icon" />
                    <Frame />
                  </ArtifactExpansion>
                </HtmlArtifactLinks>
                <HtmlArtifactLinks
                  epicId={EPIC_ID}
                  viewTabId={tabId}
                  pagePlacement={null}
                >
                  <ArtifactExpansion title="Card B" commentsInline={false}>
                    <ArtifactExpandButton appearance="icon" />
                  </ArtifactExpansion>
                </HtmlArtifactLinks>
              </PaneVisibilityContext>
            </TabHostContext>
          </WhenSessionOpen>,
          { wrapper: rig.Wrapper },
        );
        await confirmedSession();
        await waitFor(() => {
          expect(frame.open).not.toBeNull();
        });

        // Card A starts a slow lookup while inline, then the reader raises Card B.
        const held = rig.questions.holdNext("resolvePaths");
        click(SIBLING_LINK);
        await requestsSeen(1);

        const [, expandB] = screen.getAllByRole("button", { name: "Expand" });
        fireEvent.click(expandB);
        expect(screen.getByRole("dialog", { name: "Card B" })).toBeTruthy();

        held.release({
          kind: "answer",
          paths: [
            { path: SIBLING, resolved: pageArtifact("sibling-id", "html") },
          ],
        });
        await idle();

        expect(spies.openTile).not.toHaveBeenCalled();
        const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (canvas === undefined) throw new Error("missing canvas");
        expect(selectMobileTile(canvas)?.ref.id).toBe("chat-1");
        expect(screen.getByRole("dialog", { name: "Card B" })).toBeTruthy();
        expect(fullscreenSurface()).not.toBeNull();
      } finally {
        spies.openTile.mockReset();
        spies.openTile.mockImplementation(() => null);
        restoreViewport();
      }
    });

    it("drops a delayed link while an app holds fullscreen, keeping chat selected and the app claim held", async () => {
      const restoreViewport = mockPhoneViewport();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Links");
      openTileWithNavigation(
        {
          node: {
            id: "chat-1",
            instanceId: "instance-chat",
            type: "chat",
            name: "Chat",
            hostId: TILE_HOST_ID,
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
      spies.openTile.mockImplementation((intent, provenance) =>
        openTileWithNavigation(intent, commitWithoutNavigation, {
          ...MANUAL_TILE_OPEN,
          provenance,
        }),
      );
      const appExit = vi.fn<() => void>();
      const appClaim: FullscreenClaim = {
        kind: "app",
        exit: appExit,
        pinnedRowKey: null,
      };

      try {
        render(
          <WhenSessionOpen>
            <TabHostContext value={TILE_HOST_ID}>
              <PaneVisibilityContext value>
                <HtmlArtifactLinks
                  epicId={EPIC_ID}
                  viewTabId={tabId}
                  pagePlacement={null}
                >
                  <ArtifactExpansion title="Card A" commentsInline={false}>
                    <ArtifactExpandButton appearance="icon" />
                    <Frame />
                  </ArtifactExpansion>
                </HtmlArtifactLinks>
              </PaneVisibilityContext>
            </TabHostContext>
          </WhenSessionOpen>,
          { wrapper: rig.Wrapper },
        );
        await confirmedSession();
        await waitFor(() => {
          expect(frame.open).not.toBeNull();
        });

        const held = rig.questions.holdNext("resolvePaths");
        click(SIBLING_LINK);
        await requestsSeen(1);

        expect(claimFullscreen(appClaim)).toBe(true);

        held.release({
          kind: "answer",
          paths: [
            { path: SIBLING, resolved: pageArtifact("sibling-id", "html") },
          ],
        });
        await idle();

        expect(spies.openTile).not.toHaveBeenCalled();
        const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (canvas === undefined) throw new Error("missing canvas");
        expect(selectMobileTile(canvas)?.ref.id).toBe("chat-1");
        expect(hasFullscreenClaim()).toBe(true);
        expect(appExit).not.toHaveBeenCalled();
      } finally {
        releaseFullscreen(appClaim);
        spies.openTile.mockReset();
        spies.openTile.mockImplementation(() => null);
        restoreViewport();
      }
    });
  });
});
