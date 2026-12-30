import { installPdfCanvas, tablePictureRequest } from "./pdf-canvas";
import { describe, expect, it, onTestFinished } from "vitest";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { JSONContent } from "@tiptap/core";
import { serializeArtifactMarkdown } from "@/lib/artifacts/artifact-export";
import { artifactDocumentBundle } from "@/editor-core";
import { attachedFragmentOf } from "@/editor-core/__tests__/artifact-ingest-readers";
import { createArtifactExport } from "@/lib/artifacts";
import { unzipSync } from "fflate";

/**
 * Still round-trips through a real `Y.XmlFragment` rather than handing the
 * builder its input string back: the export used to serialize the fragment
 * itself, so parsing and re-serializing here keeps these expectations pinned to
 * the same bytes that change moved OUT of the builder.
 */
function createBody(markdown: string): string {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("artifact-body");
  prosemirrorJSONToYXmlFragment(
    artifactDocumentBundle.schema,
    artifactDocumentBundle.markdownManager.parse(markdown),
    fragment,
  );
  return serializeArtifactMarkdown(fragment);
}

describe("serializeArtifactMarkdown", () => {
  it("rejects an unsupported block without changing the live document", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const fragment = doc.getXmlFragment("artifact-body");
    const good = new Y.XmlElement("paragraph");
    good.insert(0, [new Y.XmlText("Keep this text")]);
    const unsupported = new Y.XmlElement("unknownExportBlock");
    unsupported.insert(0, [new Y.XmlText("Keep this block too")]);
    fragment.insert(0, [good, unsupported]);
    const before = Y.encodeStateAsUpdate(doc);

    expect
      .soft(() => serializeArtifactMarkdown(fragment))
      .toThrow("Artifact document could not be serialized.");
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it("writes a host reference into the file as its text without changing the live document", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const fragment = doc.getXmlFragment("artifact-body");
    // The element the host writes for a raw `spec:` reference in Markdown an
    // agent wrote.
    const mention = new Y.XmlElement("mention");
    mention.setAttribute("contextType", "spec");
    mention.setAttribute("id", "spec-1");
    mention.setAttribute("epicId", "epic-1");
    mention.setAttribute("label", "Delivery plan");
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [
      new Y.XmlText("See "),
      mention,
      new Y.XmlText(" for details."),
    ]);
    fragment.insert(0, [paragraph]);
    const before = Y.encodeStateAsUpdate(doc);

    expect(serializeArtifactMarkdown(fragment)).toBe(
      "See spec:Delivery plan for details.",
    );
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    expect(paragraph.toArray()[1]).toBe(mention);
  });

  it("exports adjacent text without normalizing the live Yjs nodes", () => {
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const fragment = doc.getXmlFragment("artifact-body");
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("First"), new Y.XmlText(" second")]);
    fragment.insert(0, [paragraph]);
    const before = Y.encodeStateAsUpdate(doc);

    expect(serializeArtifactMarkdown(fragment)).toBe("First second");
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });
});

describe("createArtifactExport", () => {
  it("requires at least one artifact", async () => {
    await expect(
      createArtifactExport({
        artifacts: [],
        format: "markdown",
        archive: true,
        archiveTitle: "Empty",
      }),
    ).rejects.toThrow("Select at least one artifact to export.");
  });

  it("rejects multiple artifacts without an archive", async () => {
    await expect(
      createArtifactExport({
        artifacts: [
          {
            id: "artifact-1",
            title: "First",
            markdown: createBody("# First"),
            parentId: null,
          },
          {
            id: "artifact-2",
            title: "Second",
            markdown: createBody("# Second"),
            parentId: null,
          },
        ],
        format: "markdown",
        archive: false,
        archiveTitle: "ignored",
      }),
    ).rejects.toThrow("Individual export requires exactly one artifact.");
  });

  it("exports one artifact as canonical Markdown", async () => {
    const result = await createArtifactExport({
      artifacts: [
        {
          id: "artifact-1",
          title: "Release plan",
          markdown: createBody("# Release plan\n\n- [ ] Ship it"),
          parentId: null,
        },
      ],
      format: "markdown",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(result.suggestedName).toBe("Release plan.md");
    expect(result.blob.type).toBe("text/markdown;charset=utf-8");
    expect(await result.blob.text()).toBe("# Release plan\n\n- [ ] Ship it");
  });

  it("writes the same repaired Markdown in an individual download and a nested ZIP entry", async () => {
    const fragment = attachedFragmentOf(artifactDocumentBundle.schema, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "word" },
            { type: "text", text: ":", marks: [{ type: "bold" }] },
          ],
        },
      ],
    });
    onTestFinished(() => fragment.doc?.destroy());
    const leaf = {
      id: "child",
      parentId: "root",
      title: "Note",
      markdown: serializeArtifactMarkdown(fragment),
    };
    const common = { archiveTitle: "Pages", format: "markdown" } as const;
    const file = await createArtifactExport({
      ...common,
      archive: false,
      artifacts: [leaf],
    });
    const zip = await createArtifactExport({
      ...common,
      archive: true,
      artifacts: [
        { id: "root", parentId: null, title: "Plan", markdown: "Index" },
        leaf,
      ],
    });
    const entries = unzipSync(new Uint8Array(await zip.blob.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual([
      "Plan/Note.md",
      "Plan/Plan.md",
    ]);
    expect(await file.blob.text()).toBe("wor&#100;**:**");
    expect(entries["Plan/Note.md"]).toEqual(
      new Uint8Array(await file.blob.arrayBuffer()),
    );
  });

  it("creates cross-platform-safe, collision-deduped ZIP entries in selected order", async () => {
    const result = await createArtifactExport({
      artifacts: [
        {
          id: "parent",
          title: "Roadmap?/Q3",
          markdown: createBody("# Parent"),
          parentId: null,
        },
        {
          id: "child",
          title: "roadmap:/q3",
          markdown: createBody("# Child"),
          parentId: null,
        },
        {
          id: "reserved",
          title: "CON",
          markdown: createBody("# Reserved"),
          parentId: null,
        },
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "../Quarter: 3",
    });

    expect(result.suggestedName).toBe("Quarter 3.zip");
    expect(result.blob.type).toBe("application/zip");
    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(Object.keys(entries)).toEqual([
      "Roadmap Q3.md",
      "roadmap q3 (2).md",
      "_CON.md",
    ]);
    expect(new TextDecoder().decode(entries["Roadmap Q3.md"])).toBe("# Parent");
    expect(new TextDecoder().decode(entries["roadmap q3 (2).md"])).toBe(
      "# Child",
    );
    expect(new TextDecoder().decode(entries["_CON.md"])).toBe("# Reserved");
  });

  it("lays nested artifacts out as folders under their parent", async () => {
    const source = (
      id: string,
      title: string,
      parentId: string | null,
    ): {
      id: string;
      title: string;
      parentId: string | null;
      markdown: string;
    } => ({ id, title, parentId, markdown: `# ${id}` });
    const result = await createArtifactExport({
      artifacts: [
        source("spec", "Spec", null),
        source("story", "Story", "spec"),
        source("ticket", "Ticket", "story"),
        // Same stem as its parent: claims a distinct name in that folder.
        source("echo", "spec", "spec"),
        source("loose", "Loose", "not-in-export"),
        // A parent cycle has no root; its members surface at the top level.
        source("cycle-a", "Cycle A", "cycle-b"),
        source("cycle-b", "Cycle B", "cycle-a"),
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "Epic",
    });

    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(
      Object.fromEntries(
        Object.entries(entries).map(([path, bytes]) => [
          path,
          new TextDecoder().decode(bytes),
        ]),
      ),
    ).toEqual({
      "Spec/Spec.md": "# spec",
      "Spec/Story/Story.md": "# story",
      "Spec/Story/Ticket.md": "# ticket",
      "Spec/spec (2).md": "# echo",
      "Loose.md": "# loose",
      "Cycle A/Cycle A.md": "# cycle-a",
      "Cycle A/Cycle B.md": "# cycle-b",
    });
  });

  it("keeps a surviving child under an unreadable parent's folder and writes no file for the parent", async () => {
    const result = await createArtifactExport({
      artifacts: [
        { id: "parent", title: "Plan", parentId: null, markdown: null },
        { id: "kid", title: "Kid", parentId: "parent", markdown: "# k" },
        { id: "loose", title: "Loose", parentId: null, markdown: "# l" },
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "Epic",
      skipUnreadable: true,
    });

    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual(["Loose.md", "Plan/Kid.md"]);
  });

  it("fails by title on an unreadable body unless the export skips unreadable ones", async () => {
    await expect(
      createArtifactExport({
        artifacts: [
          { id: "a", title: "A", parentId: null, markdown: "# a" },
          { id: "b", title: "B", parentId: null, markdown: null },
        ],
        format: "markdown",
        archive: true,
        archiveTitle: "Epic",
      }),
    ).rejects.toThrow();
  });

  it("writes no empty archive when nothing was readable", async () => {
    await expect(
      createArtifactExport({
        artifacts: [
          { id: "a", title: "A", parentId: null, markdown: null },
          { id: "b", title: "B", parentId: "a", markdown: null },
        ],
        format: "markdown",
        archive: true,
        archiveTitle: "Epic",
        skipUnreadable: true,
      }),
    ).rejects.toThrow("No artifacts could be exported.");
  });

  it("never gives a folder and a file the same archive path", async () => {
    const result = await createArtifactExport({
      artifacts: [
        { id: "parent", title: "Plan.md", parentId: null, markdown: "# p" },
        { id: "kid", title: "Kid", parentId: "parent", markdown: "# k" },
        // Written `Plan.md`, which is the folder's name above.
        { id: "leaf", title: "Plan", parentId: null, markdown: "# l" },
        // Written `Spec.md`: a different name from the folder `Spec/` - kept.
        { id: "spec", title: "Spec", parentId: null, markdown: "# s" },
        { id: "spec-kid", title: "Kid", parentId: "spec", markdown: "# sk" },
        { id: "spec-twin", title: "Spec", parentId: null, markdown: "# st" },
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "Epic",
    });

    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual([
      "Plan (2).md",
      "Plan.md/Kid.md",
      "Plan.md/Plan.md.md",
      "Spec.md",
      "Spec/Kid.md",
      "Spec/Spec.md",
    ]);
  });

  it("keeps deeply nested paths within the Windows path budget", async () => {
    const longTitle = (label: string): string => `${label} ${"x".repeat(150)}`;
    const chain = Array.from({ length: 6 }, (_, depth) => ({
      id: `level-${depth}`,
      title: longTitle(`Level ${depth}`),
      parentId: depth === 0 ? null : `level-${depth - 1}`,
      markdown: `# ${depth}`,
    }));
    const result = await createArtifactExport({
      artifacts: chain,
      format: "pdf",
      archive: true,
      archiveTitle: "Deep",
    });

    const paths = Object.keys(
      unzipSync(new Uint8Array(await result.blob.arrayBuffer())),
    );
    expect(paths).toHaveLength(chain.length);
    for (const path of paths) {
      expect(path.length).toBeLessThanOrEqual(200);
    }
    // A flat export keeps its full-length stems.
    const flat = await createArtifactExport({
      artifacts: [{ ...chain[0], parentId: null }],
      format: "markdown",
      archive: false,
      archiveTitle: "ignored",
    });
    expect(flat.suggestedName).toBe(`${"Level 0 " + "x".repeat(112)}.md`);
  });

  it("keeps a long parent title whole when only files sit under it", async () => {
    const title = `Parent ${"p".repeat(83)}`;
    const result = await createArtifactExport({
      artifacts: [
        { id: "parent", title, parentId: null, markdown: "# p" },
        { id: "kid", title: "Kid", parentId: "parent", markdown: "# k" },
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "Epic",
    });

    const entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual([
      `${title}/Kid.md`,
      `${title}/${title}.md`,
    ]);
  });

  it("preserves complete Unicode code points in exported filenames", async () => {
    const result = await createArtifactExport({
      artifacts: [
        {
          id: "unicode",
          title: `${"a".repeat(119)}🐇tail`,
          markdown: createBody("Unicode"),
          parentId: null,
        },
      ],
      format: "markdown",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(result.suggestedName).toBe(`${"a".repeat(119)}🐇.md`);

    // 120 code points, not 120 UTF-16 units: a single file is not held to
    // the archive path budget.
    const astral = await createArtifactExport({
      artifacts: [
        {
          id: "astral",
          title: "🐇".repeat(130),
          markdown: createBody("Astral"),
          parentId: null,
        },
      ],
      format: "markdown",
      archive: false,
      archiveTitle: "ignored",
    });
    expect(astral.suggestedName).toBe(`${"🐇".repeat(120)}.md`);
  });

  it("exports a PDF Blob with a valid PDF signature", async () => {
    const result = await createArtifactExport({
      artifacts: [
        {
          id: "artifact-pdf",
          title: "Design",
          markdown: createBody("# Design\n\nPortable content"),
          parentId: null,
        },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(result.suggestedName).toBe("Design.pdf");
    expect(result.blob.type).toBe("application/pdf");
    const signature = new TextDecoder().decode(
      new Uint8Array(await result.blob.arrayBuffer()).slice(0, 5),
    );
    expect(signature).toBe("%PDF-");
  });

  const paragraph = (text: string) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  const cell = (text: string) => ({
    type: "tableCell",
    content: [paragraph(text)],
  });
  const row = (...content: JSONContent[]) => ({ type: "tableRow", content });
  const table = (...content: JSONContent[]) => ({ type: "table", content });

  function hostedPage(...content: JSONContent[]) {
    return {
      id: "page",
      title: "Page",
      parentId: null,
      markdown: null,
      pdfBody: JSON.stringify({ type: "doc", content }),
    };
  }

  async function readPdfText(data: Uint8Array) {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data });
    try {
      const doc = await task.promise;
      const items: { text: string; x: number; y: number }[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const text = await page.getTextContent();
        for (const item of text.items) {
          if ("str" in item && item.str.trim()) {
            items.push({
              text: item.str,
              x: Number(item.transform[4]),
              y: Number(item.transform[5]),
            });
          }
        }
      }
      return items;
    } finally {
      await task.destroy();
    }
  }

  async function pdfText(...content: JSONContent[]) {
    const { blob } = await createArtifactExport({
      artifacts: [hostedPage(...content)],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });
    return readPdfText(new Uint8Array(await blob.arrayBuffer()));
  }

  it("keeps a sibling PDF and aligns merged headers and body cells in the ZIP", async () => {
    const header = (text: string) => ({ ...cell(text), type: "tableHeader" });
    const page = hostedPage(
      table(
        row(header("A"), header("B"), header("C")),
        row(
          { ...cell("Merged"), attrs: { colspan: 2, rowspan: 3 } },
          cell("Upper"),
        ),
        row({ type: "tableCell", content: [table(row(cell("Lower")))] }),
      ),
      table(
        row({ ...header("Heading"), attrs: { colspan: 2 } }),
        row({ ...cell("Both"), attrs: { rowspan: 2 } }, cell("One")),
        row(cell("Two")),
        row({ ...cell("Footer"), attrs: { colspan: 2 } }),
      ),
    );
    const { blob } = await createArtifactExport({
      artifacts: [
        { id: "good", title: "Good", parentId: null, markdown: "Sibling" },
        page,
      ],
      format: "pdf",
      archive: true,
      archiveTitle: "Pages",
      skipUnreadable: true,
    });
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(await readPdfText(files["Good.pdf"])).toMatchObject([
      { text: "Sibling" },
    ]);
    const items = await readPdfText(files["Page.pdf"]);
    expect(items.map((item) => item.text)).toEqual([
      "A",
      "B",
      "C",
      "Merged",
      "Upper",
      "Lower",
      "Heading",
      "Both",
      "One",
      "Two",
      "Footer",
    ]);
    expect(items[4].x).toBeCloseTo(items[2].x);
    expect(items[5].x).toBeCloseTo(items[2].x);
    expect(items[9].x).toBeCloseTo(items[8].x);
  });

  it("preserves an inline code example but describes unmarked unresolved pictures", async () => {
    const text = "![diagram](chart.png)";
    const items = await pdfText(
      {
        type: "paragraph",
        content: [{ type: "text", text, marks: [{ type: "code" }] }],
      },
      paragraph(text),
    );
    expect(items.map((item) => item.text)).toEqual([text, "diagram"]);
  });

  it("keeps later columns when the first row is short and skips empty tables", async () => {
    const items = await pdfText(
      table(),
      table(row()),
      table(row(cell("First")), row(cell("Left"), cell("Right")), row()),
    );
    expect(items.map((item) => item.text)).toEqual(["First", "Left", "Right"]);
  });

  it("keeps the cell contents when the span cannot fit even the column gutters", async () => {
    const items = await pdfText(
      table(
        row({ ...cell("Label"), attrs: { colspan: Number.MAX_SAFE_INTEGER } }),
        row(cell("Left"), cell("Right")),
      ),
    );
    expect(items.map((item) => item.text)).toEqual(["Label", "Left", "Right"]);
  });

  it("exports a header taller than a page even without pictures", async () => {
    const items = await pdfText(
      table(
        row({ ...cell("Long heading ".repeat(600)), type: "tableHeader" }),
        row(cell("Body")),
      ),
    );
    expect(items.at(-1)?.text).toBe("Body");
  });

  it("starts each paragraph in a hosted table cell on its own line", async () => {
    const items = await pdfText(
      table(
        row({
          type: "tableCell",
          content: [paragraph("First"), paragraph("Second")],
        }),
      ),
    );
    expect(items.map((item) => item.text)).toEqual(["First", "Second"]);
    expect(items[1].y).toBeLessThan(items[0].y);
  });

  it("retains descriptions and nested text from unfamiliar PDF nodes", async () => {
    const items = await pdfText(
      { type: "futureBlock", attrs: { alt: "Diagram" } },
      { type: "futureContainer", content: [paragraph("Nested")] },
      {
        type: "paragraph",
        content: [{ type: "futureInline", attrs: { label: "Reference" } }],
      },
    );
    expect(items.map((item) => item.text)).toEqual([
      "Diagram",
      "Nested",
      "Reference",
    ]);
  });

  it.each(["wide", "tall", "list", "quote", "merged"] as const)(
    "paints a %s table picture and describes a truncated picture in a PDF archive",
    async (layout) => {
      const canvas = installPdfCanvas();
      const png = canvas
        .createCanvas(
          layout === "tall" ? 100 : 2048,
          layout === "tall" ? 2100 : 100,
        )
        .toDataURL("image/png")
        .split(",")[1];
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const image = (key: string, alt: string) => ({
        type: "image",
        attrs: {
          attachmentHash: key.repeat(64),
          mediaType: "image/png",
          alt,
          src: `images/${key}.png`,
        },
      });
      const diagram = image("a", "Diagram in a table");
      const caption = {
        type: "paragraph",
        content: [{ type: "text", text: "Diagram" }],
      };
      const nested = [caption, diagram];
      const cells = {
        wide: [diagram],
        merged: [diagram],
        tall: [diagram],
        list: [
          {
            type: "bulletList",
            content: [{ type: "listItem", content: nested }],
          },
        ],
        quote: [{ type: "blockquote", content: nested }],
      }[layout];
      const doc = {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content:
                  layout === "merged"
                    ? [
                        {
                          type: "tableHeader",
                          attrs: { colspan: 2 },
                          content: [caption],
                        },
                      ]
                    : ["Left", "Right"].map((text) => ({
                        type: "tableHeader",
                        content: [paragraph(text)],
                      })),
              },
              {
                type: "tableRow",
                content: [
                  { type: "tableCell", content: cells },
                  { type: "tableCell", content: [caption] },
                ],
              },
            ],
          },
          image("b", "Unavailable preview"),
        ],
      };
      const readImage = (_artifactId: string, hash: string) =>
        Promise.resolve({
          bytes: hash.startsWith("a") ? bytes : bytes.slice(0, 24),
          mediaType: "image/png",
        });

      const result = await createArtifactExport({
        artifacts: [
          {
            id: "image-export",
            title: "Images",
            parentId: null,
            markdown: null,
            pdfBody: JSON.stringify(doc),
          },
        ],
        format: "pdf",
        archive: true,
        archiveTitle: "Image export",
        readImage,
      });

      const entries = unzipSync(
        new Uint8Array(await result.blob.arrayBuffer()),
      );
      const pdfBytes = entries["Images.pdf"];
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const task = pdfjs.getDocument({ data: pdfBytes });
      const document = await task.promise;
      try {
        const page = await document.getPage(1);
        const text = await page.getTextContent();
        expect(
          text.items
            .flatMap((item) => ("str" in item ? [item.str] : []))
            .join(" "),
        ).toContain("Unavailable preview");
        const operators = await page.getOperatorList();
        const paint = operators.fnArray.indexOf(pdfjs.OPS.paintImageXObject);
        expect(paint).toBeGreaterThan(0);
        const matrix = operators.fnArray.lastIndexOf(
          pdfjs.OPS.transform,
          paint,
        );
        const transform: unknown = operators.argsArray[matrix];
        if (!Array.isArray(transform))
          throw new Error("Missing image placement");
        if (layout === "tall")
          expect(Math.abs(Number(transform[3]))).toBeGreaterThan(600);
        else expect(Math.abs(Number(transform[0]))).toBeGreaterThan(200);
        expect(Math.abs(Number(transform[0]))).toBeLessThan(258);
      } finally {
        await task.destroy();
      }
    },
  );

  it("paints images in a single-column table header and body across all pages", async () => {
    const result = await createArtifactExport(tablePictureRequest(""));
    const pdfBytes = new Uint8Array(await result.blob.arrayBuffer());
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: pdfBytes });
    const document = await task.promise;
    try {
      let painted = 0;
      for (
        let pageNumber = 1;
        pageNumber <= document.numPages;
        pageNumber += 1
      ) {
        const page = await document.getPage(pageNumber);
        const operators = await page.getOperatorList();
        painted += operators.fnArray.filter(
          (operator) => operator === pdfjs.OPS.paintImageXObject,
        ).length;
      }
      expect(painted).toBe(2);
    } finally {
      await task.destroy();
    }
  });

  it("reports which selected artifact is unavailable", async () => {
    await expect(
      createArtifactExport({
        artifacts: [
          {
            id: "missing",
            title: "Missing review",
            markdown: null,
            parentId: null,
          },
        ],
        format: "markdown",
        archive: true,
        archiveTitle: "Reviews",
      }),
    ).rejects.toThrow('Artifact "Missing review" is unavailable for export.');
  });
});
