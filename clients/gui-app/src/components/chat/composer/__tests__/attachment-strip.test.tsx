import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CANVAS_COMMENT } from "@/lib/comments/__tests__/attached-comment-test-support";
import { AttachmentStrip } from "../attachments/attachment-strip";

afterEach(() => {
  cleanup();
});

describe("AttachmentStrip", () => {
  it("renders document-order badges for duplicate image filenames", () => {
    render(
      <AttachmentStrip
        content={duplicateImageContent()}
        onRemoveImage={() => undefined}
        locked={false}
        onReplaceContent={() => undefined}
        comments={null}
        fetcher={{
          scopeKey: "test-scope",
          fetch: () => Promise.reject(new Error("unused")),
        }}
        sessionObjectUrl={() => null}
      />,
    );

    expect(
      screen
        .getAllByRole("button", { name: /^Open Image#/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Open Image#1: image.png",
      "Open Image#2: image.png",
      "Open Image#3: image.png",
    ]);
    expect(
      screen.getByRole("button", { name: "Open Image#2: image.png" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove Image#3: image.png" }),
    ).toBeTruthy();
  });

  it("opens the viewer at the clicked chip and steps to the next image", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AttachmentStrip
          content={duplicateImageContent()}
          onRemoveImage={() => undefined}
          locked={false}
          onReplaceContent={() => undefined}
          comments={null}
          fetcher={{
            scopeKey: "test-scope",
            fetch: () => Promise.reject(new Error("unused")),
          }}
          sessionObjectUrl={() => null}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Open Image#1: image.png" }),
    );

    const dialog = await screen.findByRole("dialog");
    within(dialog).getByRole("status", { name: "Image 1 of 3" });
    expect(within(dialog).getByRole("img").getAttribute("src")).toBe(
      "data:image/png;base64,img-1",
    );

    fireEvent.keyDown(dialog, { key: "ArrowRight" });

    within(dialog).getByRole("status", { name: "Image 2 of 3" });
    expect(within(dialog).getByRole("img").getAttribute("src")).toBe(
      "data:image/png;base64,img-2",
    );
  });

  it("removes from the list one by one or all at once, and undoes either", () => {
    render(<Box images={2} records={[note(1), note(2), CANVAS_COMMENT]} />);

    fireEvent.click(screen.getByRole("button", { name: /3 comments in 2/ }));
    const list = screen.getByRole("group", { name: "Attachments" });
    expect(within(list).getByText("2 images, 3 comments")).toBeTruthy();

    fireEvent.click(
      within(list).getAllByRole("button", { name: "Remove annotation" })[0],
    );
    expect(within(list).queryByText("Note 1")).toBeNull();
    expect(within(list).getByText("Removed 1 comment")).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Undo" }));
    expect(
      within(list)
        .getAllByText(/^Note/)
        .map((words) => words.textContent),
    ).toEqual(["Note 1", "Note 2"]);

    fireEvent.click(within(list).getByRole("button", { name: "Remove all" }));
    expect(within(list).getByText("No attachments")).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Undo" }));
    expect(within(list).getByText("2 images, 3 comments")).toBeTruthy();
    expect(
      within(list).getByRole("button", { name: "Open Image#2: image.png" }),
    ).toBeTruthy();

    fireEvent.click(within(list).getByRole("button", { name: "Done" }));
    expect(
      screen.getByRole("button", { name: /3 comments in 2/ }),
    ).toBeTruthy();
  });

  it("offers no undo once the text has changed", () => {
    render(<Box images={2} records={[note(1), note(2)]} />);
    fireEvent.click(screen.getByRole("button", { name: /2 comments on/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Image#1: image.png" }),
    );
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Type" }));

    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("takes nothing off a message being sent", () => {
    const quote: JsonContent = {
      type: "blockquote",
      content: ["PR acme/garden#482", "description", "", "Adds petals."].map(
        (text) => ({
          type: "paragraph",
          content: text === "" ? [] : [{ type: "text", text }],
        }),
      ),
    };
    render(
      <TooltipProvider>
        <AttachmentStrip
          content={{
            type: "doc",
            content: [
              quote,
              { type: "paragraph", content: [imageNode("img-1")] },
            ],
          }}
          onRemoveImage={() => undefined}
          locked
          onReplaceContent={() => undefined}
          fetcher={FETCHER}
          sessionObjectUrl={() => null}
          comments={{
            records: [note(1)],
            remove: () => () => undefined,
            listAction: "Edit",
            imageFetcher: FETCHER,
            sessionObjectUrl: () => null,
            opensIn: { epicId: "epic-1", covers: [] },
          }}
        />
      </TooltipProvider>,
    );
    expect(
      screen
        .getAllByRole("button", { name: /^Remove/ })
        .map((button) => [
          button.getAttribute("aria-label"),
          button.hasAttribute("disabled"),
        ]),
    ).toEqual([
      ["Remove annotation", true],
      ["Remove quote", true],
    ]);
  });
});

const FETCHER = {
  scopeKey: "test-scope",
  fetch: () => Promise.reject(new Error("unused")),
};

function note(number: number): BrowserAnnotationRecord {
  const source = {
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example",
  };
  return {
    kind: "browser-annotation",
    annotationId: `note-${String(number)}`,
    ...source,
    source: { kind: "browser", ...source },
    capturedAt: 1,
    comment: `Note ${String(number)}`,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: "note.png",
    imageHash: `hash-${String(number)}`,
    droppedElementCount: 0,
  };
}

/** A message box as its surfaces wire one: the document and its comments change. */
function Box(props: {
  readonly images: number;
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
}) {
  const [nodes, setNodes] = useState<ReadonlyArray<JsonContent>>(() =>
    Array.from({ length: props.images }, (_, index) =>
      imageNode(`img-${String(index + 1)}`),
    ),
  );
  const [records, setRecords] = useState(props.records);
  return (
    <TooltipProvider>
      <button
        type="button"
        onClick={() => setNodes([...nodes, { type: "text", text: "more" }])}
      >
        Type
      </button>
      <AttachmentStrip
        content={{
          type: "doc",
          content: [{ type: "paragraph", content: [...nodes] }],
        }}
        onRemoveImage={(id) =>
          setNodes((current) => current.filter((node) => node.attrs?.id !== id))
        }
        locked={false}
        onReplaceContent={(before) =>
          setNodes(before.content?.[0].content ?? [])
        }
        fetcher={FETCHER}
        sessionObjectUrl={() => null}
        comments={{
          records,
          remove: (ids) => {
            setRecords(records.filter((item) => !ids.has(item.annotationId)));
            return () => setRecords(records);
          },
          listAction: "Edit",
          imageFetcher: FETCHER,
          sessionObjectUrl: () => null,
          opensIn: { epicId: "epic-1", covers: [] },
        }}
      />
    </TooltipProvider>
  );
}

function duplicateImageContent(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          imageNode("img-1"),
          { type: "text", text: " and " },
          imageNode("img-2"),
          { type: "text", text: " then " },
          imageNode("img-3"),
        ],
      },
    ],
  };
}

function imageNode(id: string): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id,
      fileName: "image.png",
      b64content: id,
      mimeType: "image/png",
      size: id.length,
    },
  };
}
