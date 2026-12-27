// The close controls of a pane's tab strip over a tile with a comment half
// written in it, and the comment box of a tile whose tab is not in front.
// The real TabGroupView over the real canvas and draft stores.
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

// What a tile or an empty pane shows is not the strip's business, and these,
// with a tab's rename, need a host or the command palette.
vi.mock("@/components/epic-canvas/renderers/epic-node-tile", () => ({
  EpicNodeTile: () => null,
}));
vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
// The artifacts the loaded task no longer holds; their tabs say they are gone.
const deleted = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifact: (id: string) => (deleted.has(id) ? null : { id }),
  useEpicSnapshotLoaded: () => true,
}));

const EPIC_ID = "epic-strip";
const WORDS = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "half a thought" }],
    },
  ],
};

function artifactTile(instanceId: string): EpicCanvasTileRef {
  return {
    id: `spec-${instanceId}`,
    instanceId,
    type: "spec",
    name: instanceId,
    hostId: "host-A",
  };
}

const LEFT = artifactTile("left");
const MIDDLE = artifactTile("middle");
const RIGHT = artifactTile("right");

function LivePane(props: { readonly tabId: string }) {
  const root = useEpicCanvasStore(
    (state) => state.canvasByTabId[props.tabId]?.root,
  );
  return root?.kind === "pane" ? (
    <TabGroupView epicId={EPIC_ID} tabId={props.tabId} pane={root} />
  ) : null;
}

/** A pane of three artifacts, with a comment half written in the middle one. */
function renderPane(): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  for (const tile of [LEFT, MIDDLE, RIGHT]) store.openTileInTab(tabId, tile);
  useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId: MIDDLE.instanceId,
    artifactId: MIDDLE.id,
    artifactType: "file",
    anchor: { kind: "artifact" },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: null,
    retargeted: false,
    content: WORDS,
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle.store.setState({ artifactRecordMode: WHOLE_LIST_MODE });
  onTestFinished(handle.dispose);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <PaneVisibilityContext.Provider value>
            <LivePane tabId={tabId} />
          </PaneVisibilityContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return tabId;
}

function openTiles(tabId: string): string[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  return Object.keys(canvas?.tilesByInstanceId ?? {}).toSorted();
}

const tab = (tile: EpicCanvasTileRef) =>
  screen.getByTestId(`tab-item-${tile.instanceId}`);

function chooseFromMenu(of: EpicCanvasTileRef, item: string): void {
  fireEvent.contextMenu(tab(of));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

const closeButton = (tile: EpicCanvasTileRef) =>
  fireEvent.click(
    within(tab(tile)).getByTestId(`tab-close-${tile.instanceId}`),
  );

function answerDiscardQuestion(discard: boolean) {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);
  onTestFinished(() => confirm.mockRestore());
  return confirm;
}

afterEach(() => {
  deleted.clear();
  cleanup();
  useAnchoredDraftStore.getState().clearDrafts();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("<TabGroupView /> with a comment half written in one of its tabs", () => {
  it.each([
    {
      control: "the tab's close button",
      press: () => closeButton(MIDDLE),
      left: ["left", "right"],
    },
    {
      control: "a middle press on the tab",
      press: () =>
        fireEvent(
          tab(MIDDLE),
          new MouseEvent("auxclick", { bubbles: true, button: 1 }),
        ),
      left: ["left", "right"],
    },
    {
      control: "Close Others",
      press: () => chooseFromMenu(LEFT, "Close Others"),
      left: ["left"],
    },
    {
      control: "Close to the Right",
      press: () => chooseFromMenu(LEFT, "Close to the Right"),
      left: ["left"],
    },
    {
      control: "Close All",
      press: () => chooseFromMenu(LEFT, "Close All"),
      left: [],
    },
    {
      control: "closing the pane",
      press: () =>
        fireEvent.click(screen.getByRole("button", { name: "Close group" })),
      left: [],
    },
  ])(
    "asks first, and closes nothing on Cancel: $control",
    ({ press, left }) => {
      const tabId = renderPane();
      const confirm = answerDiscardQuestion(false);

      press();

      expect(confirm).toHaveBeenCalledOnce();
      expect(openTiles(tabId)).toEqual(["left", "middle", "right"]);
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.content,
      ).toEqual(WORDS);

      confirm.mockReturnValue(true);
      press();

      expect(openTiles(tabId)).toEqual(left);
    },
  );

  it.each([
    {
      control: "another tab's close button",
      press: () => closeButton(LEFT),
      left: ["middle", "right"],
    },
    {
      control: "Close Others",
      press: () => chooseFromMenu(MIDDLE, "Close Others"),
      left: ["middle"],
    },
    {
      control: "Close to the Right",
      press: () => chooseFromMenu(MIDDLE, "Close to the Right"),
      left: ["left", "middle"],
    },
  ])("asks nothing when that tab stays open: $control", ({ press, left }) => {
    const tabId = renderPane();
    const confirm = answerDiscardQuestion(false);

    press();

    expect(confirm).not.toHaveBeenCalled();
    expect(openTiles(tabId)).toEqual(left);
  });

  it("asks before Close on a deleted artifact's body drops the words, and keeps the tab on Cancel", () => {
    deleted.add(MIDDLE.id);
    const tabId = renderPane();
    fireEvent.click(tab(MIDDLE));
    const confirm = answerDiscardQuestion(false);
    const close = () =>
      fireEvent.click(screen.getByTestId("deleted-node-close"));

    close();

    expect(confirm).toHaveBeenCalledOnce();
    expect(openTiles(tabId)).toEqual(["left", "middle", "right"]);
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.content).toEqual(
      WORDS,
    );

    confirm.mockReturnValue(true);
    close();

    expect(openTiles(tabId)).toEqual(["left", "right"]);
  });
});
