import { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import type { OpenViewRequest } from "@traycer/protocol/host/open-view";
import type { TerminalSubscribeClientFrame } from "@traycer/protocol/host/terminal/subscribe";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { OpenViewClient } from "@traycer-clients/shared/host-transport/open-view-client";
import type { TerminalStreamCallbacks } from "@traycer-clients/shared/host-transport/terminal-stream-client";
import type { SelectedPaneProps } from "@/components/epic-canvas/opening/selected-pane";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { EpicTerminalRef } from "@/stores/epics/canvas/types";
import {
  createTerminalSessionStore,
  type TerminalWrite,
} from "@/stores/terminals/terminal-session-store";
import { TerminalOutput } from "../machine-opening-prepare";
import { MachineOpeningSurface } from "../machine-opening-surface";
import type { TerminalXtermHostProps } from "../terminal-tile-xterm";

const xtermHarness = vi.hoisted(
  (): {
    props: TerminalXtermHostProps | null;
    writes: TerminalWrite[];
    paint: (() => void) | null;
  } => ({ props: null, writes: [], paint: null }),
);

vi.mock("@/hooks/agent/use-terminal-tile-bootstrap", () => ({
  TerminalXtermHost: (props: TerminalXtermHostProps) => {
    const { onWriterReady, onTerminalReady } = props;
    useEffect(() => {
      const terminal = new Terminal({ rows: 24 });
      vi.spyOn(terminal, "refresh").mockImplementation(() => undefined);
      Object.defineProperty(terminal, "onRender", {
        value: (listener: (range: { start: number; end: number }) => void) => {
          xtermHarness.paint = () => listener({ start: 0, end: 23 });
          return {
            dispose: () => {
              xtermHarness.paint = null;
            },
          };
        },
      });
      onWriterReady((write) => xtermHarness.writes.push(write));
      onTerminalReady?.(terminal);
      return () => {
        onWriterReady(null);
        terminal.dispose();
      };
    }, [onTerminalReady, onWriterReady]);
    xtermHarness.props = props;
    return <div data-testid="test-terminal" />;
  },
}));

vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
}));
vi.mock("@/hooks/workspace/use-read-file-query", () => ({
  useStageMachineRead: () => undefined,
}));
vi.mock("../terminal-quote/terminal-quote-overlay", () => ({
  TerminalQuoteOverlay: () => null,
}));

const request = {
  epicId: "epic-a",
  environmentId: null,
  hostId: "host-a",
  home: { kind: "local", hostId: "host-a", generation: 1 },
  windowId: "window-a",
  paneId: "pane-a",
  generation: 1,
  resource: {
    kind: "terminal",
    sessionId: "terminal-a",
    incarnation: "current",
  },
  preview: 1,
} satisfies OpenViewRequest;

function bufferCurrentOutput(callbacks: TerminalStreamCallbacks) {
  callbacks.onConnectionStatus("open", null, null, null);
  const sessionId = "terminal-a";
  callbacks.onSnapshot(
    {
      kind: "snapshot",
      hasBinaryPayload: false,
      sessionId,
      session: {
        sessionId,
        epicId: request.epicId,
        sessionKind: "terminal",
        cwd: "/repo",
        shellCommand: "sh",
        shellArgs: [],
        cols: 80,
        rows: 24,
        status: "running",
        exitCode: null,
        createdAt: 1,
        title: null,
      },
      scrollback: "current snapshot",
    },
    "current snapshot",
  );
  callbacks.onData(
    { kind: "data", hasBinaryPayload: false, sessionId, chunk: "catch-up" },
    "catch-up",
  );
}

function createPane() {
  const client = new FakeStreamClient(true);
  const opening = new OpenViewClient({
    client,
    request,
    onEvent: vi.fn(),
    onClose: vi.fn(),
  });
  const abort = new AbortController();
  const { signal } = abort;
  const permits = () => !signal.aborted;
  const canAct = vi.spyOn(opening, "canAct").mockReturnValue(false);
  vi.spyOn(opening, "permits").mockImplementation(permits);
  const stream: { callbacks: TerminalStreamCallbacks | null } = {
    callbacks: null,
  };
  const sendAction = vi.fn<(frame: TerminalSubscribeClientFrame) => void>();
  const handle = createTerminalSessionStore({
    scope: { kind: "epic", epicId: request.epicId },
    sessionId: "terminal-a",
    cols: 80,
    rows: 24,
    viewer: "cache",
    reattachMode: "live",
    opening: { canAct: () => permits() && opening.canAct(), fail: vi.fn() },
    streamClientFactory: ({ callbacks }) => {
      stream.callbacks = callbacks;
      return { supportsViewerFrames: () => true, sendAction, close: vi.fn() };
    },
  });
  if (!stream.callbacks)
    throw new Error("The terminal store did not open a stream");
  bufferCurrentOutput(stream.callbacks);

  const binding = { attemptId: "attempt-a", viewId: "view-a" };
  const onPaint = vi.fn();
  const pane: SelectedPaneProps<EpicTerminalRef> = {
    ...binding,
    request,
    client,
    opening,
    signal,
    binding,
    epicId: request.epicId,
    tileId: "pane-a",
    viewTabId: "tab-a",
    node: {
      id: handle.sessionId,
      type: "terminal",
      hostId: request.hostId,
      instanceId: "instance-a",
      name: "Terminal",
      titleSource: "default",
      cwd: "/repo",
    },
    isActive: true,
    subscriberId: "subscriber-a",
    readId: null,
    phase: "confirmed",
    grant: {
      kind: "granted",
      hasBinaryPayload: false,
      binding,
      sequence: 0,
      remainingMs: 10_000,
      canDraft: false,
      home: request.home,
      environmentId: null,
    },
    dispatch: {
      begin: () => (permits() && opening.canAct() ? Symbol("gesture") : null),
      allows: (token) => token !== null && permits() && opening.canAct(),
    },
    preview: null,
    pendingRead: null,
    authoritative: new TerminalOutput(handle),
    cut: { revision: "incarnation-a", anchor: "tail", window: 0, empty: false },
    apply: vi.fn(),
    stage: vi.fn(),
    fail: vi.fn(),
    retry: vi.fn(),
    anchor: vi.fn(),
    page: vi.fn(),
    discard: vi.fn(),
    onPaint,
  };
  const leave = () => {
    abort.abort();
    handle.dispose();
    opening.close();
  };
  return { pane, canAct, sendAction, onPaint, abort, leave };
}

afterEach(() => {
  cleanup();
  xtermHarness.props = null;
  xtermHarness.writes = [];
  xtermHarness.paint = null;
});

describe("MachineOpeningSurface terminal handoff", () => {
  it("waits for the ordered snapshot parse and full paint before focus, input and resize", () => {
    const { pane, canAct, sendAction, onPaint, abort, leave } = createPane();
    const view = render(
      <TabHostContext value={request.hostId}>
        <MachineOpeningSurface {...pane} />
      </TabHostContext>,
    );
    try {
      const terminal = screen.getByTestId("test-terminal");
      const mounted = xtermHarness.props;
      if (!mounted) throw new Error("The pane did not mount xterm");
      expect(mounted.shouldFocusOnActivePane).toBe(false);
      expect(mounted.registerImperativeFocus).toBe(false);
      expect(xtermHarness.writes.map((write) => write.kind)).toEqual([
        "snapshot",
        "live",
      ]);
      mounted.onContainerResize(100, 32);
      mounted.onUserInput("before handoff");
      expect(sendAction).not.toHaveBeenCalled();

      const [snapshot, catchUp] = xtermHarness.writes;
      act(() => snapshot.onAckable());
      expect(xtermHarness.paint).toBeNull();
      act(() => catchUp.onAckable());
      expect(onPaint).not.toHaveBeenCalled();
      act(() => xtermHarness.paint?.());
      expect(onPaint).toHaveBeenCalledOnce();

      canAct.mockReturnValue(true);
      view.rerender(
        <TabHostContext value={request.hostId}>
          <MachineOpeningSurface {...pane} phase="live" />
        </TabHostContext>,
      );
      expect(xtermHarness.props?.shouldFocusOnActivePane).toBe(true);
      expect(xtermHarness.props?.registerImperativeFocus).toBe(true);
      expect(
        fireEvent.keyDown(terminal, { code: "KeyA", key: "a", repeat: true }),
      ).toBe(false);
      expect(fireEvent.keyDown(terminal, { code: "KeyA", key: "a" })).toBe(
        true,
      );
      mounted.onUserInput("after handoff");
      expect(sendAction.mock.calls.map(([frame]) => frame)).toMatchObject([
        { kind: "resize", cols: 100, rows: 32 },
        { kind: "viewer", viewer: "presentation" },
        { kind: "write", data: "after handoff" },
      ]);

      abort.abort();
      mounted.onContainerResize(110, 40);
      mounted.onUserInput("after leave");
      expect(sendAction).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
      leave();
    }
  });
});
