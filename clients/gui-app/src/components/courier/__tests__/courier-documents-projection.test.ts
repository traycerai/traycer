import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  computeStableTranscriptListRows,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
} from "@/components/chat/chat-stable-rows";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierDocumentsRows } from "@/components/courier/courier-documents-rows";
import { courierDocumentChange } from "./courier-document-test-support";
import { isCourierLine, isLinesOnly } from "@/components/courier/courier-lines";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import {
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { emptyTranscriptWindow } from "@/stores/chats/transcript-window";
import type {
  ArtifactOperationSegment,
  ChatMessage,
  MessageSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";

const BASE = new Date(2026, 11, 16, 10).getTime();

function operation(
  id: string,
  action: ArtifactOperationSegment["operation"],
  kind: ArtifactOperationSegment["artifactKind"],
  changedAt: number,
): ArtifactOperationSegment {
  return {
    id: `operation-${id}-${action}-${changedAt}`,
    kind: "artifact_operation",
    operation: action,
    artifactKind: kind,
    artifactId: id,
    title: `Document ${id}`,
    change: null,
    changedAt,
  };
}

function segmentAt(row: ChatMessage, index: number): MessageSegment {
  const segment = row.segments.at(index);
  if (segment === undefined) throw new Error("expected projected segment");
  return segment;
}

function documentsAt(row: ChatMessage, index: number) {
  const documents = courierDocumentsOf(segmentAt(row, index));
  if (documents === null) throw new Error("expected document metadata");
  return documents;
}

function hiddenRead(id: string): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "Read",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: BASE,
    durationMs: 1,
    parentId: null,
  };
}

function bubble(): ToolSegment {
  return {
    ...hiddenRead("bubble"),
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: "The documents are backed up.",
      responseId: "bubble-response",
      expectReply: false,
    },
  };
}

function turn(index: number, segments: ChatMessage["segments"]): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", BASE + index * 60_000),
    completedAt: BASE + index * 60_000 + 10,
    segments,
  };
}

function project(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  return projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
    exchangePeers: new Map(),
  });
}

describe("Focused document line projection", () => {
  it("folds one complete run after its bubble and ignores hidden tools", () => {
    const source = turn(1, [
      bubble(),
      operation("db1", "update", "ticket", BASE + 60_003),
      operation("db4", "update", "ticket", BASE + 60_004),
      operation("db5", "update", "ticket", BASE + 60_005),
      hiddenRead("plain-read"),
      operation("cloud", "create", "ticket", BASE + 60_006),
      operation("db3", "update", "ticket", BASE + 60_007),
      operation("db5", "update", "ticket", BASE + 60_008),
      operation("db5", "update", "ticket", BASE + 60_009),
    ]);
    const result = project([source]).at(0);
    if (result === undefined) throw new Error("expected projected turn");
    expect(result.role).toBe("assistant");
    if (result.role !== "assistant") {
      throw new Error("expected projected assistant turn");
    }
    expect(result.segments.map((segment) => segment.id)).toEqual([
      "bubble",
      `operation-db1-update-${BASE + 60_003}`,
    ]);
    expect(
      documentsAt(result, 1).documents.map(({ artifactId, change }) => [
        artifactId,
        change,
      ]),
    ).toEqual([
      ["db1", "edited"],
      ["db4", "edited"],
      ["db5", "edited"],
      ["cloud", "created"],
      ["db3", "edited"],
    ]);
    expect(segmentAt(result, 1)).toMatchObject({ changedAt: BASE + 60_003 });
  });

  it("keeps one same-day line anchored to the first turn and stops at day or unloaded gaps", () => {
    const first = project([
      turn(1, [operation("first", "update", "ticket", BASE + 5)]),
    ]).at(0);
    const second = project([
      turn(2, [operation("second", "update", "ticket", BASE + 6)]),
    ]).at(0);
    if (first === undefined || second === undefined)
      throw new Error("expected projected rows");
    const joined = joinCourierLinesAcrossRows([first, second], () => true);
    expect(joined.map((row) => row.id)).toEqual([first.id]);
    const anchored = joined.at(0);
    if (anchored === undefined) throw new Error("expected joined row");
    expect(anchored.role).toBe("assistant");
    if (anchored.role !== "assistant") {
      throw new Error("expected joined assistant row");
    }
    expect(
      documentsAt(anchored, 0).documents.map((item) => item.artifactId),
    ).toEqual(["first", "second"]);
    const midnight = new Date(2026, 11, 17, 0, 1).getTime();
    const nextDay = project([
      turn(3, [operation("tomorrow", "update", "ticket", midnight + 1)]),
    ]).at(0);
    if (nextDay === undefined) throw new Error("expected next-day row");
    expect(
      joinCourierLinesAcrossRows([first, nextDay], () => true),
    ).toHaveLength(2);
    const window = {
      ...emptyTranscriptWindow(),
      rowCount: 3,
      skeleton: [
        first,
        { id: "unloaded-row", role: "assistant" as const, createdAt: BASE },
        second,
      ].map((message) => ({
        rowId: message.id,
        createdAt: message.createdAt,
        role: message.role,
        byteLength: 1,
        bodyDigest: "neutral",
      })),
    };
    const adjacent = courierRowsAdjacent(
      [first, second],
      window,
      NO_EXCHANGE_PEERS,
    );
    expect(adjacent(first, second)).toBe(false);
    expect(joinCourierLinesAcrossRows([first, second], adjacent)).toHaveLength(
      2,
    );
  });

  it("does not cancel the same document across an unloaded or hydrated bubble", () => {
    const createA = project([
      turn(1, [operation("A", "create", "ticket", BASE + 5)]),
    ]).at(0);
    const bubbleRow = turn(2, [bubble()]);
    const createB = project([
      turn(3, [operation("B", "create", "ticket", BASE + 6)]),
    ]).at(0);
    const deleteB = project([
      turn(4, [operation("B", "delete", "ticket", BASE + 7)]),
    ]).at(0);
    const deleteA = project([
      turn(5, [operation("A", "delete", "ticket", BASE + 8)]),
    ]).at(0);
    if (
      createA === undefined ||
      createB === undefined ||
      deleteB === undefined ||
      deleteA === undefined
    ) {
      throw new Error("expected projected document rows");
    }
    const window = {
      ...emptyTranscriptWindow(),
      rowCount: 5,
      skeleton: [createA, bubbleRow, createB, deleteB, deleteA].map((row) => ({
        rowId: row.id,
        createdAt: row.createdAt,
        role: row.role,
        byteLength: 1,
        bodyDigest: "neutral",
      })),
    };
    const skeletonRows = [createA, createB, deleteB, deleteA];
    const adjacent = courierRowsAdjacent(
      skeletonRows,
      window,
      NO_EXCHANGE_PEERS,
    );
    const unloaded = joinCourierLinesAcrossRows(skeletonRows, adjacent);
    expect(unloaded).not.toHaveLength(0);
    expect(unloaded.some((row) => row.id === createA.id)).toBe(true);
    expect(
      unloaded
        .flatMap((row) => row.segments)
        .flatMap((segment) => courierDocumentsOf(segment)?.documents ?? [])
        .filter((document) => document.artifactId === "A")
        .map((document) => document.change),
    ).toEqual(["created", "deleted"]);
    const hydratedRows = [createA, bubbleRow, createB, deleteB, deleteA];
    const hydratedAdjacent = courierRowsAdjacent(
      hydratedRows,
      window,
      NO_EXCHANGE_PEERS,
    );
    const hydrated = joinCourierLinesAcrossRows(hydratedRows, hydratedAdjacent);
    expect(hydrated).not.toHaveLength(0);
    expect(hydrated.some((row) => row.id === createA.id)).toBe(true);
    expect(
      hydrated
        .flatMap((row) => row.segments)
        .flatMap((segment) => courierDocumentsOf(segment)?.documents ?? [])
        .filter((document) => document.artifactId === "A")
        .map((document) => document.change),
    ).toEqual(["created", "deleted"]);
  });

  it("keeps edits after midnight together while the previous day's edit stays separate", () => {
    const firstDay = new Date(2026, 11, 16, 23, 59).getTime();
    const secondDay = new Date(2026, 11, 17, 0, 1).getTime();
    const firstTurn = project([
      turn(6, [
        operation("before-midnight", "update", "ticket", firstDay),
        operation("after-midnight-a", "update", "ticket", secondDay),
      ]),
    ]).at(0);
    const secondTurn = project([
      turn(7, [
        operation("after-midnight-b", "update", "ticket", secondDay + 1),
      ]),
    ]).at(0);
    if (firstTurn === undefined || secondTurn === undefined)
      throw new Error("expected projected days");
    const joined = joinCourierLinesAcrossRows(
      [firstTurn, secondTurn],
      () => true,
    );
    expect(joined).toHaveLength(1);
    const joinedTurn = joined.at(0);
    if (joinedTurn === undefined) throw new Error("expected joined turn");
    const lineDocuments = joinedTurn.segments
      .map((segment) =>
        courierDocumentsOf(segment)?.documents.map((item) => item.artifactId),
      )
      .filter((documents) => documents !== undefined);
    expect(lineDocuments).toEqual([
      ["before-midnight"],
      ["after-midnight-a", "after-midnight-b"],
    ]);
  });

  it("keeps a following bubble on the turn row when the document line leads", () => {
    const projected = project([
      turn(1, [operation("leading", "update", "ticket", BASE + 7), bubble()]),
    ]).at(0);
    if (projected === undefined) throw new Error("expected projected turn");
    const rows = transcriptListRows({
      window: null,
      rendered: [projected],
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(rows.map((row) => row.key)).toEqual([projected.id]);
    const firstRow = rows.at(0);
    if (firstRow === undefined) throw new Error("expected transcript row");
    expect(firstRow.kind).toBe("hydrated");
    if (firstRow.kind !== "hydrated") {
      throw new Error("expected hydrated row");
    }
    expect(firstRow.model.segments.map((segment) => segment.id)).toEqual([
      `operation-leading-update-${BASE + 7}`,
      "bubble",
    ]);
    expect(courierDocumentsOf(segmentAt(firstRow.model, 0))).not.toBeNull();
  });

  it("leaves unread and group author marks on the bubble row after a leading line", () => {
    const sent = { ...bubble(), startedAt: BASE + 60_002 };
    const withLine = project([
      turn(1, [operation("leading", "update", "ticket", BASE + 7), sent]),
    ]);
    const withoutLine = project([turn(1, [sent])]);
    const toRows = (messages: ReadonlyArray<ChatMessage>) =>
      transcriptListRows({
        window: null,
        rendered: messages,
        splitLongTurns: true,
        oldHistory: null,
      });
    const context = {
      now: BASE,
      unseen: { after: BASE + 60_000 - 1, upTo: BASE + 60_000 + 5 },
      greetedAt: null,
      teamChat: true,
      group: true,
      authors: null,
      viewerUserId: null,
      ownerUserId: null,
    };
    const marked = courierThreadMarks(toRows(withLine), context);
    const control = courierThreadMarks(toRows(withoutLine), context);
    expect(marked.unreadFrom).toBe("message-1");
    // An earlier send stays seen even if its row starts inside the window.
    const earlier = courierThreadMarks(
      toRows(project([turn(1, [bubble()])])),
      context,
    );
    expect(earlier.unreadFrom).toBeNull();
    expect(earlier.unreadCount).toBe(0);
    expect(marked.authorStart.has("message-1")).toBe(true);
    expect(marked.unreadFrom).toBe(control.unreadFrom);
    expect([...marked.authorStart]).toEqual([...control.authorStart]);
  });

  it("drops create-delete changes and removes an emptied turn", () => {
    const only = turn(1, [
      operation("temporary", "create", "ticket", BASE + 9),
      operation("temporary", "delete", "ticket", BASE + 10),
    ]);
    expect(project([only])).toEqual([]);
    const first = project([
      turn(1, [operation("temporary", "create", "ticket", BASE + 9)]),
    ]).at(0);
    const later = project([
      turn(2, [operation("temporary", "delete", "ticket", BASE + 10)]),
    ]).at(0);
    if (first === undefined || later === undefined)
      throw new Error("expected projected rows");
    expect(joinCourierLinesAcrossRows([first, later], () => true)).toEqual([]);
  });

  it("classifies document-only turns as lines and keeps mixed turns eligible", () => {
    const documentOnly = project([
      turn(1, [operation("quiet", "update", "ticket", BASE + 5)]),
    ]).at(0);
    const mixed = project([
      turn(2, [operation("mixed", "update", "ticket", BASE + 5), bubble()]),
    ]).at(0);
    if (documentOnly === undefined || mixed === undefined) {
      throw new Error("expected projected turns");
    }
    if (documentOnly.role !== "assistant" || mixed.role !== "assistant") {
      throw new Error("expected projected assistant turns");
    }
    expect(isLinesOnly(documentOnly.segments)).toBe(true);
    expect(isLinesOnly(mixed.segments)).toBe(false);
  });

  it("retains delete wording state after an edit and keeps distinct documents once", () => {
    const source = turn(1, [
      operation("edited", "update", "ticket", BASE + 6),
      operation("edited", "delete", "ticket", BASE + 7),
      operation("gone-a", "delete", "ticket", BASE + 8),
      operation("gone-b", "delete", "ticket", BASE + 9),
    ]);
    const result = project([source]).at(0);
    if (result === undefined) throw new Error("expected projected turn");
    expect(result.role).toBe("assistant");
    if (result.role !== "assistant") {
      throw new Error("expected projected assistant turn");
    }
    expect(
      documentsAt(result, 0).documents.map(({ artifactId, change }) => [
        artifactId,
        change,
      ]),
    ).toEqual([
      ["edited", "deleted"],
      ["gone-a", "deleted"],
      ["gone-b", "deleted"],
    ]);
  });

  it("uses named titles and counts with the document kind", () => {
    const changes = [
      courierDocumentChange({
        artifactId: "one",
        artifactKind: "ticket",
        title: "One",
        change: "created",
        changes: 1,
        changedAt: BASE + 1,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "two",
        artifactKind: "ticket",
        title: "Two",
        change: "created",
        changes: 1,
        changedAt: BASE + 2,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "three",
        artifactKind: "ticket",
        title: "Three",
        change: "created",
        changes: 1,
        changedAt: BASE + 3,
        diff: null,
      }),
      courierDocumentChange({
        artifactId: "four",
        artifactKind: "ticket",
        title: "Four",
        change: "created",
        changes: 1,
        changedAt: BASE + 4,
        diff: null,
      }),
    ] as const;
    expect(courierDocumentsRows(changes)).toMatchObject([
      {
        verb: "Created",
        named: [{ title: "One" }, { title: "Two" }],
        others: 2,
      },
    ]);
    expect(
      courierDocumentsRows([{ ...changes[0], change: "edited" }]),
    ).toMatchObject([
      { verb: "Updated", named: [{ title: "One" }], others: 0 },
    ]);
    expect(
      courierDocumentsRows([
        { ...changes[0], change: "edited" },
        { ...changes[1], artifactKind: "spec", change: "edited" },
      ]),
    ).toEqual([{ verb: "Updated", count: 2, noun: "documents" }]);
    expect(
      courierDocumentsRows([
        { ...changes[0], change: "deleted" },
        { ...changes[1], change: "deleted" },
      ]),
    ).toEqual([{ verb: "Deleted", count: 2, noun: "tickets" }]);
  });

  it("replaces a stable list model when the existing line gains a document", () => {
    const source = turn(1, [operation("first", "update", "ticket", BASE + 5)]);
    const before = project([source]).at(0);
    if (before === undefined) throw new Error("expected projected line");
    const oldRows = transcriptListRows({
      window: null,
      rendered: [before],
      splitLongTurns: true,
      oldHistory: null,
    });
    const stable = computeStableTranscriptListRows(
      oldRows,
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const after = project([
      {
        ...source,
        segments: [
          ...source.segments,
          operation("new", "update", "ticket", BASE + 6),
        ],
      },
    ]).at(0);
    if (after === undefined) throw new Error("expected updated line");
    const nextRows = transcriptListRows({
      window: null,
      rendered: [after],
      splitLongTurns: true,
      oldHistory: null,
    });
    const updated = computeStableTranscriptListRows(nextRows, stable);
    const updatedRow = updated.result.at(0);
    if (updatedRow === undefined) throw new Error("expected updated row");
    expect(updatedRow.kind).toBe("hydrated");
    if (updatedRow.kind !== "hydrated") {
      throw new Error("expected updated hydrated row");
    }
    const previousRow = stable.result.at(0);
    if (previousRow === undefined) throw new Error("expected previous row");
    expect(previousRow.kind).toBe("hydrated");
    if (previousRow.kind !== "hydrated") {
      throw new Error("expected previous hydrated row");
    }
    expect(updatedRow.model).not.toBe(previousRow.model);
    expect(
      documentsAt(updatedRow.model, 0).documents.map((item) => item.artifactId),
    ).toEqual(["first", "new"]);
  });
});

describe("Focused skill change line projection", () => {
  function skillChange(skillId: string): ToolCallSkillChange {
    return {
      operation: "update",
      environmentId: "env-1",
      skillId,
      version: `${skillId}-v2`,
      name: skillId,
      waiting: false,
    };
  }

  function skillCard(id: string, change: ToolCallSkillChange): ToolSegment {
    return { ...hiddenRead(id), skillChange: change };
  }

  const notes = skillCard("notes-updated", skillChange("notes"));
  const drafts = skillCard("drafts-updated", skillChange("drafts"));
  const created = skillCard("guide-created", {
    ...skillChange("guide"),
    operation: "create",
  });
  const removed = skillCard("guide-removed", {
    ...skillChange("guide"),
    operation: "delete",
  });
  const MIDNIGHT = new Date(2026, 11, 17).getTime();

  /** What is drawn of `rows`: the skills a line holds changes of, and `null` for anything else. */
  function drawn(rows: ReadonlyArray<ChatMessage>) {
    return joinCourierLinesAcrossRows(project(rows), () => true)
      .flatMap((row) => row.segments)
      .map(
        (segment) =>
          courierSkillChangesOf(segment)?.map(({ skillId }) => skillId) ?? null,
      );
  }

  it.each<
    readonly [
      string,
      ReadonlyArray<MessageSegment>,
      ReadonlyArray<ReadonlyArray<string> | null>,
    ]
  >([
    [
      "one line of changes with only hidden work between them",
      [notes, hiddenRead("between"), drafts, notes],
      [["notes", "drafts", "notes"]],
    ],
    [
      "two lines around a message",
      [notes, bubble(), drafts],
      [["notes"], null, ["drafts"]],
    ],
    [
      "two lines around a documents change",
      [notes, operation("spec", "update", "spec", BASE + 1), drafts],
      [["notes"], null, ["drafts"]],
    ],
    [
      "a line for each local day",
      [
        { ...notes, startedAt: MIDNIGHT - 1 },
        { ...drafts, startedAt: MIDNIGHT },
      ],
      [["notes"], ["drafts"]],
    ],
    [
      "a line for each environment",
      [
        notes,
        skillCard("elsewhere", {
          ...skillChange("theirs"),
          environmentId: "env-2",
        }),
        drafts,
      ],
      [["notes"], ["theirs"], ["drafts"]],
    ],
    [
      "nothing of a skill made and removed again with nobody asked",
      [created, removed],
      [],
    ],
    [
      "one line around a skill made and removed again",
      [notes, created, removed, drafts],
      [["notes", "drafts"]],
    ],
    [
      "a skill made and removed again when an admin was asked",
      [
        skillCard("guide-proposed", {
          ...skillChange("guide"),
          operation: "create",
          waiting: true,
        }),
        removed,
      ],
      [["guide", "guide"]],
    ],
  ])("draws %s, in one turn and across turns", (_name, segments, lines) => {
    expect(drawn([turn(1, [...segments])])).toEqual(lines);
    expect(
      drawn(segments.map((segment, index) => turn(index + 1, [segment]))),
    ).toEqual(lines);
  });

  it("projects skill cards one after another, top-level or lifted from a subagent, as one marked copy of the first and leaves the source cards unmarked", () => {
    const top = skillCard("skill-top", skillChange("notes"));
    const nested = skillCard("skill-nested", skillChange("drafts"));
    const card: SubagentSegment = {
      id: "card",
      kind: "subagent",
      toolImageResults: [],
      name: "helper",
      agentType: null,
      task: "work",
      progressUpdates: [],
      result: null,
      isStreaming: false,
      endState: null,
      stopped: false,
      startedAt: null,
      durationMs: null,
      spawnToolCallId: null,
      parentId: null,
      workflowMeta: null,
      children: [nested],
    };
    const result = project([turn(1, [top, card])]).at(0);
    if (result === undefined || result.role !== "assistant") {
      throw new Error("expected projected assistant turn");
    }

    expect(result.segments.map((segment) => segment.id)).toEqual(["skill-top"]);
    expect(courierSkillChangesOf(result.segments[0])).toMatchObject([
      { ...top.skillChange, blockId: top.id },
      { ...nested.skillChange, blockId: nested.id },
    ]);
    expect(result.segments.every((segment) => isCourierLine(segment))).toBe(
      true,
    );
    expect(courierSkillChangesOf(top)).toBeNull();
    expect(courierSkillChangesOf(nested)).toBeNull();
    expect(isCourierLine(top)).toBe(false);
  });
});
