import { afterEach, describe, expect, it, vi } from "vitest";
import { commentAnchorStatus, HtmlSource } from "@traycer/html-source";
import { QueryClient } from "@tanstack/react-query";
import {
  commentAnchorForSelection,
  htmlCommentRootArtboard,
  literalCommentSelection,
  normalizeCommentTextRange,
  resolveHtmlCommentArtboard,
} from "@/lib/comments/frame-comment-anchor";
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import { buildArtifactDocument } from "@/lib/sandbox/artifact-serving/artifact-document";
import {
  closeComposedPages,
  loaded,
  optionsFor,
  runComposedPage,
  UNMARKED_PAGES,
} from "@/lib/sandbox/artifact-serving/__tests__/composed-page-support";
import {
  BOARD_PATH,
  bridgePosting,
  canvasElement,
  disposeBridges,
  registryServing,
  realBridge,
  quotedSelection,
  textSelection,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";

describe("normalizeCommentTextRange", () => {
  it("maps raw offsets onto the whitespace-collapsed text", () => {
    const fullText = "Hello   brave   world";
    const quote = "brave   world";

    expect(
      normalizeCommentTextRange(fullText, { start: 8, end: 21, quote }),
    ).toEqual({ startOffset: 6, endOffset: 17, quotedText: "brave world" });
  });

  it("ignores leading whitespace of the element text", () => {
    expect(
      normalizeCommentTextRange("   Hello world", {
        start: 9,
        end: 14,
        quote: "world",
      }),
    ).toEqual({ startOffset: 6, endOffset: 11, quotedText: "world" });
  });

  it("picks the occurrence the raw offset points at when the quote repeats", () => {
    expect(
      normalizeCommentTextRange("ab ab", { start: 3, end: 5, quote: "ab" }),
    ).toEqual({ startOffset: 3, endOffset: 5, quotedText: "ab" });
  });
});

describe("literalCommentSelection", () => {
  afterEach(disposeBridges);

  it("re-targets a generated element to its nearest literal parent", async () => {
    const bridge = realBridge();
    const parent = canvasElement({ tid: "card", tagName: "section" });
    const lookup = vi
      .spyOn(bridge, "literalAncestor")
      .mockResolvedValue(parent);
    const selection = textSelection(
      { start: 0, end: 5 },
      {
        tid: "generated-child",
        generated: true,
      },
    );

    const result = await literalCommentSelection(selection, bridge);

    expect(lookup).toHaveBeenCalledWith({ tid: "generated-child" });
    expect(result?.retargeted).toBe(true);
    expect(result?.selection.element).toBe(parent);
    expect(result?.selection.textRange).toBeNull();
  });

  it("gives null when a generated element has no literal parent", async () => {
    const bridge = realBridge();
    vi.spyOn(bridge, "literalAncestor").mockResolvedValue(null);
    const selection = textSelection(null, { tid: null, generated: true });

    expect(await literalCommentSelection(selection, bridge)).toBeNull();
  });
});

describe("openFrameCommentDraft", () => {
  afterEach(() => {
    disposeBridges();
    closeComposedPages();
  });

  // A page keeps a reader's mouse from selecting text while comments are on,
  // so the pick is made from what the page itself says of the paragraph.
  it.each(UNMARKED_PAGES)(
    "says to comment on the whole page for words picked on a page $which",
    async ({ rest }) => {
      const page = runComposedPage(
        buildArtifactDocument(
          `<section data-tid="pay"><p>Pay Details</p></section>${rest}`,
          { ...optionsFor(true), canvasLinks: "native", nonce: "n" },
        ),
      );
      const bridge = bridgePosting(page.deliver);
      page.window.postMessage = (message: unknown) => bridge.receive(message);
      bridge.frameLoaded();
      loaded(page);
      const paragraph = await bridge.describeElement({ selector: "p" });
      if (paragraph === null) throw new Error("no paragraph in the page");
      const registry = registryServing(bridge, "sha-served");

      await expect(
        openFrameCommentDraft({
          epicId: "epic-1",
          tileId: "tile-1",
          artifactType: "html",
          selection: quotedSelection("Pay Details", 0, 3, paragraph),
          bridge,
          board: registry.get(BOARD_PATH),
          registry,
          queryClient: new QueryClient(),
          isCurrent: () => true,
        }),
      ).resolves.toBe(
        "You can't comment on this part of the page. Comment on the whole page instead.",
      );
    },
  );
});

describe("resolveHtmlCommentArtboard", () => {
  const folderArtifact = {
    layout: "folder",
    relativePath: undefined,
    folderName: "report",
  } as const;
  const fileArtifact = {
    layout: "file",
    relativePath: "notes/report.html",
    folderName: "report.html",
  } as const;

  it("stores a loose file's basename and resolves it back to the nested manifest entry", () => {
    const selection = {
      ...textSelection(null, { tid: "heading" }),
      boardPath: htmlCommentRootArtboard(fileArtifact),
    };
    const { anchor } = commentAnchorForSelection(selection, null, null);

    expect(anchor).toMatchObject({
      kind: "element",
      artboard: "report.html",
    });
    if (anchor.kind !== "element" && anchor.kind !== "text")
      throw new Error("Expected an element anchor");
    expect(resolveHtmlCommentArtboard(fileArtifact, anchor.artboard)).toBe(
      "notes/report.html",
    );
    expect(resolveHtmlCommentArtboard(folderArtifact, anchor.artboard)).toBe(
      "index.html",
    );
  });

  it.each(["index.html", "report.html"])(
    "resolves the root name %s to index.html in a folder artifact",
    (artboard) => {
      expect(resolveHtmlCommentArtboard(folderArtifact, artboard)).toBe(
        "index.html",
      );
    },
  );

  it.each(["index.html", "report.html"])(
    "resolves the root name %s to the file's own path in a loose-file artifact",
    (artboard) => {
      expect(resolveHtmlCommentArtboard(fileArtifact, artboard)).toBe(
        "notes/report.html",
      );
    },
  );

  it.each(["about.html", "boards/main.html"])(
    "keeps the non-root path %s as written",
    (artboard) => {
      expect(resolveHtmlCommentArtboard(folderArtifact, artboard)).toBe(
        artboard,
      );
    },
  );
});

describe("commentAnchorForSelection", () => {
  it.each(["root", null])(
    "anchors script-built text to its literal container (tid %s)",
    (tid) => {
      const source =
        tid === null ? "<div></div>" : '<div data-tid="root"></div>';
      const selection = quotedSelection("Hello", 0, 5, {
        tid,
        marker: 0,
        tagName: "div",
        generated: false,
      });
      const draft = commentAnchorForSelection(
        selection,
        "Hello",
        new HtmlSource(source),
      );

      expect(draft).toMatchObject({
        anchor: { kind: "element", elementId: tid, label: 'div "Hello"' },
        quotedText: 'div "Hello"',
        generatedText: true,
      });
      if (tid !== null)
        expect(
          commentAnchorStatus(source, { kind: "element", elementId: tid }),
        ).toBe("present");
      const literal = commentAnchorForSelection(
        selection,
        "Hello",
        new HtmlSource(source.replace("></div>", ">Hello</div>")),
      );
      expect(literal).toMatchObject({
        anchor: { kind: "text", elementId: tid, startOffset: 0, endOffset: 5 },
        quotedText: "Hello",
        generatedText: false,
      });
    },
  );
});
