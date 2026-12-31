import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  PEEK_NODE,
  peekSessions,
  liveStream as fixtureLiveStream,
  type FakeStreamSession,
  ScreencastLineStreamClient,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserSessionsContext,
  BrowserSessionsCoordinatorKeyContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import * as coordinator from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => true,
  isCoarsePointer: () => true,
}));

vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);

vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);

vi.mock("@/hooks/host/use-host-stream-client-for", () =>
  hostStreamClientForModule(hookState),
);

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

/** The phone's pane, and the layout another viewer first had the tab at. */
const PHONE = { width: 402, height: 691 } as const;
const FIRST_LAYOUT = { width: 217, height: 666 } as const;

/** What the list of tabs says about this tab. */
interface ListState {
  readonly applied: { readonly width: number; readonly height: number } | null;
  readonly runtime: "headless" | "electron";
  readonly fitOwnerId: string | null;
  readonly revision: number;
  readonly agentActing: boolean;
  readonly nativeShape?: boolean;
  readonly streamLive: boolean;
  readonly loading?: boolean;
  readonly coordinatorKey?: string;
  readonly connectionGeneration: number;
}

interface SentReport {
  readonly claim: boolean;
  readonly geometry: { readonly width: number; readonly height: number };
  readonly viewerId: string;
}

const FIRST_LIST: ListState = {
  applied: FIRST_LAYOUT,
  runtime: "headless",
  fitOwnerId: "desktop-viewer",
  revision: 1,
  agentActing: false,
  streamLive: true,
  connectionGeneration: 1,
};

function sessionsFor(
  list: ListState,
  reportViewport: BrowserSessionsState["reportViewport"],
): BrowserSessionsState {
  return {
    ...peekSessions(PEEK_NODE, null),
    supportsNativeBrowserShape: list.nativeShape ?? list.agentActing,
    lifecycle: list.streamLive ? "live" : "connecting",
    connectionGeneration: list.connectionGeneration,
    viewports: {
      [PEEK_NODE.tabId]: {
        sessionId: PEEK_NODE.sessionId,
        tabId: PEEK_NODE.tabId,
        intent: { mode: "fit" },
        applied: list.applied === null ? null : { ...list.applied, dpr: 1 },
        revision: list.revision,
        source: "user",
        fitOwnerId: list.fitOwnerId,
        touch: true,
      },
    },
    reportViewport,
    items: [
      sessionInfo({
        sessionId: PEEK_NODE.sessionId,
        hostId: PEEK_NODE.hostId,
        runtime: { kind: list.runtime, revision: 1 },
        tabs: [
          tabInfo({
            tabId: PEEK_NODE.tabId,
            boundWindowId: null,
            status: list.loading ? "navigating" : "ready",
            agentDriven: list.agentActing,
          }),
        ],
      }),
    ],
  };
}

function tile(
  list: ListState,
  reportViewport: BrowserSessionsState["reportViewport"],
  shown: { readonly visible: boolean; readonly focused: boolean },
): React.JSX.Element {
  return (
    <BrowserSessionsCoordinatorKeyContext.Provider
      value={list.coordinatorKey ?? null}
    >
      <BrowserSessionsContext.Provider
        value={sessionsFor(list, reportViewport)}
      >
        <PaneSurfaceActivityContext.Provider value={shown}>
          <BrowserPeekTile
            scope={{ kind: "epic", epicId: "epic-1" }}
            visible={shown.visible}
            onConvertToPip={() => {}}
            onRequestNewTab={null}
            onRequestCloseTab={null}
            node={PEEK_NODE}
            completeMeans="ended"
          />
        </PaneSurfaceActivityContext.Provider>
      </BrowserSessionsContext.Provider>
    </BrowserSessionsCoordinatorKeyContext.Provider>
  );
}

function emitLayout(
  stream: FakeStreamSession,
  epoch: number,
  layout: { readonly width: number; readonly height: number },
): void {
  act(() => {
    stream.emit(
      {
        kind: "viewportEpoch",
        hasBinaryPayload: false,
        epoch,
        logicalViewport: { ...layout, dpr: 1 },
      },
      null,
    );
  });
}

/** A JPEG frame of the layout in force, presented once its image loads. */
function presentFrame(stream: FakeStreamSession, sequence: number): void {
  queueFrame(stream, sequence);
  fireEvent.load(screen.getByAltText<HTMLImageElement>("Browser screencast"));
}

function queueFrame(stream: FakeStreamSession, sequence: number): void {
  queueSizedFrame(stream, sequence, PHONE);
}

function queueSizedFrame(
  stream: FakeStreamSession,
  sequence: number,
  layout: { width: number; height: number },
): void {
  act(() => {
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: layout.width,
          deviceHeight: layout.height,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: sequence,
        },
      },
      new Uint8Array([sequence, 2, 3]),
    );
  });
}

function started(
  stream: FakeStreamSession,
  layout: { readonly width: number; readonly height: number },
): void {
  act(() => {
    stream.emit(
      {
        kind: "started",
        hasBinaryPayload: false,
        frameWidth: layout.width,
        frameHeight: layout.height,
        deviceScaleFactor: 1,
      },
      null,
    );
  });
}

function loaderUp(): boolean {
  return screen.queryByTestId("screencast-connecting") !== null;
}

function pictureShown(): boolean {
  return screen.queryByAltText("Browser screencast") !== null;
}

function touchEventInit(buttons: number): Record<string, unknown> {
  return {
    pointerId: 3,
    isPrimary: true,
    pointerType: "touch",
    clientX: PHONE.width / 2,
    clientY: PHONE.height / 2,
    button: 0,
    buttons,
    detail: 0,
  };
}

interface OpenTile {
  readonly reports: readonly SentReport[];
  readonly stream: FakeStreamSession;
  readonly viewerId: string;
  readonly show: (
    list: ListState,
    shown: { readonly visible: boolean; readonly focused: boolean },
  ) => void;
}

/**
 * The phone opens the tab on `list`, claims Fit, and receives a picture of
 * `picture`'s size.
 */
function openOn(
  list: ListState,
  picture: { readonly width: number; readonly height: number },
): OpenTile {
  return openInPane(list, picture, PHONE);
}

function openInPane(
  list: ListState,
  picture: { readonly width: number; readonly height: number },
  pane: { width: number; height: number },
): OpenTile {
  const rendered = renderInPane(list, pane);
  const claim = rendered.reports.find((report) => report.claim);
  if (claim === undefined) throw new Error("the opening sent no Fit claim");
  return {
    ...rendered,
    stream: showPicture(picture),
    viewerId: claim.viewerId,
  };
}

function renderInPane(
  list: ListState,
  pane: { width: number; height: number },
): Pick<OpenTile, "reports" | "show"> {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => pane.width,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    () => pane.height,
  );
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const reports: SentReport[] = [];
  const reportViewport: BrowserSessionsState["reportViewport"] = (report) => {
    reports.push(report);
  };
  const view = renderPeekTile(
    tile(list, reportViewport, { visible: true, focused: true }),
  );
  return {
    reports,
    show: (list, shown) => {
      view.rerender(tile(list, reportViewport, shown));
    },
  };
}

/** The live stream, with a picture of `picture`'s size on screen. */
function showPicture(picture: {
  readonly width: number;
  readonly height: number;
}): FakeStreamSession {
  const stream = fixtureLiveStream(hookState);
  emitLayout(stream, 1, picture);
  started(stream, picture);
  presentFrame(stream, 1);
  expect(pictureShown()).toBe(true);
  return stream;
}

/**
 * The phone opens the tab on a list that already has another viewer holding
 * Fit at a smaller layout, claims Fit, and receives that first layout's
 * picture.
 */
function openOnTheOldLayout(): OpenTile {
  const opened = openOn(FIRST_LIST, FIRST_LAYOUT);
  expect(loaderUp()).toBe(true);
  return opened;
}

describe("BrowserPeekTile opening on the phone's size", () => {
  beforeEach(() => {
    hookState.visible = true;
    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe("an opening with no confirmed layout", () => {
    const initial = { ...FIRST_LIST, applied: null, fitOwnerId: null };
    const visible = { visible: true, focused: true };
    const retry = () => screen.queryByRole("button", { name: "Retry Fit" });
    const wait = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function rotatingPhone() {
      const observers = new Set<() => void>();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private readonly notify: () => void) {}
          observe(element: Element) {
            if (element.hasAttribute("data-browser-viewport-area"))
              observers.add(this.notify);
          }
          unobserve() {
            observers.delete(this.notify);
          }
          disconnect() {
            observers.delete(this.notify);
          }
        },
      );
      const pane = { width: 390, height: 800 };
      const start = { ...initial, nativeShape: true };
      const opened = openInPane(start, FIRST_LAYOUT, pane);
      const held = { ...start, fitOwnerId: opened.viewerId, revision: 7 };
      opened.show(held, visible);
      wait(5000);
      const button = screen.getByRole("button", { name: "Retry Fit" });
      const resize = () => {
        for (const callback of observers) callback();
      };
      const rotate = () => window.dispatchEvent(new Event("orientationchange"));
      return { ...opened, held, button, pane, resize, rotate };
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each(["before React commits", "after 120 ms"] as const)(
      "blocks keyboard retry %s during rotation and uses the final settled phone size",
      (when) => {
        const { stream, show, reports, held, button, pane, resize, rotate } =
          rotatingPhone();
        const page = screen.getByRole("button", {
          name: "Browser screencast controls",
        });
        const press = () => button.click();
        act(() => {
          button.focus();
          pane.width = 800;
          rotate();
          if (when === "before React commits") press();
        });
        wait(120);
        if (when === "after 120 ms") act(press);
        expect(reports).toMatchObject([
          { claim: true, geometry: { width: 390, height: 800, touch: true } },
        ]);
        expect(button.getAttribute("aria-disabled")).toBe("true");
        fireEvent.pointerDown(page, touchEventInit(1));
        act(() => {
          pane.height = 390;
          resize();
        });
        wait(349);
        expect(reports).toHaveLength(1);
        expect(button.getAttribute("aria-disabled")).toBe("true");
        wait(1);
        const landscape = { width: 800, height: 390, touch: true };
        expect(reports.slice(1)).toMatchObject([
          { claim: false, geometry: landscape },
        ]);
        expect(button.getAttribute("aria-disabled")).toBe("false");
        act(press);
        expect(reports.slice(2)).toMatchObject([
          { claim: true, geometry: landscape },
        ]);
        expect(loaderUp()).toBe(true);
        show({ ...held, applied: pane, revision: 12 }, visible);
        emitLayout(stream, 2, pane);
        queueSizedFrame(stream, 2, pane);
        expect(loaderUp()).toBe(true);
        fireEvent.load(screen.getByAltText("Browser screencast"));
        expect(loaderUp()).toBe(false);
        fireEvent.pointerUp(page, touchEventInit(0));
        expect(
          stream.sentFrames.filter(
            (frame) => frame.kind === "pointer" || frame.kind === "arm",
          ),
        ).toEqual([]);
      },
    );

    it("keeps the rotation deadline through a Fit owner echo", () => {
      const pane = { width: 390, height: 800 };
      const start = { ...initial, nativeShape: true };
      const { show, reports, viewerId } = openInPane(start, FIRST_LAYOUT, pane);
      pane.width = 800;
      pane.height = 390;
      act(() => {
        window.dispatchEvent(new Event("orientationchange"));
      });
      wait(120);
      show({ ...start, fitOwnerId: viewerId, revision: 7 }, visible);
      wait(229);
      expect(reports).toHaveLength(1);
      wait(1);
      const landscape = { width: 800, height: 390, touch: true };
      expect(reports.slice(1)).toMatchObject([
        { claim: false, geometry: landscape },
      ]);
      wait(5000);
      fireEvent.click(screen.getByRole("button", { name: "Retry Fit" }));
      expect(reports.slice(2)).toMatchObject([
        { claim: true, geometry: landscape },
      ]);
    });

    it("uses the last reported shape when resize beats orientation and retires retry on ownership loss", () => {
      const { pane, button, resize, rotate, reports, held, show } =
        rotatingPhone();
      pane.width = 800;
      act(resize);
      fireEvent.click(button);
      expect(reports.slice(1)).toMatchObject([
        { claim: true, geometry: { width: 390, height: 800, touch: true } },
      ]);
      act(() => {
        rotate();
      });
      wait(120);
      pane.height = 390;
      act(resize);
      show({ ...held, fitOwnerId: "another", revision: 8 }, visible);
      wait(5000);
      expect(retry()).toBeNull();
      expect(reports.filter((r) => r.claim)).toHaveLength(2);
    });

    it("offers a throttled retry after a failed write and waits for its confirmed picture", () => {
      const { stream, viewerId, reports, show } = openOn(initial, FIRST_LAYOUT);
      const claims = () => reports.filter((report) => report.claim);
      const page = screen.getByRole("button", {
        name: "Browser screencast controls",
      });
      const held = { ...initial, fitOwnerId: viewerId, revision: 7 };
      show(held, visible);
      fireEvent.pointerDown(page, touchEventInit(1));
      wait(3000);
      // A failed write can publish null again at an unrelated revision.
      show({ ...held, revision: 42 }, visible);
      show({ ...held, revision: 42 }, visible);
      wait(1999);
      expect(retry()).toBeNull();
      expect(loaderUp()).toBe(true);
      wait(1);
      expect(claims()).toHaveLength(1);
      const button = screen.getByRole("button", { name: "Retry Fit" });
      expect(page.contains(button)).toBe(false);
      expect(page.getAttribute("aria-disabled")).toBe("true");
      fireEvent.pointerDown(button, { ...touchEventInit(1), pointerId: 8 });
      fireEvent.pointerUp(button, { ...touchEventInit(0), pointerId: 8 });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(claims()).toHaveLength(2);
      expect(claims()[1]).toMatchObject({ viewerId, geometry: PHONE });
      expect(loaderUp()).toBe(true);
      wait(5000);
      expect(claims()).toHaveLength(2);
      const again = screen.getByRole("button", { name: "Retry Fit" });
      act(() => again.focus());
      expect(document.activeElement).toBe(again);
      fireEvent.click(again, { detail: 0 });
      expect(claims()).toHaveLength(3);
      show({ ...held, applied: PHONE, revision: 51 }, visible);
      expect(retry()).toBeNull();
      emitLayout(stream, 2, PHONE);
      queueFrame(stream, 2);
      expect(loaderUp()).toBe(true);
      fireEvent.load(screen.getByAltText("Browser screencast"));
      expect(loaderUp()).toBe(false);
      fireEvent.pointerUp(page, touchEventInit(0));
      expect(
        stream.sentFrames.filter(
          (frame) => frame.kind === "pointer" || frame.kind === "arm",
        ),
      ).toEqual([]);
    });

    it("can retry without a new holder echo, but an ordinary delayed layout needs no retry", () => {
      const { viewerId: owner } = openOn(initial, FIRST_LAYOUT);
      cleanup();
      const { stream, viewerId, show, reports } = openOn(
        { ...initial, fitOwnerId: owner },
        FIRST_LAYOUT,
      );
      expect(viewerId).toBe(owner);
      wait(5000);
      expect(retry()).not.toBeNull();
      show(
        { ...initial, fitOwnerId: owner, applied: PHONE, revision: 23 },
        visible,
      );
      expect(retry()).toBeNull();
      expect(loaderUp()).toBe(true);
      emitLayout(stream, 2, PHONE);
      presentFrame(stream, 2);
      expect(loaderUp()).toBe(false);
      expect(reports.filter((report) => report.claim)).toHaveLength(1);
    });

    it.each([
      ["another holder", { fitOwnerId: "another" }],
      ["a new connection", { connectionGeneration: 2 }],
      ["an inactive list", { streamLive: false }],
      ["an agent acting", { agentActing: true }],
      ["a desktop guest", { runtime: "electron" }],
      ["a tab that is not ready", { loading: true }],
    ] as const)("withdraws a pending retry for %s", (_why, change) => {
      const { show, viewerId, reports } = openOn(initial, FIRST_LAYOUT);
      const held = { ...initial, fitOwnerId: viewerId, revision: 8 };
      show(held, visible);
      wait(4999);
      show({ ...held, ...change }, visible);
      wait(5001);
      expect(retry()).toBeNull();
      expect(reports.filter((report) => report.claim)).toHaveLength(1);
    });

    it("does not take Fit from another holder while waiting for the first echo", () => {
      const { viewerId, show, reports } = openOn(
        { ...initial, fitOwnerId: "another" },
        FIRST_LAYOUT,
      );
      wait(6000);
      expect(retry()).toBeNull();
      expect(loaderUp()).toBe(true);
      // The inventory can batch the holder echo and a successful write.
      show(
        {
          ...initial,
          fitOwnerId: viewerId,
          applied: FIRST_LAYOUT,
          revision: 42,
        },
        visible,
      );
      expect(loaderUp()).toBe(false);
      expect(reports.filter((report) => report.claim)).toHaveLength(1);
    });

    it.each([
      ["the connection changes", { connectionGeneration: 2 }],
      ["another viewer takes the tab", { fitOwnerId: "other" }],
      ["an agent starts driving", { agentActing: true }],
      ["the size is confirmed", { applied: PHONE }],
    ] as const)(
      "rechecks the latest inventory if %s before React repaints",
      (_why, change) => {
        const start = { ...initial, coordinatorKey: "opening-claim" };
        const { viewerId, show, reports } = openOn(start, FIRST_LAYOUT);
        const held = { ...start, fitOwnerId: viewerId, revision: 9 };
        show(held, visible);
        wait(5000);
        const button = screen.getByRole("button", { name: "Retry Fit" });
        const latest = sessionsFor({ ...held, ...change }, vi.fn());
        vi.spyOn(
          coordinator,
          "browserSessionsCoordinatorState",
        ).mockReturnValue(latest);
        fireEvent.click(button);
        expect(reports.filter((report) => report.claim)).toHaveLength(1);
        expect(latest.reportViewport).not.toHaveBeenCalled();
      },
    );

    it("keeps a hidden tile from retrying", () => {
      const { show, viewerId } = openOn(initial, FIRST_LAYOUT);
      const held = { ...initial, fitOwnerId: viewerId, revision: 8 };
      show(held, visible);
      wait(5000);
      expect(retry()).not.toBeNull();
      show(held, { visible: false, focused: false });
      expect(retry()).toBeNull();
    });
  });

  it("keeps a same-size epoch gated while awaiting its own size without starting touch or sending a picture", () => {
    const { stream } = openOnTheOldLayout();
    const button = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    const send = vi.spyOn(stream, "sendClientFrame");

    emitLayout(stream, 2, FIRST_LAYOUT);
    fireEvent.pointerDown(button, touchEventInit(1));
    fireEvent.pointerUp(button, touchEventInit(0));

    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "pointer" && frame.type === "touchStart",
      ),
    ).toEqual([]);
    expect(
      send.mock.calls.filter(([, binaryPayload]) => binaryPayload !== null),
    ).toEqual([]);
    expect(loaderUp()).toBe(true);
  });

  it("keeps the loader over the old layout's picture until the layout applied for this viewer is up, then never again", () => {
    const { stream, viewerId, show } = openOnTheOldLayout();
    const shown = { visible: true, focused: true };

    show(
      {
        ...FIRST_LIST,
        applied: PHONE,
        fitOwnerId: viewerId,
        revision: 2,
      },
      shown,
    );
    expect(loaderUp()).toBe(true);

    emitLayout(stream, 2, { width: PHONE.width, height: PHONE.height - 1 });
    presentFrame(stream, 2);
    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);

    show(
      {
        ...FIRST_LIST,
        applied: { width: 690, height: 281 },
        fitOwnerId: viewerId,
        revision: 3,
      },
      shown,
    );
    presentFrame(stream, 3);
    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
  });

  it("keeps accessible Connecting through Fit claim loss and layout ACK until its JPEG paints", () => {
    const { stream, show } = openOnTheOldLayout();

    emitLayout(stream, 2, PHONE);
    show(
      { ...FIRST_LIST, fitOwnerId: "second-computer" },
      { visible: true, focused: true },
    );

    expect(screen.getByRole("status").textContent).toContain("Connecting");
    expect(screen.getAllByTestId("screencast-connecting")).toHaveLength(1);
    expect(pictureShown()).toBe(true);

    queueFrame(stream, 2);

    expect(stream.sentFrames).toContainEqual(
      expect.objectContaining({ kind: "ack", sequence: 2 }),
    );
    expect(screen.getByRole("status").textContent).toContain("Connecting");
    expect(screen.getAllByTestId("screencast-connecting")).toHaveLength(1);
    expect(pictureShown()).toBe(true);

    fireEvent.load(screen.getByAltText<HTMLImageElement>("Browser screencast"));

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByTestId("screencast-connecting")).toBeNull();
    expect(pictureShown()).toBe(true);
  });

  it("keeps the cached preview marked through ACK and a late load from the previous viewport", () => {
    openOnTheOldLayout();
    const cached =
      screen.getByAltText<HTMLImageElement>("Browser screencast").src;
    cleanup();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    renderPeekTile(
      tile(FIRST_LIST, () => {}, { visible: true, focused: true }),
    );
    const stream = fixtureLiveStream(hookState);
    const button = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    expect(screen.getByAltText<HTMLImageElement>("").src).toBe(cached);
    expect(screen.getByRole("status").textContent).toContain("Connecting");
    expect(screen.getAllByTestId("screencast-connecting")).toHaveLength(1);

    emitLayout(stream, 1, FIRST_LAYOUT);
    started(stream, FIRST_LAYOUT);
    queueFrame(stream, 2);
    expect(stream.sentFrames).toContainEqual(
      expect.objectContaining({ kind: "ack", sequence: 2 }),
    );
    fireEvent.pointerDown(button, touchEventInit(1));
    emitLayout(stream, 2, PHONE);
    fireEvent.load(screen.getByAltText("Browser screencast"));
    expect(loaderUp()).toBe(true);
    expect(button.getAttribute("aria-disabled")).toBe("true");

    presentFrame(stream, 3);
    expect(loaderUp()).toBe(false);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.pointerUp(button, touchEventInit(0));
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "arm" || frame.kind === "pointer",
      ),
    ).toEqual([]);
  });

  it.each(["headless", "electron"] as const)(
    "drops a touch held through Fit readiness on a %s session, then arms and sends only a fresh touch before grant",
    (runtime) => {
      const initial = {
        ...FIRST_LIST,
        runtime,
      };
      const { stream, viewerId, show } = openOn(initial, FIRST_LAYOUT);
      const button = screen.getByRole("button", {
        name: "Browser screencast controls",
      });

      const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
      vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, PHONE.width, PHONE.height),
      );
      const actions = () =>
        stream.sentFrames.filter(
          (frame) => frame.kind === "pointer" || frame.kind === "arm",
        );
      expect(loaderUp()).toBe(true);
      fireEvent.pointerDown(button, touchEventInit(1));
      fireEvent.wheel(button, { deltaY: 10, clientX: 100, clientY: 100 });
      expect(actions()).toEqual([]);

      show(
        { ...initial, applied: PHONE, fitOwnerId: viewerId, revision: 2 },
        { visible: true, focused: true },
      );
      emitLayout(stream, 2, PHONE);
      queueFrame(stream, 2);
      expect(stream.sentFrames).toContainEqual(
        expect.objectContaining({ kind: "ack", sequence: 2 }),
      );
      expect(loaderUp()).toBe(true);
      fireEvent.load(image);
      expect(loaderUp()).toBe(false);
      fireEvent.pointerUp(button, touchEventInit(0));
      expect(actions()).toEqual([]);

      fireEvent.pointerDown(button, touchEventInit(1));
      expect(actions()).toMatchObject([
        { kind: "arm", armEpoch: 1 },
        {
          kind: "pointer",
          type: "touchStart",
          castSequence: 2,
          armEpoch: 1,
          seq: 0,
        },
      ]);
      fireEvent.pointerUp(button, touchEventInit(0));
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
          null,
        );
      });
      expect(actions()).toMatchObject([
        { kind: "arm" },
        { type: "touchStart" },
        { type: "touchEnd", seq: 1 },
      ]);
    },
  );

  it("ends the opening, showing the picture, when the agent acts on the tab", () => {
    const { show } = openOnTheOldLayout();

    show(
      { ...FIRST_LIST, agentActing: true },
      { visible: true, focused: true },
    );

    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
  });

  /**
   * The phone opens the tab during an agent's step, with `holder` holding it,
   * and the Fit it asks for when the step ends lands.
   */
  function landAfterStep(holder: string | null) {
    const during: ListState = {
      ...FIRST_LIST,
      fitOwnerId: holder,
      nativeShape: true,
      agentActing: true,
    };
    const { reports, show } = renderInPane(during, PHONE);
    const stream = showPicture(FIRST_LAYOUT);
    const claims = () => reports.filter((report) => report.claim);
    const shown = { visible: true, focused: true };
    expect(claims()).toEqual([]);

    const ended = { ...during, agentActing: false };
    show(ended, shown);

    expect(claims()).toMatchObject([{ geometry: PHONE }]);
    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
    const named = { ...ended, fitOwnerId: claims()[0].viewerId, revision: 2 };
    show(named, shown);
    expect(loaderUp()).toBe(false);

    const landed = { ...named, applied: PHONE, revision: 3 };
    show(landed, shown);
    emitLayout(stream, 2, PHONE);
    presentFrame(stream, 2);
    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
    expect(claims()).toHaveLength(1);
    return { claims, show, landed };
  }

  it.each([
    { held: "another viewer holds", holder: "desktop-viewer" },
    { held: "nobody holds", holder: null },
  ])(
    "leaves the watched picture uncovered while the Fit after an agent's step lands, on a tab $held",
    ({ holder }) => {
      landAfterStep(holder);
    },
  );

  it("covers the picture of another viewer's layout on an opening after one that followed an agent's step", () => {
    const { claims, show, landed } = landAfterStep("desktop-viewer");
    const hidden = { visible: false, focused: false };
    const taken = {
      ...landed,
      applied: FIRST_LAYOUT,
      fitOwnerId: "desktop-viewer",
      revision: 4,
    };
    show(landed, hidden);
    show(taken, hidden);

    show(taken, { visible: true, focused: true });
    const live = showPicture(FIRST_LAYOUT);

    expect(claims()).toHaveLength(2);
    expect(loaderUp()).toBe(true);
    show({ ...landed, revision: 5 }, { visible: true, focused: true });
    emitLayout(live, 2, PHONE);
    presentFrame(live, 2);
    expect(loaderUp()).toBe(false);
  });

  it("ends the opening when another viewer becomes the holder", () => {
    const { show } = openOnTheOldLayout();

    show(
      { ...FIRST_LIST, fitOwnerId: "second-computer" },
      { visible: true, focused: true },
    );

    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
  });

  it("ends the opening when the list moves on while the previous holder keeps Fit", () => {
    const { show } = openOnTheOldLayout();

    show({ ...FIRST_LIST, revision: 2 }, { visible: true, focused: true });

    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
  });

  it.each([
    ["the list's stream stops being live", { streamLive: false }],
    ["the list's connection generation changes", { connectionGeneration: 2 }],
  ] as const)("ends the opening when %s", (_change, change) => {
    const { show } = openOnTheOldLayout();

    show({ ...FIRST_LIST, ...change }, { visible: true, focused: true });

    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
  });

  it("marks a retained picture immediately without reclaiming Fit in an unfocused window", () => {
    const { show } = openOnTheOldLayout();
    show(FIRST_LIST, { visible: false, focused: false });
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    show(FIRST_LIST, { visible: true, focused: true });

    expect(screen.getByRole("status").textContent).toContain("Connecting");
    expect(screen.getAllByTestId("screencast-connecting")).toHaveLength(1);
    expect(pictureShown()).toBe(true);

    // No new Fit claim, so the first fresh paint at the old size is usable.
    const stream = fixtureLiveStream(hookState);
    emitLayout(stream, 1, FIRST_LAYOUT);
    started(stream, FIRST_LAYOUT);
    queueFrame(stream, 2);
    expect(loaderUp()).toBe(true);
    fireEvent.load(screen.getByAltText("Browser screencast"));
    expect(loaderUp()).toBe(false);
  });

  it("ends the opening when the screencast stream is lost", () => {
    const { stream } = openOnTheOldLayout();

    act(() => stream.emitContinuityStatus("reconnecting", "held"));

    expect(loaderUp()).toBe(false);
    expect(screen.getByText("Reconnecting")).toBeTruthy();
  });

  describe("which applied size counts as the claim's", () => {
    const shown = { visible: true, focused: true };

    it("keeps the loader over the old picture when the holder flips to this viewer with the old size still applied, then lands on the phone's size", () => {
      const { stream, viewerId, show } = openOn(FIRST_LIST, FIRST_LAYOUT);
      expect(loaderUp()).toBe(true);

      show({ ...FIRST_LIST, fitOwnerId: viewerId, revision: 2 }, shown);

      expect(pictureShown()).toBe(true);
      expect(screen.queryByText("Reconnecting")).toBeNull();
      expect(loaderUp()).toBe(true);

      show(
        { ...FIRST_LIST, applied: PHONE, fitOwnerId: viewerId, revision: 3 },
        shown,
      );
      emitLayout(stream, 2, PHONE);
      presentFrame(stream, 2);

      expect(loaderUp()).toBe(false);
      expect(pictureShown()).toBe(true);
    });

    it("lands when the size asked for is the size already applied and the picture is of it", () => {
      const onPhone = { ...FIRST_LIST, applied: PHONE };
      const { viewerId, show } = openOn(onPhone, PHONE);

      show({ ...onPhone, fitOwnerId: viewerId, revision: 2 }, shown);

      expect(loaderUp()).toBe(false);
      expect(pictureShown()).toBe(true);
    });

    it.each([
      ["headless", false],
      ["electron", true],
    ] as const)(
      "on a %s session, a holder flip with nothing applied %s the opening",
      (runtime, holds) => {
        const first = { ...FIRST_LIST, runtime };
        const { stream, viewerId, show } = openOn(first, FIRST_LAYOUT);
        expect(loaderUp()).toBe(true);
        show({ ...first, fitOwnerId: viewerId, revision: 2 }, shown);
        expect(loaderUp()).toBe(true);

        show(
          { ...first, applied: null, fitOwnerId: viewerId, revision: 3 },
          shown,
        );

        expect(loaderUp()).toBe(holds);
        expect(pictureShown()).toBe(true);
        if (!holds) return;
        show(
          {
            ...first,
            applied: PHONE,
            fitOwnerId: viewerId,
            revision: 4,
          },
          shown,
        );
        emitLayout(stream, 2, PHONE);
        presentFrame(stream, 2);
        expect(loaderUp()).toBe(false);
      },
    );
  });
});
