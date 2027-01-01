import "../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatActiveTurn,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { StoreApi } from "zustand";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  loadTranscriptInBackground,
  type BackgroundTranscriptLoad,
} from "@/stores/chats/background-transcript";
import {
  openingScreenOrdinals,
  type ViewOpening,
} from "@/stores/chats/opening-screen";
import {
  PLACEHOLDER_MIN_HEIGHT_PX,
  placeholderRowHeight,
} from "@/components/chat/chat-transcript-placeholder-height";
import {
  EAGER_TAIL_ROW_COUNT,
  emptyTranscriptWindow,
  isOrdinalSeated,
  transcriptIndexOf,
  type ExchangePeerIds,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  AT_THE_NEWEST,
  background,
  chat,
  type BackgroundChat,
  type BackgroundRun,
  COMPLETE,
  focused,
  idle,
  installIdleQueue,
  readAtTheNewest,
  removeIdleQueue,
  SCREEN_PX,
  settle,
  TALL_ROW_BYTES,
  windowFrom,
} from "@/stores/chats/__tests__/background-transcript-fixtures";
import {
  answer,
  createHarness,
  inIndex,
  oneRow,
  streamAt,
  viewsOf,
} from "@/stores/chats/__tests__/chat-transcript-views-harness";
import { answerLastAsk } from "@/stores/chats/__tests__/focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  hostSkeleton,
  hostSnapshot,
  OWNER_ID,
  runningTurnTranscript,
  userMessage,
} from "@/stores/chats/__tests__/held-records-host-fixture";
import {
  span,
  windowOf,
  type SpanFixture,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";

beforeEach(installIdleQueue);
afterEach(removeIdleQueue);

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const RUNNING_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: false,
  turnId: "turn-1",
  status: "running",
  harnessId: "codex",
  model: "gpt-5-codex",
  profileId: null,
  userMessageId: "message-1",
  startedAt: 1000,
  updatedAt: 1000,
  reasoningEffort: null,
  serviceTier: null,
};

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

/** Whether the view on screen has no rows left to read. */
function readsSettled(
  store: StoreApi<ChatSessionState>,
  settled: boolean,
): void {
  store.setState({ transcriptReadsSettled: settled });
}

const SENDS = [
  "a message",
  "a message queued behind a running turn",
  "an edit",
] as const;
type Send = (typeof SENDS)[number];

function startTurn(run: BackgroundRun): void {
  run.host.callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "running",
    activeTurn: RUNNING_TURN,
    turnInProgress: true,
    sendWouldQueue: true,
  });
}

function endTurn(run: BackgroundRun): void {
  run.host.callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "idle",
    activeTurn: null,
    turnInProgress: false,
    sendWouldQueue: false,
  });
}

/** The person's send, through the action the composer calls. */
function send(run: BackgroundRun, kind: Send) {
  if (kind === "a message queued behind a running turn") startTurn(run);
  const state = run.screenStore.getState();
  const draft = {
    content: sendable(CONTENT),
    sender: { type: "user" as const, userId: OWNER_ID },
    settings: SETTINGS,
  };
  const sent =
    kind === "an edit"
      ? state.editUserMessage({
          ...draft,
          targetMessageId: "message-edited",
          keptAnnotationIds: null,
          commentsMustStay: false,
          revertFileChanges: false,
          revertArtifacts: false,
        })
      : state.sendMessage({
          ...draft,
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content: CONTENT, browserAnnotations: [] },
        });
  if (sent === null) throw new Error(`${kind} was refused`);
  // Only a send with no turn ahead of it is drawn in the transcript.
  expect(run.screenStore.getState().pendingUserMessages).toHaveLength(
    kind === "a message" ? 1 : 0,
  );
  return sent;
}

function loadBehind(run: BackgroundChat): BackgroundTranscriptLoad {
  return loadTranscriptInBackground(
    {
      store: run.screenStore,
      transcripts: run.transcripts,
      exchangePeers: NO_EXCHANGE_PEERS,
      readOpening: readAtTheNewest,
    },
    "detailed",
    SCREEN_PX,
  );
}

describe("loadTranscriptInBackground", () => {
  it("opens Detailed once, when the thread is idle", () => {
    const run = background(focused(COMPLETE));
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    expect(run.openBehind).not.toHaveBeenCalled();
    settle();
    run.screenStore.setState({
      transcriptWindow: focused({ ...COMPLETE, clock: COMPLETE.clock + 1 }),
    });
    settle();
    expect(run.openBehind.mock.calls).toEqual([["detailed"]]);
    load.stop();
  });

  it.each([
    ["is not complete", { ...COMPLETE, skeletonComplete: false }],
    [
      "has not loaded its newest row",
      windowFrom({ rowCount: 4, heldFrom: 4, byteLength: TALL_ROW_BYTES }),
    ],
    ["is invalidated", { ...COMPLETE, invalidated: true }],
  ])("waits while the Focused window %s", (_case, window) => {
    const run = background(focused(window));
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.openBehind).not.toHaveBeenCalled();

    run.screenStore.setState({ transcriptWindow: focused(COMPLETE) });
    // One idle moment ends the read of older rows, the next opens Detailed.
    settle();
    settle();
    expect(run.openBehind.mock.calls).toEqual([["detailed"]]);
    load.stop();
  });

  it("does nothing when one window serves both views", () => {
    const run = background(COMPLETE);
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.openBehind).not.toHaveBeenCalled();
    load.stop();
  });

  it("does nothing for a session with one transcript", () => {
    const run = background(focused(COMPLETE));
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: undefined,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.openBehind).not.toHaveBeenCalled();
    load.stop();
  });

  it("does not put its start off for a running turn", () => {
    const run = background(focused(COMPLETE));
    run.screenStore.setState({ activeTurn: RUNNING_TURN });
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    rest(2_000);
    expect(run.openBehind.mock.calls).toEqual([["detailed"]]);
    load.stop();
  });

  it("starts its wait again when the held rows change first", () => {
    const run = background(focused(COMPLETE));
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    vi.advanceTimersByTime(2_000);
    vi.advanceTimersByTime(0);
    const first = [...idle.keys()];
    expect(first).toHaveLength(1);
    run.screenStore.setState({
      transcriptWindow: focused({ ...COMPLETE, spans: [...COMPLETE.spans] }),
    });
    vi.advanceTimersByTime(0);
    expect(idle.has(first[0])).toBe(false);
    expect(run.openBehind).not.toHaveBeenCalled();
    settle();
    expect(run.openBehind.mock.calls).toEqual([["detailed"]]);
    load.stop();
  });

  it("cancels a start that has not happened when stopped", () => {
    const run = background(focused(COMPLETE));
    loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    ).stop();
    settle();
    expect(run.openBehind).not.toHaveBeenCalled();
  });

  it("holds Detailed's last screen once its index is in, until stopped", () => {
    const run = background(focused(COMPLETE));
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    expect(run.hold).not.toHaveBeenCalled();
    settle();
    expect(run.hold.mock.calls).toEqual([[[2, 3]]]);

    run.becomeReady();
    run.becomeReady();
    settle();
    expect(run.hold.mock.calls).toEqual([[[2, 3]]]);

    load.stop();
    expect(run.releases).toHaveLength(1);
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });
});

/** A screen of two rows of the Focused view, where any may draw as one line. */
const TWO_LINES_PX = 2 * PLACEHOLDER_MIN_HEIGHT_PX;

describe("loadTranscriptInBackground with Detailed on screen", () => {
  it("opens Focused when idle and holds its last screen", () => {
    const behind = focused(COMPLETE);
    const run = chat({ onScreen: COMPLETE, index: "focused", behind });
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "focused",
      TWO_LINES_PX,
    );
    settle();
    expect(run.openBehind.mock.calls).toEqual([["focused"]]);
    expect(run.hold.mock.calls).toEqual([[[2, 3]]]);

    load.stop();
    expect(run.releases).toHaveLength(1);
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });

  it("holds nothing when the host serves Focused from the session on screen", () => {
    const run = chat({
      onScreen: COMPLETE,
      index: "focused",
      behind: "one-session",
    });
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "focused",
      SCREEN_PX,
    );
    settle();
    run.becomeReady();
    settle();
    expect(run.hold).not.toHaveBeenCalled();
    load.stop();
  });
});

describe("loadTranscriptInBackground follows the other view's own store", () => {
  function opened(behind: TranscriptWindow) {
    const run = chat({
      onScreen: focused(COMPLETE),
      index: "detailed",
      behind,
    });
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    settle();
    return { run, load };
  }

  it("holds nothing until the other view's index is complete", () => {
    const { run, load } = opened({ ...COMPLETE, skeletonComplete: false });
    run.becomeReady();
    expect(run.hold).not.toHaveBeenCalled();

    run.behindStore.setState({ transcriptWindow: COMPLETE });
    expect(run.hold.mock.calls).toEqual([[[2, 3]]]);
    load.stop();
  });

  it("moves the holds when another store comes to serve the other view", () => {
    const run = background(focused(COMPLETE));
    // Another window's store, at the same epoch.
    const next = background(focused(COMPLETE));
    let other = run.behindStore;
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: {
          ...run.transcripts,
          storeOf: (index) => (index === "detailed" ? other : run.screenStore),
        },
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    settle();
    run.becomeReady();
    expect(run.hold.mock.calls).toEqual([[[2, 3]]]);

    other = next.behindStore;
    run.becomeReady();

    expect(run.releases).toHaveLength(1);
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
    expect(next.hold.mock.calls).toEqual([[[2, 3]]]);

    load.stop();
    expect(next.releases).toHaveLength(1);
    for (const release of [...run.releases, ...next.releases]) {
      expect(release).toHaveBeenCalledOnce();
    }
  });

  it("holds the rows anew when the other view's epoch changes", () => {
    const { run, load } = opened(COMPLETE);
    run.becomeReady();
    const first = [...run.releases];
    expect(first).toHaveLength(1);

    run.behindStore.setState({
      transcriptWindow: { ...COMPLETE, epoch: COMPLETE.epoch + 1 },
    });
    for (const release of first) expect(release).toHaveBeenCalledOnce();
    expect(run.hold.mock.calls).toEqual([[[2, 3]], [[2, 3]]]);
    load.stop();
  });

  it("holds the new last screen when the chat has grown, and rests with that one in", () => {
    // Row 2 is on its way when a snapshot of the same epoch brings row 7.
    const { run, load } = opened(
      windowFrom({ rowCount: 4, heldFrom: 3, byteLength: TALL_ROW_BYTES }),
    );
    run.becomeReady();
    expect(run.hold.mock.calls).toEqual([[[2, 3]]]);
    const { rowCount, skeleton } = windowFrom({
      rowCount: 8,
      heldFrom: 7,
      byteLength: TALL_ROW_BYTES,
    });
    const holding = (newest: SpanFixture): TranscriptWindow =>
      windowOf({
        rowCount,
        spans: [span(2, ["row-2", "row-3"]), newest],
        skeleton,
        skeletonComplete: true,
        invalidated: false,
      });
    run.behindStore.setState({
      transcriptWindow: holding(span(7, ["row-7"])),
    });

    expect(run.releases[0]).toHaveBeenCalledOnce();
    expect(run.hold.mock.calls).toEqual([[[2, 3]], [[6, 7]]]);
    expect(run.rests()).toBe(false);

    run.behindStore.setState({
      transcriptWindow: holding(span(6, ["row-6", "row-7"])),
    });
    expect(run.rests()).toBe(true);
    load.stop();
  });
});

describe("loadTranscriptInBackground where the other view opens at a saved place", () => {
  const ROWS = 40;
  const AT_ROW_5: ViewOpening = {
    savedPlace: {
      mode: "free-scrolling",
      anchorMessageId: "row-5",
      anchorIndex: 5,
      offset: 0,
    },
    oldHistory: null,
  };

  /** Detailed's window with the rows from `heldFrom` on. */
  function heldFrom(ordinal: number): TranscriptWindow {
    return windowFrom({
      rowCount: ROWS,
      heldFrom: ordinal,
      byteLength: TALL_ROW_BYTES,
    });
  }

  /** A load under way, with only Detailed's newest rows in. */
  function loading(readOpening: () => ViewOpening) {
    const run = chat({
      onScreen: focused(COMPLETE),
      index: "detailed",
      behind: heldFrom(ROWS - 2),
    });
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening,
      },
      "detailed",
      SCREEN_PX,
    );
    settle();
    return { run, load };
  }

  it("holds the screen that starts there, and is complete once that is loaded", () => {
    const early = loading(() => AT_ROW_5);
    early.run.becomeReady();
    expect(early.run.hold.mock.calls).toEqual([[[5, 6]]]);
    early.load.readerScrolled();
    expect(early.run.giveWay).toHaveBeenCalledOnce();
    early.load.stop();

    const loaded = loading(() => AT_ROW_5);
    loaded.run.becomeReady();
    loaded.run.behindStore.setState({ transcriptWindow: heldFrom(5) });
    loaded.load.readerScrolled();
    expect(loaded.run.giveWay).not.toHaveBeenCalled();
    loaded.load.stop();
  });

  it("takes the place saved when the holds are taken", () => {
    let opening = AT_THE_NEWEST;
    const run = chat({
      onScreen: focused(COMPLETE),
      index: "detailed",
      behind: heldFrom(ROWS - 2),
    });
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: () => opening,
      },
      "detailed",
      SCREEN_PX,
    );

    opening = AT_ROW_5;
    settle();

    expect(run.hold.mock.calls).toEqual([[[5, 6]]]);
    load.stop();
  });
});

describe("loadTranscriptInBackground before its first start", () => {
  function started() {
    const run = background(focused(COMPLETE));
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      SCREEN_PX,
    );
    return { run, load };
  }

  it("opens nothing before 2 s and an idle moment have passed", () => {
    const { run, load } = started();

    rest(1_999);
    expect(run.openBehind).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    vi.advanceTimersByTime(0);
    expect(run.openBehind).not.toHaveBeenCalled();
    rest(0);
    expect(run.openBehind.mock.calls).toEqual([["detailed"]]);
    load.stop();
  });

  it("holds a loaded Detailed once the older Focused rows are read", () => {
    const run = background(focused(COMPLETE));
    run.becomeReady();
    const load = loadBehind(run);

    rest(1_999);
    expect(run.hold).not.toHaveBeenCalled();
    rest(1);
    expect(run.hold.mock.calls).toEqual([[[2, 3]]]);
    load.stop();
  });

  it("holds a loaded Focused at the next idle moment", () => {
    const run = chat({
      onScreen: COMPLETE,
      index: "focused",
      behind: focused(COMPLETE),
    });
    run.becomeReady();
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "focused",
      SCREEN_PX,
    );
    expect(run.hold).not.toHaveBeenCalled();

    rest(0);
    expect(run.hold).toHaveBeenCalledOnce();
    load.stop();
  });

  it.each(["scroll", "send", "read"] as const)(
    "starts the 2 s again for a %s",
    (act) => {
      const { run, load } = started();
      rest(1_500);
      if (act === "scroll") load.readerScrolled();
      if (act === "send") send(run, "a message");
      if (act === "read") {
        readsSettled(run.screenStore, false);
        readsSettled(run.screenStore, true);
      }

      rest(1_999);
      expect(run.openBehind).not.toHaveBeenCalled();
      rest(1);
      expect(run.openBehind).toHaveBeenCalledOnce();
      expect(run.giveWay).not.toHaveBeenCalled();
      load.stop();
    },
  );

  it("opens nothing once stopped", () => {
    const { run, load } = started();
    rest(500);
    load.stop();

    rest(10_000);
    rest(0);
    expect(run.openBehind).not.toHaveBeenCalled();
  });
});

/** A window on a chat that ends in a running turn, six rows of it loaded. */
function partOfARunningTurn(): TranscriptWindow {
  const host = runningTurnTranscript([]);
  const harness = createHarness("focused", true);
  answer(streamAt(harness.session, 0), inIndex("focused", oneRow("mine", 1)));
  viewsOf(harness).open("detailed");
  const stream = streamAt(harness.beside, 0);
  answer(stream, hostSnapshot(host, 1));
  const store = viewsOf(harness).storeOf("detailed");
  store.getState().holdTranscriptOrdinals([48, 49, 50, 51, 52, 53]);
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
  answerLastAsk(stream, host);
  const { transcriptWindow } = store.getState();
  harness.handle.dispose();
  return transcriptWindow;
}

describe("loadTranscriptInBackground for a running turn that grows", () => {
  it("holds none of its rows that are drawn without a read, and is complete without them", () => {
    const grown = partOfARunningTurn();
    expect(isOrdinalSeated(grown, 48)).toBe(true);
    expect(isOrdinalSeated(grown, 47)).toBe(false);
    const run = chat({
      onScreen: focused(COMPLETE),
      index: "detailed",
      behind: {
        ...grown,
        rowCount: 53,
        skeleton: grown.skeleton.slice(0, 53),
        spans: [],
      },
    });
    const load = loadTranscriptInBackground(
      {
        store: run.screenStore,
        transcripts: run.transcripts,
        exchangePeers: NO_EXCHANGE_PEERS,
        readOpening: readAtTheNewest,
      },
      "detailed",
      4 * SCREEN_PX,
    );
    settle();
    run.becomeReady();
    expect(run.hold.mock.calls).toEqual([[[45, 46, 47, 48, 49, 50, 51, 52]]]);

    run.behindStore.setState({ transcriptWindow: grown });

    expect(run.hold.mock.calls.slice(1)).toEqual([[[48, 49, 50, 51, 52, 53]]]);
    expect(run.rests()).toBe(true);
    load.stop();
  });
});

describe("loadTranscriptInBackground gives way to the person", () => {
  /** Detailed's newest row is loaded, the other row of its last screen is not. */
  const ROW_TO_COME = windowFrom({
    rowCount: 4,
    heldFrom: 3,
    byteLength: TALL_ROW_BYTES,
  });

  function loading(behind: TranscriptWindow) {
    const run = chat({
      onScreen: focused(COMPLETE),
      index: "detailed",
      behind,
    });
    return { run, load: loadBehind(run) };
  }

  /** The stream is open and its snapshot is in, with a row still to come. */
  function underWay() {
    const started = loading(ROW_TO_COME);
    settle();
    started.run.becomeReady();
    return started;
  }

  it.each([
    ["the other view is not ready", COMPLETE, false],
    [
      "its index is not complete",
      { ...COMPLETE, skeletonComplete: false },
      true,
    ],
    ["a row of its last screen is not loaded", ROW_TO_COME, true],
  ])("ends the stream when stopped while %s", (_case, behind, ready) => {
    const { run, load } = loading(behind);
    settle();
    if (ready) run.becomeReady();
    expect(run.giveWay).not.toHaveBeenCalled();

    load.stop();
    expect(run.giveWay).toHaveBeenCalledOnce();
    expect(run.open).not.toHaveBeenCalled();
  });

  it("keeps the stream when stopped once everything is loaded", () => {
    const { run, load } = loading(COMPLETE);
    settle();
    run.becomeReady();
    load.stop();
    expect(run.giveWay).not.toHaveBeenCalled();
    expect(run.releases).toHaveLength(1);
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });

  it("is complete once the last row of the screen arrives", () => {
    const { run, load } = underWay();
    run.behindStore.setState({ transcriptWindow: COMPLETE });
    load.stop();
    expect(run.openBehind).toHaveBeenCalledOnce();
    expect(run.giveWay).not.toHaveBeenCalled();
  });

  it("gives way to a scroll, and starts again after 2 s and an idle moment", () => {
    const { run, load } = underWay();
    const holds = [...run.releases];
    expect(holds).toHaveLength(1);

    load.readerScrolled();
    expect(run.giveWay).toHaveBeenCalledOnce();
    for (const release of holds) expect(release).toHaveBeenCalledOnce();

    rest(1_999);
    expect(run.openBehind).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(run.openBehind).toHaveBeenCalledOnce();
    rest(0);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    load.stop();
  });

  it.each(SENDS)("gives way to %s, and starts again after 2 s", (kind) => {
    const { run, load } = underWay();
    send(run, kind);
    expect(run.giveWay).toHaveBeenCalledOnce();

    rest(1_999);
    expect(run.openBehind).toHaveBeenCalledOnce();
    rest(1);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    load.stop();
  });

  it.each(["scroll", "send"] as const)(
    "counts the 2 s from a %s that follows a scroll",
    (later) => {
      const { run, load } = underWay();
      load.readerScrolled();
      rest(1_500);
      if (later === "scroll") load.readerScrolled();
      else send(run, "a message");

      rest(1_999);
      expect(run.openBehind).toHaveBeenCalledOnce();
      rest(1);
      expect(run.openBehind).toHaveBeenCalledTimes(2);
      load.stop();
    },
  );

  it.each(
    SENDS.flatMap((kind) =>
      (["acknowledges", "accepts", "refuses"] as const).map(
        (answer) => [answer, kind] as const,
      ),
    ),
  )("goes on when the host %s %s", (answer, kind) => {
    const { run, load } = underWay();
    const { clientActionId, messageId } = send(run, kind);
    rest(2_000);
    expect(run.openBehind).toHaveBeenCalledTimes(2);

    const frame = {
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
    } as const;
    if (answer === "accepts") {
      const message = userMessage(messageId, 20);
      if (message.role !== "user") throw new Error("expected a user message");
      run.host.callbacks.onMessageAccepted({
        ...frame,
        kind: "messageAccepted",
        message,
      });
    } else {
      run.host.callbacks.onActionAck({
        ...frame,
        kind: "actionAck",
        clientActionId,
        action: kind === "an edit" ? "editUserMessage" : "send",
        status: answer === "refuses" ? "rejected" : "accepted",
        reason: answer === "refuses" ? "rejected by host" : null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    }
    rest(2_000);
    expect(run.giveWay).toHaveBeenCalledOnce();
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    load.stop();
  });

  it.each([
    ["stopping the turn", (state: ChatSessionState) => state.stopTurn()],
    [
      "answering an approval",
      (state: ChatSessionState) =>
        state.approvalDecision("approval-1", { approved: true }),
    ],
  ])("goes on through %s", (_case, act) => {
    const { run, load } = underWay();
    startTurn(run);
    expect(act(run.screenStore.getState())).not.toBeNull();
    expect(run.host.sent).toHaveLength(1);
    rest(2_000);
    expect(run.giveWay).not.toHaveBeenCalled();
    expect(run.openBehind).toHaveBeenCalledOnce();
    load.stop();
  });

  it.each(["a scroll", ...SENDS] as const)(
    "does nothing for %s once everything is loaded",
    (act) => {
      const { run, load } = loading(COMPLETE);
      settle();
      run.becomeReady();
      if (act === "a scroll") load.readerScrolled();
      else send(run, act);
      expect(run.giveWay).not.toHaveBeenCalled();
      for (const release of run.releases) {
        expect(release).not.toHaveBeenCalled();
      }

      run.behindStore.setState({
        transcriptWindow: { ...COMPLETE, epoch: COMPLETE.epoch + 1 },
      });
      rest(2_000);
      expect(run.hold.mock.calls).toEqual([[[2, 3]], [[2, 3]]]);
      expect(run.openBehind).toHaveBeenCalledOnce();
      load.stop();
    },
  );

  it("waits out a scroll that comes before the first start", () => {
    const { run, load } = loading(COMPLETE);
    vi.advanceTimersByTime(2_000);
    vi.advanceTimersByTime(0);
    expect(idle.size).toBe(1);

    load.readerScrolled();
    expect(idle.size).toBe(0);
    rest(1_999);
    expect(run.openBehind).not.toHaveBeenCalled();
    rest(1);
    expect(run.openBehind).toHaveBeenCalledOnce();
    expect(run.giveWay).not.toHaveBeenCalled();
    load.stop();
  });

  it("starts nothing when stopped while it waits for the person", () => {
    const { run, load } = underWay();
    load.readerScrolled();
    load.stop();
    rest(10_000);
    expect(run.openBehind).toHaveBeenCalledOnce();
    expect(run.giveWay).toHaveBeenCalledOnce();
  });

  it("opens nothing while the view on screen waits for rows", () => {
    const run = background(focused(COMPLETE));
    readsSettled(run.screenStore, false);
    const load = loadBehind(run);
    settle();
    settle();
    expect(run.openBehind).not.toHaveBeenCalled();

    readsSettled(run.screenStore, true);
    rest(2_000);
    expect(run.openBehind).toHaveBeenCalledOnce();
    load.stop();
  });

  it("cancels its idle wait when the view on screen reads again first", () => {
    const { run, load } = loading(COMPLETE);
    vi.advanceTimersByTime(2_000);
    vi.advanceTimersByTime(0);
    expect(idle.size).toBe(1);

    readsSettled(run.screenStore, false);
    expect(idle.size).toBe(0);
    rest(500);
    expect(run.openBehind).not.toHaveBeenCalled();

    readsSettled(run.screenStore, true);
    rest(1_499);
    expect(run.openBehind).not.toHaveBeenCalled();
    rest(501);
    expect(run.openBehind).toHaveBeenCalledOnce();
    expect(run.giveWay).not.toHaveBeenCalled();
    load.stop();
  });

  it("gives way to a read, and waits out the 2 s though it ends sooner", () => {
    const { run, load } = underWay();
    readsSettled(run.screenStore, false);
    expect(run.giveWay).toHaveBeenCalledOnce();

    rest(500);
    readsSettled(run.screenStore, true);
    rest(1_499);
    expect(run.openBehind).toHaveBeenCalledOnce();
    rest(1);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    expect(run.giveWay).toHaveBeenCalledOnce();
    load.stop();
  });

  it("gives way to a read, and waits for one that outlasts the 2 s", () => {
    const { run, load } = underWay();
    readsSettled(run.screenStore, false);
    expect(run.giveWay).toHaveBeenCalledOnce();

    rest(10_000);
    expect(run.openBehind).toHaveBeenCalledOnce();
    readsSettled(run.screenStore, true);
    rest(0);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    expect(run.giveWay).toHaveBeenCalledOnce();
    load.stop();
  });

  it("keeps a complete load through a read of the view on screen", () => {
    const { run, load } = loading(COMPLETE);
    settle();
    run.becomeReady();
    readsSettled(run.screenStore, false);
    readsSettled(run.screenStore, true);
    rest(2_000);
    expect(run.giveWay).not.toHaveBeenCalled();
    expect(run.releases).toHaveLength(1);
    for (const release of run.releases) expect(release).not.toHaveBeenCalled();
    expect(run.openBehind).toHaveBeenCalledOnce();
    load.stop();
  });
});

describe("loadTranscriptInBackground once the other view has its screen", () => {
  /** A complete load, with a turn running unless it has ended. */
  function complete(turn: "running" | "ended") {
    const run = background(focused(COMPLETE));
    if (turn === "running") startTurn(run);
    const load = loadBehind(run);
    settle();
    run.becomeReady();
    expect(run.openBehind).toHaveBeenCalledOnce();
    return { run, load };
  }

  it("lets that view rest, and not before", () => {
    const run = background(focused(COMPLETE));
    const load = loadBehind(run);
    settle();
    expect(run.rests()).toBe(false);

    run.becomeReady();
    expect(run.rests()).toBe(true);
    load.stop();
  });

  it("follows no running turn, and catches up 2 s after its end", () => {
    const { run, load } = complete("running");
    run.fallBehind();
    rest(60_000);
    expect(run.openBehind).toHaveBeenCalledOnce();

    endTurn(run);
    rest(1_999);
    expect(run.openBehind).toHaveBeenCalledOnce();
    rest(1);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    expect(run.giveWay).not.toHaveBeenCalled();
    load.stop();
  });

  it("catches up after 2 s where no turn runs", () => {
    const { run, load } = complete("ended");
    run.fallBehind();
    rest(1_999);
    expect(run.openBehind).toHaveBeenCalledOnce();
    rest(1);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    load.stop();
  });

  it("does not catch up in a turn that starts during the wait", () => {
    const { run, load } = complete("ended");
    run.fallBehind();
    rest(1_000);
    startTurn(run);
    rest(60_000);
    expect(run.openBehind).toHaveBeenCalledOnce();

    endTurn(run);
    rest(2_000);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    load.stop();
  });

  it("does not catch up in a running turn when the chat is shown again", () => {
    const { run, load } = complete("running");
    run.fallBehind();
    load.stop();

    const again = loadBehind(run);
    rest(60_000);
    expect(run.openBehind).toHaveBeenCalledOnce();
    endTurn(run);
    rest(2_000);
    expect(run.openBehind).toHaveBeenCalledTimes(2);
    again.stop();
  });

  it("starts nothing when stopped before the turn ends", () => {
    const { run, load } = complete("running");
    run.fallBehind();
    load.stop();
    endTurn(run);
    rest(60_000);
    expect(run.openBehind).toHaveBeenCalledOnce();
  });
});

describe("openingScreenOrdinals", () => {
  const lastScreenOrdinals = (
    window: TranscriptWindow,
    screenHeightPx: number,
    exchangePeers: ExchangePeerIds,
  ) =>
    openingScreenOrdinals({
      window,
      index: transcriptIndexOf(window),
      opening: AT_THE_NEWEST,
      screenHeightPx,
      exchangePeers,
    });

  const rows = (rowCount: number, byteLength: number) =>
    windowFrom({ rowCount, heldFrom: rowCount, byteLength });

  it.each([
    ["a tall row", rows(10, TALL_ROW_BYTES)],
    ["a row of no bytes", rows(10, 0)],
    ["a row the index does not list yet", { ...rows(10, 0), skeleton: [] }],
  ])("counts %s of Detailed as 80 px, until the screen is full", (_row, at) => {
    expect(lastScreenOrdinals(at, 160, NO_EXCHANGE_PEERS)).toEqual([8, 9]);
    expect(lastScreenOrdinals(at, 161, NO_EXCHANGE_PEERS)).toEqual([7, 8, 9]);
  });

  it("counts a row of Focused by its bytes where the full index serves it", () => {
    const count = (byteLength: number, screenHeightPx: number) =>
      openingScreenOrdinals({
        window: rows(10, byteLength),
        index: "focused",
        opening: AT_THE_NEWEST,
        screenHeightPx,
        exchangePeers: NO_EXCHANGE_PEERS,
      });
    expect(count(TALL_ROW_BYTES, 320)).toEqual([8, 9]);
    expect(count(TALL_ROW_BYTES, 321)).toEqual([7, 8, 9]);
    const short = placeholderRowHeight(rows(1, 0).skeleton[0] ?? null);
    expect(count(0, short * 3)).toEqual([7, 8, 9]);
  });

  it("counts any row of a Focused window as one line", () => {
    const tall = focused(rows(10, TALL_ROW_BYTES));
    expect(lastScreenOrdinals(tall, TWO_LINES_PX, NO_EXCHANGE_PEERS)).toEqual([
      8, 9,
    ]);
    expect(
      lastScreenOrdinals(tall, TWO_LINES_PX + 1, NO_EXCHANGE_PEERS),
    ).toEqual([7, 8, 9]);
  });

  it("stops at the eager tail's row count", () => {
    const count = EAGER_TAIL_ROW_COUNT + 5;
    const ordinals = lastScreenOrdinals(
      rows(count, 0),
      1_000_000,
      NO_EXCHANGE_PEERS,
    );
    expect(ordinals).toEqual(
      Array.from({ length: EAGER_TAIL_ROW_COUNT }, (_, at) => at + 5),
    );
  });

  it("passes over the rows a Focused window draws nothing for", () => {
    const window = rows(6, TALL_ROW_BYTES);
    const hiding: TranscriptWindow = {
      ...window,
      skeleton: window.skeleton.map((entry, ordinal) => {
        if (entry === undefined) return entry;
        // Another agent's message, which takes no place until it loads.
        if (ordinal === 3) {
          return { ...entry, role: "user", sentByAgent: true };
        }
        return ordinal === 4 ? { ...entry, focusedClass: "none" } : entry;
      }),
    };
    expect(
      lastScreenOrdinals(focused(hiding), TWO_LINES_PX, NO_EXCHANGE_PEERS),
    ).toEqual([2, 5]);
    expect(lastScreenOrdinals(hiding, 160, NO_EXCHANGE_PEERS)).toEqual([4, 5]);
  });

  it("passes over an exchange row none of whose agents is a peer", () => {
    const window = rows(6, TALL_ROW_BYTES);
    const exchanges = focused({
      ...window,
      skeleton: window.skeleton.map((entry, ordinal): typeof entry => {
        if (entry === undefined || (ordinal !== 3 && ordinal !== 4)) {
          return entry;
        }
        return {
          ...entry,
          focusedClass: "exchange",
          focusedExchangeAgentIds: [ordinal === 3 ? "agent-1" : "agent-9"],
        };
      }),
    });
    const peers = new Map([["agent-1", "Other bot"]]);
    expect(lastScreenOrdinals(exchanges, TWO_LINES_PX, peers)).toEqual([3, 5]);
  });

  it("names nothing in an empty window", () => {
    expect(
      lastScreenOrdinals(emptyTranscriptWindow(), 320, NO_EXCHANGE_PEERS),
    ).toEqual([]);
  });
});
