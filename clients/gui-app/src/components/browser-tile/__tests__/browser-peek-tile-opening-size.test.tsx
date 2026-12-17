import "../../../../__tests__/test-browser-apis";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  PEEK_NODE,
  peekSessions,
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  liveStream as fixtureLiveStream,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  type FakeStreamSession,
  ScreencastLineStreamClient,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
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
  readonly streamLive: boolean;
  readonly connectionGeneration: number;
}

interface SentReport {
  readonly claim: boolean;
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
    supportsNativeBrowserShape: list.agentActing,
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
    <BrowserSessionsContext.Provider value={sessionsFor(list, reportViewport)}>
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
  act(() => {
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: PHONE.width,
          deviceHeight: PHONE.height,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: sequence,
        },
      },
      new Uint8Array([sequence, 2, 3]),
    );
  });
  fireEvent.load(screen.getByAltText<HTMLImageElement>("Browser screencast"));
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

interface OpenTile {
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
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
    PHONE.width,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    PHONE.height,
  );
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const reports: SentReport[] = [];
  const reportViewport: BrowserSessionsState["reportViewport"] = (report) => {
    reports.push({ claim: report.claim, viewerId: report.viewerId });
  };
  const view = renderPeekTile(
    tile(list, reportViewport, { visible: true, focused: true }),
  );
  const claim = reports.find((report) => report.claim);
  if (claim === undefined) throw new Error("the opening sent no Fit claim");
  const stream = fixtureLiveStream(hookState);
  emitLayout(stream, 1, picture);
  started(stream, picture);
  presentFrame(stream, 1);
  expect(pictureShown()).toBe(true);
  return {
    stream,
    viewerId: claim.viewerId,
    show: (list, shown) => {
      view.rerender(tile(list, reportViewport, shown));
    },
  };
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

  it("ends the opening, showing the picture, when the agent acts on the tab", () => {
    const { show } = openOnTheOldLayout();

    show(
      { ...FIRST_LIST, agentActing: true },
      { visible: true, focused: true },
    );

    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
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

  it("does not open again when the tile is hidden and shown with the window not focused", () => {
    const { show } = openOnTheOldLayout();

    show(FIRST_LIST, { visible: false, focused: false });
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    show(FIRST_LIST, { visible: true, focused: true });

    expect(loaderUp()).toBe(false);
    expect(pictureShown()).toBe(true);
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
