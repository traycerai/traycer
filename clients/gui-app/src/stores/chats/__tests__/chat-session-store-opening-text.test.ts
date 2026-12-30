import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { turnMessage } from "./range-record-fixtures";
import { selectProviderUsage } from "@/components/epic-canvas/renderers/chat-tile-session-state";
/**
 * A chat's text ahead of its first snapshot, while the host still asks the
 * cloud whether the reader may open the chat. It says nothing of the queue, the
 * questions or the run, so nothing of the reader's may be read against it.
 *
 * Real: the chat store and the interview draft store. Faked: the chat stream.
 */
import {
  openChatSubscribeWindowedServerFrameSchemaV183,
  type ChatOpeningTranscriptState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  createChatSessionStore,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import { transcriptListRows } from "../transcript-list-rows";
import { model } from "./transcript-list-rows-fixtures";
import { transcriptIndexOf } from "@/stores/chats/transcript-window";
import {
  noteOpeningPainted,
  sessionWithOpening,
} from "@/stores/chats/opening-transcript";
import {
  answer,
  connect,
  createHarness,
  fakeStreams,
  storeOptions,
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
  OWNER_ID,
  snapshot,
  userMessage,
} from "./held-records-host-fixture";
import { emitOpeningState, emitOpeningText } from "./opening-text-frames";
import * as epicSessions from "@/lib/registries/epic-session-registry";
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
  {
    ...OWN_ROW,
    chatId: "another",
    title: "Another bot",
    origin: "foreign" as const,
    originHostId: "away",
  },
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
  vi.spyOn(epicSessions, "getEpicSessionHostId").mockReturnValue(
    "host-viewport",
  );
  harness = createHarness("detailed", true);
  stream = streamAt(harness.session, 0);
  connect(stream);
});

afterEach(() => {
  vi.restoreAllMocks();
  harness.handle.dispose();
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  vi.useRealTimers();
});

/** The tile and the task's panel are on the screen with what came. */
function paint(): void {
  const { openingTranscript, openingTaskChats } = session();
  if (openingTranscript !== null) noteOpeningPainted(openingTranscript.frame);
  if (openingTaskChats !== null) noteOpeningPainted(openingTaskChats.rows);
}

describe("a chat's text ahead of its first snapshot", () => {
  it("rejects a known different task host but can prewarm before the host is known", () => {
    const taskHost = vi.mocked(epicSessions.getEpicSessionHostId);

    expect(stream.callbacks.openingTranscript?.wanted()).toBe(true);
    taskHost.mockReturnValue("another-computer");
    expect(stream.callbacks.openingTranscript?.wanted()).toBe(false);

    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);

    expect(openingText()).toBeNull();
    expect(session().openingTaskChats).toBeNull();
    taskHost.mockReturnValue(null);
    const before = session();
    expect(stream.callbacks.openingTranscript?.wanted()).toBe(true);
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
    expect(openingText()).toEqual(TEXT);
    expect(session().openingTaskChats?.rows).toEqual(TASK_CHATS);
    expect(session().access).toBe(before.access);
    expect(session().accessVerdict).toBe(before.accessVerdict);
    expect(session().subscriberMayAct).toBe(before.subscriberMayAct);
    expect(session().messages).toBe(before.messages);
  });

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
  const says = (state: ChatOpeningTranscriptState): void =>
    emitOpeningState(
      stream.callbacks,
      { epicId: EPIC_ID, chatId: CHAT_ID },
      state,
    );

  beforeEach(() => {
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
    paint();
  });

  it.each([
    ["frozen", null],
    ["questioned", null],
    ["ended", null],
    ["refused", "refused"],
    ["deleted", "deleted"],
  ] as const)(
    "%s leaves nothing that is not on the screen yet",
    (word, takenBack) => {
      const rows = [...TASK_CHATS];
      emitOpeningText(stream.callbacks, firstSnapshot({}), rows);
      says(word);

      expect(session().openingTranscript).toBeNull();
      expect(session().openingTaskChats).toBeNull();
      expect(session().openingTakenBack).toBe(takenBack);
    },
  );

  it("questioned leaves the chats on the screen, and no text that is not", () => {
    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
    says("questioned");

    expect(session().openingTranscript).toBeNull();
    expect(session().openingTaskChats).toEqual({
      rows: TASK_CHATS,
      word: "questioned",
    });
  });

  it.each(["frozen", "questioned"] as const)(
    "%s leaves it for the tile that drew it",
    (word) => {
      says(word);

      expect(openingText()).toEqual(TEXT);
      expect(session().openingTranscript?.frozen).toBe(true);
      expect(session().openingTaskChats).toEqual({ rows: TASK_CHATS, word });
      expect(session().openingTakenBack).toBeNull();
    },
  );

  it("a refusal that passes leaves it to the snapshot", () => {
    says("questioned");
    says("frozen");
    expect(openingText()).toEqual(TEXT);
    expect(session().openingTaskChats?.word).toBe("frozen");
  });

  it("frozen is kept beside an opened chat too", () => {
    answer(stream, firstSnapshot({}));
    says("frozen");

    expect(session().openingTranscript).toBeNull();
    expect(session().openingTaskChats?.word).toBe("frozen");
  });

  it.each([
    ["ended"],
    ["refused"],
    ["deleted"],
    ["frozen", "ended"],
    ["questioned", "ended"],
    ["questioned", "refused"],
  ] as const)("%s %s takes it all away", (...words) => {
    words.forEach(says);

    expect(openingText()).toBeNull();
    expect(session().openingTaskChats).toBeNull();
    expect(session().snapshotLoaded).toBe(false);
  });

  it.each([
    ["the host says so", "ended", () => says("ended")],
    [
      "the host says that the reader is refused",
      "refused",
      () => {
        says("refused");
        refuse("EPIC_ACCESS_DENIED");
      },
    ],
    [
      "the host says that the task is deleted",
      "deleted",
      () => {
        says("deleted");
        drop(null);
      },
    ],
    [
      "the reader has no access any more",
      "ended",
      () => refuse("EPIC_ACCESS_DENIED"),
    ],
    ["the chat alone is refused", null, () => refuse("CHAT_NOT_FOUND")],
    ["the connection is lost", null, () => drop(null)],
    ["it says that nothing is added", null, () => says("frozen")],
  ])("takes it back once %s: %s", (_, takenBack, end) => {
    expect(session().openingTakenBack).toBeNull();
    end();
    expect(session().openingTakenBack).toBe(takenBack);

    emitOpeningText(stream.callbacks, firstSnapshot({}), TASK_CHATS);
    expect(session().openingTakenBack).toBeNull();
  });

  it("takes nothing back once the chat is open", () => {
    answer(stream, firstSnapshot({}));
    says("refused");
    expect(session().openingTakenBack).toBeNull();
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

  const group = (ordinal: number) => {
    const id = "message-" + ordinal;
    return {
      turnId: "m/" + id,
      terminal: true,
      state: "present" as const,
      order: [{ kind: "message" as const, id, tag: "tag-" + id }],
      placement: {
        epoch: 1,
        indexRevision: 40,
        rows: [{ rowId: id, ordinal, hidden: false, context: {} }],
      },
    };
  };
  const tags = (ids: readonly string[]) => ({
    messages: Object.fromEntries(ids.map((id) => [id, "tag-" + id])),
    events: {},
  });

  function taggedOpening(first: SnapshotFrame, replacement: boolean) {
    const run = replacement
      ? [
          {
            fromOrdinal: 10,
            rowIds: ["message-10"],
            messages: [userMessage("message-10", 999)],
            events: [],
            recordTags: tags(["message-10"]),
          },
        ]
      : undefined;
    const parsed = openChatSubscribeWindowedServerFrameSchemaV183.parse({
      ...first,
      snapshot: {
        ...first.snapshot,
        indexRevision: null,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        recordIndexRevision: 40,
        liveTurnIds: [],
        turns: [...(replacement ? [group(10)] : []), group(38), group(39)],
        indexSuffix: {
          base: null,
          indexRevision: 40,
          fromOrdinal: 10,
          entries: ROWS.skeleton.slice(10),
        },
        openingRows: run,
        tail: { ...first.snapshot.tail, recordTags: tags(TEXT) },
      },
    });
    if (parsed.kind !== "snapshot") throw new Error("Bad snapshot");
    return parsed;
  }
  describe.each(["detailed", "focused"] as const)(
    "tagged replacements in %s",
    (view) => {
      const first = view === "focused" ? focusedFrame(YES) : YES;
      const fresh = userMessage("new-10", 10);
      beforeEach(() => {
        if (view === "focused") {
          harness.handle.dispose();
          harness = createHarness("focused", true);
          stream = streamAt(harness.session, 0);
          connect(stream);
          emitOpeningText(stream.callbacks, first, TASK_CHATS);
          stream.callbacks.onSkeletonChunk(
            indexOf(ADDRESS, { ...ROWS, focused: true }),
          );
        }
        look(10, 12);
        serve();
        paint();
        expect(drawn()).toEqual(["message-10", "message-11", ...TEXT]);
      });
      const shown = () =>
        transcriptListRows({
          window: session().transcriptWindow,
          rendered: session().messages.map((m) => ({
            ...model(m.messageId),
            role: "user" as const,
          })),
          splitLongTurns: true,
          oldHistory: null,
        })
          .filter((row) => row.kind === "hydrated")
          .map((row) => row.key);
      it.each([
        { early: true, range: false },
        { early: false, range: false },
        { early: true, range: true },
        { early: false, range: true },
      ])(
        "seats a staged prefix once (early $early, separate range $range)",
        ({ early, range }) => {
          const emit = stream.callbacks.onRecordFrame;
          if (!emit) throw new Error("Missing callback");
          const frame = taggedOpening(first, false);
          const skeleton = [...ROWS.skeleton];
          skeleton[10] = { ...skeleton[10], rowId: "new-10" };
          [skeleton[11], skeleton[12]] = [skeleton[12], skeleton[11]];
          const chat = { ...ROWS, skeleton, focused: view === "focused" };
          const full = indexOf(ADDRESS, chat);
          const part = (fromOrdinal: number, to: number) => {
            const chunk = {
              ...full.chunk,
              fromOrdinal,
              entries: skeleton.slice(fromOrdinal, to),
              isFinal: to === 40,
              recordIndexRevision: fromOrdinal === 0 ? 40 : 41,
            };
            stream.callbacks.onSkeletonChunk({ ...full, chunk });
          };
          const check = (order: string[]) => {
            expect(shown()).toEqual(order);
            expect(session().messages.map((m) => m.messageId)).toEqual(order);
          };
          emit({
            ...frame,
            snapshot: { ...frame.snapshot, indexSuffix: undefined },
          });
          if (range) {
            look(10, 11);
            session().holdTranscriptOrdinal(10);
          }
          const old = ["message-10", "message-11", ...TEXT];
          check(old);
          part(0, 9);
          check(old);
          part(9, 11);
          check(old);
          if (!early) {
            part(11, 13);
            check(old);
          }
          const request = stream.ranges.at(-1);
          if (!request) throw new Error("Missing request");
          const rows = skeleton.slice(10, range ? request.toOrdinal + 1 : 11);
          const messages = rows.map(({ rowId }) =>
            rowId === "new-10" ? fresh : ROWS.messages[Number(rowId.slice(8))],
          );
          const turns = rows.map(({ rowId: id }, i) => ({
            ...group(i + 10),
            turnId: "m/" + id,
            order: [{ kind: "message" as const, id, tag: "tag-" + id }],
            placement: {
              epoch: 1,
              indexRevision: 41,
              rows: [
                { rowId: id, ordinal: i + 10, hidden: false, context: {} },
              ],
            },
          }));
          const rowIds = rows.map(({ rowId }) => rowId);
          const bodies = { messages, events: [], recordTags: tags(rowIds) };
          emit({
            ...ADDRESS,
            kind: "turn",
            hasBinaryPayload: false,
            turns,
            answer: null,
            bodies: range
              ? { messages: [], events: [], recordTags: tags([]) }
              : bodies,
          });
          if (range) {
            check(old);
            expect(request.fromOrdinal).toBe(10);
            const response = rangeOf(ADDRESS, chat, request);
            const reply = { ...response.range, ...bodies, rowIds };
            stream.callbacks.onRange({ ...response, range: reply });
          }
          const next = [...rowIds, ...(range ? [] : ["message-11"]), ...TEXT];
          check(next);
          if (early) {
            part(11, 13);
            check(next);
          }
          part(13, 40);
          check(next);
        },
      );
      it.each([
        { replacement: true, cuts: 1 },
        { replacement: false, cuts: 1 },
        { replacement: true, cuts: 3 },
        { replacement: false, cuts: 3 },
      ])(
        "keeps each moved row across $cuts cuts (replacement $replacement)",
        ({ replacement, cuts }) => {
          const live = stream.callbacks.onRecordFrame;
          if (!live) throw new Error("Missing callback");
          const skeleton = [...ROWS.skeleton];
          const full = indexOf(ADDRESS, {
            ...ROWS,
            focused: view === "focused",
          });
          function part(epoch: number, fromOrdinal: number, to: number) {
            const chunk = {
              ...full.chunk,
              epoch,
              fromOrdinal,
              entries: skeleton.slice(fromOrdinal, to),
              isFinal: to === skeleton.length,
              recordIndexRevision: 40,
            };
            stream.callbacks.onSkeletonChunk({ ...full, chunk });
          }
          function check(ids: string[]) {
            expect(shown()).toEqual(ids);
            expect(session().messages.map((m) => m.messageId)).toEqual(ids);
          }
          const initial = taggedOpening(first, true);
          live({
            ...initial,
            snapshot: { ...initial.snapshot, indexSuffix: undefined },
          });
          part(1, 0, 9);
          const old = ["message-10", "message-11", ...TEXT];
          check(old);
          stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
          stream.callbacks.onConnectionStatus("open", null, null, null);
          skeleton.splice(10, 0, { ...skeleton[10], rowId: "new-10" });
          const next = taggedOpening(first, false);
          const turns = next.snapshot.turns.map((t) => ({
            ...t,
            placement: {
              ...t.placement,
              epoch: 2,
              rows: t.placement.rows.map((row) => ({
                ...row,
                ordinal: row.ordinal === null ? null : row.ordinal + 1,
              })),
            },
          }));
          if (replacement)
            turns.push({
              ...group(10),
              turnId: "m/new-10",
              order: [{ kind: "message", id: "new-10", tag: "tag-new-10" }],
              placement: {
                epoch: 2,
                indexRevision: 40,
                rows: [
                  { rowId: "new-10", ordinal: 10, hidden: false, context: {} },
                ],
              },
            });
          live({
            ...next,
            snapshot: {
              ...next.snapshot,
              turns,
              transcriptEpoch: 2,
              rowCount: 41,
              tail: { ...next.snapshot.tail, fromOrdinal: 39 },
              indexSuffix: undefined,
              openingRows: replacement
                ? [
                    {
                      fromOrdinal: 10,
                      rowIds: ["new-10"],
                      messages: [fresh],
                      events: [],
                      recordTags: tags(["new-10"]),
                    },
                  ]
                : undefined,
            },
          });
          expect(
            session().transcriptWindow.turns?.frozen.has("m/message-10"),
          ).toBe(true);
          const prefix = replacement ? ["new-10", ...old.slice(1)] : old;
          check(prefix);
          part(2, 0, 11);
          check(prefix);
          const moved = replacement ? ["new-10", ...old] : old;
          part(2, 11, 13);
          check(moved);
          // A reconnect proves nothing about the order. Both a tagged
          // replacement and the preview it displaced must keep their seats.
          for (let cut = 1; cut < cuts; cut++) {
            stream.callbacks.onConnectionStatus(
              "reconnecting",
              null,
              null,
              null,
            );
            check(moved);
            stream.callbacks.onConnectionStatus("open", null, null, null);
            live({
              ...next,
              snapshot: {
                ...next.snapshot,
                turns: turns.slice(0, 2),
                transcriptEpoch: 2,
                rowCount: 41,
                tail: { ...next.snapshot.tail, fromOrdinal: 39 },
                indexSuffix: undefined,
                openingRows: undefined,
              },
            });
            check(moved);
            part(2, 0, 9);
            check(moved);
            part(2, 9, 13);
            check(moved);
          }
          part(2, 13, 41);
          check(moved);
        },
      );
      // Each operation runs first, second and third between four chunks.
      // The seeded boundaries vary how much of the old index is covered.
      it.each(openingTrials())(
        "keeps every row in order during $order with cuts at $cuts",
        ({ order, cuts, seed: initialSeed }) => {
          const emit = stream.callbacks.onRecordFrame;
          if (!emit) throw new Error("Missing callback");
          const full = indexOf(ADDRESS, {
            ...ROWS,
            focused: view === "focused",
          });
          const initial = taggedOpening(first, true);
          emit({
            ...initial,
            snapshot: { ...initial.snapshot, indexSuffix: undefined },
          });
          stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
          stream.callbacks.onConnectionStatus("open", null, null, null);
          const tail = taggedOpening(first, false);
          emit({
            ...tail,
            snapshot: { ...tail.snapshot, indexSuffix: undefined },
          });
          const expected = ["message-10", "message-11", ...TEXT];
          const records = [...expected];
          const check = () => {
            expect(session().messages.map((m) => m.messageId)).toEqual(records);
            const rows = transcriptListRows({
              window: session().transcriptWindow,
              rendered: expected.map(model),
              splitLongTurns: view === "detailed",
              oldHistory: null,
            });
            expect(
              rows
                .filter((row) => row.kind === "hydrated")
                .map((row) => row.key),
            ).toEqual(expected);
          };
          let start = 0;
          let revision = 40;
          function part(end: number) {
            const chunk = {
              ...full.chunk,
              fromOrdinal: start,
              entries: ROWS.skeleton.slice(start, end),
              isFinal: end === 40,
              recordIndexRevision: revision,
            };
            stream.callbacks.onSkeletonChunk({ ...full, chunk });
            start = end;
            check();
          }
          let seed = initialSeed;
          let ordinal = 40;
          const turns = [...tail.snapshot.turns];
          const appended = [...tail.snapshot.tail.messages];
          const restart = () => {
            stream.callbacks.onConnectionStatus(
              "reconnecting",
              null,
              null,
              null,
            );
            check();
            stream.callbacks.onConnectionStatus("open", null, null, null);
            check();
            emit({
              ...tail,
              snapshot: {
                ...tail.snapshot,
                recordIndexRevision: revision,
                indexSuffix: undefined,
                rowCount: ordinal,
                turns: [...turns],
                tail: {
                  ...tail.snapshot.tail,
                  messages: [...appended],
                  rowIds: expected.slice(expected.indexOf(TEXT[0])),
                  recordTags: tags(appended.map((m) => m.messageId)),
                },
              },
            });
            start = 0;
            check();
          };
          for (const action of order) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            part(start + 1 + (seed % 7));
            const { messages, rows, turnId } = openingChange(action);
            const ids = messages.map((m) => m.messageId);
            const recordTags = tags(ids);
            if (action === "e") recordTags.messages["message-10"] = "edited-10";
            const placement = {
              epoch: 1,
              indexRevision: ++revision,
              rows: rows.map((rowId) => ({
                rowId,
                ordinal: action === "e" ? 10 : ordinal++,
                hidden: false,
                context: {},
              })),
            };
            const frame = openChatSubscribeWindowedServerFrameSchemaV183.parse({
              ...ADDRESS,
              kind: "turn",
              hasBinaryPayload: false,
              answer: null,
              turns: [
                {
                  turnId,
                  placement,
                  terminal: action !== "s",
                  state: action === "d" ? "removed" : "present",
                  order: ids.map((id) => ({
                    kind: "message",
                    id,
                    tag: recordTags.messages[id],
                  })),
                },
              ],
              bodies: { messages, events: [], recordTags },
            });
            if (frame.kind !== "turn") throw new Error("Expected turn");
            emit(frame);
            if (action === "d") {
              expected.splice(1, 1);
              records.splice(1, 1);
            } else if (action === "e") {
              expect(
                session().messages.find((m) => m.messageId === "message-10")
                  ?.timestamp,
              ).toBe(2026);
            } else {
              expected.push(...rows);
              records.push(...ids);
              turns.push(...frame.turns);
              appended.push(...frame.bodies.messages);
            }
            check();
            if (cuts.includes(action)) restart();
          }
          if (order.length === 3) part(40);
        },
      );
      function replace(shrink: boolean, delayed: boolean, move: boolean) {
        const frame = taggedOpening(first, false);
        const epoch = shrink ? 2 : 1;
        const skeleton = ROWS.skeleton.slice(0, shrink ? 12 : 40);
        skeleton[10] = { ...skeleton[10], rowId: "new-10" };
        if (move) [skeleton[11], skeleton[12]] = [skeleton[12], skeleton[11]];
        const replacement = {
          ...group(10),
          turnId: "m/new-10",
          order: [
            { kind: "message" as const, id: "new-10", tag: "tag-new-10" },
          ],
          placement: {
            ...group(10).placement,
            epoch,
            rows: [
              { rowId: "new-10", ordinal: 10, hidden: false, context: {} },
            ],
          },
        };
        const run = {
          fromOrdinal: 10,
          rowIds: ["new-10"],
          messages: [fresh],
          events: [],
          recordTags: tags(["new-10"]),
        };
        const parsed = openChatSubscribeWindowedServerFrameSchemaV183.parse({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            transcriptEpoch: epoch,
            rowCount: skeleton.length,
            turns: [
              replacement,
              ...(shrink
                ? [
                    {
                      ...group(11),
                      placement: { ...group(11).placement, epoch },
                    },
                  ]
                : frame.snapshot.turns),
            ],
            tail: shrink
              ? {
                  ...run,
                  rowIds: ["new-10", "message-11"],
                  messages: [fresh, ROWS.messages[11]],
                  recordTags: tags(["new-10", "message-11"]),
                }
              : frame.snapshot.tail,
            openingRows: shrink || delayed ? undefined : [run],
            indexSuffix: {
              base: null,
              indexRevision: 40,
              fromOrdinal: 10,
              entries: skeleton.slice(10),
            },
          },
        });
        const live = stream.callbacks.onRecordFrame;
        if (!live || parsed.kind !== "snapshot")
          throw new Error("Missing live snapshot");
        live(parsed);
        const expected = ["new-10", "message-11", ...(shrink ? [] : TEXT)];
        const held = delayed ? ["message-10", "message-11", ...TEXT] : expected;
        expect(shown()).toEqual(held);
        expect(session().messages.map((m) => m.messageId)).toEqual(held);
        expect(
          session().transcriptWindow.turnLayout?.rows.find(
            (r) => r.rowId === "message-11",
          )?.ordinal,
        ).toBe(move ? 12 : 11);
        const full = indexOf(ADDRESS, {
          ...ROWS,
          skeleton,
          epoch,
          focused: view === "focused",
        });
        const chunk = { ...full.chunk, recordIndexRevision: 40 };
        stream.callbacks.onSkeletonChunk({ ...full, chunk });
        if (delayed) {
          expect(shown()).toEqual(expected.slice(1));
          live({
            ...ADDRESS,
            kind: "turn",
            hasBinaryPayload: false,
            turns: [replacement],
            answer: null,
            bodies: {
              messages: [fresh],
              events: [],
              recordTags: tags(["new-10"]),
            },
          });
        }
        expect(shown()).toEqual(expected);
      }
      it("replaces a covered opening row next to a moved neighbour", () =>
        replace(false, false, true));
      it("drops the unnamed body at completion if the replacement is still missing", () =>
        replace(false, true, false));
      it("drops out-of-range rows when a shorter tail takes their place", () =>
        replace(true, false, false));
    },
  );
  function pool() {
    const sessionStreams = fakeStreams(true, 82);
    harness.handle.dispose();
    harness = {
      session: sessionStreams,
      beside: fakeStreams(true, 82),
      handle: createChatSessionStore({
        ...storeOptions(sessionStreams),
        poolRead: { expectedOwnerUserId: OWNER_ID },
      }),
    };
    stream = streamAt(sessionStreams, 0);
    connect(stream);
    stream.callbacks.onWindowedSnapshot(YES);
    stream.callbacks.onSkeletonChunk(indexOf(ADDRESS, ROWS));
    expect(session().poolSnapshotSubscriptionId).not.toBeNull();
  }
  it.each(["detailed", "focused", "pool"] as const)(
    "hands painted %s scrollback to the tagged window until the replacement arrives",
    (view) => {
      const first = view === "focused" ? focusedFrame(YES) : YES;
      if (view === "pool") pool();
      if (view === "focused") {
        harness.handle.dispose();
        harness = createHarness("focused", true);
        stream = streamAt(harness.session, 0);
        connect(stream);
        emitOpeningText(stream.callbacks, first, TASK_CHATS);
        stream.callbacks.onSkeletonChunk(
          indexOf(ADDRESS, { ...ROWS, focused: true }),
        );
      }
      look(10, 12);
      serve();
      paint();
      const shown = () =>
        sessionWithOpening(session(), session().openingTranscript).messages.map(
          (m) => m.messageId,
        );
      const before = shown();
      expect(before).toEqual(["message-10", "message-11", ...TEXT]);
      const live = stream.callbacks.onRecordFrame;
      if (!live) throw new Error("Missing callback");
      const updates: string[][] = [];
      const stop = harness.handle.store.subscribe(() => updates.push(shown()));
      live(taggedOpening(first, false));
      expect(session().openingTranscript).toBeNull();
      expect(shown()).toEqual(before);
      const frozen = () => session().transcriptWindow.turns?.frozen;
      expect(frozen()?.has("m/message-10")).toBe(true);
      const seats = () => session().transcriptWindow.turnLayout?.rows;
      expect(seats()?.map((row) => row.rowId)).toEqual(before);
      const full = indexOf(ADDRESS, { ...ROWS, focused: view === "focused" });
      stream.callbacks.onSkeletonChunk(full);
      expect(session().transcriptWindow.skeletonComplete).toBe(true);
      expect(shown()).toEqual(before);
      expect(seats()?.map((row) => row.ordinal)).toEqual([10, 11, 38, 39]);
      const next = taggedOpening(first, true);
      live(next);
      stop();
      expect(shown()).toEqual(before);
      for (const ids of updates) expect(ids).toEqual(before);
      expect(session().messages.find((m) => m.messageId === "message-10")).toBe(
        next.snapshot.openingRows?.[0].messages[0],
      );
      expect(frozen()?.has("m/message-10")).toBe(false);
      expect(frozen()?.has("m/message-11")).toBe(true);
      live({
        ...ADDRESS,
        kind: "turn",
        hasBinaryPayload: false,
        turns: [
          {
            ...group(11),
            state: "removed",
            order: [],
            placement: { epoch: 1, indexRevision: 41, rows: [] },
          },
        ],
        answer: null,
        bodies: { messages: [], events: [], recordTags: tags([]) },
      });
      expect(shown()).toEqual(["message-10", ...TEXT]);
    },
  );
  it("uses tagged opening runs without a cached preview", () => {
    harness.handle.dispose();
    harness = createHarness("detailed", true);
    stream = streamAt(harness.session, 0);
    connect(stream);
    stream.callbacks.onRecordFrame?.(taggedOpening(YES, true));
    expect(session().messages.map((m) => m.messageId)).toEqual([
      "message-10",
      ...TEXT,
    ]);
  });
  it("reads held rows without a viewport and drops a released hold before the next read", () => {
    const release = session().holdTranscriptOrdinal(4);
    const cancel = session().holdTranscriptOrdinal(20);
    const end = session().holdTranscriptOrdinal(30);
    cancel();
    expect(asked()).toEqual([[4, 4]]);
    serve();
    expect(asked()).toEqual([
      [4, 4],
      [30, 30],
    ]);
    serve();
    expect(drawn()).toEqual(["message-4", "message-30", ...TEXT]);
    release();
    end();
    stream.callbacks.onWindowedSnapshot(YES);
    expect(session().messages.map((m) => m.messageId)).toEqual([
      "message-4",
      "message-30",
      ...TEXT,
    ]);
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

  it.each(["frozen", "questioned"] as const)(
    "are not read once the host has said %s, and a late answer is not taken, until the first snapshot",
    (word) => {
      paint();
      look(10, 12);
      const [wanted] = asked();
      const before = session().openingTranscript;
      emitOpeningState(stream.callbacks, ADDRESS, word);
      look(20, 22);
      serve();
      stream.callbacks.onSkeletonChunk(indexOf(ADDRESS, ROWS));
      look(10, 12);

      expect(asked()).toEqual([wanted]);
      expect(session().openingTranscript).toEqual({ ...before, frozen: true });

      stream.callbacks.onWindowedSnapshot(YES);
      stream.callbacks.onSkeletonChunk(indexOf(ADDRESS, ROWS));
      expect(asked()).toEqual([wanted, wanted]);
      serve();
      expect(session().messages.map((m) => m.messageId)).toContain(
        "message-10",
      );
    },
  );

  it("keep out an index that was on its way as the host said frozen", () => {
    emitOpeningText(stream.callbacks, YES, TASK_CHATS);
    paint();
    const before = session().openingTranscript;
    emitOpeningState(stream.callbacks, ADDRESS, "frozen");
    stream.callbacks.onSkeletonChunk(indexOf(ADDRESS, ROWS));
    expect(session().openingTranscript).toEqual({ ...before, frozen: true });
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

it("shows credits in the opening text before the snapshot", () => {
  const current = { sessionCredits: 0.75, contextUsedPercent: 11.2 };
  const frame = firstSnapshot({
    derived: {
      ...firstSnapshot({}).snapshot.derived,
      latestProviderUsage: current,
    },
  });
  emitOpeningText(stream.callbacks, frame, TASK_CHATS);
  expect(session().snapshotLoaded).toBe(false);
  const drawn = sessionWithOpening(session(), session().openingTranscript);
  expect(drawn.snapshotLoaded).toBe(true);
  expect(selectProviderUsage(drawn)).toEqual(current);
  stream.callbacks.onWindowedSnapshot(firstSnapshot({}));
  expect(selectProviderUsage(session())).toBeUndefined();
});

// Fixed permutations exercise all send/steer/delete orderings. The other
// trials shuffle those with an edit and retry, restarting after 0–4 parts.
function openingTrials() {
  const trials = ["usd", "uds", "sud", "sdu", "dus", "dsu"].map((order, i) => ({
    order,
    cuts: "",
    seed: i + 1,
  }));
  let seed = 9279;
  function pick(size: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed * size) / 4294967296);
  }
  function shuffle() {
    const actions = [..."usder"];
    let order = "";
    while (actions.length) order += actions.splice(pick(actions.length), 1)[0];
    return order;
  }
  for (let i = 0; i < 24; i++)
    trials.push({ order: shuffle(), cuts: shuffle().slice(0, pick(5)), seed });
  return trials;
}

function openingChange(action: string) {
  if (action === "e")
    return {
      messages: [userMessage("message-10", 2026)],
      rows: ["message-10"],
      turnId: "m/message-10",
    };
  if (action === "r")
    return {
      messages: [userMessage("retry", 42)],
      rows: ["retry"],
      turnId: "m/retry",
    };
  if (action === "d") return { messages: [], rows: [], turnId: "m/message-11" };
  if (action === "u")
    return {
      messages: [userMessage("message-40", 40)],
      rows: ["message-40"],
      turnId: "m/message-40",
    };
  const text = {
    type: "text",
    status: "completed",
    timestamp: 1,
    providerNotice: null,
  };
  const assistant = messageSchema.parse({
    ...turnMessage("turn-1", "before steer"),
    messageId: "assistant-1",
    blocksVersion: 3,
    blocks: [
      { ...text, blockId: "text-a", text: "before steer" },
      {
        blockId: "steer-1",
        timestamp: 1,
        status: "completed",
        type: "steer",
        queueItemId: "queue-1",
        messageId: "user-1",
        content: { type: "doc" },
        mode: "safe_point",
        sender: null,
      },
      { ...text, blockId: "text-b", text: "after steer" },
    ],
  });
  const messages = [assistant, messageSchema.parse(userMessage("user-1", 1))];
  const rows = projectTranscriptRows({
    chatId: CHAT_ID,
    activeTurnId: "turn-1",
    messages,
    events: [],
  }).map((r) => r.rowId);
  expect(rows).toHaveLength(3);
  return { messages, rows, turnId: "t/turn-1" };
}
