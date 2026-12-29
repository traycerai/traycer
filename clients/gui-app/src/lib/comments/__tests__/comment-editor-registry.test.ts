import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { ThreadAnchor } from "@/editor-core";
import {
  clearCommentEditorRegistryForTests,
  requestCommentThreadAnchorReveal,
  registerCommentEditor,
} from "@/lib/comments/comment-editor-registry";
import {
  showTiles,
  TEST_PANE_ID,
} from "@/lib/comments/__tests__/comment-tile-test-support";
import {
  markExplicitNestedFocusIntent,
  resetNestedFocusNavigationIntentsForTests,
} from "@/lib/nested-focus-navigation-intent";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const EPIC = "epic-a";
const ARTIFACT = "html-a";
const VIEW = "view-a";
const PLACE = { epicId: EPIC, artifactId: ARTIFACT, viewTabId: VIEW };

const editors: Editor[] = [];

function makeEditor(content: string): Editor {
  const editor = new Editor({
    extensions: [StarterKit, ThreadAnchor],
    content,
  });
  editors.push(editor);
  return editor;
}

function addThreadAnchor(editor: Editor, threadId: string): void {
  editor.view.dispatch(
    editor.state.tr.addMark(
      1,
      6,
      editor.schema.marks.threadAnchor.create({ threadId }),
    ),
  );
}

function activate(threadId: string | null): void {
  useCommentThreadsStore.getState().setActiveThread(EPIC, threadId);
}

function registerSurface(
  tileInstanceId: string,
  isOnScreen: boolean,
  reveal: (threadId: string) => boolean,
): () => void {
  return registerCommentEditor({
    epicId: EPIC,
    artifactId: ARTIFACT,
    tileInstanceId,
    isActive: true,
    isOnScreen,
    reveal,
  });
}

function registerEditor(tileInstanceId: string, editor: Editor): () => void {
  return registerCommentEditor({
    epicId: EPIC,
    artifactId: ARTIFACT,
    tileInstanceId,
    editor,
    isActive: true,
    isOnScreen: true,
  });
}

beforeEach(() => {
  useEpicCanvasStore.getState().openEpicTabWithId(VIEW, EPIC, "Task");
  showTiles(VIEW, ["A", "B"], "A");
});

afterEach(() => {
  clearCommentEditorRegistryForTests();
  resetNestedFocusNavigationIntentsForTests();
  useCommentThreadsStore.setState({ activeByEpicId: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  editors.splice(0).forEach((editor) => editor.destroy());
  vi.restoreAllMocks();
});

/** Tiles A and B show one artifact; A is in front as the thread is opened. */
type Step =
  | "ask"
  | "A ready"
  | "B ready"
  | "A ready off screen"
  | "A to front"
  | "B to front"
  | "person chooses a tile"
  | "thread closed"
  | "another thread opened"
  | "tile A closed"
  | "tile B closed"
  | "view closed"
  | "view back with A in front";

function run(steps: readonly Step[]): readonly Step[] {
  const shownAt: Step[] = [];
  const registered = new Map<string, () => void>();
  let current: Step = "ask";
  const ready = (tileInstanceId: string, isOnScreen: boolean): void => {
    registered.get(tileInstanceId)?.();
    registered.set(
      tileInstanceId,
      registerSurface(tileInstanceId, isOnScreen, () => {
        shownAt.push(current);
        return true;
      }),
    );
  };
  const canvas = () => useEpicCanvasStore.getState();
  const perform: Record<Step, () => void> = {
    ask: () => requestCommentThreadAnchorReveal(PLACE, "thread-a"),
    "A ready": () => ready("A", true),
    "B ready": () => ready("B", true),
    "A ready off screen": () => ready("A", false),
    "A to front": () => canvas().setActiveTileTab(VIEW, TEST_PANE_ID, "A"),
    "B to front": () => canvas().setActiveTileTab(VIEW, TEST_PANE_ID, "B"),
    "person chooses a tile": () => markExplicitNestedFocusIntent(EPIC, VIEW),
    "thread closed": () => activate(null),
    "another thread opened": () => activate("thread-b"),
    "tile A closed": () => canvas().closeCanvasTab(VIEW, TEST_PANE_ID, "A"),
    "tile B closed": () => canvas().closeCanvasTab(VIEW, TEST_PANE_ID, "B"),
    "view closed": () => {
      canvas().discardTabState(VIEW);
    },
    "view back with A in front": () => showTiles(VIEW, ["A", "B"], "A"),
  };
  activate("thread-a");
  for (const step of steps) {
    current = step;
    perform[step]();
  }
  return shownAt;
}

describe("which tile shows an opened thread's place", () => {
  it.each<{
    readonly steps: readonly Step[];
    readonly shownAt: readonly Step[];
  }>([
    {
      steps: ["ask", "B ready", "A ready", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: [
        "ask",
        "person chooses a tile",
        "B to front",
        "B ready",
        "A ready",
        "A to front",
        "A ready",
      ],
      shownAt: [],
    },
    {
      steps: [
        "ask",
        "B to front",
        "person chooses a tile",
        "B ready",
        "A ready",
        "A to front",
        "A ready",
      ],
      shownAt: [],
    },
    {
      steps: ["ask", "B ready", "person chooses a tile", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: ["ask", "B to front", "B ready", "A to front", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: ["ask", "A ready off screen", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: ["ask", "B ready", "thread closed", "A ready"],
      shownAt: [],
    },
    {
      steps: ["ask", "B ready", "another thread opened", "A ready"],
      shownAt: [],
    },
    {
      steps: [
        "ask",
        "B ready",
        "tile A closed",
        "tile B closed",
        "view back with A in front",
        "A ready",
      ],
      shownAt: [],
    },
    {
      steps: [
        "ask",
        "B ready",
        "view closed",
        "view back with A in front",
        "A ready",
      ],
      shownAt: [],
    },
    {
      steps: ["ask", "B ready", "A ready", "ask"],
      shownAt: ["A ready", "ask"],
    },
  ])("$steps", ({ steps, shownAt }) => {
    expect(run(steps)).toEqual(shownAt);
  });
});

describe("requestCommentThreadAnchorReveal", () => {
  it("scrolls the Markdown editor in the front tile, without selecting its anchor", () => {
    const behind = makeEditor("hello behind");
    const front = makeEditor("hello front");
    addThreadAnchor(behind, "thread-a");
    addThreadAnchor(front, "thread-a");
    front.commands.setTextSelection(7);
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    activate("thread-a");
    requestCommentThreadAnchorReveal(PLACE, "thread-a");

    registerEditor("B", behind);
    registerEditor("A", front);

    expect(
      scroll.mock.contexts.map((element) =>
        element instanceof Node ? front.view.dom.contains(element) : false,
      ),
    ).toEqual([true]);
    expect(front.state.selection.from).toBe(7);
    expect(front.state.selection.to).toBe(7);
  });

  it("keeps waiting while the front tile's editor has no such anchor", () => {
    const editor = makeEditor("hello world");
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    activate("thread-a");
    requestCommentThreadAnchorReveal(PLACE, "thread-a");
    registerEditor("A", editor);
    expect(scroll).not.toHaveBeenCalled();

    addThreadAnchor(editor, "thread-a");
    registerEditor("A", editor);

    expect(scroll).toHaveBeenCalledOnce();
  });

  it("attempts the reveal immediately when the view is already registered", () => {
    const reveal = vi.fn(() => true);
    registerSurface("A", true, reveal);
    activate("thread-a");

    requestCommentThreadAnchorReveal(PLACE, "thread-a");

    expect(reveal).toHaveBeenCalledExactlyOnceWith("thread-a");
  });

  it("is superseded by a later request for the same epic", () => {
    activate("thread-a");
    requestCommentThreadAnchorReveal(PLACE, "thread-a");
    activate("thread-b");
    requestCommentThreadAnchorReveal(PLACE, "thread-b");
    const reveal = vi.fn(() => true);

    registerSurface("A", true, reveal);

    expect(reveal).toHaveBeenCalledExactlyOnceWith("thread-b");
  });

  it("does not reveal for a view registered under another artifact", () => {
    activate("thread-a");
    requestCommentThreadAnchorReveal(PLACE, "thread-a");
    const reveal = vi.fn(() => true);

    registerCommentEditor({
      epicId: EPIC,
      artifactId: "other-artifact",
      tileInstanceId: "A",
      isActive: true,
      isOnScreen: true,
      reveal,
    });

    expect(reveal).not.toHaveBeenCalled();
  });
});
