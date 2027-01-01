import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory } from "@tanstack/react-router";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import {
  buildArtifactExtensions,
  deriveCollabUser,
  ThreadAnchor,
} from "@/editor-core";
import {
  attachedElement,
  canvasElement,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import {
  awaitedAttachedComment,
  clearCommentEditorRegistryForTests,
  countTurn,
  endLookUpsOf,
  finishAttachedComment,
  isStillAt,
  requestAttachedCommentReveal,
  requestCommentThreadAnchorReveal,
  registerCommentEditor,
  startAttachedCommentLookUp,
  type AttachedBoardReveal,
  type AttachedCommentPlace,
  watchReader,
} from "@/lib/comments/comment-editor-registry";
import { textSelection } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { useCanvasSelectionStore } from "@/components/canvas-artifact/canvas-selection-store";
import {
  personChoosesTile,
  canvasOfTiles,
  showTiles,
  TEST_PANE_ID,
} from "@/lib/comments/__tests__/comment-tile-test-support";
import * as mobileLayoutForm from "@/hooks/ui/use-mobile-layout-form";
import type { ChatPlacementAuthority } from "@/lib/chats/chat-placement-authority";
import { executeTileOpen } from "@/lib/canvas/tile-open/execute-tile-open";
import type { TileOpenPlan } from "@/lib/canvas/tile-open/intent";
import {
  navigateNestedFocus,
  type PrepareNestedFocusTarget,
} from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { observeNestedFocusTraversals } from "@/lib/nested-focus-history-traversal";
import { resetNestedFocusNavigationIntentsForTests } from "@/lib/nested-focus-navigation-intent";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  group,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";

const EPIC = "epic-a";
const ARTIFACT = "html-a";
const VIEW = "view-a";
const PLACE = {
  epicId: EPIC,
  artifactId: ARTIFACT,
  viewTabId: VIEW,
  tileInstanceId: "A",
};

const editors: Editor[] = [];
const documents: Array<{ readonly doc: Y.Doc; readonly awareness: Awareness }> =
  [];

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

/** An editor on its own copy of a shared text. */
function makeSharedEditor(from: Y.Doc | null): {
  readonly editor: Editor;
  readonly doc: Y.Doc;
} {
  const doc = new Y.Doc();
  if (from !== null) Y.applyUpdate(doc, Y.encodeStateAsUpdate(from));
  const awareness = new Awareness(doc);
  documents.push({ doc, awareness });
  const editor = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment: doc.getXmlFragment("default"),
      awareness,
      user: deriveCollabUser({
        userName: "Tester",
        email: "tester@example.invalid",
      }),
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  });
  editors.push(editor);
  return { editor, doc };
}

/** A text on this computer, and another person's mark still to arrive in it. */
function sharedText(): {
  readonly editor: Editor;
  readonly markArrives: () => void;
} {
  const theirs = makeSharedEditor(null);
  theirs.editor.commands.setContent({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "hello world" }] },
    ],
  });
  const mine = makeSharedEditor(theirs.doc);
  return {
    editor: mine.editor,
    markArrives: () => {
      addThreadAnchor(theirs.editor, "thread-a");
      Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(theirs.doc));
    },
  };
}

/** A gesture of the person's that goes to a tile of the view. */
function choose(
  prepare: PrepareNestedFocusTarget,
  provenance: "user" | "automatic",
): NestedFocusTarget | null {
  return navigateNestedFocus(
    {
      history: createMemoryHistory(),
      navigate: vi.fn(),
      getLocation: () => ({ pathname: "/", search: {} }),
    },
    { epicId: EPIC, tabId: VIEW },
    prepare,
    provenance,
  );
}

/** The person goes Back in the history to an entry that names this tile. */
function goBackTo(tileInstanceId: string): void {
  const view = `/epics/${EPIC}/${VIEW}`;
  const history = createMemoryHistory({
    initialEntries: [
      `${view}?focusPaneId=${TEST_PANE_ID}&focusTileInstanceId=${tileInstanceId}`,
      view,
    ],
  });
  const stop = observeNestedFocusTraversals(history);
  history.back();
  stop();
}

beforeEach(() => {
  useEpicCanvasStore.getState().openEpicTabWithId(VIEW, EPIC, "Task");
  showTiles(VIEW, ["A", "B"], "A");
});

afterEach(() => {
  clearCommentEditorRegistryForTests();
  resetNestedFocusNavigationIntentsForTests();
  useCommentThreadsStore.setState({ activeByEpicId: {} });
  useCanvasSelectionStore.getState().clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  editors.splice(0).forEach((editor) => editor.destroy());
  documents.splice(0).forEach(({ doc, awareness }) => {
    awareness.destroy();
    doc.destroy();
  });
  vi.restoreAllMocks();
});

/**
 * Tiles A and B show one artifact; A is in front as the thread is opened, and
 * "ask" names it.
 */
type Step =
  | "ask"
  | "ask in B"
  | "A ready"
  | "B ready"
  | "A ready off screen"
  | "A to front"
  | "B to front"
  | "person chooses A"
  | "person chooses B"
  | "person closes B"
  | "a choice that leads to no tile"
  | "Back to an entry naming A"
  | "Back to an entry naming B"
  | "thread closed"
  | "another thread opened"
  | "tile A closed"
  | "tile B closed"
  | "view closed"
  | "view back with A in front"
  | "B on a phone's second side"
  | "another tile takes the second side"
  | "second side closed";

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
  const second = (instanceId: string): void =>
    canvas().setMobileSecondaryTile(VIEW, { instanceId, transient: false });
  const perform: Record<Step, () => void> = {
    ask: () => requestCommentThreadAnchorReveal(PLACE, "thread-a"),
    "ask in B": () =>
      requestCommentThreadAnchorReveal(
        { ...PLACE, tileInstanceId: "B" },
        "thread-a",
      ),
    "A ready": () => ready("A", true),
    "B ready": () => ready("B", true),
    "A ready off screen": () => ready("A", false),
    "A to front": () => canvas().setActiveTileTab(VIEW, TEST_PANE_ID, "A"),
    "B to front": () => canvas().setActiveTileTab(VIEW, TEST_PANE_ID, "B"),
    "person chooses A": () => personChoosesTile(EPIC, VIEW, "A"),
    "person chooses B": () => personChoosesTile(EPIC, VIEW, "B"),
    "person closes B": () =>
      choose(
        () =>
          canvas().prepareCloseCanvasTabFocusTarget(VIEW, TEST_PANE_ID, "B"),
        "user",
      ),
    "a choice that leads to no tile": () => choose(() => null, "user"),
    "Back to an entry naming A": () => goBackTo("A"),
    "Back to an entry naming B": () => goBackTo("B"),
    "thread closed": () => activate(null),
    "another thread opened": () => activate("thread-b"),
    "tile A closed": () => canvas().closeCanvasTab(VIEW, TEST_PANE_ID, "A"),
    "tile B closed": () => canvas().closeCanvasTab(VIEW, TEST_PANE_ID, "B"),
    "view closed": () => {
      canvas().discardTabState(VIEW);
    },
    "view back with A in front": () => showTiles(VIEW, ["A", "B"], "A"),
    "B on a phone's second side": () => second("B"),
    "another tile takes the second side": () => {
      showTiles(VIEW, ["A", "B", "C"], "A");
      second("C");
    },
    "second side closed": () => canvas().setMobileSecondaryTile(VIEW, null),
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
      steps: ["ask", "person chooses B", "A to front", "A ready"],
      shownAt: [],
    },
    {
      steps: ["ask", "B to front", "person chooses B", "A to front", "A ready"],
      shownAt: [],
    },
    {
      steps: ["ask", "B ready", "person chooses A", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: ["ask", "B to front", "B ready", "A to front", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: [
        "ask",
        "person chooses A",
        "B to front",
        "B ready",
        "A to front",
        "A ready",
      ],
      shownAt: ["A ready"],
    },
    {
      steps: ["ask", "B to front", "person chooses A", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: ["ask", "B to front", "person closes B", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: [
        "ask",
        "B to front",
        "tile A closed",
        "view back with A in front",
        "A ready",
      ],
      shownAt: [],
    },
    {
      steps: ["ask", "a choice that leads to no tile", "A ready"],
      shownAt: ["A ready"],
    },
    {
      steps: ["ask", "Back to an entry naming B", "A ready"],
      shownAt: [],
    },
    {
      steps: [
        "ask",
        "Back to an entry naming A",
        "B to front",
        "A to front",
        "A ready",
      ],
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
    {
      steps: ["another thread opened", "ask", "A ready"],
      shownAt: [],
    },
    {
      steps: ["ask in B", "A ready", "B ready"],
      shownAt: ["B ready"],
    },
    {
      steps: ["ask in B", "person chooses B", "B ready"],
      shownAt: ["B ready"],
    },
    {
      steps: ["ask in B", "person chooses A", "B ready"],
      shownAt: [],
    },
    {
      steps: [
        "ask in B",
        "tile B closed",
        "view back with A in front",
        "B ready",
      ],
      shownAt: [],
    },
    {
      steps: ["ask in B", "tile A closed", "B ready"],
      shownAt: ["B ready"],
    },
    {
      steps: [
        "B on a phone's second side",
        "ask in B",
        "second side closed",
        "B ready",
      ],
      shownAt: [],
    },
    {
      steps: [
        "B on a phone's second side",
        "ask in B",
        "another tile takes the second side",
        "B on a phone's second side",
        "B ready",
      ],
      shownAt: [],
    },
    {
      // Closing the first side brings the second to the front, then clears it.
      steps: [
        "B on a phone's second side",
        "ask in B",
        "person chooses B",
        "second side closed",
        "B ready",
      ],
      shownAt: ["B ready"],
    },
    {
      steps: [
        "B on a phone's second side",
        "ask",
        "another tile takes the second side",
        "second side closed",
        "A ready",
      ],
      shownAt: ["A ready"],
    },
  ])("$steps", ({ steps, shownAt }) => {
    expect(run(steps)).toEqual(shownAt);
  });
});

describe("an open by a chat's address, while a place is waited for", () => {
  const authority: ChatPlacementAuthority = {
    address: { epicId: EPIC, chatId: "chat-b", hostId: "host-test" },
    token: null,
    isCurrent: () => true,
    allows: () => true,
  };
  const chat = makeOpenableNodeRef({
    id: "chat-b",
    instanceId: "chat-tile",
    type: "chat",
    name: "Chat",
    hostId: "host-test",
  });

  it.each<{
    readonly opens: string;
    readonly plan: TileOpenPlan;
    readonly shown: number;
  }>([
    {
      opens: "lands on the chat",
      plan: {
        kind: "focus-existing",
        tabId: VIEW,
        paneId: TEST_PANE_ID,
        instanceId: "chat-tile",
        promote: false,
      },
      shown: 0,
    },
    {
      opens: "stays in the background",
      plan: {
        kind: "open-in-pane",
        tabId: VIEW,
        paneId: TEST_PANE_ID,
        mode: "background",
        index: null,
      },
      shown: 1,
    },
  ])("shows it $shown times after the open $opens", ({ plan, shown }) => {
    const canvas = useEpicCanvasStore.getState();
    canvas.openTileInTab(VIEW, chat);
    canvas.setActiveTileTab(VIEW, TEST_PANE_ID, "A");
    activate("thread-a");
    requestCommentThreadAnchorReveal(PLACE, "thread-a");

    executeTileOpen({
      plan,
      node: chat,
      source: "direct_ui",
      store: useEpicCanvasStore.getState(),
      navigateNested: (_epicId, _tabId, prepare, provenance) => {
        if (typeof provenance !== "string") throw new Error("expected an open");
        return choose(prepare, provenance);
      },
      epicId: EPIC,
      pipOrigin: "manual",
      provenance: "user",
      adoptHtmlVersion: false,
      addressAuthority: authority,
    });
    canvas.setActiveTileTab(VIEW, TEST_PANE_ID, "A");
    const reveal = vi.fn(() => true);
    registerSurface("A", true, reveal);

    expect(reveal).toHaveBeenCalledTimes(shown);
  });
});

describe("requestCommentThreadAnchorReveal", () => {
  it("scrolls the Markdown editor in the named tile, without selecting its anchor", () => {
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

  it("keeps waiting while the named tile's editor has no such anchor", () => {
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

  const spyOnScrolls = () =>
    vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);

  it("scrolls to another person's mark as soon as it arrives in the text", () => {
    const text = sharedText();
    const scroll = spyOnScrolls();
    activate("thread-a");
    requestCommentThreadAnchorReveal(PLACE, "thread-a");
    registerEditor("A", text.editor);
    expect(scroll).not.toHaveBeenCalled();

    text.markArrives();

    expect(
      scroll.mock.contexts.map((element) =>
        element instanceof Node
          ? text.editor.view.dom.contains(element)
          : false,
      ),
    ).toEqual([true]);
  });

  it("stays still when surfaces of other places register after a mark that did not arrive", () => {
    const text = sharedText();
    const scroll = spyOnScrolls();
    activate("thread-a");
    requestCommentThreadAnchorReveal(PLACE, "thread-a");
    registerEditor("A", text.editor);

    addThreadAnchor(text.editor, "thread-a");
    registerCommentEditor({
      epicId: EPIC,
      artifactId: "other-artifact",
      tileInstanceId: "A",
      isActive: true,
      isOnScreen: true,
      reveal: () => false,
    });
    registerSurface("B", true, () => false);

    expect(scroll).not.toHaveBeenCalled();
  });

  it.each(["wheel", "pointerdown", "keydown"])(
    "no longer moves the text once the person uses it: %s",
    (use) => {
      const text = sharedText();
      const scroll = spyOnScrolls();
      activate("thread-a");
      requestCommentThreadAnchorReveal(PLACE, "thread-a");
      const unregister = registerEditor("A", text.editor);

      text.editor.view.dom.dispatchEvent(new Event(use));
      text.markArrives();
      unregister();
      registerEditor("A", text.editor);

      expect(scroll).not.toHaveBeenCalled();
    },
  );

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

describe("watchReader", () => {
  const openThreadIn = (tileInstanceId: string): void =>
    requestCommentThreadAnchorReveal({ ...PLACE, tileInstanceId }, "thread-a");
  const selection = () => useCanvasSelectionStore.getState();

  it.each<{
    readonly since: string;
    readonly run: () => void;
    readonly acted: boolean;
  }>([
    { since: "nothing", run: () => undefined, acted: false },
    {
      since: "a pick",
      run: () => selection().pick(textSelection(null, {})),
      acted: true,
    },
    {
      since: "a thread opened here",
      run: () => openThreadIn("A"),
      acted: true,
    },
    {
      since: "a thread opened in another tile",
      run: () => openThreadIn("B"),
      acted: true,
    },
    {
      since: "an attached comment opened",
      run: () =>
        requestAttachedCommentReveal(PLACE, {
          boardPath: "about.html",
          element: attachedElement({}),
          servedSha256: null,
        }),
      acted: true,
    },
    { since: "a turn of what is on show", run: countTurn, acted: true },
    {
      since: "a turn taken back",
      run: () => {
        countTurn();
        countTurn();
      },
      acted: true,
    },
    {
      since: "another tile chosen",
      run: () => personChoosesTile(EPIC, VIEW, "B"),
      acted: true,
    },
    {
      since: "this tile chosen again",
      run: () => personChoosesTile(EPIC, VIEW, "A"),
      acted: false,
    },
    // The app's own selecting, which must not cancel what the reader asked for.
    {
      since: "the app outlining a comment's element",
      run: () => selection().selectCommented(Symbol(), textSelection(null, {})),
      acted: false,
    },
    {
      since: "the app selecting an opened thread's element",
      run: () => selection().select(textSelection(null, {})),
      acted: false,
    },
  ])("answers $acted after $since", ({ run: readerDoes, acted }) => {
    const hasActed = watchReader(PLACE);
    expect(hasActed()).toBe(false);

    readerDoes();

    expect(hasActed()).toBe(acted);
  });
});

describe("requestAttachedCommentReveal", () => {
  const ON_ELEMENT: AttachedCommentPlace = {
    boardPath: "about.html",
    element: attachedElement({}),
    servedSha256: null,
  };
  const ON_BOARD: AttachedCommentPlace = {
    boardPath: "about.html",
    element: null,
    servedSha256: null,
  };
  const ARTIFACT_PLACE = { epicId: EPIC, artifactId: ARTIFACT };

  /** A surface that answers `answer`, and the places it was asked to show. */
  function attachedSurface(
    tileInstanceId: string,
    isOnScreen: boolean,
    answer: AttachedBoardReveal,
  ) {
    const revealAttached = vi.fn<
      (place: AttachedCommentPlace) => AttachedBoardReveal
    >(() => answer);
    const unregister = registerCommentEditor({
      ...ARTIFACT_PLACE,
      tileInstanceId,
      isActive: true,
      isOnScreen,
      reveal: () => false,
      revealAttached,
    });
    return { revealAttached, unregister };
  }

  const awaitedInA = () => awaitedAttachedComment(ARTIFACT_PLACE, "A");
  const lookUp = (within: ReadonlyArray<AbortSignal>) =>
    startAttachedCommentLookUp(
      {
        epicId: EPIC,
        viewTabId: VIEW,
        artifactId: ARTIFACT,
        annotationId: "comment-a",
      },
      within,
    );

  it("asks only the named tile's surface once it is on screen, until it no longer waits", () => {
    requestAttachedCommentReveal(PLACE, ON_ELEMENT);

    const other = attachedSurface("B", true, "shown");
    const hidden = attachedSurface("A", false, "shown");
    expect(other.revealAttached).not.toHaveBeenCalled();
    expect(hidden.revealAttached).not.toHaveBeenCalled();
    hidden.unregister();

    const waiting = attachedSurface("A", true, "waits");
    expect(waiting.revealAttached).toHaveBeenCalledExactlyOnceWith(ON_ELEMENT);
    waiting.unregister();
    const gone = attachedSurface("A", true, "gone");
    expect(gone.revealAttached).toHaveBeenCalledExactlyOnceWith(ON_ELEMENT);
    gone.unregister();

    expect(
      attachedSurface("A", true, "shown").revealAttached,
    ).not.toHaveBeenCalled();
    expect(awaitedInA()).toBeNull();
  });

  it("gives the element's place to that tile alone, from the board being shown until it is done", () => {
    requestAttachedCommentReveal(PLACE, ON_ELEMENT);
    expect(awaitedInA()).toBeNull();

    attachedSurface("A", true, "shown").unregister();

    const awaited = awaitedInA();
    expect(awaited?.place).toEqual(ON_ELEMENT);
    expect(awaitedAttachedComment(ARTIFACT_PLACE, "B")).toBeNull();
    // The board is in view by now, and is not brought there a second time.
    expect(
      attachedSurface("A", true, "shown").revealAttached,
    ).not.toHaveBeenCalled();
    if (awaited === null) throw new Error("no awaited comment");

    expect(finishAttachedComment(awaited)).toBe(true);
    expect(awaitedInA()).toBeNull();
  });

  it("is over once the board is shown, for a comment on the board as a whole", () => {
    requestAttachedCommentReveal(PLACE, ON_BOARD);
    attachedSurface("A", true, "shown").unregister();

    expect(awaitedInA()).toBeNull();
    expect(
      attachedSurface("A", true, "shown").revealAttached,
    ).not.toHaveBeenCalled();
  });

  it("ends when the person chooses another tile before the board is shown", () => {
    requestAttachedCommentReveal(PLACE, ON_ELEMENT);

    personChoosesTile(EPIC, VIEW, "B");
    personChoosesTile(EPIC, VIEW, "A");

    expect(
      attachedSurface("A", true, "shown").revealAttached,
    ).not.toHaveBeenCalled();
    expect(awaitedInA()).toBeNull();
  });

  it("ends when the person chooses another tile while the element is awaited", () => {
    requestAttachedCommentReveal(PLACE, ON_ELEMENT);
    attachedSurface("A", true, "shown").unregister();
    expect(awaitedInA()?.place).toEqual(ON_ELEMENT);

    personChoosesTile(EPIC, VIEW, "B");
    personChoosesTile(EPIC, VIEW, "A");

    expect(awaitedInA()).toBeNull();
    expect(
      attachedSurface("A", true, "shown").revealAttached,
    ).not.toHaveBeenCalled();
  });

  it("ends when the phone's second side it is shown on is closed while the element is awaited", () => {
    const { setMobileSecondaryTile } = useEpicCanvasStore.getState();
    setMobileSecondaryTile(VIEW, { instanceId: "B", transient: false });
    requestAttachedCommentReveal({ ...PLACE, tileInstanceId: "B" }, ON_ELEMENT);
    attachedSurface("B", true, "shown").unregister();
    const awaitedInB = () => awaitedAttachedComment(ARTIFACT_PLACE, "B");
    expect(awaitedInB()?.place).toEqual(ON_ELEMENT);

    setMobileSecondaryTile(VIEW, null);

    expect(awaitedInB()).toBeNull();
  });

  function personPicksOnACanvas(): void {
    const owner = Symbol("press");
    const { beginPick, completePick } = useCanvasSelectionStore.getState();
    completePick(owner, beginPick(owner, ARTIFACT, ON_ELEMENT.boardPath), {
      artifactId: ARTIFACT,
      boardPath: ON_ELEMENT.boardPath,
      page: null,
      servedSha256: "sha-served",
      element: canvasElement({}),
      textRange: null,
    });
  }

  it.each<{
    readonly when: string;
    readonly answer: AttachedBoardReveal;
    readonly awaited: AttachedCommentPlace | null;
  }>([
    { when: "before the board is shown", answer: "waits", awaited: null },
    {
      when: "while the element is awaited",
      answer: "shown",
      awaited: ON_ELEMENT,
    },
  ])(
    "ends when the person picks something on a canvas $when",
    ({ answer, awaited }) => {
      requestAttachedCommentReveal(PLACE, ON_ELEMENT);
      attachedSurface("A", true, answer).unregister();
      expect(awaitedInA()?.place ?? null).toEqual(awaited);

      personPicksOnACanvas();

      expect(awaitedInA()).toBeNull();
      expect(
        attachedSurface("A", true, "shown").revealAttached,
      ).not.toHaveBeenCalled();
    },
  );

  it("closes the open thread, and ends when a thread is opened afterwards", () => {
    activate("thread-a");

    requestAttachedCommentReveal(PLACE, ON_ELEMENT);

    expect(useCommentThreadsStore.getState().activeByEpicId[EPIC]).toBeFalsy();
    attachedSurface("A", true, "shown").unregister();
    expect(awaitedInA()?.place).toEqual(ON_ELEMENT);

    activate("thread-b");

    expect(awaitedInA()).toBeNull();
  });

  it("shows the same place again when asked again, and ending the earlier request leaves the later one", () => {
    const surface = attachedSurface("A", true, "shown");
    requestAttachedCommentReveal(PLACE, ON_ELEMENT);
    const earlier = awaitedInA();
    if (earlier === null) throw new Error("no awaited comment");

    requestAttachedCommentReveal(PLACE, ON_ELEMENT);

    expect(surface.revealAttached).toHaveBeenCalledTimes(2);
    expect(finishAttachedComment(earlier)).toBe(false);
    expect(awaitedInA()?.place).toEqual(ON_ELEMENT);
  });

  it.each<{
    readonly later: string;
    readonly request: () => void;
    readonly isStillThere: boolean;
  }>([
    {
      later: "another attached comment",
      request: () => requestAttachedCommentReveal(PLACE, ON_BOARD),
      isStillThere: false,
    },
    {
      later: "an attached comment outside every tile",
      request: () =>
        requestAttachedCommentReveal(
          { ...PLACE, tileInstanceId: null },
          ON_ELEMENT,
        ),
      isStillThere: false,
    },
    {
      later: "a thread that was closed again",
      request: () => {
        activate("thread-a");
        requestCommentThreadAnchorReveal(PLACE, "thread-a");
        activate(null);
      },
      isStillThere: false,
    },
    {
      later: "an attached comment of another task",
      request: () =>
        requestAttachedCommentReveal(
          { ...PLACE, epicId: "epic-b" },
          ON_ELEMENT,
        ),
      isStillThere: true,
    },
  ])(
    "counts the person as still at an earlier one after $later: $isStillThere",
    ({ request, isStillThere }) => {
      requestAttachedCommentReveal(PLACE, ON_ELEMENT);
      attachedSurface("A", true, "shown").unregister();
      const earlier = awaitedInA();
      if (earlier === null) throw new Error("no awaited comment");
      // Its element is being brought into view, so it no longer waits.
      finishAttachedComment(earlier);
      expect(isStillAt(earlier)).toBe(true);

      request();

      expect(isStillAt(earlier)).toBe(isStillThere);
    },
  );

  const showSecond = (instanceId: string): void =>
    useEpicCanvasStore
      .getState()
      .setMobileSecondaryTile(VIEW, { instanceId, transient: false });
  const closeSecond = (): void =>
    useEpicCanvasStore.getState().setMobileSecondaryTile(VIEW, null);
  const closeTile = (paneId: string, tileInstanceId: string): void =>
    useEpicCanvasStore.getState().closeCanvasTab(VIEW, paneId, tileInstanceId);

  /** A tile behind the one in front, which is the looked-up artifact's own. */
  function giveTheArtifactItsTile(): void {
    useEpicCanvasStore.setState((state) => {
      const canvas = canvasOfTiles(["A", "own"], "A");
      return {
        canvasByTabId: {
          ...state.canvasByTabId,
          [VIEW]: {
            ...canvas,
            tilesByInstanceId: {
              ...canvas.tilesByInstanceId,
              own: {
                id: ARTIFACT,
                instanceId: "own",
                type: "spec",
                name: "own",
                hostId: "host-test",
              },
            },
          },
        },
      };
    });
  }

  /** A side pane beside the chat's, showing C with D behind it. */
  function giveTheViewASidePane(): void {
    useEpicCanvasStore.setState((state) => {
      const canvas = canvasOfTiles(["A", "C", "D"], "A");
      return {
        canvasByTabId: {
          ...state.canvasByTabId,
          [VIEW]: {
            ...canvas,
            root: group("comment-test-group", "horizontal", [
              pane(TEST_PANE_ID, ["A"]),
              { ...pane("side-pane", ["C", "D"]), role: "threads" },
            ]),
          },
        },
      };
    });
  }

  it.each<{
    readonly since: string;
    /** What is on screen at the press, beyond tiles A and B with A in front. */
    readonly before: () => void;
    readonly run: (cover: AbortController) => void;
    readonly ended: boolean;
  }>([
    {
      since: "nothing",
      before: () => undefined,
      run: () => undefined,
      ended: false,
    },
    {
      since: "this tile chosen again",
      before: () => undefined,
      run: () => personChoosesTile(EPIC, VIEW, "A"),
      ended: false,
    },
    {
      since: "a look-up in another task",
      before: () => undefined,
      run: () =>
        startAttachedCommentLookUp(
          {
            epicId: "epic-b",
            viewTabId: "view-b",
            artifactId: ARTIFACT,
            annotationId: "comment-b",
          },
          [],
        ),
      ended: false,
    },
    {
      since: "another comment pressed",
      before: () => undefined,
      run: () => lookUp([]),
      ended: true,
    },
    {
      since: "another comment opened at once",
      before: () => undefined,
      run: () => requestAttachedCommentReveal(PLACE, ON_BOARD),
      ended: true,
    },
    {
      since: "a thread opened",
      before: () => undefined,
      run: () => activate("thread-b"),
      ended: true,
    },
    {
      since: "another tile chosen",
      before: () => undefined,
      run: () => personChoosesTile(EPIC, VIEW, "B"),
      ended: true,
    },
    {
      since: "another task in front",
      before: () => undefined,
      run: () => useEpicCanvasStore.setState({ activeTabId: "view-b" }),
      ended: true,
    },
    {
      since: "a pick on a canvas",
      before: () => undefined,
      run: personPicksOnACanvas,
      ended: true,
    },
    {
      since: "the phone's second tile closed",
      before: () => showSecond("B"),
      run: closeSecond,
      ended: true,
    },
    {
      since: "another document on the phone's second side",
      before: () => {
        showTiles(VIEW, ["A", "B", "C"], "A");
        showSecond("B");
      },
      run: () => showSecond("C"),
      ended: true,
    },
    {
      since: "a second tile opened where there was none",
      before: () => undefined,
      run: () => showSecond("B"),
      ended: true,
    },
    {
      since: "the tile it was pressed in closed by no choice of the person's",
      before: () => undefined,
      run: () => closeTile(TEST_PANE_ID, "A"),
      ended: true,
    },
    {
      since: "the artifact's own tile closed behind the one in front",
      before: giveTheArtifactItsTile,
      run: () => closeTile(TEST_PANE_ID, "own"),
      ended: true,
    },
    {
      since: "the tile the side pane shows closed",
      before: giveTheViewASidePane,
      run: () => closeTile("side-pane", "C"),
      ended: true,
    },
    {
      since: "a tile that has nothing to do with it closed",
      before: () => undefined,
      run: () => closeTile(TEST_PANE_ID, "B"),
      ended: false,
    },
    {
      since: "a tile behind the side pane's shown one closed",
      before: giveTheViewASidePane,
      run: () => closeTile("side-pane", "D"),
      ended: false,
    },
    {
      since: "the phone turned, so that two tiles no longer fit",
      before: () => {
        vi.spyOn(mobileLayoutForm, "readMobileTwoTilesFit").mockReturnValue(
          true,
        );
        showSecond("B");
      },
      run: () => {
        vi.mocked(mobileLayoutForm.readMobileTwoTilesFit).mockReturnValue(
          false,
        );
        // The registry looks again at any change of the canvas.
        useEpicCanvasStore.setState({});
      },
      ended: false,
    },
    {
      since: "what it was pressed in closed",
      before: () => undefined,
      run: (cover) => cover.abort(),
      ended: true,
    },
    {
      since: "its comment taken off",
      before: () => undefined,
      run: () => endLookUpsOf(new Set(["comment-a"])),
      ended: true,
    },
    {
      since: "another comment taken off",
      before: () => undefined,
      run: () => endLookUpsOf(new Set(["comment-b"])),
      ended: false,
    },
  ])("ends a look-up after $since: $ended", ({ before, run, ended }) => {
    before();
    const cover = new AbortController();
    const { signal } = lookUp([cover.signal]);
    expect(signal.aborted).toBe(false);

    run(cover);

    expect(signal.aborted).toBe(ended);
  });

  it("ends a look-up when the thread open at the press is closed", () => {
    activate("thread-a");
    const { signal } = lookUp([]);

    activate(null);

    expect(signal.aborted).toBe(true);
  });

  it("keeps the newer look-up when the older one finishes", () => {
    const earlier = lookUp([]);
    const later = lookUp([]);

    earlier.finish();

    expect(later.signal.aborted).toBe(false);
  });

  it("ends a reveal that still waits when a look-up starts", () => {
    requestAttachedCommentReveal(PLACE, ON_BOARD);

    lookUp([]);

    expect(
      attachedSurface("A", true, "shown").revealAttached,
    ).not.toHaveBeenCalled();
  });
});
