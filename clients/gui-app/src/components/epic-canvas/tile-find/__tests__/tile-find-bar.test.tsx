import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { TileFindBar } from "@/components/epic-canvas/tile-find/tile-find-bar";
import {
  useTileFindStore,
  type TileFindAdapter,
  type TileFindCapability,
  type TileFindInput,
  type TileFindStateSnapshot,
  type TileFindStatus,
  type TileReplaceInput,
} from "@/stores/tile-find";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";

const FIND_ONLY = new Set<TileFindCapability>(["find"]);
const REPLACE = new Set<TileFindCapability>(["find", "replace"]);
const REPLACE_ALL = new Set<TileFindCapability>([
  "find",
  "replace",
  "replaceAll",
]);

interface TestAdapter extends TileFindAdapter {
  readonly searchInputs: TileFindInput[];
  readonly replaceInputs: TileReplaceInput[];
  readonly nextMock: Mock<() => void>;
  readonly previousMock: Mock<() => void>;
  publish(snapshot: TileFindStateSnapshot): void;
}

function makeSnapshot(args: {
  readonly requestId: number;
  readonly status: TileFindStatus;
  readonly capabilities: ReadonlySet<TileFindCapability>;
  readonly query: string;
  readonly matchCase: boolean;
  readonly replaceText: string;
  readonly current: number;
  readonly total: number;
  readonly coverageMessage: string | null;
  readonly errorMessage: string | null;
}): TileFindStateSnapshot {
  return {
    requestId: args.requestId,
    status: args.status,
    capabilities: args.capabilities,
    query: args.query,
    matchCase: args.matchCase,
    replaceText: args.replaceText,
    current: args.current,
    total: args.total,
    coverageMessage: args.coverageMessage,
    errorMessage: args.errorMessage,
    activeUnitId: null,
    exactHighlight: "none",
  };
}

function createAdapter(args: {
  readonly tileInstanceId: string;
  readonly tileKind: TileKindId;
  readonly capabilities: ReadonlySet<TileFindCapability>;
}): TestAdapter {
  let snapshot = makeSnapshot({
    requestId: 0,
    status: "idle",
    capabilities: args.capabilities,
    query: "",
    matchCase: false,
    replaceText: "",
    current: 0,
    total: 0,
    coverageMessage: null,
    errorMessage: null,
  });
  const listeners = new Set<() => void>();
  const searchInputs: TileFindInput[] = [];
  const replaceInputs: TileReplaceInput[] = [];
  const nextMock = vi.fn();
  const previousMock = vi.fn();
  const publish = (next: TileFindStateSnapshot): void => {
    snapshot = next;
    listeners.forEach((listener) => listener());
  };
  return {
    tileInstanceId: args.tileInstanceId,
    tileKind: args.tileKind,
    searchInputs,
    replaceInputs,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    search: (input) => {
      searchInputs.push(input);
    },
    next: nextMock,
    previous: previousMock,
    clear: vi.fn(),
    replace: args.capabilities.has("replace")
      ? {
          replaceCurrent: (input) => {
            replaceInputs.push(input);
          },
          replaceAll: (input) => {
            replaceInputs.push(input);
          },
        }
      : null,
    nextMock,
    previousMock,
    publish,
  };
}

function registerAndOpen(adapter: TestAdapter): () => void {
  const unregister = useTileFindStore.getState().registerTarget({
    tileInstanceId: adapter.tileInstanceId,
    contentId: "content-1",
    viewTabId: "view-1",
    tileId: "pane-1",
    epicId: "epic-1",
    tileKind: adapter.tileKind,
    isEligible: true,
    adapter,
  });
  useTileFindStore.getState().openForTile(adapter.tileInstanceId);
  return unregister;
}

type PublishChatSnapshot = (
  status: TileFindStateSnapshot["status"],
  query: string,
  coverageMessage: string | null,
) => void;

function renderChatBarWithPublisher(): PublishChatSnapshot {
  const adapter = createAdapter({
    tileInstanceId: "tile-1",
    tileKind: "chat",
    capabilities: FIND_ONLY,
  });
  registerAndOpen(adapter);
  render(<TileFindBar tileInstanceId="tile-1" />);
  return (status, query, coverageMessage) => {
    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status,
          capabilities: FIND_ONLY,
          query,
          matchCase: false,
          replaceText: "",
          current: 0,
          total: 0,
          coverageMessage,
          errorMessage: null,
        }),
      );
    });
  };
}

describe("<TileFindBar />", () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    useTileFindStore.getState().resetForTests();
  });

  it("keeps its last words through a search answered at once, and says a slow one is searching", () => {
    vi.useFakeTimers();
    const publish = renderChatBarWithPublisher();
    publish("partial", "need", "Older notes are not searched.");
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    // A reading replaced within the frame was never seen, so it is not held.
    publish("partial", "needl", "3 older notes are not loaded.");
    publish("searching", "needl", null);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.queryByText("Searching")).toBeNull();
    expect(screen.getByText("Older notes are not searched.")).toBeTruthy();

    publish("ready", "needl", null);
    expect(screen.getByText("No matches")).toBeTruthy();

    publish("searching", "needle", null);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByText("Searching")).toBeTruthy();
  });

  it("says it is searching although the search keeps reporting", () => {
    vi.useFakeTimers();
    const publish = renderChatBarWithPublisher();
    publish("partial", "need", "Older notes are not searched.");
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    for (let report = 0; report < 3; report += 1) {
      publish("searching", "needle", null);
      act(() => {
        vi.advanceTimersByTime(50);
      });
    }

    expect(screen.getByText("Searching")).toBeTruthy();
    expect(screen.queryByText("Older notes are not searched.")).toBeNull();
  });

  it("renders searching, ready, partial, unavailable, error, and no-match states", () => {
    vi.useFakeTimers();
    const adapter = createAdapter({
      tileInstanceId: "tile-1",
      tileKind: "spec",
      capabilities: FIND_ONLY,
    });
    registerAndOpen(adapter);
    useTileFindStore.getState().setQuery("tile-1", "needle");
    render(<TileFindBar tileInstanceId="tile-1" />);

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "searching",
          capabilities: FIND_ONLY,
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 0,
          total: 0,
          coverageMessage: null,
          errorMessage: null,
        }),
      );
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByText("Searching")).toBeTruthy();

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "ready",
          capabilities: FIND_ONLY,
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 1,
          total: 3,
          coverageMessage: null,
          errorMessage: null,
        }),
      );
    });
    expect(screen.getByText("1 of 3")).toBeTruthy();

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "ready",
          capabilities: FIND_ONLY,
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 0,
          total: 0,
          coverageMessage: null,
          errorMessage: null,
        }),
      );
    });
    expect(screen.getByText("No matches")).toBeTruthy();

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "partial",
          capabilities: FIND_ONLY,
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 2,
          total: 5,
          coverageMessage: "Some files are not loaded.",
          errorMessage: null,
        }),
      );
    });
    expect(screen.getByText("2 of 5 partial")).toBeTruthy();

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "unavailable",
          capabilities: new Set<TileFindCapability>(),
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 0,
          total: 0,
          coverageMessage: "Not available",
          errorMessage: null,
        }),
      );
    });
    expect(screen.getByText("Not available")).toBeTruthy();

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "error",
          capabilities: FIND_ONLY,
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 0,
          total: 0,
          coverageMessage: null,
          errorMessage: "Search failed",
        }),
      );
    });
    expect(screen.getByText("Search failed")).toBeTruthy();
  });

  it("shows a collapsible replace row only when adapter capabilities allow it", () => {
    const adapter = createAdapter({
      tileInstanceId: "tile-1",
      tileKind: "ticket",
      capabilities: FIND_ONLY,
    });
    registerAndOpen(adapter);
    render(<TileFindBar tileInstanceId="tile-1" />);

    expect(screen.queryByLabelText("Replace with")).toBeNull();
    expect(screen.queryByLabelText("Expand replace")).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Find in tile" }), {
      target: { value: "needle" },
    });

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "ready",
          capabilities: REPLACE,
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 1,
          total: 1,
          coverageMessage: null,
          errorMessage: null,
        }),
      );
    });
    expect(screen.getByLabelText("Expand replace")).toBeTruthy();
    expect(screen.queryByLabelText("Replace with")).toBeNull();

    fireEvent.click(screen.getByLabelText("Expand replace"));
    expect(screen.getByLabelText("Replace with")).toBeTruthy();
    expect(screen.getByLabelText("Replace current match")).toBeTruthy();
    expect(buttonDisabled("Replace all matches")).toBe(true);

    act(() => {
      adapter.publish(
        makeSnapshot({
          requestId: 1,
          status: "ready",
          capabilities: REPLACE_ALL,
          query: "needle",
          matchCase: false,
          replaceText: "",
          current: 1,
          total: 1,
          coverageMessage: null,
          errorMessage: null,
        }),
      );
    });
    expect(buttonDisabled("Replace all matches")).toBe(false);

    fireEvent.click(screen.getByLabelText("Collapse replace"));
    expect(screen.queryByLabelText("Replace with")).toBeNull();
  });

  it("remembers replace expansion across close and reopen for the tile", () => {
    const adapter = createAdapter({
      tileInstanceId: "tile-1",
      tileKind: "spec",
      capabilities: REPLACE_ALL,
    });
    registerAndOpen(adapter);
    render(<TileFindBar tileInstanceId="tile-1" />);

    fireEvent.click(screen.getByLabelText("Expand replace"));
    expect(screen.getByLabelText("Replace with")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Close find"));
    expect(screen.queryByRole("textbox", { name: "Find in tile" })).toBeNull();

    act(() => {
      useTileFindStore.getState().openForTile("tile-1");
    });

    expect(screen.getByLabelText("Replace with")).toBeTruthy();
  });

  it("closes Find when Escape is pressed in the replacement field", () => {
    const adapter = createAdapter({
      tileInstanceId: "tile-1",
      tileKind: "spec",
      capabilities: REPLACE_ALL,
    });
    registerAndOpen(adapter);
    render(<TileFindBar tileInstanceId="tile-1" />);
    fireEvent.click(screen.getByLabelText("Expand replace"));
    const replacement = screen.getByRole("textbox", { name: "Replace with" });
    replacement.focus();

    fireEvent.keyDown(replacement, { key: "Escape" });

    expect(screen.queryByRole("textbox", { name: "Find in tile" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Replace with" })).toBeNull();
  });

  it("updates input state and dispatches search/navigation commands", () => {
    const adapter = createAdapter({
      tileInstanceId: "tile-1",
      tileKind: "review",
      capabilities: FIND_ONLY,
    });
    registerAndOpen(adapter);
    render(<TileFindBar tileInstanceId="tile-1" />);

    const input = screen.getByRole("textbox", { name: "Find in tile" });
    fireEvent.change(input, {
      target: { value: "needle" },
    });

    expect(adapter.searchInputs.at(-1)).toEqual({
      requestId: 1,
      query: "needle",
      matchCase: false,
    });

    fireEvent.click(screen.getByLabelText("Match case"));
    expect(adapter.searchInputs.at(-1)).toEqual({
      requestId: 2,
      query: "needle",
      matchCase: true,
    });

    fireEvent.keyDown(input, { key: "Enter" });
    expect(adapter.nextMock.mock.calls).toHaveLength(1);

    fireEvent.keyDown(input, {
      key: "Enter",
      shiftKey: true,
    });
    expect(adapter.previousMock.mock.calls).toHaveLength(1);
  });

  it("coalesces rapid chat typing into a single debounced search", () => {
    vi.useFakeTimers();
    try {
      const adapter = createAdapter({
        tileInstanceId: "tile-chat",
        tileKind: "chat",
        capabilities: FIND_ONLY,
      });
      registerAndOpen(adapter);
      render(<TileFindBar tileInstanceId="tile-chat" />);

      const input = screen.getByRole("textbox", { name: "Find in tile" });
      fireEvent.change(input, { target: { value: "n" } });
      fireEvent.change(input, { target: { value: "ne" } });
      fireEvent.change(input, { target: { value: "nee" } });
      fireEvent.change(input, { target: { value: "need" } });

      // No search fires per keystroke while the chat debounce window is open.
      expect(adapter.searchInputs).toHaveLength(0);

      act(() => {
        vi.advanceTimersByTime(80);
      });

      expect(adapter.searchInputs).toEqual([
        { requestId: 1, query: "need", matchCase: false },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces rapid browser typing into a single debounced search", () => {
    vi.useFakeTimers();
    try {
      const adapter = createAdapter({
        tileInstanceId: "tile-browser",
        tileKind: "browser-session",
        capabilities: FIND_ONLY,
      });
      registerAndOpen(adapter);
      render(<TileFindBar tileInstanceId="tile-browser" />);

      const input = screen.getByRole("textbox", { name: "Find in tile" });
      fireEvent.change(input, { target: { value: "n" } });
      fireEvent.change(input, { target: { value: "ne" } });
      fireEvent.change(input, { target: { value: "nee" } });
      fireEvent.change(input, { target: { value: "need" } });

      // No search fires per keystroke while the browser debounce window is
      // open - each keystroke would otherwise open its own findInPage session.
      expect(adapter.searchInputs).toHaveLength(0);

      act(() => {
        vi.advanceTimersByTime(80);
      });

      expect(adapter.searchInputs).toEqual([
        { requestId: 1, query: "need", matchCase: false },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes a pending chat search immediately on Enter, then advances", () => {
    vi.useFakeTimers();
    try {
      const adapter = createAdapter({
        tileInstanceId: "tile-chat",
        tileKind: "chat",
        capabilities: FIND_ONLY,
      });
      registerAndOpen(adapter);
      render(<TileFindBar tileInstanceId="tile-chat" />);

      const input = screen.getByRole("textbox", { name: "Find in tile" });
      fireEvent.change(input, { target: { value: "needle" } });
      expect(adapter.searchInputs).toHaveLength(0);

      // Enter before the debounce fires runs the search now (revealing the
      // first match) rather than advancing past stale matches.
      act(() => {
        fireEvent.keyDown(input, { key: "Enter" });
      });
      expect(adapter.searchInputs).toEqual([
        { requestId: 1, query: "needle", matchCase: false },
      ]);
      expect(adapter.nextMock.mock.calls).toHaveLength(0);

      // With nothing pending, Enter advances immediately and runs no new search.
      act(() => {
        fireEvent.keyDown(input, { key: "Enter" });
      });
      expect(adapter.nextMock.mock.calls).toHaveLength(1);
      expect(adapter.searchInputs).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes a pending chat search when the desktop menu advances within the debounce window", () => {
    vi.useFakeTimers();
    try {
      const adapter = createAdapter({
        tileInstanceId: "tile-chat",
        tileKind: "chat",
        capabilities: FIND_ONLY,
      });
      registerAndOpen(adapter);
      render(<TileFindBar tileInstanceId="tile-chat" />);

      const input = screen.getByRole("textbox", { name: "Find in tile" });
      fireEvent.change(input, { target: { value: "needle" } });
      // The debounce window is still open: no search has fired yet.
      expect(adapter.searchInputs).toHaveLength(0);

      // The desktop menu Find Next path goes through the store
      // (advanceActiveOwner -> next), bypassing the bar's own handleNavigate. The
      // bar-registered flush must run the pending search now (revealing the first
      // match) and skip advancing the prior query's stale matches.
      act(() => {
        useTileFindStore.getState().advanceActiveOwner(1);
      });

      expect(adapter.searchInputs).toEqual([
        { requestId: 1, query: "needle", matchCase: false },
      ]);
      expect(adapter.nextMock.mock.calls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending chat search when closing a replace-capable bar", () => {
    vi.useFakeTimers();
    try {
      const adapter = createAdapter({
        tileInstanceId: "tile-chat",
        tileKind: "chat",
        capabilities: REPLACE_ALL,
      });
      registerAndOpen(adapter);
      render(<TileFindBar tileInstanceId="tile-chat" />);

      const input = screen.getByRole("textbox", { name: "Find in tile" });
      fireEvent.change(input, { target: { value: "needle" } });
      expect(adapter.searchInputs).toHaveLength(0);

      fireEvent.click(screen.getByLabelText("Close find"));
      expect(
        screen.queryByRole("textbox", { name: "Find in tile" }),
      ).toBeNull();

      act(() => {
        vi.advanceTimersByTime(80);
      });

      expect(adapter.searchInputs).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending chat search when the bar unmounts", () => {
    vi.useFakeTimers();
    try {
      const adapter = createAdapter({
        tileInstanceId: "tile-chat",
        tileKind: "chat",
        capabilities: FIND_ONLY,
      });
      registerAndOpen(adapter);
      const view = render(<TileFindBar tileInstanceId="tile-chat" />);

      const input = screen.getByRole("textbox", { name: "Find in tile" });
      fireEvent.change(input, { target: { value: "needle" } });
      expect(adapter.searchInputs).toHaveLength(0);

      view.unmount();
      act(() => {
        vi.advanceTimersByTime(80);
        useTileFindStore.getState().advanceActiveOwner(1);
      });

      expect(adapter.searchInputs).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

function buttonDisabled(label: string): boolean {
  const element = screen.getByLabelText(label);
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${label} to resolve to a button`);
  }
  return element.disabled;
}
