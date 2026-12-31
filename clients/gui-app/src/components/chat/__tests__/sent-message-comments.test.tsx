import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/schemas";
import { UserMessageAttachmentGallery } from "@/components/chat/user-message-attachment-gallery";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CANVAS_COMMENT } from "@/lib/comments/__tests__/attached-comment-test-support";

vi.mock("@/lib/composer/landing-image-store", () => ({
  onLandingImagesDeleted: vi.fn(),
  sessionObjectUrl: () => null,
  sessionImageBytes: () => null,
  getImageBytes: () => Promise.resolve(undefined),
}));

afterEach(() => {
  cleanup();
});

function sentAnnotation(): BrowserAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId: "ann-7f3a",
    tabId: "t-1",
    sessionId: "s-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example Domain",
    source: {
      kind: "browser",
      tabId: "t-1",
      sessionId: "s-1",
      origin: "https://example.com",
      pageUrl: "https://example.com/",
      pageTitle: "Example Domain",
    },
    capturedAt: 1_700_000_000_000,
    comment: "Make this hero section pop more",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [
      {
        selector: "main > h1",
        tagName: "h1",
        elementId: null,
        classNames: [],
        textPreview: "Example Domain",
        ariaRole: "heading",
        accessibleName: "Example Domain",
        boundingBox: {
          x: 60,
          y: 90,
          width: 420,
          height: 40,
          top: 90,
          right: 480,
          bottom: 130,
          left: 60,
        },
        computedStyles: [],
      },
    ],
    imageFileName: "browser-annotation-ann-7f3a.png",
    imageHash: "hash-ann-7f3a",
    droppedElementCount: 0,
  };
}

function renderSent(annotations: ReadonlyArray<BrowserAnnotationRecord>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <UserMessageAttachmentGallery
          align="start"
          attachments={[]}
          browserAnnotations={annotations}
          annotationsFindUnitId="annotations"
          prQuotes={null}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("a sent message's comments", () => {
  it("shows one in full, with nothing to take off or open elsewhere", () => {
    renderSent([CANVAS_COMMENT]);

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
    renderSent([sentAnnotation(), CANVAS_COMMENT]);
    expect(screen.queryByTestId("browser-annotation-card")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /2 comments in 2/ }));

    const reader = await screen.findByRole("dialog", {
      name: "Make this hero section pop more",
    });
    fireEvent.click(
      within(reader).getByRole("button", { name: /Make this bigger/ }),
    );
    expect(
      screen.getByRole("dialog", { name: "Make this bigger" }),
    ).toBeTruthy();
  });
});
