/**
 * A canvas's board whose address under the canvas's folder is longer than the
 * sandbox serves draws its placeholder rather than a frame that can never
 * load; an image note at such an address reads its bytes by object and keeps
 * its source. The real nodes run under a node context; the sandboxed frame is
 * an iframe stand-in and xyflow's measuring is stubbed.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { NodeProps } from "@xyflow/react";
import type {
  SandboxFrameProps,
  SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import type {
  CanvasBoard,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  CanvasNodeContext,
  type CanvasFlowNode,
  type CanvasNodeActions,
} from "../canvas-node-context";
import { CanvasBoardNode, CanvasNoteNode } from "../canvas-nodes";

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => (
    <iframe title={props.title} ref={props.ref} />
  ),
}));
vi.mock("@/hooks/agent/use-image-waits-for-computer", () => ({
  useImageWaitsForComputer: () => null,
}));
vi.mock("@xyflow/react", () => ({
  NodeResizer: () => null,
  NodeToolbar: () => null,
  Position: { Top: "top" },
  useViewportStore: <T,>(selector: (state: { transform: number[] }) => T): T =>
    selector({ transform: [0, 0, 1] }),
}));

const FOLDER = "x".repeat(62);
// 16 folders of 62 characters: a folder the sandbox serves, but not with
// `boards/overview.html` or `images/diagram.png` under it.
const TREE_PATH = Array.from({ length: 16 }, () => FOLDER).join("/");
const LONG_BOARD = "boards/overview.html";
const SHORT_BOARD = "a.html";
const IMAGE = "images/diagram.png";
const IMAGE_SHA = "b".repeat(64);
const IMAGE_BYTES = Uint8Array.from([1, 2, 3]);

const reads: string[] = [];

const readSpan: ArtifactReadSpan = (sha256) => {
  reads.push(sha256);
  return Promise.resolve({
    bytes: IMAGE_BYTES,
    totalBytes: IMAGE_BYTES.length,
    mediaType: "image/png",
  });
};

function sourceAt(entryPath: string): SandboxSource {
  return {
    kind: "artifact",
    artifactId: "canvas-1",
    treePath: TREE_PATH,
    entryPath,
    manifest: {
      files: {
        [entryPath]: {
          sha256: IMAGE_SHA,
          byteLength: IMAGE_BYTES.length,
          mediaType: entryPath === IMAGE ? "image/png" : "text/html",
        },
      },
    },
    readSpan,
    resolveOutsideReference: () => null,
  };
}

function actions(): CanvasNodeActions {
  return {
    viewOnly: false,
    selectionEnabled: true,
    panMode: false,
    onAddError: () => undefined,
    sourceForBoard: sourceAt,
    frameEvents: null,
    renameBoard: () => undefined,
    startPlay: () => undefined,
    stopPlay: () => undefined,
    playingBoard: null,
    commentMode: false,
    fullscreenPath: null,
    navigation: {},
    resize: () => undefined,
    setNoteText: () => undefined,
    removeNote: () => undefined,
    updateNote: () => undefined,
    editingNote: null,
    setEditingNote: () => undefined,
    growNoteHeight: () => undefined,
    fitBoardHeight: () => undefined,
    fullscreen: () => undefined,
    textHistory: {
      recordText: () => undefined,
      settleText: () => undefined,
    },
  };
}

function propsOf(data: CanvasFlowNode["data"]): NodeProps<CanvasFlowNode> {
  return {
    id: data.path,
    data,
    type: data.board === null ? "note" : "board",
    selected: false,
    dragging: false,
    zIndex: 0,
    selectable: true,
    deletable: false,
    draggable: true,
    isConnectable: false,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  };
}

const BOARD: CanvasBoard = { x: 0, y: 0, w: 640, h: 480, title: "Overview" };
const IMAGE_NOTE: CanvasNote = {
  type: "image",
  x: 0,
  y: 0,
  w: 200,
  h: 100,
  src: IMAGE,
  text: "Diagram",
};

function mountBoard(path: string): void {
  render(
    <TooltipProvider>
      <CanvasNodeContext.Provider value={actions()}>
        <CanvasBoardNode
          {...propsOf({
            path,
            board: BOARD,
            note: null,
            live: true,
            play: false,
          })}
        />
      </CanvasNodeContext.Provider>
    </TooltipProvider>,
  );
}

beforeAll(() => {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => "blob:diagram",
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  reads.length = 0;
});

describe("a canvas's nodes at an address longer than the sandbox serves", () => {
  it("draws the placeholder for a board past the limit, and a frame for one that fits", () => {
    expect(`${TREE_PATH}/${LONG_BOARD}`.length).toBeGreaterThan(1024);
    expect(`${TREE_PATH}/${SHORT_BOARD}`.length).toBeLessThanOrEqual(1024);

    mountBoard(LONG_BOARD);

    expect(screen.getByRole("img", { name: "Overview preview" })).toBeTruthy();
    expect(screen.queryByTitle("Overview")).toBeNull();

    cleanup();
    mountBoard(SHORT_BOARD);

    expect(screen.queryByRole("img", { name: "Overview preview" })).toBeNull();
    expect(screen.getByTitle("Overview")).toBeTruthy();
  });

  it("keeps an image note's source past the limit and reads its image by object", async () => {
    expect(`${TREE_PATH}/${IMAGE}`.length).toBeGreaterThan(1024);

    render(
      <TooltipProvider>
        <CanvasNodeContext.Provider value={actions()}>
          <CanvasNoteNode
            {...propsOf({
              path: "note-1",
              board: null,
              note: IMAGE_NOTE,
              live: true,
              play: false,
            })}
          />
        </CanvasNodeContext.Provider>
      </TooltipProvider>,
    );

    expect(await screen.findByRole("img", { name: "Diagram" })).toBeTruthy();
    expect(reads).toEqual([IMAGE_SHA]);
  });
});
