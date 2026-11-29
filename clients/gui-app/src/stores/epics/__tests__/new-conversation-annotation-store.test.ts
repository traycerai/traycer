import { afterEach, describe, expect, it } from "vitest";
import { persistKey, STORE_KEYS } from "@/lib/persist";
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

  it("adds and removes cards against the committed task box when this window's view is stale", () => {
    const key = persistKey(STORE_KEYS.newConversationDraft);
    addNewConversationAnnotation("epic-1", record("a"));
    const local = useNewConversationModalStore.getState().draftPatchesByEpicId;
    addNewConversationAnnotation("epic-1", record("other-window"));
    addNewConversationAnnotation("epic-2", record("other-task"));
    const latest = localStorage.getItem(key);
    if (latest === null) throw new Error("expected stored task boxes");
    useNewConversationModalStore.setState({ draftPatchesByEpicId: local });
    localStorage.setItem(key, latest);

    removeNewConversationAnnotation("epic-1", "a");
    addNewConversationAnnotation("epic-1", record("mine"));

    expect(
      readNewConversationAnnotations("epic-1").map((card) => card.annotationId),
    ).toEqual(["other-window", "mine"]);
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toMatchObject({
      state: {
        draftPatchesByEpicId: {
          "epic-1": {
            browserAnnotations: [record("other-window"), record("mine")],
          },
          "epic-2": { browserAnnotations: [record("other-task")] },
        },
      },
    });
  });
});
