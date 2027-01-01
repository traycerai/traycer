import type { LegendListRef } from "@legendapp/list/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef, type ReactNode, type RefObject } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatTurnMinimap } from "@/components/chat/chat-turn-minimap";
import { shouldMountChatTurnMinimap } from "@/components/chat/chat-turn-minimap-logic";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  useTileMinimapStore,
  type TileMinimapAdapter,
} from "@/stores/tile-minimap";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  DEFAULT_UI_FONT_SIZE,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { makeMessage } from "./chat-message-fixtures";

function user(index: number, content: string): ChatMessageModel {
  return { ...makeMessage(index, "user"), content };
}

function assistant(index: number, content: string): ChatMessageModel {
  return { ...makeMessage(index, "assistant"), content };
}

function makeTranscript(turnCount: number): ChatMessageModel[] {
  return Array.from({ length: turnCount }, (_unused, index) => [
    user(index * 2, `Question ${index}`),
    assistant(index * 2 + 1, `Reply ${index}`),
  ]).flat();
}

function makeListRef(input: {
  readonly scroll: number;
  readonly scrollLength: number;
  readonly length?: number;
  readonly rowSize?: number;
}): RefObject<LegendListRef | null> {
  const rowSize = input.rowSize ?? 100;
  const scrollableNode = document.createElement("div");
  const list: Pick<LegendListRef, "getState" | "getScrollableNode"> = {
    getState: () =>
      ({
        scroll: input.scroll,
        scrollLength: input.scrollLength,
        data: { length: input.length ?? Number.MAX_SAFE_INTEGER },
        positionAtIndex: (index: number) => index * rowSize,
        sizeAtIndex: () => rowSize,
      }) as never,
    getScrollableNode: () => scrollableNode,
  };
  return { current: list as LegendListRef };
}

async function flushFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
  });
}

function renderMinimap(
  input:
    | {
        readonly messages?: ReadonlyArray<ChatMessageModel>;
        readonly scroll?: number;
        readonly scrollLength?: number;
        readonly listStart?: number;
        readonly listLength?: number;
        readonly rowSize?: number;
        readonly viewportHeight?: number;
        readonly viewportWidth?: number;
        readonly shown?: boolean;
        readonly side?: "left" | "right";
      }
    | undefined,
) {
  const options = input ?? {};
  const messages = options.messages ?? makeTranscript(12);
  const viewport = document.createElement("div");
  const width = options.viewportWidth ?? 1200;
  const height = options.viewportHeight ?? 600;
  viewport.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    width,
    height,
    top: 0,
    right: width,
    bottom: height,
    left: 0,
    toJSON: () => ({}),
  });
  document.body.append(viewport);
  const refreshRef: RefObject<() => void> = { current: () => undefined };
  const onSelect = vi.fn<(messageId: string) => void>();
  const atEndRef: RefObject<boolean> = { current: false };
  render(
    <ChatTurnMinimap
      picture={null}
      bottomInset={0}
      inViewRefreshRef={refreshRef}
      listStartRef={{ current: options.listStart ?? 0 }}
      listRef={makeListRef({
        scroll: options.scroll ?? 1050,
        scrollLength: options.scrollLength ?? 160,
        length: options.listLength,
        rowSize: options.rowSize,
      })}
      atEndRef={atEndRef}
      rows={transcriptListRows({
        window: null,
        rendered: messages,
        splitLongTurns: true,
        oldHistory: null,
      })}
      transcriptWindow={null}
      teammateChat={false}
      onRailDrawsChange={() => undefined}
      onSelect={onSelect}
      shown={options.shown ?? true}
      side={options.side ?? "right"}
      topOffsetAdjustmentRef={{ current: 0 }}
      viewportRef={{ current: viewport }}
    />,
  );
  return { atEndRef, onSelect, refreshRef };
}

function activeTickMessageId(): string | null {
  return (
    document
      .querySelector(
        '[data-testid="chat-turn-minimap-tick"][data-active="true"]',
      )
      ?.getAttribute("data-message-id") ?? null
  );
}

function renderRegisteredMinimap(input: {
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly side: "left" | "right";
}) {
  const viewport = document.createElement("div");
  const measureRect = vi.fn(() => new DOMRect(0, 0, 1200, 600));
  viewport.getBoundingClientRect = measureRect;
  document.body.append(viewport);
  const onSelect = vi.fn<(messageId: string) => void>();
  const tree = (messages: ReadonlyArray<ChatMessageModel>) => (
    <TileMinimapScope tileInstanceId="tile-1">
      <ChatTurnMinimap
        picture={null}
        bottomInset={0}
        inViewRefreshRef={{ current: () => undefined }}
        listStartRef={{ current: 0 }}
        listRef={makeListRef({ scroll: 0, scrollLength: 160 })}
        atEndRef={{ current: false }}
        rows={transcriptListRows({
          window: null,
          rendered: messages,
          splitLongTurns: true,
          oldHistory: null,
        })}
        transcriptWindow={null}
        teammateChat={false}
        onRailDrawsChange={() => undefined}
        onSelect={onSelect}
        shown
        side={input.side}
        topOffsetAdjustmentRef={{ current: 0 }}
        viewportRef={{ current: viewport }}
      />
    </TileMinimapScope>
  );
  const view = render(tree(input.messages));
  return {
    measureRect,
    onSelect,
    rerender: (messages: ReadonlyArray<ChatMessageModel>): void => {
      act(() => {
        view.rerender(tree(messages));
      });
    },
  };
}

function registeredAdapter(): TileMinimapAdapter {
  const adapter =
    useTileMinimapStore.getState().targetsByTileInstanceId["tile-1"]?.adapter;
  if (adapter === undefined) throw new Error("no minimap adapter registered");
  return adapter;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  useSettingsStore.setState({ uiFontSize: DEFAULT_UI_FONT_SIZE });
  useTileMinimapStore.setState({ targetsByTileInstanceId: {} });
});

describe("ChatTurnMinimap", () => {
  it("shows one item for a new chat with only a user message", async () => {
    renderMinimap({ messages: [user(0, "New chat")], scroll: 0 });
    await flushFrame();

    expect(screen.getAllByTestId("chat-turn-minimap-tick")).toHaveLength(1);
  });

  it("uses up to half the tile height around the current query", async () => {
    renderMinimap({ messages: makeTranscript(50), scroll: 5000 });
    await flushFrame();

    expect(screen.getAllByTestId("chat-turn-minimap-tick")).toHaveLength(35);
    expect(
      screen
        .getAllByTestId("chat-turn-minimap-tick")[0]
        .hasAttribute("data-minimap-rail-tick"),
    ).toBe(true);
    expect(
      screen.getByTestId("chat-turn-minimap-hit-strip").className,
    ).toContain("mask-image");
    expect(
      screen
        .getAllByTestId("chat-turn-minimap-tick")
        .filter((tick) =>
          tick.matches('[data-active="true"][data-message-id="message-50"]'),
        ),
    ).toHaveLength(1);
  });

  it("shows fewer bars when the tile height shrinks", async () => {
    renderMinimap({
      messages: makeTranscript(50),
      scroll: 5000,
      viewportHeight: 400,
    });
    await flushFrame();

    expect(screen.getAllByTestId("chat-turn-minimap-tick")).toHaveLength(23);
  });

  it("opens the full list at the current user query with one active row", async () => {
    renderMinimap(undefined);
    await flushFrame();
    fireEvent.mouseEnter(
      screen.getByRole("group", { name: "Message minimap controls" }),
    );

    const card = screen.getByTestId("chat-turn-minimap-card");
    expect(screen.getAllByTestId("chat-turn-minimap-tick")).toHaveLength(12);
    expect(card.querySelectorAll("[data-minimap-list-row]")).toHaveLength(12);
    expect(
      card.querySelector<HTMLElement>("[data-minimap-list-card]")?.className,
    ).toContain("motion-safe:animate-in");
    const active = card.querySelectorAll('[aria-current="location"]');
    expect(active).toHaveLength(1);
    expect(active[0].textContent).toContain("Question 5");
  });

  it("keeps the viewport query current when the pointer crosses the list", async () => {
    renderMinimap(undefined);
    await flushFrame();
    fireEvent.mouseEnter(
      screen.getByRole("group", { name: "Message minimap controls" }),
    );
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Question 9" }));

    const active = screen
      .getByTestId("chat-turn-minimap-card")
      .querySelectorAll('[aria-current="location"]');
    expect(active).toHaveLength(1);
    expect(active[0].textContent).toContain("Question 5");
  });

  it("uses the same arrow then Enter behavior and keeps the list open", async () => {
    const { onSelect } = renderMinimap(undefined);
    await flushFrame();
    const hitStrip = screen.getByRole("button", { name: "Message minimap" });
    fireEvent.focus(hitStrip);
    fireEvent.keyDown(hitStrip, { key: "ArrowDown" });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(hitStrip, { key: "Enter" });

    expect(onSelect).toHaveBeenCalledWith("message-12");
    expect(screen.getByTestId("chat-turn-minimap-card")).toBeTruthy();
    expect(
      screen
        .getByTestId("chat-turn-minimap-card")
        .querySelectorAll('[aria-current="location"]')[0].textContent,
    ).toContain("Question 5");
  });

  it("does not close after selecting a destination", async () => {
    const { onSelect } = renderMinimap(undefined);
    await flushFrame();
    fireEvent.mouseEnter(
      screen.getByRole("group", { name: "Message minimap controls" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Question 8" }));

    expect(onSelect).toHaveBeenCalledWith("message-16");
    expect(screen.getByTestId("chat-turn-minimap-card")).toBeTruthy();
  });

  it("handles hover and Escape after the rail returns from mobile width", async () => {
    renderMinimap(undefined);
    await flushFrame();
    const region = { name: "Message minimap controls" };
    screen.getByRole("group", region);
    try {
      vi.stubGlobal("innerWidth", 600);
      fireEvent.resize(window);
      expect(screen.queryByRole("group", region)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      fireEvent.resize(window);
    }
    const rail = screen.getByRole("group", region);
    fireEvent.mouseEnter(rail);
    screen.getByTestId("chat-turn-minimap-card");
    fireEvent.keyDown(rail, { key: "Escape" });
    expect(screen.queryByTestId("chat-turn-minimap-card")).toBeNull();
  });

  it("closes from a focused row with Escape", async () => {
    renderMinimap(undefined);
    await flushFrame();
    fireEvent.mouseEnter(
      screen.getByRole("group", { name: "Message minimap controls" }),
    );
    const currentRow = screen.getByRole("button", { name: "Question 5" });
    fireEvent.focus(currentRow);
    fireEvent.keyDown(currentRow, { key: "Escape" });

    expect(screen.queryByTestId("chat-turn-minimap-card")).toBeNull();
  });

  it("keeps a compact equal-width rail in a tiled pane", async () => {
    renderMinimap({ viewportWidth: 720 });
    await flushFrame();
    await waitFor(() => {
      expect(screen.getByTestId("chat-turn-minimap")).toBeTruthy();
    });
    const widths = screen
      .getAllByTestId("chat-turn-minimap-tick")
      .map((tick) => tick.style.width);
    expect(new Set(widths).size).toBe(1);
  });

  it("marks the last tick on a refresh while the timeline is at its end", async () => {
    const { atEndRef, refreshRef } = renderMinimap(undefined);
    await flushFrame();
    expect(activeTickMessageId()).toBe("message-10");

    atEndRef.current = true;
    act(() => refreshRef.current());

    expect(activeTickMessageId()).toBe("message-22");
  });

  it("ignores agent-to-agent user rows as turn boundaries", async () => {
    const a2a = {
      ...user(2, "Agent traffic"),
      agentSenderInfo: {
        agentId: "agent-2",
        senderTitle: "Agent 2",
        expectReply: false,
        responseId: null,
      },
    };
    renderMinimap({
      messages: [
        user(0, "First question"),
        assistant(1, "Reply"),
        a2a,
        assistant(3, "More reply"),
        user(4, "Second question"),
      ],
      scroll: 0,
    });
    await flushFrame();
    fireEvent.mouseEnter(
      screen.getByRole("group", { name: "Message minimap controls" }),
    );

    const rows = screen
      .getByTestId("chat-turn-minimap-card")
      .querySelectorAll("[data-minimap-list-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("First question");
    expect(rows[1].textContent).toContain("Second question");
  });

  it("translates slice-local list indices with a non-zero start and excludes out-of-slice turns", async () => {
    // 12 turns = 24 rows (message-0..message-23). Slice holds rows [6, 12) = turns 3, 4, 5.
    // Slice-local index 2 (y=200..300) is full-chat row 8 = message-8 (turn 4).
    renderMinimap({
      messages: makeTranscript(12),
      listStart: 6,
      listLength: 6,
      scroll: 200,
      scrollLength: 160,
    });
    await flushFrame();

    expect(activeTickMessageId()).toBe("message-8");

    // Scrolling past the end of the slice never activates turns after the slice (6..11).
    cleanup();
    renderMinimap({
      messages: makeTranscript(12),
      listStart: 6,
      listLength: 6,
      scroll: 900,
      scrollLength: 160,
    });
    await flushFrame();

    expect(activeTickMessageId()).toBe("message-10");
  });

  it("keeps a turn that starts before the slice eligible while its assistant reply is in view", async () => {
    // Slice starts at row 5 (assistant reply of turn 2, whose user row message-4 is before the slice).
    // Row size 300px, viewport 0..200 shows only row 5 (slice-local index 0), with turn 3 starting at y=300.
    renderMinimap({
      messages: makeTranscript(12),
      listStart: 5,
      listLength: 6,
      rowSize: 300,
      scroll: 0,
      scrollLength: 200,
    });
    await flushFrame();

    expect(activeTickMessageId()).toBe("message-4");
  });

  it("keeps a turn whose reply extends past the slice end eligible across its visible rows", async () => {
    // Turn 2 has user row 4 plus two assistant rows 5 and 6; slice [4, 6) cuts off row 6.
    // Viewport 110..190 shows row 5 (the in-slice reply row of turn 2) below its user query.
    const messages = [
      user(0, "Question 0"),
      assistant(1, "Reply 0"),
      user(2, "Question 1"),
      assistant(3, "Reply 1"),
      user(4, "Question 2"),
      assistant(5, "Reply 2a"),
      assistant(6, "Reply 2b"),
      user(7, "Question 3"),
      assistant(8, "Reply 3"),
    ];
    renderMinimap({
      messages,
      listStart: 4,
      listLength: 2,
      rowSize: 100,
      scroll: 110,
      scrollLength: 80,
    });
    await flushFrame();

    expect(activeTickMessageId()).toBe("message-4");
  });
});

/** The minimap inside the container it measures, both mounted by one render. */
function MinimapInsideItsContainer(): ReactNode {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  return (
    <div
      ref={(element) => {
        if (element !== null) {
          element.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 600);
        }
        viewportRef.current = element;
      }}
    >
      <ChatTurnMinimap
        picture={null}
        bottomInset={0}
        inViewRefreshRef={{ current: () => undefined }}
        listStartRef={{ current: 0 }}
        listRef={makeListRef({ scroll: 1050, scrollLength: 160 })}
        atEndRef={{ current: false }}
        rows={transcriptListRows({
          window: null,
          rendered: makeTranscript(12),
          splitLongTurns: true,
          oldHistory: null,
        })}
        transcriptWindow={null}
        teammateChat={false}
        onRailDrawsChange={() => undefined}
        onSelect={() => undefined}
        shown
        side="right"
        topOffsetAdjustmentRef={{ current: 0 }}
        viewportRef={viewportRef}
      />
    </div>
  );
}

describe("ChatTurnMinimap at the end of its list", () => {
  function atEnd(turnCount: number): ReactNode {
    return (
      <ChatTurnMinimap
        picture={null}
        bottomInset={0}
        inViewRefreshRef={{ current: () => undefined }}
        listStartRef={{ current: 0 }}
        listRef={{ current: null }}
        atEndRef={{ current: true }}
        rows={transcriptListRows({
          window: null,
          rendered: makeTranscript(turnCount),
          splitLongTurns: true,
          oldHistory: null,
        })}
        transcriptWindow={null}
        teammateChat={false}
        onRailDrawsChange={() => undefined}
        onSelect={() => undefined}
        shown
        side="right"
        topOffsetAdjustmentRef={{ current: 0 }}
        viewportRef={{ current: attachedViewport() }}
      />
    );
  }

  function attachedViewport(): HTMLDivElement {
    const viewport = document.createElement("div");
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 600);
    document.body.append(viewport);
    return viewport;
  }

  function activeIsLast(): boolean {
    const ticks = screen.getAllByTestId("chat-turn-minimap-tick");
    return ticks[ticks.length - 1].getAttribute("data-active") === "true";
  }

  it("marks the last turn at first render with no list attached, and follows a turn added at the end", () => {
    const view = render(atEnd(3));
    expect(screen.getAllByTestId("chat-turn-minimap-tick")).toHaveLength(3);
    expect(activeIsLast()).toBe(true);

    view.rerender(atEnd(4));

    expect(screen.getAllByTestId("chat-turn-minimap-tick")).toHaveLength(4);
    expect(activeIsLast()).toBe(true);
  });
});

describe("ChatTurnMinimap in the commit that mounts its container", () => {
  it("draws the rail in that commit's frame, which attaches the container after the rail's own effects", async () => {
    render(<MinimapInsideItsContainer />);
    await flushFrame();

    expect(
      screen.getByRole("group", { name: "Message minimap controls" }),
    ).toBeTruthy();
    expect(
      screen.getAllByTestId("chat-turn-minimap-tick").length,
    ).toBeGreaterThan(0);
  });
});

describe("ChatTurnMinimap publication under a hidden rail", () => {
  it("still registers a navigable outline the phone tile bar can open", async () => {
    const viewport = document.createElement("div");
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600);
    document.body.append(viewport);
    const onSelect = vi.fn<(messageId: string) => void>();
    render(
      <TileMinimapScope tileInstanceId="tile-1">
        <ChatTurnMinimap
          picture={null}
          bottomInset={0}
          inViewRefreshRef={{ current: () => undefined }}
          listStartRef={{ current: 0 }}
          listRef={makeListRef({ scroll: 0, scrollLength: 160 })}
          atEndRef={{ current: false }}
          rows={transcriptListRows({
            splitLongTurns: true,
            oldHistory: null,
            window: null,
            rendered: makeTranscript(3),
          })}
          transcriptWindow={null}
          teammateChat={false}
          onRailDrawsChange={() => undefined}
          onSelect={onSelect}
          shown={false}
          side="right"
          topOffsetAdjustmentRef={{ current: 0 }}
          viewportRef={{ current: viewport }}
        />
      </TileMinimapScope>,
    );
    await flushFrame();

    // The rail itself obeys `shown: false`.
    expect(screen.queryByTestId("chat-turn-minimap")).toBeNull();

    const adapter =
      useTileMinimapStore.getState().targetsByTileInstanceId["tile-1"]?.adapter;
    expect(adapter?.title).toBe("Messages");
    const items = adapter?.getSnapshot().items ?? [];
    expect(items.map((item) => item.label)).toEqual([
      "Question 0",
      "Question 1",
      "Question 2",
    ]);

    adapter?.select(1);
    expect(onSelect).toHaveBeenCalledWith("message-2");
  });

  it("stays quiet while a reply streams into the same turns", async () => {
    const question = user(0, "Question 0");
    const { rerender } = renderRegisteredMinimap({
      messages: [question, assistant(1, "Rep")],
      side: "right",
    });
    await flushFrame();
    const adapter = registeredAdapter();
    const listener = vi.fn();
    const unsubscribe = adapter.subscribe(listener);
    const published = adapter.getSnapshot().items;

    for (const token of ["Reply", "Reply so", "Reply so far"]) {
      rerender([question, assistant(1, token)]);
    }

    // A token gives the transcript a new array and the same outline. The bar
    // is subscribed while closed, so a notify here would re-render it - and
    // whatever it reads - once per token.
    expect(listener).not.toHaveBeenCalled();
    expect(adapter.getSnapshot().items).toBe(published);
    unsubscribe();
  });

  it("notifies once when a new human turn lands", async () => {
    const messages = [user(0, "Question 0"), assistant(1, "Reply 0")];
    const { rerender } = renderRegisteredMinimap({
      messages,
      side: "right",
    });
    await flushFrame();
    const adapter = registeredAdapter();
    const listener = vi.fn();
    const unsubscribe = adapter.subscribe(listener);

    rerender([...messages, user(2, "Question 1")]);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(adapter.getSnapshot().items.map((item) => item.label)).toEqual([
      "Question 0",
      "Question 1",
    ]);
    unsubscribe();
  });

  it("publishes on a phone without measuring the rail's geometry", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
      writable: true,
    });
    try {
      const { measureRect } = renderRegisteredMinimap({
        messages: makeTranscript(3),
        // The default placement: the rail is a viewport and pointer question,
        // not a settings one.
        side: "right",
      });
      await flushFrame();

      expect(screen.queryByTestId("chat-turn-minimap")).toBeNull();
      // The forced layout that lands mid-measure for the transcript's rows.
      expect(measureRect).not.toHaveBeenCalled();
      expect(
        registeredAdapter()
          .getSnapshot()
          .items.map((item) => item.label),
      ).toEqual(["Question 0", "Question 1", "Question 2"]);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalWidth,
        writable: true,
      });
    }
  });

  it("only keeps that publication alive on a phone viewport", () => {
    // Desktop with `shown: false` unmounts exactly as it did before the
    // button existed: nothing there reads the outline.
    expect(
      shouldMountChatTurnMinimap({
        hasContent: true,
        shown: false,
        mobileViewport: false,
      }),
    ).toBe(false);
    expect(
      shouldMountChatTurnMinimap({
        hasContent: true,
        shown: false,
        mobileViewport: true,
      }),
    ).toBe(true);
    expect(
      shouldMountChatTurnMinimap({
        hasContent: false,
        shown: true,
        mobileViewport: true,
      }),
    ).toBe(false);
  });
});
