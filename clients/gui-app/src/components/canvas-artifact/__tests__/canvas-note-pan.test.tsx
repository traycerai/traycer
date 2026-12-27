import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReactFlowProvider, useStoreApi, useViewport } from "@xyflow/react";
import { Profiler } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CanvasNoteToolbar } from "../canvas-note-toolbar";

function PanControl() {
  const store = useStoreApi();
  const { x } = useViewport();
  return (
    <button
      type="button"
      onClick={() => store.setState({ transform: [x + 10, 0, 1] })}
    >
      Pan from {x}
    </button>
  );
}

afterEach(cleanup);

it("pans the viewport without rendering an unselected note's hidden toolbar", () => {
  const onRender = vi.fn();
  render(
    <ReactFlowProvider>
      <PanControl />
      <Profiler id="toolbar" onRender={onRender}>
        <CanvasNoteToolbar
          id="note"
          note={{ type: "sticky" }}
          visible={false}
        />
      </Profiler>
    </ReactFlowProvider>,
  );
  onRender.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Pan from 0" }));
  expect(screen.getByRole("button", { name: "Pan from 10" })).toBeTruthy();
  expect(onRender).not.toHaveBeenCalled();
});
