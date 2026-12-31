import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import * as Y from "yjs";
import { startCommentDraft } from "@/lib/comments/start-comment-draft";
import type { DraftRange } from "@/stores/comments/comment-threads-store";
import {
  DEFAULT_LEFT_PANEL_ID,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTabsStore } from "@/stores/tabs/store";

const editors: Editor[] = [];

function makeEditor(content: string): Editor {
  const editor = new Editor({
    extensions: [StarterKit],
    content,
  });
  editors.push(editor);
  return editor;
}

function resetLeftPanelStore(): void {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
    commentsPanelRevealedByTabId: {},
    localRootCreatePendingByEpicPanel: {},
    acknowledgedRootCreatePendingByEpicPanel: {},
    chatFilterByEpicId: {},
  });
  useMobileTaskPanelStore.setState({ openTabId: null, openedFrom: null });
  useTabsStore.setState({ items: [], activeItemId: null });
}

beforeEach(resetLeftPanelStore);

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  resetLeftPanelStore();
});

describe("startCommentDraft", () => {
  it("stores the selected range with the owning tile and artifact", () => {
    const editor = makeEditor("hello world");
    const bodyDoc = new Y.Doc();
    editor.commands.setTextSelection({ from: 1, to: 6 });

    const drafts: Array<DraftRange | null> = [];
    const result = startCommentDraft(
      editor,
      {
        epicId: "epic-a",
        tabId: "tab-a",
        tileId: "tile-a",
        artifactId: "spec-a",
        bodyDoc,
      },
      (_epicId, draft) => {
        drafts.push(draft);
      },
    );

    expect(result.started).toBe(true);
    expect(drafts).toHaveLength(1);
    const captured = drafts[0];
    if (captured === null) throw new Error("the draft was cleared, not stored");
    expect(captured.draftId.length).toBeGreaterThan(0);
    expect(captured).toMatchObject({
      tileId: "tile-a",
      artifactId: "spec-a",
      bodyDoc,
      from: 1,
      to: 6,
      quotedText: "hello",
    });
    expect(typeof captured.bodyEditor).toBe("symbol");
    expect(useLeftPanelStore.getState().getActivePanelId("tab-a")).toBe(
      "comments",
    );
    expect(useLeftPanelStore.getState().getActivePanelId("tab-b")).toBe(
      DEFAULT_LEFT_PANEL_ID,
    );
  });

  it("does not create a draft for a collapsed selection", () => {
    const editor = makeEditor("hello world");
    editor.commands.setTextSelection(1);

    let called = false;
    const result = startCommentDraft(
      editor,
      {
        epicId: "epic-a",
        tabId: "tab-a",
        tileId: "tile-a",
        artifactId: "spec-a",
        bodyDoc: new Y.Doc(),
      },
      () => {
        called = true;
      },
    );

    expect(result).toEqual({ started: false, draft: null });
    expect(called).toBe(false);
  });

  it("selects the Comments panel without opening the modal drawer or forcing ungrouped expansion in side-by-side mode", () => {
    useTabsStore.setState({
      items: [
        {
          kind: "split",
          id: "split-1",
          left: { kind: "tab", ref: { kind: "epic", id: "tab-a" } },
          right: { kind: "tab", ref: { kind: "epic", id: "tab-b" } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      activeItemId: "split-1",
    });
    useLeftPanelStore.getState().setMainCollapsed("tab-a", true);

    const editor = makeEditor("hello world");
    const bodyDoc = new Y.Doc();
    editor.commands.setTextSelection({ from: 1, to: 6 });

    const result = startCommentDraft(
      editor,
      {
        epicId: "epic-a",
        tabId: "tab-a",
        tileId: "tile-a",
        artifactId: "spec-a",
        bodyDoc,
      },
      () => undefined,
    );

    expect(result.started).toBe(true);
    expect(useLeftPanelStore.getState().getActivePanelId("tab-a")).toBe(
      "comments",
    );
    expect(useLeftPanelStore.getState().isCommentsPanelRevealed("tab-a")).toBe(
      true,
    );
    expect(useLeftPanelStore.getState().isMainCollapsed("tab-a")).toBe(true);
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
  });
});
