import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaArtifactContent } from "@/components/epic-canvas/renderers/media-artifact-content";
import { ReturnToVideoTileProvider } from "@/components/epic-canvas/renderers/return-to-video-tile-provider";
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import { PICTURE_IN_PICTURE_SETTLE_MS } from "@/lib/picture-in-picture-return";
import * as TabNav from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useFloatingVideoTilesStore } from "@/stores/epics/canvas/floating-video-tiles-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneById } from "@/stores/epics/canvas/tile-tree";
import { useTabsStore } from "@/stores/tabs/store";

// A video file tile floats its video in the browser's picture-in-picture
// window. When that window closes and the video plays on, the desktop app
// comes forward on the tile; while it floats, the tile stays marked so its
// pane keeps the body mounted. The player, the provider, the tab navigation
// and the canvas store are the real ones; what is faked is where the bytes
// come from, the router's `navigate` and the desktop window bridge.

const mocks = vi.hoisted(() => ({
  navigate: vi.fn<(options: unknown) => Promise<void>>(() => Promise.resolve()),
  requestFocus: vi.fn<(windowId: string) => Promise<void>>(() =>
    Promise.resolve(),
  ),
  // The bridge a desktop window has; `null` in a browser.
  windows: null as {
    readonly windowId: string;
    readonly requestFocus: (windowId: string) => Promise<void>;
  } | null,
  // Far past anything the tests advance, so the URL's renewal never fires.
  urlExpiresAt: Date.now() + 3_600_000,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/providers/windows-bridge-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/providers/windows-bridge-context")
  >()),
  useWindowsBridge: () => mocks.windows,
}));
// A browser build with no native artifact bridge streams from a signed URL.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "host-1",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) => ({ hostId }),
}));
vi.mock("@/hooks/host/use-host-query", () => {
  const urlQuery = () => ({
    data: {
      kind: "url",
      url: "https://cdn.example.test/clip.mp4",
      expiresAt: mocks.urlExpiresAt,
    },
    isPending: false,
    refetch: vi.fn<() => void>(),
  });
  return { useHostQuery: urlQuery, useHostQueryWithResponseMap: urlQuery };
});

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const WINDOW_ID = "window-1";
const EPIC_A = "epic-a";
const TAB_A = "tab-a";
const EPIC_B = "epic-b";
const TAB_B = "tab-b";
const VIDEO_INSTANCE = "video-instance";
const OTHER_INSTANCE = "other-instance";

/** The takeover mark outlives a test, so every test's clock starts later. */
let clockStart = 0;

beforeEach(() => {
  useFloatingVideoTilesStore.setState({ instanceIds: new Set() });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState({
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  TabNav.__resetTabNavigationControllerForTesting();
  mocks.navigate.mockClear();
  mocks.requestFocus.mockClear();
  mocks.windows = { windowId: WINDOW_ID, requestFocus: mocks.requestFocus };
  vi.useFakeTimers();
  // The browser's takeover mark is module state: an earlier test's enter must
  // already be stale when this test's clock reads it.
  clockStart += 10 * PICTURE_IN_PICTURE_SETTLE_MS;
  vi.advanceTimersByTime(clockStart);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mocks.windows = null;
});

function tile(id: string) {
  return {
    id,
    instanceId: `${id}-instance`,
    type: "terminal" as const,
    name: id,
    titleSource: "manual" as const,
    hostId: "host-1",
    cwd: "/workspace",
  };
}

/** A task whose only pane holds the video's tile, then another one in front. */
function openTaskWithVideoBehindAnotherTile(
  epicId: string,
  tabId: string,
): string {
  const canvas = useEpicCanvasStore.getState();
  canvas.openEpicTabWithId(tabId, epicId, epicId);
  canvas.openTileInTab(tabId, tile("video"));
  canvas.openTileInTab(tabId, tile("other"));
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
  if (root?.kind !== "pane") throw new Error("expected one pane");
  expect(root.activeTabId).toBe(OTHER_INSTANCE);
  return root.id;
}

/** Splits the video's tile out into a pane of its own; returns that pane. */
function splitVideoTileOut(tabId: string, fromPaneId: string): string {
  useEpicCanvasStore
    .getState()
    .splitPaneWithNode(tabId, fromPaneId, "right", tile("video"));
  const [pane, ...others] = collectPanes(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null,
  ).filter((candidate) => candidate.tabInstanceIds.includes(VIDEO_INSTANCE));
  expect(others).toEqual([]);
  expect(pane.id).not.toBe(fromPaneId);
  return pane.id;
}

function activeTileOf(tabId: string, paneId: string): string | null {
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null;
  return findPaneById(root, paneId)?.activeTabId ?? null;
}

interface VideoTileProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly paneId: string;
  /** How many players the tile holds; a second one can take the window over. */
  readonly players: number;
}

function videoTileElement(props: VideoTileProps) {
  return (
    <ReturnToVideoTileProvider
      epicId={props.epicId}
      viewTabId={props.tabId}
      paneId={props.paneId}
      instanceId={VIDEO_INSTANCE}
    >
      <TileMinimapContext value={VIDEO_INSTANCE}>
        {Array.from({ length: props.players }, (_, index) => (
          <MediaArtifactContent
            key={index}
            epicId={props.epicId}
            hostId="host-1"
            object={{
              sha256: "a".repeat(64),
              byteLength: 1024,
              mediaType: "video/mp4",
              status: "published",
            }}
            kind="video"
            readSpan={() => Promise.reject(new Error("streams from the URL"))}
            guard={null}
          />
        ))}
      </TileMinimapContext>
    </ReturnToVideoTileProvider>
  );
}

function renderVideoTile(props: VideoTileProps): {
  readonly videos: HTMLVideoElement[];
  readonly unmount: () => void;
  /** The same players, now under a provider that names another pane. */
  readonly moveToPane: (paneId: string) => void;
} {
  const { container, unmount, rerender } = render(videoTileElement(props));
  const videos = Array.from(container.querySelectorAll("video"));
  expect(videos).toHaveLength(props.players);
  return {
    videos,
    unmount,
    moveToPane: (paneId) => rerender(videoTileElement({ ...props, paneId })),
  };
}

/** jsdom plays nothing, so a video's play state is declared on the element. */
function declarePaused(video: HTMLVideoElement, paused: boolean): void {
  Object.defineProperty(video, "paused", { value: paused, configurable: true });
}

function leavePictureInPicture(video: HTMLVideoElement): void {
  video.dispatchEvent(new Event("leavepictureinpicture"));
}

function enterPictureInPicture(video: HTMLVideoElement): void {
  video.dispatchEvent(new Event("enterpictureinpicture"));
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("a video tile whose picture-in-picture window closed", () => {
  it("brings Traycer's window forward on the tile once the settle has passed, when the video still plays", () => {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const {
      videos: [video],
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 1,
    });
    declarePaused(video, false);

    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS - 1);
    expect(mocks.requestFocus).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();

    advance(1);
    expect(mocks.requestFocus).toHaveBeenCalledExactlyOnceWith(WINDOW_ID);
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        params: { epicId: EPIC_A, tabId: TAB_A },
        search: { focusPaneId: paneId, focusTileInstanceId: VIDEO_INSTANCE },
      }),
    );
    expect(activeTileOf(TAB_A, paneId)).toBe(VIDEO_INSTANCE);
  });

  it("switches to the video's task when another one is in front", () => {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_B, EPIC_B, EPIC_B);
    expect(useEpicCanvasStore.getState().activeTabId).toBe(TAB_B);
    const {
      videos: [video],
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 1,
    });
    declarePaused(video, false);

    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS);

    expect(useEpicCanvasStore.getState().activeTabId).toBe(TAB_A);
    expect(activeTileOf(TAB_A, paneId)).toBe(VIDEO_INSTANCE);
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        params: { epicId: EPIC_A, tabId: TAB_A },
      }),
    );
  });

  // The window's Close button pauses the video a moment after the leave.
  it("leaves the reader where they are when the video was paused after the leave", () => {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const {
      videos: [video],
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 1,
    });
    declarePaused(video, false);

    leavePictureInPicture(video);
    declarePaused(video, true);
    advance(PICTURE_IN_PICTURE_SETTLE_MS * 2);

    expect(mocks.requestFocus).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(activeTileOf(TAB_A, paneId)).toBe(OTHER_INSTANCE);
  });

  it("leaves the reader where they are when another video took the window over", () => {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const {
      videos: [video, takeover],
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 2,
    });
    declarePaused(video, false);

    enterPictureInPicture(takeover);
    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS * 2);

    expect(mocks.requestFocus).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(activeTileOf(TAB_A, paneId)).toBe(OTHER_INSTANCE);
  });

  it("still brings the window forward when the other video entered long before", () => {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const {
      videos: [video, earlier],
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 2,
    });
    declarePaused(video, false);

    enterPictureInPicture(earlier);
    advance(10 * PICTURE_IN_PICTURE_SETTLE_MS);
    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS);

    expect(mocks.requestFocus).toHaveBeenCalledExactlyOnceWith(WINDOW_ID);
    expect(activeTileOf(TAB_A, paneId)).toBe(VIDEO_INSTANCE);
  });

  // The tile's pane can change while a leave settles, and the provider then
  // hands out a new return function; the one that runs is the latest.
  it("still brings the window forward, onto the tile's new pane, when the return function changes during the settle", () => {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const {
      videos: [video],
      moveToPane,
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 1,
    });
    declarePaused(video, false);

    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS - 1);
    const movedPaneId = splitVideoTileOut(TAB_A, paneId);
    moveToPane(movedPaneId);
    advance(1);

    expect(mocks.requestFocus).toHaveBeenCalledExactlyOnceWith(WINDOW_ID);
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        search: {
          focusPaneId: movedPaneId,
          focusTileInstanceId: VIDEO_INSTANCE,
        },
      }),
    );
    expect(activeTileOf(TAB_A, movedPaneId)).toBe(VIDEO_INSTANCE);
  });

  it("does nothing in a browser, which has no window of its own to bring forward", () => {
    mocks.windows = null;
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const {
      videos: [video],
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 1,
    });
    declarePaused(video, false);

    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS * 2);

    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(activeTileOf(TAB_A, paneId)).toBe(OTHER_INSTANCE);
  });

  it("does nothing for a leave still settling when the tile closes", () => {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const {
      videos: [video],
      unmount,
    } = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 1,
    });
    declarePaused(video, false);

    leavePictureInPicture(video);
    unmount();
    advance(PICTURE_IN_PICTURE_SETTLE_MS * 2);

    expect(mocks.requestFocus).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});

describe("a video tile whose video floats in the picture-in-picture window", () => {
  // jsdom has no picture-in-picture API: the document's own is declared here
  // and taken away again after each test.
  let floatingElement: Element | null = null;
  const exitPictureInPicture = vi.fn<() => Promise<void>>(() =>
    Promise.resolve(),
  );

  beforeEach(() => {
    floatingElement = null;
    exitPictureInPicture.mockClear();
    Object.defineProperty(document, "pictureInPictureElement", {
      configurable: true,
      get: () => floatingElement,
    });
    Object.defineProperty(document, "exitPictureInPicture", {
      configurable: true,
      value: exitPictureInPicture,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, "pictureInPictureElement");
    Reflect.deleteProperty(document, "exitPictureInPicture");
  });

  function tileIsFloating(): boolean {
    return useFloatingVideoTilesStore
      .getState()
      .instanceIds.has(VIDEO_INSTANCE);
  }

  function renderFloatingVideo() {
    const paneId = openTaskWithVideoBehindAnotherTile(EPIC_A, TAB_A);
    const view = renderVideoTile({
      epicId: EPIC_A,
      tabId: TAB_A,
      paneId,
      players: 1,
    });
    const [video] = view.videos;
    // jsdom's `pause` is a stub that reports itself unimplemented.
    const pause = vi.fn<() => void>();
    video.pause = pause;
    return { video, pause, unmount: view.unmount };
  }

  it("marks its tile as floating when the video enters the window", () => {
    const { video } = renderFloatingVideo();
    expect(tileIsFloating()).toBe(false);

    enterPictureInPicture(video);

    expect(tileIsFloating()).toBe(true);
  });

  // Returning to the tile selects it, which keeps it mounted once let go, so
  // the return comes first.
  it("lets its tile go only after the settle, once a video that plays on has brought the reader back", () => {
    const { video } = renderFloatingVideo();
    declarePaused(video, false);
    const order: string[] = [];
    mocks.requestFocus.mockImplementationOnce(() => {
      order.push("returned to the tile");
      return Promise.resolve();
    });
    const stopWatching = useFloatingVideoTilesStore.subscribe((state) => {
      if (!state.instanceIds.has(VIDEO_INSTANCE)) order.push("let go");
    });

    enterPictureInPicture(video);
    // A window just opened by another video would take this leave for a
    // takeover; this one has been open a while.
    advance(10 * PICTURE_IN_PICTURE_SETTLE_MS);
    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS - 1);
    expect(tileIsFloating()).toBe(true);
    expect(order).toEqual([]);

    advance(1);
    stopWatching();
    expect(tileIsFloating()).toBe(false);
    expect(order).toEqual(["returned to the tile", "let go"]);
  });

  it("lets its tile go only after the settle when the video was paused, with no return", () => {
    const { video } = renderFloatingVideo();
    declarePaused(video, false);

    enterPictureInPicture(video);
    leavePictureInPicture(video);
    declarePaused(video, true);
    advance(PICTURE_IN_PICTURE_SETTLE_MS - 1);
    expect(tileIsFloating()).toBe(true);

    advance(1);
    expect(tileIsFloating()).toBe(false);
    expect(mocks.requestFocus).not.toHaveBeenCalled();
  });

  it("ignores a leave's settle when the video enters the window again first, and settles a later leave normally", () => {
    const { video } = renderFloatingVideo();
    declarePaused(video, false);
    enterPictureInPicture(video);
    advance(10 * PICTURE_IN_PICTURE_SETTLE_MS);

    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS - 1);
    enterPictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS);
    expect(tileIsFloating()).toBe(true);
    expect(mocks.requestFocus).not.toHaveBeenCalled();

    // The re-entry counts as a takeover for two settles: wait it out.
    advance(10 * PICTURE_IN_PICTURE_SETTLE_MS);
    leavePictureInPicture(video);
    advance(PICTURE_IN_PICTURE_SETTLE_MS - 1);
    expect(tileIsFloating()).toBe(true);
    expect(mocks.requestFocus).not.toHaveBeenCalled();

    advance(1);
    expect(tileIsFloating()).toBe(false);
    expect(mocks.requestFocus).toHaveBeenCalledExactlyOnceWith(WINDOW_ID);
  });

  // Closing the tile or its task is all that unmounts a floating body now, and
  // the browser would otherwise keep the detached video playing on.
  it("pauses a video still in the window, closes the window and lets its tile go when the tile unmounts", () => {
    const { video, pause, unmount } = renderFloatingVideo();
    enterPictureInPicture(video);
    floatingElement = video;

    unmount();

    expect(pause).toHaveBeenCalledOnce();
    expect(exitPictureInPicture).toHaveBeenCalledOnce();
    expect(tileIsFloating()).toBe(false);
  });

  it("leaves a window that already closed alone when the tile unmounts, and still lets its tile go", () => {
    const { video, pause, unmount } = renderFloatingVideo();
    enterPictureInPicture(video);
    leavePictureInPicture(video);

    unmount();

    expect(pause).not.toHaveBeenCalled();
    expect(exitPictureInPicture).not.toHaveBeenCalled();
    expect(tileIsFloating()).toBe(false);
  });
});
