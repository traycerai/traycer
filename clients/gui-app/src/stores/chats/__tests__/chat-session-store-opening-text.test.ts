/**
 * A chat's text ahead of its first snapshot, while the host still asks the
 * cloud whether the reader may open the chat. It says nothing of the queue, the
 * questions or the run, so nothing of the reader's may be read against it.
 *
 * Real: the chat store and the interview draft store. Faked: the chat stream.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { transcriptIndexOf } from "@/stores/chats/transcript-window";
import {
  answer,
  connect,
  createHarness,
  focusedFrame,
  streamAt,
  viewsOf,
  type FakeStream,
  type Harness,
  type SnapshotFrame,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  EPIC_ID,
  snapshot,
  userMessage,
} from "./held-records-host-fixture";
import { emitOpeningState, emitOpeningText } from "./opening-text-frames";
import {
  indexOf,
  rangeOf,
  rowSkeletonOf,
  type PagedChat,
} from "./paged-chat-frames";

const HISTORY = {
  value: { version: 1, state: "unfolded" },
  revision: 3,
} as const;

/** The chat as it opens: forty rows, the newest two with their text. */
function firstSnapshot(
  patch: Partial<SnapshotFrame["snapshot"]>,
): SnapshotFrame {
  const base = snapshot({
    rowCount: 40,
    tailFromOrdinal: 38,
    tailMessages: [
      userMessage("message-38", 38),
      userMessage("message-39", 39),
    ],
  });
  return {
    ...base,
    snapshot: { ...base.snapshot, history: HISTORY, ...patch },
  };
}

/** The task's chats that come with it. The session holds them as they are. */
const OWN_ROW = {
  chatId: CHAT_ID,
  ownerUserId: "viewer",
  originHostId: "host",
  title: "A bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  parentKind: "none" as const,
  chatKind: "bot" as const,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  runSettingsSummary: null,
  revision: 1,
  visibility: "private" as const,
  origin: "own" as const,
  head: null,
  docResident: false,
  evicted: false,
  pendingMove: false,
  publicId: null,
  ownerEpoch: 0,
};
const TASK_CHATS = [
  OWN_ROW,
  { ...OWN_ROW, chatId: "another", title: "Another bot" },
];

let harness: Harness;
let stream: FakeStream;
const session = (): ChatSessionState => harness.handle.store.getState();

const TEXT = ["message-38", "message-39"];
function openingText(): readonly string[] | null {
  return session().openingTranscript?.messages.map((m) => m.messageId) ?? null;
}

const HALF_TYPED = [
  { selected: ["Alpha"], otherText: "half a sen", otherSelected: true },
];

function halfAnswer(blockId: string): void {
  useInterviewDraftStore
    .getState()
    .saveDraft({ epicId: EPIC_ID, chatId: CHAT_ID }, blockId, {
      pageIndex: 0,
      answers: HALF_TYPED,
    });
}

function answerTo(blockId: string) {
  return selectInterviewDraft(
    useInterviewDraftStore.getState().draftsByAddress,
    { epicId: EPIC_ID, chatId: CHAT_ID },
    blockId,
  )?.answers;
}

/** The host closes the stream for good, with `code`. */
function refuse(code: string): void {
  stream.callbacks.onConnectionStatus(
    "closed",
    {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code,
        reason: "removed",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    },
    null,
    null,
  );
}

/** The connection drops and is dialed again; `held` keeps what it brought. */
function drop(continuity: "held" | null): void {
  stream.callbacks.onConnectionStatus("reconnecting", null, null, continuity);
}

beforeEach(() => {
  installFreshIndexedDb();
  window.localStorage.clear();
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  harness = createHarness("detailed", true);
  stream = streamAt(harness.session, 0);
  connect(stream);
});

afterEach(() => {
  harness.handle.dispose();
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  vi.useRealTimers();
});

describe("a chat's text ahead of its first snapshot", () => {
  it("leaves a half-typed answer to an open question as it is, also after the yes", () => {
    halfAnswer("question-1");
    const asked = firstSnapshot({
      pendingInterviews: [{ blockId: "question-1", requestedAt: 2 }],
    });

    emitOpeningText(stream.callbacks, asked, TASK_CHATS);
    expect(openingText()).toEqual(TEXT);
    expect(answerTo("question-1")).toEqual(HALF_TYPED);

    stream.callbacks.onWindowedSnapshot(asked);
    expect(session().snapshotLoaded).toBe(true);
    expect(answerTo("question-1")).toEqual(HALF_TYPED);
  });

  it("goes when the chat is refused, and leaves that answer as it is", () => {
    halfAnswer("question-1");
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);

    refuse("FORBIDDEN");

    expect(session().fatalClose?.code).toBe("FORBIDDEN");
    expect(openingText()).toBeNull();
    expect(answerTo("question-1")).toEqual(HALF_TYPED);
  });

  it("changes nothing of the session but the text itself and the chat's history", () => {
    const before = session();

    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);

    const after = session();
    expect(after).toMatchObject({ history: HISTORY, snapshotLoaded: false });
    expect(after).toEqual({
      ...before,
      history: HISTORY,
      openingTranscript: after.openingTranscript,
      openingTaskChats: { rows: TASK_CHATS, word: "open" },
    });
  });

  it("gives way to the first snapshot, and none is taken after it", () => {
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);

    stream.callbacks.onWindowedSnapshot(firstSnapshot({}));
    expect(openingText()).toBeNull();

    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
    expect(openingText()).toBeNull();
  });

  it("goes with the connection that brought it", () => {
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);

    drop("held");
    expect(openingText()).toEqual(TEXT);

    drop(null);
    expect(openingText()).toBeNull();
  });

  it("is not taken from a stream that a retry has replaced", () => {
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);

    harness.handle.store.getState().retry();
    expect(openingText()).toBeNull();
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
    expect(openingText()).toBeNull();

    emitOpeningText(
      streamAt(harness.session, 1).callbacks,
      firstSnapshot({}),
      TASK_CHATS,
    );
    expect(openingText()).toEqual(TEXT);
  });

  it("is in the index the host sends it in", () => {
    emitOpeningText(
      stream.callbacks,
      focusedFrame(firstSnapshot({})),
      TASK_CHATS,
    );

    const text = session().openingTranscript;
    expect(text && transcriptIndexOf(text.transcriptWindow)).toBe("focused");
  });
});

describe("what the host says of that text later", () => {
  const says = (state: "frozen" | "ended"): void =>
    emitOpeningState(
      stream.callbacks,
      { epicId: EPIC_ID, chatId: CHAT_ID },
      state,
    );

  beforeEach(() => {
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
  });

  it("frozen leaves it for the tile that drew it", () => {
    says("frozen");

    expect(openingText()).toEqual(TEXT);
    expect(session().openingTranscript?.frozen).toBe(true);
    expect(session().openingTaskChats).toEqual({
      rows: TASK_CHATS,
      word: "frozen",
    });
  });

  it("frozen is kept beside an opened chat too", () => {
    answer(stream, firstSnapshot({}));
    says("frozen");

    expect(session().openingTranscript).toBeNull();
    expect(session().openingTaskChats?.word).toBe("frozen");
  });

  it.each(["ended", "frozen, then ended"])("%s takes it all away", (said) => {
    if (said !== "ended") says("frozen");
    says("ended");

    expect(openingText()).toBeNull();
    expect(session().openingTaskChats).toBeNull();
    expect(session().snapshotLoaded).toBe(false);
  });

  it.each([
    ["the host says so", true, () => says("ended")],
    [
      "the reader has no access any more",
      true,
      () => refuse("EPIC_ACCESS_DENIED"),
    ],
    ["the chat alone is refused", false, () => refuse("CHAT_NOT_FOUND")],
    ["the connection is lost", false, () => drop(null)],
    ["it says that nothing is added", false, () => says("frozen")],
  ])("takes it back once %s: %s", (_, takenBack, end) => {
    expect(session().openingTakenBack).toBe(false);
    end();
    expect(session().openingTakenBack).toBe(takenBack);

    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
    expect(session().openingTakenBack).toBe(false);
  });

  it("takes nothing back once the chat is open", () => {
    answer(stream, firstSnapshot({}));
    says("ended");
    expect(session().openingTakenBack).toBe(false);
  });

  it("about another chat changes nothing", () => {
    const before = session();
    emitOpeningState(
      stream.callbacks,
      { epicId: EPIC_ID, chatId: "another" },
      "ended",
    );

    expect(session()).toBe(before);
  });

  it.each([
    ["the host says so", () => says("ended")],
    ["the connection is lost", () => drop(null)],
    ["the chat is refused", () => refuse("FORBIDDEN")],
  ])("leaves an opened chat its own row alone, as ended, once %s", (_, end) => {
    answer(stream, firstSnapshot({}));
    expect(session().openingTranscript).toBeNull();
    expect(session().openingTaskChats?.word).toBe("open");

    end();

    expect(session().snapshotLoaded).toBe(true);
    expect(session().openingTaskChats).toEqual({
      rows: [OWN_ROW],
      word: "ended",
    });
  });

  it("nothing: they go when the session is closed", () => {
    answer(stream, firstSnapshot({}));
    harness.handle.dispose();

    expect(session().openingTaskChats).toBeNull();
  });
});

describe("rows further up, before the first snapshot", () => {
  const ROWS: PagedChat = {
    messages: Array.from({ length: 40 }, (_, at) =>
      userMessage(`message-${at}`, at),
    ),
    epoch: 1,
    focused: false,
    skeleton: rowSkeletonOf(
      CHAT_ID,
      Array.from({ length: 40 }, (_, at) => userMessage(`message-${at}`, at)),
    ),
  };
  const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };
  /** The chat's first snapshot, whose index may come in more than one part. */
  const YES = pagedYes();
  function pagedYes(): SnapshotFrame {
    const frame = firstSnapshot({});
    return {
      ...frame,
      snapshot: { ...frame.snapshot, transcriptEpoch: 1, indexRevision: 40 },
    };
  }
  const look = (fromOrdinal: number, toOrdinal: number): void =>
    session().reportVisibleTranscriptRange({ fromOrdinal, toOrdinal });
  const asked = () =>
    stream.ranges.map(({ fromOrdinal, toOrdinal }) => [fromOrdinal, toOrdinal]);
  /** The host answers the read that is out. */
  function serve(): void {
    const request = stream.ranges.at(-1);
    if (request === undefined) throw new Error("no rows were asked for");
    stream.callbacks.onRange(rangeOf(ADDRESS, ROWS, request));
  }
  const drawn = (): readonly string[] =>
    session().openingTranscript?.messages.map((m) => m.messageId) ?? [];

  beforeEach(() => {
    emitOpeningText(stream.callbacks, YES, TASK_CHATS);
    stream.callbacks.onSkeletonChunk(indexOf(ADDRESS, ROWS));
  });

  it("are read where the reader looks, one read at a time", () => {
    expect(asked()).toEqual([]);
    look(10, 12);
    expect(asked()).toHaveLength(1);
    look(20, 22);
    look(3, 5);
    expect(asked()).toHaveLength(1);

    serve();
    expect(drawn()).toContain("message-10");
    expect(asked()).toHaveLength(2);
    serve();
    expect(drawn()).toEqual(expect.arrayContaining(["message-3", "message-4"]));
    expect(session().snapshotLoaded).toBe(false);
    expect(session().messages).toEqual([]);
  });

  it("stay in the chat with the first snapshot, and are not read again", () => {
    look(10, 12);
    serve();
    const before = drawn();

    stream.callbacks.onWindowedSnapshot(YES);

    expect(session().snapshotLoaded).toBe(true);
    expect(session().messages.map((m) => m.messageId)).toEqual(before);
    expect(session().transcriptWindow.skeletonComplete).toBe(true);
    stream.callbacks.onSkeletonChunk(indexOf(ADDRESS, ROWS));
    look(10, 12);
    expect(asked()).toHaveLength(1);
  });

  /** The first snapshot of the chat, with an index of its own. */
  function answerIn(transcriptEpoch: number): void {
    const { snapshot, ...frame } = YES;
    stream.callbacks.onWindowedSnapshot({
      ...frame,
      snapshot: { ...snapshot, transcriptEpoch, indexRevision: 41 },
    });
  }

  it("are read again at the first snapshot when the host has not answered", () => {
    look(10, 12);
    const [unanswered] = asked();

    stream.callbacks.onWindowedSnapshot(YES);
    stream.callbacks.onSkeletonChunk(indexOf(ADDRESS, ROWS));

    expect(asked()).toEqual([unanswered, unanswered]);
    serve();
    expect(session().messages.map((m) => m.messageId)).toContain("message-10");
  });

  it("are read again when the answer comes after a snapshot of another index", () => {
    look(10, 12);
    answerIn(2);
    serve();

    expect(session().messages.map((m) => m.messageId)).toEqual(TEXT);
  });

  it("do not keep out a snapshot of an index that started over", () => {
    look(10, 12);
    serve();
    answerIn(0);

    expect(session().snapshotLoaded).toBe(true);
    expect(session().messages.map((m) => m.messageId)).toEqual(TEXT);
  });

  it("go with the chat at a refusal, and one that comes later is not taken", () => {
    look(10, 12);
    refuse("FORBIDDEN");
    serve();

    expect(session().openingTranscript).toBeNull();
    expect(session().messages).toEqual([]);
  });
});

describe("asking for that text", () => {
  const wants = (asking: FakeStream): boolean | undefined =>
    asking.callbacks.openingTranscript?.wanted();

  it("is done until the chat has a first snapshot, and never again", () => {
    expect(wants(stream)).toBe(true);
    drop(null);
    expect(wants(stream)).toBe(true);

    answer(stream, firstSnapshot({}));
    expect(wants(stream)).toBe(false);
    drop(null);
    expect(wants(stream)).toBe(false);
  });

  it("is not done for the window beside the session", () => {
    answer(stream, firstSnapshot({}));

    viewsOf(harness).open("focused");

    expect(wants(streamAt(harness.beside, 0))).toBeUndefined();
  });
});
