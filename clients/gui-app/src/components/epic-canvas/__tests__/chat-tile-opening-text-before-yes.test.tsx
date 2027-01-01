/**
 * What the reader can do with a chat's text and its message box before the host
 * says yes: nothing is sent or started, and the yes changes nothing drawn.
 */
import "./chat-tile-queue-edit-stubs";
import { find } from "./chat-tile-opening-text-stubs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import * as presence from "@/lib/notifications/notification-presence";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import { emitOpeningState } from "@/stores/chats/__tests__/opening-text-frames";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { BOX_LISTS } from "./chat-tile-box-lists";
import { assistantRecord } from "./chat-tile-courier-reactions-fixtures";
import {
  emitPaged,
  highlighted,
  jumpTo,
  mountedRow,
  scrollTop,
  skeletonOf,
  textBlock,
  wheelTo,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  botChat,
  cleanUpPagedTileTest,
  connect,
  emitTextAhead,
  loadingState,
  NEWEST,
  placeholdersOnScreen,
  resetPagedTileTest,
  rowId,
  rowsOnScreen,
  streams,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import { installTilePaint, paintFrame } from "./tile-paint-support";
import {
  ADDRESS,
  TYPED,
  VIEWS,
  box,
  open,
  openOnText,
  sayYes,
  sendText,
} from "./chat-tile-opening-text-scene";

/** Whether the rows are drawn as the Focused view's. */
const drawsFocused = (): boolean =>
  document.querySelector('[data-row-key] [aria-label="Reply"]') !== null;

/** `stream` of a chat whose last reply filled a quarter of its context. */
function withUsage({ callbacks, rangeRequests }: PagedStream): PagedStream {
  const latestAssistantUsage = {
    inputTokens: 50_000,
    outputTokens: 100,
    totalTokens: 50_100,
    contextTokens: 50_000,
    contextWindow: 200_000,
  };
  const { onWindowedSnapshot, openingTranscript } = callbacks;
  if (openingTranscript === undefined)
    throw new Error("expected a session that draws the text ahead");
  return {
    rangeRequests,
    callbacks: {
      ...callbacks,
      onWindowedSnapshot: ({ snapshot, ...frame }) => {
        const derived = { ...snapshot.derived, latestAssistantUsage };
        onWindowedSnapshot({ ...frame, snapshot: { ...snapshot, derived } });
      },
      openingTranscript: {
        ...openingTranscript,
        onFrame: (frame) => {
          const derived = { ...frame.derived, latestAssistantUsage };
          openingTranscript.onFrame({ ...frame, derived });
        },
      },
    },
  };
}

/** The app offers calls; what a press on Call starts is recorded. */
function offerCalls() {
  const start = vi.fn<() => void>();
  useVoiceSessionStore.setState({
    availability: "live",
    driver: {
      start,
      startLanding: () => undefined,
      end: () => undefined,
      setMuted: () => undefined,
    },
  });
  onTestFinished(() =>
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true),
  );
  return start;
}

beforeEach(() => {
  resetPagedTileTest();
  find.asksHost = false;
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanUpPagedTileTest();
});

describe("before the host says yes", () => {
  const SHOWN = VIEWS[0];

  it("keeps an empty bot on screen while its host checks access", async () => {
    const { stream, chat } = await open(SHOWN, Promise.resolve());
    const empty = { ...chat, messages: [], skeleton: [] };
    emitTextAhead(stream, empty, 0, []);
    await settleLegendList();
    const title = screen.getByText(CHAT_ARTIFACT.name);

    emitPaged(stream, empty, 0, []);
    await settleLegendList();
    expect(screen.getByText(CHAT_ARTIFACT.name)).toBe(title);
  });

  it("asks for nothing of the chat but its rows, whatever the reader does", async () => {
    const { stream, chat, asked } = await open(SHOWN, Promise.resolve());
    const before = asked.length;
    sendText(stream, chat);
    await settleLegendList();
    expect(loadingState()).toBeNull();

    await wheelTo(5 * 90);
    // Opens the list of the agent's commands.
    typeInto(box(), "/");
    await settleLegendList();
    typeInto(box(), TYPED);
    jumpTo({ kind: "message", messageId: rowId(NEWEST - 16) });
    await settleLegendList();
    expect(highlighted()).toBe(0);
    act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
    await advanceLegendListTime(5_000);
    act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));
    await settleLegendList();

    expect(streams).toHaveLength(1);
    expect(stream.sent).toEqual([]);
    const others = asked.slice(before).filter((name) => !BOX_LISTS.has(name));
    expect(others).toEqual([]);
    expect(find.asksHost).toBe(false);
    // The command palette's picks would be saved to the chat.
    expect(getFocusedComposerControls()).toBeNull();

    sayYes(stream, chat);
    await answerAll(stream, chat);
    expect(find.asksHost).toBe(true);
    expect(getFocusedComposerControls()?.kind).toBe("chat-tile");
    expect(rowsOnScreen()).toContain(rowId(NEWEST - 16));
    expect(highlighted()).toBe(1);
  });

  it("counts as read only once the chat is open", async () => {
    const reads = useThreadReadStore.getState();
    onTestFinished(() => {
      useThreadReadStore.setState(reads, true);
    });
    vi.spyOn(presence, "readFocusedHostNotificationPresence").mockReturnValue({
      originHostId: CHAT_ARTIFACT.hostId,
      entity: { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
    });
    const isRead = (): boolean =>
      CHAT_ARTIFACT.id in useThreadReadStore.getState().byChatId;
    const { stream, chat } = await openOnText(SHOWN);
    expect(isRead()).toBe(false);

    sayYes(stream, chat);
    await answerAll(stream, chat);
    expect(isRead()).toBe(true);
  });

  it.each([VIEWS[0], VIEWS[2]])(
    "has every button of a message that is there after it: $view",
    async (shown) => {
      const { stream, chat } = await openOnText(shown);
      const offered = (): readonly string[] => {
        const row = mountedRow(rowId(NEWEST));
        return [...(row?.querySelectorAll("button") ?? [])].map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        );
      };
      const ahead = offered();
      expect(ahead).toContain(
        shown.view === "focused" ? "Edit" : "Edit message",
      );

      sayYes(stream, chat);
      await answerAll(stream, chat);

      expect(offered()).toEqual(ahead);
    },
  );
});

describe("the text and the message box", () => {
  it.each(VIEWS)(
    "are the finished picture, in which the yes changes nothing: $view on $on",
    async (shown) => {
      offerCalls();
      const { stream, chat } = await open(shown, Promise.resolve());
      const used = withUsage(stream);
      sendText(used, chat);
      await settleLegendList();
      const drawn = () => screen.getByTestId("chat-tile").outerHTML;
      const ahead = drawn();
      expect(ahead).toContain("75%");
      expect(screen.getByTestId("composer-call")).not.toBeNull();

      sayYes(used, chat);
      await answerAll(used, chat);

      expect(drawn()).toBe(ahead);
    },
  );

  it("call the bot only once the chat is open", async () => {
    const start = offerCalls();
    const { stream, chat } = await openOnText(VIEWS[0]);

    fireEvent.click(screen.getByTestId("composer-call"));
    expect(start).not.toHaveBeenCalled();

    sayYes(stream, chat);
    await answerAll(stream, chat);
    expect(start).toHaveBeenCalledOnce();
  });

  it.each([
    ["questioned", "frozen"],
    ["ended", "a new text"],
  ] as const)(
    "drop a press at a refusal, also one that is over before the tile is drawn again: %s, %s",
    async (refusal, after) => {
      const start = offerCalls();
      installTilePaint();
      const { stream, chat } = await openOnText(VIEWS[0]);
      paintFrame();
      fireEvent.click(screen.getByTestId("composer-call"));
      expect(document.querySelector("[data-press-held]")).not.toBeNull();

      act(() => {
        emitOpeningState(stream.callbacks, ADDRESS, refusal);
        if (after === "frozen")
          emitOpeningState(stream.callbacks, ADDRESS, after);
        else sendText(stream, chat);
      });
      expect(document.querySelector("[data-press-held]")).toBeNull();
      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(screen.getByTestId("composer-call")).not.toBeNull();
      expect(start).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId("composer-call"));
      expect(start).toHaveBeenCalledOnce();
    },
  );

  it("come together while the lists the box names the model from are still out", async () => {
    const lists = Promise.withResolvers<void>();
    const { stream, chat } = await open(VIEWS[0], lists.promise);
    sendText(stream, chat);
    await settleLegendList();
    expect(loadingState()).toBeNull();
    const tile = screen.getByTestId("chat-tile");
    expect(tile.hasAttribute("inert")).toBe(false);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(tile.contains(screen.getByTestId("composer-editor"))).toBe(true);
    const top = scrollTop();

    lists.resolve();
    await settleLegendList();
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(scrollTop()).toBe(top);
  });

  it("wait for the chat's whole index", async () => {
    const { stream, chat } = await open(VIEWS[0], Promise.resolve());
    const { callbacks } = stream;
    const sendIndex = vi.fn<() => void>();
    const onSkeletonChunk: typeof callbacks.onSkeletonChunk = (frame) =>
      sendIndex.mockImplementation(() => callbacks.onSkeletonChunk(frame));
    sendText({ ...stream, callbacks: { ...callbacks, onSkeletonChunk } }, chat);
    await settleLegendList();
    expect(loadingState()).not.toBeNull();

    act(() => sendIndex());
    await settleLegendList();
    expect(loadingState()).toBeNull();
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
  });
});

describe("the other view, picked before the host says yes", () => {
  it.each([
    { from: VIEWS[0], reads: "a row that is here", ordinal: 12 },
    { from: VIEWS[0], reads: "a row still to load", ordinal: 5 },
    { from: VIEWS[2], reads: "a row that is here", ordinal: 12 },
    { from: VIEWS[2], reads: "a row still to load", ordinal: 5 },
  ])(
    "opens where the reader is: $from.view, at $reads",
    async ({ from, ordinal }) => {
      const { stream, chat } = await openOnText(from);
      const top = ordinal * 90;
      await wheelTo(top);

      const picksDetailed = from.view === "focused";
      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, picksDetailed));
      await settleLegendList();
      expect(loadingState()).toBeNull();
      expect(scrollTop()).toBe(top);
      // The Focused view can be drawn from either index, Detailed from its own.
      expect(drawsFocused()).toBe(true);

      sayYes(stream, chat);
      await answerAll(stream, chat);
      const other = botChat(!chat.focused);
      await waitFor(() => expect(streams).toHaveLength(2));
      connect(streams[1]);
      sayYes(streams[1], other);
      await answerAll(streams[1], other);

      expect(drawsFocused()).toBe(!picksDetailed);
      expect(placeholdersOnScreen()).toBe(0);
      expect(rowsOnScreen()).toContain(rowId(ordinal));
      expect(scrollTop()).toBe(top);
    },
  );
});

it("announces nothing of the chat's past at the yes", async () => {
  const { stream, chat } = await open(VIEWS[2], Promise.resolve());
  const messages = [
    ...chat.messages.slice(0, -1),
    assistantRecord("reply", 200, [textBlock("reply-block", 200)]),
  ];
  const ended = { ...chat, messages, skeleton: skeletonOf(messages) };
  sendText(stream, ended);
  await settleLegendList();
  expect(screen.getByText("Working on reply-block.")).not.toBeNull();

  sayYes(stream, ended);
  await answerAll(stream, ended);

  const spoken = [
    ...document.querySelectorAll('[aria-live="polite"], [role="status"]'),
  ].map((region) => region.textContent);
  expect(spoken.filter((text) => text !== "")).toEqual([]);
});
