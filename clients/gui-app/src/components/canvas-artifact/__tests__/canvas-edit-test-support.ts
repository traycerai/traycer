import { act } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { vi, type MockInstance } from "vitest";
import type { SandboxFrameProps } from "@/components/sandbox/sandbox-frame";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { CanvasElementCapture } from "@traycer/protocol/persistence/epic/messages";
import { markMayHaveReachedHost } from "@traycer/protocol/host-transport/remote/rpc-types";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { SendToMenuClosed } from "@/components/task-bots/use-send-to-menu-closed";
import type { SandboxServedPages } from "@/lib/sandbox/bridge-host";
import type {
  CanvasBox,
  CanvasElement,
  CanvasElementBox,
} from "@/lib/sandbox/canvas-bridge";
import type { DrawnElement } from "@/lib/sandbox/draw-element";
import { pageView } from "../test-support/page-view";
import {
  CanvasFrameRegistry,
  type CanvasCommentView,
} from "../canvas-frame-registry";
import type { CanvasSelection } from "../canvas-selection-store";
import type { CanvasEditVariables } from "../use-artboard-edit";

const ARTIFACT_ID = "canvas-1";
export const BOARD_PATH = "boards/home.html";

export interface PendingSave {
  readonly variables: CanvasEditVariables;
  readonly settle: (response: EpicEditArtboardResponse) => void;
  readonly fail: (error: Error) => void;
}

/**
 * Each save is a promise the test settles by hand, so a component can be
 * observed while the host is still answering. Reset it in `beforeEach`.
 */
export const pendingSaves: PendingSave[] = [];

/** For a `SandboxFrame` stand-in: its source is the page on screen. */
export function useReportedSource({
  source,
  onSource,
}: SandboxFrameProps): void {
  useLayoutEffect(() => {
    onSource?.(source);
    return () => onSource?.(null);
  }, [source, onSource]);
}

/** The module a test installs with `vi.mock("../use-artboard-edit", ...)`. */
export function artboardEditModule() {
  return {
    // A computer serves the canvas in these suites.
    useCanvasEditComputerNeeded: () => false,
    useArtboardEdit: () => {
      const [inFlight, setInFlight] = useState(0);
      return {
        computerNeeded: false,
        mayBeSaved: (error: unknown) =>
          error instanceof HostRpcError &&
          hostWriteFailureOutcome(error, "host-1") === "unknown",
        isPending: inFlight > 0,
        mutateAsync: (variables: CanvasEditVariables) => {
          setInFlight((count) => count + 1);
          return new Promise<EpicEditArtboardResponse>((resolve, reject) => {
            pendingSaves.push({
              variables,
              settle: (response) => {
                setInFlight((count) => count - 1);
                resolve(response);
              },
              fail: (error) => {
                setInFlight((count) => count - 1);
                reject(error);
              },
            });
          });
        },
      };
    },
  };
}

export const SAVED: EpicEditArtboardResponse = {
  ok: true,
  tid: "t",
  sha256After: "a".repeat(64),
  splices: [],
};

export const REFUSED: EpicEditArtboardResponse = {
  ok: false,
  reason: "stale",
  detail: "The artboard changed. Select the element again and retry.",
};

export async function settleSave(
  index: number,
  response: EpicEditArtboardResponse,
): Promise<void> {
  await act(async () => {
    pendingSaves[index].settle(response);
    await Promise.resolve();
  });
}

export async function failSave(index: number): Promise<void> {
  await act(async () => {
    pendingSaves[index].fail(new Error("host unreachable"));
    await Promise.resolve();
  });
}

/** The save left, and its answer never came. */
export async function loseAnswer(index: number): Promise<void> {
  const error = new HostRpcError({
    code: "RPC_ERROR",
    message: "no answer",
    requestId: "request-1",
    method: "epic.editArtboard",
    fatalDetails: null,
  });
  markMayHaveReachedHost(error);
  await act(async () => {
    pendingSaves[index].fail(error);
    await Promise.resolve();
  });
}

export function canvasElement(
  overrides: Partial<CanvasElement>,
): CanvasElement {
  return {
    marker: 12,
    tid: "t",
    tagName: "p",
    selector: "p",
    elementId: null,
    classNames: [],
    textPreview: "Hello",
    ariaRole: null,
    accessibleName: null,
    box: { x: 40, y: 100, width: 200, height: 24 },
    computedStyles: [],
    node: "1",
    generated: false,
    ...overrides,
  };
}

/** An element as a comment attached to a message keeps it. */
export function attachedElement(
  overrides: Partial<CanvasElementCapture>,
): CanvasElementCapture {
  return {
    selector: "p",
    tagName: "p",
    elementId: null,
    classNames: [],
    textPreview: "Hello",
    ariaRole: null,
    accessibleName: null,
    boundingBox: {
      x: 40,
      y: 100,
      width: 200,
      height: 24,
      top: 100,
      right: 240,
      bottom: 124,
      left: 40,
    },
    computedStyles: [],
    sourceRange: null,
    tid: null,
    textRange: null,
    ...overrides,
  };
}

/** A canvas view as the editor reports it: comment mode is the armed tool. */
export function canvasCommentView(
  commenting: boolean,
  setCommenting: (enabled: boolean) => void,
  order: readonly string[],
): CanvasCommentView {
  return {
    tool: commenting ? "comment" : "select",
    play: false,
    playedBoard: null,
    commenting,
    setCommenting,
    outlinesSelection: true,
    order,
    drawn: { pages: [""], boards: [] },
    sourceForBoard: () => null,
    revealBoard: () => true,
    notePages: new Map(),
    placedBoards: new Map(),
    placedOn: () => ({ notes: new Map(), boards: new Map() }),
    revealCanvasPin: () => true,
    page: null,
    clearNodeSelection: () => undefined,
  };
}

/** What a page answers of an element it has at `box`, with it all there to see. */
export function placeInView(box: CanvasBox): CanvasElementBox {
  return { ...box, isCutOff: false };
}

export function textSelection(
  range: { readonly start: number; readonly end: number } | null,
  elementOverrides: Partial<CanvasElement>,
): CanvasSelection {
  const element = canvasElement(elementOverrides);
  return {
    artifactId: ARTIFACT_ID,
    boardPath: BOARD_PATH,
    page: null,
    servedSha256: "sha-served",
    element,
    textRange:
      range === null
        ? null
        : {
            element,
            start: range.start,
            end: range.end,
            quote: "quote",
            rects: [{ x: 40, y: 100, width: 50, height: 20 }],
          },
  };
}

/**
 * A selection of `start..end` inside an element whose text is `text`, quoting
 * exactly what the page would: the toolbar refuses a range whose quote is not
 * the source text at that range.
 */
export function quotedSelection(
  text: string,
  start: number,
  end: number,
  elementOverrides: Partial<CanvasElement>,
): CanvasSelection {
  const selection = textSelection({ start, end }, elementOverrides);
  if (selection.textRange === null) throw new Error("range expected");
  return {
    ...selection,
    textRange: { ...selection.textRange, quote: text.slice(start, end) },
  };
}

/** An element that a script made: nothing in its file names it. */
export const SCRIPT_MADE = quotedSelection("Hello", 0, 5, {
  node: "1",
  generated: true,
  marker: null,
  tid: null,
});

/** What a page answers with when it has drawn these bytes. */
export function drawingOf(bytes: Uint8Array): DrawnElement {
  return {
    picture: `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`,
    box: SCRIPT_MADE.element.box,
  };
}

const bridges: SandboxBridgeHost[] = [];

function createRealBridge(
  pages: SandboxServedPages | null,
  post: (message: unknown) => void,
): SandboxBridgeHost {
  const host = new SandboxBridgeHost({
    document: {
      kind: "served",
      canvas: true,
      nonce: "n",
      forwardedShortcuts: [],
      pages,
    },
    hostContext: {
      theme: "light",
      styles: { variables: {} },
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      platform: "desktop",
    },
    hostVersion: "9.9.9",
    post,
    events: {
      onStatus: () => undefined,
      onSize: () => undefined,
      onOpenLink: () => Promise.resolve(true),
      onShortcut: () => undefined,
      onRequestTeardown: () => undefined,
      onScrollGesture: () => undefined,
      onWheel: () => undefined,
    },
    appRequests: null,
  });
  bridges.push(host);
  return host;
}

/** A real single-document bridge for tests that replace one method with `vi.spyOn`. */
export function realBridge(): SandboxBridgeHost {
  return createRealBridge(null, () => undefined);
}

/** A real single-document bridge that keeps what it posts to its page. */
export function recordingBridge(): {
  readonly bridge: SandboxBridgeHost;
  readonly posted: readonly unknown[];
} {
  const posted: unknown[] = [];
  const bridge = createRealBridge(null, (message) => posted.push(message));
  return { bridge, posted };
}

/** A real multi-page bridge for tests that exercise served-document changes. */
export function realBridgeWithPages(
  pages: SandboxServedPages,
): SandboxBridgeHost {
  return createRealBridge(pages, () => undefined);
}

export function disposeBridges(): void {
  for (const host of bridges.splice(0)) host.dispose();
}

export interface MountedTestBoard {
  readonly registry: CanvasFrameRegistry;
  readonly frame: HTMLIFrameElement;
  readonly bridge: SandboxBridgeHost;
  readonly draw: MockInstance<SandboxBridgeHost["drawElement"]>;
}

/**
 * A board of 640 by 360 in the window's corner. Its page draws nothing until a
 * test says what it draws.
 */
export function mountedTestBoard(bridge: SandboxBridgeHost): MountedTestBoard {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  Object.defineProperty(frame, "clientWidth", { value: 640 });
  Object.defineProperty(frame, "clientHeight", { value: 360 });
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360);
  const registry = registryServing(bridge, SCRIPT_MADE.servedSha256);
  registry.update(BOARD_PATH, { frame });
  registry.setView(pageView({}));
  return {
    registry,
    frame,
    bridge,
    draw: vi.spyOn(bridge, "drawElement").mockResolvedValue(null),
  };
}

/** What a test has waiting on the close of the Send to list, beside the send. */
export const besideTheSend = { onPickerClosed: (): void => undefined };

/** The real wait for the list's close, with the test told of it after the send. */
export async function sendToMenuClosedModule() {
  const { useSendToMenuClosed } = await vi.importActual<
    typeof import("@/components/task-bots/use-send-to-menu-closed")
  >("@/components/task-bots/use-send-to-menu-closed");
  return {
    useSendToMenuClosed: (): SendToMenuClosed => {
      const picker = useSendToMenuClosed();
      return {
        ...picker,
        awaitClosed: () => {
          const closed = picker.awaitClosed();
          // Registered once the send waits on `closed` itself: told after it.
          queueMicrotask(
            () => void closed.then(() => besideTheSend.onPickerClosed()),
          );
          return closed;
        },
      };
    },
  };
}

/** A registry whose board is mounted, answering through `bridge`, serving `sha256`. */
export function registryServing(
  bridge: SandboxBridgeHost | null,
  sha256: string | null,
): CanvasFrameRegistry {
  const registry = new CanvasFrameRegistry();
  registry.update(BOARD_PATH, { bridge, sha256, page: null });
  return registry;
}
