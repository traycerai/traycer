import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
  type EpicCanvasWorkspaceFileDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { DiffBundleFileSectionFrame } from "@/components/epic-canvas/git-diff/diff-bundle-file-section";

const FILE_DRAG: EpicCanvasWorkspaceFileDragData = {
  kind: WORKSPACE_FILE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "view-1",
  ref: {
    id: "file:host-1:/repo:src/app.ts",
    instanceId: "file-instance",
    type: "workspace-file",
    name: "app.ts",
    hostId: "host-1",
    workspacePath: "/repo",
    filePath: "src/app.ts",
  },
};

function renderFileButton(dragData: EpicCanvasWorkspaceFileDragData | null) {
  const onOpenFileTile = vi.fn();
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  render(
    <DragSurface onDrag={onDrag}>
      <DiffBundleFileSectionFrame
        collapsed
        headerRow={null}
        headerStats={null}
        onOpenFileTile={onOpenFileTile}
        fileDragData={dragData}
        findFilePath="src/app.ts"
        bundleFindFileId="src/app.ts"
      >
        {null}
      </DiffBundleFileSectionFrame>
    </DragSurface>,
  );
  const button = screen.getByRole("button", { name: "File" });
  return { onOpenFileTile, onDrag, button };
}

afterEach(cleanup);

describe("<DiffBundleFileSectionFrame /> File button", () => {
  it.each([
    {
      outcome: "drags its payload without opening the file",
      dragData: FILE_DRAG,
      carried: [[FILE_DRAG]],
      grabs: true,
    },
    {
      outcome: "neither drags nor shows a grab cursor with no payload",
      dragData: null,
      carried: [],
      grabs: false,
    },
  ])("$outcome", ({ dragData, carried, grabs }) => {
    const { onOpenFileTile, onDrag, button } = renderFileButton(dragData);
    expect(button.classList.contains("cursor-grab")).toBe(grabs);

    dragWithMouse(button, document.body);

    expect(onDrag.mock.calls).toEqual(carried);
    expect(onOpenFileTile).not.toHaveBeenCalled();
  });

  it("opens on Enter and Space instead of starting a drag", async () => {
    const user = userEvent.setup();
    const { onOpenFileTile, onDrag, button } = renderFileButton(FILE_DRAG);
    act(() => button.focus());

    await user.keyboard("[Enter]");
    await user.keyboard("[Space]");

    expect(onOpenFileTile).toHaveBeenCalledTimes(2);
    expect(onDrag).not.toHaveBeenCalled();
  });
});
