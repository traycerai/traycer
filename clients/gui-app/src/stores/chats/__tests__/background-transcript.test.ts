import "../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  lastScreenOrdinals,
  loadTranscriptInBackground,
} from "@/stores/chats/background-transcript";
import { placeholderRowHeight } from "@/components/chat/chat-transcript-placeholder-height";
import {
  EAGER_TAIL_ROW_COUNT,
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  background,
  chat,
  COMPLETE,
  focused,
  idle,
  installIdleQueue,
  removeIdleQueue,
  SCREEN_PX,
  settle,
  TALL_ROW_BYTES,
  windowFrom,
} from "@/stores/chats/__tests__/background-transcript-fixtures";

beforeEach(installIdleQueue);
afterEach(removeIdleQueue);

describe("loadTranscriptInBackground", () => {
  it("opens Detailed once, when the thread is idle", () => {
    const run = background(focused(COMPLETE));
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "detailed",
      SCREEN_PX,
    );
    expect(run.open).not.toHaveBeenCalled();
    settle();
    run.screenStore.setState({
      transcriptWindow: focused({ ...COMPLETE, clock: COMPLETE.clock + 1 }),
    });
    settle();
    expect(run.open.mock.calls).toEqual([["detailed"]]);
    stop();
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
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.open).not.toHaveBeenCalled();

    run.screenStore.setState({ transcriptWindow: focused(COMPLETE) });
    settle();
    expect(run.open.mock.calls).toEqual([["detailed"]]);
    stop();
  });

  it("does nothing when one window serves both views", () => {
    const run = background(COMPLETE);
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.open).not.toHaveBeenCalled();
    stop();
  });

  it("does nothing for a session with one transcript", () => {
    const run = background(focused(COMPLETE));
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: undefined },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.open).not.toHaveBeenCalled();
    stop();
  });

  it("does not wait for a running turn to end", () => {
    const run = background(focused(COMPLETE));
    const activeTurn: ChatActiveTurn = {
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
    run.screenStore.setState({ activeTurn });
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.open.mock.calls).toEqual([["detailed"]]);
    stop();
  });

  it("starts its wait again when the held rows change first", () => {
    const run = background(focused(COMPLETE));
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "detailed",
      SCREEN_PX,
    );
    vi.advanceTimersByTime(0);
    const first = [...idle.keys()];
    expect(first).toHaveLength(1);
    run.screenStore.setState({
      transcriptWindow: focused({ ...COMPLETE, spans: [...COMPLETE.spans] }),
    });
    vi.advanceTimersByTime(0);
    expect(idle.has(first[0])).toBe(false);
    expect(run.open).not.toHaveBeenCalled();
    settle();
    expect(run.open.mock.calls).toEqual([["detailed"]]);
    stop();
  });

  it("cancels a start that has not happened when stopped", () => {
    const run = background(focused(COMPLETE));
    loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "detailed",
      SCREEN_PX,
    )();
    settle();
    expect(run.open).not.toHaveBeenCalled();
  });

  it("holds Detailed's last screen once it is ready, until stopped", () => {
    const run = background(focused(COMPLETE));
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "detailed",
      SCREEN_PX,
    );
    settle();
    expect(run.hold).not.toHaveBeenCalled();

    run.becomeReady();
    run.becomeReady();
    settle();
    expect(run.hold.mock.calls).toEqual(
      lastScreenOrdinals(COMPLETE, SCREEN_PX).map((ordinal) => [ordinal]),
    );
    expect(run.hold.mock.calls).toEqual([[2], [3]]);

    stop();
    expect(run.releases).toHaveLength(2);
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });
});

describe("loadTranscriptInBackground with Detailed on screen", () => {
  it("opens Focused when idle and holds its last screen once ready", () => {
    const behind = focused(COMPLETE);
    const run = chat({ onScreen: COMPLETE, index: "focused", behind });
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "focused",
      SCREEN_PX,
    );
    settle();
    expect(run.open.mock.calls).toEqual([["focused"]]);
    expect(run.hold).not.toHaveBeenCalled();

    run.becomeReady();
    expect(run.hold.mock.calls).toEqual([[2], [3]]);

    stop();
    expect(run.releases).toHaveLength(2);
    for (const release of run.releases) expect(release).toHaveBeenCalledOnce();
  });

  it("holds nothing when the host serves Focused from the session on screen", () => {
    const run = chat({
      onScreen: COMPLETE,
      index: "focused",
      behind: "one-session",
    });
    const stop = loadTranscriptInBackground(
      { store: run.screenStore, transcripts: run.transcripts },
      "focused",
      SCREEN_PX,
    );
    settle();
    run.becomeReady();
    settle();
    expect(run.hold).not.toHaveBeenCalled();
    stop();
  });
});

describe("lastScreenOrdinals", () => {
  const rows = (rowCount: number, byteLength: number) =>
    windowFrom({ rowCount, heldFrom: rowCount, byteLength });

  it("counts a tall row as at most 160 px, until the screen is full", () => {
    expect(lastScreenOrdinals(rows(10, TALL_ROW_BYTES), 320)).toEqual([8, 9]);
    expect(lastScreenOrdinals(rows(10, TALL_ROW_BYTES), 321)).toEqual([
      7, 8, 9,
    ]);
  });

  it("counts a short row at its placeholder height", () => {
    const short = rows(10, 0);
    const height = placeholderRowHeight(short.skeleton[0] ?? null);
    expect(lastScreenOrdinals(short, height * 3)).toEqual([7, 8, 9]);
  });

  it("stops at the eager tail's row count", () => {
    const count = EAGER_TAIL_ROW_COUNT + 5;
    const ordinals = lastScreenOrdinals(rows(count, 0), 1_000_000);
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
    expect(lastScreenOrdinals(focused(hiding), 320)).toEqual([2, 5]);
    expect(lastScreenOrdinals(hiding, 320)).toEqual([4, 5]);
  });

  it("names nothing in an empty window", () => {
    expect(lastScreenOrdinals(emptyTranscriptWindow(), 320)).toEqual([]);
  });
});
