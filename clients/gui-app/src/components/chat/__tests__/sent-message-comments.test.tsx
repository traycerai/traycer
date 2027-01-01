import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/schemas";
import { UserMessageAttachmentGallery } from "@/components/chat/user-message-attachment-gallery";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  CANVAS_ARTIFACT_ID,
  addOtherTile,
  type IndexLaneRead,
  CANVAS_COMMENT,
  HTML_ARTIFACT_ID,
  HTML_COMMENT,
  onlyTileOf,
  openTaskWithChat,
  PAGE_NOTE,
  paneTabs,
  PAY_BUTTON,
  readThroughIndexLane,
  showArtifactSurface,
  showTaskRecords,
  type ArtifactSurface,
} from "@/lib/comments/__tests__/attached-comment-test-support";
import { copiedAttachments } from "@/lib/composer/copied-pr-quotes";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { markerOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

vi.mock("@/lib/composer/landing-image-store", () => ({
  onLandingImagesDeleted: vi.fn(),
  sessionObjectUrl: () => null,
  sessionImageBytes: () => null,
  getImageBytes: () => Promise.resolve(undefined),
}));

const TASK = "task-sent";
const CHAT = "chat-sent";

const surfaces: ArtifactSurface[] = [];

afterEach(() => {
  cleanup();
  for (const surface of surfaces.splice(0)) surface.dispose();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  getOpenEpicRegistry().disposeAll();
  vi.restoreAllMocks();
});

/** `handle` is the open task the chat is in, `null` for a chat outside one. */
function renderSent(
  annotations: ReadonlyArray<BrowserAnnotationRecord>,
  handle: OpenEpicStoreHandle | null,
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={handle}>
        <TooltipProvider>
          <UserMessageAttachmentGallery
            align="start"
            attachments={[]}
            browserAnnotations={annotations}
            annotationsFindUnitId="annotations"
            prQuotes={null}
          />
        </TooltipProvider>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

function buttonNames(within_: HTMLElement): ReadonlyArray<string | null> {
  return within(within_)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
}

describe("a sent message's comments", () => {
  it("shows one in full, with nothing to take off or open elsewhere", () => {
    renderSent([CANVAS_COMMENT], null);

    const card = screen.getByTestId("browser-annotation-card");
    expect(card.getAttribute("data-annotation-source")).toBe("canvas");
    expect(within(card).getByText("Make this bigger")).toBeTruthy();
    expect(within(card).getByText("Pay now")).toBeTruthy();
    expect(
      within(card)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open picture: Make this bigger (image unavailable)"]);
  });

  it("folds several into one card that opens them all to read", async () => {
    renderSent([PAGE_NOTE, CANVAS_COMMENT], null);
    expect(screen.queryByTestId("browser-annotation-card")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /2 comments in 2/ }));

    const reader = await screen.findByRole("dialog", {
      name: "Check the header",
    });
    fireEvent.click(
      within(reader).getByRole("button", { name: /Make this bigger/ }),
    );
    expect(
      screen.getByRole("dialog", { name: "Make this bigger" }),
    ).toBeTruthy();
  });
});

describe("a sent message's comments in an open task", () => {
  let viewTabId = "";
  let handle: OpenEpicStoreHandle;

  beforeEach(() => {
    ({ viewTabId, handle } = openTaskWithChat({
      epicId: TASK,
      chatId: CHAT,
      userId: "user-sent",
    }));
  });

  /** The artifact's surface comes up in the tile the press opened. */
  function surfaceOf(artifactId: string): ArtifactSurface {
    const surface = showArtifactSurface({
      epicId: TASK,
      artifactId,
      tileInstanceId: onlyTileOf(viewTabId, artifactId).instanceId,
    });
    surfaces.push(surface);
    return surface;
  }

  const placeOn = (boardPath: string) => ({
    boardPath,
    element: PAY_BUTTON,
    servedSha256: null,
  });

  const OPEN_PICTURE = "Open picture: Make this bigger (image unavailable)";
  const OPEN_WORDS = "Open in Checkout: Make this bigger, Pay now";

  it("gives one comment a button for its picture and one for its words", () => {
    renderSent([CANVAS_COMMENT], handle);

    expect(buttonNames(screen.getByTestId("browser-annotation-card"))).toEqual([
      OPEN_PICTURE,
      OPEN_WORDS,
    ]);
  });

  it("opens the artifact at the comment's place from its words", async () => {
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(screen.getByRole("button", { name: OPEN_WORDS }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(paneTabs(viewTabId)).toEqual([[CHAT], [CANVAS_ARTIFACT_ID]]);
    expect(surfaceOf(CANVAS_ARTIFACT_ID).places).toEqual([
      placeOn("boards/payment.html"),
    ]);
  });

  it.each([
    { key: "Enter", held: "{Enter>6/}" },
    { key: "Space", held: "[Space>6/]" },
  ])("opens the comment's place once while $key is held", async ({ held }) => {
    renderSent([CANVAS_COMMENT], handle);
    const button = screen.getByRole("button", { name: OPEN_WORDS });
    await userEvent.click(button);
    const surface = surfaceOf(CANVAS_ARTIFACT_ID);
    act(() => button.focus());

    await userEvent.keyboard(held);

    expect(surface.places).toEqual([
      placeOn("boards/payment.html"),
      placeOn("boards/payment.html"),
    ]);
  });

  it("opens the picture large from its picture, and no artifact", async () => {
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(screen.getByRole("button", { name: OPEN_PICTURE }));

    expect(
      await screen.findByRole("dialog", { name: "Make this bigger" }),
    ).toBeTruthy();
    expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
  });

  it("keeps only the picture button on a comment from the built-in browser", () => {
    renderSent([PAGE_NOTE], handle);

    // Its name goes on to say how far its picture has loaded.
    expect(buttonNames(screen.getByTestId("browser-annotation-card"))).toEqual([
      expect.stringMatching(/^Open picture: Check the header/),
    ]);
  });

  it("says the artifact has left the task, and opens nothing", async () => {
    const error = vi.spyOn(toast, "error");
    renderSent([CANVAS_COMMENT], handle);
    act(() => showTaskRecords(TASK, "canvas-deleted"));

    await userEvent.click(screen.getByRole("button", { name: OPEN_WORDS }));

    expect(error.mock.calls).toEqual([
      ["This artifact is no longer in the task"],
    ]);
    expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
  });

  /** The large view of the three, on the browser comment. */
  async function openView() {
    renderSent([PAGE_NOTE, CANVAS_COMMENT, HTML_COMMENT], handle);
    await userEvent.click(
      screen.getByRole("button", { name: /3 comments in 3/ }),
    );
    const reader = await screen.findByRole("dialog");
    return within(
      within(reader).getByRole("navigation", { name: "Attachments" }),
    );
  }

  const HTML_OPEN = "Open in Report: Make this bigger, Pay now";

  it("has an Open in the view for each canvas or page comment only", async () => {
    const listed = await openView();

    expect(
      listed
        .getAllByRole("button", { name: /^Open in / })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open in Checkout: Make this bigger, Pay now", HTML_OPEN]);
    // The browser comment is the one shown, with no Open under its words.
    expect(screen.getAllByRole("button", { name: /^Open in / })).toHaveLength(
      2,
    );
  });

  it("closes the view from Open and opens that comment's element", async () => {
    const listed = await openView();

    await userEvent.click(listed.getByRole("button", { name: HTML_OPEN }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(paneTabs(viewTabId)).toEqual([[CHAT], [HTML_ARTIFACT_ID]]),
    );
    expect(surfaceOf(HTML_ARTIFACT_ID).places).toEqual([placeOn("index.html")]);
  });

  // A phone has the words of the comment shown, and their Open, under it.
  it("opens from the Open under the words of the comment shown", async () => {
    const listed = await openView();
    await userEvent.click(
      listed.getAllByRole("button", { name: /^Make this bigger/ })[1],
    );
    const underWords = screen
      .getAllByRole("button", { name: HTML_OPEN })
      .filter((button) => button.closest("nav") === null);
    expect(underWords).toHaveLength(1);

    await userEvent.click(underWords[0]);

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(paneTabs(viewTabId)).toEqual([[CHAT], [HTML_ARTIFACT_ID]]),
    );
  });

  it("stays open when the artifact has left the task, and says why", async () => {
    const error = vi.spyOn(toast, "error");
    const listed = await openView();
    act(() => showTaskRecords(TASK, "canvas-deleted"));

    await userEvent.click(
      listed.getByRole("button", {
        name: "Open in Checkout: Make this bigger, Pay now",
      }),
    );

    expect(error.mock.calls).toEqual([
      ["This artifact is no longer in the task"],
    ]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
  });
});

describe("a sent message's comments read through the index lane", () => {
  let viewTabId = "";
  let handle: OpenEpicStoreHandle;
  let index: IndexLaneRead;
  const error = vi.fn();

  beforeEach(async () => {
    ({ viewTabId, handle } = openTaskWithChat({
      epicId: TASK,
      chatId: CHAT,
      userId: "user-sent",
    }));
    index = await readThroughIndexLane(TASK);
    error.mockReset();
    vi.spyOn(toast, "error").mockImplementation(error);
  });

  afterEach(() => {
    vi.useRealTimers();
    index.session.dispose();
  });

  const CANVAS_WORDS = "Open in Checkout: Make this bigger, Pay now";
  const REPORT_WORDS = "Open in Report: Make this bigger, Pay now";
  const words = (name: string): HTMLElement =>
    screen.getByRole("button", { name });
  const spinnerIn = (button: HTMLElement): Element | null =>
    button.querySelector("span[aria-hidden='true'].font-mono");
  const onlyChat = (): void => expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
  const opened = (artifactId: string): void =>
    expect(paneTabs(viewTabId)).toEqual([[CHAT], [artifactId]]);

  it("asks nothing when a bubble or the view is drawn", async () => {
    renderSent([CANVAS_COMMENT], handle);
    renderSent([PAGE_NOTE, CANVAS_COMMENT, HTML_COMMENT], handle);
    await userEvent.click(
      screen.getByRole("button", { name: /3 comments in 3/ }),
    );
    const reader = await screen.findByRole("dialog");
    expect(
      within(reader).getAllByRole("button", { name: /^Open in / }),
    ).toHaveLength(2);
    await index.answer();

    expect(index.asked()).toEqual([]);
  });

  it("opens from one press, once the late answer is in", async () => {
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(words(CANVAS_WORDS));
    onlyChat();
    await index.answer();

    expect(index.asked()).toEqual([CANVAS_ARTIFACT_ID]);
    opened(CANVAS_ARTIFACT_ID);
    expect(error).not.toHaveBeenCalled();
  });

  it("opens only what was pressed last, also when the earlier answer comes last", async () => {
    // The page is answered already, so its press does not wait.
    index.session.acquirePin(HTML_ARTIFACT_ID, "row");
    await index.answer();
    renderSent([CANVAS_COMMENT], handle);
    renderSent([HTML_COMMENT], handle);

    await userEvent.click(words(CANVAS_WORDS));
    await userEvent.click(words(REPORT_WORDS));
    opened(HTML_ARTIFACT_ID);
    await index.answer();

    opened(HTML_ARTIFACT_ID);
    expect(error).not.toHaveBeenCalled();
  });

  it("drops the answer once the person has chosen another tile", async () => {
    const choose = addOtherTile(viewTabId);
    act(() => choose("instance-chat"));
    renderSent([CANVAS_COMMENT], handle);
    const before = paneTabs(viewTabId);

    await userEvent.click(words(CANVAS_WORDS));
    act(() => choose("instance-other"));
    await index.answer();

    expect(paneTabs(viewTabId)).toEqual(before);
    expect(error).not.toHaveBeenCalled();
  });

  it("shows the wait from 300 ms until the answer, also after a second press", async () => {
    renderSent([CANVAS_COMMENT], handle);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const button = words(CANVAS_WORDS);
    const busy = (): string | null => button.getAttribute("aria-busy");

    fireEvent.click(button);
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(busy()).toBeNull();
    expect(spinnerIn(button)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(busy()).toBe("true");
    expect(spinnerIn(button)).not.toBeNull();

    // The earlier press ends here, which must not take the wait down.
    await act(() => {
      fireEvent.click(button);
      return Promise.resolve();
    });
    expect(busy()).toBe("true");

    await index.answer();

    expect(busy()).toBeNull();
    expect(spinnerIn(button)).toBeNull();
    opened(CANVAS_ARTIFACT_ID);
  });

  it("copies a waiting comment's words and none of its dots", () => {
    renderSent([CANVAS_COMMENT], handle);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const button = words(CANVAS_WORDS);
    fireEvent.click(button);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(spinnerIn(button)?.textContent).toMatch(/\S/);
    const range = document.createRange();
    range.selectNodeContents(document.body);

    const { blocks } = copiedAttachments(range, document.body);

    expect(blocks.map((block) => block.textContent)).toEqual([
      "Make this bigger",
      "Pay now",
      "Checkout",
    ]);
  });

  it("says a deleted artifact is no longer in the task", async () => {
    act(() => index.lane.remove([markerOf(CANVAS_ARTIFACT_ID)]));
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(words(CANVAS_WORDS));
    await index.answer();

    expect(error.mock.calls).toEqual([
      ["This artifact is no longer in the task"],
    ]);
    onlyChat();
  });

  it("says it can't be opened yet after 10 s without an answer", async () => {
    renderSent([CANVAS_COMMENT], handle);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(words(CANVAS_WORDS));
    await act(() => {
      vi.advanceTimersByTime(9_999);
      return Promise.resolve();
    });
    expect(error).not.toHaveBeenCalled();
    await act(() => {
      vi.advanceTimersByTime(1);
      return Promise.resolve();
    });

    expect(error.mock.calls).toEqual([["This artifact can't be opened yet"]]);
    await index.answer();
    onlyChat();
  });

  it.each([
    {
      when: "the session closes first",
      end: () => index.session.dispose(),
    },
    {
      when: "the connection closes for good",
      end: () => index.lane.session.closeFatally(),
    },
  ])("says it can't be opened yet when $when", async ({ end }) => {
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(words(CANVAS_WORDS));
    expect(error).not.toHaveBeenCalled();
    await act(() => {
      end();
      return Promise.resolve();
    });

    expect(error.mock.calls).toEqual([["This artifact can't be opened yet"]]);
    onlyChat();
  });

  it("keeps a press while the connection drops and comes back", async () => {
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(words(CANVAS_WORDS));
    await act(() => {
      index.lane.session.drop();
      return Promise.resolve();
    });
    expect(error).not.toHaveBeenCalled();
    onlyChat();
    await act(() => {
      index.lane.session.connect();
      return Promise.resolve();
    });
    await index.answer();

    opened(CANVAS_ARTIFACT_ID);
    expect(error).not.toHaveBeenCalled();
  });

  it("opens for a bubble that has left the chat's screen", async () => {
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(words(CANVAS_WORDS));
    cleanup();
    await index.answer();

    opened(CANVAS_ARTIFACT_ID);
  });

  /** The view of the two, showing the canvas comment. */
  async function openViewOnCanvas() {
    renderSent([CANVAS_COMMENT, HTML_COMMENT], handle);
    await userEvent.click(
      screen.getByRole("button", { name: /2 comments in 2/ }),
    );
    const reader = await screen.findByRole("dialog");
    const listed = within(
      within(reader).getByRole("navigation", { name: "Attachments" }),
    );
    const canvasOpen = screen.getAllByRole("button", {
      name: /^Open in Checkout:/,
    });
    const [listedOpen, underWords] = [
      canvasOpen.filter((button) => button.closest("nav") !== null),
      canvasOpen.filter((button) => button.closest("nav") === null),
    ];
    const showReport = async (): Promise<void> => {
      await userEvent.click(
        listed.getAllByRole("button", { name: /^Make this bigger/ })[1],
      );
    };
    return {
      listedOpen: listedOpen[0],
      underWords: underWords[0],
      showReport,
    };
  }

  /**
   * Makes the large view play an animation as it closes, which jsdom has none
   * of: it stays in the document until the animation is reported over.
   */
  function animateClosing(): () => void {
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const style = computed(element, pseudo);
        Object.defineProperty(style, "animationName", {
          configurable: true,
          get: () =>
            element.getAttribute("data-state") === "closed"
              ? "closing"
              : "opening",
        });
        return style;
      },
    );
    return () => {
      for (const element of document.querySelectorAll(
        "[data-state='closed']",
      )) {
        const ended = new Event("animationend", { bubbles: true });
        Object.defineProperty(ended, "animationName", { value: "closing" });
        act(() => {
          element.dispatchEvent(ended);
        });
      }
    };
  }

  it("opens nothing on an answer that comes while the view is still closing", async () => {
    const endClosing = animateClosing();
    const view = await openViewOnCanvas();

    await userEvent.click(view.listedOpen);
    await userEvent.keyboard("{Escape}");
    await index.answer();

    expect(screen.getByRole("dialog").getAttribute("data-state")).toBe(
      "closed",
    );
    onlyChat();
    expect(error).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    endClosing();
    expect(screen.queryByRole("dialog")).toBeNull();
    // A view that has closed runs what was left for it in a microtask after a
    // zero-delay timer.
    await act(() => {
      vi.runOnlyPendingTimers();
      return Promise.resolve();
    });
    onlyChat();
  });

  it("keeps a bubble's press when the large view of its message is opened and closed", async () => {
    renderSent([CANVAS_COMMENT], handle);

    await userEvent.click(words(CANVAS_WORDS));
    await userEvent.click(
      words("Open picture: Make this bigger (image unavailable)"),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await index.answer();

    opened(CANVAS_ARTIFACT_ID);
  });

  it("ends the wait when the view is closed", async () => {
    const view = await openViewOnCanvas();

    await userEvent.click(view.listedOpen);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await index.answer();

    onlyChat();
    expect(error).not.toHaveBeenCalled();
  });

  it.each(["underWords", "listedOpen"] as const)(
    "ends the wait of %s when another comment is shown",
    async (pressed) => {
      const view = await openViewOnCanvas();

      await userEvent.click(view[pressed]);
      await view.showReport();
      await index.answer();

      expect(screen.getByRole("dialog")).toBeTruthy();
      onlyChat();
      expect(error).not.toHaveBeenCalled();
    },
  );
});

describe("what the view's Open buttons are called", () => {
  const elementSaying = (textPreview: string) => ({
    ...PAY_BUTTON,
    textPreview,
  });
  const note = (annotationId: string, textPreview: string) => ({
    ...CANVAS_COMMENT,
    annotationId,
    elements: [elementSaying(textPreview)],
  });

  it.each([
    {
      when: "the same words are on different elements",
      records: [note("first", "Pay now"), note("second", "Cancel")],
      names: [
        "Open in Checkout: Make this bigger, Pay now",
        "Open in Checkout: Make this bigger, Cancel",
      ],
    },
    {
      when: "the words and the element's detail are the same",
      records: [note("first", "Pay now"), note("second", "Pay now")],
      names: [
        "Open in Checkout: Make this bigger, Pay now",
        "Open in Checkout: Make this bigger, Pay now, 2",
      ],
    },
    {
      when: "they are on two artifacts with the same title",
      records: [
        note("first", "Pay now"),
        {
          ...note("second", "Pay now"),
          source: { ...CANVAS_COMMENT.source, artifactId: HTML_ARTIFACT_ID },
        },
      ],
      names: [
        "Open in Checkout: Make this bigger, Pay now",
        "Open in Checkout: Make this bigger, Pay now, 2",
      ],
    },
    {
      when: "a comment's own words end in the number another is given",
      records: [
        { ...note("first", "Pay now"), comment: "Fix it", elements: [] },
        { ...note("second", "Pay now"), comment: "Fix it", elements: [] },
        { ...note("third", "Pay now"), comment: "Fix it, 2", elements: [] },
      ],
      names: [
        "Open in Checkout: Fix it",
        "Open in Checkout: Fix it, 2",
        "Open in Checkout: Fix it, 2, 2",
      ],
    },
  ])("tells them apart when $when", async ({ records, names }) => {
    const { handle } = openTaskWithChat({
      epicId: TASK,
      chatId: CHAT,
      userId: "user-sent",
    });
    renderSent(records, handle);
    await userEvent.click(screen.getByRole("button", { name: /^\d comments/ }));
    const reader = await screen.findByRole("dialog");
    const listed = within(
      within(reader).getByRole("navigation", { name: "Attachments" }),
    );

    expect(
      listed
        .getAllByRole("button", { name: /^Open in / })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(names);
  });
});
