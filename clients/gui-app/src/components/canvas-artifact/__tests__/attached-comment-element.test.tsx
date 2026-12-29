// The element of an attached comment in the real board frame, selection
// provider and comment box, with only the board's page and the computer faked.
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { CanvasElementCapture } from "@traycer/protocol/persistence/epic/messages";
import {
  advance,
  type PageRequest,
  type ServedPage,
} from "@/components/sandbox/__tests__/served-page-test-support";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import {
  ARTIFACT_ID,
  EPIC_ID,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import {
  personChoosesTile,
  showTiles,
} from "@/lib/comments/__tests__/comment-tile-test-support";
import {
  registerCommentEditor,
  requestAttachedCommentReveal,
  type AttachedBoardReveal,
  type AttachedCommentPlace,
} from "@/lib/comments/comment-editor-registry";
import { resetNestedFocusNavigationIntentsForTests } from "@/lib/nested-focus-navigation-intent";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import { attachedElement, canvasElement } from "./canvas-edit-test-support";
import {
  BOARD,
  BOARD_HTML,
  installLiveCommentHooks,
  openLiveBoardsInTile,
  type LiveBoards,
} from "./live-board-test-support";

// Sending a box to a chat needs the app's host runtime, and is not saving it.
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

const CHANGED = "This element was changed or removed";
const HIDDEN = "This element is hidden right now";
/** Where the second paragraph of `BOARD_HTML` starts, and its selector. */
const OFFSET = BOARD_HTML.indexOf("<p>Two");
const SELECTOR = "main > p:nth-of-type(2)";

interface DrawnElement {
  readonly marker: number;
  readonly selector: string;
  readonly tid: string | null;
  readonly text: string;
  readonly drawn: boolean;
}

function paragraph(overrides: Partial<DrawnElement>): DrawnElement {
  return {
    marker: OFFSET,
    selector: SELECTOR,
    tid: null,
    text: "Two",
    drawn: true,
    ...overrides,
  };
}

/** The comment's copy of that paragraph. */
function attachedParagraph(
  overrides: Partial<CanvasElementCapture>,
): CanvasElementCapture {
  return attachedElement({
    selector: SELECTOR,
    textPreview: "Two",
    sourceRange: { start: OFFSET, end: OFFSET + 10, line: 1 },
    ...overrides,
  });
}

/** The board's page, answering as its script does for what is drawn on it. */
class DrawnPage {
  readonly elements: DrawnElement[];
  /** The element whose text the reader has selected in the page. */
  selectedText: DrawnElement | null = null;
  private handled: number;
  private hasScrolled = false;
  /** What it was asked to describe after a scroll, where it keeps that back. */
  private kept: PageRequest[] | null = null;

  constructor(
    readonly served: ServedPage,
    elements: readonly DrawnElement[],
  ) {
    this.elements = [...elements];
    this.handled = served.requests.length;
  }

  /** The params of each request made with this method. */
  asked(method: string): Record<string, unknown>[] {
    return this.served.requests
      .filter((request) => request.method === method)
      .map(({ params }) => {
        const { nonce: _nonce, ...rest } = params;
        return rest;
      });
  }

  scrolls(): Record<string, unknown>[] {
    return this.asked("traycer/canvas/reveal-element");
  }

  /** From its scroll on, it is slow to say what an element is. */
  keepDescriptionsAfterScroll(): void {
    this.kept = [];
  }

  keptDescriptions(): number {
    return this.kept?.length ?? 0;
  }

  answerKept(): void {
    const kept = this.kept ?? [];
    this.kept = null;
    for (const request of kept) this.answer(request);
  }

  answerNew(): number {
    const outstanding = this.served.requests.slice(this.handled);
    this.handled += outstanding.length;
    for (const request of outstanding) this.answer(request);
    return outstanding.length;
  }

  private find(params: Record<string, unknown>): DrawnElement | undefined {
    const found = this.elements.filter((element) => {
      if (params.marker !== undefined) return element.marker === params.marker;
      if (params.tid !== undefined) return element.tid === params.tid;
      return element.selector === params.selector;
    });
    return found.length === 1 ? found[0] : undefined;
  }

  private describe(element: DrawnElement) {
    return canvasElement({
      marker: element.marker,
      tid: element.tid,
      selector: element.selector,
      textPreview: element.text,
    });
  }

  private result(method: string, params: Record<string, unknown>): object {
    const element = this.find(params);
    switch (method) {
      case "traycer/canvas/describe-element":
        return {
          element: element === undefined ? null : this.describe(element),
        };
      case "traycer/canvas/element-box":
        return {
          box:
            element === undefined
              ? null
              : { x: 0, y: 0, width: 50, height: 20 },
          drawn: element?.drawn === true,
        };
      case "traycer/canvas/reveal-element":
        return { revealed: element !== undefined };
      case "traycer/canvas/clear-text-selection":
        this.selectedText = null;
        return {};
      default:
        return {};
    }
  }

  private answer(request: PageRequest): void {
    const { id, method, params } = request;
    if (
      this.kept !== null &&
      this.hasScrolled &&
      method === "traycer/canvas/describe-element"
    ) {
      this.kept.push(request);
      return;
    }
    if (method === "traycer/canvas/reveal-element") this.hasScrolled = true;
    if (method === "ping") {
      this.served.reply(id);
      return;
    }
    const result = this.result(method, params);
    this.served.send({
      jsonrpc: "2.0",
      id,
      result: { ...result, nonce: params.nonce },
    });
    // The page reports the text still selected in it once it is told which
    // element text is picked in.
    const selected = this.selectedText;
    if (
      method === "traycer/canvas/set-text-selection-target" &&
      params.target !== null &&
      selected !== null
    )
      this.served.notify("traycer/canvas/text-selection", {
        element: this.describe(selected),
        start: 0,
        end: selected.text.length,
        quote: selected.text,
        rects: [{ x: 0, y: 0, width: 20, height: 10 }],
      });
  }
}

/** Lets `ms` pass, the page answering all it is asked meanwhile. */
async function pass(page: DrawnPage, ms: number): Promise<void> {
  const step = 50;
  for (let passed = 0; passed <= ms; passed += step) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(passed === 0 ? 0 : step);
    });
    while (page.answerNew() > 0)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
  }
}

let session: CommentSession;
installLiveCommentHooks((opened) => {
  session = opened;
});

let toastsBefore = 0;

afterEach(() => {
  resetNestedFocusNavigationIntentsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

beforeEach(() => {
  useEpicCanvasStore.getState().openEpicTabWithId("tab-1", EPIC_ID, "Task");
  showTiles("tab-1", ["tile-1", "tile-2"], "tile-1");
  toastsBefore = toast.getHistory().length;
});

/** What the reader has been told since the case began. */
function notices(): unknown[] {
  return toast
    .getHistory()
    .slice(toastsBefore)
    .map((shown) => ("title" in shown ? shown.title : null));
}

const selection = () => useCanvasSelectionStore.getState().selection;

async function openBoard(elements: readonly DrawnElement[]): Promise<{
  readonly boards: LiveBoards;
  readonly page: DrawnPage;
}> {
  const boards = await openLiveBoardsInTile(session, { [BOARD]: BOARD_HTML });
  const page = new DrawnPage(boards.page(BOARD).served, elements);
  return { boards, page };
}

function press(element: CanvasElementCapture): void {
  act(() =>
    requestAttachedCommentReveal(
      {
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        viewTabId: "tab-1",
        tileInstanceId: "tile-1",
      },
      { boardPath: BOARD, element },
    ),
  );
}

/** The person presses the board's first paragraph, as in comment mode. */
function pickFirstParagraph(boards: LiveBoards): void {
  act(() => {
    const owner = Symbol("press");
    const { beginPick, completePick } = useCanvasSelectionStore.getState();
    completePick(
      owner,
      beginPick(owner, ARTIFACT_ID, BOARD),
      boards.selectionOf(BOARD, 0),
    );
  });
}

describe("finding the element of an attached comment on its board", () => {
  it.each([
    {
      found: "by its id, though its words changed",
      drawn: paragraph({ tid: "two", text: "Rewritten", marker: 900 }),
      attached: attachedParagraph({ tid: "two" }),
      locator: { tid: "two" },
    },
    {
      found: "without an id by its offset in the file",
      drawn: paragraph({ selector: "main > p:last-child" }),
      attached: attachedParagraph({}),
      locator: { marker: OFFSET },
    },
    {
      found: "by its selector once the offset moved",
      drawn: paragraph({ marker: OFFSET + 40 }),
      attached: attachedParagraph({}),
      locator: { selector: SELECTOR },
    },
  ])("is scrolled to and selected, found $found", async (scenario) => {
    const { page } = await openBoard([scenario.drawn]);

    press(scenario.attached);
    await pass(page, 100);

    expect(page.scrolls()).toEqual([scenario.locator]);
    expect(selection()).toMatchObject({
      artifactId: ARTIFACT_ID,
      boardPath: BOARD,
      element: { marker: scenario.drawn.marker, tid: scenario.drawn.tid },
      textRange: null,
    });
    expect(notices()).toEqual([]);
  });

  it("leaves alone another element now at its offset and selector, and says so once after a while", async () => {
    const { page } = await openBoard([paragraph({ text: "Other words" })]);

    press(attachedParagraph({}));
    await pass(page, 800);
    expect(notices()).toEqual([]);

    await pass(page, 600);
    expect(notices()).toEqual([CHANGED]);

    await pass(page, 1_500);
    expect(notices()).toEqual([CHANGED]);
    expect(page.scrolls()).toEqual([]);
    expect(selection()).toBeNull();
  });

  it("finds an element the page's script draws a moment later", async () => {
    const { page } = await openBoard([]);

    press(attachedParagraph({}));
    await pass(page, 500);
    expect(selection()).toBeNull();
    page.elements.push(paragraph({}));
    await pass(page, 1_500);

    expect(page.scrolls()).toEqual([{ marker: OFFSET }]);
    expect(selection()?.element.marker).toBe(OFFSET);
    expect(notices()).toEqual([]);
  });

  it("says an element that is not drawn is hidden, after a while", async () => {
    const { page } = await openBoard([paragraph({ drawn: false })]);

    press(attachedParagraph({}));
    await pass(page, 800);
    expect(notices()).toEqual([]);
    await pass(page, 1_500);

    expect(notices()).toEqual([HIDDEN]);
    expect(page.scrolls()).toEqual([]);
    expect(selection()).toBeNull();
  });
});

describe("after the element of an attached comment was shown", () => {
  it("stays where the reader has it through a new revision and a reload, until pressed again", async () => {
    const { boards, page } = await openBoard([paragraph({})]);
    press(attachedParagraph({}));
    await pass(page, 100);
    expect(page.scrolls()).toHaveLength(1);
    act(() => useCanvasSelectionStore.getState().clear());

    boards.files.write(BOARD, `${BOARD_HTML}<footer></footer>`);
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
    const revised = new DrawnPage(boards.page(BOARD).served, [paragraph({})]);
    expect(revised.served).not.toBe(page.served);
    await pass(revised, 500);

    boards.close();
    await boards.reopen();
    await boards.serve(BOARD);
    const reloaded = new DrawnPage(boards.page(BOARD).served, [paragraph({})]);
    await pass(reloaded, 500);

    expect(revised.scrolls()).toEqual([]);
    expect(reloaded.scrolls()).toEqual([]);
    expect(selection()).toBeNull();

    press(attachedParagraph({}));
    await pass(reloaded, 100);

    expect(reloaded.scrolls()).toEqual([{ marker: OFFSET }]);
    expect(selection()?.element.marker).toBe(OFFSET);
  });

  it("does nothing once the person chose another tile before the page answered", async () => {
    const { page } = await openBoard([paragraph({})]);

    press(attachedParagraph({}));
    act(() => personChoosesTile(EPIC_ID, "tab-1", "tile-2"));
    await pass(page, 1_500);

    expect(page.scrolls()).toEqual([]);
    expect(selection()).toBeNull();
    expect(notices()).toEqual([]);
  });

  it("does nothing once the person chose another tile while the element was still looked for", async () => {
    const { page } = await openBoard([]);

    press(attachedParagraph({}));
    await pass(page, 500);
    act(() => personChoosesTile(EPIC_ID, "tab-1", "tile-2"));
    page.elements.push(paragraph({}));
    await pass(page, 1_500);

    expect(page.scrolls()).toEqual([]);
    expect(selection()).toBeNull();
    expect(notices()).toEqual([]);
  });

  it("leaves the person's own pick selected when the element is drawn after it", async () => {
    const other = paragraph({
      marker: BOARD_HTML.indexOf("<p>One"),
      selector: "main > p:nth-of-type(1)",
      text: "One",
    });
    const { boards, page } = await openBoard([other]);

    press(attachedParagraph({}));
    await pass(page, 500);
    pickFirstParagraph(boards);
    page.elements.push(paragraph({}));
    await pass(page, 1_500);

    expect(page.scrolls()).toEqual([]);
    expect(selection()?.element.marker).toBe(other.marker);
    expect(notices()).toEqual([]);
  });

  it("leaves an attached comment of another task waiting", async () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-2", "epic-2", "Other task");
    showTiles("tab-2", ["tile-3"], "tile-3");
    const { page } = await openBoard([paragraph({})]);
    const other = {
      epicId: "epic-2",
      artifactId: ARTIFACT_ID,
      tileInstanceId: "tile-3",
    };
    const place = { boardPath: BOARD, element: attachedParagraph({}) };
    act(() =>
      requestAttachedCommentReveal({ ...other, viewTabId: "tab-2" }, place),
    );

    press(attachedParagraph({}));
    await pass(page, 100);
    expect(selection()?.element.marker).toBe(OFFSET);

    const revealAttached = vi.fn<
      (place: AttachedCommentPlace) => AttachedBoardReveal
    >(() => "gone");
    const unregister = registerCommentEditor({
      ...other,
      isActive: true,
      isOnScreen: true,
      reveal: () => false,
      revealAttached,
    });
    unregister();

    expect(revealAttached).toHaveBeenCalledExactlyOnceWith(place);
  });

  it("is not scrolled to again by a new revision while the page is slow to describe it", async () => {
    const { boards, page } = await openBoard([paragraph({})]);
    // Also from the reads of `settle`, which the new revision is served through.
    boards.page(BOARD).silent.add("traycer/canvas/describe-element");
    page.keepDescriptionsAfterScroll();
    press(attachedParagraph({}));
    await pass(page, 100);
    expect(page.scrolls()).toHaveLength(1);
    expect(page.keptDescriptions()).toBe(1);

    boards.files.write(BOARD, `${BOARD_HTML}<footer></footer>`);
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
    const revised = new DrawnPage(boards.page(BOARD).served, [paragraph({})]);
    expect(revised.served).not.toBe(page.served);
    await pass(revised, 500);
    page.answerKept();
    await pass(revised, 100);

    expect(revised.scrolls()).toEqual([]);
    expect(selection()).toBeNull();
  });

  it("is not shown by a page that opens after the board's page failed", async () => {
    const { boards, page } = await openBoard([]);
    press(attachedParagraph({}));
    await pass(page, 200);

    // A page that loads a second time is one the app no longer trusts.
    act(() => page.served.load());
    await pass(page, 200);
    boards.close();
    await boards.reopen();
    await boards.serve(BOARD);
    const later = new DrawnPage(boards.page(BOARD).served, [paragraph({})]);
    await pass(later, 1_500);

    expect(later.scrolls()).toEqual([]);
    expect(selection()).toBeNull();
    expect(notices()).toEqual([]);
  });

  it.each([
    {
      does: "goes to another tile",
      act: () => personChoosesTile(EPIC_ID, "tab-1", "tile-2"),
    },
    {
      does: "clears the selection",
      act: () => useCanvasSelectionStore.getState().clear(),
    },
  ])(
    "is not selected by a late description once the person $does",
    async (scenario) => {
      const { page } = await openBoard([paragraph({})]);
      page.keepDescriptionsAfterScroll();
      press(attachedParagraph({}));
      await pass(page, 100);
      expect(page.scrolls()).toHaveLength(1);
      expect(page.keptDescriptions()).toBe(1);

      act(scenario.act);
      page.answerKept();
      await pass(page, 100);

      expect(selection()).toBeNull();
    },
  );

  it("leaves the person's own pick selected when the page describes the element late", async () => {
    const other = paragraph({
      marker: BOARD_HTML.indexOf("<p>One"),
      selector: "main > p:nth-of-type(1)",
      text: "One",
    });
    const { boards, page } = await openBoard([other, paragraph({})]);
    page.keepDescriptionsAfterScroll();
    press(attachedParagraph({}));
    await pass(page, 100);
    expect(page.scrolls()).toHaveLength(1);
    expect(page.keptDescriptions()).toBe(1);

    pickFirstParagraph(boards);
    page.answerKept();
    await pass(page, 100);

    expect(selection()?.element.marker).toBe(other.marker);
  });

  it("is shown by the page that replaces one that had not answered, once", async () => {
    const { boards } = await openBoard([]);
    const old = boards.page(BOARD);
    old.silent.add("traycer/canvas/describe-element");

    press(attachedParagraph({}));
    await boards.settle();
    boards.files.write(BOARD, `${BOARD_HTML}<footer></footer>`);
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
    const revised = new DrawnPage(boards.page(BOARD).served, [paragraph({})]);
    expect(revised.served).not.toBe(old.served);
    await pass(revised, 1_500);

    expect(old.served.requests.map(({ method }) => method)).not.toContain(
      "traycer/canvas/reveal-element",
    );
    expect(revised.scrolls()).toEqual([{ marker: OFFSET }]);
    expect(selection()?.element.marker).toBe(OFFSET);
    expect(notices()).toEqual([]);
  });

  it("waits for a page that takes longer to load than the element is looked for", async () => {
    const { boards } = await openBoard([]);
    boards.close();
    await boards.reopen();

    press(attachedParagraph({}));
    await advance(1_500);
    expect(notices()).toEqual([]);
    await boards.serve(BOARD);
    const loaded = new DrawnPage(boards.page(BOARD).served, [paragraph({})]);
    await pass(loaded, 500);

    expect(loaded.scrolls()).toEqual([{ marker: OFFSET }]);
    expect(selection()?.element.marker).toBe(OFFSET);
    expect(notices()).toEqual([]);
  });

  it("lets go of text selected in the page first, so no comment box opens", async () => {
    const drawn = paragraph({});
    const { page } = await openBoard([drawn]);
    page.selectedText = drawn;

    press(attachedParagraph({}));
    await pass(page, 500);

    const order = page.served.requests.map(({ method }) => method);
    expect(
      order.indexOf("traycer/canvas/clear-text-selection"),
    ).toBeGreaterThan(-1);
    expect(order.indexOf("traycer/canvas/clear-text-selection")).toBeLessThan(
      order.indexOf("traycer/canvas/reveal-element"),
    );
    expect(selection()?.element.marker).toBe(OFFSET);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useAnchoredDraftStore.getState().byEpicId).toEqual({});
  });

  it("leaves a comment box with unsent text as it is", async () => {
    const boards = await openLiveBoardsInTile(session, { [BOARD]: BOARD_HTML });
    boards.pointAt(BOARD, 0);
    await boards.until(() => expect(screen.getByRole("dialog")).toBeDefined());
    typeIntoEditor(composerEditorAt(0), "Not sent yet");
    await boards.settle();
    const draft = useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    expect(draft).toBeDefined();
    const page = new DrawnPage(boards.page(BOARD).served, [paragraph({})]);
    page.selectedText = paragraph({});

    press(attachedParagraph({}));
    await pass(page, 500);

    expect(selection()?.element.marker).toBe(OFFSET);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog").textContent).toContain("Not sent yet");
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toEqual(draft);
    expect(session.sends).toEqual([]);
  });
});
