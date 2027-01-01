/**
 * What an OS back request does, in the order Android users expect: an open
 * layer above a drawer goes first, then the drawer, otherwise the app's history
 * steps back through the SAME `goBack` the edge swipe and the desktop arrows
 * call, and with nothing behind the app steps out of the way.
 *
 * The shell is a fake `systemBack` capability; every other piece is real.
 */
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { domMax, LazyMotion } from "motion/react";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import type { ISystemBackHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { routeTree } from "@/routeTree.gen";
import type { AppRouter } from "@/router";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { TaskWindowFrame } from "@/components/epic-canvas/dialogs/task-window-frame";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { TaskMoveSurfaceLayer } from "@/components/task-move/task-move-moving";
import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { OnboardingCoachmark } from "@/components/onboarding/onboarding-coachmark";
import { useSystemBack } from "@/components/layout/shell/use-system-back";
import { BrowserTouchLayer } from "@/components/browser-tile/browser-touch-selection";
import {
  PaneSurfaceActivityContext,
  type PaneSurfaceActivity,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  NO_TOUCH_GESTURES,
  type ScreencastTouchGestures,
} from "@/lib/browser-view/sessions/screencast-controller";
import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";

// Same stand-in the coachmark suites use: jsdom has no layout, so only the
// element the card anchors to is real.
vi.mock("@floating-ui/dom", () => ({
  computePosition: vi.fn(() =>
    Promise.resolve({
      x: 24,
      y: 48,
      placement: "bottom-start",
      strategy: "fixed",
      middlewareData: {},
    }),
  ),
  autoUpdate: (
    _reference: Element,
    _floating: Element,
    update: () => void,
  ): (() => void) => {
    update();
    return () => undefined;
  },
  offset: () => ({ name: "offset", fn: () => ({}) }),
  flip: () => ({ name: "flip", fn: () => ({}) }),
  shift: () => ({ name: "shift", fn: () => ({}) }),
}));

class FakeSystemBack implements ISystemBackHost {
  private readonly handlers = new Set<() => void>();
  readonly minimize = vi.fn(async (): Promise<void> => {});

  onBack(handler: () => void): { dispose: () => void } {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  press(): void {
    for (const handler of this.handlers) handler();
  }
}

function makeRouter(history: RouterHistory): AppRouter {
  return createRouter({
    routeTree,
    history,
    context: {
      queryClient: new QueryClient(),
      getAuthSnapshot: () => useAuthStore.getState(),
      getHostClient: () => null,
    },
  });
}

function mount(history: RouterHistory): FakeSystemBack {
  const systemBack = new FakeSystemBack();
  const router = makeRouter(history);
  renderHook(() => useSystemBack(), {
    wrapper: ({ children }) => (
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          {children}
        </RouterContextProvider>
      </RunnerHostProvider>
    ),
  });
  return systemBack;
}

function Drawer() {
  const open = useMobileNavStore((state) => state.open);
  const setOpen = useMobileNavStore((state) => state.setOpen);
  return (
    <LazyMotion features={domMax}>
      <MobileNavDrawerSurface
        open={open}
        onOpenChange={setOpen}
        widthClassName="w-3/4"
        groundClassName="bg-popover"
        label="Menu"
        followsOpenDrag={false}
      >
        Menu
      </MobileNavDrawerSurface>
    </LazyMotion>
  );
}

function stubGetClientRects(): () => void {
  const original = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getClientRects",
  );
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: () => ({ length: 1 }),
  });
  return () => {
    if (original !== undefined) {
      Object.defineProperty(HTMLElement.prototype, "getClientRects", original);
    }
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useMobileNavStore.setState({ open: false });
});

describe("useSystemBack", () => {
  // The shell mounts under every route-level test, and not all of them stand
  // up a runner host. No host is the same answer as a host with no capability:
  // nothing to attach to, nothing attached.
  it("attaches nothing when mounted outside a runner host provider", () => {
    const router = makeRouter(createMemoryHistory({ initialEntries: ["/"] }));

    expect(() =>
      renderHook(() => useSystemBack(), {
        wrapper: ({ children }) => (
          <RouterContextProvider router={router}>
            {children}
          </RouterContextProvider>
        ),
      }),
    ).not.toThrow();
  });

  it("steps the app's history back on an OS back press", () => {
    const history = createMemoryHistory({ initialEntries: ["/", "/epics"] });
    const backSpy = vi.spyOn(history, "back");
    const systemBack = mount(history);

    act(() => systemBack.press());

    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });

  it("closes the navigation drawer instead of navigating", () => {
    const history = createMemoryHistory({ initialEntries: ["/", "/epics"] });
    const backSpy = vi.spyOn(history, "back");
    const systemBack = mount(history);
    useMobileNavStore.setState({ open: true });

    act(() => systemBack.press());

    expect(useMobileNavStore.getState().open).toBe(false);
    expect(backSpy).not.toHaveBeenCalled();
  });

  it.each(["move", "migration"])(
    "closes the drawer before the task %s dialog behind it",
    (kind) => {
      const systemBack = mount(createMemoryHistory({ initialEntries: ["/"] }));
      const onEscape = vi.fn();
      const content = (
        <>
          <DialogTitle>Task progress</DialogTitle>
          <DialogDescription>In progress</DialogDescription>
        </>
      );
      const view = render(
        <>
          {kind === "move" ? (
            <TaskMoveSurfaceLayer onHide={null}>{content}</TaskMoveSurfaceLayer>
          ) : (
            <TaskWindowFrame
              tabId="task"
              open
              view="progress"
              onEscape={onEscape}
            >
              {content}
            </TaskWindowFrame>
          )}
          <Drawer />
        </>,
      );
      act(() => useMobileNavStore.getState().setOpen(true));
      expect(view.container.inert).toBe(true);

      act(() => systemBack.press());

      expect(useMobileNavStore.getState().open).toBe(false);
      expect(view.container.inert).toBe(false);
      expect(view.getByRole("dialog", { name: "Task progress" })).toBeTruthy();
      expect(onEscape).not.toHaveBeenCalled();

      act(() => systemBack.press());
      expect(onEscape).toHaveBeenCalledTimes(kind === "migration" ? 1 : 0);
      expect(systemBack.minimize).not.toHaveBeenCalled();
    },
  );

  it("leaves the drawer open when the sheet above it refuses Escape", async () => {
    const systemBack = mount(createMemoryHistory({ initialEntries: ["/"] }));
    useMobileNavStore.setState({ open: true });
    const refuse = vi.fn((event: KeyboardEvent) => event.preventDefault());
    const view = render(
      <Sheet defaultOpen>
        <SheetContent onEscapeKeyDown={refuse}>
          <SheetTitle>Required</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    await view.findByText("Required");

    act(() => systemBack.press());

    expect(refuse).toHaveBeenCalledTimes(1);
    expect(view.queryByText("Required")).not.toBeNull();
    expect(useMobileNavStore.getState().open).toBe(true);
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });

  it.each(["above", "behind"])(
    "respects a non-modal picker %s the drawer",
    async (position) => {
      const systemBack = mount(createMemoryHistory({ initialEntries: ["/"] }));
      const view = render(
        <Popover defaultOpen modal={false}>
          <PopoverTrigger>Open</PopoverTrigger>
          <PopoverContent>Pick one</PopoverContent>
        </Popover>,
      );
      const picker = await view.findByText("Pick one");
      useMobileNavStore.setState({ open: true });
      // The drawer makes the body portals already there inert when it opens.
      if (position === "behind") {
        picker
          .closest("[data-radix-popper-content-wrapper]")
          ?.setAttribute("inert", "");
      }

      act(() => systemBack.press());
      if (position === "above") {
        await waitFor(() => expect(view.queryByText("Pick one")).toBeNull());
        expect(useMobileNavStore.getState().open).toBe(true);
        act(() => systemBack.press());
      } else {
        expect(view.queryByText("Pick one")).not.toBeNull();
      }
      expect(useMobileNavStore.getState().open).toBe(false);
      expect(systemBack.minimize).not.toHaveBeenCalled();
    },
  );

  it("asks the shell to step out of the way when nothing is behind", () => {
    const history = createMemoryHistory({ initialEntries: ["/"] });
    const backSpy = vi.spyOn(history, "back");
    const systemBack = mount(history);

    act(() => systemBack.press());

    expect(backSpy).not.toHaveBeenCalled();
    expect(systemBack.minimize).toHaveBeenCalledTimes(1);
  });

  /**
   * Driven through a REAL sheet, uncontrolled so that the dismissal the press
   * triggers is the primitive's own. Setting the barrier style by hand would
   * pass against a signal no surface ever produces.
   */
  it("dismisses a covering modal rather than navigating beneath it", async () => {
    const history = createMemoryHistory({ initialEntries: ["/", "/epics"] });
    const backSpy = vi.spyOn(history, "back");
    const systemBack = new FakeSystemBack();
    const router = makeRouter(history);
    function UnderSheet() {
      useSystemBack();
      return (
        <Sheet defaultOpen>
          <SheetContent side="bottom">
            <SheetTitle>Confirm</SheetTitle>
          </SheetContent>
        </Sheet>
      );
    }
    const view = render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          <UnderSheet />
        </RouterContextProvider>
      </RunnerHostProvider>,
    );
    await waitFor(() => {
      expect(document.body.style.pointerEvents).toBe("none");
    });

    act(() => systemBack.press());

    await waitFor(() => {
      expect(view.queryByText("Confirm")).toBeNull();
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });

  it("collapses a pulled composer instead of navigating", () => {
    const history = createMemoryHistory({ initialEntries: ["/", "/epics"] });
    const backSpy = vi.spyOn(history, "back");
    const systemBack = new FakeSystemBack();
    const router = makeRouter(history);
    function PulledComposer() {
      useSystemBack();
      const [expanded, setExpanded] = useState(true);
      return (
        <div data-composer-expanded>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            Composer
          </button>
        </div>
      );
    }
    const view = render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          <PulledComposer />
        </RouterContextProvider>
      </RunnerHostProvider>,
    );

    act(() => systemBack.press());

    expect(
      view
        .getByRole("button", { name: "Composer" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(backSpy).not.toHaveBeenCalled();
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });

  it("closes a popover over a pulled composer first, then collapses the composer", async () => {
    const systemBack = new FakeSystemBack();
    const router = makeRouter(
      createMemoryHistory({ initialEntries: ["/", "/epics"] }),
    );
    function PulledComposerWithPicker() {
      useSystemBack();
      const [expanded, setExpanded] = useState(true);
      return (
        <div data-composer-expanded>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            Composer
          </button>
          <Popover defaultOpen modal={false}>
            <PopoverTrigger>Open</PopoverTrigger>
            <PopoverContent>Picker body</PopoverContent>
          </Popover>
        </div>
      );
    }
    const view = render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          <PulledComposerWithPicker />
        </RouterContextProvider>
      </RunnerHostProvider>,
    );
    await waitFor(() => {
      expect(view.getByText("Picker body")).toBeTruthy();
    });
    const composer = (): string | null =>
      view
        .getByRole("button", { name: "Composer", hidden: true })
        .getAttribute("aria-expanded");

    act(() => systemBack.press());

    await waitFor(() => {
      expect(view.queryByText("Picker body")).toBeNull();
    });
    expect(composer()).toBe("true");

    act(() => systemBack.press());

    expect(composer()).toBe("false");
  });

  it("closes an open non-modal popover instead of navigating", async () => {
    const history = createMemoryHistory({ initialEntries: ["/", "/epics"] });
    const backSpy = vi.spyOn(history, "back");
    const systemBack = new FakeSystemBack();
    const router = makeRouter(history);
    function UnderPopover() {
      useSystemBack();
      return (
        <Popover defaultOpen modal={false}>
          <PopoverTrigger>Open</PopoverTrigger>
          <PopoverContent>Picker body</PopoverContent>
        </Popover>
      );
    }
    const view = render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          <UnderPopover />
        </RouterContextProvider>
      </RunnerHostProvider>,
    );
    await waitFor(() => {
      expect(view.getByText("Picker body")).toBeTruthy();
    });

    act(() => systemBack.press());

    await waitFor(() => {
      expect(view.queryByText("Picker body")).toBeNull();
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });

  it("closes the guide when its coachmark is up instead of navigating or minimizing", async () => {
    const restoreRects = stubGetClientRects();
    const history = createMemoryHistory({ initialEntries: ["/"] });
    const backSpy = vi.spyOn(history, "back");
    const systemBack = new FakeSystemBack();
    const router = makeRouter(history);
    const onClose = vi.fn();
    function GuideUp() {
      useSystemBack();
      const rootRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={rootRef}>
          <button type="button" data-guide-target>
            Target
          </button>
          <OnboardingCoachmark
            id="back-guide"
            title="Guide"
            content="Content"
            progress={null}
            rootRef={rootRef}
            selector="[data-guide-target]"
            onClose={onClose}
            onTarget={null}
            back={null}
            action={null}
          />
        </div>
      );
    }
    const view = render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          <GuideUp />
        </RouterContextProvider>
      </RunnerHostProvider>,
    );
    try {
      await waitFor(() => {
        expect(view.getByTestId("guide-coachmark")).toBeTruthy();
      });

      act(() => systemBack.press());

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(backSpy).not.toHaveBeenCalled();
      expect(systemBack.minimize).not.toHaveBeenCalled();
    } finally {
      restoreRects();
    }
  });

  describe("a browser tile's touch selection and link sheet", () => {
    const LINK_MENU: ScreencastTouchGestures["menu"] = {
      target: "link",
      href: "https://example.com/docs",
      linkText: "Docs",
      src: null,
      rect: { x: 100, y: 300, width: 80, height: 20 },
    };
    const FIELD_MENU: ScreencastTouchGestures["menu"] = {
      target: "editable",
      href: null,
      linkText: null,
      src: null,
      rect: { x: 200, y: 400, width: 100, height: 40 },
    };
    const SELECTION: ScreencastTouchGestures["selection"] = {
      start: { x: 40, y: 200, width: 2, height: 20 },
      end: { x: 120, y: 240, width: 4, height: 24 },
      editable: false,
    };

    /** An Android phone's tile beside the shell's Back, its touch state the test's. */
    const PANE_IN_FRONT: PaneSurfaceActivity = { visible: true, focused: true };
    const FRAME: ScreencastFrameSize = { width: 400, height: 800 };

    function mountTile(
      gestures: ScreencastTouchGestures,
      pane: PaneSurfaceActivity,
      initialFrameSize: ScreencastFrameSize | null,
    ) {
      const history = createMemoryHistory({ initialEntries: ["/", "/epics"] });
      const backSpy = vi.spyOn(history, "back");
      const systemBack = new FakeSystemBack();
      const router = makeRouter(history);
      const onDismissMenu = vi.fn<() => void>();
      const onDismissSelection = vi.fn<() => void>();
      function Tile(props: {
        readonly gestures: ScreencastTouchGestures;
        readonly frameSize: ScreencastFrameSize | null;
      }) {
        useSystemBack();
        return (
          <BrowserTouchLayer
            gestures={props.gestures}
            frameSize={props.frameSize}
            platform="android"
            interactive
            fieldCaret={null}
            onBeginHandle={() => undefined}
            onMoveHandle={() => undefined}
            onEndHandle={() => undefined}
            onAction={() => undefined}
            onDismissMenu={onDismissMenu}
            onDismissSelection={onDismissSelection}
            cropShownFrame={() => null}
          />
        );
      }
      const tree = (
        next: ScreencastTouchGestures,
        activity: PaneSurfaceActivity,
        frameSize: ScreencastFrameSize | null,
      ) => (
        <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
          <RouterContextProvider router={router}>
            <PaneSurfaceActivityContext.Provider value={activity}>
              <Tile gestures={next} frameSize={frameSize} />
            </PaneSurfaceActivityContext.Provider>
          </RouterContextProvider>
        </RunnerHostProvider>
      );
      const view = render(tree(gestures, pane, initialFrameSize));
      return {
        view,
        backSpy,
        systemBack,
        onDismissMenu,
        onDismissSelection,
        rerender: (
          next: ScreencastTouchGestures,
          activity: PaneSurfaceActivity,
          frameSize: ScreencastFrameSize | null,
        ) => {
          view.rerender(tree(next, activity, frameSize));
        },
      };
    }

    async function sheetCoversApp(): Promise<void> {
      await waitFor(() => {
        expect(document.body.style.pointerEvents).toBe("none");
      });
    }

    it("closes a link's sheet through its Escape, not as a selection", async () => {
      const tile = mountTile(
        { ...NO_TOUCH_GESTURES, menu: LINK_MENU },
        PANE_IN_FRONT,
        FRAME,
      );
      await sheetCoversApp();

      act(() => tile.systemBack.press());

      expect(tile.onDismissMenu).toHaveBeenCalledTimes(1);
      expect(tile.onDismissSelection).not.toHaveBeenCalled();
      expect(tile.backSpy).not.toHaveBeenCalled();
    });

    it("dismisses a page's selection instead of navigating", () => {
      const tile = mountTile(
        { ...NO_TOUCH_GESTURES, selection: SELECTION },
        PANE_IN_FRONT,
        FRAME,
      );

      act(() => tile.systemBack.press());

      expect(tile.onDismissSelection).toHaveBeenCalledTimes(1);
      expect(tile.backSpy).not.toHaveBeenCalled();
      expect(tile.systemBack.minimize).not.toHaveBeenCalled();
    });

    it("closes the sheet first, then the selection under it", async () => {
      const tile = mountTile(
        {
          ...NO_TOUCH_GESTURES,
          menu: LINK_MENU,
          selection: SELECTION,
        },
        PANE_IN_FRONT,
        FRAME,
      );
      await sheetCoversApp();

      act(() => tile.systemBack.press());

      expect(tile.onDismissMenu).toHaveBeenCalledTimes(1);
      expect(tile.onDismissSelection).not.toHaveBeenCalled();

      tile.rerender(
        { ...NO_TOUCH_GESTURES, selection: SELECTION },
        PANE_IN_FRONT,
        FRAME,
      );
      await waitFor(() => {
        expect(document.body.style.pointerEvents).toBe("");
      });
      act(() => tile.systemBack.press());

      expect(tile.onDismissSelection).toHaveBeenCalledTimes(1);
      expect(tile.onDismissMenu).toHaveBeenCalledTimes(1);
      expect(tile.backSpy).not.toHaveBeenCalled();
    });

    it("leaves a selection in a pane behind to the app's Back, and dismisses it once its pane is in front", () => {
      const tile = mountTile(
        { ...NO_TOUCH_GESTURES, selection: SELECTION },
        { visible: false, focused: false },
        FRAME,
      );

      act(() => tile.systemBack.press());

      expect(tile.onDismissSelection).not.toHaveBeenCalled();
      expect(tile.backSpy).toHaveBeenCalledTimes(1);

      tile.rerender(
        { ...NO_TOUCH_GESTURES, selection: SELECTION },
        PANE_IN_FRONT,
        FRAME,
      );
      act(() => tile.systemBack.press());

      expect(tile.onDismissSelection).toHaveBeenCalledTimes(1);
      expect(tile.backSpy).toHaveBeenCalledTimes(1);
    });

    it("dismisses an open editable-only Paste bar instead of navigating, then steps history back", async () => {
      const tile = mountTile(
        { ...NO_TOUCH_GESTURES, gesture: 1, menu: FIELD_MENU },
        PANE_IN_FRONT,
        FRAME,
      );
      expect(tile.view.getByRole("toolbar")).toBeTruthy();

      act(() => tile.systemBack.press());

      await waitFor(() => {
        expect(tile.view.queryByRole("toolbar")).toBeNull();
      });
      expect(tile.onDismissSelection).not.toHaveBeenCalled();
      expect(tile.backSpy).not.toHaveBeenCalled();
      expect(tile.systemBack.minimize).not.toHaveBeenCalled();

      act(() => tile.systemBack.press());

      expect(tile.backSpy).toHaveBeenCalledTimes(1);
    });

    it("does not claim Back while frameSize is null and nothing is rendered", () => {
      const tile = mountTile(
        { ...NO_TOUCH_GESTURES, selection: SELECTION },
        PANE_IN_FRONT,
        null,
      );

      act(() => tile.systemBack.press());

      expect(tile.onDismissSelection).not.toHaveBeenCalled();
      expect(tile.backSpy).toHaveBeenCalledTimes(1);

      tile.rerender(
        { ...NO_TOUCH_GESTURES, selection: SELECTION },
        PANE_IN_FRONT,
        FRAME,
      );
      act(() => tile.systemBack.press());

      expect(tile.onDismissSelection).toHaveBeenCalledTimes(1);
      expect(tile.backSpy).toHaveBeenCalledTimes(1);
    });

    it("steps history back again once the selection is gone", () => {
      const tile = mountTile(
        { ...NO_TOUCH_GESTURES, selection: SELECTION },
        PANE_IN_FRONT,
        FRAME,
      );

      tile.rerender(NO_TOUCH_GESTURES, PANE_IN_FRONT, FRAME);
      act(() => tile.systemBack.press());

      expect(tile.onDismissSelection).not.toHaveBeenCalled();
      expect(tile.backSpy).toHaveBeenCalledTimes(1);
    });
  });
});
