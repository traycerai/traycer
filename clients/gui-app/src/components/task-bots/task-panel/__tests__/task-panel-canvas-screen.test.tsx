import type { ReactNode } from "react";
import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  TaskPanelCanvasScreenProvider,
  useFrontBotChatId,
  useInFrontOnCanvas,
} from "@/components/task-bots/task-panel/use-task-bots";
import { setMobileAppPlatform, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { readSafeAreaInsets } from "@/lib/safe-area-insets";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";

const NARROW_WINDOW_QUERY = "(width < 768px)";
const viewport = { width: 450, height: 800 };
let activeResizeObservers = 0;
const observedTargets = new Set<Element>();
const resizeObservers = new Set<TestResizeObserver>();
/** Who listens for the window crossing the phone layout's width. */
let narrowWindowListeners = 0;

class TestResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    activeResizeObservers += 1;
    resizeObservers.add(this);
  }

  observe(target: Element): void {
    observedTargets.add(target);
  }

  unobserve(target: Element): void {
    observedTargets.delete(target);
  }

  disconnect(): void {
    activeResizeObservers -= 1;
    resizeObservers.delete(this);
    observedTargets.clear();
  }

  fire(): void {
    this.callback([], this);
  }
}

const BOT: EpicCanvasTileRef = {
  id: "bot-1",
  instanceId: "instance-bot-1",
  type: "chat",
  name: "Bot",
  hostId: "host-1",
};
const THREAD: EpicCanvasTileRef = {
  id: "thread-1",
  instanceId: "instance-thread-1",
  type: "chat",
  name: "Thread",
  hostId: "host-1",
};

let root: HTMLElement;
const originalMatchMedia = window.matchMedia.bind(window);

function fireResizeObservers(): void {
  for (const observer of [...resizeObservers]) observer.fire();
}

function setViewport(width: number, height: number): void {
  viewport.width = width;
  viewport.height = height;
  root.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
  act(() => {
    window.dispatchEvent(new Event("resize"));
    fireResizeObservers();
  });
}

function installViewportQueries(): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      get matches(): boolean {
        if (query === NARROW_WINDOW_QUERY) return viewport.width < 768;
        const maxWidth = /^\(max-width: (\d+)px\)$/.exec(query)?.[1];
        if (maxWidth !== undefined) return viewport.width <= Number(maxWidth);
        if (query === "(orientation: landscape)") {
          return viewport.width >= viewport.height;
        }
        return false;
      },
      addEventListener: () => {
        if (query === NARROW_WINDOW_QUERY) narrowWindowListeners += 1;
      },
      removeEventListener: () => {
        if (query === NARROW_WINDOW_QUERY) narrowWindowListeners -= 1;
      },
    }),
  });
}

function setScreenOrientation(type: OrientationType): void {
  Object.defineProperty(window.screen, "orientation", {
    configurable: true,
    value: {
      type,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
}

function openTaskCanvas(): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab("task-panel-canvas-screen", "Task");
  act(() => {
    store.openBotsPaneTileInTab(tabId, BOT);
    store.openSidePaneTileInTab(tabId, THREAD);
  });
  return tabId;
}

function panelWrapper(tabId: string) {
  return function PanelContext(props: {
    readonly children: ReactNode;
  }): ReactNode {
    return (
      <EpicViewTabContext.Provider value={tabId}>
        <TaskPanelCanvasScreenProvider>
          {props.children}
        </TaskPanelCanvasScreenProvider>
      </EpicViewTabContext.Provider>
    );
  };
}

function outsideWrapper(tabId: string) {
  return function ViewTab(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicViewTabContext.Provider value={tabId}>
        {props.children}
      </EpicViewTabContext.Provider>
    );
  };
}

function InFrontRow(props: { readonly id: string; readonly nodeId: string }) {
  const inFront = useInFrontOnCanvas([props.nodeId]);
  return <output data-testid={props.id}>{String(inFront)}</output>;
}

function InstalledPhoneProbe(props: {
  readonly name: string;
  readonly tabId: string;
}) {
  const [revision, setRevision] = useState(0);
  const inFront = useInFrontOnCanvas([BOT.id]);
  const frontBot = useFrontBotChatId(props.tabId);
  return (
    <>
      <output data-testid={`${props.name}-in-front`}>
        {String(inFront)}:{revision}
      </output>
      <output data-testid={`${props.name}-front-bot`}>
        {frontBot ?? "none"}
      </output>
      <button
        data-testid={`${props.name}-refresh`}
        onClick={() => setRevision((value) => value + 1)}
      />
    </>
  );
}

function Rows(props: { readonly count: number; readonly nodeId: string }) {
  return Array.from({ length: props.count }, (_, index) => (
    <InFrontRow key={index} id={`row-${index}`} nodeId={props.nodeId} />
  ));
}

// The first read of the insets starts an observer that the document keeps for
// good. It starts here, so the tests count only the observers a render makes.
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  readSafeAreaInsets();
});

beforeEach(() => {
  activeResizeObservers = 0;
  narrowWindowListeners = 0;
  resizeObservers.clear();
  observedTargets.clear();
  viewport.width = 450;
  viewport.height = 800;
  setPhoneLayoutOnly(false);
  setMobileAppPlatform(null);
  setScreenOrientation("portrait-primary");
  installViewportQueries();
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  root = document.createElement("div");
  root.id = "root";
  root.getBoundingClientRect = () =>
    new DOMRect(0, 0, viewport.width, viewport.height);
  document.body.append(root);
  document.documentElement.style.setProperty("--safe-area-inset-left", "0px");
  document.documentElement.style.setProperty("--safe-area-inset-right", "0px");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSideTabStripStore.setState({ collapsed: false, dragCollapsed: null });
});

afterEach(() => {
  cleanup();
  root.remove();
  activeResizeObservers = 0;
  resizeObservers.clear();
  observedTargets.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  setMobileAppPlatform(null);
  setPhoneLayoutOnly(false);
  Reflect.deleteProperty(window.screen, "orientation");
  document.documentElement.style.removeProperty("--safe-area-inset-left");
  document.documentElement.style.removeProperty("--safe-area-inset-right");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
  vi.unstubAllGlobals();
});

describe("TaskPanelCanvasScreenProvider", () => {
  it("keeps in-front answers equal to the standalone hook", () => {
    const tabId = openTaskCanvas();
    const standaloneThread = renderHook(() => useInFrontOnCanvas([THREAD.id]), {
      wrapper: outsideWrapper(tabId),
    });
    const panelThread = renderHook(() => useInFrontOnCanvas([THREAD.id]), {
      wrapper: panelWrapper(tabId),
    });
    const standaloneBot = renderHook(() => useInFrontOnCanvas([BOT.id]), {
      wrapper: outsideWrapper(tabId),
    });
    const panelBot = renderHook(() => useInFrontOnCanvas([BOT.id]), {
      wrapper: panelWrapper(tabId),
    });

    expect(standaloneThread.result.current).toBe(true);
    expect(panelThread.result.current).toBe(standaloneThread.result.current);
    expect(standaloneBot.result.current).toBe(false);
    expect(panelBot.result.current).toBe(standaloneBot.result.current);

    setScreenOrientation("landscape-primary");
    setViewport(1024, 768);

    expect(standaloneThread.result.current).toBe(true);
    expect(panelThread.result.current).toBe(standaloneThread.result.current);
    expect(standaloneBot.result.current).toBe(true);
    expect(panelBot.result.current).toBe(standaloneBot.result.current);
  });

  it("reads the window once for every task-panel row on a computer, without observing the shell", () => {
    const tabId = openTaskCanvas();
    const { rerender, unmount } = render(<Rows count={1} nodeId={BOT.id} />, {
      wrapper: panelWrapper(tabId),
    });

    expect(narrowWindowListeners).toBe(1);
    expect(activeResizeObservers).toBe(0);
    expect(screen.getByTestId("row-0").textContent).toBe("false");

    rerender(<Rows count={12} nodeId={BOT.id} />);

    expect(narrowWindowListeners).toBe(1);
    expect(activeResizeObservers).toBe(0);
    expect(screen.getByTestId("row-11").textContent).toBe("false");

    // Wide enough for panes, where the bot's tab is in front beside the thread.
    setViewport(1024, 768);

    expect(screen.getByTestId("row-0").textContent).toBe("true");
    expect(screen.getByTestId("row-11").textContent).toBe("true");

    unmount();

    expect(narrowWindowListeners).toBe(0);
  });

  it("follows a width only the shell's observer reports in the installed app, and releases it on unmount", () => {
    setPhoneLayoutOnly(true);
    setMobileAppPlatform("android");
    setScreenOrientation("landscape-primary");
    setViewport(1100, 800);
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
        instanceId: BOT.instanceId,
        transient: false,
      });
    });
    const { unmount } = render(<Rows count={2} nodeId={BOT.id} />, {
      wrapper: panelWrapper(tabId),
    });

    expect(observedTargets).toEqual(new Set([root]));
    expect(screen.getByTestId("row-0").textContent).toBe("true");
    expect(screen.getByTestId("row-1").textContent).toBe("true");

    // Too narrow for two tiles even with the sidebar hidden.
    root.getBoundingClientRect = () => new DOMRect(0, 0, 760, 700);
    act(fireResizeObservers);

    expect(screen.getByTestId("row-0").textContent).toBe("false");
    expect(screen.getByTestId("row-1").textContent).toBe("false");

    unmount();

    expect(activeResizeObservers).toBe(0);
    expect(observedTargets.size).toBe(0);
  });

  it("reads the installed phone's current width inside and outside the provider before resize observation", () => {
    setPhoneLayoutOnly(true);
    setMobileAppPlatform("android");
    setScreenOrientation("landscape-primary");
    setViewport(1100, 800);
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
        instanceId: BOT.instanceId,
        transient: false,
      });
    });

    function Probes(): ReactNode {
      return (
        <>
          <InstalledPhoneProbe name="standalone" tabId={tabId} />
          <TaskPanelCanvasScreenProvider>
            <InstalledPhoneProbe name="panel" tabId={tabId} />
          </TaskPanelCanvasScreenProvider>
        </>
      );
    }
    render(<Probes />, { wrapper: outsideWrapper(tabId) });

    expect(screen.getByTestId("standalone-in-front").textContent).toBe(
      "true:0",
    );
    expect(screen.getByTestId("panel-in-front").textContent).toBe("true:0");
    expect(screen.getByTestId("standalone-front-bot").textContent).toBe(BOT.id);
    expect(screen.getByTestId("panel-front-bot").textContent).toBe(BOT.id);

    // Too narrow for two tiles even with the sidebar hidden.
    viewport.width = 760;
    viewport.height = 700;
    root.getBoundingClientRect = () => new DOMRect(0, 0, 760, 700);
    fireEvent.click(screen.getByTestId("standalone-refresh"));
    fireEvent.click(screen.getByTestId("panel-refresh"));

    expect(screen.getByTestId("standalone-in-front").textContent).toBe(
      "false:1",
    );
    expect(screen.getByTestId("panel-in-front").textContent).toBe("false:1");
    expect(screen.getByTestId("standalone-front-bot").textContent).toBe("none");
    expect(screen.getByTestId("panel-front-bot").textContent).toBe("none");
  });
});
