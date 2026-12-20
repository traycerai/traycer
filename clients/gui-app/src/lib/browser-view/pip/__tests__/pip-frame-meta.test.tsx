import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import { usePipOwnedFrame } from "@/lib/browser-view/pip/pip-frame-capture";
import {
  HIDDEN_PIP_SNAPSHOT,
  getPipSnapshot,
  pipStore,
  type PipSnapshot,
  type PipTarget,
} from "@/lib/browser-view/pip/pip-store";

type OpenStreamHandle = {
  onFrame:
    | ((
        frame: BrowserScreencastServerFrame,
        jpegBytes: Uint8Array | null,
      ) => void)
    | null;
};

type NativePipFrameCallback = (
  frame: BrowserScreencastServerFrame,
  jpegBytes: Uint8Array | null,
) => void;

const openStream = vi.hoisted((): OpenStreamHandle => ({
  onFrame: null,
}));

const nativePip = vi.hoisted(() => {
  const state: {
    binding: {
      readonly hostId: string;
      readonly sessionId: string;
      readonly tabId: string;
      readonly registrationId: string;
    } | null;
    onFrame: NativePipFrameCallback | null;
  } = {
    binding: null,
    onFrame: null,
  };
  return {
    state,
    bridge: {
      onPipCaptureFrame: (listener: NativePipFrameCallback) => {
        state.onFrame = listener;
        return {
          dispose: () => {
            state.onFrame = null;
          },
        };
      },
      startPipCapture: () => Promise.resolve(),
      stopPipCapture: () => Promise.resolve(),
    },
  };
});

vi.mock("@/lib/browser-view/pip/pip-headless-stream", () => ({
  PIP_HEADLESS_MAX_WIDTH: 480,
  PIP_HEADLESS_MAX_HEIGHT: 360,
  PIP_HEADLESS_QUALITY: 50,
  openPipHeadlessStream: (input: {
    readonly onFrame: (
      frame: BrowserScreencastServerFrame,
      jpegBytes: Uint8Array | null,
    ) => void;
  }) => {
    openStream.onFrame = input.onFrame;
    return {
      close: () => {
        openStream.onFrame = null;
      },
    };
  },
}));

// Without a native binding, PiP takes its headless transport.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ browserView: nativePip.bridge }),
}));

vi.mock("@/lib/browser-view/sessions/electron-tab-directory", () => ({
  useElectronTabBindingOnHost: () => nativePip.state.binding,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => ({ hostId: "host-1" }),
}));

vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => ({ hostId: "host-1" }),
}));

function pipTarget(selectionId: string): PipTarget {
  return {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    selectionId,
    origin: "agent",
  };
}

function emitPipFrame(frame: BrowserScreencastServerFrame): void {
  act(() => {
    openStream.onFrame?.(frame, null);
  });
}

function pipTestDataset(testId: string): DOMStringMap {
  return screen.getByTestId(testId).dataset;
}

const PIP_STARTED_FRAME: BrowserScreencastServerFrame = {
  kind: "started",
  hasBinaryPayload: false,
  frameWidth: 800,
  frameHeight: 600,
  deviceScaleFactor: 1,
};

const PIP_JPEG_FRAME: BrowserScreencastServerFrame = {
  kind: "frame",
  hasBinaryPayload: true,
  sequence: 1,
  metadata: {
    offsetTop: 0,
    pageScaleFactor: 1,
    deviceWidth: 800,
    deviceHeight: 600,
    scrollOffsetX: 0,
    scrollOffsetY: 0,
    timestamp: 1,
  },
};

const PIP_CURSOR_FRAME: BrowserScreencastServerFrame = {
  kind: "agentCursor",
  hasBinaryPayload: false,
  type: "move",
  epoch: 4,
  normalizedX: 0.5,
  normalizedY: 0.25,
  label: "Agent",
};

const PIP_VIEWPORT_EPOCH_FRAME: BrowserScreencastServerFrame = {
  kind: "viewportEpoch",
  hasBinaryPayload: false,
  epoch: 5,
  logicalViewport: { width: 390, height: 844, dpr: 1 },
};

const PIP_RESIZED_FRAME: BrowserScreencastServerFrame = {
  kind: "resized",
  hasBinaryPayload: false,
  frameWidth: 900,
  frameHeight: 700,
};

const PIP_LEGACY_VIEWPORT_EPOCH_FRAME: BrowserScreencastServerFrame = {
  kind: "viewportEpoch",
  hasBinaryPayload: false,
  epoch: 6,
  logicalViewport: null,
};

/**
 * The non-pixel half of PiP's own subscription: frame geometry and the agent
 * cursor. Everything below the transport is real - only the stream itself is
 * stood in, so the frames travel the same `applyCaptureFrame` path production
 * uses. The transport's own key/probe behaviour is pinned against the real
 * module in `pip-headless-stream.test.ts`.
 */
function PipMetaProbe(props: { readonly snapshot: PipSnapshot }) {
  const preview = usePipOwnedFrame("epic-1", props.snapshot);
  return (
    <div
      data-testid="pip-meta-probe"
      data-selection={preview.selectionId}
      data-epoch={preview.viewportEpoch}
      data-cursor={preview.cursor?.label ?? ""}
      data-frame-size={
        preview.frameSize === null
          ? ""
          : `${String(preview.frameSize.width)}x${String(preview.frameSize.height)}`
      }
      data-logical-viewport={
        preview.logicalViewport === null
          ? ""
          : `${String(preview.logicalViewport.width)}x${String(preview.logicalViewport.height)}`
      }
    />
  );
}

afterEach(() => {
  cleanup();
  openStream.onFrame = null;
  nativePip.state.binding = null;
  nativePip.state.onFrame = null;
  pipStore.setState({ snapshotByEpicId: {} });
});

describe("usePipOwnedFrame meta", () => {
  it("surfaces the frame geometry and the agent cursor of the displayed tab", () => {
    render(
      <PipMetaProbe
        snapshot={{ ...HIDDEN_PIP_SNAPSHOT, target: pipTarget("selection-a") }}
      />,
    );

    emitPipFrame(PIP_STARTED_FRAME);
    emitPipFrame(PIP_VIEWPORT_EPOCH_FRAME);
    emitPipFrame(PIP_RESIZED_FRAME);
    emitPipFrame(PIP_CURSOR_FRAME);

    const dataset = pipTestDataset("pip-meta-probe");
    expect(dataset.selection).toBe("selection-a");
    expect(dataset.epoch).toBe("5");
    expect(dataset.frameSize).toBe("900x700");
    expect(dataset.logicalViewport).toBe("390x844");
    expect(dataset.cursor).toBe("Agent");
  });

  it("drops meta from the pending tab so it cannot paint over the displayed one", () => {
    // Mid-switch: capture has already moved to the incoming selection while
    // the outgoing one is still on screen.
    const view = render(
      <PipMetaProbe
        snapshot={{
          ...HIDDEN_PIP_SNAPSHOT,
          target: pipTarget("selection-a"),
          pendingTarget: pipTarget("selection-b"),
        }}
      />,
    );

    emitPipFrame(PIP_STARTED_FRAME);
    emitPipFrame(PIP_VIEWPORT_EPOCH_FRAME);
    emitPipFrame(PIP_CURSOR_FRAME);

    const dataset = pipTestDataset("pip-meta-probe");
    expect(dataset.frameSize).toBe("");
    expect(dataset.cursor).toBe("");
    expect(dataset.selection).toBe("selection-a");
    expect(dataset.epoch).toBeUndefined();
    expect(dataset.logicalViewport).toBe("");
    view.rerender(
      <PipMetaProbe
        snapshot={{ ...HIDDEN_PIP_SNAPSHOT, target: pipTarget("selection-b") }}
      />,
    );
    expect(dataset.selection).toBe("selection-b");
    expect(dataset.epoch).toBe("5");
    expect(dataset.logicalViewport).toBe("390x844");
  });

  it("clears logical geometry when an old host omits the viewport payload", () => {
    render(
      <PipMetaProbe
        snapshot={{ ...HIDDEN_PIP_SNAPSHOT, target: pipTarget("selection-a") }}
      />,
    );

    emitPipFrame(PIP_STARTED_FRAME);
    emitPipFrame(PIP_VIEWPORT_EPOCH_FRAME);
    emitPipFrame(PIP_LEGACY_VIEWPORT_EPOCH_FRAME);

    const dataset = pipTestDataset("pip-meta-probe");
    expect(dataset.frameSize).toBe("800x600");
    expect(dataset.logicalViewport).toBe("");
  });

  it("updates seeded stale PiP health on JPEG and keeps it live through stalled", () => {
    const target = pipTarget("selection-a");
    pipStore.setState({
      snapshotByEpicId: {
        "epic-1": {
          ...HIDDEN_PIP_SNAPSHOT,
          target,
          streamHealth: "stale",
        },
      },
    });
    render(<PipMetaProbe snapshot={{ ...HIDDEN_PIP_SNAPSHOT, target }} />);
    expect(getPipSnapshot("epic-1").streamHealth).toBe("stale");

    act(() => {
      openStream.onFrame?.(PIP_JPEG_FRAME, new Uint8Array([1, 2, 3]));
    });
    expect(getPipSnapshot("epic-1").streamHealth).toBe("live");

    emitPipFrame({ kind: "stalled", hasBinaryPayload: false });

    expect(getPipSnapshot("epic-1").streamHealth).toBe("live");
  });

  it("marks native PiP stale when the Desktop capture bridge reports stalled", () => {
    const target = pipTarget("selection-native");
    nativePip.state.binding = {
      hostId: target.hostId,
      sessionId: target.sessionId,
      tabId: target.tabId,
      registrationId: "registration-1",
    };
    pipStore.setState({
      snapshotByEpicId: {
        "epic-1": {
          ...HIDDEN_PIP_SNAPSHOT,
          target,
          streamHealth: "stale",
        },
      },
    });
    render(<PipMetaProbe snapshot={{ ...HIDDEN_PIP_SNAPSHOT, target }} />);
    expect(getPipSnapshot("epic-1").streamHealth).toBe("stale");

    act(() => {
      nativePip.state.onFrame?.(PIP_JPEG_FRAME, new Uint8Array([1, 2, 3]));
    });
    expect(getPipSnapshot("epic-1").streamHealth).toBe("live");

    act(() => {
      nativePip.state.onFrame?.(
        { kind: "stalled", hasBinaryPayload: false },
        null,
      );
    });
    expect(getPipSnapshot("epic-1").streamHealth).toBe("stale");
  });
});
