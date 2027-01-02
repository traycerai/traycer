import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useScrollAreaWindow } from "../use-scroll-area-window";
import {
  installResizeObserverDouble,
  rectAt,
  type ResizeObserverDouble,
} from "./resize-observer-double";

const SELECTOR = "[data-scroll-area]";

/** What the stubbed layout reports; jsdom has none. */
interface Layout {
  areaTop: number;
  areaHeight: number;
  listTop: number;
  listHeight: number;
}

interface Scene {
  readonly area: HTMLElement;
  readonly content: HTMLElement;
  readonly list: HTMLElement;
  readonly layout: Layout;
}

let observers: ResizeObserverDouble;

beforeEach(() => {
  observers = installResizeObserverDouble();
});

afterEach(() => {
  cleanup();
  observers.restore();
});

/** A scroll area holding a content element that holds the list, with stubbed layout. */
function sceneOf(layout: Layout): Scene {
  const area = document.createElement("div");
  area.setAttribute("data-scroll-area", "");
  const content = document.createElement("div");
  const list = document.createElement("div");
  content.append(list);
  area.append(content);
  Object.defineProperty(area, "clientHeight", {
    get: () => layout.areaHeight,
  });
  area.getBoundingClientRect = () => rectAt(layout.areaTop, layout.areaHeight);
  list.getBoundingClientRect = () => rectAt(layout.listTop, layout.listHeight);
  return { area, content, list, layout };
}

function windowOf(scene: Scene, count: number) {
  return renderHook(
    ({ rows }: { readonly rows: number }) =>
      useScrollAreaWindow(
        { current: scene.list },
        rows,
        { selector: SELECTOR },
        null,
      ),
    { initialProps: { rows: count } },
  );
}

describe("useScrollAreaWindow", () => {
  it("is empty at the start for a list wholly below the area, never a negative end", () => {
    const scene = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: 500,
      listHeight: 200,
    });

    const view = windowOf(scene, 10);

    expect(view.result.current).toEqual({ start: 0, end: 0 });
  });

  it("is empty at the end for a list scrolled wholly above the area", () => {
    const scene = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: -1000,
      listHeight: 200,
    });

    const view = windowOf(scene, 10);

    expect(view.result.current).toEqual({ start: 10, end: 10 });
  });

  it("holds the visible rows with eight on each side, clamped to the list", () => {
    const middle = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: -300,
      listHeight: 800,
    });
    expect(windowOf(middle, 40).result.current).toEqual({ start: 7, end: 28 });

    const nearEnd = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: -700,
      listHeight: 800,
    });
    expect(windowOf(nearEnd, 40).result.current).toEqual({
      start: 27,
      end: 40,
    });

    const atStart = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: 0,
      listHeight: 800,
    });
    expect(windowOf(atStart, 40).result.current).toEqual({ start: 0, end: 13 });
  });

  it("measures again when the content the area scrolls resizes, with no scroll and no resize of the area or the list", () => {
    const scene = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: 500,
      listHeight: 200,
    });
    const view = windowOf(scene, 10);
    expect(view.result.current).toEqual({ start: 0, end: 0 });

    scene.layout.listTop = 0;
    act(() => observers.fire(scene.content));

    expect(view.result.current).toEqual({ start: 0, end: 10 });
  });

  it("measures again on a scroll of the area", () => {
    const scene = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: 500,
      listHeight: 200,
    });
    const view = windowOf(scene, 10);

    scene.layout.listTop = 0;
    act(() => {
      scene.area.dispatchEvent(new Event("scroll"));
    });

    expect(view.result.current).toEqual({ start: 0, end: 10 });
  });

  it("offers measured scroll demand before publishing the rendered window", () => {
    const scene = sceneOf({
      areaTop: 0,
      areaHeight: 100,
      listTop: 0,
      listHeight: 800,
    });
    const seen: { start: number; end: number }[] = [];
    const list = { current: scene.list };
    const view = renderHook(() =>
      useScrollAreaWindow(list, 40, { selector: SELECTOR }, (window) => {
        if (window !== null) seen.push(window);
      }),
    );
    expect(seen).toEqual([]);

    scene.layout.listTop = -300;
    act(() => {
      scene.area.dispatchEvent(new Event("scroll"));
      expect(seen).toEqual([{ start: 7, end: 28 }]);
      expect(view.result.current).toEqual({ start: 0, end: 13 });
    });

    expect(view.result.current).toEqual({ start: 7, end: 28 });
  });

  it("clamps the window it holds to a count that shrank below it", () => {
    const scene = sceneOf({
      areaTop: 0,
      areaHeight: 0,
      listTop: 0,
      listHeight: 0,
    });
    const view = windowOf(scene, 40);
    expect(view.result.current).toEqual({ start: 0, end: 8 });

    view.rerender({ rows: 5 });

    expect(view.result.current).toEqual({ start: 0, end: 5 });
  });
});
