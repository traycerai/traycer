import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { setDraftTargetsGoneListener } from "@/lib/drafts/draft-local-edits";
import { holdDetailedRow } from "@/stores/chats/hold-detailed-row";
import { loadDetailedFromMessage } from "@/stores/chats/load-detailed-from-message";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import {
  readInterviewDraftSnapshot,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  answer,
  bothWindows,
  connect,
  createHarness,
  fakeStreams,
  inIndex,
  oneRow,
  other,
  storeOptions,
  streamAt,
  viewsOf,
  focusedFrame,
  type FakeStream,
  type Harness,
  type SnapshotFrame,
} from "./chat-transcript-views-harness";
import { chatOf, deliver, snapshotOf } from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  OVER_ONE_FRAME,
  OWNER_ID,
  hostHeldAnswer,
  hostSkeleton,
  hostSnapshot,
  hostTranscript,
  indexChanged,
  snapshot,
  streamingEcho,
  userMessage,
  type HostTranscript,
} from "./held-records-host-fixture";
import { model, skeletonEntry } from "./transcript-list-rows-fixtures";

function messageIds(state: ChatSessionState): string[] {
  return state.messages.map((message) => message.messageId);
}

describe("transcript views: when the second stream opens", () => {
  it("has one stream until the other view is opened, then exactly one more", () => {
    const harness = createHarness("detailed", true);
    answer(streamAt(harness.session, 0), oneRow("mine", 1));
    expect(harness.session.opened).toHaveLength(1);
    expect(harness.beside.opened).toHaveLength(0);

    viewsOf(harness).open("focused");
    expect(harness.beside.opened).toHaveLength(1);
    viewsOf(harness).open("focused");
    expect(harness.beside.opened).toHaveLength(1);
    expect(harness.session.opened).toHaveLength(1);
    harness.handle.dispose();
  });

  it("opens none before the session's snapshot", () => {
    const harness = createHarness("detailed", true);
    connect(streamAt(harness.session, 0));
    viewsOf(harness).open("focused");
    expect(harness.beside.opened).toHaveLength(0);

    streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
      oneRow("mine", 1),
    );
    expect(harness.beside.opened).toHaveLength(1);
    harness.handle.dispose();
  });
});

describe("transcript views: one window for both", () => {
  it("has no views without the option", () => {
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore(storeOptions(session));
    answer(streamAt(session, 0), oneRow("mine", 1));
    expect(handle.transcripts).toBeUndefined();
    expect(session.opened).toHaveLength(1);
    handle.dispose();
  });

  it("serves both views from the session on a client that cannot ask for Focused", () => {
    const harness = createHarness("detailed", false);
    answer(streamAt(harness.session, 0), oneRow("mine", 1));
    const views = viewsOf(harness);
    views.open("focused");
    views.open("detailed");
    expect(views.storeOf("focused")).toBe(harness.handle.store);
    expect(views.storeOf("detailed")).toBe(harness.handle.store);
    expect(views.ready("focused")).toBe(true);
    expect(harness.beside.opened).toHaveLength(0);
    harness.handle.dispose();
  });

  it("stays on one stream when a session opened Focused is answered without it", () => {
    const harness = createHarness("focused", true);
    answer(streamAt(harness.session, 0), oneRow("mine", 1));
    const views = viewsOf(harness);
    views.open("focused");
    views.open("detailed");
    expect(views.storeOf("focused")).toBe(harness.handle.store);
    expect(views.storeOf("detailed")).toBe(harness.handle.store);
    expect(harness.beside.opened).toHaveLength(0);
    harness.handle.dispose();
  });

  it("closes a Focused stream the host answers without Focused, and draws from the session", async () => {
    const harness = createHarness("detailed", true);
    answer(streamAt(harness.session, 0), oneRow("mine", 1));
    const views = viewsOf(harness);
    views.open("focused");
    const beside = streamAt(harness.beside, 0);
    expect(beside.callbacks.readFocusedIndex?.()).toEqual({
      ruleVersion: BOTS_VIEW_RULE_VERSION,
    });
    expect(views.ready("focused")).toBe(false);

    answer(beside, oneRow("theirs", 1));
    await Promise.resolve();
    expect(beside.closed).toBe(true);

    expect(views.storeOf("focused")).toBe(harness.handle.store);
    expect(views.storeOf("detailed")).toBe(harness.handle.store);
    expect(views.ready("focused")).toBe(true);
    expect(harness.beside.opened).toHaveLength(1);
    harness.handle.dispose();
  });
});

describe("transcript views: the window beside the session's", () => {
  it("is empty before it is opened, then holds its own rows and leaves the session's alone", () => {
    const harness = createHarness("focused", true);
    answer(
      streamAt(harness.session, 0),
      focusedFrame(oneRow("focused-row", 1)),
    );
    const views = viewsOf(harness);
    const sessionWindow = harness.handle.store.getState().transcriptWindow;

    const unopened = views.storeOf("detailed").getState();
    expect(unopened.snapshotLoaded).toBe(false);
    expect(unopened.transcriptWindow.rowCount).toBe(0);
    expect(unopened.transcriptWindow.spans).toEqual([]);
    expect(unopened.messages).toEqual([]);
    expect(unopened.transcriptDerived).toBeNull();

    views.open("detailed");
    answer(streamAt(harness.beside, 0), oneRow("detailed-row", 1));

    const detailed = views.storeOf("detailed").getState();
    expect(detailed.snapshotLoaded).toBe(true);
    expect(messageIds(detailed)).toEqual(["detailed-row"]);
    expect(harness.handle.store.getState().transcriptWindow).toBe(
      sessionWindow,
    );
    expect(messageIds(harness.handle.store.getState())).toEqual([
      "focused-row",
    ]);
    harness.handle.dispose();
  });

  it("takes no queue, approval, notice or worktree from its own stream", () => {
    const harness = bothWindows("detailed");
    const composed = viewsOf(harness).storeOf("focused");
    expect(composed).not.toBe(harness.handle.store);
    let notified = 0;
    composed.subscribe(() => {
      notified += 1;
    });
    const before = harness.handle.store.getState();

    sendSessionFrames(streamAt(harness.beside, 0).callbacks);

    expect(notified).toBe(0);
    expect(harness.handle.store.getState()).toBe(before);

    sendSessionFrames(streamAt(harness.session, 0).callbacks);

    expect(notified).toBeGreaterThan(0);
    const state = composed.getState();
    expect(state.queue.status).toBe("paused");
    expect(state.pendingApprovals.map((each) => each.approvalId)).toEqual([
      "approval-1",
    ]);
    expect(state.errorNotices.map((each) => each.code)).toEqual([
      "REQUEST_SETTLED",
    ]);
    expect(state.missingWorktreePaths).toEqual(["/gone"]);
    harness.handle.dispose();
  });

  it("takes no run state from its own stream", () => {
    const harness = bothWindows("detailed");
    const composed = viewsOf(harness).storeOf("focused");
    const runState = {
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      runStatus: "running",
      activeTurn: null,
    } as const;

    streamAt(harness.beside, 0).callbacks.onTurnStateChanged(runState);
    expect(harness.handle.store.getState().runStatus).toBe("idle");
    expect(composed.getState().runStatus).toBe("idle");

    streamAt(harness.session, 0).callbacks.onTurnStateChanged(runState);
    expect(composed.getState().runStatus).toBe("running");
    harness.handle.dispose();
  });

  it.each(["detailed", "focused"] as const)(
    "never shows an accepted message as neither pending nor sent (session %s)",
    (opensIn) => {
      const harness = bothWindows(opensIn);
      const composed = viewsOf(harness).storeOf(other(opensIn));
      expect(composed).not.toBe(harness.handle.store);
      const content = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "go" }] },
        ],
      };
      harness.handle.store.getState().sendMessage({
        content: sendable(content),
        sender: { type: "user", userId: OWNER_ID },
        settings: {
          harnessId: "claude",
          model: "claude-sonnet",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
          ultracode: false,
        },
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content, browserAnnotations: [] },
      });
      const pending = composed.getState().pendingUserMessages;
      expect(pending).toHaveLength(1);
      const messageId = pending[0].messageId;
      const seen: boolean[] = [];
      composed.subscribe((state) => {
        seen.push(
          messageIds(state).includes(messageId) ||
            state.pendingUserMessages.some(
              (each) => each.messageId === messageId,
            ),
        );
      });

      const accepted = userMessage(messageId, 20);
      if (accepted.role !== "user") throw new Error("Expected a user message");
      streamAt(harness.session, 0).callbacks.onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        message: accepted,
      });

      expect(seen.length).toBeGreaterThan(0);
      expect(seen).not.toContain(false);
      expect(composed.getState().pendingUserMessages).toEqual([]);
      expect(messageIds(composed.getState())).toContain(messageId);
      harness.handle.dispose();
    },
  );
});

/** A queue, an approval, a notice and a worktree change, as one stream sends them. */
function sendSessionFrames(callbacks: ChatStreamCallbacks): void {
  const ids = {
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
  } as const;
  callbacks.onQueueChanged({
    ...ids,
    kind: "queueChanged",
    queue: { status: "paused", items: [] },
  });
  callbacks.onApprovalRequested({
    ...ids,
    kind: "approvalRequested",
    approval: {
      kind: "tool",
      approvalId: "approval-1",
      toolName: "edit",
      description: "Apply change",
      input: null,
      planId: null,
      actions: [],
      requestedAt: 2,
      reason: null,
      reviewing: null,
    },
  });
  callbacks.onErrorNotice({
    ...ids,
    kind: "errorNotice",
    notice: {
      code: "REQUEST_SETTLED",
      message: "That request has settled.",
      severity: "warning",
      clientActionId: null,
    },
  });
  callbacks.onWorktreeStateChanged({
    ...ids,
    kind: "worktreeStateChanged",
    worktreeBinding: null,
    missingWorktreePaths: ["/gone"],
  });
}

/** Opens a window on a host transcript whose early rows are not loaded. */
function answerWithHoles(
  stream: FakeStream,
  index: TranscriptIndex,
  host: HostTranscript,
): void {
  answer(stream, inIndex(index, hostSnapshot(host, 1)));
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: host.rows.length }),
  );
}

const POSITIONAL_ASKS: ReadonlyArray<
  readonly [string, (state: ChatSessionState) => void]
> = [
  ["a held ordinal", (state) => void state.holdTranscriptOrdinal(2)],
  [
    "a visible range",
    (state) =>
      state.reportVisibleTranscriptRange({ fromOrdinal: 2, toOrdinal: 5 }),
  ],
  ["a jump", (state) => state.holdJumpTranscriptOrdinal(2)],
];

describe.each(["detailed", "focused"] as const)(
  "transcript views: positions on the %s view",
  (view) => {
    it.each(POSITIONAL_ASKS)(
      "asks %s of that view's stream only",
      (_name, ask) => {
        const host = hostTranscript("none", OVER_ONE_FRAME);
        const harness = createHarness("detailed", true);
        answerWithHoles(streamAt(harness.session, 0), "detailed", host);
        viewsOf(harness).open("focused");
        answerWithHoles(streamAt(harness.beside, 0), "focused", host);
        const own =
          view === "detailed"
            ? streamAt(harness.session, 0)
            : streamAt(harness.beside, 0);
        const others =
          view === "detailed"
            ? streamAt(harness.beside, 0)
            : streamAt(harness.session, 0);
        const ownBefore = own.ranges.length;
        const othersBefore = others.ranges.length;

        ask(viewsOf(harness).storeOf(view).getState());

        expect(own.ranges.length).toBeGreaterThan(ownBefore);
        expect(others.ranges).toHaveLength(othersBefore);
        harness.handle.dispose();
      },
    );
  },
);

const QUESTION_ID = "question-1";
const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };

/** A chat of one row whose question is still open. */
function askingRow(messageId: string): SnapshotFrame {
  const frame = oneRow(messageId, 1);
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      pendingInterviews: [{ blockId: QUESTION_ID, requestedAt: 2 }],
    },
  };
}

/** What a stream says once the question is no longer open. */
const QUESTION_ENDS: ReadonlyArray<
  readonly [string, (callbacks: ChatStreamCallbacks) => void]
> = [
  [
    "a snapshot without it",
    (callbacks) => callbacks.onWindowedSnapshot(oneRow("later", 2)),
  ],
  [
    "its answer",
    (callbacks) =>
      callbacks.onInterviewAnswered({
        kind: "interviewAnswered",
        hasBinaryPayload: false,
        ...CHAT_ADDRESS,
        blockId: QUESTION_ID,
        answers: [],
        resolvedAt: 4,
        settlementId: null,
        settlementSource: null,
        delivery: null,
      }),
  ],
  [
    "its error",
    (callbacks) =>
      callbacks.onInterviewErrored({
        kind: "interviewErrored",
        hasBinaryPayload: false,
        ...CHAT_ADDRESS,
        blockId: QUESTION_ID,
        reason: "Skipped by user",
        resolvedAt: 4,
        settlementId: null,
        settlementSource: null,
        outcome: "skipped",
        draftAnswers: [],
        delivery: null,
      }),
  ],
];

describe("transcript views: the answers a person is drafting", () => {
  const drafted = () => readInterviewDraftSnapshot(CHAT_ADDRESS, QUESTION_ID);
  /** How often the question's drafts were called gone, wherever they are saved. */
  let calledGone = 0;

  beforeEach(() => {
    calledGone = 0;
    setDraftTargetsGoneListener(({ includes }) => {
      if (includes({ ...CHAT_ADDRESS, blockId: QUESTION_ID }, null)) {
        calledGone += 1;
      }
    });
    useInterviewDraftStore.getState().saveDraft(CHAT_ADDRESS, QUESTION_ID, {
      pageIndex: 0,
      answers: [{ selected: [], otherText: "typed", otherSelected: true }],
    });
  });

  afterEach(() => {
    setDraftTargetsGoneListener(null);
    useInterviewDraftStore.setState({ draftsByAddress: {} });
  });

  it.each(QUESTION_ENDS)(
    "stay through %s on the second stream, and end with the session's",
    (_name, end) => {
      const harness = createHarness("detailed", true);
      answer(streamAt(harness.session, 0), askingRow("mine"));
      viewsOf(harness).open("focused");
      answer(
        streamAt(harness.beside, 0),
        inIndex("focused", askingRow("theirs")),
      );

      end(streamAt(harness.beside, 0).callbacks);
      expect(drafted()?.answers[0].otherText).toBe("typed");
      expect(calledGone).toBe(0);

      end(streamAt(harness.session, 0).callbacks);
      expect(drafted()).toBeNull();
      expect(calledGone).toBe(1);
      harness.handle.dispose();
    },
  );

  it.each(QUESTION_ENDS)("end with %s while signed out", (_name, end) => {
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore({
      ...storeOptions(session),
      userId: null,
    });
    answer(streamAt(session, 0), askingRow("mine"));

    end(streamAt(session, 0).callbacks);
    expect(drafted()).toBeNull();
    handle.dispose();
  });
});

describe("transcript views: the index a stream asks for", () => {
  const focusedAsk = { ruleVersion: BOTS_VIEW_RULE_VERSION };

  it.each([
    ["focused", "focused", focusedAsk, focusedAsk],
    ["focused", "detailed", focusedAsk, null],
    ["detailed", "detailed", null, null],
    ["detailed", "focused", null, focusedAsk],
  ] as const)(
    "opening %s and answered %s asks for the opening index, then the one held",
    (opensIn, answered, opening, held) => {
      const harness = createHarness(opensIn, true);
      const stream = streamAt(harness.session, 0);
      expect(stream.callbacks.readFocusedIndex?.()).toEqual(opening);
      answer(stream, inIndex(answered, oneRow("mine", 1)));
      expect(stream.callbacks.readFocusedIndex?.()).toEqual(held);
      harness.handle.dispose();
    },
  );
});

describe("transcript views: a snapshot of the other index", () => {
  it.each([
    ["focused", "lower", 2],
    ["focused", "equal", 5],
    ["detailed", "lower", 2],
    ["detailed", "equal", 5],
  ] as const)(
    "seats it over a %s window when its epoch is %s",
    (held, _relation, epoch) => {
      const harness = createHarness(held, true);
      const stream = streamAt(harness.session, 0);
      const old = snapshot({
        rowCount: 3,
        tailFromOrdinal: 2,
        tailMessages: [userMessage("old-row", 1)],
      });
      answer(
        stream,
        inIndex(held, {
          ...old,
          snapshot: { ...old.snapshot, transcriptEpoch: 5 },
        }),
      );

      stream.callbacks.onWindowedSnapshot(
        inIndex(other(held), oneRow("new-row", epoch)),
      );

      const window = harness.handle.store.getState().transcriptWindow;
      expect(window.focused !== null).toBe(other(held) === "focused");
      expect(window.epoch).toBe(epoch);
      expect(window.rowCount).toBe(1);
      expect(window.spans.flatMap((span) => span.messageIds)).toEqual([
        "new-row",
      ]);
      harness.handle.dispose();
    },
  );

  it.each([
    ["lower", 2],
    ["equal", 5],
  ] as const)(
    "names no record held from before in the next loadRange (%s epoch)",
    (_relation, epoch) => {
      const host = hostTranscript("none", OVER_ONE_FRAME);
      const session = fakeStreams(true, CHAT_SUBSCRIBE_HELD_RECORDS_MINOR);
      const handle = createChatSessionStore({
        ...storeOptions(session),
        transcriptViews: {
          opensIn: "focused",
          streamClientFactory: fakeStreams(true, null).factory,
        },
      });
      const stream = streamAt(session, 0);
      const skeletonAt = (at: number) =>
        hostSkeleton(host, at, {
          fromOrdinal: 0,
          toOrdinal: host.rows.length,
        });
      answer(stream, focusedFrame(hostSnapshot(host, 5)));
      stream.callbacks.onSkeletonChunk(skeletonAt(5));
      handle.store.getState().holdTranscriptOrdinal(2);
      const first = stream.ranges.at(-1);
      if (first === undefined) throw new Error("Expected a range request");
      stream.callbacks.onRange(hostHeldAnswer(host, first));
      const asked = stream.ranges.length;

      stream.callbacks.onWindowedSnapshot(hostSnapshot(host, epoch));
      stream.callbacks.onSkeletonChunk(skeletonAt(epoch));

      const later = stream.ranges.slice(asked);
      expect(later.length).toBeGreaterThan(0);
      expect(later.flatMap((request) => request.held ?? [])).toEqual([]);
      handle.dispose();
    },
  );
});

describe("transcript views: a Focused window answered without Focused mid-session", () => {
  it("draws both views on, keeping the window already open for Detailed, when it is the session's", async () => {
    const harness = bothWindows("focused");
    const views = viewsOf(harness);
    const detailed = views.storeOf("detailed");
    expect(detailed).not.toBe(harness.handle.store);

    streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
      oneRow("converted", 1),
    );
    await Promise.resolve();

    expect(views.storeOf("detailed")).toBe(detailed);
    expect(views.ready("detailed")).toBe(true);
    expect(views.ready("focused")).toBe(true);
    expect(messageIds(views.storeOf("focused").getState())).toContain(
      "converted",
    );
    expect(messageIds(detailed.getState())).toEqual(["theirs"]);
    expect(streamAt(harness.beside, 0).closed).toBe(false);
    harness.handle.dispose();
  });

  it("goes on serving Focused from the second window", async () => {
    const harness = bothWindows("detailed");
    const views = viewsOf(harness);
    const focused = views.storeOf("focused");
    expect(focused).not.toBe(harness.handle.store);
    const beside = streamAt(harness.beside, 0);

    beside.callbacks.onWindowedSnapshot(oneRow("converted", 1));
    await Promise.resolve();

    expect(views.storeOf("focused")).toBe(focused);
    expect(views.ready("focused")).toBe(true);
    expect(messageIds(focused.getState())).toContain("converted");
    expect(beside.closed).toBe(false);
    harness.handle.dispose();
  });
});

const EVERY_ROW = ["r0", "r1", "r2", "r3", "r4", "r5"];
/** The rows the Focused index lists: `r3` is at another ordinal in it. */
const FOCUSED_ROWS = ["r1", "r3", "r5"];

function rowsOf(index: TranscriptIndex): readonly string[] {
  return index === "focused" ? FOCUSED_ROWS : EVERY_ROW;
}

/** A snapshot of `index` whose tail holds its rows from `tailFrom` on. */
function listing(index: TranscriptIndex, tailFrom: number): SnapshotFrame {
  const rows = rowsOf(index);
  const tail = rows.slice(tailFrom);
  const base = snapshot({
    rowCount: rows.length,
    tailFromOrdinal: tailFrom,
    tailMessages: tail.map((id) => userMessage(id, Number(id.slice(1)) + 1)),
  });
  return inIndex(index, {
    ...base,
    snapshot: {
      ...base.snapshot,
      tail: { ...base.snapshot.tail, rowIds: [...tail] },
    },
  });
}

function skeletonOf(
  index: TranscriptIndex,
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch: 1,
      fromOrdinal: 0,
      entries: rowsOf(index).map((id) => skeletonEntry(id)),
      isFinal: true,
    },
  };
}

/** The item the transcript list keys by `rowId`, over what the window holds. */
function listedRow(state: ChatSessionState, rowId: string) {
  return transcriptListRows({
    window: state.transcriptWindow,
    rendered: [...state.transcriptWindow.records.messages.keys()].map((id) =>
      model(id),
    ),
    splitLongTurns: false,
    oldHistory: null,
  }).find((row) => row.key === rowId);
}

/** A window of `from` read at `r3`, about to lose or gain the Focused index. */
function readingWindow(from: TranscriptIndex) {
  const harness = createHarness(from, true);
  const stream = streamAt(harness.session, 0);
  answer(stream, listing(from, 0));
  stream.callbacks.onSkeletonChunk(skeletonOf(from));
  return {
    harness,
    stream,
    now: () => harness.handle.store.getState(),
  };
}

describe("transcript views: the index changing under a reader", () => {
  it("keeps the read row drawn when the window goes over to the full index", () => {
    const { harness, stream, now } = readingWindow("focused");
    expect(listedRow(now(), "r3")).toMatchObject({
      kind: "hydrated",
      ordinal: 1,
    });

    stream.callbacks.onWindowedSnapshot(listing("detailed", 5));
    expect(listedRow(now(), "r3")).toMatchObject({ kind: "hydrated" });

    stream.callbacks.onSkeletonChunk(skeletonOf("detailed"));
    expect(listedRow(now(), "r3")).toMatchObject({
      kind: "hydrated",
      ordinal: 3,
    });
    harness.handle.dispose();
  });

  it("has the read row back once the Focused index of a full window has arrived", () => {
    const { harness, stream, now } = readingWindow("detailed");
    expect(listedRow(now(), "r3")).toMatchObject({
      kind: "hydrated",
      ordinal: 3,
    });

    stream.callbacks.onWindowedSnapshot(listing("focused", 2));
    stream.callbacks.onSkeletonChunk(skeletonOf("focused"));

    expect(listedRow(now(), "r3")).toMatchObject({
      kind: "hydrated",
      ordinal: 1,
    });
    harness.handle.dispose();
  });
});

describe("transcript views: derived facts on an index change", () => {
  it("takes them with an accepted change, keeps them without, and ignores a refused one", () => {
    const host = hostTranscript("none", 16);
    const harness = createHarness("focused", true);
    const stream = streamAt(harness.session, 0);
    answerWithHoles(stream, "focused", host);
    const derivedNow = () => harness.handle.store.getState().transcriptDerived;
    const opening = derivedNow();
    if (opening === null) throw new Error("Expected the snapshot's facts");
    const moved = { ...opening, latestForkableAssistantMessageId: "moved" };
    const late = { ...opening, latestForkableAssistantMessageId: "late" };
    const change = (indexRevision: number) =>
      streamingEcho(host, { indexRevision, rowCount: host.rows.length });

    stream.callbacks.onIndexChanged({ ...change(1), derived: moved });
    expect(derivedNow()).toEqual(moved);

    stream.callbacks.onIndexChanged(change(2));
    expect(derivedNow()).toEqual(moved);

    // A frame the window has already passed.
    stream.callbacks.onIndexChanged({
      ...indexChanged({
        epoch: 1,
        rowCount: host.rows.length,
        indexRevision: 1,
        changes: [],
      }),
      derived: late,
    });
    expect(derivedNow()).toEqual(moved);
    harness.handle.dispose();
  });
});

describe("transcript views: the life of the second stream", () => {
  it("closes both streams with the session", () => {
    const harness = bothWindows("detailed");
    const session = streamAt(harness.session, 0);
    const beside = streamAt(harness.beside, 0);
    harness.handle.dispose();
    expect(session.closed).toBe(true);
    expect(beside.closed).toBe(true);
  });

  it("closes the second stream when the first closes for good, and opens one again with it", async () => {
    const harness = bothWindows("detailed");
    const session = streamAt(harness.session, 0);
    const beside = streamAt(harness.beside, 0);
    const views = viewsOf(harness);

    closeForGood(session);

    expect(beside.closed).toBe(true);
    expect(messageIds(views.storeOf("focused").getState())).toEqual(["theirs"]);
    expect(harness.beside.opened).toHaveLength(1);

    session.callbacks.onConnectionStatus("open", null, null, null);
    await Promise.resolve();
    expect(harness.beside.opened).toHaveLength(2);
    harness.handle.dispose();
  });

  it.each([
    ["reconnecting", 2],
    ["open", 1],
  ] as const)(
    "has %s second stream when the session comes back, leaving %i opened",
    (status, streams) => {
      const harness = bothWindows("detailed");
      const session = streamAt(harness.session, 0);
      streamAt(harness.beside, 0).callbacks.onConnectionStatus(
        status,
        null,
        null,
        null,
      );

      session.callbacks.onConnectionStatus("reconnecting", null, null, null);
      session.callbacks.onConnectionStatus("open", null, null, null);

      expect(harness.beside.opened).toHaveLength(streams);
      expect(
        messageIds(viewsOf(harness).storeOf("focused").getState()),
      ).toEqual(["theirs"]);
      harness.handle.dispose();
    },
  );

  it("opens a second stream that closed for good again once by itself, then when asked", async () => {
    const harness = bothWindows("detailed");
    const views = viewsOf(harness);
    views.open("focused");
    expect(harness.beside.opened).toHaveLength(1);

    closeForGood(streamAt(harness.beside, 0));
    await Promise.resolve();
    expect(harness.beside.opened).toHaveLength(2);
    expect(messageIds(views.storeOf("focused").getState())).toEqual(["theirs"]);

    connect(streamAt(harness.beside, 1));
    closeForGood(streamAt(harness.beside, 1));
    // A restart is one microtask queued by the close, so it has run by now.
    await Promise.resolve();
    expect(harness.beside.opened).toHaveLength(2);

    views.open("focused");
    expect(harness.beside.opened).toHaveLength(3);
    expect(messageIds(views.storeOf("focused").getState())).toEqual(["theirs"]);
    expect(harness.session.opened).toHaveLength(1);
    harness.handle.dispose();
  });
});

describe("transcript views: a stream opened behind", () => {
  function behindAFocusedChat() {
    const harness = createHarness("focused", true);
    answer(streamAt(harness.session, 0), focusedFrame(oneRow("mine", 1)));
    return harness;
  }

  /** Detailed opened behind, its newest row loaded. */
  function loadedBehind() {
    const harness = behindAFocusedChat();
    const views = viewsOf(harness);
    const end = views.openBehind("detailed");
    answer(streamAt(harness.beside, 0), oneRow("theirs", 1));
    return { harness, views, end };
  }

  /** The snapshot a reopened Detailed stream sends: one row has come since. */
  function caughtUp(): SnapshotFrame {
    return snapshot({
      rowCount: 2,
      tailFromOrdinal: 0,
      tailMessages: [userMessage("theirs", 1), userMessage("later", 2)],
    });
  }

  it("ends the stream it opened, and only that one", () => {
    const harness = behindAFocusedChat();
    const end = viewsOf(harness).openBehind("detailed");
    expect(harness.beside.opened).toHaveLength(1);
    expect(streamAt(harness.beside, 0).closed).toBe(false);

    end();
    expect(streamAt(harness.beside, 0).closed).toBe(true);
    expect(streamAt(harness.session, 0).closed).toBe(false);
    harness.handle.dispose();
  });

  it("stays ended when the session's connection goes and comes back", async () => {
    const { harness, end } = loadedBehind();
    end();
    const session = streamAt(harness.session, 0);
    session.callbacks.onConnectionStatus("reconnecting", null, null, null);
    session.callbacks.onConnectionStatus("open", null, null, null);
    session.callbacks.onWindowedSnapshot(focusedFrame(oneRow("mine", 2)));
    // A restart would be a microtask queued by the close.
    await Promise.resolve();
    expect(harness.beside.opened).toHaveLength(1);
    harness.handle.dispose();
  });

  it.each(["open", "openBehind"] as const)(
    "opens a new stream for a later %s",
    (ask) => {
      const { harness, views, end } = loadedBehind();
      end();
      views[ask]("detailed");
      expect(harness.beside.opened).toHaveLength(2);
      expect(streamAt(harness.beside, 1).closed).toBe(false);
      harness.handle.dispose();
    },
  );

  it("does not end a stream the person has since asked for", () => {
    const { harness, views, end } = loadedBehind();
    views.open("detailed");
    end();
    expect(streamAt(harness.beside, 0).closed).toBe(false);
    expect(views.ready("detailed")).toBe(true);
    harness.handle.dispose();
  });

  it("opens no stream when ended before the session has loaded", () => {
    const harness = createHarness("focused", true);
    const session = streamAt(harness.session, 0);
    connect(session);
    viewsOf(harness).openBehind("detailed")();
    session.callbacks.onWindowedSnapshot(focusedFrame(oneRow("mine", 1)));
    expect(harness.beside.opened).toHaveLength(0);
    harness.handle.dispose();
  });

  it("is not ready again until the reopened stream has sent a snapshot", () => {
    const { harness, views, end } = loadedBehind();
    expect(views.ready("detailed")).toBe(true);

    end();
    expect(views.ready("detailed")).toBe(false);
    views.open("detailed");
    expect(views.ready("detailed")).toBe(false);
    connect(streamAt(harness.beside, 1));
    expect(views.ready("detailed")).toBe(false);

    streamAt(harness.beside, 1).callbacks.onWindowedSnapshot(caughtUp());
    expect(views.ready("detailed")).toBe(true);
    expect(messageIds(views.storeOf("detailed").getState())).toContain("later");
    harness.handle.dispose();
  });

  it("has a message accepted while ended exactly once after the snapshot", () => {
    const { harness, views, end } = loadedBehind();
    end();
    const accepted = userMessage("later", 2);
    if (accepted.role !== "user") throw new Error("Expected a user message");
    streamAt(harness.session, 0).callbacks.onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      message: accepted,
    });
    expect(messageIds(views.storeOf("detailed").getState())).not.toContain(
      "later",
    );

    views.open("detailed");
    answer(streamAt(harness.beside, 1), caughtUp());
    expect(
      messageIds(views.storeOf("detailed").getState()).filter(
        (id) => id === "later",
      ),
    ).toEqual(["later"]);
    harness.handle.dispose();
  });
});

const DETAILED_HOLDS: ReadonlyArray<
  readonly [string, (views: ChatTranscriptViews) => () => void]
> = [
  ["a held row", (views) => holdDetailedRow(views, "theirs")],
  [
    "an open edit",
    (views) => loadDetailedFromMessage(views, "theirs", () => undefined),
  ],
];

describe.each(DETAILED_HOLDS)(
  "transcript views: the Detailed stream under %s",
  (_name, hold) => {
    function focusedChat() {
      const harness = createHarness("focused", true);
      answer(streamAt(harness.session, 0), focusedFrame(oneRow("mine", 1)));
      onTestFinished(() => harness.handle.dispose());
      const views = viewsOf(harness);
      views.open("focused");
      return { harness, views };
    }

    function loadedBehind() {
      const { harness, views } = focusedChat();
      const giveWay = views.openBehind("detailed");
      const beside = streamAt(harness.beside, 0);
      answer(beside, oneRow("theirs", 1));
      return { harness, views, giveWay, beside };
    }

    /** Lets the last release take effect. */
    const settled = (): Promise<void> => Promise.resolve();

    it("ends with the last hold where nobody else opened it", async () => {
      const { harness, views } = focusedChat();
      const release = hold(views);
      const releaseOther = hold(views);
      const beside = streamAt(harness.beside, 0);
      answer(beside, oneRow("theirs", 1));

      release();
      await settled();
      expect(beside.closed).toBe(false);

      releaseOther();
      await settled();
      expect(beside.closed).toBe(true);
      expect(views.behind("detailed")).toBe(true);
    });

    it("is never opened by a hold that ended before the session loaded", async () => {
      const harness = createHarness("focused", true);
      onTestFinished(() => harness.handle.dispose());
      const session = streamAt(harness.session, 0);
      connect(session);
      hold(viewsOf(harness))();
      await settled();

      session.callbacks.onWindowedSnapshot(focusedFrame(oneRow("mine", 1)));
      expect(harness.beside.opened).toHaveLength(0);
    });

    it("outlives a give-way, and ends with the hold", async () => {
      const { views, giveWay, beside } = loadedBehind();
      const release = hold(views);

      giveWay();
      expect(beside.closed).toBe(false);
      expect(views.ready("detailed")).toBe(true);

      release();
      await settled();
      expect(beside.closed).toBe(true);
    });

    it("goes on for the load behind it, which can still end it", async () => {
      const { views, giveWay, beside } = loadedBehind();
      hold(views)();
      await settled();
      expect(beside.closed).toBe(false);

      giveWay();
      expect(beside.closed).toBe(true);
    });

    it("rests once the hold has ended, whenever the load completed", async () => {
      const { views, beside } = loadedBehind();
      const release = hold(views);
      views.rest("detailed");
      expect(views.resting("detailed")).toBe(false);
      release();
      await settled();
      expect(views.resting("detailed")).toBe(true);

      const releaseAgain = hold(views);
      expect(views.resting("detailed")).toBe(false);
      releaseAgain();
      await settled();
      expect(views.resting("detailed")).toBe(true);
      expect(beside.closed).toBe(false);
    });

    it("stays with the person who is in Detailed", async () => {
      const { views, giveWay, beside } = loadedBehind();
      views.open("detailed");
      hold(views)();
      await settled();
      giveWay();
      views.rest("detailed");

      expect(beside.closed).toBe(false);
      expect(views.resting("detailed")).toBe(false);
    });

    it("goes on after a person who went back to Focused", async () => {
      const { harness, views } = focusedChat();
      views.open("detailed");
      const beside = streamAt(harness.beside, 0);
      answer(beside, oneRow("theirs", 1));
      views.open("focused");

      hold(views)();
      await settled();
      expect(beside.closed).toBe(false);
    });

    it("goes over to a person who opens Detailed as the hold ends", async () => {
      const { harness, views, giveWay } = loadedBehind();
      const release = hold(views);
      giveWay();

      release();
      views.open("detailed");
      await settled();

      expect(harness.beside.opened).toHaveLength(1);
      expect(streamAt(harness.beside, 0).closed).toBe(false);
      expect(views.ready("detailed")).toBe(true);
    });
  },
);

function closeForGood(stream: FakeStream): void {
  stream.callbacks.onConnectionStatus(
    "closed",
    {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: "CONNECTION_LOST",
        reason: "Connection lost",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    },
    null,
    null,
  );
}

describe("transcript views: text streaming into a change of index", () => {
  it("keeps a block delta still waiting when the other index's snapshot arrives", () => {
    const host = hostTranscript("none", 16);
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore({
      ...storeOptions(session),
      // Deltas wait: nothing flushes until the store asks for it itself.
      streamFlushCoordinator: {
        register: () => ({
          requestFlush: () => undefined,
          setVisible: () => undefined,
          unregister: () => undefined,
        }),
      },
    });
    const stream = streamAt(session, 0);
    const opening = hostSnapshot(host, 1);
    answer(stream, {
      ...opening,
      snapshot: { ...opening.snapshot, indexRevision: 5 },
    });
    const liveText = () =>
      JSON.stringify(
        handle.store
          .getState()
          .transcriptWindow.records.messages.get("new-turn")?.record,
      );
    stream.callbacks.onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: {
        type: "text.delta",
        blockId: "live",
        timestamp: 52,
        delta: " and more",
      },
    });
    expect(liveText()).not.toContain("and more");

    stream.callbacks.onWindowedSnapshot(
      focusedFrame({
        ...opening,
        snapshot: {
          ...opening.snapshot,
          indexRevision: 1,
          tail: {
            fromOrdinal: opening.snapshot.rowCount,
            rowIds: [],
            messages: [],
            events: [],
          },
        },
      }),
    );

    expect(liveText()).toContain("streaming and more");
    handle.dispose();
  });
});

describe("transcript views: a view that rests", () => {
  const before = chatOf(40, () => false);
  const grown = chatOf(41, () => false);

  /** The chat on screen in Focused, with Detailed loaded behind it. */
  function loadedBehind(): Harness {
    const harness = createHarness("focused", true);
    deliver(streamAt(harness.session, 0), "focused", before, 30);
    viewsOf(harness).openBehind("detailed");
    deliver(streamAt(harness.beside, 0), "detailed", before, 30);
    expect(viewsOf(harness).ready("detailed")).toBe(true);
    return harness;
  }

  /**
   * One more row reaches `stream`: the snapshot that counts it, with its body
   * from `tailFromOrdinal` on, then the index frame that names it.
   */
  async function grow(
    stream: FakeStream,
    index: TranscriptIndex,
    tailFromOrdinal: number,
  ): Promise<void> {
    // A revision, as a snapshot without one announces a rebuilt index.
    const frame = snapshotOf(grown, tailFromOrdinal);
    stream.callbacks.onWindowedSnapshot(
      inIndex(index, {
        ...frame,
        snapshot: { ...frame.snapshot, indexRevision: 0 },
      }),
    );
    stream.callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 41,
        indexRevision: 1,
        changes: [{ type: "appended", entries: [grown.entries[40]] }],
      }),
    );
    // A stream is ended after the frame that asked for it has been folded.
    await Promise.resolve();
  }

  it("ends its stream, and asks for nothing, when a new row comes without its body", async () => {
    const harness = loadedBehind();
    const views = viewsOf(harness);
    const beside = streamAt(harness.beside, 0);

    views.rest("detailed");
    await grow(beside, "detailed", 41);

    expect(beside.ranges).toEqual([]);
    expect(beside.closed).toBe(true);
    expect(views.behind("detailed")).toBe(true);
    expect(views.ready("detailed")).toBe(false);
    expect(views.resting("detailed")).toBe(true);
    harness.handle.dispose();
  });

  it("follows the chat while a new row comes with its body", async () => {
    const harness = loadedBehind();
    const views = viewsOf(harness);
    const beside = streamAt(harness.beside, 0);

    views.rest("detailed");
    await grow(beside, "detailed", 40);

    expect(beside.ranges).toEqual([]);
    expect(beside.closed).toBe(false);
    expect(views.ready("detailed")).toBe(true);
    expect(messageIds(views.storeOf("detailed").getState())).toContain("u-40");
    harness.handle.dispose();
  });

  it("opens its stream again when asked for, and asks for the missing row once", async () => {
    const harness = loadedBehind();
    const views = viewsOf(harness);
    views.rest("detailed");
    await grow(streamAt(harness.beside, 0), "detailed", 41);

    views.open("detailed");

    expect(harness.beside.opened).toHaveLength(2);
    expect(views.resting("detailed")).toBe(false);
    const fresh = streamAt(harness.beside, 1);
    answer(fresh, snapshotOf(grown, 41));
    fresh.callbacks.onSkeletonChunk(
      hostSkeleton(grown, 1, { fromOrdinal: 0, toOrdinal: 41 }),
    );
    expect(fresh.ranges).toEqual([
      expect.objectContaining({ fromOrdinal: 40, toOrdinal: 40 }),
    ]);
    harness.handle.dispose();
  });

  it.each([
    ["ended before", true],
    ["still open", false],
  ])(
    "ends its stream when a hold of a resting view leaves it without its newest row (%s)",
    async (_name, endedBefore) => {
      const harness = loadedBehind();
      const views = viewsOf(harness);
      views.rest("detailed");
      const bodiless = (): Promise<void> =>
        grow(streamAt(harness.beside, 0), "detailed", 41);

      if (endedBefore) await bodiless();
      const release = views.openHeld("detailed");
      if (!endedBefore) await bodiless();
      const held = streamAt(harness.beside, endedBefore ? 1 : 0);
      expect(held.closed).toBe(false);
      release();
      await Promise.resolve();

      expect(held.closed).toBe(true);
      expect(views.behind("detailed")).toBe(true);
      expect(views.resting("detailed")).toBe(true);
      harness.handle.dispose();
    },
  );

  it("does not rest the session's own window", async () => {
    const harness = loadedBehind();
    const views = viewsOf(harness);
    const own = streamAt(harness.session, 0);

    views.rest("focused");
    await grow(own, "focused", 41);

    expect(views.resting("focused")).toBe(false);
    expect(own.ranges).toEqual([
      expect.objectContaining({ fromOrdinal: 40, toOrdinal: 40 }),
    ]);
    expect(own.closed).toBe(false);
    harness.handle.dispose();
  });

  it("does not rest the view the person last opened", async () => {
    const harness = loadedBehind();
    const views = viewsOf(harness);
    const beside = streamAt(harness.beside, 0);
    views.open("detailed");

    views.rest("detailed");
    await grow(beside, "detailed", 41);

    expect(views.resting("detailed")).toBe(false);
    expect(beside.ranges).toEqual([
      expect.objectContaining({ fromOrdinal: 40, toOrdinal: 40 }),
    ]);
    expect(beside.closed).toBe(false);
    harness.handle.dispose();
  });
});
