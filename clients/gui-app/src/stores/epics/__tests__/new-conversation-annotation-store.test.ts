import { afterEach, describe, expect, it } from "vitest";
import { useNewConversationModalStore } from "../new-conversation-modal-store";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  readNewConversationAnnotations,
  addNewConversationAnnotation,
  removeNewConversationAnnotation,
} from "../new-conversation-annotation-store";

function record(annotationId: string): BrowserAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: "canvas-1",
      artifactTitle: "Canvas",
      boardPath: "boards/home.html",
      canvasPage: null,
    },
    capturedAt: 1,
    comment: "",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: null,
    imageHash: null,
    droppedElementCount: 0,
  };
}

afterEach(() => {
  useNewConversationModalStore.getState().resetForTests();
});

describe("the new-conversation draft cards", () => {
  it("keeps each epic's cards apart and removes one by id", () => {
    addNewConversationAnnotation("epic-1", record("a"));
    addNewConversationAnnotation("epic-1", record("b"));
    addNewConversationAnnotation("epic-2", record("c"));

    removeNewConversationAnnotation("epic-1", "a");

    expect(
      readNewConversationAnnotations("epic-1").map((r) => r.annotationId),
    ).toEqual(["b"]);
    expect(
      readNewConversationAnnotations("epic-2").map((r) => r.annotationId),
    ).toEqual(["c"]);
  });

  it("clears one epic and reads an unknown epic as empty", () => {
    addNewConversationAnnotation("epic-1", record("a"));
    addNewConversationAnnotation("epic-2", record("c"));

    useNewConversationModalStore.getState().clearDraft("epic-1");

    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
    expect(readNewConversationAnnotations("epic-2")).toHaveLength(1);
  });
});
