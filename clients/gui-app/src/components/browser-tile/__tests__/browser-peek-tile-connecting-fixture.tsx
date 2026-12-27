import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { afterEach, beforeEach, vi } from "vitest";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  liveStream as fixtureLiveStream,
  makeFreshPeekNode,
  type FakeStreamSession,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import {
  BrowserPeekTile,
  type BrowserPeekNode,
} from "@/components/browser-tile/browser-peek-tile";
import { resetHandoffTokensForTests } from "@/lib/browser-view/sessions/screencast-handoff-tokens";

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

export { hookState };

export const freshNode = makeFreshPeekNode("connecting");

/** What `browser.screencast` v1.5.4 serves. */
export const V154_SCREENCAST_LINE = { major: 2, minor: 1 } as const;

export const HOST_LINES = [
  ["a current host", CURRENT_SCREENCAST_LINE],
  ["a host serving @2.1", V154_SCREENCAST_LINE],
] as const;
export type HostLine = (typeof HOST_LINES)[number][1];

const INPUT_KINDS: ReadonlySet<unknown> = new Set([
  "pointer",
  "keyboard",
  "insertText",
]);
const CLAIM_KINDS: ReadonlySet<unknown> = new Set(["arm", "preArm", "disarm"]);

export const POINT = {
  clientX: 200,
  clientY: 300,
  button: 0,
  detail: 0,
} as const;
const MOUSE = { ...POINT, pointerId: 1 } as const;
const FINGER = { ...POINT, pointerId: 3, pointerType: "touch" } as const;

export function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

export function overlay(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

export function imeInput(): HTMLElement {
  return screen.getByRole("textbox", { name: "Browser IME input" });
}

export function focusKeyInput(): HTMLElement {
  const input = imeInput();
  act(() => {
    input.focus();
  });
  return input;
}

export function mouseClick(): void {
  const controls = overlay();
  fireEvent.pointerDown(controls, { ...MOUSE, buttons: 1 });
  fireEvent.pointerUp(controls, { ...MOUSE, buttons: 0 });
}

/** One thing a person does; `finish` is the part that follows the grant. */
export interface Action {
  readonly begin: () => void;
  readonly finish: () => void;
}

function whole(begin: () => void): Action {
  return { begin, finish: () => {} };
}

export const ACTIONS: Readonly<Record<string, Action>> = {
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

export function tile(node: BrowserPeekNode, visible: boolean) {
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

export interface MountedTile {
  readonly view: RenderResult;
  readonly node: BrowserPeekNode;
}

/** A tile whose stream is dialing: no status, no version, every send dropped. */
export function mountConnecting(): MountedTile {
  cleanup();
  hookState.streamClient = new FakeStreamClient(false);
  const node = freshNode();
  return { view: renderPeekTile(tile(node, true)), node };
}

/**
 * The stream opens on a host serving `line`, which reports the tab's page as
 * it subscribes the viewer: before it can read, let alone answer, an arm.
 */
export function openOn(line: HostLine, loading: boolean): void {
  const stream = liveStream();
  act(() => {
    stream.negotiatedSchemaVersion = line;
    stream.emitStatus("open");
  });
  reportPage(PAGE, loading);
}

export const PAGE = "http://localhost:3000";

export function reportPage(url: string, loading: boolean): void {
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

export function dropConnection(): void {
  const stream = liveStream();
  act(() => {
    stream.negotiatedSchemaVersion = null;
    stream.emitStatus("reconnecting");
  });
}

/** The host answers the newest claim that reached it, if any did. */
export function grantNewestClaim(): void {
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
export function settleFrames(): void {
  act(() => {
    vi.advanceTimersByTime(50);
  });
}

/** Claims and input in wire order; an epoch or sequence only counts attempts. */
export function reachedHost(): Array<Record<string, unknown>> {
  const sessions = hookState.streamClient?.sessions ?? [];
  return sessions
    .flatMap((session) => session.sentFrames)
    .filter(
      (frame) => CLAIM_KINDS.has(frame.kind) || INPUT_KINDS.has(frame.kind),
    )
    .map(({ armEpoch: _armEpoch, seq: _seq, ...frame }) => frame);
}

export function inputReachedHost(): Array<Record<string, unknown>> {
  return reachedHost().filter((frame) => INPUT_KINDS.has(frame.kind));
}

/** Paints a frame of the page, so a later press has something to aim at. */
export function paintPage(sequence: number): void {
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

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  resetHandoffTokensForTests();
  vi.useRealTimers();
});
