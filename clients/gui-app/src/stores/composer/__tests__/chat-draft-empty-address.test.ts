import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  insertAppMessageDraft,
  useAppMessageDraftName,
} from "../app-message-draft-store";
import { useComposerDraftStore } from "../composer-draft-store";
import { useInterviewDraftStore } from "../interview-draft-store";

const INTERVIEW_PREFIX = "traycer-gui-app:interview-drafts-by-task";
const NO_TASK: ChatDraftAddress = { epicId: "", chatId: "chat-1" };
const NO_CHAT: ChatDraftAddress = { epicId: "task-1", chatId: "" };

const TEXT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "typed" }] }],
};

const ANNOTATION = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-ann",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

function storedKeys(): ReadonlyArray<string> {
  const keys: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function reset(): void {
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
}

beforeEach(reset);
afterEach(reset);

describe.each([
  ["an empty task", NO_TASK],
  ["an empty chat", NO_CHAT],
])("a chat draft addressed with %s", (_name, address) => {
  it("is saved by no composer action, in the store or in storage, and throws nothing", () => {
    const composer = useComposerDraftStore.getState();

    expect(() => {
      composer.setSnapshot(address, TEXT, null);
      composer.replaceDraft(address, TEXT, null);
      composer.addBrowserAnnotation(address, ANNOTATION);
    }).not.toThrow();

    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(
      window.localStorage.getItem("traycer-gui-app:composer-drafts-by-task") ??
        "",
    ).not.toContain("typed");
  });

  it("is saved by no interview draft write, in the store or in storage", () => {
    expect(() => {
      useInterviewDraftStore
        .getState()
        .saveDraft(address, "block-1", { pageIndex: 0, answers: [] });
    }).not.toThrow();

    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(
      storedKeys().filter((key) => key.startsWith(INTERVIEW_PREFIX)),
    ).toEqual([]);
  });

  it("is saved by no app message, in the composer or in the app-message record", () => {
    expect(() => {
      insertAppMessageDraft(address, "an app", "hello");
    }).not.toThrow();

    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(
      renderHook(() => useAppMessageDraftName(address)).result.current,
    ).toBeNull();
  });
});
