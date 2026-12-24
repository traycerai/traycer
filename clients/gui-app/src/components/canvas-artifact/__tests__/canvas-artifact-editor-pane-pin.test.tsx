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
import { useContext, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createStore } from "zustand/vanilla";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import { ARTIFACT_ID, storeFromFixture } from "./canvas-fixtures";

import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { createKeyedLostAnswerHost } from "@/lib/host/test-support/keyed-lost-answer-host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";

const artifact = {
  id: ARTIFACT_ID,
  kind: "canvas",
  title: "Canvas",
  folderName: "canvas",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: true,
} as const;
const projections = {
  available: true,
  layout: null as RecordsCanvasLayoutStore | null,
};
vi.mock("@/lib/epic-selectors", async (original) => ({
  ...(await original<typeof import("@/lib/epic-selectors")>()),
  useArtifactById: () => (projections.available ? artifact : null),
}));
vi.mock("../use-canvas-layout", async (original) => ({
  ...(await original<typeof import("../use-canvas-layout")>()),
  useRecordsCanvasLayout: () =>
    projections.layout === null
      ? null
      : { store: projections.layout, failure: null },
}));
vi.mock("@/providers/use-runner-host", async (original) => ({
  ...(await original<typeof import("@/providers/use-runner-host")>()),
  useRunnerHostOrNull: () => ({ menu: { platform: "linux" } }),
}));
vi.mock("@/hooks/epic/use-epic-html-artifact-version", () => ({
  useEpicHtmlArtifactVersion: () => ({ selectedVersion: null }),
  projectedHtmlArtifactSelection: () => null,
}));
vi.mock("@/hooks/epic/use-epic-file-artifact-version", () => ({
  useEpicFileArtifactVersion: () => ({ object: null }),
}));

// The real React Flow runs: the pane press is the thing under test. Only what
// jsdom lacks is stood in for, and the sandboxed board frames render as plain
// elements.

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
vi.mock("@/providers/use-open-epic-handle", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/providers/use-open-epic-handle")
  >()),
  useOpenEpicHandle: () => ({
    store: createStore(() => ({
      chats: {},
      artifacts: { byId: { [ARTIFACT_ID]: artifact }, allIds: [ARTIFACT_ID] },
    })),
  }),
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));

class StubResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const DISCARD_QUESTION =
  "Discard this comment draft? Unsaved text will be lost.";

function emptyCanvas() {
  return storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {},
    notes: {},
    order: [],
  });
}

function EditorInProvider() {
  const events = useContext(CanvasFrameEventsContext);
  const [layout] = useState(() => projections.layout ?? emptyCanvas());
  // The editor renders the provider's draft box itself.
  return (
    <CanvasArtifactEditor
      artifactId={ARTIFACT_ID}
      store={layout}
      user={{ name: "Ada", color: "#112233" }}
      sourceForBoard={() => null}
      boardFiles={null}
      frameEvents={events}
      liveSlotBudget={0}
      boardByteLengths={null}
    />
  );
}

function tree(draftOwner: string): ReactNode {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <SurfacePresentationBoundary visible focused>
          <CanvasSelectionProvider
            draftOwner={draftOwner}
            epicId="epic-1"
            artifactId={ARTIFACT_ID}
            artifactTitle="Canvas"
            artifactType="canvas"
            hostId="host-1"
            viewTabId="tab-1"
          >
            <EditorInProvider />
          </CanvasSelectionProvider>
        </SurfacePresentationBoundary>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  recordNegotiatedHostManifest("host-1", {
    "epic.createCommentThread": { major: 1, minor: 3 },
  });
});

afterEach(() => {
  cleanup();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  projections.available = true;
  projections.layout = null;
});

function pane(): HTMLElement {
  const found = document.querySelector<HTMLElement>(".react-flow__pane");
  if (found === null) throw new Error("no canvas pane");
  return found;
}

function openDirtyPin(): string {
  render(tree("canvas-tile"));
  fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
  fireEvent.click(pane());
  typeIntoEditor(composerEditorAt(0), "pinned words");
  const draftId = useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId;
  if (draftId === undefined) throw new Error("the pane click opened no pin");
  return draftId;
}

describe("a press on the canvas pane while comments are on and a draft holds text", () => {
  it("asks nothing at the press and once at the click that pins", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const first = openDirtyPin();

    fireEvent.pointerDown(pane(), { button: 0 });
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.click(pane());

    expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_QUESTION);
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId).toBe(
      first,
    );
    expect(composerEditorAt(0).getText()).toBe("pinned words");
  });

  it("leaves the draft and its text open when the press is a drag that pins nothing", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const first = openDirtyPin();

    fireEvent.pointerDown(pane(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(pane(), { clientX: 300, clientY: 200 });
    fireEvent.pointerUp(pane(), { clientX: 300, clientY: 200 });

    expect(confirm).not.toHaveBeenCalled();
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.draftId).toBe(
      first,
    );
    expect(composerEditorAt(0).getText()).toBe("pinned words");
  });
});

describe("a click on an item drawn on the canvas", () => {
  // One of each kind, with the words its comment thread quotes it by.
  const DRAWN: readonly (readonly [CanvasNote, string])[] = [
    [{ type: "sticky", text: " Start\nhere " }, 'note "Start here"'],
    [{ type: "title", text: "Checkout" }, 'text "Checkout"'],
    [{ type: "rect" }, "rectangle"],
    [{ type: "oval" }, "oval"],
    [{ type: "line" }, "line"],
    [{ type: "arrow" }, "arrow"],
    [{ type: "pen" }, "pen stroke"],
    [{ type: "image" }, "image"],
    [{ type: "sticky", text: "  " }, "note"],
    [{ type: "sticky", text: "x".repeat(81) }, `note "${"x".repeat(80)}"`],
  ];

  function renderDrawnItems(): void {
    const layout = emptyCanvas();
    DRAWN.forEach(([note], index) => layout.addNote(`drawn-${index}`, note));
    projections.layout = layout;
    render(tree("canvas-tile"));
  }

  function drawnItem(index: number): HTMLElement {
    const found = document.querySelector<HTMLElement>(
      `.react-flow__node[data-id="note:drawn-${index}"]`,
    );
    if (found === null) throw new Error(`no drawn item ${index}`);
    return found;
  }

  it("pins a comment that quotes the item while comments are on", () => {
    renderDrawnItems();
    fireEvent.click(screen.getByRole("button", { name: /Comment/ }));

    const pinned = DRAWN.map((_item, index) => {
      fireEvent.click(drawnItem(index));
      const draft = useAnchoredDraftStore.getState().byEpicId["epic-1"];
      return { anchor: draft?.anchor, quotedText: draft?.quotedText };
    });

    expect(pinned).toMatchObject(
      DRAWN.map(([, quote]) => ({
        anchor: { kind: "canvas-point", page: "page-1", label: quote },
        quotedText: quote,
      })),
    );
  });

  it("pins nothing while comments are off", () => {
    renderDrawnItems();

    fireEvent.click(drawnItem(0));

    // The click did reach the item: it is selected.
    expect(drawnItem(0).classList).toContain("selected");
    expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toBeUndefined();
  });
});

describe("an unanswered Canvas pin after the tile remounts", () => {
  it.each([
    { missing: "layout", submission: "unchanged" },
    { missing: "projection", submission: "unchanged" },
    { missing: "layout", submission: "edited" },
  ] as const)(
    "restores the draft when its $missing returns and sends the $submission submission",
    async ({ missing, submission }) => {
      const layout = emptyCanvas();
      projections.layout = layout;
      projections.available = true;
      let threads = 0;
      const host = createKeyedLostAnswerHost("pool", (keyed) => ({
        "epic.listCollaborators": () => ({
          collaborators: [],
          collaboratorsAvailable: true,
        }),
        "epic.createCommentThread": keyed("epic.createCommentThread", () => ({
          threadId: `thread-${++threads}`,
          commentId: "comment-1",
        })),
      }));
      onTestFinished(() => host.dispose());
      mountTestSelectionAuthority({
        hosts: [],
        readyComputers: [],
        pool: "ready",
      });
      useAuthStore.getState().setSignedIn(
        {
          userId: "viewer",
          userName: "Viewer",
          email: "viewer@example.test",
        },
        { userId: "viewer", username: "viewer" },
        [],
      );
      onTestFinished(() => useAuthStore.setState({ status: "signed-out" }));
      recordNegotiatedHostManifest(POOL_HOST_ID, {
        "epic.createCommentThread": { major: 1, minor: 3 },
      });
      host.fates.push("dropped-ambiguous");
      const client = new QueryClient();
      const tile = (instanceId: string) => (
        <QueryClientProvider client={client}>
          <TabHostContext.Provider value={POOL_HOST_ID}>
            <EpicSessionHostClientContext.Provider value={host.requester}>
              <EpicViewTabContext.Provider value="tab-1">
                <TooltipProvider>
                  <SurfacePresentationBoundary visible focused>
                    <ObjectArtifactTile
                      epicId="epic-1"
                      node={{
                        type: "canvas",
                        id: ARTIFACT_ID,
                        instanceId,
                        hostId: POOL_HOST_ID,
                        name: "Canvas",
                      }}
                    />
                  </SurfacePresentationBoundary>
                </TooltipProvider>
              </EpicViewTabContext.Provider>
            </EpicSessionHostClientContext.Provider>
          </TabHostContext.Provider>
        </QueryClientProvider>
      );
      const view = render(tile("original"));
      fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
      fireEvent.click(pane());
      typeIntoEditor(composerEditorAt(0), "pinned words");
      const submit = () =>
        within(screen.getByRole("dialog", { name: "New comment" })).getByRole(
          "button",
          { name: "Comment" },
        );
      fireEvent.click(submit());
      await waitFor(() => {
        expect(host.arrivals).toHaveLength(1);
        expect(submit().hasAttribute("disabled")).toBe(false);
      });
      if (missing === "layout") projections.layout = null;
      else projections.available = false;
      view.rerender(tile("original"));
      expect(
        screen.getByText(
          missing === "layout" ? "Opening canvas…" : "Artifact unavailable.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
      projections.layout = layout;
      projections.available = true;
      if (missing === "projection") {
        view.rerender(tile("other"));
        expect(
          screen.queryByRole("dialog", { name: "New comment" }),
        ).toBeNull();
      }
      view.rerender(tile("original"));
      expect(screen.getByRole("dialog", { name: "New comment" })).toBeTruthy();
      expect(composerEditorAt(0).getText()).toBe("pinned words");
      if (submission === "edited")
        typeIntoEditor(composerEditorAt(0), " revised");
      expect(submit().hasAttribute("disabled")).toBe(false);
      fireEvent.click(submit());
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "New comment" }),
        ).toBeNull(),
      );
      expect(
        useAnchoredDraftStore.getState().byEpicId["epic-1"],
      ).toBeUndefined();
      expect(host.arrivals).toHaveLength(2);
      const keys = host.arrivals.map((arrival) => arrival.key);
      expect(keys).not.toContain(null);
      const expectedSubmissions = submission === "edited" ? 2 : 1;
      expect(new Set(keys).size).toBe(expectedSubmissions);
      expect(threads).toBe(expectedSubmissions);
    },
  );
});

it("retires the typed Canvas draft when its task tab closes and recovery restores the tile", async () => {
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
  const node = {
    type: "canvas",
    id: ARTIFACT_ID,
    instanceId: "canvas-tile",
    name: "Canvas",
    hostId: "host-1",
  } as const;
  canvas.openTileInTab(tabId, node);
  seedActiveEpicTabInTabsStore(tabId);
  const view = render(tree(node.instanceId));
  fireEvent.click(screen.getByRole("button", { name: /Comment/ }));
  fireEvent.click(pane());
  typeIntoEditor(composerEditorAt(0), "draft from the closed tab");
  expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]?.tileId).toBe(
    node.instanceId,
  );

  act(() => {
    expect(
      tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
    ).toBe(true);
  });
  view.unmount();
  expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tabId);
  await act(() =>
    reopenClosedTab(
      routerAdapterFor({
        state: { location: { pathname: "/" } },
        history: createMemoryHistory(),
        navigate: vi.fn(),
      }),
    ),
  );
  const restored = useEpicCanvasStore.getState();
  expect(restored.openTabOrder).toContain(tabId);
  const tile =
    restored.canvasByTabId[tabId]?.tilesByInstanceId[node.instanceId];
  if (tile === undefined)
    throw new Error("recovery did not restore the Canvas tile");
  render(tree(tile.instanceId));
  expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
  expect(useAnchoredDraftStore.getState().byEpicId["epic-1"]).toBeUndefined();
});
