import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useMobileLayoutForm,
  useMobileLayoutFormWhen,
} from "@/hooks/ui/use-mobile-layout-form";
import type { MobileTileCount } from "@/lib/layout/mobile-layout-form";
import { setMobileAppPlatform } from "@/lib/mobile-app";
import { useDockedSidebarStore } from "@/stores/layout/docked-sidebar-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";

/**
 * The real store and the real inset read; only the browser's measurements are
 * fake. The media query shim evaluates the query the hook actually asked, so
 * the phone-portrait limit is held by what it answers on a viewport, and the
 * viewport and the screen move independently, as they do under a keyboard on
 * Android and through a turn on iOS.
 */
const resizeObservers = new Set<() => void>();
const orientationListeners = new Set<() => void>();
const viewport = { width: 0, height: 0 };

class FakeResizeObserver implements ResizeObserver {
  private readonly notify: () => void;

  constructor(callback: ResizeObserverCallback) {
    this.notify = () => {
      callback([], this);
    };
  }

  observe(): void {
    resizeObservers.add(this.notify);
  }

  unobserve(): void {}

  disconnect(): void {
    resizeObservers.delete(this.notify);
  }
}

function fakeMatchMedia(
  query: string,
): Pick<
  MediaQueryList,
  "matches" | "addEventListener" | "removeEventListener"
> {
  const limit = /^\(max-width: (\d+)px\)$/.exec(query)?.[1];
  const orientation = /^\(orientation: (landscape|portrait)\)$/.exec(
    query,
  )?.[1];
  const landscape = viewport.width >= viewport.height;
  return {
    matches:
      orientation === undefined
        ? viewport.width <= Number(limit)
        : (orientation === "landscape") === landscape,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

const originalMatchMedia = window.matchMedia.bind(window);

function setMatchMedia(value: unknown): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value,
  });
}

function setScreenOrientation(type: OrientationType): void {
  Object.defineProperty(window.screen, "orientation", {
    configurable: true,
    value: {
      type,
      addEventListener: (_: string, listener: () => void) => {
        orientationListeners.add(listener);
      },
      removeEventListener: (_: string, listener: () => void) => {
        orientationListeners.delete(listener);
      },
    },
  });
}

/** Only the screen turning, with nothing from the viewport to re-ask on. */
function rotateScreen(type: OrientationType): void {
  setScreenOrientation(type);
  act(() => {
    for (const listener of orientationListeners) listener();
  });
}

let root: HTMLElement;

/** The window at a size, with the side inset the OS reserves in that posture. */
function setViewport(
  width: number,
  height: number,
  insets: { readonly left: number; readonly right: number },
): void {
  viewport.width = width;
  viewport.height = height;
  root.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
  const { style } = document.documentElement;
  style.setProperty("--safe-area-inset-left", `${insets.left}px`);
  style.setProperty("--safe-area-inset-right", `${insets.right}px`);
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

const PHONE_PORTRAIT = {
  level1: "drawer",
  level2: "bar",
  tiles: 1,
  sidebarFits: false,
  sidebarStartsOpen: false,
};
const HIDDEN_AND_MENU = {
  level1: "hidden",
  level2: "menu",
  tiles: 1,
  sidebarFits: false,
  sidebarStartsOpen: false,
};

function fireResizeObservers(): void {
  for (const notify of resizeObservers) notify();
}

function Probe(props: { readonly openTiles: MobileTileCount }) {
  return (
    <output>{JSON.stringify(useMobileLayoutForm(props.openTiles))}</output>
  );
}

function ConditionalProbe(props: {
  readonly id: string;
  readonly openTiles: MobileTileCount;
  readonly enabled: boolean;
}) {
  return (
    <output data-testid={props.id}>
      {JSON.stringify(useMobileLayoutFormWhen(props.openTiles, props.enabled))}
    </output>
  );
}

/** The reading's forms, without the pixel widths the resolver's own test holds. */
function formsOf(reading: string): unknown {
  return JSON.parse(reading, (key, value: unknown) =>
    key === "sidebarWidth" || key === "contentWidth" ? undefined : value,
  );
}

function renderedForm(): unknown {
  return formsOf(screen.getByRole("status").textContent);
}

function renderedConditionalForm(id: string): unknown {
  return formsOf(screen.getByTestId(id).textContent);
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  setMatchMedia(fakeMatchMedia);
  setScreenOrientation("landscape-primary");
  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  useSideTabStripStore.setState({ collapsed: false, dragCollapsed: null });
  useDockedSidebarStore.setState({ docked: false });
});

afterEach(() => {
  cleanup();
  root.remove();
  resizeObservers.clear();
  orientationListeners.clear();
  Reflect.deleteProperty(window.screen, "orientation");
  setMobileAppPlatform(null);
  document.documentElement.style.removeProperty("--safe-area-inset-left");
  document.documentElement.style.removeProperty("--safe-area-inset-right");
  window.dispatchEvent(new Event("resize"));
  setMatchMedia(originalMatchMedia);
  vi.unstubAllGlobals();
});

describe("useMobileLayoutForm", () => {
  it("answers from the shell's box after both side insets", () => {
    // 700 of window would earn column 256, and 638 after one inset column 220.
    setViewport(700, 402, { left: 62, right: 62 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toEqual(HIDDEN_AND_MENU);
  });

  it("re-measures when only the shell's box moves", () => {
    setViewport(760, 402, { left: 0, right: 0 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toEqual({
      level1: "hidden",
      level2: { column: 256 },
      tiles: 1,
      sidebarFits: true,
      sidebarStartsOpen: false,
    });

    root.getBoundingClientRect = () => new DOMRect(0, 0, 594, 402);
    act(fireResizeObservers);
    expect(renderedForm()).toEqual(HIDDEN_AND_MENU);
  });

  // Every width here is in the band where only phone portrait answers the bar:
  // under it the resolver answers the bar whatever the orientation.
  it("answers the bar at the viewport limit only on a screen in portrait", () => {
    setScreenOrientation("portrait-primary");
    setViewport(466, 800, { left: 0, right: 0 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toEqual(PHONE_PORTRAIT);

    setViewport(467, 800, { left: 0, right: 0 });
    expect(renderedForm()).toEqual(HIDDEN_AND_MENU);
  });

  // Android resizes the viewport for the keyboard, and so does a browser tab
  // (no platform) under `interactive-widget=resizes-content`: only the screen
  // can tell.
  it.each(["android", null] as const)(
    "keeps the bar on %s when a keyboard shortens the viewport past its width",
    (platform) => {
      setMobileAppPlatform(platform);
      setScreenOrientation("portrait-primary");
      setViewport(450, 800, { left: 0, right: 0 });
      render(<Probe openTiles={1} />);
      expect(renderedForm()).toEqual(PHONE_PORTRAIT);

      setViewport(450, 400, { left: 0, right: 0 });
      expect(renderedForm()).toEqual(PHONE_PORTRAIT);
    },
  );

  it("re-answers on Android when the screen turns, at the same width", () => {
    setMobileAppPlatform("android");
    setScreenOrientation("portrait-primary");
    setViewport(450, 800, { left: 0, right: 0 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toEqual(PHONE_PORTRAIT);

    rotateScreen("landscape-primary");
    expect(renderedForm()).toEqual(HIDDEN_AND_MENU);
  });

  it("applies the limit to the viewport, not the content box", () => {
    // 446 of content is under the limit; the 530 viewport around it is not.
    setScreenOrientation("portrait-primary");
    setViewport(530, 800, { left: 0, right: 84 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toEqual(HIDDEN_AND_MENU);
  });

  // iOS overlays its keyboard, so the viewport's shape is the device's, and
  // it is what moves with the layout: through a turn `screen.orientation`
  // trails the viewport by hundreds of milliseconds.
  it("reads the viewport's shape on iOS, whatever the screen says", () => {
    setMobileAppPlatform("ios");
    setScreenOrientation("portrait-primary");
    setViewport(450, 800, { left: 0, right: 0 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toEqual(PHONE_PORTRAIT);

    setViewport(450, 400, { left: 0, right: 0 });
    expect(renderedForm()).toEqual(HIDDEN_AND_MENU);
  });

  it("folds an iPad's second tile the moment the viewport turns upright, before the screen does", () => {
    setMobileAppPlatform("ios");
    setScreenOrientation("landscape-primary");
    setViewport(1210, 834, { left: 0, right: 0 });
    render(<Probe openTiles={2} />);
    expect(renderedForm()).toMatchObject({ tiles: 2 });

    // 834 would fit two tiles beside a hidden sidebar; only the shape folds them.
    setViewport(834, 1210, { left: 0, right: 0 });
    expect(renderedForm()).toMatchObject({ tiles: 1 });

    rotateScreen("portrait-primary");
    expect(renderedForm()).toMatchObject({ tiles: 1 });

    setViewport(1210, 834, { left: 0, right: 0 });
    expect(renderedForm()).toMatchObject({ tiles: 2 });
  });

  it("re-answers when the person's strip choice changes", () => {
    setViewport(1133, 744, { left: 0, right: 0 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toEqual({
      level1: "expanded",
      level2: { column: 256 },
      tiles: 1,
      sidebarFits: true,
      sidebarStartsOpen: true,
    });

    act(() => {
      useSideTabStripStore.getState().setCollapsed(true);
    });
    expect(renderedForm()).toEqual({
      level1: "hidden",
      level2: { column: 256 },
      tiles: 1,
      sidebarFits: true,
      sidebarStartsOpen: true,
    });
  });

  it("follows strip choice while enabled and stays on the server snapshot while disabled", () => {
    setViewport(1133, 744, { left: 0, right: 0 });
    render(
      <>
        <ConditionalProbe id="enabled" openTiles={1} enabled />
        <ConditionalProbe id="disabled" openTiles={1} enabled={false} />
      </>,
    );

    expect(renderedConditionalForm("enabled")).toEqual({
      level1: "expanded",
      level2: { column: 256 },
      tiles: 1,
      sidebarFits: true,
      sidebarStartsOpen: true,
    });
    expect(renderedConditionalForm("disabled")).toEqual(PHONE_PORTRAIT);

    act(() => {
      useSideTabStripStore.getState().setCollapsed(true);
    });

    expect(renderedConditionalForm("enabled")).toEqual({
      level1: "hidden",
      level2: { column: 256 },
      tiles: 1,
      sidebarFits: true,
      sidebarStartsOpen: true,
    });
    expect(renderedConditionalForm("disabled")).toEqual(PHONE_PORTRAIT);
  });

  it("opens where it starts hidden until the app closes, leaving the kept choice alone", () => {
    setViewport(834, 1210, { left: 0, right: 0 });
    render(<Probe openTiles={1} />);
    expect(renderedForm()).toMatchObject({ level1: "hidden" });

    act(() => {
      useDockedSidebarStore.getState().setDocked(true);
    });
    expect(renderedForm()).toMatchObject({ level1: "expanded" });
    expect(useSideTabStripStore.getState().collapsed).toBe(false);
  });

  it("answers for the tiles the caller has open", () => {
    setViewport(832, 402, { left: 0, right: 0 });
    render(<Probe openTiles={2} />);
    expect(renderedForm()).toEqual({
      level1: "hidden",
      level2: "menu",
      tiles: 2,
      sidebarFits: false,
      sidebarStartsOpen: false,
    });
  });
});
