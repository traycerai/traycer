import { afterEach, describe, expect, it } from "vitest";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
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
  it("does not attach a stale window's card to a replacement task draft", () => {
    const epicId = "epic-1";
    addNewConversationAnnotation(epicId, record("original-card"));
    const prior =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    if (prior === undefined)
      throw new Error("expected the original task draft");
    const key = persistKey(STORE_KEYS.newConversationDraft);
    const replacement = JSON.stringify({
      state: {
        draftPatchesByEpicId: {
          [epicId]: {
            ...prior,
            draftId: "replacement-draft",
            browserAnnotations: [record("its-own-card")],
          },
        },
      },
      version: 0,
    });
    localStorage.setItem(key, replacement);
    addNewConversationAnnotation(epicId, record("stale-card"));
    removeNewConversationAnnotation(epicId, "original-card");
    expect(localStorage.getItem(key)).toBe(replacement);
    expect(readNewConversationAnnotations(epicId)).toEqual([
      record("original-card"),
    ]);
  });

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
