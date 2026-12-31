import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChatDiffTargetContext,
  type ChatSnapshotDiffOpener,
  type DiffRowTarget,
} from "@/components/chat/chat-diff-target";
import { FileChangeSegment } from "@/components/chat/segments/file-change-segment";
import {
  OpenFullDiffControl,
  OpenFullTextDiffControl,
} from "@/components/chat/segments/open-full-diff-control";
import { SegmentRow } from "@/components/chat/segments/segment-row";
import {
  DIFF_TILE_DND_TYPE,
  type EpicCanvasDiffTileDragData,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  makeSnapshotHashDiffTile,
  makeSnapshotSegmentDiffTile,
} from "@/lib/chat/snapshot-diff-tile";
import type { FileChangeSegment as FileChangeSegmentModel } from "@/stores/composer/chat-store";

const pointer = vi.hoisted(() => ({ coarse: false }));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => pointer.coarse,
}));

const SEGMENT: FileChangeSegmentModel = {
  id: "file-1",
  kind: "file_change",
  filePath: "/repo/src/app.ts",
  operation: "edit",
  diffSource: "snapshot",
  beforeHash: "a".repeat(64),
  afterHash: "b".repeat(64),
  additions: 1,
  deletions: 1,
  sourceBlockIds: ["file-1"],
  reason: "snapshot",
  isStreaming: false,
  endState: null,
  parentId: null,
};

const CHAT = { hostId: "host-1", chatId: "chat-1" };
const DRAG_SCOPE = { epicId: "epic-1", viewTabId: "view-1" };

const SEGMENT_DRAG: EpicCanvasDiffTileDragData = {
  kind: DIFF_TILE_DND_TYPE,
  ...DRAG_SCOPE,
  tile: makeSnapshotSegmentDiffTile({ ...CHAT, ...SEGMENT }),
};

const HASH_DRAG: EpicCanvasDiffTileDragData = {
  kind: DIFF_TILE_DND_TYPE,
  ...DRAG_SCOPE,
  tile: makeSnapshotHashDiffTile({
    ...CHAT,
    filePath: "/repo/spec/index.md",
    beforeHash: "h0",
    afterHash: "h1",
    title: "Auth Spec",
  }),
};

/** The control as a transcript row carries it: inside the header that toggles the row. */
function OpenFullDiffInRowHeader() {
  const [open, setOpen] = useState(false);
  return (
    <SegmentRow
      headerAction={null}
      open={open}
      onOpenChange={setOpen}
      header={
        <OpenFullDiffControl
          filePath="/repo/spec/index.md"
          beforeHash="h0"
          afterHash="h1"
          title="Auth Spec"
          subject={null}
        />
      }
      body={null}
      tone="default"
      stickyHeader
      expandable
      headerFindUnitId={null}
      bodyFindUnitId={null}
      className={undefined}
      footer={null}
    />
  );
}

const OPENERS: ReadonlyArray<{
  readonly opener: string;
  readonly name: string;
  readonly row: ReactNode;
  readonly carried: EpicCanvasDiffTileDragData;
}> = [
  {
    opener: "a file path",
    name: SEGMENT.filePath,
    row: (
      <FileChangeSegment
        segment={SEGMENT}
        variant="row"
        headerFindUnitId={null}
        initiallyOpen={false}
      />
    ),
    carried: SEGMENT_DRAG,
  },
  {
    opener: "Open full diff",
    name: "Open full diff",
    row: <OpenFullDiffInRowHeader />,
    carried: HASH_DRAG,
  },
];

/** `draggable: false` gives every target the `dragData` of a sample chat. */
function renderRow(row: ReactNode, draggable: boolean) {
  const onClick = vi.fn();
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  const target = (
    dragData: EpicCanvasDiffTileDragData | null,
  ): DiffRowTarget => ({
    onClick,
    onDoubleClick: vi.fn(),
    dragData: draggable ? dragData : null,
  });
  const diffOpener: ChatSnapshotDiffOpener = {
    segment: () => target(SEGMENT_DRAG),
    cumulative: () => target(null),
    cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
    text: () => target(HASH_DRAG),
    hash: () => target(HASH_DRAG),
  };
  render(
    <DragSurface onDrag={onDrag}>
      <TooltipProvider>
        <ChatDiffTargetContext.Provider value={diffOpener}>
          {row}
        </ChatDiffTargetContext.Provider>
      </TooltipProvider>
    </DragSurface>,
  );
  return { onClick, onDrag };
}

/** The row's own toggle, which the opener sits inside. */
function headerAround(control: HTMLElement): HTMLButtonElement {
  const header = control.closest("button");
  if (header === null) throw new Error("the opener is not inside a row header");
  return header;
}

beforeEach(() => {
  pointer.coarse = false;
});

afterEach(cleanup);

describe.each(OPENERS)("$opener", ({ name, row, carried }) => {
  it("drags the diff its click opens, without toggling the row around it", () => {
    const { onClick, onDrag } = renderRow(row, true);
    const control = screen.getByRole("button", { name });
    const header = headerAround(control);
    expect(control.classList).toContain("cursor-grab");

    dragWithMouse(control, header);

    expect(onDrag.mock.calls).toEqual([[carried]]);
    expect(onClick).not.toHaveBeenCalled();
    expect(header.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens on a click, Enter and Space, with no drag and no toggle", async () => {
    const user = userEvent.setup();
    const { onClick, onDrag } = renderRow(row, true);
    const control = screen.getByRole("button", { name });

    await user.click(control);
    act(() => control.focus());
    await user.keyboard("[Enter]");
    await user.keyboard("[Space]");

    expect(onClick).toHaveBeenCalledTimes(3);
    expect(onDrag).not.toHaveBeenCalled();
    expect(headerAround(control).getAttribute("aria-expanded")).toBe("false");
  });

  it.each([
    { where: "with no drag payload", draggable: false, coarse: false },
    { where: "on a coarse pointer", draggable: true, coarse: true },
  ])(
    "neither drags nor shows a grab cursor $where, and still opens on a click",
    ({ draggable, coarse }) => {
      pointer.coarse = coarse;
      const { onClick, onDrag } = renderRow(row, draggable);
      const control = screen.getByRole("button", { name });

      dragWithMouse(control, document.body);

      expect(onDrag).not.toHaveBeenCalled();
      expect(control.classList).not.toContain("cursor-grab");
      expect(control.classList).toContain("cursor-pointer");
      fireEvent.click(control);
      expect(onClick).toHaveBeenCalledOnce();
    },
  );
});

it("starts no drag from a full diff of held texts, and still opens on a click", () => {
  const { onClick, onDrag } = renderRow(
    <OpenFullTextDiffControl
      textId="setup-script"
      filePath="setup.sh"
      beforeContent="echo base"
      afterContent="echo proposed"
      title="Setup script"
    />,
    true,
  );
  const control = screen.getByRole("button", {
    name: "Full diff: Setup script",
  });

  dragWithMouse(control, document.body);

  expect(onDrag).not.toHaveBeenCalled();
  fireEvent.click(control);
  expect(onClick).toHaveBeenCalledOnce();
});
