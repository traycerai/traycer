/**
 * The chat tile between the text a host sends ahead of a chat's first snapshot
 * and that snapshot: the text is there to be read while the host asks whether
 * the reader may open the chat, and nothing is sent or started before it says
 * so.
 */
import "./chat-tile-queue-edit-stubs";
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
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import type { ServiceRowProps } from "@/components/chat/service-rows/service-row-view";
import { appendQuoteToDraft } from "@/components/chat/quote/append-quote-to-draft";
import * as mobileViewport from "@/hooks/ui/use-mobile-viewport";
import * as presence from "@/lib/notifications/notification-presence";
import type { DraftDocument } from "@traycer/protocol/host";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  composerDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  computerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { storageKeys } from "@/lib/drafts/interview-draft-legacy";
import { heldComposerDraftKeyPrefix } from "@/lib/persist/keys";
import * as draftMirror from "@/lib/drafts/draft-mirror-coordinator";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EMPTY_COMPOSER_DRAFT,
  recordComposerAuthoredEdit,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { emitOpeningState } from "@/stores/chats/__tests__/opening-text-frames";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  setBotServiceNeeds,
  type BotServiceNeed,
} from "@/stores/task-bots/bot-service-needs-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { BOX_LISTS, watchHostCalls } from "./chat-tile-box-lists";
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
  type PagedChat,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  botChat,
  cleanUpPagedTileTest,
  connect,
  emitTextAhead,
  leaveAt,
  listRows,
  loadingState,
  NEWEST,
  openPagedTile,
  placeholdersOnScreen,
  resetPagedTileTest,
  rowId,
  rowsOnScreen,
  streams,
  type TileStream,
} from "./chat-tile-paged-scene";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  toastTitles,
} from "./chat-tile-queue-edit-harness";
import { installTilePaint, paintFrame } from "./tile-paint-support";

const find = vi.hoisted(() => ({ asksHost: false }));

// Find's question to the host about the whole chat. Its client is not here.
vi.mock("@/components/chat/chat-find-index-source", () => ({
  ChatFindIndexSource: () => {
    find.asksHost = true;
    return null;
  },
}));

// The line of a service: it offers what the reader's role allows. Its account
// is not here.
vi.mock("@/components/chat/service-rows/service-rows", () => ({
  ServiceRowFor: ({ canEdit, children }: ServiceRowProps) =>
    children({
      added: null,
      standing: canEdit ? "Request new permissions" : "Kept out",
      add: null,
      leave: null,
    }),
}));

const transcript = vi.hoisted(() => ({ holdsText: false }));

// Notes whether the tile still hands the text to its transcript.
vi.mock("@/stores/chats/use-transcript-on-screen", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/chats/use-transcript-on-screen")
    >();
  return {
    ...actual,
    useTranscriptOnScreen: (
      ...args: Parameters<typeof actual.useTranscriptOnScreen>
    ) => {
      transcript.holdsText = args[2] !== null;
      return actual.useTranscriptOnScreen(...args);
    },
  };
});

// The phone's message box, with the theme it reads.
vi.mock("@/components/home/mobile/composer-options-sheet", () => ({
  ComposerOptionsSheet: () => null,
}));

/** The oldest row the host sends at first: enough for a screen of short rows. */
const TAIL_FROM = NEWEST - 19;
const TYPED = "Please also check the dates";

const VIEWS = [
  { view: "focused", on: "a computer" },
  { view: "focused", on: "a phone" },
  { view: "detailed", on: "a computer" },
  { view: "detailed", on: "a phone" },
] as const;
type Shown = (typeof VIEWS)[number];

function sendText(stream: PagedStream, chat: PagedChat): void {
  emitTextAhead(stream, chat, TAIL_FROM, []);
}

/** The host's yes: the chat's first snapshot, and its index. */
function sayYes(stream: PagedStream, chat: PagedChat): void {
  emitPaged(stream, chat, TAIL_FROM, []);
}

function sayNo(stream: PagedStream): void {
  act(() => {
    stream.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "FORBIDDEN",
          reason: "You no longer have access to this chat.",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
  });
}

interface Opened {
  readonly chat: PagedChat;
  readonly stream: TileStream;
  /** What the tile asks its host's client for, by method. */
  readonly asked: readonly string[];
}

/** The tile on `shown`, whose host answers `BOX_LISTS` once `lists` is done. */
async function open(shown: Shown, lists: Promise<void>): Promise<Opened> {
  vi.spyOn(mobileViewport, "useIsMobileViewport").mockReturnValue(
    shown.on === "a phone",
  );
  setCourierDetailedView(CHAT_ARTIFACT.id, shown.view === "detailed");
  const asked = watchHostCalls(BOX_LISTS, lists);
  return {
    asked,
    chat: botChat(shown.view === "focused"),
    stream: await openPagedTile(),
  };
}

/** {@link open}, with the text on screen. */
async function openOnText(shown: Shown): Promise<Opened> {
  const opened = await open(shown, Promise.resolve());
  sendText(opened.stream, opened.chat);
  await settleLegendList();
  expect(loadingState()).toBeNull();
  return opened;
}

/** Whether the rows are drawn as the Focused view's. */
const drawsFocused = (): boolean =>
  document.querySelector('[data-row-key] [aria-label="Reply"]') !== null;

const SLACK_KEEPS_IT_OUT: BotServiceNeed = {
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
  provider: "slack",
  reason: "permissions",
};

/** What the line of a service offers, or `null` where there is none. */
const serviceLine = (): string | null =>
  screen.queryByText(/Request new permissions|Kept out/)?.textContent ?? null;

const box = (): HTMLElement => screen.getByTestId("composer-editor");

function sendIsOff(): boolean {
  const button = screen.getByRole("button", { name: "Send" });
  return (
    button.hasAttribute("disabled") ||
    button.getAttribute("aria-disabled") === "true"
  );
}

/** What Send says of why it is off, or `null` where it has nothing to say. */
function sendSays(): string | null {
  return (
    document.querySelector('[data-send-off] [role="status"]')?.textContent ??
    null
  );
}

const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };
const SAVED = "saved-draft";

/** The text the chat's computer has as this person's draft of the chat. */
function savedDraft(): DraftDocument {
  return {
    ...composerDocument(SAVED, 1, ADDRESS),
    ownerHostId: CHAT_ARTIFACT.hostId,
    adoption: { state: "adopted", hostId: CHAT_ARTIFACT.hostId },
  };
}

/** Joins the chat's computer, which has `held`, for the person's drafts. */
async function mirrorDrafts(held: readonly DraftDocument[]) {
  installFreshIndexedDb();
  onTestFinished(resetDraftMirrorCoordinatorForTests);
  const userId = useAuthStore.getState().contextMetadata?.userId;
  if (userId === undefined) throw new Error("expected a signed-in person");
  const computer = computerDrafts(CHAT_ARTIFACT.hostId, userId);
  for (const document of held) computer.rows.set(document.draftId, document);
  const { session, listed } = mirrorComputer(draftMirror, computer);
  await listed;
  return {
    /** The texts the computer was sent. */
    sent: (): readonly string[] =>
      computer.upserts.map((write) => JSON.stringify(write.portable)),
    computer,
    /** Another device saved `text` as the draft `held` meanwhile. */
    savedElsewhere: (held: DraftDocument, text: string): void => {
      if (held.kind !== "chat-composer")
        throw new Error("expected a chat's draft");
      computer.rows.set(held.draftId, {
        ...held,
        revision: held.revision + 1,
        lastTouchedAt: held.lastTouchedAt + 1,
        portable: { ...held.portable, content: typed(text) },
      });
    },
    /** A listing after a reconnect also sends every draft that is not saved. */
    reconnect: async (): Promise<void> => {
      await session.refresh();
      await advanceLegendListTime(5_000);
    },
  };
}

beforeEach(() => {
  resetPagedTileTest();
  find.asksHost = false;
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanUpPagedTileTest();
});

describe.each(VIEWS)(
  "a chat's text ahead of its first snapshot, $view on $on",
  (shown) => {
    it("is drawn at once, and stays as it is at the yes", async () => {
      const { stream, chat } = await openOnText(shown);
      const rows = rowsOnScreen();
      expect(rows).toContain(rowId(NEWEST));
      expect(placeholdersOnScreen()).toBe(0);
      const top = scrollTop();
      const newest = mountedRow(rowId(NEWEST));

      sayYes(stream, chat);

      expect(loadingState()).toBeNull();
      expect(rowsOnScreen()).toEqual(rows);
      expect(mountedRow(rowId(NEWEST))).toBe(newest);
      expect(scrollTop()).toBe(top);
      await answerAll(stream, chat);
      expect(rowsOnScreen()).toEqual(rows);
      expect(scrollTop()).toBe(top);
    });

    it("loads the rows further up for a reader who scrolls there, and moves nothing at the yes", async () => {
      const { stream, chat } = await openOnText(shown);
      const top = 5 * 90;
      await wheelTo(top);
      expect(placeholdersOnScreen()).toBeGreaterThan(0);
      await answerAll(stream, chat);
      expect(placeholdersOnScreen()).toBe(0);
      const rows = rowsOnScreen().toSorted();
      expect(rows).toContain(rowId(5));
      expect(scrollTop()).toBe(top);
      const read = mountedRow(rowId(5));

      sayYes(stream, chat);
      await answerAll(stream, chat);

      expect(rowsOnScreen().toSorted()).toEqual(rows);
      expect(mountedRow(rowId(5))).toBe(read);
      expect(scrollTop()).toBe(top);
    });

    it("keeps what is typed in the box meanwhile, and sends it only after the yes", async () => {
      const { stream, chat } = await openOnText(shown);
      const editor = box();
      expect(sendSays()).toBeNull();
      typeInto(editor, TYPED);
      expect(sendSays()).toBe("");
      typeInto(editor, "{Enter}");
      expect(sendSays()).toBe("Checking access…");
      expect(toastTitles()).toEqual([]);
      expect(sendIsOff()).toBe(true);
      expect(stream.sent).toEqual([]);

      sayYes(stream, chat);
      await answerAll(stream, chat);

      expect(box()).toBe(editor);
      expect(editor.textContent).toContain(TYPED);
      await waitFor(() => expect(sendIsOff()).toBe(false));
      expect(stream.sent.map((frame) => frame.kind)).not.toContain("send");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
        expect(stream.sent.map((frame) => frame.kind)).toContain("send"),
      );
    });

    it("goes when the chat is refused, and what was typed comes back with the chat", async () => {
      const { stream, chat } = await openOnText(shown);
      typeInto(box(), TYPED);

      sayNo(stream);
      await settleLegendList();

      expect(listRows()).toBe(0);
      expect(screen.queryByTestId("composer-editor")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
      await waitFor(() => expect(streams).toHaveLength(2));
      expect(listRows()).toBe(0);
      connect(streams[1]);
      sayYes(streams[1], chat);
      await answerAll(streams[1], chat);

      expect(rowsOnScreen()).toContain(rowId(NEWEST));
      expect(box().textContent).toContain(TYPED);
    });

    it("is not drawn for a reader who left the chat above it", async () => {
      const left = 5;
      leaveAt(shown.view, left);
      const { stream, chat } = await open(shown, Promise.resolve());

      sendText(stream, chat);
      await settleLegendList();
      expect(loadingState()).not.toBeNull();
      expect(listRows()).toBe(0);

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(mountedRow(rowId(left))?.getBoundingClientRect().top).toBe(0);
    });

    it("is not drawn while a service keeps its bot out, whose line offers what the reader's role allows", async () => {
      onTestFinished(() => {
        setBotServiceNeeds(EPIC_ID, []);
      });
      setBotServiceNeeds(EPIC_ID, [SLACK_KEEPS_IT_OUT]);
      const { stream, chat } = await open(shown, Promise.resolve());
      sendText(stream, chat);
      await settleLegendList();
      expect(loadingState()).not.toBeNull();

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(loadingState()).toBeNull();
    });

    it("stays as it is when a service starts to keep its bot out, until the host says yes", async () => {
      onTestFinished(() => {
        setBotServiceNeeds(EPIC_ID, []);
      });
      const { stream, chat } = await open(shown, Promise.resolve());
      sendText(stream, chat);
      await settleLegendList();
      const drawn = rowsOnScreen();

      act(() => setBotServiceNeeds(EPIC_ID, [SLACK_KEEPS_IT_OUT]));
      await settleLegendList();
      expect(loadingState()).toBeNull();
      expect(rowsOnScreen()).toEqual(drawn);
      expect(serviceLine()).toBeNull();

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(serviceLine()).toBe("Request new permissions");
    });

    it("is not drawn while a message in it is to be jumped to", async () => {
      const { stream, chat } = await open(shown, Promise.resolve());
      jumpTo({ kind: "message", messageId: rowId(NEWEST - 16) });

      sendText(stream, chat);
      await settleLegendList();
      expect(loadingState()).not.toBeNull();

      sayYes(stream, chat);
      await answerAll(stream, chat);
      expect(rowsOnScreen()).toContain(rowId(NEWEST - 16));
      expect(highlighted()).toBe(1);
    });
  },
);

describe("before the host says yes", () => {
  const SHOWN = VIEWS[0];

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
    driver: { start, end: () => undefined, setMuted: () => undefined },
  });
  onTestFinished(() =>
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true),
  );
  return start;
}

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

describe("a tile hidden before the host answers", () => {
  it("has the chat's own rows when it shows again, and lets go of the text before", async () => {
    const { stream, chat } = await openOnText(VIEWS[0]);
    const top = scrollTop();
    setEvictedTilePaneVisible(false);
    expect(transcript.holdsText).toBe(true);

    sayYes(stream, chat);
    await advanceLegendListTime(100);
    expect(transcript.holdsText).toBe(false);

    setEvictedTilePaneVisible(true);
    await answerAll(stream, chat);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(scrollTop()).toBe(top);
  });

  it("lets go of the text at a refusal, and shows none of it again", async () => {
    const { stream } = await openOnText(VIEWS[0]);
    setEvictedTilePaneVisible(false);

    sayNo(stream);
    await advanceLegendListTime(100);
    expect(transcript.holdsText).toBe(false);
    expect(listRows()).toBe(0);

    setEvictedTilePaneVisible(true);
    await settleLegendList();
    expect(listRows()).toBe(0);
  });

  it("sends what was typed in it to the chat's computer at the yes", async () => {
    const { sent } = await mirrorDrafts([]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    setEvictedTilePaneVisible(false);
    await advanceLegendListTime(5_000);
    expect(sent()).toEqual([]);

    sayYes(stream, chat);
    await advanceLegendListTime(5_000);
    expect(sent()).toEqual([expect.stringContaining(TYPED)]);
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

describe("what is written before the host says yes", () => {
  it.each([
    { has: "no draft of the chat", held: [] },
    { has: "a draft of the chat", held: [savedDraft()] },
  ])(
    "reaches the chat's computer once, after the yes: it has $has",
    async ({ held }) => {
      const { sent, reconnect } = await mirrorDrafts(held);
      const { stream, chat } = await openOnText(VIEWS[0]);
      typeInto(box(), TYPED);
      await reconnect();
      expect(sent()).toEqual([]);

      sayYes(stream, chat);
      await answerAll(stream, chat);
      await advanceLegendListTime(5_000);

      expect(sent()).toEqual([expect.stringContaining(TYPED)]);
      await reconnect();
      expect(sent()).toHaveLength(1);
      typeInto(box(), " again");
      await advanceLegendListTime(5_000);
      expect(sent()).toHaveLength(2);
    },
  );

  it("stays on this device after a refusal, and reaches the computer once the chat opens", async () => {
    const { sent, reconnect } = await mirrorDrafts([savedDraft()]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);

    sayNo(stream);
    await settleLegendList();
    await reconnect();
    expect(sent()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    await waitFor(() => expect(streams).toHaveLength(2));
    connect(streams[1]);
    sayYes(streams[1], chat);
    await answerAll(streams[1], chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toContain(TYPED);
    expect(sent()).toEqual([expect.stringContaining(TYPED)]);
  });

  it("holds back an older draft as well, which the computer was never sent", async () => {
    const { sent, reconnect } = await mirrorDrafts([]);
    useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("from before"), null);
    recordComposerAuthoredEdit(ADDRESS);
    const { stream, chat } = await openOnText(VIEWS[0]);
    expect(box().textContent).toBe("from before");
    await reconnect();
    expect(sent()).toEqual([]);

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await reconnect();
    expect(sent()).toEqual([expect.stringContaining("from before")]);
  });

  it("is an edit of the draft the computer has, and leaves no other in its place", async () => {
    const { computer } = await mirrorDrafts([savedDraft()]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(
      computer.upserts.map(({ draftId, supersedes }) => [draftId, supersedes]),
    ).toEqual([[SAVED, null]]);
  });

  it("goes below what another device made of the draft meanwhile", async () => {
    const old = savedDraft();
    const { sent, computer, savedElsewhere, reconnect } = await mirrorDrafts([
      old,
    ]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    savedElsewhere(old, "written elsewhere");
    await reconnect();
    expect(sent()).toEqual([]);
    expect(box().textContent).toContain(TYPED);
    expect(box().textContent).not.toContain("written elsewhere");

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toMatch(/written elsewhere.*dates/);
    expect(sent()).toEqual([expect.stringMatching(/written elsewhere.*dates/)]);
    expect(computer.upserts[0].draftId).toBe(SAVED);
    expect(computer.upserts[0].supersedes).toBeNull();
  });

  it("gives way to what another device made of the draft, when it was undone", async () => {
    const old = savedDraft();
    const { sent, savedElsewhere, reconnect } = await mirrorDrafts([old]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    act(() => {
      editorOf(box()).commands.undo();
    });
    expect(box().textContent).toBe("listed");
    savedElsewhere(old, "written elsewhere");
    await reconnect();

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toBe("written elsewhere");
    expect(sent()).toEqual([]);
  });

  it.each([
    { made: "wrote it anew", now: "written anew" },
    { made: "erased it", now: "" },
  ])(
    "is what another window made of it that took it over: it $made",
    async ({ now }) => {
      const { sent } = await mirrorDrafts([savedDraft()]);
      const { stream, chat } = await openOnText(VIEWS[0]);
      typeInto(box(), TYPED);
      const userId = useAuthStore.getState().contextMetadata?.userId ?? "";
      const prefix = heldComposerDraftKeyPrefix(userId, ADDRESS);
      const held = storageKeys(window.localStorage).filter((key) =>
        key.startsWith(prefix),
      );
      expect(held).toHaveLength(1);
      window.localStorage.removeItem(held[0]);
      window.localStorage.setItem(
        `${prefix}another-window`,
        JSON.stringify({
          content: now === "" ? EMPTY_COMPOSER_DRAFT.content : typed(now),
          selection: null,
          from: typed("listed"),
          heldAt: Date.now(),
        }),
      );

      sayYes(stream, chat);
      await answerAll(stream, chat);
      await advanceLegendListTime(5_000);

      expect(box().textContent).toBe(now);
      expect(sent()).toHaveLength(1);
      expect(sent()[0]).not.toContain(TYPED);
    },
  );

  it("is kept with a message quoted meanwhile, which waits as well", async () => {
    const { sent, reconnect } = await mirrorDrafts([savedDraft()]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    act(() =>
      appendQuoteToDraft(ADDRESS, {
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "a quote" }] },
        ],
      }),
    );
    expect(box().textContent).toMatch(/dates.*a quote/);
    await reconnect();
    expect(sent()).toEqual([]);

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toContain(TYPED);
    expect(box().textContent).toContain("a quote");
    expect(sent()).toEqual([expect.stringMatching(/dates.*a quote/)]);
  });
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
