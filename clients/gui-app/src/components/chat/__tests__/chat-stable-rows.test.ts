import { describe, expect, it } from "vitest";
import type {
  AutonomousResumeTrigger,
  ToolCallFeedbackDraftStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  chatTimelineKeySequence,
  computeStableChatTimelineRows,
  didChatTimelineKeySequenceChange,
  EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
  type StableChatTimelineRowsState,
} from "@/components/chat/chat-stable-rows";
import { makeMessage } from "./chat-message-fixtures";

const SOURCE = {
  hostId: "host-1",
  epicId: "epic-1",
  chatId: "chat-1",
  blockId: "block-1",
};

const PENDING: ToolCallFeedbackDraftStamp = {
  category: "tool_problem",
  toolName: "traycer_run_shell",
  goal: "Restart a shell with a new working directory.",
  observed: "The process kept the old directory.",
  suggestion: null,
  suggestDiagnostics: false,
  state: "pending",
  decidedAt: null,
  failureReason: null,
};

function cloneMessage(message: ChatMessage): ChatMessage {
  return { ...message };
}

function rebuildArray(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  return messages.map(cloneMessage);
}

describe("computeStableChatTimelineRows", () => {
  it("refreshes a turn when an outside event joins it", () => {
    const original = makeMessage(0, "assistant");
    const state = computeStableChatTimelineRows(
      [original],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    const joined = { ...original, joiningOutside: true };
    const next = computeStableChatTimelineRows([joined], state);
    expect(next.result[0]).toBe(joined);
    expect(computeStableChatTimelineRows([{ ...joined }], next)).toBe(next);
    expect(computeStableChatTimelineRows([original], next).result[0]).toBe(
      original,
    );
  });

  it("treats an attribution-only external sender update as a changed row", () => {
    const externalMessage: NonNullable<ChatMessage["externalMessage"]> = {
      sender: { displayName: "Ada", provider: "slack" },
      replyable: true,
      late: false,
    };
    const original: ChatMessage = {
      ...makeMessage(0, "user"),
      externalMessage,
    };
    const state = computeStableChatTimelineRows(
      [original],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    expect(computeStableChatTimelineRows([{ ...original }], state)).toBe(state);

    const reattributed: ChatMessage = {
      ...original,
      externalMessage: {
        ...externalMessage,
        sender: { displayName: "Grace", provider: "slack" },
      },
    };
    const next = computeStableChatTimelineRows([reattributed], state);

    expect(next.result[0]).toBe(reattributed);
    expect(next.result[0]).not.toBe(original);
  });

  it("reuses previous message object references when tracked fields are unchanged, even if the array is rebuilt", () => {
    const first = makeMessage(0, "user");
    const second = makeMessage(1, "assistant");
    const initial = [first, second];

    const afterFirst = computeStableChatTimelineRows(
      initial,
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    expect(afterFirst.result[0]).toBe(first);
    expect(afterFirst.result[1]).toBe(second);

    // Store rebuilds the array wholesale with fresh object identities.
    const rebuilt = rebuildArray(initial);
    expect(rebuilt[0]).not.toBe(first);
    expect(rebuilt[1]).not.toBe(second);

    const afterRebuild = computeStableChatTimelineRows(rebuilt, afterFirst);
    expect(afterRebuild.result[0]).toBe(first);
    expect(afterRebuild.result[1]).toBe(second);
    expect(afterRebuild.result[0]).not.toBe(rebuilt[0]);
    expect(afterRebuild.result[1]).not.toBe(rebuilt[1]);
  });

  it("produces a new object when only the owed-autonomous-resume mark changed", () => {
    const original: ChatMessage = {
      ...makeMessage(0, "assistant"),
      turnHasOnlyAutonomousResumeSegments: true,
    };
    const state = computeStableChatTimelineRows(
      [original],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const owed: ChatMessage = {
      ...cloneMessage(original),
      autonomousResumeOwed: true,
    };
    expect(computeStableChatTimelineRows([owed], state).result[0]).toBe(owed);
  });

  it("compares a folded turn's record ids by content, since every pass rebuilds them", () => {
    const original: ChatMessage = {
      ...makeMessage(0, "assistant"),
      turnMessageIds: ["a-first", "a-last"],
    };
    const state = computeStableChatTimelineRows(
      [original],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const rebuilt: ChatMessage = {
      ...cloneMessage(original),
      turnMessageIds: ["a-first", "a-last"],
    };
    expect(computeStableChatTimelineRows([rebuilt], state).result[0]).toBe(
      original,
    );

    const grown: ChatMessage = {
      ...cloneMessage(original),
      turnMessageIds: ["a-first", "a-last", "a-next"],
    };
    expect(computeStableChatTimelineRows([grown], state).result[0]).toBe(grown);
  });

  it("compares a folded turn's send record map by content, since every pass rebuilds it", () => {
    const original: ChatMessage = {
      ...makeMessage(0, "assistant"),
      sendRecordIds: new Map([["send-1", "record-first"]]),
    };
    const state = computeStableChatTimelineRows(
      [original],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const rebuilt: ChatMessage = {
      ...cloneMessage(original),
      sendRecordIds: new Map([["send-1", "record-first"]]),
    };
    expect(computeStableChatTimelineRows([rebuilt], state).result[0]).toBe(
      original,
    );

    const moved: ChatMessage = {
      ...cloneMessage(original),
      sendRecordIds: new Map([["send-1", "record-second"]]),
    };
    expect(computeStableChatTimelineRows([moved], state).result[0]).toBe(moved);

    const grown: ChatMessage = {
      ...cloneMessage(original),
      sendRecordIds: new Map([
        ["send-1", "record-first"],
        ["send-2", "record-second"],
      ]),
    };
    expect(computeStableChatTimelineRows([grown], state).result[0]).toBe(grown);

    const dropped: ChatMessage = {
      ...cloneMessage(original),
      sendRecordIds: undefined,
    };
    expect(computeStableChatTimelineRows([dropped], state).result[0]).toBe(
      dropped,
    );
  });

  it.each([
    ["same reaction content", [{ messageId: "person-1", emoji: "👍" }], true],
    [
      "changed reaction content",
      [{ messageId: "person-1", emoji: "✅" }],
      false,
    ],
  ] as const)(
    "keeps saved reactions stable for %s",
    (_name, nextReactions, unchanged) => {
      const original: ChatMessage = {
        ...makeMessage(0, "assistant"),
        savedReactions: [{ messageId: "person-1", emoji: "👍" }],
      };
      const state = computeStableChatTimelineRows(
        [original],
        EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
      );
      const rebuilt: ChatMessage = {
        ...cloneMessage(original),
        savedReactions: [...nextReactions],
      };

      const row = computeStableChatTimelineRows([rebuilt], state).result[0];
      expect(row === original).toBe(unchanged);
      if (!unchanged) expect(row).toBe(rebuilt);
    },
  );

  it("compares folded background events by content, since every fold pass rebuilds them", () => {
    const trigger: AutonomousResumeTrigger = {
      kind: "monitor",
      title: "watch",
      status: "completed",
      live: true,
      summary: "still running",
      blockId: "monitor-1",
      outputFile: null,
      mcp: null,
      managedCommand: null,
      conversationMessage: null,
    };
    const original: ChatMessage = {
      ...makeMessage(0, "assistant"),
      foldedBackgroundEvents: [
        { key: "a#0", trigger, ending: { kind: "no-reply", elapsedMs: 2_000 } },
      ],
    };
    const state = computeStableChatTimelineRows(
      [original],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const rebuilt: ChatMessage = {
      ...cloneMessage(original),
      foldedBackgroundEvents: [
        { key: "a#0", trigger, ending: { kind: "no-reply", elapsedMs: 2_000 } },
      ],
    };
    expect(computeStableChatTimelineRows([rebuilt], state).result[0]).toBe(
      original,
    );

    const reEnded: ChatMessage = {
      ...cloneMessage(original),
      foldedBackgroundEvents: [
        { key: "a#0", trigger, ending: { kind: "not-resumed" } },
      ],
    };
    expect(computeStableChatTimelineRows([reEnded], state).result[0]).toBe(
      reEnded,
    );
  });

  it("produces a new object for a message whose tracked fields changed", () => {
    const original = makeMessage(0, "assistant");
    const state = computeStableChatTimelineRows(
      [original],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const contentChanged: ChatMessage = {
      ...cloneMessage(original),
      content: "token",
    };
    const afterContent = computeStableChatTimelineRows([contentChanged], state);
    expect(afterContent.result[0]).toBe(contentChanged);
    expect(afterContent.result[0]).not.toBe(original);

    const completedChanged: ChatMessage = {
      ...cloneMessage(contentChanged),
      completedAt: 100,
    };
    const afterCompleted = computeStableChatTimelineRows(
      [completedChanged],
      afterContent,
    );
    expect(afterCompleted.result[0]).toBe(completedChanged);

    const stoppedChanged: ChatMessage = {
      ...cloneMessage(completedChanged),
      stopped: {
        stoppedAt: 200,
        reason: "user",
        turnHadOutput: true,
        turnReplySegments: [
          {
            id: "seg-token",
            kind: "text",
            markdown: "token",
            isStreaming: false,
          },
        ],
      },
    };
    const afterStopped = computeStableChatTimelineRows(
      [stoppedChanged],
      afterCompleted,
    );
    expect(afterStopped.result[0]).toBe(stoppedChanged);

    const newSegment = {
      id: "seg-1",
      kind: "text" as const,
      markdown: "hello",
      isStreaming: true,
    };
    const segmentsChanged: ChatMessage = {
      ...cloneMessage(stoppedChanged),
      segments: [newSegment],
    };
    const afterSegments = computeStableChatTimelineRows(
      [segmentsChanged],
      afterStopped,
    );
    expect(afterSegments.result[0]).toBe(segmentsChanged);
  });

  it("returns the exact same top-level state object when nothing changed (referential no-op)", () => {
    const messages = [makeMessage(0, "user"), makeMessage(1, "assistant")];
    const state = computeStableChatTimelineRows(
      messages,
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const rebuiltUnchanged = rebuildArray(messages);
    const next = computeStableChatTimelineRows(rebuiltUnchanged, state);
    expect(next).toBe(state);
    expect(next.result).toBe(state.result);
    expect(next.byId).toBe(state.byId);
  });

  it("compares a rebuilt split reply order once across all its siblings", () => {
    const messages = Array.from({ length: 20 }, (_, i) =>
      makeMessage(i, "assistant"),
    );
    const ids = messages.map((row) => row.id);
    const withOrder = (splitTurnRowIds: readonly string[]) =>
      messages.map((row) => ({ ...row, splitTurnRowIds }));
    const state = computeStableChatTimelineRows(
      withOrder(ids),
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    let reads = 0;
    const copy = [...ids];
    Object.defineProperty(copy, 0, {
      get() {
        reads++;
        return ids[0];
      },
    });
    expect(computeStableChatTimelineRows(withOrder(copy), state)).toBe(state);
    expect(reads).toBe(1);
    const changed = [...ids].reverse();
    const next = computeStableChatTimelineRows(withOrder(changed), state);
    expect(next.result.every((row) => row.splitTurnRowIds === changed)).toBe(
      true,
    );
  });

  it("handles insertions while keeping unaffected earlier row references", () => {
    const user = makeMessage(0, "user");
    const state = computeStableChatTimelineRows(
      [user],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    // Streaming append: new assistant message at the end.
    const assistant = makeMessage(1, "assistant");
    const afterAppend = computeStableChatTimelineRows(
      [cloneMessage(user), assistant],
      state,
    );
    expect(afterAppend.result).toHaveLength(2);
    expect(afterAppend.result[0]).toBe(user);
    expect(afterAppend.result[1]).toBe(assistant);
    expect(afterAppend).not.toBe(state);
  });

  it("handles deletions (branch-edit truncates the tail) while keeping kept-row references", () => {
    const m0 = makeMessage(0, "user");
    const m1 = makeMessage(1, "assistant");
    const m2 = makeMessage(2, "user");
    const state = computeStableChatTimelineRows(
      [m0, m1, m2],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const afterTruncate = computeStableChatTimelineRows(
      [cloneMessage(m0), cloneMessage(m1)],
      state,
    );
    expect(afterTruncate.result).toHaveLength(2);
    expect(afterTruncate.result[0]).toBe(m0);
    expect(afterTruncate.result[1]).toBe(m1);
    expect(afterTruncate.byId.has(m2.id)).toBe(false);
  });

  it("handles reordering while keeping unchanged message object references", () => {
    const a = makeMessage(0, "user");
    const b = makeMessage(1, "assistant");
    const state = computeStableChatTimelineRows(
      [a, b],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const reordered = [cloneMessage(b), cloneMessage(a)];
    const afterReorder = computeStableChatTimelineRows(reordered, state);
    expect(afterReorder.result).toHaveLength(2);
    expect(afterReorder.result[0]).toBe(b);
    expect(afterReorder.result[1]).toBe(a);
  });

  it("uses id as the dedup key and does not reuse across different ids even if other fields match", () => {
    const base = makeMessage(0, "user");
    const sameFieldsDifferentId: ChatMessage = {
      ...cloneMessage(base),
      id: "message-other",
    };
    const state = computeStableChatTimelineRows(
      [base],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const next = computeStableChatTimelineRows([sameFieldsDifferentId], state);
    expect(next.result[0]).toBe(sameFieldsDifferentId);
    expect(next.result[0]).not.toBe(base);
    expect(next.byId.get("message-other")).toBe(sameFieldsDifferentId);
    expect(next.byId.has(base.id)).toBe(false);
  });

  it("starts from the empty state constant", () => {
    const empty: StableChatTimelineRowsState =
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE;
    expect(empty.result).toEqual([]);
    expect(empty.byId.size).toBe(0);

    const next = computeStableChatTimelineRows([], empty);
    expect(next).toBe(empty);
  });

  /**
   * The `turnId` comparator (`CHAT_MESSAGE_FIELD_UNCHANGED.turnId`) was
   * untested - zero occurrences of `turnId` anywhere in this file before this
   * block. It is the field that decides whether a row whose ONLY change is
   * turn identity gets a fresh reference handed to LegendList.
   *
   * The two cases are a pair on purpose: the positive alone would pass for a
   * comparator that treats every field as changed, and the control alone
   * would pass for a comparator that treats every field as unchanged. Neither
   * proves the comparator reads `turnId` specifically.
   */
  it("treats a turnId change as a real change, and an unchanged turnId as no change at all", () => {
    // Same reference for every OTHER field - if this test rebuilt them, an
    // accidental new-array/new-object comparator (rather than the real
    // `===`) could pass by coincidence.
    const withTurn: ChatMessage = {
      ...makeMessage(0, "assistant"),
      turnId: "turn-1",
    };
    const state = computeStableChatTimelineRows(
      [withTurn],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    // POSITIVE: turnId is the only field that differs.
    const turnChanged: ChatMessage = { ...withTurn, turnId: "turn-2" };
    const afterTurnChange = computeStableChatTimelineRows([turnChanged], state);
    // Falsification: neuter the comparator to `turnId: () => true` (deleting
    // the key is a compile error - the field table is typed
    // `Record<ChatMessageComparableField, ...>` - so this is the only way to
    // ablate it without an unrelated red) and THIS assertion goes red: the
    // neutered comparator reports every other field unchanged too, so the row
    // keeps reusing `withTurn` instead of picking up `turnChanged`.
    expect(afterTurnChange.result[0]).toBe(turnChanged);

    // CONTROL: a fresh object, but the SAME turnId value (and every other
    // field, by construction). Must reuse the previous reference - identity
    // of the id, not of the object - and must NOT be perturbed by the
    // falsifier above, since neutering `turnId` to always-unchanged still
    // reports "unchanged" here.
    const sameTurnNewObject: ChatMessage = { ...withTurn };
    const afterSameTurn = computeStableChatTimelineRows(
      [sameTurnNewObject],
      state,
    );
    expect(afterSameTurn.result[0]).toBe(withTurn);
    expect(afterSameTurn).toBe(state);
  });

  // The projection seam (`withManualRungAnchor`) writes this field on the
  // ROW, so it needs the same positive/control pair `turnId` above got - the
  // compile-exhaustive field table forced its addition, but nothing had
  // exercised it as a comparator yet.
  it("treats a manualRungAnchorId change as a real change, and an unchanged one as no change at all", () => {
    const withAnchor: ChatMessage = {
      ...makeMessage(0, "assistant"),
      manualRungAnchorId: "seg-a",
    };
    const state = computeStableChatTimelineRows(
      [withAnchor],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    // POSITIVE: manualRungAnchorId is the only field that differs.
    const anchorChanged: ChatMessage = {
      ...withAnchor,
      manualRungAnchorId: "seg-b",
    };
    const afterAnchorChange = computeStableChatTimelineRows(
      [anchorChanged],
      state,
    );
    // Falsification: neuter the comparator to
    // `manualRungAnchorId: () => true` and THIS assertion goes red - the row
    // keeps reusing `withAnchor` instead of picking up `anchorChanged`.
    expect(afterAnchorChange.result[0]).toBe(anchorChanged);

    // CONTROL: a fresh object, same manualRungAnchorId value.
    const sameAnchorNewObject: ChatMessage = { ...withAnchor };
    const afterSameAnchor = computeStableChatTimelineRows(
      [sameAnchorNewObject],
      state,
    );
    expect(afterSameAnchor.result[0]).toBe(withAnchor);
    expect(afterSameAnchor).toBe(state);
  });

  // A bot conversation member's picture resolves after the row first painted
  // (the member directory answers late), so its arrival must re-render once.
  it("treats a sender picture arriving as a real change, and an unchanged one as no change at all", () => {
    const withoutPicture: ChatMessage = makeMessage(0, "user");
    const state = computeStableChatTimelineRows(
      [withoutPicture],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const withPicture: ChatMessage = {
      ...withoutPicture,
      senderAvatarUrl: "https://avatars/tess.png",
    };
    const afterPicture = computeStableChatTimelineRows([withPicture], state);
    expect(afterPicture.result[0]).toBe(withPicture);

    const samePictureNewObject: ChatMessage = { ...withPicture };
    const afterSame = computeStableChatTimelineRows(
      [samePictureNewObject],
      afterPicture,
    );
    expect(afterSame.result[0]).toBe(withPicture);
    expect(afterSame).toBe(afterPicture);
  });

  // A bot reply's choices are drawn from the row, so a row that gains them
  // must re-render and one that keeps the same ones must not.
  it("treats a bot reply's options arriving as a real change, and unchanged ones as no change at all", () => {
    const withoutOptions: ChatMessage = makeMessage(0, "assistant");
    const state = computeStableChatTimelineRows(
      [withoutOptions],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const options: ReadonlyArray<string> = ["Ship it", "Hold"];
    const withOptions: ChatMessage = { ...withoutOptions, options };
    const afterOptions = computeStableChatTimelineRows([withOptions], state);
    expect(afterOptions.result[0]).toBe(withOptions);

    const sameOptionsNewObject: ChatMessage = { ...withOptions };
    const afterSame = computeStableChatTimelineRows(
      [sameOptionsNewObject],
      afterOptions,
    );
    expect(afterSame.result[0]).toBe(withOptions);
    expect(afterSame).toBe(afterOptions);
  });

  // A bot's direct reply names the post it answers from the row, so a row
  // that gains or changes it must re-render and one that keeps it must not.
  it("treats a bot reply's repliesTo arriving or changing as a real change, and the same one as no change at all", () => {
    const withoutReplies: ChatMessage = makeMessage(0, "assistant");
    const state = computeStableChatTimelineRows(
      [withoutReplies],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );

    const withReplies: ChatMessage = { ...withoutReplies, repliesTo: "post-1" };
    const afterReplies = computeStableChatTimelineRows([withReplies], state);
    expect(afterReplies.result[0]).toBe(withReplies);

    const sameNewObject: ChatMessage = { ...withReplies };
    const afterSame = computeStableChatTimelineRows(
      [sameNewObject],
      afterReplies,
    );
    expect(afterSame.result[0]).toBe(withReplies);
    expect(afterSame).toBe(afterReplies);

    const otherPost: ChatMessage = { ...withReplies, repliesTo: "post-2" };
    const afterOther = computeStableChatTimelineRows([otherPost], afterSame);
    expect(afterOther.result[0]).toBe(otherPost);
  });

  // A question's settlement lands on the bot's row as a new question, the
  // row's text and options as they were: the card must draw it.
  it("treats a settlement landing on a bot's question as a real change, and the same question as no change at all", () => {
    const open: ChatMessage = {
      ...makeMessage(0, "assistant"),
      question: {
        requestId: "req-q",
        questions: [
          {
            text: "Ship it?",
            options: ["Yes", "No"],
            allowFreeText: false,
            settlement: null,
          },
        ],
      },
    };
    const state = computeStableChatTimelineRows(
      [open],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    const afterSame = computeStableChatTimelineRows([{ ...open }], state);
    expect(afterSame).toBe(state);

    const settled: ChatMessage = {
      ...open,
      question: {
        requestId: "req-q",
        questions: [
          {
            text: "Ship it?",
            options: ["Yes", "No"],
            allowFreeText: false,
            settlement: {
              answer: "Yes",
              skipped: false,
              by: { kind: "bot" },
              at: 2,
            },
          },
        ],
      },
    };
    const afterSettled = computeStableChatTimelineRows([settled], afterSame);
    expect(afterSettled.result[0]).toBe(settled);
  });

  // A surface's resolution lands on the bot's post as a new surface, the
  // post's text as it was: the card under it must draw the resolution.
  it("treats a resolution landing on a bot post's surface as a real change, and the same surface as no change at all", () => {
    const open: ChatMessage = {
      ...makeMessage(0, "assistant"),
      surface: {
        kind: "approval",
        epicId: "task-1",
        hostId: "host-task",
        chatId: "chat-agent",
        approvalId: "approval-1",
        resolution: null,
      },
    };
    const state = computeStableChatTimelineRows(
      [open],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    const afterSame = computeStableChatTimelineRows([{ ...open }], state);
    expect(afterSame).toBe(state);

    const resolved: ChatMessage = {
      ...open,
      surface: {
        kind: "approval",
        epicId: "task-1",
        hostId: "host-task",
        chatId: "chat-agent",
        approvalId: "approval-1",
        resolution: { state: "allowed", by: null, at: 2 },
      },
    };
    const afterResolved = computeStableChatTimelineRows([resolved], afterSame);
    expect(afterResolved.result[0]).toBe(resolved);
  });

  // A feedback draft's decision is mirrored onto the bot's row as a new
  // projection, the row's text as it was: the card must draw the outcome.
  it("treats a mirrored decision on a bot row's feedback draft as a real change, and the same projection as no change at all", () => {
    const pending: ChatMessage = {
      ...makeMessage(0, "assistant"),
      feedbackDraft: { source: SOURCE, draft: PENDING },
    };
    const state = computeStableChatTimelineRows(
      [pending],
      EMPTY_STABLE_CHAT_TIMELINE_ROWS_STATE,
    );
    // The same projection on a rebuilt row object changes nothing.
    const afterSame = computeStableChatTimelineRows([{ ...pending }], state);
    expect(afterSame).toBe(state);

    const sent: ChatMessage = {
      ...pending,
      feedbackDraft: {
        source: SOURCE,
        draft: { ...PENDING, state: "sent" as const, decidedAt: 5 },
      },
    };
    const afterSent = computeStableChatTimelineRows([sent], afterSame);
    expect(afterSent.result[0]).toBe(sent);
  });
});

describe("didChatTimelineKeySequenceChange", () => {
  const rowsFor = (...ids: ReadonlyArray<string>): ReadonlyArray<ChatMessage> =>
    ids.map((id, index) => ({ ...makeMessage(index, "user"), id }));

  it("reports no move for a first population", () => {
    expect(didChatTimelineKeySequenceChange(undefined, rowsFor("a", "b"))).toBe(
      false,
    );
    expect(didChatTimelineKeySequenceChange([], rowsFor("a", "b"))).toBe(false);
  });

  it("reports no move when a row changes content in place", () => {
    expect(
      didChatTimelineKeySequenceChange(["a", "b"], rowsFor("a", "b")),
    ).toBe(false);
  });

  it("reports a move for an insert, a removal, and a reorder", () => {
    expect(
      didChatTimelineKeySequenceChange(["a", "b"], rowsFor("a", "b", "c")),
    ).toBe(true);
    expect(didChatTimelineKeySequenceChange(["a", "b"], rowsFor("b"))).toBe(
      true,
    );
    // Same ids, different order - a setup card reaching its anchor.
    expect(
      didChatTimelineKeySequenceChange(["a", "b", "c"], rowsFor("a", "c", "b")),
    ).toBe(true);
  });

  /**
   * The baseline is what the list last RENDERED, so a render React discarded
   * must not move it. Deriving it from a render-time cache would: a discarded
   * [a,b,c] would leave the next real render comparing three keys against
   * three and calling a genuine insertion settled content.
   */
  it("still reports the insertion when a discarded render already saw it", () => {
    const committed = chatTimelineKeySequence(rowsFor("a", "b"));

    // The render React throws away. It computes a verdict; it publishes no
    // committed sequence, because only a commit does that.
    expect(
      didChatTimelineKeySequenceChange(committed, rowsFor("a", "b", "c")),
    ).toBe(true);

    // The real render that replaces it: same new keys, one further token.
    expect(
      didChatTimelineKeySequenceChange(committed, rowsFor("a", "b", "c")),
    ).toBe(true);
  });
});
