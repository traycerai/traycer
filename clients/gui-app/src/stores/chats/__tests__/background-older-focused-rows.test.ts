import { setBlockingRead } from "./jump-hydration-fixture";
import "../../../../__tests__/test-browser-apis";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { StoreApi } from "zustand";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { setMobileApp } from "@/lib/mobile-app";
import { loadTranscriptInBackground } from "@/stores/chats/background-transcript";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { MAX_OUTSTANDING_HYDRATION_REQUESTS } from "@/stores/chats/recovery-ledger";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  isOrdinalSeated,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import {
  idle,
  installIdleQueue,
  readAtTheNewest,
  removeIdleQueue,
  SCREEN_PX,
} from "./background-transcript-fixtures";
import {
  createHarness,
  streamAt,
  viewsOf,
  type FakeStream,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  answerAsk,
  answerLastAsk,
  askAt,
  chatOf,
  chatWithLongTexts,
  deliver,
} from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  hostAnswer,
  indexChanged,
  OWNER_ID,
  runningActiveTurn,
  type HostTranscript,
} from "./held-records-host-fixture";

/** The order of a chat's background reads, told from what its streams ask. */

const harnesses: Harness[] = [];
const stops: (() => void)[] = [];

beforeEach(installIdleQueue);
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
  removeIdleQueue();
});

function harnessIn(opensIn: TranscriptIndex): Harness {
  const harness = createHarness(opensIn, true);
  harnesses.push(harness);
  return harness;
}

/** Lets `ms` pass, then the thread is idle. */
function rest(ms: number): void {
  vi.advanceTimersByTime(ms);
  vi.advanceTimersByTime(0);
  const due = [...idle.values()];
  idle.clear();
  for (const run of due) {
    run({ didTimeout: false, timeRemaining: () => 50 });
  }
}

/** The load behind the view `onScreen`. */
function load(harness: Harness, onScreen: TranscriptIndex) {
  const views = viewsOf(harness);
  const under = loadTranscriptInBackground(
    {
      store: views.storeOf(onScreen),
      transcripts: views,
      exchangePeers: NO_EXCHANGE_PEERS,
      readOpening: readAtTheNewest,
    },
    onScreen === "focused" ? "detailed" : "focused",
    SCREEN_PX,
  );
  stops.push(under.stop);
  return under;
}

/** Focused on screen with its newest rows from `tailFrom`, and its load. */
function focusedOnScreen(transcript: HostTranscript, tailFrom: number) {
  const harness = harnessIn("focused");
  const stream = streamAt(harness.session, 0);
  deliver(stream, "focused", transcript, tailFrom);
  return { harness, stream, under: load(harness, "focused") };
}

/** Answers each page as it is asked, until no more are. */
function answerPages(stream: FakeStream, transcript: HostTranscript): void {
  for (let page = stream.ranges.length - 1; page < stream.ranges.length;) {
    if (page > transcript.rows.length) throw new Error("pages never end");
    answerAsk(stream, transcript, askAt(stream, page));
    page += 1;
    rest(0);
  }
}

/** Each page ends where the one before it began. */
function expectUpward(stream: FakeStream, tailFrom: number): void {
  let above = tailFrom;
  for (const ask of stream.ranges) {
    expect(ask.toOrdinal).toBe(above - 1);
    above = ask.fromOrdinal;
  }
}

function loadedRows(
  store: StoreApi<ChatSessionState>,
  transcript: HostTranscript,
): number[] {
  return transcript.entries.flatMap((_entry, ordinal) =>
    isOrdinalSeated(store.getState().transcriptWindow, ordinal)
      ? [ordinal]
      : [],
  );
}

const rowsFrom = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at);

/** Its 180 older rows take three pages, and fit under the limit. */
const pagedChat = () => chatWithLongTexts(200, () => 16_000);

function send(store: StoreApi<ChatSessionState>): void {
  const content = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
  };
  const sent = store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: OWNER_ID },
    settings: {
      ultracode: false,
      harnessId: "codex",
      model: "gpt-5-codex",
      permissionMode: "supervised",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    },
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  if (sent === null) throw new Error("the send was refused");
}

function turnIs(session: FakeStream, running: boolean): void {
  session.callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: running ? "running" : "idle",
    activeTurn: running ? runningActiveTurn() : null,
    turnInProgress: running,
    sendWouldQueue: running,
  });
}

describe("the older Focused rows behind the person", () => {
  it("are read upward, every page, before Detailed is opened", () => {
    const transcript = pagedChat();
    const { harness, stream } = focusedOnScreen(transcript, 180);
    rest(1_999);
    expect(stream.ranges).toEqual([]);
    expect(harness.beside.opened).toHaveLength(0);
    rest(1);

    let answered = 0;
    while (answered < stream.ranges.length) {
      expect(stream.ranges).toHaveLength(answered + 1);
      expect(harness.beside.opened).toHaveLength(0);
      answerLastAsk(stream, transcript);
      answered += 1;
      rest(0);
    }
    rest(0);

    expect(answered).toBeGreaterThanOrEqual(3);
    expectUpward(stream, 180);
    expect(loadedRows(viewsOf(harness).storeOf("focused"), transcript)).toEqual(
      rowsFrom(0, 200),
    );
    expect(harness.beside.opened).toHaveLength(1);
  });

  it.each(["a scroll", "a send"] as const)(
    "go on above the page under way, 2 s after %s",
    (by) => {
      const transcript = pagedChat();
      const { harness, stream, under } = focusedOnScreen(transcript, 180);
      rest(2_000);
      expect(stream.ranges).toHaveLength(1);
      const page = askAt(stream, 0);

      if (by === "a scroll") under.readerScrolled();
      else send(viewsOf(harness).storeOf("focused"));
      answerAsk(stream, transcript, page);
      rest(1_999);
      expect(stream.ranges).toHaveLength(1);
      expect(
        loadedRows(viewsOf(harness).storeOf("focused"), transcript),
      ).toEqual(rowsFrom(page.fromOrdinal, 200));

      rest(1);
      expect(stream.ranges).toHaveLength(2);
      answerPages(stream, transcript);
      expect(stream.ranges.length).toBeGreaterThanOrEqual(3);
      expectUpward(stream, 180);
    },
  );

  it("ask twice for a page never answered, then open Detailed", () => {
    const { harness, stream } = focusedOnScreen(pagedChat(), 180);
    rest(2_000);
    expect(stream.ranges).toHaveLength(1);

    rest(30_000);
    rest(0);
    expect(stream.ranges).toHaveLength(2);
    expect(harness.beside.opened).toHaveLength(0);

    rest(29_999);
    expect(harness.beside.opened).toHaveLength(0);
    rest(1);
    rest(0);
    expect(harness.beside.opened).toHaveLength(1);
    expect(stream.ranges).toHaveLength(2);
  });

  it("ask again at once for a page whose answer is refused as stale", () => {
    const transcript = pagedChat();
    const { stream } = focusedOnScreen(transcript, 180);
    rest(2_000);
    const page = askAt(stream, 0);

    stream.callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 200,
        indexRevision: 1,
        changes: [
          {
            type: "updated",
            entries: transcript.entries
              .map((entry, ordinal) => ({
                ordinal,
                entry: { ...entry, bodyDigest: "edited" },
              }))
              .slice(page.fromOrdinal, page.toOrdinal + 1),
          },
        ],
      }),
    );
    // The loader sees the update while the page is still out.
    rest(0);
    expect(stream.ranges).toHaveLength(1);
    answerAsk(stream, transcript, page);
    rest(0);

    expect(stream.ranges).toHaveLength(2);
    expect(askAt(stream, 1)).toMatchObject({
      fromOrdinal: page.fromOrdinal,
      toOrdinal: page.toOrdinal,
    });
  });

  it("are read during a turn though Detailed has had its screen", () => {
    const harness = harnessIn("focused");
    const session = streamAt(harness.session, 0);
    const transcript = pagedChat();
    deliver(session, "focused", transcript, 180);
    const views = viewsOf(harness);
    views.openBehind("detailed");
    deliver(
      streamAt(harness.beside, 0),
      "detailed",
      chatOf(4, () => false),
      0,
    );
    views.rest("detailed");
    turnIs(session, true);
    // A row arrives without its body, so Detailed loses the screen it had.
    streamAt(harness.beside, 0).callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 5,
        indexRevision: 1,
        changes: [
          {
            type: "appended",
            entries: [chatOf(5, () => false).entries[4]],
          },
        ],
      }),
    );
    expect(views.ready("detailed")).toBe(false);
    const openBehind = vi.spyOn(views, "openBehind");

    load(harness, "focused");
    rest(2_000);
    expect(session.ranges).toHaveLength(1);
    answerPages(session, transcript);
    rest(10_000);
    expect(loadedRows(views.storeOf("focused"), transcript)).toEqual(
      rowsFrom(0, 200),
    );
    expect(openBehind).not.toHaveBeenCalled();

    turnIs(session, false);
    rest(2_000);
    rest(0);
    expect(openBehind.mock.calls).toEqual([["detailed"]]);
  });

  it("let a jump's read go at once, and go on 2 s after it is answered", () => {
    const transcript = pagedChat();
    const { harness, stream } = focusedOnScreen(transcript, 180);
    rest(2_000);
    expect(stream.ranges).toHaveLength(1);
    const page = askAt(stream, 0);
    expect(page.fromOrdinal).toBeGreaterThan(2);

    viewsOf(harness).storeOf("focused").getState().holdJumpTranscriptOrdinal(2);
    expect(stream.ranges).toHaveLength(2);
    const jump = askAt(stream, 1);
    expect(jump.fromOrdinal).toBeLessThanOrEqual(2);
    expect(jump.toOrdinal).toBeGreaterThanOrEqual(2);

    answerAsk(stream, transcript, page);
    rest(10_000);
    expect(stream.ranges).toHaveLength(2);

    answerAsk(stream, transcript, jump);
    rest(1_999);
    expect(stream.ranges).toHaveLength(2);
    rest(1);
    expect(stream.ranges).toHaveLength(3);
    expect(askAt(stream, 2).toOrdinal).toBe(page.fromOrdinal - 1);

    answerPages(stream, transcript);
    expect(loadedRows(viewsOf(harness).storeOf("focused"), transcript)).toEqual(
      rowsFrom(0, 200),
    );
  });

  it("are given up where the Focused stream is closed, and Detailed is opened", () => {
    const harness = harnessIn("detailed");
    deliver(
      streamAt(harness.session, 0),
      "detailed",
      chatOf(4, () => false),
      0,
    );
    const views = viewsOf(harness);
    const end = views.openBehind("focused");
    const stream = streamAt(harness.beside, 0);
    deliver(stream, "focused", pagedChat(), 180);
    end();
    expect(stream.closed).toBe(true);
    const openBehind = vi.spyOn(views, "openBehind");

    load(harness, "focused");
    rest(2_000);
    rest(0);

    expect(openBehind.mock.calls).toEqual([["detailed"]]);
    expect(stream.ranges).toEqual([]);
  });

  it("are not asked for in a chat held whole, which goes on to Detailed", () => {
    const { harness, stream } = focusedOnScreen(
      chatOf(30, () => false),
      0,
    );
    rest(2_000);
    rest(0);

    expect(stream.ranges).toEqual([]);
    expect(harness.beside.opened).toHaveLength(1);
  });

  it.each([
    ["the desktop app", false, 41],
    ["the installed phone app", true, 10],
  ])("stop at the limit of %s", (_case, phone, rows) => {
    setMobileApp(phone);
    onTestFinished(() => setMobileApp(false));
    // A little over 100,000 bytes a row: 41 fit in 4 MiB and 10 in 1 MiB.
    const transcript = chatWithLongTexts(80, () => 100_000);
    const { harness, stream } = focusedOnScreen(transcript, 75);
    rest(2_000);
    answerPages(stream, transcript);
    rest(0);

    expect(loadedRows(viewsOf(harness).storeOf("focused"), transcript)).toEqual(
      rowsFrom(80 - rows, 80),
    );
    expect(harness.beside.opened).toHaveLength(1);
  });

  it("are not read behind Detailed, and go on once Focused is back", () => {
    const transcript = pagedChat();
    const harness = harnessIn("detailed");
    deliver(
      streamAt(harness.session, 0),
      "detailed",
      chatOf(4, () => false),
      0,
    );
    const views = viewsOf(harness);
    views.open("focused");
    const stream = streamAt(harness.beside, 0);
    deliver(stream, "focused", transcript, 180);
    const before = load(harness, "focused");
    rest(2_000);
    const page = askAt(stream, 0);

    before.stop();
    views.open("detailed");
    const behind = load(harness, "detailed");
    answerAsk(stream, transcript, page);
    rest(10_000);
    rest(10_000);
    expect(stream.ranges).toHaveLength(1);

    behind.stop();
    views.open("focused");
    load(harness, "focused");
    rest(1_999);
    expect(stream.ranges).toHaveLength(1);
    rest(1);
    expect(stream.ranges).toHaveLength(2);
    answerPages(stream, transcript);
    expectUpward(stream, 180);
    expect(loadedRows(views.storeOf("focused"), transcript)).toEqual(
      rowsFrom(0, 200),
    );
  });

  it("wait out a scroll that comes between a page and the idle moment", () => {
    const transcript = pagedChat();
    const { stream, under } = focusedOnScreen(transcript, 180);
    rest(2_000);
    answerLastAsk(stream, transcript);

    under.readerScrolled();
    rest(1_999);
    expect(stream.ranges).toHaveLength(1);
    rest(1);
    expect(stream.ranges).toHaveLength(2);
  });

  it("are asked for no more once stopped between a page and the idle moment", () => {
    const transcript = pagedChat();
    const { stream, under } = focusedOnScreen(transcript, 180);
    rest(2_000);
    answerLastAsk(stream, transcript);

    under.stop();
    rest(10_000);

    expect(stream.ranges).toHaveLength(1);
  });

  it("are asked for no more once the load is stopped", () => {
    const transcript = pagedChat();
    const { harness, stream, under } = focusedOnScreen(transcript, 180);
    rest(2_000);
    expect(stream.ranges).toHaveLength(1);

    under.stop();
    answerLastAsk(stream, transcript);
    rest(10_000);
    rest(10_000);

    expect(stream.ranges).toHaveLength(1);
    expect(harness.beside.opened).toHaveLength(0);
  });
});

describe("the stream of Detailed behind the person", () => {
  const ROWS = 20;
  const grown = chatOf(ROWS + 40, () => false);

  /** Focused held whole, and Detailed opened behind it but not answered. */
  function openedBehind(turn: "running" | "ended") {
    const { harness, stream, under } = focusedOnScreen(
      chatOf(ROWS, () => false),
      0,
    );
    if (turn === "running") turnIs(stream, true);
    rest(2_000);
    rest(0);
    expect(harness.beside.opened).toHaveLength(1);
    let rowCount = ROWS;
    return {
      harness,
      stream,
      under,
      behind: streamAt(harness.beside, 0),
      focused: viewsOf(harness).storeOf("focused"),
      /** The chat grows by one row, which comes without its body. */
      grow: () => {
        rowCount += 1;
        stream.callbacks.onIndexChanged(
          indexChanged({
            epoch: 1,
            rowCount,
            indexRevision: rowCount - ROWS,
            changes: [
              { type: "appended", entries: [grown.entries[rowCount - 1]] },
            ],
          }),
        );
      },
    };
  }

  /** Closed at once, and opened anew 2 s after the person's last read. */
  function expectAnew(harness: Harness, behind: FakeStream): void {
    expect(behind.closed).toBe(true);
    rest(1_999);
    expect(harness.beside.opened).toHaveLength(1);
    rest(1);
    rest(0);
    expect(harness.beside.opened).toHaveLength(2);
    expect(streamAt(harness.beside, 1).closed).toBe(false);
  }

  it("is closed by a scroll, and opened anew", () => {
    const { harness, under, behind } = openedBehind("ended");
    expect(behind.closed).toBe(false);
    under.readerScrolled();
    expectAnew(harness, behind);
  });

  it("stays open through a scroll once Detailed has its screen", () => {
    const { harness, under, behind } = openedBehind("ended");
    deliver(
      behind,
      "detailed",
      chatOf(ROWS, () => false),
      0,
    );
    under.readerScrolled();
    rest(10_000);
    expect(behind.closed).toBe(false);
    expect(harness.beside.opened).toHaveLength(1);
  });

  it("is closed by a read of the newest row where no turn runs", () => {
    const { harness, stream, behind, grow } = openedBehind("ended");
    grow();
    expect(stream.ranges).toHaveLength(1);
    expect(behind.closed).toBe(true);

    rest(10_000);
    expect(harness.beside.opened).toHaveLength(1);
    answerLastAsk(stream, grown);
    rest(0);
    expect(harness.beside.opened).toHaveLength(2);
  });

  it("stays open while a running turn grows, its reads unanswered", () => {
    const { harness, stream, behind, grow } = openedBehind("running");
    for (let row = 0; row < 40; row += 1) grow();
    expect(stream.ranges.length).toBeGreaterThan(1);
    expect(behind.closed).toBe(false);

    turnIs(stream, false);
    expect(behind.closed).toBe(false);
    expect(harness.beside.opened).toHaveLength(1);
  });

  it("is closed by a read above a running turn", () => {
    // More than the limit, so the oldest rows are not loaded.
    const transcript = chatWithLongTexts(80, () => 100_000);
    const { harness, stream } = focusedOnScreen(transcript, 75);
    turnIs(stream, true);
    rest(2_000);
    answerPages(stream, transcript);
    rest(0);
    const behind = streamAt(harness.beside, 0);
    expect(behind.closed).toBe(false);

    viewsOf(harness).storeOf("focused").getState().holdTranscriptOrdinal(2);
    expect(askAt(stream, -1).toOrdinal).toBe(2);
    expect(behind.closed).toBe(true);
  });

  it("is closed by a jump to the newest row of a running turn", () => {
    const { harness, stream, focused, behind, grow } = openedBehind("running");
    grow();
    expect(behind.closed).toBe(false);
    focused.getState().holdJumpTranscriptOrdinal(ROWS);
    expect(behind.closed).toBe(true);

    rest(10_000);
    expect(harness.beside.opened).toHaveLength(1);
    answerLastAsk(stream, grown);
    rest(0);
    expect(harness.beside.opened).toHaveLength(2);
  });

  const READERS = [
    { reader: "a jump", ask: "jump" },
    { reader: "find", ask: "requestFindReadOrdinal" },
  ] as const;

  it.each(READERS)(
    "is opened anew once $reader to a row a running turn just added is given up",
    ({ ask }) => {
      const { harness, stream, focused, behind, grow } =
        openedBehind("running");
      grow();
      grow();
      expect(stream.ranges).toHaveLength(2);
      // The newest row comes in, and the one before it is still being written.
      const both = askAt(stream, 1);
      const frame = hostAnswer(grown, both, both.epoch);
      stream.callbacks.onRange({
        ...frame,
        range: { ...frame.range, incompleteRowIds: [frame.range.rowIds[0]] },
      });
      setBlockingRead(focused.getState(), ask, ROWS);
      expect(behind.closed).toBe(true);
      rest(10_000);
      expect(harness.beside.opened).toHaveLength(1);

      setBlockingRead(focused.getState(), ask, null);
      rest(2_000);
      rest(0);
      expect(harness.beside.opened).toHaveLength(2);
    },
  );

  it.each(READERS)(
    "still waits for the row of $reader above a running turn once that is given up",
    ({ ask }) => {
      // More than the limit, so the oldest rows are not loaded.
      const transcript = chatWithLongTexts(80, () => 100_000);
      const { harness, stream } = focusedOnScreen(transcript, 75);
      turnIs(stream, true);
      rest(2_000);
      answerPages(stream, transcript);
      rest(0);
      const focused = viewsOf(harness).storeOf("focused");
      setBlockingRead(focused.getState(), ask, 2);
      expect(askAt(stream, -1).toOrdinal).toBe(2);

      setBlockingRead(focused.getState(), ask, null);
      rest(10_000);
      expect(harness.beside.opened).toHaveLength(1);

      answerLastAsk(stream, transcript);
      rest(2_000);
      rest(0);
      expect(harness.beside.opened).toHaveLength(2);
    },
  );

  it("waits for the read that takes over from ones never answered", () => {
    const { harness, stream, behind, grow } = openedBehind("ended");
    for (let row = 0; row <= MAX_OUTSTANDING_HYDRATION_REQUESTS; row += 1)
      grow();
    expect(behind.closed).toBe(true);
    const widerRead = askAt(stream, -1);
    for (const ask of stream.ranges.slice(0, -1)) answerAsk(stream, grown, ask);
    rest(10_000);
    expect(harness.beside.opened).toHaveLength(1);

    answerAsk(stream, grown, widerRead);
    rest(0);
    expect(harness.beside.opened).toHaveLength(2);
  });
});
