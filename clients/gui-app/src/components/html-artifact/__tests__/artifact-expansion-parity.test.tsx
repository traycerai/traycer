import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createMemoryHistory } from "@tanstack/react-router";
import { routerAdapterFor } from "@/lib/keybindings/router-adapter";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";
import { useGuestFramePressRelay } from "@/hooks/ui/use-guest-frame-press-relay";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { createStore } from "zustand/vanilla";
import userEvent from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type {
  EpicListHtmlArtifactVersionsResponse,
  HtmlArtifactVersion,
  HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  disposeBridges,
  canvasElement,
  pendingSaves,
  realBridge,
  settleSave,
  textSelection,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { FrameCommentsUnavailable } from "@/components/comments/frame-comments";
import type { SandboxFrameProps } from "@/components/sandbox/sandbox-frame";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HtmlArtifactVersionState } from "@/hooks/epic/use-epic-html-artifact-version";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { TileBarSlotContext } from "@/components/epic-canvas/mobile/tile-bar-slot-context";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import {
  holdFullscreenBlocker,
  useFullscreenPinnedRowKeys,
} from "@/lib/sandbox/overlay-owner";
import {
  composerEditorAt,
  createDeferred,
  settle,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { CanvasFrameEventsContext } from "@/components/canvas-artifact/canvas-surface-context";
import type { CanvasFrameEvents } from "@/components/canvas-artifact/canvas-frame";
import type {
  CanvasElement,
  CanvasPageActivity,
} from "@/lib/sandbox/canvas-bridge";
import { CanvasCommentAction } from "@/components/canvas-artifact/canvas-comments";
import { CanvasFrameRegistry } from "@/components/canvas-artifact/canvas-frame-registry";
import { useCanvasSelectionStore } from "@/components/canvas-artifact/canvas-selection-store";
import { COMMENT_OPENER_ATTRIBUTE } from "@/lib/comments/comment-opener";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import { HtmlArtifactCommentSurface } from "../html-artifact-comment-surface";
import { HtmlArtifactFrame } from "../html-artifact-frame";
import { HtmlArtifactVersionPicker } from "../html-artifact-version-picker";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";

const route = vi.hoisted(() => vi.fn());
// Where a call's Return goes; here only whether it was let through.
vi.mock("@/lib/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications")>()),
  routeNotificationForHost: route,
}));

/**
 * Expanding an html artifact raises the instance the tile rendered. These
 * tests expand the REAL tile wiring - the comment surface with the version
 * picker as its toolbar control and a caller row in its More actions menu,
 * which is what the object tile passes - and look at what the reader can do
 * from the expanded surface. Only the sandboxed iframe is a stand-in.
 */

const frames = vi.hoisted(() => ({
  latest: null as SandboxFrameProps | null,
  bridge: null as SandboxBridgeHost | null,
  mounts: 0,
}));
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    frames.latest = props;
    const { onBridge } = props;
    useEffect(() => {
      frames.mounts += 1;
    }, []);
    useEffect(() => {
      onBridge?.(frames.bridge);
    }, [onBridge]);
    // A real iframe element, with the press relay the real frame attaches.
    const own = useRef<HTMLIFrameElement | null>(null);
    const { ref } = props;
    const setRef = useCallback(
      (node: HTMLIFrameElement | null): void => {
        own.current = node;
        if (typeof ref === "function") ref(node);
      },
      [ref],
    );
    useGuestFramePressRelay(useCallback(() => own.current, []));
    return <iframe ref={setRef} data-testid="frame" title="frame" />;
  },
}));
const host = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  createThread: vi.fn<
    (request: { readonly anchor: unknown }) => Promise<{
      readonly threadId: string;
    }>
  >(),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => host.client,
}));
// The host lies outside the draft: its two writes, the id stamp that precedes
// a first comment on an element and the thread itself, are answered by hand.
vi.mock("@/components/canvas-artifact/use-artboard-edit", async () =>
  (
    await import("@/components/canvas-artifact/__tests__/canvas-edit-test-support")
  ).artboardEditModule(),
);
vi.mock("@/hooks/comments/use-comment-thread-mutations", async (original) => ({
  ...(await original<
    typeof import("@/hooks/comments/use-comment-thread-mutations")
  >()),
  useCreateCommentThreadForClient: () => ({
    isPending: false,
    mutateAsync: host.createThread,
  }),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
// The real draft box runs, with its Send to slot. What it asks the open
// epic for lies outside it.
vi.mock("@/providers/use-open-epic-handle", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/providers/use-open-epic-handle")
  >()),
  useOpenEpicHandle: () => ({ store: createStore(() => ({ chats: {} })) }),
}));
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));

function sourceNamed(artifactId: string) {
  return {
    kind: "artifact" as const,
    artifactId,
    treePath: "site",
    entryPath: "index.html",
    manifest: {
      files: {
        "index.html": {
          sha256: "a".repeat(64),
          byteLength: 10,
          mediaType: "text/html",
        },
      },
    },
    readSpan: () => Promise.reject(new Error("unused")),
    resolveOutsideReference: () => null,
  };
}

function version(versionNumber: number): HtmlArtifactVersion {
  return {
    id: String(versionNumber).repeat(64),
    versionNumber,
    entryPath: "index.html",
    manifest: {
      files: {
        "index.html": {
          sha256: String(versionNumber).repeat(64),
          byteLength: 10,
          mediaType: "text/html",
        },
      },
      capturedAt: Date.UTC(2026, 9, 20 + versionNumber, 12, 0),
    },
  };
}

const V3 = version(3);
const V2 = version(2);
const HISTORY: EpicListHtmlArtifactVersionsResponse = {
  versions: [V3, V2],
  nextCursor: null,
  currentVersionNumber: 3,
};
const historyOptions = queryOptions<
  EpicListHtmlArtifactVersionsResponse,
  HostRpcError
>({
  queryKey: ["expansion-parity-versions"],
  queryFn: () => Promise.resolve(HISTORY),
  initialData: HISTORY,
});

/** The real picker over a real query result, holding its own selection. */
function PickerControl(props: {
  readonly initiallyOn: HtmlArtifactVersion | null;
}) {
  const history = useQuery(historyOptions);
  const [selected, setSelected] = useState<HtmlArtifactVersionSelection | null>(
    props.initiallyOn,
  );
  const state: HtmlArtifactVersionState = {
    manifest: null,
    entryPath: null,
    selectedVersion: selected,
    // What the hook's own `numberForHtmlSelection` answers first: a selection
    // carries its number. The picker only ever hands back a whole
    // `HtmlArtifactVersion` it found in this history, and `initiallyOn` is one
    // too, so that is every selection this fixture can hold. The hook's other
    // branch - matching a selection by identity - is for a STAMPED selection,
    // which a chat card builds without a number and this surface never makes.
    selectedVersionNumber: selected?.versionNumber ?? null,
    currentVersionNumber: 3,
    undecided: false,
    selectionAvailable: true,
    selectVersion: setSelected,
    availability: "available",
    history,
    showOlder: () => undefined,
    showNewest: () => undefined,
    hasNewer: false,
  };
  return <HtmlArtifactVersionPicker version={state} />;
}

function Providers(props: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionHostClientContext.Provider value={host.client}>
        <TooltipProvider>{props.children}</TooltipProvider>
      </EpicSessionHostClientContext.Provider>
    </QueryClientProvider>
  );
}

function commentHostClient(): HostClient<HostRpcRegistry> {
  const entry = { ...mockLocalHostEntry, hostId: "host-1" };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "expansion-parity",
      handlers: {},
    }),
  });
  const client = spine.createRequester(entry);
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-test",
    }),
  );
  return client;
}

const DRAFT_TILE = "00000000-0000-4000-8000-000000000001";

function commentTile(
  onDownload: () => void,
  draftOwner: string,
  viewTabId: string,
) {
  return (
    <Providers>
      <HtmlArtifactCommentSurface
        draftOwner={draftOwner}
        epicId="epic-1"
        artifactId="html-1"
        artifactTitle="Site"
        hostId="host-1"
        viewTabId={viewTabId}
        source={sourceNamed("html-1")}
        caption={null}
        height={null}
        className="h-full w-full"
        onSize={() => undefined}
        onStatus={() => undefined}
        toolbarControls={<PickerControl initiallyOn={null} />}
        menuItems={
          <DropdownMenuItem onSelect={onDownload}>
            Download ZIP
          </DropdownMenuItem>
        }
        raiseToComment={false}
        commentable
      />
    </Providers>
  );
}

beforeEach(() => {
  frames.latest = null;
  frames.bridge = null;
  frames.mounts = 0;
  host.client = null;
  host.createThread.mockReset();
  pendingSaves.length = 0;
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  disposeBridges();
  vi.restoreAllMocks();
});

function expand(): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: "Expand" }));
  return screen.getByRole("dialog", { name: "Site" });
}

/** The entry page proves itself - it names its page, then says ready. */
function markReady(): void {
  const frame = frames.latest;
  if (frame === null) throw new Error("no frame");
  act(() => {
    frame.pageNavigation?.onNavigate("index.html");
    frame.onStatus("ready");
  });
}

function guestPicker(hit: CanvasElement | null): () => Promise<void> {
  const bridge = realBridge();
  frames.bridge = bridge;
  const listeners = new Set<(activity: CanvasPageActivity) => void>();
  vi.spyOn(bridge, "onPageActivity").mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
  vi.spyOn(bridge, "hitTest").mockResolvedValue(hit);
  return () =>
    act(async () => {
      for (const listener of listeners) listener({ kind: "pick", x: 5, y: 6 });
      await settle();
    });
}

function overlays(): number {
  return document.querySelectorAll("[data-canvas-selection-overlay]").length;
}

describe("an expanded html artifact keeps the controls its tile passed in", () => {
  it("lets the reader switch versions from the version picker, whose menu opens inside the raised surface", async () => {
    const user = userEvent.setup();
    render(commentTile(vi.fn(), DRAFT_TILE, "tab-1"));
    const dialog = expand();

    await user.click(
      within(dialog).getByRole("button", {
        name: "HTML version history: Latest",
      }),
    );
    // A menu portalled to the body would open behind the raised surface.
    const older = screen.getByRole("menuitemradio", { name: /Version 2/ });
    expect(dialog.contains(older)).toBe(true);
    await user.click(older);

    expect(
      within(dialog).getByRole("button", {
        name: "HTML version history: v2 of 3",
      }),
    ).toBeTruthy();
  });

  it("runs the caller's rows in More actions from the expanded surface", () => {
    const download = vi.fn();
    render(commentTile(download, DRAFT_TILE, "tab-1"));
    const dialog = expand();

    fireEvent.pointerDown(
      within(dialog).getByRole("button", { name: "More actions" }),
      { button: 0 },
    );
    const row = screen.getByRole("menuitem", { name: "Download ZIP" });
    expect(dialog.contains(row)).toBe(true);
    fireEvent.click(row);

    expect(download).toHaveBeenCalledTimes(1);
  });
});

describe("an expanded html artifact is the same surface the tile rendered", () => {
  it("turns comment mode on from the expanded surface on the one page, one overlay and one frame", () => {
    const bridge = realBridge();
    frames.bridge = bridge;
    const setMode = vi.spyOn(bridge, "setMode");
    render(commentTile(vi.fn(), DRAFT_TILE, "tab-1"));
    const dialog = expand();
    markReady();

    fireEvent.click(within(dialog).getByRole("button", { name: "Comments" }));

    expect(setMode).toHaveBeenLastCalledWith("edit");
    expect(
      dialog.querySelectorAll("[data-canvas-selection-overlay]"),
    ).toHaveLength(1);
    expect(overlays()).toBe(1);
    expect(frames.mounts).toBe(1);
  });

  it("carries comment mode in both directions across expanding and collapsing, without reloading the page", () => {
    const bridge = realBridge();
    frames.bridge = bridge;
    const setMode = vi.spyOn(bridge, "setMode");
    render(commentTile(vi.fn(), DRAFT_TILE, "tab-1"));
    const pressed = (scope: HTMLElement): string | null =>
      within(scope)
        .getByRole("button", { name: "Comments" })
        .getAttribute("aria-pressed");

    markReady();
    fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    const dialog = expand();
    expect(pressed(dialog)).toBe("true");
    expect(overlays()).toBe(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "Comments" }));
    expect(overlays()).toBe(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Comments" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pressed(document.body)).toBe("true");
    expect(overlays()).toBe(1);
    expect(setMode).toHaveBeenLastCalledWith("edit");
    expect(frames.mounts).toBe(1);
  });
});

it("reopens a closed task's HTML tile and starts a fresh comment without asking to discard its old draft", async () => {
  const previousCanvas = useEpicCanvasStore.getState();
  const previousHistory = useTabRecoveryHistory.getState();
  onTestFinished(() => {
    resetTabsStoreForTest();
    useEpicCanvasStore.setState(previousCanvas, true);
    useTabRecoveryHistory.setState(previousHistory, true);
  });
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab("epic-1", "Task");
  const tile = {
    type: "html",
    id: "html-1",
    instanceId: "html-tile",
    name: "Site",
    hostId: "host-1",
  } as const;
  canvas.openTileInTab(tabId, tile);
  seedActiveEpicTabInTabsStore(tabId);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const renderTile = (instanceId: string, marker: number) => {
    const pick = guestPicker(
      canvasElement({ tid: `element-${marker}`, marker }),
    );
    const view = render(commentTile(vi.fn(), instanceId, tabId));
    markReady();
    fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    return { view, pick };
  };
  const first = renderTile(tile.instanceId, 1);
  await first.pick();
  typeIntoEditor(composerEditorAt(0), "draft from the closed task");
  const oldDraft = useAnchoredDraftStore.getState().byEpicId["epic-1"];
  expect(oldDraft?.content).toBeDefined();

  act(() => {
    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
    ).toBe(true);
  });
  first.view.unmount();
  const draftAfterClose = useAnchoredDraftStore.getState().byEpicId["epic-1"];
  await act(() =>
    reopenClosedTab(
      routerAdapterFor({
        state: { location: { pathname: "/" } },
        history: createMemoryHistory(),
        navigate: vi.fn(),
      }),
    ),
  );
  const restoredTile =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
      tile.instanceId
    ];
  if (!restoredTile)
    throw new Error("tab recovery did not reopen the HTML tile");
  const reopened = renderTile(restoredTile.instanceId, 2);
  expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
  await reopened.pick();

  expect(confirm).not.toHaveBeenCalled();
  expect(draftAfterClose).toBeUndefined();
  expect(composerEditorAt(0).getText()).toBe("");
  expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId).not.toBe(
    oldDraft?.draftId,
  );
});

it("restores the typed comment when the same HTML tile remounts in the open task", async () => {
  const previousCanvas = useEpicCanvasStore.getState();
  onTestFinished(() => {
    useEpicCanvasStore.setState(previousCanvas, true);
  });
  const tabId = previousCanvas.openEpicTab("epic-1", "Task");
  const pick = guestPicker(canvasElement({ tid: "heading", marker: 1 }));
  const tile = () => commentTile(vi.fn(), DRAFT_TILE, tabId);
  const first = render(tile());
  markReady();
  fireEvent.click(screen.getByRole("button", { name: "Comments" }));
  await pick();
  typeIntoEditor(composerEditorAt(0), "keep this HTML comment");

  first.unmount();
  expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
  render(tile());

  expect(screen.getByRole("dialog", { name: "New comment" })).toBeTruthy();
  expect(composerEditorAt(0).getText()).toBe("keep this HTML comment");
});

describe("expanding does not become a way around a gate", () => {
  it("keeps comments unavailable on an older version, whose toggle stays disabled and starts nothing", () => {
    const bridge = realBridge();
    frames.bridge = bridge;
    const setMode = vi.spyOn(bridge, "setMode");
    render(
      <Providers>
        <HtmlArtifactFrame
          source={sourceNamed("html-1")}
          title="Site"
          toolbarControls={
            <>
              <PickerControl initiallyOn={V2} />
              <FrameCommentsUnavailable reason="Comments are on the latest version" />
            </>
          }
        />
      </Providers>,
    );
    const inline = screen.getByRole("button", { name: "Comments" });
    expect(inline.hasAttribute("disabled")).toBe(true);

    const dialog = expand();
    const toggle = within(dialog).getByRole("button", { name: "Comments" });

    expect(toggle.hasAttribute("disabled")).toBe(true);
    fireEvent.click(toggle);
    expect(setMode).not.toHaveBeenCalledWith("edit");
    expect(overlays()).toBe(0);
    expect(
      within(dialog).getByRole("button", {
        name: "HTML version history: v2 of 3",
      }),
    ).toBeTruthy();
  });
});

describe("one expansion at a time", () => {
  it("raises one artifact at a time, and expanding a second moves the raise", () => {
    render(
      <Providers>
        <HtmlArtifactFrame
          source={sourceNamed("html-a")}
          title="First"
          toolbarControls={null}
        />
        <HtmlArtifactFrame
          source={sourceNamed("html-b")}
          title="Second"
          toolbarControls={null}
        />
      </Providers>,
    );
    const [firstExpand, secondExpand] = screen.getAllByRole("button", {
      name: "Expand",
    });
    fireEvent.click(firstExpand);
    expect(screen.getByRole("dialog", { name: "First" })).toBeTruthy();

    // A reader cannot reach this press in a browser - the document behind a
    // modal surface is inert - so what it exercises is the window's one claim:
    // it moves to the second artifact in this press and is never held twice.
    fireEvent.click(secondExpand);

    const raised = screen.getByRole("dialog", { name: "Second" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    // The first is a tile again: its toggle is back, outside the raised
    // surface, and the raised one's toggle is gone, so this query is unique.
    expect(
      raised.contains(screen.getByRole("button", { name: "Expand" })),
    ).toBe(false);
  });
});

function startDraft(): void {
  render(commentTile(vi.fn(), DRAFT_TILE, "tab-1"));
}

function openDraft(): void {
  act(() =>
    useAnchoredDraftStore.getState().setDraft("epic-1", {
      draftId: "draft-1",
      tileId: DRAFT_TILE,
      artifactId: "html-1",
      artifactType: "html",
      anchor: { kind: "artifact" },
      quotedText: "",
      rect: { x: 10, y: 10, width: 100, height: 20 },
      selection: null,
      retargeted: false,
    }),
  );
}

describe("the comment draft of an expanded html artifact", () => {
  it("is raised inside the expanded surface, where it can be reached", () => {
    startDraft();
    const dialog = expand();

    openDraft();

    // A draft portalled onto the pane or the body would sit behind the modal.
    const draft = screen.getByRole("dialog", { name: "New comment" });
    expect(dialog.contains(draft)).toBe(true);
  });

  describe("keeps what the reader typed", () => {
    it("when something outside the surface lowers it", () => {
      const confirm = vi.spyOn(window, "confirm");
      startDraft();
      const dialog = expand();
      openDraft();
      const editor = composerEditorAt(0);
      const root = editor.view.dom;
      typeIntoEditor(editor, "unsent words");

      // Not a Close click: something else needs the reader.
      let release = (): void => undefined;
      act(() => {
        release = holdFullscreenBlocker();
      });

      expect(screen.queryByRole("dialog", { name: "Site" })).toBeNull();
      expect(dialog.isConnected).toBe(true);
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId).toBe(
        "draft-1",
      );
      expect(composerEditorAt(0)).toBe(editor);
      expect(composerEditorAt(0).view.dom).toBe(root);
      expect(composerEditorAt(0).getText()).toBe("unsent words");
      expect(confirm).not.toHaveBeenCalled();
      release();
    });

    it("when the keyboard raises the surface", async () => {
      const user = userEvent.setup();
      const confirm = vi.spyOn(window, "confirm");
      startDraft();
      openDraft();
      const editor = composerEditorAt(0);
      const root = editor.view.dom;
      typeIntoEditor(editor, "unsent words");

      screen.getByRole("button", { name: "Expand" }).focus();
      await user.keyboard("{Enter}");

      const dialog = screen.getByRole("dialog", { name: "Site" });
      expect(
        dialog.contains(screen.getByRole("dialog", { name: "New comment" })),
      ).toBe(true);
      expect(composerEditorAt(0)).toBe(editor);
      expect(composerEditorAt(0).view.dom).toBe(root);
      expect(composerEditorAt(0).getText()).toBe("unsent words");
      expect(confirm).not.toHaveBeenCalled();
    });
  });
  describe("when its pane loses focus", () => {
    function paneTile(focused: boolean) {
      return (
        <SurfacePresentationBoundary visible focused={focused}>
          {commentTile(vi.fn(), DRAFT_TILE, "tab-1")}
        </SurfacePresentationBoundary>
      );
    }

    it("conceals the raised draft and blurs its editor, keeping what was typed, and gives it back with the pane", () => {
      const view = render(paneTile(true));
      expand();
      openDraft();
      const editor = composerEditorAt(0);
      const root = editor.view.dom;
      // jsdom does not treat a contenteditable as focusable, which a browser
      // does; give it the tab stop a browser gives it so focus can be held.
      root.tabIndex = 0;
      act(() => {
        root.focus();
      });
      typeIntoEditor(editor, "unsent words");
      // A mention raised from the composer lands in the same host, so it is
      // concealed with the draft rather than left over the pane.
      typeIntoEditor(editor, " @");
      // Concealed, so out of the accessibility tree the role queries read.
      const draft = screen.getByRole("dialog", {
        name: "New comment",
        hidden: true,
      });
      const mention = screen.getByRole("listbox", { hidden: true });
      expect(root.contains(document.activeElement)).toBe(true);
      // What conceals them is whatever sits ABOVE them, so each is asked for
      // its own ancestry: a concealed host with the draft elsewhere proves
      // nothing.
      for (const node of [draft, mention]) {
        expect(
          node.closest('[data-slot="artifact-comment-host"]'),
        ).not.toBeNull();
        expect(node.closest("[inert]")).toBeNull();
        expect(node.closest('[aria-hidden="true"]')).toBeNull();
      }

      view.rerender(paneTile(false));

      expect(root.contains(document.activeElement)).toBe(false);
      for (const node of [draft, mention]) {
        expect(node.closest("[inert]")).not.toBeNull();
        expect(node.closest('[aria-hidden="true"]')).not.toBeNull();
        expect(node.closest(".invisible.pointer-events-none")).not.toBeNull();
      }
      expect(composerEditorAt(0)).toBe(editor);
      expect(composerEditorAt(0).getText()).toBe("unsent words @");

      view.rerender(paneTile(true));

      for (const node of [draft, mention]) {
        expect(node.closest("[inert]")).toBeNull();
        expect(node.closest('[aria-hidden="true"]')).toBeNull();
        expect(node.closest(".invisible")).toBeNull();
      }
      expect(composerEditorAt(0)).toBe(editor);
      expect(composerEditorAt(0).view.dom).toBe(root);
      expect(composerEditorAt(0).getText()).toBe("unsent words @");
    });
  });
});

describe("Escape in a pane that holds two cards", () => {
  function card(title: string, commentCardId: string): ReactNode {
    return (
      <HtmlArtifactCommentSurface
        draftOwner={DRAFT_TILE}
        commentCardId={commentCardId}
        epicId="epic-1"
        artifactId="html-a"
        artifactTitle={title}
        hostId="host-1"
        viewTabId="tab-1"
        source={sourceNamed("html-a")}
        caption={null}
        height={null}
        className="h-full w-full"
        onSize={() => undefined}
        onStatus={() => undefined}
        toolbarControls={null}
        menuItems={undefined}
        raiseToComment
        commentable
      />
    );
  }

  function pane(withSecond: boolean): ReactNode {
    return (
      <Providers>
        <SurfacePresentationBoundary visible focused>
          {card("First", "call-a")}
          {withSecond ? card("Second", "call-b") : null}
        </SurfacePresentationBoundary>
      </Providers>
    );
  }

  it("goes to a later raised card's dirty draft, asking to discard it, though an earlier card shows the same artifact in the same chat tile", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const pick = guestPicker(canvasElement({ tid: "second-el", marker: 2 }));
    render(pane(true));
    const [, secondExpand] = screen.getAllByRole("button", { name: "Expand" });
    fireEvent.click(secondExpand);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Second" })).getByRole(
        "button",
        { name: "Comments" },
      ),
    );
    markReady();
    await pick();
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject({
      tileId: DRAFT_TILE,
      commentCardId: "call-b",
    });
    const drafts = screen.getAllByRole("dialog", {
      name: "New comment",
      hidden: true,
    });
    expect(drafts).toHaveLength(1);
    expect(
      screen.getByRole("dialog", { name: "Second" }).contains(drafts[0]),
    ).toBe(true);
    typeIntoEditor(composerEditorAt(0), "unsent words");
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
      bubbles: true,
    });

    act(() => {
      window.dispatchEvent(escape);
    });

    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("goes to a lone raised card's dirty draft, asking to discard it", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(pane(false));
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    act(() =>
      useAnchoredDraftStore.getState().setDraft("epic-1", {
        draftId: "draft-a",
        tileId: DRAFT_TILE,
        commentCardId: "call-a",
        artifactId: "html-a",
        artifactType: "html",
        anchor: { kind: "artifact" },
        quotedText: "",
        rect: { x: 10, y: 10, width: 100, height: 20 },
        selection: null,
        retargeted: false,
      }),
    );
    typeIntoEditor(composerEditorAt(0), "unsent words");

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          cancelable: true,
          bubbles: true,
        }),
      );
    });

    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("the comment draft of a card that comments only while raised", () => {
  const onApprove = vi.fn<() => void>();

  function PinnedRows() {
    return (
      <output data-testid="pinned">
        {useFullscreenPinnedRowKeys().join()}
      </output>
    );
  }

  function transcriptCard() {
    return (
      <Providers>
        <SurfacePresentationBoundary visible focused>
          <div data-message-id="m-1" data-row-key="row-1">
            <HtmlArtifactCommentSurface
              draftOwner={DRAFT_TILE}
              epicId="epic-1"
              artifactId="html-1"
              artifactTitle="Site"
              hostId="host-1"
              viewTabId="tab-1"
              source={sourceNamed("html-1")}
              caption={null}
              height={null}
              className="h-full w-full"
              onSize={() => undefined}
              onStatus={() => undefined}
              toolbarControls={null}
              menuItems={undefined}
              raiseToComment
              commentable
            />
          </div>
          <button type="button" onClick={onApprove}>
            Approve
          </button>
          <PinnedRows />
        </SurfacePresentationBoundary>
      </Providers>
    );
  }

  function draftHost(): HTMLElement {
    const host = document.querySelector<HTMLElement>(
      '[data-slot="artifact-comment-host"]',
    );
    if (host === null) throw new Error("no comment host");
    return host;
  }

  it("stays mounted with its text, concealed and out of the way, when a blocker lowers the card, and returns when the card is raised again", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onApprove.mockClear();
    render(transcriptCard());
    fireEvent.click(within(expand()).getByRole("button", { name: "Comments" }));
    openDraft();
    const editor = composerEditorAt(0);
    typeIntoEditor(editor, "unsent words");
    const host = draftHost();

    let release = (): void => undefined;
    act(() => {
      release = holdFullscreenBlocker();
    });
    onTestFinished(release);

    expect(screen.queryByRole("dialog", { name: "Site" })).toBeNull();
    expect(composerEditorAt(0)).toBe(editor);
    expect(composerEditorAt(0).getText()).toBe("unsent words");
    expect(host.closest("[inert]")).not.toBeNull();
    expect(host.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByTestId("pinned").textContent).toBe("row-1");
    const approve = screen.getByRole("button", { name: "Approve" });
    fireEvent.pointerDown(approve);
    fireEvent.click(approve);
    expect(confirm).not.toHaveBeenCalled();
    expect(onApprove).toHaveBeenCalledTimes(1);

    act(() => release());
    const raised = expand();

    expect(
      within(raised).getByRole("dialog", { name: "New comment" }),
    ).toBeTruthy();
    expect(host.closest("[inert]")).toBeNull();
    expect(host.closest('[aria-hidden="true"]')).toBeNull();
    expect(composerEditorAt(0)).toBe(editor);
    expect(composerEditorAt(0).getText()).toBe("unsent words");
  });

  it("keeps the draft inside the raised dialog rather than escaping to a tile dock or bar slot on mobile", () => {
    const realMatchMedia = window.matchMedia.bind(window);
    const matchMedia = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query): MediaQueryList =>
        Object.defineProperty(realMatchMedia(query), "matches", {
          configurable: true,
          value: query === "(width < 768px)",
        }),
      );
    onTestFinished(() => matchMedia.mockRestore());

    const barSlot = document.createElement("div");
    const dock = document.createElement("div");
    document.body.append(barSlot, dock);
    onTestFinished(() => {
      barSlot.remove();
      dock.remove();
    });

    render(
      <Providers>
        <SurfacePresentationBoundary visible focused>
          <TileBarSlotContext value={barSlot}>
            <TileDockContext value={dock}>
              <div data-message-id="m-1" data-row-key="row-1">
                <HtmlArtifactCommentSurface
                  draftOwner={DRAFT_TILE}
                  epicId="epic-1"
                  artifactId="html-1"
                  artifactTitle="Site"
                  hostId="host-1"
                  viewTabId="tab-1"
                  source={sourceNamed("html-1")}
                  caption={null}
                  height={240}
                  className="h-full w-full"
                  onSize={() => undefined}
                  onStatus={() => undefined}
                  toolbarControls={null}
                  menuItems={undefined}
                  raiseToComment
                  commentable
                />
              </div>
            </TileDockContext>
          </TileBarSlotContext>
        </SurfacePresentationBoundary>
      </Providers>,
    );

    const raised = expand();
    expect(barSlot.childElementCount).toBe(0);
    fireEvent.click(within(raised).getByRole("button", { name: "Comments" }));
    openDraft();
    const editor = composerEditorAt(0);
    typeIntoEditor(editor, "mobile unsent");

    expect(
      within(raised).getByRole("dialog", { name: "New comment" }),
    ).toBeTruthy();
    expect(dock.childElementCount).toBe(0);
    expect(barSlot.childElementCount).toBe(0);

    let release = (): void => undefined;
    act(() => {
      release = holdFullscreenBlocker();
    });
    onTestFinished(release);

    expect(screen.queryByRole("dialog", { name: "Site" })).toBeNull();
    expect(dock.childElementCount).toBe(0);
    expect(composerEditorAt(0)).toBe(editor);
    expect(composerEditorAt(0).getText()).toBe("mobile unsent");

    act(() => release());
    const raisedAgain = expand();
    expect(
      within(raisedAgain).getByRole("dialog", { name: "New comment" }),
    ).toBeTruthy();
    expect(dock.childElementCount).toBe(0);
    expect(composerEditorAt(0)).toBe(editor);
    expect(composerEditorAt(0).getText()).toBe("mobile unsent");
  });
});

describe("a first comment whose stamp moves the artifact past the page on show", () => {
  const STAMPED_TID = "t-stamped";

  function raisedCard(commentable: boolean) {
    return (
      <Providers>
        <HtmlArtifactCommentSurface
          draftOwner={DRAFT_TILE}
          epicId="epic-1"
          artifactId="html-1"
          artifactTitle="Site"
          hostId="host-1"
          viewTabId="tab-1"
          source={sourceNamed("html-1")}
          caption={null}
          height={null}
          className="h-full w-full"
          onSize={() => undefined}
          onStatus={() => undefined}
          toolbarControls={null}
          menuItems={undefined}
          raiseToComment
          commentable={commentable}
        />
      </Providers>
    );
  }

  it("keeps the draft and its text through a failed create, and posts on the stamped element when the reader retries", async () => {
    const bridge = realBridge();
    frames.bridge = bridge;
    const stampTid = vi.spyOn(bridge, "stampTid").mockResolvedValue(true);
    host.client = commentHostClient();
    recordNegotiatedHostManifest("host-1", {
      "epic.createCommentThread": { major: 1, minor: 2 },
    });
    const view = render(raisedCard(true));
    fireEvent.click(within(expand()).getByRole("button", { name: "Comments" }));
    markReady();
    act(() =>
      useAnchoredDraftStore.getState().setDraft("epic-1", {
        draftId: "draft-1",
        tileId: DRAFT_TILE,
        artifactId: "html-1",
        artifactType: "html",
        anchor: {
          kind: "element",
          artboard: "index.html",
          elementId: null,
          label: "p",
        },
        quotedText: "",
        rect: { x: 10, y: 10, width: 100, height: 20 },
        selection: {
          ...textSelection(null, { tid: null, marker: 0 }),
          artifactId: "html-1",
          boardPath: "index.html",
          servedSha256: "a".repeat(64),
        },
        retargeted: false,
      }),
    );
    typeIntoEditor(composerEditorAt(0), "unsent words");
    const created = createDeferred<{ readonly threadId: string }>();
    host.createThread.mockReturnValueOnce(created.promise);

    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await settle();
    await settleSave(0, {
      ok: true,
      tid: STAMPED_TID,
      sha256After: "b".repeat(64),
      splices: [],
    });
    await settle();
    expect(host.createThread).toHaveBeenCalledTimes(1);

    // The stamp moved the head past the page on show.
    view.rerender(raisedCard(false));
    await act(async () => {
      created.reject(new Error("host unreachable"));
      await Promise.resolve();
    });

    expect(screen.getByRole("alert").textContent).toBe("host unreachable");
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId).toBe(
      "draft-1",
    );
    expect(composerEditorAt(0).getText()).toBe("unsent words");

    host.createThread.mockResolvedValueOnce({ threadId: "thread-1" });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await settle();

    expect(host.createThread).toHaveBeenCalledTimes(2);
    expect(host.createThread.mock.calls[1][0].anchor).toMatchObject({
      kind: "element",
      elementId: STAMPED_TID,
    });
    expect(stampTid).toHaveBeenCalledTimes(1);
    expect(pendingSaves).toHaveLength(1);
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toBeUndefined();
  });
});

describe("a running call over an expanded artifact's typed draft", () => {
  afterEach(() => {
    route.mockReset();
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  });

  it("lowers the artifact on Return, asking nothing and keeping the words", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    startDraft();
    const dialog = expand();
    openDraft();
    typeIntoEditor(composerEditorAt(0), "unsent words");
    act(() => {
      useVoiceSessionStore
        .getState()
        .sessionConnecting(
          { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" },
          "CI bot",
        );
    });

    await user.click(within(dialog).getByTestId("header-call-return"));

    expect(route).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Site" })).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(composerEditorAt(0).getText()).toBe("unsent words");
  });
});

describe("a card whose draft a blocker has parked", () => {
  const FIRST_TILE = "00000000-0000-4000-8000-0000000000a1";
  const SECOND_TILE = "00000000-0000-4000-8000-0000000000b2";
  const DISCARD_QUESTION =
    "Discard this comment draft? Unsaved text will be lost.";

  function card(
    artifactId: string,
    title: string,
    draftOwner: string,
  ): ReactNode {
    return (
      <HtmlArtifactCommentSurface
        draftOwner={draftOwner}
        epicId="epic-1"
        artifactId={artifactId}
        artifactTitle={title}
        hostId="host-1"
        viewTabId="tab-1"
        source={sourceNamed(artifactId)}
        caption={null}
        height={null}
        className="h-full w-full"
        onSize={() => undefined}
        onStatus={() => undefined}
        toolbarControls={null}
        menuItems={undefined}
        raiseToComment
        commentable
      />
    );
  }

  function pane(second: ReactNode): ReactNode {
    return (
      <Providers>
        <SurfacePresentationBoundary visible focused>
          {card("html-a", "First", FIRST_TILE)}
          {second}
        </SurfacePresentationBoundary>
      </Providers>
    );
  }

  /** The first card raised with Comments on, beside `second`. */
  function raiseFirstCard(second: ReactNode): void {
    render(pane(second));
    const [firstExpand] = screen.getAllByRole("button", { name: "Expand" });
    fireEvent.click(firstExpand);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "First" })).getByRole(
        "button",
        { name: "Comments" },
      ),
    );
  }

  /**
   * The first card is raised, a draft opened on it and typed into, and a
   * blocker lowers it: the draft is parked, answering no Escape or press.
   */
  function parkFirstCardsDraft(text: string | null, second: ReactNode): void {
    raiseFirstCard(second);
    act(() =>
      useAnchoredDraftStore.getState().setDraft("epic-1", {
        draftId: "draft-a",
        tileId: FIRST_TILE,
        artifactId: "html-a",
        artifactType: "html",
        anchor: { kind: "artifact" },
        quotedText: "",
        rect: { x: 10, y: 10, width: 100, height: 20 },
        selection: null,
        retargeted: false,
      }),
    );
    if (text !== null) typeIntoEditor(composerEditorAt(0), text);
    let release = (): void => undefined;
    act(() => {
      release = holdFullscreenBlocker();
    });
    act(() => release());
  }

  function openDraftId(): string | undefined {
    return useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId;
  }

  /** A pick of an element, through the opener a card's provider calls. */
  async function pickElement(pick: {
    readonly tileId: string;
    readonly artifactId: string;
    readonly tid: string;
    readonly marker: number;
  }): Promise<void> {
    await act(async () => {
      await openFrameCommentDraft({
        epicId: "epic-1",
        tileId: pick.tileId,
        artifactType: "html",
        selection: {
          ...textSelection(null, { tid: pick.tid, marker: pick.marker }),
          artifactId: pick.artifactId,
          boardPath: "index.html",
        },
        bridge: realBridge(),
        frame: document.createElement("iframe"),
        board: { adoptedText: null, source: null },
        registry: new CanvasFrameRegistry(),
        queryClient: new QueryClient(),
        isCurrent: () => true,
      });
    });
  }

  /** The second card's pick. */
  function startSecondCardsComment(): Promise<void> {
    return pickElement({
      tileId: SECOND_TILE,
      artifactId: "html-b",
      tid: "b-el",
      marker: 1,
    });
  }

  describe("a second card starting a comment while the first card's draft is parked", () => {
    it("asks before dropping the parked draft's text, and keeps the draft and its text when the reader says no", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      parkFirstCardsDraft(
        "unsent words",
        card("html-b", "Second", SECOND_TILE),
      );
      const editor = composerEditorAt(0);

      await startSecondCardsComment();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
      expect(openDraftId()).toBe("draft-a");
      expect(composerEditorAt(0)).toBe(editor);
      expect(composerEditorAt(0).getText()).toBe("unsent words");
    });

    it("opens the second card's draft in its place when the reader agrees to discard", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      parkFirstCardsDraft(
        "unsent words",
        card("html-b", "Second", SECOND_TILE),
      );

      await startSecondCardsComment();

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        {
          tileId: SECOND_TILE,
          artifactId: "html-b",
        },
      );
    });

    it("replaces an empty parked draft without asking", async () => {
      const confirm = vi.spyOn(window, "confirm");
      parkFirstCardsDraft(null, card("html-b", "Second", SECOND_TILE));

      await startSecondCardsComment();

      expect(confirm).not.toHaveBeenCalled();
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        {
          tileId: SECOND_TILE,
          artifactId: "html-b",
        },
      );
    });
  });

  function openFirstElementDraft(text: string | null, second: ReactNode): void {
    raiseFirstCard(second);
    act(() =>
      useAnchoredDraftStore.getState().setDraft("epic-1", {
        draftId: "draft-x",
        tileId: FIRST_TILE,
        artifactId: "html-a",
        artifactType: "html",
        anchor: {
          kind: "element",
          artboard: "index.html",
          elementId: "x-el",
          label: "p",
        },
        quotedText: "",
        rect: { x: 10, y: 10, width: 100, height: 20 },
        selection: {
          ...textSelection(null, { tid: "x-el", marker: 1 }),
          artifactId: "html-a",
          boardPath: "index.html",
        },
        retargeted: false,
      }),
    );
    if (text !== null) typeIntoEditor(composerEditorAt(0), text);
  }

  describe("a press and a pick in a frame over a dirty draft", () => {
    function frameElement(): HTMLIFrameElement {
      const frame = document.querySelector("iframe");
      if (frame === null) throw new Error("no frame element");
      return frame;
    }

    async function raiseWithDraft(
      text: string | null,
      hit: CanvasElement | null,
    ) {
      const pick = guestPicker(hit);
      openFirstElementDraft(text, null);
      markReady();
      await settle();
      return pick;
    }

    /** The press as the relay delivers it: focus moved into the frame. */
    function pressInFrame(): void {
      const frame = frameElement();
      act(() => {
        frame.focus();
        window.dispatchEvent(new Event("blur"));
      });
    }

    it("marks the frame as a comment opener while comments are on, so its press asks nothing and its pick asks once, each pick again", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const pick = await raiseWithDraft(
        "unsent words",
        canvasElement({ tid: "y-el", marker: 2 }),
      );
      expect(frameElement().hasAttribute(COMMENT_OPENER_ATTRIBUTE)).toBe(true);

      pressInFrame();

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraftId()).toBe("draft-x");

      await pick();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
      expect(openDraftId()).toBe("draft-x");
      expect(composerEditorAt(0).getText()).toBe("unsent words");

      // The frame still has focus: this pick reaches the parent as no press.
      await pick();

      expect(confirm).toHaveBeenCalledTimes(2);
      expect(openDraftId()).toBe("draft-x");
      expect(composerEditorAt(0).getText()).toBe("unsent words");
    });

    it("leaves the draft and its text open when the press's pick resolves to nothing", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const pick = await raiseWithDraft("unsent words", null);

      pressInFrame();
      await pick();

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraftId()).toBe("draft-x");
      expect(composerEditorAt(0).getText()).toBe("unsent words");
    });

    it("leaves even an empty draft open when the press's pick resolves to nothing", async () => {
      const confirm = vi.spyOn(window, "confirm");
      const pick = await raiseWithDraft(null, null);

      pressInFrame();
      await pick();

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraftId()).toBe("draft-x");
    });

    it("still asks about a press on the frame when only the guest's own document carries the mark", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      render(pane(null));
      fireEvent.click(screen.getByRole("button", { name: "Expand" }));
      const frame = frameElement();
      frame.contentDocument?.body.setAttribute(COMMENT_OPENER_ATTRIBUTE, "");
      // Comments are off, so the frame element itself is not marked.
      expect(frame.hasAttribute(COMMENT_OPENER_ATTRIBUTE)).toBe(false);
      act(() =>
        useAnchoredDraftStore.getState().setDraft("epic-1", {
          draftId: "draft-x",
          tileId: FIRST_TILE,
          artifactId: "html-a",
          artifactType: "html",
          anchor: { kind: "artifact" },
          quotedText: "",
          rect: { x: 10, y: 10, width: 100, height: 20 },
          selection: null,
          retargeted: false,
        }),
      );
      typeIntoEditor(composerEditorAt(0), "unsent words");

      pressInFrame();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
    });
  });

  describe("the Comment action of another view over a dirty draft", () => {
    function mountActionOverDirtyDraft(): Element {
      const bridge = realBridge();
      vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
      const registry = new CanvasFrameRegistry();
      const servedSha256 = "a".repeat(64);
      registry.update("index.html", {
        bridge,
        frame: document.createElement("iframe"),
        sha256: servedSha256,
        source: null,
      });
      const selection = {
        ...textSelection(null, { tid: "y-el", marker: 2 }),
        artifactId: "html-b",
        boardPath: "index.html",
        servedSha256,
      };
      useCanvasSelectionStore.getState().select(selection);
      openFirstElementDraft(
        "unsent words",
        <CanvasCommentAction
          scope={{
            epicId: "epic-1",
            artifactId: "html-b",
            artifactTitle: "Second",
            artifactType: "html",
            hostId: "host-1",
            viewTabId: "tab-1",
          }}
          tileId={SECOND_TILE}
          selection={selection}
          registry={registry}
        />,
      );
      // The draft box has a Comment button of its own; the action is the toolbar's.
      const action = document.querySelector("button[data-toolbar-action]");
      if (action === null) throw new Error("no Comment action");
      return action;
    }

    it("asks nothing at the press and once at the click that opens the comment", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const action = mountActionOverDirtyDraft();

      fireEvent.pointerDown(action, { button: 0 });

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraftId()).toBe("draft-x");

      fireEvent.click(action);
      await settle();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
      expect(openDraftId()).toBe("draft-x");
      expect(composerEditorAt(0).getText()).toBe("unsent words");
    });

    it.each([
      ["Enter", "{Enter}"],
      ["Space", " "],
    ])(
      "asks once when %s activates the focused action, and keeps the draft when the reader says no",
      async (_name, keys) => {
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
        const user = userEvent.setup();
        const action = mountActionOverDirtyDraft();
        if (!(action instanceof HTMLElement))
          throw new Error("the Comment action is not an element");

        action.focus();
        await user.keyboard(keys);
        await settle();

        expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
        expect(openDraftId()).toBe("draft-x");
        expect(composerEditorAt(0).getText()).toBe("unsent words");
      },
    );
  });

  describe("a pick in a card whose own draft holds typed text", () => {
    const otherElement = {
      tileId: FIRST_TILE,
      artifactId: "html-a",
      tid: "y-el",
      marker: 2,
    };

    it("asks before another element's pick replaces the draft, and keeps the draft and its text when the reader says no", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      openFirstElementDraft("unsent words", null);
      const editor = composerEditorAt(0);

      await pickElement(otherElement);

      expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
      expect(openDraftId()).toBe("draft-x");
      expect(composerEditorAt(0)).toBe(editor);
      expect(composerEditorAt(0).getText()).toBe("unsent words");
    });

    it("opens the other element's draft, with a new id, when the reader agrees to discard", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      openFirstElementDraft("unsent words", null);

      await pickElement(otherElement);

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        {
          tileId: FIRST_TILE,
          anchor: { elementId: "y-el" },
        },
      );
      expect(openDraftId()).not.toBe("draft-x");
    });

    it("keeps the draft, without asking, when the same element is picked again", async () => {
      const confirm = vi.spyOn(window, "confirm");
      openFirstElementDraft("unsent words", null);

      await pickElement({ ...otherElement, tid: "x-el", marker: 1 });

      expect(confirm).not.toHaveBeenCalled();
      expect(openDraftId()).toBe("draft-x");
    });
  });

  describe("a canvas pane pin while a card's draft is parked", () => {
    const pin: { events: CanvasFrameEvents | null } = { events: null };

    function PinHost() {
      const events = useContext(CanvasFrameEventsContext);
      useEffect(() => {
        pin.events = events;
      }, [events]);
      return events?.renderCommentDraft?.() ?? null;
    }

    function paneCommentHandler(): CanvasFrameEvents["onPaneComment"] {
      return pin.events?.onPaneComment;
    }

    function canvasProvider(): ReactNode {
      return (
        <CanvasSelectionProvider
          draftOwner={SECOND_TILE}
          epicId="epic-1"
          artifactId="canvas-1"
          artifactTitle="Board"
          artifactType="canvas"
          hostId="host-1"
          viewTabId="tab-1"
        >
          <PinHost />
        </CanvasSelectionProvider>
      );
    }

    function pinOnCanvas(): void {
      const onPaneComment = paneCommentHandler();
      if (onPaneComment === undefined)
        throw new Error("no pane comment handler");
      act(() =>
        onPaneComment({
          screen: { x: 300, y: 200 },
          canvas: { x: 40, y: -12 },
          page: "flow",
          on: null,
        }),
      );
    }

    function parkCardDraftAndPin(): void {
      pin.events = null;
      parkFirstCardsDraft("unsent words", canvasProvider());
      pinOnCanvas();
    }

    it("keeps the parked card draft and its text, opening no pin, when the reader declines to discard it", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

      parkCardDraftAndPin();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        {
          draftId: "draft-a",
          anchor: { kind: "artifact" },
        },
      );
      expect(composerEditorAt(0).getText()).toBe("unsent words");
    });

    it("pins the comment in its place when the reader agrees to discard the parked draft", () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);

      parkCardDraftAndPin();

      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        {
          tileId: SECOND_TILE,
          artifactId: "canvas-1",
          anchor: { kind: "canvas-point", page: "flow", x: 40, y: -12 },
        },
      );
    });

    it("leaves another view's draft alone while it is posting, even when the reader would discard it", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      host.client = commentHostClient();
      recordNegotiatedHostManifest("host-1", {
        "epic.createCommentThread": { major: 1, minor: 3 },
      });
      const bridge = realBridge();
      frames.bridge = bridge;
      const stamped = createDeferred<boolean>();
      const stampTid = vi
        .spyOn(bridge, "stampTid")
        .mockReturnValue(stamped.promise);
      pin.events = null;
      raiseFirstCard(canvasProvider());
      markReady();
      act(() =>
        useAnchoredDraftStore.getState().setDraft("epic-1", {
          draftId: "draft-a",
          tileId: FIRST_TILE,
          artifactId: "html-a",
          artifactType: "html",
          anchor: {
            kind: "element",
            artboard: "index.html",
            elementId: null,
            label: "p",
          },
          quotedText: "",
          rect: { x: 10, y: 10, width: 100, height: 20 },
          selection: {
            ...textSelection(null, { tid: null, marker: 0 }),
            artifactId: "html-a",
            boardPath: "index.html",
            servedSha256: "a".repeat(64),
          },
          retargeted: false,
        }),
      );
      typeIntoEditor(composerEditorAt(0), "unsent words");
      fireEvent.click(screen.getByRole("button", { name: "Comment" }));
      await settle();
      await settleSave(0, {
        ok: true,
        tid: "t-stamped",
        sha256After: "b".repeat(64),
        splices: [],
      });
      await settle();
      // The id is being adopted: no request is in flight, the draft is posting.
      expect(stampTid).toHaveBeenCalledTimes(1);
      expect(host.createThread).not.toHaveBeenCalled();
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        { draftId: "draft-a", submitting: true },
      );

      pinOnCanvas();

      expect(confirm).not.toHaveBeenCalled();
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        { draftId: "draft-a", submitting: true },
      );

      host.createThread.mockResolvedValueOnce({ threadId: "thread-1" });
      stamped.resolve(true);
      await settle();

      expect(host.createThread).toHaveBeenCalledTimes(1);
      expect(
        useAnchoredDraftStore.getState().byEpicId["epic-1"],
      ).toBeUndefined();
      pinOnCanvas();
      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        { artifactId: "canvas-1", anchor: { kind: "canvas-point" } },
      );
    });

    it("opens nothing new when a view pins again while its own pin is posting", async () => {
      host.client = commentHostClient();
      recordNegotiatedHostManifest("host-1", {
        "epic.createCommentThread": { major: 1, minor: 3 },
      });
      pin.events = null;
      render(
        <Providers>
          <SurfacePresentationBoundary visible focused>
            {canvasProvider()}
          </SurfacePresentationBoundary>
        </Providers>,
      );
      pinOnCanvas();
      const first = useAnchoredDraftStore.getState().byEpicId["epic-1"];
      if (first === undefined) throw new Error("the first pin opened no draft");
      typeIntoEditor(composerEditorAt(0), "pinned words");
      const created = createDeferred<{ readonly threadId: string }>();
      host.createThread.mockReturnValueOnce(created.promise);
      fireEvent.click(screen.getByRole("button", { name: "Comment" }));
      await settle();
      expect(host.createThread).toHaveBeenCalledTimes(1);

      const pinAgain = paneCommentHandler();
      if (pinAgain === undefined) throw new Error("no pane comment handler");
      act(() => {
        pinAgain({
          screen: { x: 10, y: 20 },
          canvas: { x: 5, y: 6 },
          page: "other",
          on: null,
        });
      });

      expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toMatchObject(
        { draftId: first.draftId, anchor: { kind: "canvas-point", x: 40 } },
      );
      created.resolve({ threadId: "thread-1" });
      await settle();
    });
  });
});
