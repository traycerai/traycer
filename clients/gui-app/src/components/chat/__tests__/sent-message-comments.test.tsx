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
  CANVAS_COMMENT,
  HTML_ARTIFACT_ID,
  HTML_COMMENT,
  onlyTileOf,
  openTaskWithChat,
  PAGE_NOTE,
  paneTabs,
  PAY_BUTTON,
  showArtifactSurface,
  showTaskRecords,
  type ArtifactSurface,
} from "@/lib/comments/__tests__/attached-comment-test-support";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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

  const HTML_OPEN = "Open in Report: Make this bigger";

  it("has an Open in the view for each canvas or page comment only", async () => {
    const listed = await openView();

    expect(
      listed
        .getAllByRole("button", { name: /^Open in / })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open in Checkout: Make this bigger", HTML_OPEN]);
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
        name: "Open in Checkout: Make this bigger",
      }),
    );

    expect(error.mock.calls).toEqual([
      ["This artifact is no longer in the task"],
    ]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(paneTabs(viewTabId)).toEqual([[CHAT]]);
  });
});
