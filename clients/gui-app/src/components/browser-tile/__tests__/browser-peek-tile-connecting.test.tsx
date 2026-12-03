import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitDialogOpened,
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  liveStream as fixtureLiveStream,
  makeFreshPeekNode,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  type FakeStreamSession,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import {
  BrowserPeekTile,
  type BrowserPeekNode,
} from "@/components/browser-tile/browser-peek-tile";
import {
  recordHandoffToken,
  resetHandoffTokensForTests,
} from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import { UNAIMED_WHEEL } from "@/lib/browser-view/sessions/screencast-input-encoding";

/**
 * Input made while the tile's stream is still connecting. What reaches the
 * host must not depend on when the stream opened: each row expects the frames
 * the SAME action sends when it is made once the stream is open and the page
 * has been reported, recorded through the same tile.
 */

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

const freshNode = makeFreshPeekNode("connecting");

/** What `browser.screencast` v1.5.4 serves. */
const V154_SCREENCAST_LINE = { major: 2, minor: 1 } as const;

const HOST_LINES = [
  ["a host serving @2.2", CURRENT_SCREENCAST_LINE],
  ["a host serving @2.1", V154_SCREENCAST_LINE],
] as const;
type HostLine = (typeof HOST_LINES)[number][1];

const INPUT_KINDS: ReadonlySet<unknown> = new Set([
  "pointer",
  "keyboard",
  "insertText",
]);
const CLAIM_KINDS: ReadonlySet<unknown> = new Set(["arm", "preArm", "disarm"]);

const POINT = { clientX: 200, clientY: 300, button: 0, detail: 0 } as const;
const MOUSE = { ...POINT, pointerId: 1 } as const;
const FINGER = { ...POINT, pointerId: 3, pointerType: "touch" } as const;

function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

function overlay(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

function imeInput(): HTMLElement {
  return screen.getByRole("textbox", { name: "Browser IME input" });
}

function focusKeyInput(): HTMLElement {
  const input = imeInput();
  act(() => {
    input.focus();
  });
  return input;
}

function mouseClick(): void {
  const controls = overlay();
  fireEvent.pointerDown(controls, { ...MOUSE, buttons: 1 });
  fireEvent.pointerUp(controls, { ...MOUSE, buttons: 0 });
}

/** One thing a person does; `finish` is the part that follows the grant. */
interface Action {
  readonly begin: () => void;
  readonly finish: () => void;
}

function whole(begin: () => void): Action {
  return { begin, finish: () => {} };
}

const ACTIONS: Readonly<Record<string, Action>> = {
  "a click": whole(mouseClick),
  "a press still held at the grant": {
    begin: () => {
      fireEvent.pointerDown(overlay(), { ...MOUSE, buttons: 1 });
    },
    finish: () => {
      fireEvent.pointerUp(overlay(), { ...MOUSE, buttons: 0 });
    },
  },
  "a tap": whole(() => {
    const controls = overlay();
    fireEvent.pointerDown(controls, { ...FINGER, buttons: 1 });
    fireEvent.pointerUp(controls, { ...FINGER, buttons: 0 });
  }),
  "a swipe": whole(() => {
    const controls = overlay();
    fireEvent.pointerDown(controls, { ...FINGER, buttons: 1 });
    fireEvent.pointerMove(controls, { ...FINGER, clientY: 200, buttons: 1 });
    fireEvent.pointerUp(controls, { ...FINGER, clientY: 200, buttons: 0 });
  }),
  "a wheel": whole(() => {
    fireEvent.wheel(overlay(), { ...POINT, deltaY: 40 });
  }),
  "an Enter": whole(() => {
    const input = focusKeyInput();
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
  }),
  "typed text": whole(() => {
    const input = focusKeyInput();
    fireEvent.keyDown(input, { key: "a", code: "KeyA" });
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: "a",
      }),
    );
    fireEvent.keyUp(input, { key: "a", code: "KeyA" });
  }),
  "a paste": whole(() => {
    fireEvent.paste(focusKeyInput(), {
      clipboardData: { getData: () => "pasted" },
    });
  }),
  "a composition": whole(() => {
    const input = focusKeyInput();
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input, { data: "composed" });
  }),
  "a composition still under way at the grant": {
    begin: () => {
      fireEvent.compositionStart(focusKeyInput());
    },
    finish: () => {
      fireEvent.compositionEnd(imeInput(), { data: "composed" });
    },
  },
  "a hover": whole(() => {
    fireEvent.pointerEnter(overlay());
  }),
};

function tile(node: BrowserPeekNode, visible: boolean) {
  return (
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={node}
      completeMeans="ended"
    />
  );
}

interface MountedTile {
  readonly view: RenderResult;
  readonly node: BrowserPeekNode;
}

/** A tile whose stream is dialing: no status, no version, every send dropped. */
function mountConnecting(): MountedTile {
  cleanup();
  hookState.streamClient = new FakeStreamClient(false);
  const node = freshNode();
  return { view: renderPeekTile(tile(node, true)), node };
}

/**
 * The stream opens on a host serving `line`, which reports the tab's page as
 * it subscribes the viewer: before it can read, let alone answer, an arm.
 */
function openOn(line: HostLine, loading: boolean): void {
  const stream = liveStream();
  act(() => {
    stream.negotiatedSchemaVersion = line;
    stream.emitStatus("open");
  });
  reportPage(PAGE, loading);
}

const PAGE = "http://localhost:3000";

function reportPage(url: string, loading: boolean): void {
  const stream = liveStream();
  act(() => {
    stream.emit(
      {
        kind: "navState",
        hasBinaryPayload: false,
        url,
        canGoBack: false,
        canGoForward: false,
        loading,
      },
      null,
    );
  });
}

function dropConnection(): void {
  const stream = liveStream();
  act(() => {
    stream.negotiatedSchemaVersion = null;
    stream.emitStatus("reconnecting");
  });
}

/** The host answers the newest claim that reached it, if any did. */
function grantNewestClaim(): void {
  const stream = liveStream();
  const claim = stream.sentFrames
    .filter((frame) => frame.kind === "arm" || frame.kind === "preArm")
    .at(-1);
  if (claim === undefined) return;
  act(() => {
    stream.emit(
      {
        kind: "armed",
        hasBinaryPayload: false,
        armEpoch: Number(claim.armEpoch),
      },
      null,
    );
  });
}

/** Lets a move or wheel waiting for its animation frame go. */
function settleFrames(): void {
  act(() => {
    vi.advanceTimersByTime(50);
  });
}

/** Claims and input in wire order; an epoch or sequence only counts attempts. */
function reachedHost(): Array<Record<string, unknown>> {
  const sessions = hookState.streamClient?.sessions ?? [];
  return sessions
    .flatMap((session) => session.sentFrames)
    .filter(
      (frame) => CLAIM_KINDS.has(frame.kind) || INPUT_KINDS.has(frame.kind),
    )
    .map(({ armEpoch: _armEpoch, seq: _seq, ...frame }) => frame);
}

function inputReachedHost(): Array<Record<string, unknown>> {
  return reachedHost().filter((frame) => INPUT_KINDS.has(frame.kind));
}

/** Paints a frame of the page, so a later press has something to aim at. */
function paintPage(sequence: number): void {
  const stream = liveStream();
  act(() => {
    stream.emit(
      {
        kind: "started",
        hasBinaryPayload: false,
        frameWidth: 800,
        frameHeight: 600,
        deviceScaleFactor: 1,
      },
      null,
    );
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 600,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: 1,
        },
      },
      new Uint8Array([1, 2, 3]),
    );
  });
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  image.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  fireEvent.load(image);
}

/** `action` made once the stream is open and the page reported. */
function actAfterOpen(action: Action, line: HostLine): void {
  mountConnecting();
  openOn(line, false);
  action.begin();
  grantNewestClaim();
  action.finish();
  settleFrames();
}

const sentOnceOpenCache = new Map<
  Action,
  Map<HostLine, Array<Record<string, unknown>>>
>();

/** What `actAfterOpen` sends, recorded once for the rows that expect it. */
function sentOnceOpen(
  action: Action,
  line: HostLine,
): Array<Record<string, unknown>> {
  const byLine =
    sentOnceOpenCache.get(action) ??
    new Map<HostLine, Array<Record<string, unknown>>>();
  sentOnceOpenCache.set(action, byLine);
  const known = byLine.get(line);
  if (known !== undefined) return known;
  actAfterOpen(action, line);
  const sent = reachedHost();
  byLine.set(line, sent);
  return sent;
}

/** `action` made while connecting; `connect` is how the stream then gets there. */
function actBeforeOpen(
  action: Action,
  line: HostLine,
  connect: (mounted: MountedTile) => void,
): void {
  const mounted = mountConnecting();
  action.begin();
  connect(mounted);
  openOn(line, false);
  grantNewestClaim();
  action.finish();
  settleFrames();
}

const CONNECTS: Readonly<Record<string, (mounted: MountedTile) => void>> = {
  "just before the stream opens": () => {},
  "on a slow connect": () => {
    act(() => {
      vi.advanceTimersByTime(1_500);
    });
  },
  "before a failed redial": () => {
    dropConnection();
    dropConnection();
  },
  "before a late handoff token replaces the subscription": ({ node }) => {
    act(() => {
      recordHandoffToken(node, "handoff-token");
    });
  },
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  resetHandoffTokensForTests();
  vi.useRealTimers();
});

describe.each(HOST_LINES)(
  "input made while connecting to %s",
  (_host, line) => {
    describe.each(Object.entries(CONNECTS))("%s", (_when, connect) => {
      it.each(Object.entries(ACTIONS))(
        "sends %s as it would once open",
        (_name, action) => {
          const onceOpen = sentOnceOpen(action, line);
          expect(onceOpen.length).toBeGreaterThan(0);

          actBeforeOpen(action, line, connect);

          expect(reachedHost()).toEqual(onceOpen);
        },
      );
    });

    it.each(Object.entries(ACTIONS))(
      "sends %s made before the tile had a connection that lasts as it would once open",
      (_name, action) => {
        const onceOpen = sentOnceOpen(action, line);

        cleanup();
        hookState.streamClient = null;
        const node = freshNode();
        const view = renderPeekTile(tile(node, true));
        action.begin();
        for (const client of [
          new FakeStreamClient(false),
          null,
          new FakeStreamClient(false),
        ]) {
          hookState.streamClient = client;
          view.rerender(tile(node, true));
        }
        openOn(line, false);
        grantNewestClaim();
        action.finish();
        settleFrames();

        expect(reachedHost()).toEqual(onceOpen);
      },
    );

    it.each(Object.entries(ACTIONS))(
      "sends %s made while an opened stream is redialing as it would once open",
      (_name, action) => {
        const onceOpen = sentOnceOpen(action, line);

        mountConnecting();
        openOn(line, false);
        // Lost while the tab was still on its way to the page it is on later.
        reportPage(`${PAGE}/before`, true);
        dropConnection();
        action.begin();
        dropConnection();
        openOn(line, false);
        grantNewestClaim();
        action.finish();
        settleFrames();

        expect(reachedHost()).toEqual(onceOpen);
      },
    );

    it("keeps a click through a slow grant, both before and after open", () => {
      const grantLate = (): Array<Record<string, unknown>> => {
        act(() => {
          vi.advanceTimersByTime(1_500);
        });
        grantNewestClaim();
        settleFrames();
        return reachedHost();
      };
      mountConnecting();
      openOn(line, false);
      mouseClick();
      const onceOpen = grantLate();
      expect(
        onceOpen.map((frame) =>
          frame.kind === "pointer" ? frame.type : frame.kind,
        ),
      ).toEqual(line.minor >= 2 ? ["arm", "down", "up"] : ["arm"]);

      mountConnecting();
      mouseClick();
      openOn(line, false);

      expect(grantLate()).toEqual(onceOpen);
    });

    it.each(["a click", "a tap", "a swipe", "a wheel"])(
      "lands a second press made after %s",
      (first) => {
        const pressAfterPaint = (): Array<Record<string, unknown>> => {
          const before = reachedHost().length;
          paintPage(7);
          mouseClick();
          grantNewestClaim();
          settleFrames();
          return reachedHost().slice(before);
        };
        actAfterOpen(ACTIONS[first], line);
        const onceOpen = pressAfterPaint();
        expect(onceOpen).toMatchObject([
          { type: "down", castSequence: 7 },
          { type: "up", castSequence: 7 },
        ]);

        actBeforeOpen(ACTIONS[first], line, () => {});

        expect(pressAfterPaint()).toEqual(onceOpen);
      },
    );
  },
);

/**
 * The page is still loading when the stream opens, so the host's first report
 * says so.
 */
describe.each(HOST_LINES)(
  "input made while connecting to %s, whose page is loading",
  (_host, line) => {
    it.each(Object.entries(ACTIONS))(
      "sends %s as it would once open",
      (_name, action) => {
        mountConnecting();
        openOn(line, true);
        action.begin();
        grantNewestClaim();
        action.finish();
        settleFrames();
        const onceOpen = reachedHost();
        expect(onceOpen.length).toBeGreaterThan(0);

        mountConnecting();
        action.begin();
        openOn(line, true);
        grantNewestClaim();
        action.finish();
        settleFrames();

        expect(reachedHost()).toEqual(onceOpen);
      },
    );
  },
);

/** The tab goes to another page: what the host reports while it does. */
function goToNextPage(): void {
  reportPage(PAGE, true);
  reportPage(`${PAGE}/next`, true);
  reportPage(`${PAGE}/next`, false);
}

function openDialog(): void {
  emitDialogOpened(liveStream(), 1);
}

/** `action` on a painted page, with `beforeGrant` between it and the grant. */
function actOnPaintedPage(
  action: Action,
  line: HostLine,
  beforeGrant: () => void,
): void {
  mountConnecting();
  openOn(line, false);
  paintPage(7);
  action.begin();
  beforeGrant();
  grantNewestClaim();
  action.finish();
  settleFrames();
}

const AIMED_ACTIONS = [
  "a click",
  "a press still held at the grant",
  "a tap",
  "a swipe",
  "a wheel",
] as const;

const TYPED_ACTIONS = [
  "an Enter",
  "typed text",
  "a paste",
  "a composition",
  "a composition still under way at the grant",
] as const;

/**
 * Made just after the stream opened, and the page navigates before the grant.
 * The video picture's rows are in `screencast-unarmed-input.test.tsx`.
 */
describe("input made before its grant, with a navigation between", () => {
  it.each(AIMED_ACTIONS)(
    "sends %s to a host serving @2.2 as it would with no navigation",
    (name) => {
      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, () => {});
      const without = reachedHost();
      expect(without).toContainEqual(
        expect.objectContaining({ castSequence: 7 }),
      );

      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, goToNextPage);

      expect(reachedHost()).toEqual(without);
    },
  );

  it.each(TYPED_ACTIONS)(
    "sends one unaimed wheel for %s to a host serving @2.2, and then the next typing",
    (name) => {
      const typeNext = (): Array<Record<string, unknown>> => {
        const before = reachedHost().length;
        ACTIONS["typed text"].begin();
        return reachedHost().slice(before);
      };
      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, () => {});
      const nextWithout = typeNext();
      expect(nextWithout.length).toBeGreaterThan(0);

      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, goToNextPage);

      expect(inputReachedHost()).toEqual([
        { ...UNAIMED_WHEEL, hasBinaryPayload: false },
      ]);
      expect(typeNext()).toEqual(nextWithout);
    },
  );

  it.each([
    [
      "each of them on its own frame across a navigation",
      goToNextPage,
      [
        [7, 40],
        [8, 20],
      ],
    ],
    [
      "separate deltas on the current frame when the page stays",
      () => {},
      [
        [8, 40],
        [8, 20],
      ],
    ],
  ] as const)(
    "sends two wheels made on two frames as %s",
    (_name, beforeGrant, scrolls) => {
      mountConnecting();
      openOn(CURRENT_SCREENCAST_LINE, false);
      paintPage(7);
      fireEvent.wheel(overlay(), { ...POINT, deltaY: 40 });
      paintPage(8);
      fireEvent.wheel(overlay(), { ...POINT, deltaY: 20 });
      beforeGrant();
      grantNewestClaim();
      settleFrames();

      expect(
        inputReachedHost().map(({ castSequence, deltaY }) => [
          castSequence,
          deltaY,
        ]),
      ).toEqual(scrolls);
    },
  );

  it.each([
    ["and then the page navigates", [openDialog, goToNextPage]],
    ["after the page navigates", [goToNextPage, openDialog]],
  ] as const)(
    "sends nothing of a composition a page dialog cancels, %s",
    (_name, events) => {
      mountConnecting();
      openOn(CURRENT_SCREENCAST_LINE, false);
      paintPage(7);
      focusKeyInput();
      grantNewestClaim();
      fireEvent.compositionStart(imeInput());
      for (const happen of events) happen();

      fireEvent.compositionEnd(imeInput(), { data: "composed" });
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each([...AIMED_ACTIONS, ...TYPED_ACTIONS])(
    "sends a host serving @2.1 nothing of %s but a tap",
    (name) => {
      actOnPaintedPage(ACTIONS[name], V154_SCREENCAST_LINE, () => {});
      const without = inputReachedHost();
      expect(without.length).toBeGreaterThan(0);

      actOnPaintedPage(ACTIONS[name], V154_SCREENCAST_LINE, goToNextPage);

      expect(inputReachedHost()).toEqual(name === "a tap" ? without : []);
    },
  );
});

describe("input made before its claim could reach the host is not kept", () => {
  it.each(Object.entries(ACTIONS))(
    "drops %s when the tile shows another tab",
    (_name, action) => {
      const { view } = mountConnecting();
      action.begin();

      view.rerender(tile({ ...freshNode(), tabId: "another-tab" }, true));
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each(Object.entries(ACTIONS))(
    "drops %s when the tile is hidden",
    (_name, action) => {
      const { view, node } = mountConnecting();
      action.begin();

      view.rerender(tile(node, false));
      view.rerender(tile(node, true));
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each(Object.entries(ACTIONS))(
    "drops %s when the stream closes for good, though another is opened later",
    (_name, action) => {
      const { node } = mountConnecting();
      action.begin();

      act(() => {
        liveStream().emitFatal("not allowed");
      });
      act(() => {
        recordHandoffToken(node, "handoff-token");
      });
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each(Object.entries(ACTIONS))(
    "drops %s still waiting for its grant when an open stream is lost",
    (_name, action) => {
      mountConnecting();
      openOn(CURRENT_SCREENCAST_LINE, false);
      action.begin();

      dropConnection();
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );
});
