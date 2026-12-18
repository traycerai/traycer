import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import {
  courierDocumentTag,
  courierDocumentsListOrder,
} from "@/components/courier/courier-documents-rows";
import { withDocumentChanges } from "@/components/courier/courier-documents";
import {
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import type {
  ArtifactOperationSegment,
  ArtifactSegmentChange,
  ChatMessage,
  MessageSegment,
} from "@/stores/composer/chat-store";
import {
  courierDocumentChange,
  courierDocumentScene,
} from "./courier-document-test-support";

const BASE = new Date(2026, 11, 17, 10).getTime();

function operation(
  id: string,
  action: ArtifactOperationSegment["operation"],
  changedAt: number,
  change: ArtifactSegmentChange | null,
): ArtifactOperationSegment {
  return {
    id: `operation-${id}-${action}-${String(changedAt)}`,
    kind: "artifact_operation",
    operation: action,
    artifactKind: "ticket",
    artifactId: id,
    title: `Document ${id}`,
    change,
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

function project(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  return projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
    exchangePeers: new Map(),
  });
}

function documentsOf(row: ChatMessage) {
  const segment = row.segments.at(0);
  if (segment === undefined) throw new Error("expected document line segment");
  const documents = courierDocumentsOf(segment);
  if (documents === null) throw new Error("expected line document metadata");
  return documents.documents;
}

describe("Focused document list model", () => {
  it("folds the scene changes into counts, latest times and first-to-last diffs", () => {
    const documents = withDocumentChanges(
      [],
      [
        operation("db1", "update", BASE + 1, {
          beforeHash: "b-db1",
          afterHash: "a-db1",
        }),
        operation("db4", "update", BASE + 2, {
          beforeHash: "b-db4",
          afterHash: "a-db4",
        }),
        operation("db5", "update", BASE + 3, {
          beforeHash: "b-db5",
          afterHash: "a-db5-1",
        }),
        operation("cloud", "create", BASE + 4, {
          beforeHash: null,
          afterHash: "a-cloud",
        }),
        operation("db3", "update", BASE + 5, {
          beforeHash: "b-db3",
          afterHash: "a-db3",
        }),
        operation("db5", "update", BASE + 6, {
          beforeHash: "a-db5-1",
          afterHash: "a-db5-2",
        }),
        operation("db5", "update", BASE + 7, {
          beforeHash: "a-db5-2",
          afterHash: "a-db5-3",
        }),
      ],
    );
    expect(documents.map((document) => document.artifactId)).toEqual([
      "db1",
      "db4",
      "db5",
      "cloud",
      "db3",
    ]);
    const db5 = documents.find((document) => document.artifactId === "db5");
    if (db5 === undefined) throw new Error("expected DB5 change");
    expect(db5).toMatchObject({
      changes: 3,
      changedAt: BASE + 7,
      diff: { beforeHash: "b-db5", afterHash: "a-db5-3" },
    });

    const uncaptured = withDocumentChanges(
      [],
      [operation("uncaptured", "update", BASE + 8, null)],
    ).at(0);
    if (uncaptured === undefined) throw new Error("expected uncaptured change");
    expect(uncaptured.diff).toBeNull();
  });

  it("keeps the joined diff across a later turn and clears it for an uncaptured change", () => {
    const first = project([
      turn(1, [
        operation("db5", "update", BASE + 1, {
          beforeHash: "b-db5",
          afterHash: "a-db5-1",
        }),
        operation("db4", "update", BASE + 2, {
          beforeHash: "b-db4",
          afterHash: "a-db4-1",
        }),
      ]),
    ]).at(0);
    const later = project([
      turn(2, [
        operation("db5", "update", BASE + 3, {
          beforeHash: "a-db5-1",
          afterHash: "a-db5-2",
        }),
        operation("db5", "update", BASE + 4, {
          beforeHash: "a-db5-2",
          afterHash: "a-db5-3",
        }),
        operation("db4", "update", BASE + 5, null),
      ]),
    ]).at(0);
    if (first === undefined || later === undefined) {
      throw new Error("expected projected turns");
    }
    const joined = joinCourierLinesAcrossRows([first, later], () => true).at(0);
    if (joined === undefined) throw new Error("expected joined document line");
    const documents = documentsOf(joined);
    const db5 = documents.find((document) => document.artifactId === "db5");
    const db4 = documents.find((document) => document.artifactId === "db4");
    if (db5 === undefined || db4 === undefined) {
      throw new Error("expected both joined documents");
    }
    expect(db5).toMatchObject({
      changes: 3,
      changedAt: BASE + 4,
      diff: { beforeHash: "b-db5", afterHash: "a-db5-3" },
    });
    expect(db4).toMatchObject({ changes: 2, changedAt: BASE + 5, diff: null });
  });

  it("drops the whole diff when any operation in a run is missing a required hash", () => {
    const fullEdit = (beforeHash: string, afterHash: string) => ({
      beforeHash,
      afterHash,
    });
    const incomplete = (where: "first" | "middle" | "last") => {
      const operations = [
        operation("doc", "update", BASE + 1, fullEdit("a", "b")),
        operation("doc", "update", BASE + 2, fullEdit("b", "c")),
        operation("doc", "update", BASE + 3, fullEdit("c", "d")),
      ];
      const missingIndex = { first: 0, middle: 1, last: 2 }[where];
      operations[missingIndex] = operation(
        "doc",
        "update",
        BASE + missingIndex + 1,
        { beforeHash: where === "middle" ? "b" : null, afterHash: null },
      );
      return withDocumentChanges([], operations).at(0);
    };

    for (const where of ["first", "middle", "last"] as const) {
      const result = incomplete(where);
      expect(result?.diff, `${where} operation`).toBeNull();
    }
    for (const where of ["first", "middle", "last"] as const) {
      const missingIndex = { first: 0, middle: 1, last: 2 }[where];
      const changes: ArtifactSegmentChange[] = [
        { beforeHash: "a", afterHash: "b" },
        { beforeHash: "b", afterHash: "c" },
        { beforeHash: "c", afterHash: "d" },
      ];
      changes[missingIndex] = {
        beforeHash: where === "middle" ? "b" : null,
        afterHash: null,
      };
      const projected = changes.map((change, index) =>
        project([
          turn(index + 5, [
            operation("joined-capture", "update", BASE + index + 10, change),
          ]),
        ]).at(0),
      );
      const rows = projected.filter((row) => row !== undefined);
      expect(rows).toHaveLength(3);
      const joined = joinCourierLinesAcrossRows(rows, () => true);
      const joinedRow = joined.at(0);
      if (joinedRow === undefined)
        throw new Error("expected joined change rows");
      expect(
        documentsOf(joinedRow).at(0)?.diff,
        `${where} joined operation`,
      ).toBeNull();
    }
    const afterOnly = withDocumentChanges(
      [],
      [
        operation("after-only", "update", BASE + 4, {
          beforeHash: null,
          afterHash: "d",
        }),
      ],
    ).at(0);
    expect(afterOnly?.diff).toBeNull();
    const createWithoutAfter = withDocumentChanges(
      [],
      [
        operation("create", "create", BASE + 5, {
          beforeHash: null,
          afterHash: null,
        }),
      ],
    ).at(0);
    expect(createWithoutAfter?.diff).toBeNull();
    const deleteWithoutBefore = withDocumentChanges(
      [],
      [
        operation("delete", "delete", BASE + 6, {
          beforeHash: null,
          afterHash: null,
        }),
      ],
    ).at(0);
    expect(deleteWithoutBefore?.diff).toBeNull();
  });

  it("keeps a missing capture null through a later turn join", () => {
    const before = project([
      turn(3, [
        operation("joined", "update", BASE + 1, {
          beforeHash: "a",
          afterHash: "b",
        }),
      ]),
    ]).at(0);
    const after = project([
      turn(4, [
        operation("joined", "update", BASE + 2, {
          beforeHash: null,
          afterHash: "c",
        }),
      ]),
    ]).at(0);
    if (before === undefined || after === undefined)
      throw new Error("expected projected turns");
    const joined = joinCourierLinesAcrossRows([before, after], () => true).at(
      0,
    );
    if (joined === undefined) throw new Error("expected joined line");
    expect(documentsOf(joined).at(0)?.diff).toBeNull();
  });

  it("orders the scene and tags each change", () => {
    const documents = [
      ...courierDocumentScene(BASE),
      courierDocumentChange({
        artifactId: "deleted",
        artifactKind: "ticket",
        title: "Removed",
        change: "deleted",
        changes: 1,
        changedAt: BASE + 12,
        diff: null,
      }),
    ];
    const ordered = courierDocumentsListOrder(documents);
    expect(ordered.map((document) => document.artifactId)).toEqual([
      "cloud",
      "db5",
      "db3",
      "db4",
      "db1",
      "deleted",
    ]);
    expect(ordered.map(courierDocumentTag)).toEqual([
      "New",
      "3 edits",
      "Edited",
      "Edited",
      "Edited",
      "Deleted",
    ]);
    expect(
      courierDocumentsListOrder([
        courierDocumentChange({
          artifactId: "created-first",
          artifactKind: "ticket",
          title: "First",
          change: "created",
          changes: 1,
          changedAt: BASE + 2,
          diff: null,
        }),
        courierDocumentChange({
          artifactId: "created-second",
          artifactKind: "ticket",
          title: "Second",
          change: "created",
          changes: 1,
          changedAt: BASE + 1,
          diff: null,
        }),
      ]).map((document) => document.artifactId),
    ).toEqual(["created-first", "created-second"]);
  });
});
