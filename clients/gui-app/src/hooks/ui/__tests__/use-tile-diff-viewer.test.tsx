import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  type RenderResult,
} from "@testing-library/react";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  COMPACT_DIFF_TILE_WIDTH_PX,
  useTileDiffViewer,
  type TileDiffViewer,
} from "@/hooks/ui/use-diff-viewer-preferences";
import { DEFAULT_DIFF_VIEWER_PREFERENCES } from "@/lib/diff/diff-viewer-preferences";
import { useSettingsStore } from "@/stores/settings/settings-store";

const NARROW = COMPACT_DIFF_TILE_WIDTH_PX - 1;
const WIDE = COMPACT_DIFF_TILE_WIDTH_PX;

const widths = new Map<string, number>();
const viewers = new Map<string, TileDiffViewer>();

function widthOf(element: Element): number {
  return widths.get(element.getAttribute("data-tile") ?? "") ?? 0;
}

function Tile(props: { readonly id: string }) {
  const viewer = useTileDiffViewer(props.id);
  const { measureTile } = viewer;
  useLayoutEffect(() => {
    viewers.set(props.id, viewer);
  });
  return <div data-tile={props.id} ref={measureTile} />;
}

function viewer(id: string): TileDiffViewer {
  const found = viewers.get(id);
  if (found === undefined) throw new Error(`tile ${id} is not mounted`);
  return found;
}

function layoutOf(id: string): { mode: string; wordWrap: boolean } {
  const { mode, wordWrap } = viewer(id).preferences;
  return { mode, wordWrap };
}

const SAVED = { mode: "split", wordWrap: false };
const ONE_COLUMN = { mode: "unified", wordWrap: true };

function resize(id: string, width: number): void {
  widths.set(id, width);
  act(() => DeliverableResizeObserver.deliver());
}

function mount(id: string, width: number): RenderResult {
  widths.set(id, width);
  return render(<Tile id={id} />);
}

function setWindowWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

// Each case takes its own tile ids: a tile's pick is module state that
// outlives the component on purpose.
beforeEach(() => {
  setWindowWidth(1920);
  widths.clear();
  viewers.clear();
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return widthOf(this);
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return new DOMRect(0, 0, widthOf(this), 100);
    },
  );
  useSettingsStore.setState({
    diffViewerPreferences: {
      ...DEFAULT_DIFF_VIEWER_PREFERENCES,
      mode: "split",
      wordWrap: false,
    },
  });
});

afterEach(() => {
  cleanup();
  DeliverableResizeObserver.instances.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useTileDiffViewer", () => {
  it("opens a narrow tile unified and wrapped, and a wide one as saved", () => {
    mount("open-narrow", NARROW);
    mount("open-wide", WIDE);

    expect(layoutOf("open-narrow")).toEqual(ONE_COLUMN);
    expect(layoutOf("open-wide")).toEqual(SAVED);
  });

  it("ignores a zero-width reading", () => {
    mount("hidden", NARROW);

    resize("hidden", 0);

    expect(layoutOf("hidden")).toEqual(ONE_COLUMN);
  });

  it("keeps a narrow tile's layout picks to itself and saves other settings", () => {
    mount("picker", NARROW);
    mount("neighbour", NARROW);

    act(() => viewer("picker").patchPreferences({ mode: "split" }));
    act(() => viewer("picker").patchPreferences({ wordWrap: false }));
    act(() => viewer("picker").patchPreferences({ lineNumbers: false }));

    expect(layoutOf("picker")).toEqual(SAVED);
    expect(layoutOf("neighbour")).toEqual(ONE_COLUMN);
    expect(useSettingsStore.getState().diffViewerPreferences).toMatchObject({
      ...SAVED,
      lineNumbers: false,
    });
  });

  it("keeps a pick across a remount and drops it once the tile is wide", () => {
    const first = mount("remount", NARROW);
    act(() => viewer("remount").patchPreferences({ mode: "split" }));
    first.unmount();

    mount("remount", NARROW);
    expect(layoutOf("remount")).toEqual({ mode: "split", wordWrap: true });

    resize("remount", WIDE);
    expect(layoutOf("remount")).toEqual(SAVED);
    resize("remount", NARROW);
    expect(layoutOf("remount")).toEqual(ONE_COLUMN);
  });

  it("writes a wide tile's pick to the saved preference", () => {
    mount("wide-pick", WIDE);

    act(() => viewer("wide-pick").patchPreferences({ mode: "unified" }));

    expect(useSettingsStore.getState().diffViewerPreferences.mode).toBe(
      "unified",
    );
  });

  it("draws one column in a phone-width window and leaves saved wrap alone", () => {
    setWindowWidth(390);
    mount("phone", NARROW);

    expect(layoutOf("phone")).toEqual({ mode: "unified", wordWrap: false });
    act(() => viewer("phone").patchPreferences({ wordWrap: true }));
    expect(useSettingsStore.getState().diffViewerPreferences.wordWrap).toBe(
      true,
    );
  });

  it("does not swap the layout under the caret, and swaps once it leaves", () => {
    mount("caret", WIDE);
    const tile = document.querySelector('[data-tile="caret"]');
    if (tile === null) throw new Error("tile is missing");
    const host = document.createElement("div");
    host.tabIndex = 0;
    const editor = document.createElement("div");
    editor.tabIndex = 0;
    // jsdom does not implement `isContentEditable`.
    Object.defineProperty(editor, "isContentEditable", { value: true });
    host.attachShadow({ mode: "open" }).append(editor);
    tile.append(host);
    editor.focus();

    resize("caret", NARROW);
    expect(layoutOf("caret")).toEqual(SAVED);

    // By `focusout` the caret is gone.
    act(() => editor.blur());
    expect(layoutOf("caret")).toEqual(ONE_COLUMN);
  });
});
