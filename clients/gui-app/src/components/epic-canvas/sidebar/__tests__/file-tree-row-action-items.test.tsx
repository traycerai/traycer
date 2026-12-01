/**
 * Pins the row menu's any-host actions:
 *
 * - Open to the Side is a file row's alone, opens it as a split beside the
 *   pane a plain open would use - even when that pane already shows files, or
 *   this very file - and is not offered where there is no side to open to.
 * - Open Terminal Here starts in the row's folder: the folder itself, or the
 *   one a file sits in.
 * - Download is offered only where the shell and this machine's host can
 *   carry one out, and names what it brings: a file, or a folder.
 * - With no host there is nothing to act on, so nothing is offered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  WORKSPACE_FILE_DND_TYPE,
  WORKSPACE_FOLDER_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { workspaceFileRefFromTreePath } from "@/components/epic-canvas/workspace-file/workspace-file-ref";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { WorkspacePathDownloadVariables } from "@/hooks/files/use-workspace-path-download-mutation";
import type {
  TileOpenIntent,
  TileOpenPlan,
} from "@/lib/canvas/tile-open/intent";
import { resolveTileOpen } from "@/lib/canvas/tile-open/resolve-tile-open";
import type { MentionAttachment } from "@/lib/composer/types";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicCanvasState,
  WorkspaceFileRef,
} from "@/stores/epics/canvas/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { TerminalLaunchTarget } from "../new-terminal-tile-ref";
import { FileTreeRowActionItems } from "../file-tree-row-action-items";

const state = vi.hoisted(() => ({
  openTile:
    vi.fn<
      (intent: TileOpenIntent, provenance: NestedFocusProvenance) => null
    >(),
  download: vi.fn<(variables: WorkspacePathDownloadVariables) => void>(),
  mintedTerminals: [] as Array<TerminalLaunchTarget & { epicId: string }>,
  mobileViewport: false,
  downloadAvailable: true,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: state.openTile }),
}));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => state.mobileViewport,
}));

vi.mock("@/hooks/files/use-workspace-path-download-mutation", () => ({
  useWorkspacePathDownloadAvailability: () => state.downloadAvailable,
  useWorkspacePathDownload: () => ({ mutate: state.download }),
}));

// Minting a terminal registers a durable create with the session; the tile it
// answers with is all this suite needs back.
vi.mock("../new-terminal-tile-ref", () => ({
  mintNewEpicTerminalTile: (
    target: TerminalLaunchTarget & { epicId: string },
  ) => {
    state.mintedTerminals.push(target);
    return { id: "term-1", type: "terminal" };
  },
}));

// The roster has its own suite; here it is one marker carrying its mention.
vi.mock("../file-tree-row-mention-submenu", () => ({
  FileTreeRowMentionSubmenu: (props: {
    readonly hostId: string;
    readonly mention: MentionAttachment;
  }) => (
    <div
      data-testid="mention"
      data-host-id={props.hostId}
      data-context-type={props.mention.contextType}
    />
  ),
}));

const FILE_REF = workspaceFileRefFromTreePath(
  "host-1",
  "/repo",
  "src/index.ts",
  "index.ts",
);
if (FILE_REF === null) throw new Error("expected a file ref");

const FILE_SOURCE: EpicCanvasDragSourceData = {
  kind: WORKSPACE_FILE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "tab-1",
  ref: FILE_REF,
};

const FOLDER_SOURCE: EpicCanvasDragSourceData = {
  kind: WORKSPACE_FOLDER_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "tab-1",
  hostId: "host-1",
  workspacePath: "/repo",
  folderPath: "src/lib/",
  name: "lib",
};

const onLatchHost = vi.fn<() => void>();

/** The tree's canvas: one pane, showing `tile`. */
function showOnCanvas(tile: WorkspaceFileRef): EpicCanvasState {
  const canvas: EpicCanvasState = {
    root: pane("p1", [tile.instanceId]),
    activePaneId: "p1",
    tilesByInstanceId: { [tile.instanceId]: tile },
    sizesByGroupId: {},
  };
  useEpicCanvasStore.setState({ canvasByTabId: { "tab-1": canvas } });
  return canvas;
}

/** Where the real placement resolver puts the open the menu asked for. */
function planForRequestedOpen(canvas: EpicCanvasState): TileOpenPlan {
  const intent = state.openTile.mock.calls.at(-1)?.[0];
  if (intent === undefined) throw new Error("no tile open was requested");
  return resolveTileOpen({
    intent,
    settings: useSettingsStore.getState().tilePlacement,
    canvas,
    resolveTargetTabForEpic: () => "tab-1",
    singleTileViewport: false,
    mobileSlots: null,
  });
}

function openMenu(args: {
  readonly hostId: string | null;
  readonly absolutePath: string;
  readonly source: EpicCanvasDragSourceData | null;
}) {
  render(
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div data-testid="trigger" />
      </ContextMenuTrigger>
      <ContextMenuContent>
        <FileTreeRowActionItems
          epicId="epic-1"
          tabId="tab-1"
          hostId={args.hostId}
          workspacePath="/repo"
          absolutePath={args.absolutePath}
          source={args.source}
          onLatchHost={onLatchHost}
        />
      </ContextMenuContent>
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByTestId("trigger"));
}

function openFileRowMenu() {
  openMenu({
    hostId: "host-1",
    absolutePath: "/repo/src/index.ts",
    source: FILE_SOURCE,
  });
}

function openFolderRowMenu() {
  openMenu({
    hostId: "host-1",
    absolutePath: "/repo/src/lib",
    source: FOLDER_SOURCE,
  });
}

function itemLabels(): Array<string | null> {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

describe("<FileTreeRowActionItems />", () => {
  beforeEach(() => {
    state.openTile.mockReset();
    state.download.mockReset();
    state.mintedTerminals.length = 0;
    state.mobileViewport = false;
    state.downloadAvailable = true;
    onLatchHost.mockReset();
  });

  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState({ canvasByTabId: {} });
  });

  it("offers a file row every action, with the mention between the tiles and Download", () => {
    openFileRowMenu();

    expect(itemLabels()).toEqual([
      "Open to the Side",
      "Open Terminal Here",
      "Download…",
    ]);
    const mention = screen.getByTestId("mention");
    expect(mention.dataset.hostId).toBe("host-1");
    expect(mention.dataset.contextType).toBe("file");
    const terminal = screen.getByRole("menuitem", {
      name: "Open Terminal Here",
    });
    const download = screen.getByRole("menuitem", { name: "Download…" });
    expect(
      terminal.compareDocumentPosition(mention) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      mention.compareDocumentPosition(download) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("opens a file beside the pane that is already showing another file", () => {
    const other = workspaceFileRefFromTreePath(
      "host-1",
      "/repo",
      "src/other.ts",
      "other.ts",
    );
    if (other === null) throw new Error("expected a file ref");
    const canvas = showOnCanvas(other);
    openFileRowMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "Open to the Side" }));

    expect(onLatchHost).toHaveBeenCalledTimes(1);
    expect(state.openTile.mock.calls.at(-1)?.[1]).toBe("user");
    expect(planForRequestedOpen(canvas)).toEqual({
      kind: "split",
      tabId: "tab-1",
      paneId: "p1",
      edge: "right",
      mode: "permanent",
    });
  });

  it("opens a second view beside a file that is already open", () => {
    const canvas = showOnCanvas(FILE_REF);
    openFileRowMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "Open to the Side" }));

    expect(planForRequestedOpen(canvas)).toMatchObject({
      kind: "split",
      paneId: "p1",
      edge: "right",
    });
  });

  it("opens a file into an empty canvas, which has no side yet", () => {
    openFileRowMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "Open to the Side" }));

    expect(state.openTile.mock.calls.at(-1)?.[0]).toMatchObject({
      node: FILE_REF,
      placement: null,
    });
  });

  it("starts a file row's terminal in the folder the file sits in", () => {
    openFileRowMenu();

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open Terminal Here" }),
    );

    expect(state.mintedTerminals).toEqual([
      { hostId: "host-1", epicId: "epic-1", cwd: "/repo/src" },
    ]);
    expect(state.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: "term-1" },
      target: { tabId: "tab-1" },
      gesture: "explicit",
    });
  });

  it("offers a folder row a terminal in that folder and a folder download, but no side", () => {
    openFolderRowMenu();

    expect(itemLabels()).toEqual(["Open Terminal Here", "Download Folder…"]);

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open Terminal Here" }),
    );
    expect(state.mintedTerminals).toEqual([
      { hostId: "host-1", epicId: "epic-1", cwd: "/repo/src/lib" },
    ]);
  });

  it("downloads a folder row as a directory named after the folder", () => {
    openFolderRowMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "Download Folder…" }));

    expect(state.download).toHaveBeenCalledWith({
      epicId: "epic-1",
      hostId: "host-1",
      workspacePath: "/repo",
      absolutePath: "/repo/src/lib",
      name: "lib",
      kind: "directory",
    });
  });

  it("downloads a file row as a file under its own name", () => {
    openFileRowMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "Download…" }));

    expect(state.download).toHaveBeenCalledWith({
      epicId: "epic-1",
      hostId: "host-1",
      workspacePath: "/repo",
      absolutePath: "/repo/src/index.ts",
      name: "index.ts",
      kind: "file",
    });
  });

  it("offers no side to open to on a phone", () => {
    state.mobileViewport = true;

    openFileRowMenu();

    expect(itemLabels()).toEqual(["Open Terminal Here", "Download…"]);
  });

  it("offers no Download where one cannot be carried out", () => {
    state.downloadAvailable = false;

    openFileRowMenu();

    expect(itemLabels()).toEqual(["Open to the Side", "Open Terminal Here"]);
  });

  it("offers a row the tree cannot classify a terminal and a folder download, and no mention", () => {
    openMenu({
      hostId: "host-1",
      absolutePath: "/repo/src/assets",
      source: null,
    });

    expect(itemLabels()).toEqual(["Open Terminal Here", "Download Folder…"]);
    expect(screen.queryByTestId("mention")).toBeNull();
  });

  it("offers nothing without a host to act on", () => {
    openMenu({
      hostId: null,
      absolutePath: "/repo/src/index.ts",
      source: FILE_SOURCE,
    });

    expect(screen.queryAllByRole("menuitem")).toEqual([]);
  });
});
