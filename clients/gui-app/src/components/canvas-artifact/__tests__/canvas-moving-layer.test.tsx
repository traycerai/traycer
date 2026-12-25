import {
  act,
  cleanup,
  render,
  type RenderResult,
} from "@testing-library/react";
import { useRef } from "react";
import { createPortal } from "react-dom";
import { toast, Toaster } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { CanvasMovingLayer } from "@/components/canvas-artifact/canvas-moving-layer";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { HOSTED_TILE_INSTANCE_ID_ATTRIBUTE } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useModalSurfaceContainment } from "@/components/layout/shell/use-modal-surface-containment";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  KEEPS_CANVAS_TOUCHES_ATTRIBUTE,
  setCanvasPageOpener,
  type CanvasPage,
} from "@/lib/canvas-page";

// jsdom has no popovers. This gives it `showPopover()`, before the layer's
// module asks whether popovers exist, and has a shown one match
// `:popover-open`.
vi.hoisted(() => {
  Object.defineProperty(HTMLElement.prototype, "showPopover", {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      const matches = Element.prototype.matches.bind(this);
      Object.defineProperty(this, "matches", {
        value: (selector: string) =>
          selector === ":popover-open" || matches(selector),
      });
    },
  });
});

/** The canvas page as the shell would hand it over, with a real document. */
function fakePage() {
  return {
    document: document.implementation.createHTMLDocument(),
    postToFrame: vi.fn<CanvasPage["postToFrame"]>(),
    setTouchAreas: vi.fn<CanvasPage["setTouchAreas"]>(),
    setSharpness: vi.fn<CanvasPage["setSharpness"]>(),
    close: vi.fn<CanvasPage["close"]>(),
  } satisfies CanvasPage;
}

function installPage() {
  const page = fakePage();
  const open = vi.fn(() => page);
  setCanvasPageOpener(open);
  return { page, open };
}

/** The app mounts everything inside `#root`; layers over it live outside. */
function appRoot(): HTMLElement {
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  return root;
}

interface Canvas {
  readonly id: string;
  readonly zoom: number;
}

/** What each canvas, by id, has told about being drawn in the canvas page. */
const drawnReports = new Map<string, Mock<(drawn: boolean) => void>>();

function drawnReportOf(id: string): Mock<(drawn: boolean) => void> {
  const existing = drawnReports.get(id);
  if (existing !== undefined) return existing;
  const report = vi.fn<(drawn: boolean) => void>();
  drawnReports.set(id, report);
  return report;
}

function canvases(shown: readonly Canvas[]) {
  return shown.map(({ id, zoom }) => (
    <div key={id} data-testid={`stage-${id}`}>
      <CanvasMovingLayer
        className="relative w-full"
        style={{ height: 300 }}
        zoom={zoom}
        onDrawnInCanvasPage={drawnReportOf(id)}
      >
        <span data-testid={`content-${id}`}>board</span>
      </CanvasMovingLayer>
    </div>
  ));
}

function stageOf(id: string): HTMLElement {
  const stage = document.querySelector<HTMLElement>(
    `[data-testid="stage-${id}"]`,
  );
  if (stage === null) throw new Error(`no stage ${id}`);
  return stage;
}

/** jsdom lays nothing out, so a real element is told where it is. */
function layOut(element: Element, rect: DOMRect): void {
  element.getBoundingClientRect = () => rect;
}

/** Gives a canvas's stage and hole a size, as a shown canvas has. */
function show(id: string, rect: DOMRect): void {
  const stage = stageOf(id);
  const hole = stage.firstElementChild;
  if (hole === null) throw new Error("no hole");
  layOut(stage, rect);
  layOut(hole, rect);
}

/** The app's page moved: the layer measures again on the next frame. */
function remeasure(): void {
  window.dispatchEvent(new Event("resize"));
  vi.advanceTimersToNextFrame();
}

/** A frame passes after whatever has just changed in the app's page. */
async function nextFrame(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(20));
}

/** Rules for boxes whose touches are decided by a class, as the app's are. */
function stylesheet(): void {
  const style = document.createElement("style");
  style.dataset.test = "";
  style.textContent =
    ".takes-touches { pointer-events: auto } .lets-through { pointer-events: none }";
  document.head.append(style);
}

/**
 * The navigation drawer's shape: a layer that stays mounted under `body`,
 * made modal by the app's own containment hook while open.
 */
function Drawer({ open }: { readonly open: boolean }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  useModalSurfaceContainment({
    active: open,
    layerRef,
    focusRef: scrimRef,
    onDismiss: () => undefined,
  });
  return createPortal(
    <div ref={layerRef}>
      <div
        ref={scrimRef}
        data-testid="scrim"
        className={open ? "takes-touches" : "lets-through"}
      />
    </div>,
    document.body,
  );
}

beforeEach(() => {
  drawnReports.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  // Lets the last release close the page before the next test opens one.
  vi.runAllTimers();
  setCanvasPageOpener(null);
  document.body.replaceChildren();
  document.body.removeAttribute("style");
  Reflect.deleteProperty(document.body, "getBoundingClientRect");
  document.head.querySelector("style[data-test]")?.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "inert");
  Reflect.deleteProperty(document, "querySelectorAll");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("<CanvasMovingLayer /> with no canvas page", () => {
  it("is one box in place, holding its children", () => {
    const root = appRoot();
    render(
      <CanvasMovingLayer
        className="relative w-full"
        style={{ height: 300 }}
        zoom={0.5}
        onDrawnInCanvasPage={() => undefined}
      >
        <span>board</span>
      </CanvasMovingLayer>,
      { container: root },
    );

    expect(root.innerHTML).toBe(
      '<div class="relative w-full" style="height: 300px;"><span>board</span></div>',
    );
    expect(document.body.children).toHaveLength(1);
  });
});

describe("<CanvasMovingLayer /> when the canvas page cannot open", () => {
  it("holds its children in the box in the app's page", () => {
    const open = vi.fn(() => null);
    setCanvasPageOpener(open);
    const root = appRoot();
    render(
      <CanvasMovingLayer
        className="relative w-full"
        style={{ height: 300 }}
        zoom={0.5}
        onDrawnInCanvasPage={() => undefined}
      >
        <span>board</span>
      </CanvasMovingLayer>,
      { container: root },
    );

    expect(open).toHaveBeenCalled();
    expect(root.innerHTML).toBe(
      '<div class="relative w-full" style="height: 300px;"><span>board</span></div>',
    );
    expect(document.body.children).toHaveLength(1);
  });
});

describe("<CanvasMovingLayer /> with a canvas page", () => {
  it("draws its children in the page and leaves an empty box of the same shape", () => {
    const { page } = installPage();
    const root = appRoot();
    const view = render(canvases([{ id: "a", zoom: 1 }]), { container: root });

    expect(stageOf("a").innerHTML).toBe(
      '<div class="relative w-full" style="height: 300px;"></div>',
    );
    const content = page.document.querySelector('[data-testid="content-a"]');
    expect(content?.parentElement?.className).toBe("relative w-full");
    expect(content?.parentElement?.style.height).toBe("300px");

    view.unmount();
    expect(page.document.body.children).toHaveLength(0);
  });

  it("tells a canvas it is drawn in the page, and nothing after it is gone", () => {
    installPage();
    const view = render(canvases([{ id: "a", zoom: 1 }]), {
      container: appRoot(),
    });
    expect(drawnReportOf("a")).toHaveBeenLastCalledWith(true);

    view.unmount();

    expect(drawnReportOf("a")).toHaveBeenLastCalledWith(true);
  });

  it("tells only the canvas whose page could not open that it is not drawn there", () => {
    const page = fakePage();
    setCanvasPageOpener(
      vi
        .fn<() => CanvasPage | null>()
        .mockReturnValueOnce(null)
        .mockReturnValueOnce(page)
        .mockReturnValue(null),
    );
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    render(canvases([{ id: "b", zoom: 1 }]), { container: appRoot() });

    expect(drawnReportOf("a")).toHaveBeenLastCalledWith(false);
    expect(drawnReportOf("b")).toHaveBeenLastCalledWith(true);
    expect(
      stageOf("a").querySelector('[data-testid="content-a"]'),
    ).not.toBeNull();
    expect(page.document.querySelector('[data-testid="content-a"]')).toBeNull();
    expect(
      page.document.querySelector('[data-testid="content-b"]'),
    ).not.toBeNull();
  });

  it("leaves the open page alone when a canvas that fell back to the app's page unmounts", () => {
    const page = fakePage();
    const open = vi
      .fn<() => CanvasPage | null>()
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(page)
      .mockReturnValue(null);
    setCanvasPageOpener(open);
    const first = render(canvases([{ id: "a", zoom: 1 }]), {
      container: appRoot(),
    });
    render(canvases([{ id: "b", zoom: 1 }]), { container: appRoot() });

    expect(() => first.unmount()).not.toThrow();
    // Well past the close; a shown canvas's clock never runs out.
    vi.advanceTimersByTime(1000);

    expect(
      page.document.querySelector('[data-testid="content-b"]'),
    ).not.toBeNull();
    expect(open).toHaveBeenCalledTimes(2);
    expect(page.close).not.toHaveBeenCalled();
  });

  it("opens one page for two canvases and closes it a task after the last goes", () => {
    const { page, open } = installPage();
    const first = { id: "a", zoom: 1 };
    const second = { id: "b", zoom: 1 };
    const view = render(canvases([first, second]), { container: appRoot() });
    expect(open).toHaveBeenCalledTimes(1);
    expect(
      page.document.querySelectorAll("[data-testid^=content-]"),
    ).toHaveLength(2);

    view.rerender(canvases([second]));
    // Well past the close; a shown canvas's clock never runs out.
    vi.advanceTimersByTime(1000);
    expect(page.close).not.toHaveBeenCalled();

    view.rerender(canvases([]));
    expect(page.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it("keeps the page for a canvas that remounts in the same task", () => {
    const { page, open } = installPage();
    const view = render(canvases([{ id: "a", zoom: 1 }]), {
      container: appRoot(),
    });

    view.rerender(canvases([{ id: "b", zoom: 1 }]));
    // Well past the close; a shown canvas's clock never runs out.
    vi.advanceTimersByTime(1000);

    expect(open).toHaveBeenCalledTimes(1);
    expect(page.close).not.toHaveBeenCalled();
    expect(
      page.document.querySelector('[data-testid="content-b"]'),
    ).not.toBeNull();
  });

  it("gives the page its stage's rectangle, less the controls that take touches over it", () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));

    const toolbar = document.createElement("div");
    layOut(toolbar, new DOMRect(10, 20, 300, 40));
    // A see-through overlay across the stage holding one live button.
    const overlay = document.createElement("div");
    overlay.style.pointerEvents = "none";
    layOut(overlay, new DOMRect(10, 20, 300, 400));
    const button = document.createElement("button");
    button.style.pointerEvents = "auto";
    layOut(button, new DOMRect(250, 370, 44, 44));
    overlay.append(button);
    stageOf("a").append(toolbar, overlay);
    // Layers the app raised outside `#root`: one over the stage, one clear of it.
    const toast = document.createElement("div");
    layOut(toast, new DOMRect(20, 300, 200, 50));
    const elsewhere = document.createElement("div");
    layOut(elsewhere, new DOMRect(10, 500, 200, 50));
    document.body.append(toast, elsewhere);

    remeasure();

    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 10, y: 20, width: 300, height: 400 }],
      [
        { x: 10, y: 20, width: 300, height: 40 },
        { x: 250, y: 370, width: 44, height: 44 },
        { x: 20, y: 300, width: 200, height: 50 },
      ],
    );
  });

  it("leaves a toast inside the app's root its own touches", async () => {
    const { page } = installPage();
    render(
      <>
        {canvases([{ id: "a", zoom: 1 }])}
        <Toaster />
      </>,
      { container: appRoot() },
    );
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();

    act(() => {
      toast("Saved");
      vi.advanceTimersByTime(100);
    });
    const shownToast = document.querySelector("[data-sonner-toast]");
    if (shownToast === null) throw new Error("no toast");
    layOut(shownToast, new DOMRect(20, 350, 280, 50));
    await act(() => vi.advanceTimersByTimeAsync(0));
    remeasure();

    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([
      { x: 20, y: 350, width: 280, height: 50 },
    ]);
  });

  it("gives up the whole stage while a modal layer holds the app's page", async () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();
    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 10, y: 20, width: 300, height: 400 }],
      [],
    );

    document.body.style.pointerEvents = "none";
    // The layer notices the change to the body by itself.
    await vi.advanceTimersToNextTimerAsync();

    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 10, y: 20, width: 300, height: 400 }],
      [{ x: 10, y: 20, width: 300, height: 400 }],
    );
  });

  it("gives up the whole stage while a layer keeps canvas touches in the app page", async () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();

    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 10, y: 20, width: 300, height: 400 }],
      [],
    );

    const layer = document.createElement("div");
    layer.setAttribute(KEEPS_CANVAS_TOUCHES_ATTRIBUTE, "");
    document.body.append(layer);
    await nextFrame();

    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 10, y: 20, width: 300, height: 400 }],
      [{ x: 10, y: 20, width: 300, height: 400 }],
    );

    layer.remove();
    await nextFrame();

    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 10, y: 20, width: 300, height: 400 }],
      [],
    );
  });

  it("leaves a menu portalled into the canvas's surface its own touches", () => {
    const { page } = installPage();
    const surface = document.createElement("div");
    appRoot().append(surface);
    const menu = (open: boolean) => (
      <>
        {canvases([{ id: "a", zoom: 1 }])}
        <DropdownMenu modal={false} open={open}>
          <DropdownMenuTrigger>Choose board</DropdownMenuTrigger>
          <DropdownMenuContent container={surface}>
            <DropdownMenuItem>Second board</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    );
    const view = render(menu(false), { container: surface });
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();

    view.rerender(menu(true));
    const content = document.querySelector('[role="menu"]');
    const wrapper = content?.parentElement;
    if (!content || !wrapper) throw new Error("no menu");
    expect(wrapper.parentElement).toBe(surface);
    layOut(wrapper, new DOMRect(40, 60, 160, 90));
    layOut(content, new DOMRect(40, 60, 160, 90));
    remeasure();

    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([
      { x: 40, y: 60, width: 160, height: 90 },
    ]);
  });

  /** A box kept over the canvas, with a control in it. */
  function retainOverCanvas() {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));
    const retained = document.createElement("div");
    const control = document.createElement("button");
    layOut(control, new DOMRect(20, 40, 100, 40));
    retained.append(control);
    document.body.append(retained);
    return { page, retained };
  }

  it.each([
    { how: "display: none", attribute: "style", value: "display: none" },
    {
      how: "visibility: hidden",
      attribute: "style",
      value: "visibility: hidden",
    },
    { how: "inert", attribute: "inert", value: "" },
  ])(
    "gives up no touches to what is inside a box that is $how",
    ({ attribute, value }) => {
      const { page, retained } = retainOverCanvas();
      retained.setAttribute(attribute, value);

      remeasure();

      expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([]);
    },
  );

  it("gives up touches to a hosted chat only while it is shown", () => {
    const { page, retained } = retainOverCanvas();
    retained.setAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE, "chat-1");
    retained.setAttribute("aria-hidden", "false");
    remeasure();
    expect(page.setTouchAreas.mock.lastCall?.[1]).toHaveLength(1);

    retained.setAttribute("aria-hidden", "true");
    remeasure();
    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([]);
  });

  it("cuts a box to the stage, and finds one placed over it from off the stage", () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));
    const partly = document.createElement("div");
    layOut(partly, new DOMRect(-50, 0, 100, 100));
    const offStage = document.createElement("div");
    layOut(offStage, new DOMRect(500, 0, 100, 100));
    const placedOver = document.createElement("div");
    layOut(placedOver, new DOMRect(100, 200, 50, 50));
    offStage.append(placedOver);
    document.body.append(partly, offStage);

    remeasure();

    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([
      { x: 10, y: 20, width: 40, height: 80 },
      { x: 100, y: 200, width: 50, height: 50 },
    ]);
  });

  it("follows a drawer that opens and closes twice over a settled canvas", async () => {
    // jsdom keeps `inert` as a bare property; a browser reflects it.
    Object.defineProperty(HTMLElement.prototype, "inert", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("inert");
      },
      set(this: HTMLElement, value: boolean) {
        this.toggleAttribute("inert", value);
      },
    });
    const { page } = installPage();
    stylesheet();
    const root = appRoot();
    const app = (open: boolean) => (
      <>
        {canvases([{ id: "a", zoom: 1 }])}
        <Drawer open={open} />
      </>
    );
    const view = render(app(false), { container: root });
    show("a", new DOMRect(10, 20, 300, 400));
    const scrim = document.querySelector('[data-testid="scrim"]');
    if (scrim === null) throw new Error("no scrim");
    // Narrower than the stage, so only the app root going inert, and not the
    // scrim's own box, can hand the app the whole of it.
    layOut(scrim, new DOMRect(0, 0, 200, 800));
    remeasure();
    await nextFrame();
    const whole = [{ x: 10, y: 20, width: 300, height: 400 }];
    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([]);

    for (const open of [true, false, true, false]) {
      view.rerender(app(open));
      await nextFrame();
      expect(root.hasAttribute("inert")).toBe(open);
      expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual(open ? whole : []);
    }
  });

  it("follows a mounted box whose class changes whether it takes touches", async () => {
    const { page } = installPage();
    stylesheet();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));
    const overlay = document.createElement("div");
    overlay.className = "lets-through";
    layOut(overlay, new DOMRect(20, 40, 100, 50));
    document.body.append(overlay);
    remeasure();
    await nextFrame();
    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([]);

    overlay.className = "takes-touches";
    await nextFrame();
    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([
      { x: 20, y: 40, width: 100, height: 50 },
    ]);

    overlay.className = "lets-through";
    await nextFrame();
    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([]);
  });

  it("changes only the sharpness on a zoom, measuring nothing", async () => {
    const { page } = installPage();
    const view = render(canvases([{ id: "a", zoom: 1 }]), {
      container: appRoot(),
    });
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();
    await nextFrame();
    const measured = vi.fn(() => new DOMRect(10, 20, 300, 400));
    stageOf("a").getBoundingClientRect = measured;
    const styled = vi.spyOn(window, "getComputedStyle");
    page.setTouchAreas.mockClear();

    view.rerender(canvases([{ id: "a", zoom: 0.5 }]));
    await nextFrame();

    expect(page.setSharpness.mock.lastCall?.[0]).toBeCloseTo(0.4);
    expect(measured).not.toHaveBeenCalled();
    expect(styled).not.toHaveBeenCalled();
    expect(page.setTouchAreas).not.toHaveBeenCalled();
    styled.mockRestore();
  });

  it("sends touch areas once for each change, and none for a measure that finds none", () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();
    page.setTouchAreas.mockClear();

    show("a", new DOMRect(10, 60, 300, 360));
    remeasure();
    remeasure();
    expect(page.setTouchAreas.mock.calls).toEqual([
      [[{ x: 10, y: 60, width: 300, height: 360 }], []],
    ]);
    page.setTouchAreas.mockClear();

    show("a", new DOMRect(0, 0, 0, 0));
    remeasure();
    remeasure();
    expect(page.setTouchAreas.mock.calls).toEqual([[[], []]]);
  });

  it("sends no touch areas when one of two canvases changes only its zoom", () => {
    const { page } = installPage();
    const second = { id: "b", zoom: 0.25 };
    const view = render(canvases([{ id: "a", zoom: 0.25 }, second]), {
      container: appRoot(),
    });
    show("a", new DOMRect(0, 0, 300, 200));
    show("b", new DOMRect(0, 200, 300, 200));
    remeasure();
    page.setTouchAreas.mockClear();

    view.rerender(canvases([{ id: "a", zoom: 0.5 }, second]));

    expect(page.setSharpness.mock.lastCall?.[0]).toBeCloseTo(0.4);
    expect(page.setTouchAreas).not.toHaveBeenCalled();
  });

  it.each([
    {
      dialogs: "a raised dialog without the canvas",
      raised: true,
      holds: false,
      blocks: true,
    },
    {
      dialogs: "an open inline dialog without the canvas",
      raised: false,
      holds: false,
      blocks: false,
    },
    {
      dialogs: "a raised dialog holding the canvas",
      raised: true,
      holds: true,
      blocks: false,
    },
  ])(
    "with $dialogs, on a WebKit without :modal, takes the right touches",
    ({ raised, holds, blocks }) => {
      // iOS 15.5 throws on the selector, whether or not a dialog exists.
      Object.defineProperty(document, "querySelectorAll", {
        configurable: true,
        value: (selector: string) => {
          if (selector.includes(":modal"))
            throw new DOMException(selector, "SyntaxError");
          return document.documentElement.querySelectorAll(selector);
        },
      });
      const { page } = installPage();
      const root = appRoot();
      const dialog = document.createElement("dialog");
      dialog.open = true;
      if (raised) dialog.setAttribute("aria-modal", "true");
      root.append(dialog);
      const container = document.createElement("div");
      (holds ? dialog : root).append(container);
      render(canvases([{ id: "a", zoom: 1 }]), { container });
      show("a", new DOMRect(10, 20, 300, 400));

      remeasure();

      const stage = { x: 10, y: 20, width: 300, height: 400 };
      expect(page.setTouchAreas).toHaveBeenLastCalledWith(
        [stage],
        blocks ? [stage] : [],
      );
    },
  );

  it("closes the page though a canvas left with a measurement still queued", () => {
    const { page } = installPage();
    const first = { id: "a", zoom: 1 };
    const second = { id: "b", zoom: 1 };
    const view = render(canvases([first, second]), { container: appRoot() });
    show("a", new DOMRect(0, 0, 300, 200));
    show("b", new DOMRect(0, 200, 300, 200));
    remeasure();

    window.dispatchEvent(new Event("resize"));
    view.rerender(canvases([{ id: "a", zoom: 0.5 }, second]));
    view.rerender(canvases([second]));
    vi.advanceTimersToNextFrame();
    view.rerender(canvases([]));
    vi.advanceTimersByTime(0);

    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    { scope: "canvas-token-scope", scoped: true },
    { scope: "plain", scoped: false },
  ])(
    "gives its box the canvas palette only inside one ($scope)",
    ({ scope, scoped }) => {
      const { page } = installPage();
      render(<div className={scope}>{canvases([{ id: "a", zoom: 1 }])}</div>, {
        container: appRoot(),
      });

      expect(
        page.document.body.firstElementChild?.classList.contains(
          "canvas-token-scope",
        ),
      ).toBe(scoped);
    },
  );

  it.each([
    { hidden: "its pane is not visible", pane: false, tab: true },
    { hidden: "its tab is not selected", pane: true, tab: false },
  ])(
    "claims nothing and measures nothing while $hidden",
    async ({ pane, tab }) => {
      const { page } = installPage();
      const canvas = (paneVisible: boolean, tabSelected: boolean) => (
        <PaneVisibilityContext value={paneVisible}>
          <TabBodySelectedContext value={tabSelected}>
            {canvases([{ id: "a", zoom: 1 }])}
          </TabBodySelectedContext>
        </PaneVisibilityContext>
      );
      const view = render(canvas(pane, tab), { container: appRoot() });
      show("a", new DOMRect(10, 20, 300, 400));
      const measured = vi.fn(() => new DOMRect(10, 20, 300, 400));
      stageOf("a").getBoundingClientRect = measured;
      const changeTheApp = async (): Promise<void> => {
        document.body.append(document.createElement("div"));
        await vi.advanceTimersByTimeAsync(1000);
      };

      await changeTheApp();
      expect(measured).not.toHaveBeenCalled();
      expect(page.setTouchAreas).not.toHaveBeenCalled();

      view.rerender(canvas(true, true));
      expect(page.setTouchAreas.mock.lastCall?.[0]).toEqual([
        { x: 10, y: 20, width: 300, height: 400 },
      ]);

      view.rerender(canvas(pane, tab));
      expect(page.setTouchAreas).toHaveBeenLastCalledWith([], []);
      measured.mockClear();
      await changeTheApp();
      expect(measured).not.toHaveBeenCalled();
    },
  );

  it("takes no touches once its canvas is hidden", () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    expect(page.setTouchAreas).not.toHaveBeenCalled();
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();
    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 10, y: 20, width: 300, height: 400 }],
      [],
    );

    show("a", new DOMRect(0, 0, 0, 0));
    remeasure();

    expect(page.setTouchAreas).toHaveBeenLastCalledWith([], []);
  });

  it.each([
    { zoom: 2, sharpness: 1 },
    { zoom: 1, sharpness: 1 },
    { zoom: 0.999, sharpness: 0.998 },
    { zoom: 0.9, sharpness: 0.81 },
    { zoom: 0.8, sharpness: 0.64 },
    { zoom: 0.6, sharpness: 0.48 },
    { zoom: 0.3, sharpness: 0.24 },
    { zoom: 0.01, sharpness: 0.1 },
  ])("asks for sharpness $sharpness at zoom $zoom", ({ zoom, sharpness }) => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom }]), { container: appRoot() });
    show("a", new DOMRect(0, 0, 300, 400));

    remeasure();

    expect(page.setSharpness.mock.lastCall?.[0]).toBeCloseTo(sharpness, 3);
  });

  it("never asks for less sharpness as the zoom rises", () => {
    const { page } = installPage();
    const view = render(canvases([{ id: "a", zoom: 0.05 }]), {
      container: appRoot(),
    });
    show("a", new DOMRect(0, 0, 300, 400));
    remeasure();
    const asked: number[] = [];

    // 5% to 120%, half a percent at a time.
    for (let step = 10; step <= 240; step += 1) {
      view.rerender(canvases([{ id: "a", zoom: step / 200 }]));
      const sharpness = page.setSharpness.mock.lastCall?.[0];
      if (sharpness === undefined) throw new Error("no sharpness asked for");
      asked.push(sharpness);
    }

    expect(asked).toEqual([...asked].sort((a, b) => a - b));
    expect(asked.at(0)).toBeCloseTo(0.1, 3);
    expect(asked.at(-1)).toBe(1);
  });

  it("paints for the sharpest canvas shown, and takes touches for all of them", () => {
    const { page } = installPage();
    const far = { id: "a", zoom: 0.25 };
    const near = { id: "b", zoom: 0.6 };
    const view = render(canvases([far, near]), { container: appRoot() });
    show("a", new DOMRect(0, 0, 300, 200));
    show("b", new DOMRect(0, 200, 300, 200));
    remeasure();

    expect(page.setSharpness.mock.lastCall?.[0]).toBeCloseTo(0.48);
    expect(page.setTouchAreas.mock.lastCall?.[0]).toEqual([
      { x: 0, y: 0, width: 300, height: 200 },
      { x: 0, y: 200, width: 300, height: 200 },
    ]);

    view.rerender(canvases([far]));

    expect(page.setSharpness.mock.lastCall?.[0]).toBeCloseTo(0.2);
    expect(page.setTouchAreas.mock.lastCall?.[0]).toEqual([
      { x: 0, y: 0, width: 300, height: 200 },
    ]);
  });
});

/** jsdom scrolls nothing, so a real element is given a position to keep. */
function scrollable(element: Element): void {
  for (const side of ["scrollLeft", "scrollTop"])
    Object.defineProperty(element, side, { writable: true, value: 0 });
}

/** The scroll event a browser sends after a box's position changes. */
function scrolled(element: Element): void {
  element.dispatchEvent(new Event("scroll"));
}

/**
 * A canvas whose stage scrolls a board twice its height, as a fullscreen
 * board filling the width does, and the box showing that stage in the page.
 */
function scrollingCanvas() {
  const { page } = installPage();
  render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
  const stage = stageOf("a");
  stage.style.overflowY = "auto";
  const hole = stage.firstElementChild;
  const box = page.document.body.firstElementChild;
  if (hole === null || !(box instanceof HTMLElement))
    throw new Error("no canvas");
  scrollable(stage);
  scrollable(box);
  layOut(stage, new DOMRect(10, 20, 300, 400));
  layOut(hole, new DOMRect(10, 20, 300, 800));
  remeasure();
  return { stage, hole, box };
}

describe("<CanvasMovingLayer /> over a stage that scrolls", () => {
  it("shows a box that scrolls like the stage, holding the board where the stage's content has it", () => {
    const { stage, hole, box } = scrollingCanvas();
    expect(box.style.overflowY).toBe("auto");

    stage.scrollTop = 120;
    layOut(hole, new DOMRect(10, -100, 300, 800));
    remeasure();

    const content = box.firstElementChild;
    if (!(content instanceof HTMLElement)) throw new Error("no content");
    expect(content.style.top).toBe("0px");
    expect(content.style.height).toBe("800px");
  });

  it("scrolls the box when the canvas scrolls its stage, back to the top too", () => {
    const { stage, box } = scrollingCanvas();

    stage.scrollTop = 120;
    scrolled(stage);
    expect(box.scrollTop).toBe(120);
    scrolled(box);

    stage.scrollTop = 0;
    scrolled(stage);
    expect(box.scrollTop).toBe(0);
  });

  it("scrolls the stage when a finger scrolls the box", () => {
    const { stage, box } = scrollingCanvas();

    box.scrollTop = 80;
    scrolled(box);

    expect(stage.scrollTop).toBe(80);
  });

  it("does not pull back a box that moved on before the stage's echo arrived", () => {
    const { stage, box } = scrollingCanvas();
    box.scrollTop = 80;
    scrolled(box);

    // Mid-fling: the box is further on, its own event not yet sent.
    box.scrollTop = 140;
    scrolled(stage);
    expect(box.scrollTop).toBe(140);

    scrolled(box);
    expect(stage.scrollTop).toBe(140);
  });
});

/** What a canvas reads from a wheel. */
const WHEEL = {
  deltaX: 3,
  deltaY: -40,
  deltaZ: 2,
  deltaMode: 1,
  clientX: 120,
  clientY: 240,
  screenX: 130,
  screenY: 290,
  ctrlKey: true,
  shiftKey: true,
  altKey: true,
  metaKey: true,
};

/**
 * A canvas whose stage hears wheels on the way down, as the editor's does,
 * and a way to wheel over its board in the page.
 */
function wheeledCanvas(heard: (event: WheelEvent) => void) {
  const { page } = installPage();
  const view = render(canvases([{ id: "a", zoom: 1 }]), {
    container: appRoot(),
  });
  stageOf("a").addEventListener("wheel", heard, {
    capture: true,
    passive: false,
  });
  const board = page.document.querySelector('[data-testid="content-a"]');
  if (board === null) throw new Error("no board");
  const wheel = (): WheelEvent => {
    const event = new WheelEvent("wheel", {
      ...WHEEL,
      bubbles: true,
      cancelable: true,
    });
    board.dispatchEvent(event);
    return event;
  };
  return { view, wheel, board };
}

describe("<CanvasMovingLayer /> wheeled in the canvas page", () => {
  it("hands the same wheel to the stage in the app's page", () => {
    const heard = vi.fn<(event: WheelEvent) => void>();
    const { wheel } = wheeledCanvas(heard);

    const original = wheel();

    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.lastCall?.[0]).toMatchObject(WHEEL);
    expect(original.defaultPrevented).toBe(false);
  });

  it("cancels the page's wheel when the stage cancels the handed one", () => {
    const { wheel } = wheeledCanvas((event) => event.preventDefault());

    expect(wheel().defaultPrevented).toBe(true);
  });

  it.each([
    { stage: "takes", takes: true, goesOn: 0 },
    { stage: "leaves", takes: false, goesOn: 1 },
  ])(
    "lets a wheel go on in the canvas page only if the stage did not take it: it $stage",
    ({ takes, goesOn }) => {
      const { wheel, board } = wheeledCanvas((event) => {
        if (takes) event.preventDefault();
      });
      // Where React Flow listens: below the box, in the canvas page.
      const below = vi.fn();
      board.addEventListener("wheel", below);

      const original = wheel();

      expect(below).toHaveBeenCalledTimes(goesOn);
      expect(original.defaultPrevented).toBe(takes);
    },
  );

  it("hands nothing on once the canvas is gone", () => {
    const heard = vi.fn<(event: WheelEvent) => void>();
    const { view, wheel } = wheeledCanvas(heard);

    view.unmount();
    wheel();

    expect(heard).not.toHaveBeenCalled();
  });
});

/** A box of the app's page as WebKit would style it and lay it out. */
function appBox(
  tag: string,
  style: string,
  rect: DOMRect,
  children: readonly HTMLElement[],
): HTMLElement {
  const element = document.createElement(tag);
  element.style.cssText = style;
  layOut(element, rect);
  element.append(...children);
  return element;
}

/** Spans x 200 to 500 and y 100 to 500. */
const CLIPPING_STAGE = new DOMRect(200, 100, 300, 400);
/** A box ending where the stage begins, and content running on from it. */
const ABOVE = new DOMRect(200, 0, 300, 100);
const RUNNING_DOWN = new DOMRect(200, 0, 300, 900);
const OVER = new DOMRect(250, 200, 100, 40);
const OVER_AREA = { x: 250, y: 200, width: 100, height: 40 };

describe("<CanvasMovingLayer /> with the app's page clipping what it holds", () => {
  it.each([
    {
      what: "a long code line scrolled inside a pre beside the stage",
      build: () =>
        appBox(
          "pre",
          "overflow-x: auto; overflow-y: auto",
          new DOMRect(0, 100, 200, 40),
          [appBox("code", "", new DOMRect(0, 100, 900, 20), [])],
        ),
      claimed: [],
    },
    {
      what: "a scroller's content running on under the stage",
      build: () =>
        appBox("div", "overflow-x: auto; overflow-y: auto", ABOVE, [
          appBox("div", "", RUNNING_DOWN, []),
        ]),
      claimed: [],
    },
    {
      what: "a row placed in a positioned scroller and scrolled away",
      build: () =>
        appBox(
          "div",
          "position: relative; overflow-x: auto; overflow-y: auto",
          ABOVE,
          [appBox("div", "position: absolute", OVER, [])],
        ),
      claimed: [],
    },
    {
      what: "an absolute box escaping a scroller that is not positioned",
      build: () =>
        appBox("div", "position: relative", ABOVE, [
          appBox("div", "overflow-x: auto; overflow-y: auto", ABOVE, [
            appBox("div", "position: absolute", OVER, []),
          ]),
        ]),
      claimed: [OVER_AREA],
    },
    {
      what: "a fixed box inside a clipping box",
      build: () =>
        appBox(
          "div",
          "position: relative; overflow-x: hidden; overflow-y: hidden",
          ABOVE,
          [appBox("div", "position: fixed", OVER, [])],
        ),
      claimed: [OVER_AREA],
    },
    {
      what: "content running down from a box that clips only across",
      build: () =>
        appBox(
          "div",
          "overflow-x: clip; overflow-y: visible",
          new DOMRect(200, 0, 100, 100),
          [appBox("div", "", RUNNING_DOWN, [])],
        ),
      claimed: [{ x: 200, y: 100, width: 100, height: 400 }],
    },
    {
      what: "a child of a box with overflow but no box of its own",
      build: () =>
        appBox(
          "div",
          "display: contents; overflow-x: hidden; overflow-y: hidden",
          new DOMRect(0, 0, 0, 0),
          [appBox("div", "", OVER, [])],
        ),
      claimed: [OVER_AREA],
    },
    {
      what: "a box partly hidden by the box clipping it",
      build: () =>
        appBox(
          "div",
          "pointer-events: none; overflow-x: hidden; overflow-y: hidden",
          new DOMRect(200, 100, 150, 80),
          [
            appBox(
              "div",
              "pointer-events: auto",
              new DOMRect(250, 60, 300, 300),
              [],
            ),
          ],
        ),
      claimed: [{ x: 250, y: 100, width: 100, height: 80 }],
    },
    {
      what: "a card over the stage, but not the close button's strip above it",
      build: () =>
        appBox("div", "", OVER, [
          // Starts 4 px above the card; that strip goes to the canvas.
          appBox("button", "", new DOMRect(250, 196, 20, 20), []),
        ]),
      claimed: [OVER_AREA],
    },
    {
      what: "a box just short of the stage",
      build: () => appBox("div", "", new DOMRect(200, 50, 300, 45), []),
      claimed: [],
    },
  ])("gives the app's page what shows of $what", ({ build, claimed }) => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", CLIPPING_STAGE);
    document.body.append(build());

    remeasure();

    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual(claimed);
  });
});

describe("<CanvasMovingLayer /> beside a control", () => {
  it("leaves the canvas a point just below the control", () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", CLIPPING_STAGE);
    document.body.append(appBox("button", "", OVER, []));

    remeasure();

    // 8 px under the control, where a pan may start.
    const point = { x: 300, y: OVER.bottom + 8 };
    const exclusions = page.setTouchAreas.mock.lastCall?.[1] ?? [];
    expect(exclusions).toHaveLength(1);
    expect(
      exclusions.filter(
        (area) =>
          point.x >= area.x &&
          point.x < area.x + area.width &&
          point.y >= area.y &&
          point.y < area.y + area.height,
      ),
    ).toEqual([]);
  });
});

describe("<CanvasMovingLayer /> under a body that hides its overflow", () => {
  it("cuts nothing by body, whose overflow the browser hands to the screen", () => {
    const { page } = installPage();
    const root = appRoot();
    render(canvases([{ id: "a", zoom: 1 }]), { container: root });
    show("a", CLIPPING_STAGE);
    document.body.style.overflow = "hidden";
    // Shorter than the screen: it ends above the box below.
    layOut(document.body, new DOMRect(0, 0, 600, 150));
    root.append(appBox("div", "", OVER, []));

    remeasure();

    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([OVER_AREA]);
  });
});

/**
 * An MCP App's full screen: a manual popover over the stage, inside a chat
 * row that clips and lies off it.
 */
function popoverInClippedRow() {
  const popover = appBox(
    "div",
    "display: block; position: relative",
    CLIPPING_STAGE,
    [],
  );
  popover.setAttribute("popover", "manual");
  const row = appBox("div", "overflow-x: hidden; overflow-y: hidden", ABOVE, [
    popover,
  ]);
  return { row, popover };
}

describe("<CanvasMovingLayer /> under a box in the top layer", () => {
  it("claims a shown popover that the row around it would clip", () => {
    const { page } = installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", CLIPPING_STAGE);
    const { row, popover } = popoverInClippedRow();
    document.body.append(row);
    popover.showPopover();

    remeasure();

    expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([
      { x: 200, y: 100, width: 300, height: 400 },
    ]);
  });

  it("never asks about popovers where there are none", async () => {
    // iOS before 17: no `showPopover`, and the selector throws.
    Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
    vi.resetModules();
    const layer =
      await import("@/components/canvas-artifact/canvas-moving-layer");
    const seam = await import("@/lib/canvas-page");
    const page = fakePage();
    seam.setCanvasPageOpener(() => page);
    const { row, popover } = popoverInClippedRow();
    const asked: string[] = [];
    Object.defineProperty(popover, "matches", {
      value: (selector: string) => {
        asked.push(selector);
        throw new DOMException(selector, "SyntaxError");
      },
    });
    render(
      <div data-testid="stage-a">
        <layer.CanvasMovingLayer
          className=""
          style={{}}
          zoom={1}
          onDrawnInCanvasPage={() => undefined}
        >
          board
        </layer.CanvasMovingLayer>
      </div>,
      { container: appRoot() },
    );
    show("a", CLIPPING_STAGE);
    document.body.append(row);

    remeasure();

    expect(asked).toEqual([]);
    expect(page.setTouchAreas).toHaveBeenLastCalledWith(
      [{ x: 200, y: 100, width: 300, height: 400 }],
      [],
    );
    cleanup();
    vi.runAllTimers();
  });

  it.each([
    { state: "raised", raised: true, claimed: [OVER_AREA] },
    { state: "open in place", raised: false, claimed: [] },
  ])(
    "cuts the toolbar of a dialog holding the canvas only while it is $state",
    ({ raised, claimed }) => {
      const { page } = installPage();
      const container = document.createElement("div");
      const dialog = appBox("dialog", "", CLIPPING_STAGE, [
        container,
        appBox("div", "", OVER, []),
      ]);
      dialog.setAttribute("open", "");
      if (raised) dialog.setAttribute("aria-modal", "true");
      // The tile's box ends where the toolbar begins. It is positioned, so it
      // clips the dialog's own absolute placement too.
      appRoot().append(
        appBox(
          "div",
          "position: relative; overflow-x: hidden; overflow-y: hidden",
          new DOMRect(200, 100, 300, 100),
          [dialog],
        ),
      );
      render(canvases([{ id: "a", zoom: 1 }]), { container });
      show("a", CLIPPING_STAGE);

      remeasure();

      expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual(claimed);
    },
  );
});

/**
 * A canvas with a toolbar over its stage, a moment after the map's clock has
 * ticked, so nothing but what the test does can measure for the next 200 ms.
 */
async function settledToolbar() {
  const sizeChanges: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe(element: Element): void {
        if (element.getAttribute("data-testid") === "stage-a")
          sizeChanges.push(this.callback);
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const { page } = installPage();
  const mounted = Date.now();
  const view = render(canvases([{ id: "a", zoom: 1 }]), {
    container: appRoot(),
  });
  show("a", CLIPPING_STAGE);
  const toolbar = appBox("div", "", new DOMRect(200, 100, 100, 30), []);
  stageOf("a").append(toolbar);
  remeasure();
  await act(() => vi.advanceTimersByTimeAsync(260 - (Date.now() - mounted)));
  expect(page.setTouchAreas.mock.lastCall?.[1]).toEqual([
    { x: 200, y: 100, width: 100, height: 30 },
  ]);
  page.setTouchAreas.mockClear();
  /** The toolbar widens, as when a font swaps in. */
  const widen = (): void => {
    layOut(toolbar, new DOMRect(200, 100, 300, 30));
  };
  const widened = [{ x: 200, y: 100, width: 300, height: 30 }];
  return { page, view, toolbar, widen, widened, sizeChanges };
}

describe("<CanvasMovingLayer /> making its touch map", () => {
  it.each([
    { told: "nothing says so", tell: () => undefined },
    {
      told: "only a scroll says so",
      tell: () => document.body.dispatchEvent(new Event("scroll")),
    },
  ])(
    "finds a box that moved within the clock's 250 ms when $told",
    async ({ tell }) => {
      const canvas = await settledToolbar();

      canvas.widen();
      tell();
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(canvas.page.setTouchAreas).not.toHaveBeenCalled();

      await act(() => vi.advanceTimersByTimeAsync(60));
      expect(canvas.page.setTouchAreas.mock.lastCall?.[1]).toEqual(
        canvas.widened,
      );
    },
  );

  it("takes a change to the app's DOM in the next frame", async () => {
    const canvas = await settledToolbar();

    canvas.widen();
    document.body.className = "layer-open";
    await nextFrame();

    expect(canvas.page.setTouchAreas.mock.lastCall?.[1]).toEqual(
      canvas.widened,
    );
    document.body.removeAttribute("class");
  });

  it("leaves a change inside a box marked for the clock to the clock", async () => {
    const canvas = await settledToolbar();
    const readout = document.createElement("button");
    readout.setAttribute("data-touch-map-on-clock", "");
    readout.textContent = "60%";
    appRoot().append(readout);
    await nextFrame();
    canvas.page.setTouchAreas.mockClear();

    canvas.widen();
    readout.textContent = "42%";
    await nextFrame();
    expect(canvas.page.setTouchAreas).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(260));
    expect(canvas.page.setTouchAreas.mock.lastCall?.[1]).toEqual(
      canvas.widened,
    );
  });

  it("takes a change of the stage's size in the next frame", async () => {
    const canvas = await settledToolbar();

    canvas.widen();
    for (const changed of canvas.sizeChanges) changed();
    await nextFrame();

    expect(canvas.page.setTouchAreas.mock.lastCall?.[1]).toEqual(
      canvas.widened,
    );
  });

  it("stops measuring once the canvas is removed", async () => {
    const canvas = await settledToolbar();
    const measured = vi.fn(() => CLIPPING_STAGE);
    stageOf("a").getBoundingClientRect = measured;

    canvas.view.unmount();
    await act(() => vi.advanceTimersByTimeAsync(1000));

    expect(measured).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

const HOLDS_HOLE = "data-holds-canvas-hole";

function boxesHoldingHoles(): Element[] {
  return [...document.querySelectorAll(`[${HOLDS_HOLE}]`)];
}

function ancestorsOf(element: Element): Element[] {
  const ancestors: Element[] = [];
  for (let box = element.parentElement; box !== null; box = box.parentElement)
    ancestors.push(box);
  return ancestors;
}

function holeOf(id: string): Element {
  const hole = stageOf(id).firstElementChild;
  if (hole === null) throw new Error(`no hole in ${id}`);
  return hole;
}

/** Shows a canvas in a box of its own under the app's root. */
function showInOwnParent(root: HTMLElement, id: string) {
  const parent = document.createElement("section");
  root.append(parent);
  const view = render(canvases([{ id, zoom: 1 }]), { container: parent });
  show(id, new DOMRect(10, 20, 300, 400));
  return { parent, view };
}

const WAYS_TO_STOP = [
  {
    how: "hidden",
    stop: (_view: RenderResult, id: string) => {
      show(id, new DOMRect(0, 0, 0, 0));
      remeasure();
    },
  },
  {
    how: "unmounted",
    stop: (view: RenderResult) => view.unmount(),
  },
];

describe("<CanvasMovingLayer /> marking the boxes that hold its hole", () => {
  it("marks every box above the hole of a shown canvas, and nothing else", () => {
    installPage();
    const root = appRoot();
    const beside = document.createElement("div");
    root.append(beside);
    render(canvases([{ id: "a", zoom: 1 }]), { container: root });
    show("a", new DOMRect(10, 20, 300, 400));

    remeasure();

    const hole = holeOf("a");
    expect(hole.hasAttribute("data-canvas-hole")).toBe(true);
    expect(ancestorsOf(hole)).toContain(document.documentElement);
    expect(new Set(boxesHoldingHoles())).toEqual(new Set(ancestorsOf(hole)));
    expect(beside.hasAttribute(HOLDS_HOLE)).toBe(false);
  });

  it.each(WAYS_TO_STOP)(
    "leaves no box marked once its canvas is $how",
    ({ stop }) => {
      installPage();
      const view = render(canvases([{ id: "a", zoom: 1 }]), {
        container: appRoot(),
      });
      show("a", new DOMRect(10, 20, 300, 400));
      remeasure();
      expect(boxesHoldingHoles()).not.toEqual([]);

      stop(view, "a");

      expect(boxesHoldingHoles()).toEqual([]);
    },
  );

  it.each(WAYS_TO_STOP)(
    "keeps the boxes two canvases share marked, and clears the other's own, once one is $how",
    ({ stop }) => {
      installPage();
      const root = appRoot();
      const first = showInOwnParent(root, "a");
      const second = showInOwnParent(root, "b");
      remeasure();
      expect(first.parent.hasAttribute(HOLDS_HOLE)).toBe(true);

      stop(first.view, "a");

      for (const shared of [root, document.body, document.documentElement])
        expect(shared.hasAttribute(HOLDS_HOLE)).toBe(true);
      expect(second.parent.hasAttribute(HOLDS_HOLE)).toBe(true);
      expect(stageOf("b").hasAttribute(HOLDS_HOLE)).toBe(true);
      expect(first.parent.hasAttribute(HOLDS_HOLE)).toBe(false);
    },
  );

  it("writes no mark when a measurement changes nothing", () => {
    installPage();
    render(canvases([{ id: "a", zoom: 1 }]), { container: appRoot() });
    show("a", new DOMRect(10, 20, 300, 400));
    remeasure();
    const measured = vi.fn(() => new DOMRect(10, 20, 300, 400));
    stageOf("a").getBoundingClientRect = measured;
    const marks = new MutationObserver(() => undefined);
    marks.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [HOLDS_HOLE],
      subtree: true,
    });

    remeasure();

    expect(measured).toHaveBeenCalled();
    expect(marks.takeRecords()).toEqual([]);
    marks.disconnect();
  });
});
