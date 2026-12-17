import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  computeStableTranscriptListRows,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
  type StableTranscriptListRowsState,
} from "@/components/chat/chat-stable-rows";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import {
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type {
  ArtifactOperationSegment,
  ChatMessage,
  MessageSegment,
} from "@/stores/composer/chat-store";

const BASE = new Date(2026, 11, 16, 10).getTime();

function operation(
  id: string,
  action: ArtifactOperationSegment["operation"],
  changedAt: number,
): ArtifactOperationSegment {
  return {
    id: `operation-${id}-${action}`,
    kind: "artifact_operation",
    operation: action,
    artifactKind: "ticket",
    artifactId: id,
    title: `Document ${id}`,
    change: null,
    changedAt,
  };
}

function turn(
  index: number,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", BASE + index * 60_000),
    completedAt: BASE + index * 60_000 + 10,
    segments: [...segments],
  };
}

function projectedTurn(
  index: number,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  const row = projectCourierTranscript({
    messages: [turn(index, segments)],
    judgingApprovalIds: new Set(),
    exchangePeers: new Map(),
  }).at(0);
  if (row === undefined) throw new Error("expected projected turn");
  return row;
}

function rows(messages: ReadonlyArray<ChatMessage>) {
  return transcriptListRows({
    window: null,
    rendered: messages,
    splitLongTurns: true,
    oldHistory: null,
  });
}

function stableRows(
  messages: ReadonlyArray<ChatMessage>,
  previous: StableTranscriptListRowsState,
): StableTranscriptListRowsState {
  return computeStableTranscriptListRows(rows(messages), previous);
}

function hydratedModel(state: StableTranscriptListRowsState): ChatMessage {
  const row = state.result.at(0);
  if (row === undefined) throw new Error("expected stable transcript row");
  if (row.kind !== "hydrated") {
    throw new Error("expected hydrated transcript row");
  }
  return row.model;
}

function lineIds(row: ChatMessage): ReadonlyArray<string> {
  const segment = row.segments.at(-1);
  if (segment === undefined) throw new Error("expected document line");
  const documents = courierDocumentsOf(segment);
  if (documents === null) throw new Error("expected document line metadata");
  return documents.documents.map((document) => document.artifactId);
}

describe("stable list rows after document lines join from a later turn", () => {
  it("replaces the joined model when a later turn adds a document", () => {
    const first = projectedTurn(1, [operation("first", "update", BASE + 1)]);
    const later = projectedTurn(2, [operation("second", "update", BASE + 2)]);
    const before = stableRows(
      joinCourierLinesAcrossRows([first, later], () => true),
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const grownLater = projectedTurn(2, [
      operation("second", "update", BASE + 2),
      operation("new", "update", BASE + 3),
    ]);
    const after = stableRows(
      joinCourierLinesAcrossRows([first, grownLater], () => true),
      before,
    );
    const beforeModel = hydratedModel(before);
    const afterModel = hydratedModel(after);
    expect(afterModel).not.toBe(beforeModel);
    expect(lineIds(afterModel)).toEqual(["first", "second", "new"]);
  });

  it("removes a created-then-deleted document from the joined model", () => {
    const first = projectedTurn(1, [operation("first", "update", BASE + 1)]);
    const createdLater = projectedTurn(2, [
      operation("temporary", "create", BASE + 2),
      operation("retained", "update", BASE + 3),
    ]);
    const created = stableRows(
      joinCourierLinesAcrossRows([first, createdLater], () => true),
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const deletedLater = projectedTurn(2, [
      operation("temporary", "create", BASE + 2),
      operation("temporary", "delete", BASE + 4),
      operation("retained", "update", BASE + 3),
    ]);
    const removed = stableRows(
      joinCourierLinesAcrossRows([first, deletedLater], () => true),
      created,
    );
    const createdModel = hydratedModel(created);
    const removedModel = hydratedModel(removed);
    expect(removedModel).not.toBe(createdModel);
    expect(lineIds(removedModel)).toEqual(["first", "retained"]);
  });

  it("keeps a create and edit through three turns until the created document is deleted", () => {
    const first = projectedTurn(1, [
      operation("created", "create", BASE + 60_001),
      operation("created", "update", BASE + 60_002),
      operation("retained", "update", BASE + 60_003),
    ]);
    const second = projectedTurn(2, [
      operation("created", "update", BASE + 120_001),
    ]);
    const third = projectedTurn(3, [
      operation("created", "delete", BASE + 180_001),
    ]);
    const firstTwo = stableRows(
      joinCourierLinesAcrossRows([first, second], () => true),
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const allThree = stableRows(
      joinCourierLinesAcrossRows([first, second, third], () => true),
      firstTwo,
    );
    const model = hydratedModel(allThree);
    expect(lineIds(model)).toEqual(["retained"]);
  });
});
