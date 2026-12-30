// Each surface that shows threads, over its real hooks, with a comment that is
// still being saved.
import { HtmlSource } from "@traycer/html-source";
import { QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Profiler, useEffect, useRef, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type {
  CommentThreadWire,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { CanvasCommentPointPins } from "@/components/canvas-artifact/canvas-comments";
import { CanvasFrameRegistry } from "@/components/canvas-artifact/canvas-frame-registry";
import {
  disposeBridges,
  realBridge,
  textSelection,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { CommentSidebar } from "@/components/comments/comment-sidebar";
import type { CommentedSurface } from "@/components/comments/commented-surface";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";
import { FrameCommentPins } from "@/components/comments/frame-comment-pins";
import { ThreadAnchorHoverPopover } from "@/components/comments/thread-anchor-hover-popover";
import { FileCommentContext } from "@/components/epic-canvas/document-preview/file-comment-context";
import { PdfComments } from "@/components/epic-canvas/pdf-preview/pdf-comments";
import PptxPreview from "@/components/epic-canvas/pptx-preview/pptx-preview";
import {
  useEpicLaneCommentThreads,
  useEpicLaneCommentThreadsDroppedAt,
} from "@/hooks/comments/use-lane-comment-threads";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import type { ElementStamper } from "@/lib/comments/element-stamp";
import { savePendingComment } from "@/lib/comments/pending-comment-sender";
import {
  answerError,
  answerLost,
  answerSaved,
  ARTIFACT_ID,
  closeCommentSession,
  CONTENT,
  EPIC_ID,
  openCommentSession,
  pendingDraft,
  pressComment,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  readPendingComment,
  usePendingCommentStore,
  type PendingComment,
} from "@/stores/comments/pending-comment-store";
import {
  composerEditorAt,
  createDeferred,
  typeIntoEditor,
} from "./comment-submit-test-support";

const SHA = "a".repeat(64);
const PDF_ELEMENT = SHA + ":pdf:1000:1000:6000:2000";

const tab = vi.hoisted(() => ({ session: null as CommentSession | null }));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => tab.session?.client ?? null,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
// The deck renderer needs a worker and a real file. Its wrapper is what the
// comment layer works on.
vi.mock(
  "@/components/epic-canvas/document-preview/shadow-document-viewer",
  () => ({
    ShadowDocumentViewer: (props: {
      readonly onWrapper: (wrapper: HTMLElement | null) => void;
      readonly toolbarActions: ReactNode;
    }) => {
      const { onWrapper } = props;
      const ref = useRef<HTMLDivElement>(null);
      useEffect(() => onWrapper(ref.current), [onWrapper]);
      return (
        <>
          {props.toolbarActions}
          <div ref={ref}>
            <div className="pptx-slide" aria-label="Slide 1">
              <div className="pptx-el">Title</div>
            </div>
          </div>
        </>
      );
    },
  }),
);

let session: CommentSession;

beforeEach(() => {
  session = openCommentSession();
  tab.session = session;
});

afterEach(() => {
  cleanup();
  disposeBridges();
  vi.restoreAllMocks();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useCommentThreadsStore.setState({ activeByEpicId: {}, hoverByEpicId: {} });
  closeCommentSession();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function renderInTask(children: ReactNode) {
  const queryClient = createAppQueryClient();
  return render(children, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider
          value={getOpenEpicRegistry().peek(EPIC_ID)}
        >
          <EpicSessionHostClientContext.Provider value={session.client}>
            {props.children}
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    ),
  });
}

/**
 * Presses Comment, draws the surface 100 ms later and saves the comment, then
 * answers with the pin time the event reported.
 */
async function reportedPinTime(
  press: () => Promise<string>,
  draw: (threadId: string) => void | Promise<void>,
): Promise<unknown> {
  const track = vi.spyOn(Analytics.getInstance(), "track");
  const held = createDeferred<CreateCommentThreadResponse>();
  session.answer = () => held.promise;
  const threadId = await press();
  await advance(100);
  await draw(threadId);
  held.resolve(answerSaved(session.sends[0].request));
  await advance(0);
  const reported = track.mock.calls.find(
    ([event]) => event === AnalyticsEvent.CommentCreated,
  );
  return reported?.[1];
}

const sidebar = () => (
  <CommentSidebar
    epicId={EPIC_ID}
    hostClient={session.client}
    artifactType="canvas"
    artifactId={ARTIFACT_ID}
    laneThreads={null}
    laneDroppedAt={null}
    commentRoomAvailability={{ kind: "available" }}
    anchorPositions={{ positions: new Map() }}
    anchorsRead
    currentUserId="viewer"
    canModerate
    onActivateThread={() => undefined}
  />
);

const sidebarCard = () =>
  document.querySelector('[data-slot="comment-thread-card"]');

describe("the comment sidebar", () => {
  it("lists a comment that is being saved", async () => {
    await pressComment({});
    renderInTask(sidebar());
    await advance(0);

    expect(sidebarCard()?.textContent).toContain("Saving");
  });

  it("shows the card under the loading state while the list is read", async () => {
    session.list = () => new Promise(() => undefined);
    await pressComment({});
    renderInTask(sidebar());
    await advance(0);

    expect(
      document.querySelector('[data-slot="comment-sidebar-loading"]'),
    ).not.toBeNull();
    expect(sidebarCard()).not.toBeNull();
  });

  it("shows the card under the unavailable state when the list cannot be read", async () => {
    session.list = () => {
      throw new Error("no_active_session");
    };
    await pressComment({});
    renderInTask(sidebar());
    await advance(60_000);

    expect(
      document.querySelector('[data-slot="comment-sidebar-unavailable"]'),
    ).not.toBeNull();
    expect(sidebarCard()).not.toBeNull();
  });
});

describe("the canvas pins", () => {
  it("draws the pin of a comment being saved, and times it", async () => {
    const properties = await reportedPinTime(
      async () =>
        (
          await pressComment({
            anchor: {
              kind: "canvas-point",
              page: "p1",
              x: 1,
              y: 2,
              label: "Point",
            },
          })
        ).request.ids.threadId,
      () => {
        renderInTask(
          <CanvasCommentPointPins
            scope={{
              epicId: EPIC_ID,
              artifactId: ARTIFACT_ID,
              artifactTitle: "Canvas",
              artifactType: "canvas",
              hostId: "host-1",
              viewTabId: "tab-1",
            }}
            registry={new CanvasFrameRegistry()}
            boards={new Map()}
            page="p1"
            viewport={{ x: 0, y: 0, zoom: 1 }}
            notes={new Map()}
          />,
        );
        expect(
          screen.getByRole("button", { name: "Open comment 1. Saving" }),
        ).toBeDefined();
      },
    );

    expect(properties).toMatchObject({ press_to_pin_ms: 100 });
  });

  // The pin must not wait at the clicked spot and jump once the save answers.
  it("pins a comment being saved on its drawn item, and sends the item with it", async () => {
    const { thread } = await pressComment({
      anchor: {
        kind: "canvas-point",
        page: "p1",
        x: 1,
        y: 2,
        label: "rectangle",
        noteId: "note-7",
      },
    });
    renderInTask(
      <CanvasCommentPointPins
        scope={{
          epicId: EPIC_ID,
          artifactId: ARTIFACT_ID,
          artifactTitle: "Canvas",
          artifactType: "canvas",
          hostId: "host-1",
          viewTabId: "tab-1",
        }}
        registry={new CanvasFrameRegistry()}
        boards={new Map()}
        page="p1"
        viewport={{ x: 0, y: 0, zoom: 1 }}
        notes={
          new Map([
            [
              "note-7",
              {
                note: { type: "rect" },
                frame: { x: 100, y: 200, w: 50, h: 40 },
              },
            ],
          ])
        }
      />,
    );
    await advance(0);

    const pin = document.querySelector<HTMLElement>(
      `[data-comment-pin="${thread.threadId}"]`,
    );
    expect([pin?.style.left, pin?.style.top]).toEqual(["150px", "200px"]);
    expect(session.sends[0]?.request.anchor).toMatchObject({
      noteId: "note-7",
    });
  });

  it("times the pin drawn on a page's element", async () => {
    // Without layout every box is zero-sized and no pin is placed.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    const bridge = realBridge();
    vi.spyOn(bridge, "elementBox").mockResolvedValue({
      x: 100,
      y: 50,
      width: 40,
      height: 20,
    });
    let thread: CommentThreadWire | null = null;

    const properties = await reportedPinTime(
      async () => {
        const entry = await pressComment({});
        thread = entry.thread;
        return entry.request.ids.threadId;
      },
      async () => {
        if (thread === null) throw new Error("nothing was pressed");
        renderInTask(
          <FrameCommentPins
            epicId={EPIC_ID}
            artifactId={ARTIFACT_ID}
            artifactType="html"
            ordered={[{ thread, number: 1 }]}
            threads={[thread]}
            source={new HtmlSource('<p data-tid="el-1">one</p>')}
            bridge={bridge}
            frame={document.createElement("iframe")}
            locateWithoutId={() => null}
            onUnplaced={() => undefined}
            onActivate={() => undefined}
          />,
        );
        await advance(0);
        expect(
          screen.getByRole("button", { name: "Open comment 1. Saving" }),
        ).toBeDefined();
      },
    );

    expect(properties).toMatchObject({ press_to_pin_ms: 100 });
  });
});

function Pdf(props: { readonly ready: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <PdfComments
        scope={{
          epicId: EPIC_ID,
          artifactId: ARTIFACT_ID,
          tileId: "tile-1",
          viewTabId: "tab-1",
          sha256: SHA,
        }}
        containerRef={containerRef}
        ready={props.ready}
        rotation={0}
        pageCount={1}
      />
      <div ref={containerRef}>
        <div className="page" data-page-number="1" />
      </div>
    </>
  );
}

const fileDraft = (elementId: string) =>
  pendingDraft({
    artifactType: "file",
    anchor: { kind: "element", artboard: "Page 1", elementId, label: "Area" },
  });

describe("the PDF preview", () => {
  it("draws the pin of a comment being saved, and times it", async () => {
    const properties = await reportedPinTime(
      async () =>
        (await pressComment(fileDraft(PDF_ELEMENT))).request.ids.threadId,
      () => {
        renderInTask(<Pdf ready />);
        fireEvent.click(screen.getByRole("button", { name: /^Comments/ }));
        expect(
          screen.getByRole("button", {
            name: "Show comment on Area. Saving",
          }),
        ).toBeDefined();
      },
    );

    expect(properties).toMatchObject({ press_to_pin_ms: 100 });
  });

  it.each([
    { page: "never comes", after: null, time: null },
    { page: "comes later", after: 50, time: 150 },
  ])(
    "times the pin only once it is on its page, when the page $page",
    async ({ after, time }) => {
      const properties = await reportedPinTime(
        async () =>
          (await pressComment(fileDraft(PDF_ELEMENT))).request.ids.threadId,
        async () => {
          renderInTask(<Pdf ready />);
          const page = document.querySelector(".page");
          const container = page?.parentElement;
          if (!page || !container) throw new Error("there is no page");
          page.remove();
          fireEvent.click(screen.getByRole("button", { name: /^Comments/ }));
          if (after === null) return;
          await advance(after);
          container.append(page);
          await advance(0);
          expect(
            screen.getByRole("button", {
              name: "Show comment on Area. Saving",
            }),
          ).toBeDefined();
        },
      );

      expect(properties).toMatchObject({ press_to_pin_ms: time });
    },
  );

  it.each([true, false])(
    "keeps the box of a draft written on a replaced file (ready: %s)",
    async (ready) => {
      useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
        ...fileDraft("b".repeat(64) + ":pdf:1000:1000:6000:2000"),
        content: CONTENT,
      });
      renderInTask(<Pdf ready={ready} />);
      await advance(0);

      expect(composerEditorAt(0).getText()).toBe("Needs attention");
    },
  );
});

const deckElement = SHA + ":1";

function renderDeck() {
  renderInTask(
    <FileCommentContext
      value={{
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        tileId: "tile-1",
        viewTabId: "tab-1",
        sha256: SHA,
      }}
    >
      <PptxPreview
        url="blob:deck"
        fileName="deck.pptx"
        compact={false}
        toolbarActions={null}
        onRenderFailure={() => undefined}
      />
    </FileCommentContext>,
  );
}

const openDeckComments = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Comments/ }));

const pressOnSlide = async () =>
  (
    await pressComment({
      artifactType: "file",
      anchor: {
        kind: "element",
        artboard: "Slide 1",
        elementId: deckElement,
        label: "Title",
      },
    })
  ).request.ids.threadId;

const slidePinName = () =>
  document.querySelector(".pptx-pin")?.getAttribute("aria-label");

describe("the PowerPoint preview", () => {
  it("draws the pin of a comment being saved, and times it", async () => {
    const properties = await reportedPinTime(pressOnSlide, async () => {
      renderDeck();
      await advance(0);
      openDeckComments();
      expect(slidePinName()).toBe("Show comments on Title. Saving");
    });

    expect(properties).toMatchObject({ press_to_pin_ms: 100 });
  });

  it("names a pin it shares with a listed comment by the one being saved", async () => {
    session.list = () => ({
      threads: [
        {
          threadId: "listed",
          resolved: false,
          createdAt: 1,
          comments: [],
          data: {
            createdByUserId: "viewer",
            quotedText: "",
            anchorKind: "element",
            artboard: "Slide 1",
            elementId: deckElement,
            label: "Title",
          },
        },
      ],
    });
    await pressOnSlide();
    renderDeck();
    await advance(0);
    openDeckComments();

    expect(
      document.querySelector(".pptx-pin")?.getAttribute("data-count"),
    ).toBe("2");
    expect(slidePinName()).toBe("Show comments on Title. Saving");
  });

  const unanswered: CommentSession["answer"] = () =>
    new Promise(() => undefined);
  const saved: CommentSession["answer"] = (request) => answerSaved(request);
  const refused = answerError("FORBIDDEN");
  const REFUSED = "You can't comment on this task.";

  // An unanswered comment says "Saving", and "Still saving" after 30 s.
  it.each([
    {
      pair: "one still saving, then one saving",
      first: unanswered,
      wait: 30_000,
      second: unanswered,
      says: "Still saving",
    },
    {
      pair: "one still saving, then one saved",
      first: unanswered,
      wait: 30_000,
      second: saved,
      says: "Still saving",
    },
    {
      pair: "one failed, then one saving",
      first: refused,
      wait: 0,
      second: unanswered,
      says: REFUSED,
    },
    {
      pair: "one saving, then one failed",
      first: unanswered,
      wait: 0,
      second: refused,
      says: REFUSED,
    },
    {
      pair: "one still saving, then one failed",
      first: unanswered,
      wait: 30_000,
      second: refused,
      says: REFUSED,
    },
  ])(
    "says the most serious state on a shared pin: $pair",
    async ({ first, wait, second, says }) => {
      session.answer = first;
      const threadId = await pressOnSlide();
      await advance(wait);
      session.answer = second;
      await pressOnSlide();
      await advance(0);
      renderDeck();
      await advance(0);
      openDeckComments();

      const failed = says === REFUSED;
      const pin = document.querySelector(".pptx-pin");
      expect(slidePinName()).toBe(`Show comments on Title. ${says}`);
      expect(pin?.getAttribute("data-saving")).toBe(failed ? null : says);
      expect(pin?.hasAttribute("data-failed")).toBe(failed);
      expect(pin?.getAttribute("data-count")).toBe("2");

      if (pin === null) throw new Error("there is no pin");
      fireEvent.click(pin);

      expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
        threadId,
      );
    },
  );
});

describe("the hover preview", () => {
  it("previews a comment being saved", async () => {
    const threadId = (await pressComment({})).request.ids.threadId;
    const element = document.createElement("div");
    document.body.appendChild(element);
    const editor = new Editor({
      element,
      extensions: [StarterKit],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    onTestFinished(() => {
      editor.destroy();
      element.remove();
    });
    renderInTask(
      <ThreadAnchorHoverPopover
        epicId={EPIC_ID}
        hostClient={session.client}
        artifactType="spec"
        artifactId={ARTIFACT_ID}
        laneThreads={null}
        laneDroppedAt={null}
        editor={editor}
        resolvedThreadIds={new Set<string>()}
        onActivateThread={() => undefined}
      />,
    );

    // The editor drops a foreign node once it observes it, so the hover delay
    // is run without yielding.
    const anchor = document.createElement("span");
    anchor.dataset.threadId = threadId;
    editor.view.dom.appendChild(anchor);
    fireEvent.pointerOver(anchor, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(
      screen.getByRole("button", { name: "Open thread" }).textContent,
    ).toContain("Needs attention");
  });
});

/** The sidebar as the comments panel mounts it, fed by the task's pushed list. */
function TaskSidebar() {
  return (
    <CommentSidebar
      epicId={EPIC_ID}
      hostClient={session.client}
      artifactType="canvas"
      artifactId={ARTIFACT_ID}
      laneThreads={useEpicLaneCommentThreads(ARTIFACT_ID)}
      laneDroppedAt={useEpicLaneCommentThreadsDroppedAt()}
      commentRoomAvailability={{ kind: "available" }}
      anchorPositions={{ positions: new Map() }}
      anchorsRead
      currentUserId="viewer"
      canModerate
      onActivateThread={() => undefined}
    />
  );
}

function pushThreads(threads: readonly CommentThreadWire[]): void {
  act(() => {
    getOpenEpicRegistry()
      .peek(EPIC_ID)
      ?.store.setState({
        recordsTransportStatus: "open",
        commentThreads: { byArtifactId: { [ARTIFACT_ID]: threads } },
      });
  });
}

const sidebarCards = () =>
  document.querySelectorAll('[data-slot="comment-thread-card"]');

/** Opens the one card, which then shows the comment's text and its actions. */
function openOnlyCard(threadId: string): Element {
  act(() => {
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, threadId);
  });
  expect(sidebarCards()).toHaveLength(1);
  return sidebarCards()[0];
}

const cardButtons = () =>
  Array.from(sidebarCards()[0].querySelectorAll("button"), (button) =>
    button.textContent.trim(),
  );

describe("a comment that is listed before its save is answered", () => {
  /** A comment on an element whose file does not have its id yet. */
  async function pressOnElementWithoutId(): Promise<PendingComment> {
    const stamper: ElementStamper = {
      stamp: () =>
        Promise.resolve({
          insertion: () =>
            Promise.resolve({
              insert: {
                boardPath: "index.html",
                servedSha256: SHA,
                startTagOffset: 6,
                tagName: "p",
              },
              sha256After: "b".repeat(64),
            }),
          disown: () => undefined,
        }),
      isInFile: () => Promise.resolve(false),
    };
    const saved = await savePendingComment(
      EPIC_ID,
      pendingDraft({
        anchor: {
          kind: "element",
          artboard: "index.html",
          elementId: null,
          label: "p",
        },
        selection: textSelection(null, { tid: null, marker: 6 }),
      }),
      CONTENT,
      stamper,
    );
    if (saved === null || saved === "page-changed")
      throw new Error("the comment was not taken");
    const pending = readPendingComment(EPIC_ID, saved.threadId);
    if (pending === null) throw new Error("no pending comment");
    return pending;
  }

  it.each([
    {
      list: "pushed",
      unanswered: answerLost,
      show: async (threads: readonly CommentThreadWire[]) => {
        pushThreads(threads);
        await advance(0);
      },
    },
    {
      list: "polled",
      unanswered: answerError("E_IDEMPOTENCY_OUTCOME_UNKNOWN"),
      show: async (threads: readonly CommentThreadWire[]) => {
        session.list = () => ({ threads: [...threads] });
        await advance(60_000);
      },
    },
  ])(
    "keeps its text when it is then refused and leaves the $list list",
    async ({ unanswered, show }) => {
      session.answer = unanswered;
      const { thread } = await pressOnElementWithoutId();
      renderInTask(<TaskSidebar />);
      await advance(0);
      await show([thread]);
      expect(sidebarCards()).toHaveLength(1);

      session.answer = answerError("E_COMMENT_BOARD_STALE");
      await advance(30_000);
      await show([]);

      const card = openOnlyCard(thread.threadId);
      expect(card.textContent).toContain("Needs attention");
      expect(card.textContent).toContain(
        "The page changed. Select the element again. Your text is kept.",
      );
      expect(cardButtons()).toEqual(
        expect.arrayContaining(["Edit", "Discard"]),
      );
      expect(cardButtons()).not.toContain("Retry");
    },
  );

  it("gives its card the listed comment's actions once the send is answered", async () => {
    const held = createDeferred<CreateCommentThreadResponse>();
    session.answer = () => held.promise;
    const { thread } = await pressComment({});
    renderInTask(<TaskSidebar />);
    pushThreads([thread]);
    await advance(0);
    openOnlyCard(thread.threadId);
    expect(cardButtons()).not.toContain("Reply");

    held.resolve(answerSaved(session.sends[0].request));
    await advance(0);

    expect(readPendingComment(EPIC_ID, thread.threadId)).toBeNull();
    expect(sidebarCards()).toHaveLength(1);
    expect(cardButtons()).toContain("Reply");
  });

  it("says it could not be confirmed after 10 minutes, and Discard leaves the listed comment", async () => {
    const { thread } = await pressComment({});
    renderInTask(<TaskSidebar />);
    pushThreads([thread]);

    await advance(10 * 60_000);

    const card = openOnlyCard(thread.threadId);
    expect(card.textContent).toContain("This comment could not be confirmed.");
    expect(cardButtons()).toEqual(expect.arrayContaining(["Retry", "Discard"]));

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await advance(0);

    expect(usePendingCommentStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
    expect(sidebarCards()).toHaveLength(1);
    expect(sidebarCards()[0].textContent).not.toContain("confirmed");
    expect(cardButtons()).toContain("Reply");
  });

  it("is one card and one pin in every render from the press to past the answer", async () => {
    const held = createDeferred<CreateCommentThreadResponse>();
    session.answer = () => held.promise;
    const shown: string[] = [];
    const record = () =>
      shown.push(
        `${sidebarCards().length} card, ${document.querySelectorAll("[data-comment-pin]").length} pin`,
      );
    renderInTask(
      <Profiler id="surfaces" onRender={record}>
        <TaskSidebar />
        <CanvasCommentPointPins
          scope={{
            epicId: EPIC_ID,
            artifactId: ARTIFACT_ID,
            artifactTitle: "Canvas",
            artifactType: "canvas",
            hostId: "host-1",
            viewTabId: "tab-1",
          }}
          registry={new CanvasFrameRegistry()}
          boards={new Map()}
          page="p1"
          viewport={{ x: 0, y: 0, zoom: 1 }}
          notes={new Map()}
        />
      </Profiler>,
    );
    await advance(0);
    const before = shown.length;

    const { thread } = await act(() =>
      pressComment({
        anchor: {
          kind: "canvas-point",
          page: "p1",
          x: 1,
          y: 2,
          label: "Point",
        },
      }),
    );
    await advance(0);
    pushThreads([thread]);
    await advance(0);
    held.resolve(answerSaved(session.sends[0].request));
    await advance(60_000);

    expect(new Set(shown.slice(before))).toEqual(new Set(["1 card, 1 pin"]));
  });
});

describe("a comment's box whose view turns away while the comment is saved", () => {
  const AT = { x: 10, y: 10, width: 100, height: 20 };
  const IN_VIEW: CommentedSurface = {
    ...STILL_COMMENT_SURFACE,
    locate: () => ({ pressed: AT, whole: AT }),
  };
  const TURNED_AWAY: CommentedSurface = {
    ...STILL_COMMENT_SURFACE,
    locate: () => "another-page",
  };

  // Saving a first comment puts an id on the element. The live page says it has
  // changed, or it leaves that to the computer, which refuses.
  it.each([
    {
      save: "finds its page changed",
      stamped: "page-changed" as const,
      // Its page may only have been turned.
      lost: undefined,
    },
    {
      save: "the computer refuses",
      stamped: "refused" as const,
      lost: "save",
    },
  ])(
    "says to go back, the element lost by $lost, when the answer of a save that $save comes then",
    async ({ stamped, lost }) => {
      const held = createDeferred<"page-changed" | "refused">();
      const stamper: ElementStamper = {
        stamp: () => held.promise,
        isInFile: () => Promise.resolve(false),
      };
      useAnchoredDraftStore.getState().setDraft(
        EPIC_ID,
        pendingDraft({
          anchor: {
            kind: "element",
            artboard: "index.html",
            elementId: null,
            label: "p",
          },
          selection: {
            ...textSelection(null, { tid: null, marker: 6 }),
            artifactId: ARTIFACT_ID,
            servedSha256: SHA,
          },
        }),
      );
      const box = (surface: CommentedSurface) => (
        <AnchoredDraftPopover
          epicId={EPIC_ID}
          artifactId={ARTIFACT_ID}
          tileId="tile-1"
          hostClient={session.client}
          isOnPage={() => false}
          onCreated={() => undefined}
          onClosed={() => undefined}
          surface={surface}
          sendToChat={null}
          stamper={stamper}
        />
      );
      const view = renderInTask(box(IN_VIEW));
      typeIntoEditor(composerEditorAt(0), "Needs attention");
      fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
      view.rerender(box(TURNED_AWAY));

      await act(async () => {
        held.resolve(stamped);
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(screen.getByRole("alert").textContent).toBe(
        "Go back to the element to send this. Your text is kept.",
      );
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.elementLost,
      ).toBe(lost);
    },
  );
});
