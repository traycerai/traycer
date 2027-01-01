import { useLayoutEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  TASK_BOT_ORDER_DROP_TARGET_TYPE,
  type EpicCanvasSidebarNodeDragData,
  type TaskBotOrderDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import type { BotOrderLayout } from "../task-bots-order-drop";
import { useBotOrderDropTarget } from "../task-bots-order-target";

const source: EpicCanvasSidebarNodeDragData = {
  kind: "sidebar-node",
  epicId: "task",
  viewTabId: "tab",
  hostId: "host",
  nodeId: "a",
  ownerUserId: null,
  chatRow: true,
  mentionOnly: false,
  rowKind: "bot",
  title: "A",
  botGrab: { rowKey: "a", offset: 10 },
};
const save = vi.fn(() => null);
const edit = { version: "1", entries: [], save };
const rows = ["a", "b", "c"].map((name, createdAt) => ({
  name,
  rankKey: "me:" + name,
  createdAt,
  movable: true,
  rowKeys: name === "a" ? ["a", "thread"] : [name],
}));
const initialMotion = useThemeLibraryStore.getState().panelAnimations;

afterEach(() => {
  cleanup();
  useEpicDndStore.getState().dragEnded();
  useThemeLibraryStore.setState({ panelAnimations: initialMotion });
  save.mockClear();
});

// As in the virtual list, the child reports its new layout before the
// parent runs layout effects. A and its thread together occupy 120px.
function List(props: {
  trailing: boolean;
  onLayout: (layout: BotOrderLayout) => void;
}) {
  useLayoutEffect(() => {
    const boxes = new Map([
      ["a", { top: 0, bottom: 40 }],
      ["thread", { top: 40, bottom: 120 }],
      ["b", { top: 120, bottom: 160 }],
    ]);
    if (props.trailing) boxes.set("c", { top: 160, bottom: 200 });
    props.onLayout({
      height: props.trailing ? 200 : 160,
      row: (key) => boxes.get(key),
    });
  });
  return null;
}

function mountTarget() {
  let target: TaskBotOrderDropTargetData;
  function Parent({ trailing }: { trailing: boolean }) {
    const { dropZone, setRegion, botOrder } = useBotOrderDropTarget({
      epicId: "task",
      tabId: "tab",
      listId: "list",
      blocks: trailing ? rows : rows.slice(0, 2),
      edit,
      liveEdit: edit,
      ordering: null,
      threadDrop: {
        pending: false,
        accepts: () => false,
        canDrop: () => false,
        move: vi.fn(),
      },
    });
    useLayoutEffect(() => {
      target = dropZone.data;
    });
    return (
      <div data-testid="viewport">
        <div ref={setRegion} data-testid="region">
          <List trailing={trailing} onLayout={botOrder.onLayout} />
        </div>
      </div>
    );
  }
  const view = render(<Parent trailing />);
  const viewport = view.getByTestId("viewport");
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300);
  Object.defineProperty(viewport, "clientHeight", { value: 300 });
  act(() => useEpicDndStore.getState().canvasDragStarted(source, null));
  function move(y: number) {
    const drop = target.preview(source, { x: 10, y });
    if (drop?.type !== "bot") throw new Error("missing bot preview");
    act(() =>
      useEpicDndStore.getState().dropPreviewChanged({
        ...drop,
        kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
        viewTabId: "tab",
        listId: "list",
      }),
    );
    return drop;
  }
  return {
    move,
    follow: (y: number) => target.follow({ x: 10, y }),
    region: view.getByTestId("region"),
    removeLast: () => view.rerender(<Parent trailing={false} />),
    release: (y: number) => {
      const shown = useEpicDndStore.getState().dropPreview;
      if (shown?.kind !== TASK_BOT_ORDER_DROP_TARGET_TYPE)
        throw new Error("missing place");
      act(() => target.drop(source, shown, { x: 10, y }));
    },
  };
}

it("retains the crossed neighbour as a trailing bot disappears under a still pointer", () => {
  const target = mountTarget();
  target.move(120);
  expect(target.move(60).offsets.get("b")).toBe(-120);
  target.removeLast();
  target.release(60);
  expect(save).toHaveBeenCalledWith(edit, ["me:b", "me:a"], false);
});

it("reuses a gap's offsets while the lifted head follows the pointer", () => {
  const { move, region } = mountTarget();
  const first = move(120);
  const before = region.style.getPropertyValue("--bot-lift-y");
  expect(move(115).offsets).toBe(first.offsets);
  expect(region.style.getPropertyValue("--bot-lift-y")).not.toBe(before);
});

it("disables the slide when Panel animations is off", () => {
  useThemeLibraryStore.setState({ panelAnimations: false });
  const { move, region } = mountTarget();
  move(120);
  expect(region.style.getPropertyValue("--bot-slide")).toBe("0ms");
});

it("saves the displayed slot when only an unpainted scroll crosses C", () => {
  const target = mountTarget();
  expect(target.move(120).order).toEqual(["me:b", "me:a", "me:c"]);
  target.region.getBoundingClientRect = () => new DOMRect(0, -40, 300, 200);
  target.release(120);
  expect(save).toHaveBeenCalledWith(edit, ["me:b", "me:a", "me:c"], false);
});

it("takes the final pointer movement past C even when the head already followed it", () => {
  const target = mountTarget();
  expect(target.move(120).order).toEqual(["me:b", "me:a", "me:c"]);
  target.follow(160);
  target.release(160);
  expect(save).toHaveBeenCalledWith(edit, ["me:b", "me:c", "me:a"], false);
});

it("can leave home on release", () => {
  const target = mountTarget();
  expect(target.move(10).order).toBe("home");
  target.release(120);
  expect(save).toHaveBeenCalledWith(edit, ["me:b", "me:a", "me:c"], false);
});

it("refuses a final move back home", () => {
  const target = mountTarget();
  target.move(120);
  target.release(10);
  expect(save).not.toHaveBeenCalled();
});
