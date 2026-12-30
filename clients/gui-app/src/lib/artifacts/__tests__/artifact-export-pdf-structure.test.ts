import { installPdfCanvas, tablePictureRequest } from "./pdf-canvas";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { serializeArtifactMarkdown } from "@/lib/artifacts/artifact-export";
import { artifactDocumentBundle } from "@/editor-core";
import type { TDocumentDefinitions } from "pdfmake/interfaces";

interface PdfMakeTestState {
  definition: TDocumentDefinitions | null;
}

const pdfMake = vi.hoisted(() => {
  const state: PdfMakeTestState = { definition: null };
  return {
    state,
    addVirtualFileSystem: vi.fn(),
    createPdf: vi.fn((definition: TDocumentDefinitions) => {
      state.definition = definition;
      return {
        getBlob: () => Promise.resolve(new Blob(["%PDF-mocked"])),
      };
    }),
  };
});

vi.mock("pdfmake/build/pdfmake", () => ({ default: pdfMake }));
vi.mock("pdfmake/build/vfs_fonts", () => ({
  "Roboto-Bold.ttf": "bold-font-data",
  "Roboto-Regular.ttf": "regular-font-data",
}));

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

describe("PDF artifact export", () => {
  beforeEach(() => {
    vi.resetModules();
    pdfMake.addVirtualFileSystem.mockClear();
    pdfMake.createPdf.mockClear();
    pdfMake.state.definition = null;
  });

  it("retries PDF initialization after a transient font-loading failure", async () => {
    pdfMake.addVirtualFileSystem
      .mockImplementationOnce(() => {
        throw new Error("temporary font-loading failure");
      })
      .mockImplementationOnce(() => undefined);
    const { createArtifactExport } = await import("@/lib/artifacts");
    const request = {
      artifacts: [
        {
          id: "retry-pdf",
          title: "Retry PDF",
          markdown: createBody("# Retry"),
          parentId: null,
        },
      ],
      format: "pdf" as const,
      archive: false,
      archiveTitle: "ignored",
    };

    await expect(createArtifactExport(request)).rejects.toThrow(
      "temporary font-loading failure",
    );
    await expect(createArtifactExport(request)).resolves.toMatchObject({
      suggestedName: "Retry PDF.pdf",
    });
    expect(pdfMake.addVirtualFileSystem).toHaveBeenCalledTimes(2);
  });

  it("uses the snapshot for PDF even when the Markdown would lose bold punctuation", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");
    await createArtifactExport({
      artifacts: [
        {
          id: "punctuation",
          title: "Note",
          parentId: null,
          markdown: "a**!**",
          pdfBody: JSON.stringify({
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "a" },
                  { type: "text", text: "!", marks: [{ type: "bold" }] },
                ],
              },
            ],
          }),
        },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });
    expect(pdfMake.state.definition).toMatchObject({
      content: [{ text: [{ text: "a" }, { text: "!", bold: true }] }],
    });
  });

  it("renders Markdown semantics as structured PDF content", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");

    await createArtifactExport({
      artifacts: [
        {
          id: "structured-pdf",
          title: "Structured PDF",
          parentId: null,
          markdown: createBody(
            "# Design\n\nA **bold** and *italic* paragraph.\n\n- One\n- Two\n\n| A | B |\n| - | - |\n| 1 | 2 |",
          ),
        },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(pdfMake.addVirtualFileSystem).toHaveBeenCalledWith({
      "Roboto-Bold.ttf": "bold-font-data",
      "Roboto-Regular.ttf": "regular-font-data",
    });
    expect(pdfMake.state.definition).toMatchObject({
      content: [
        {
          style: "heading1",
          text: [{ text: "Design" }],
        },
        {
          text: [
            { text: "A " },
            { text: "bold", bold: true },
            { text: " and " },
            { text: "italic", italics: true },
            { text: " paragraph." },
          ],
        },
        {
          ul: [{}, {}],
        },
        {
          table: {
            headerRows: 1,
            body: [
              [
                { bold: true, text: [{ text: "A" }] },
                { bold: true, text: [{ text: "B" }] },
              ],
              [{ text: [{ text: "1" }] }, { text: [{ text: "2" }] }],
            ],
          },
        },
      ],
    });
  });

  it("uses a remote image's description without fetching or printing its signed URL", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected network request"));
    onTestFinished(() => fetch.mockRestore());

    await createArtifactExport({
      artifacts: [
        {
          id: "diagram-pdf",
          title: "Diagram",
          parentId: null,
          markdown: createBody(
            "![System diagram](https://assets.example.test/diagram.png?signature=private-value)",
          ),
        },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });

    const definition = JSON.stringify(pdfMake.state.definition);
    expect(fetch).not.toHaveBeenCalled();
    expect(definition).not.toMatch(
      /assets\.example\.test|diagram\.png|private-value/,
    );
    expect(JSON.stringify(pdfMake.state.definition?.content)).toContain(
      "System diagram",
    );
  });

  it("draws JPEG, WebP, GIF and sanitized SVG as still PNGs", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");
    const canvas = installPdfCanvas().createCanvas(8, 8);
    const decode = (base64: string) =>
      Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const pictures = [
      ...["image/jpeg", "image/webp"].map((mediaType) => ({
        mediaType,
        bytes: decode(canvas.toDataURL(mediaType).split(",")[1]),
      })),
      {
        mediaType: "image/gif",
        bytes: decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
      },
      {
        mediaType: "image/svg+xml",
        bytes: new TextEncoder().encode(
          '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="rgb(20, 10, 50)"/></svg>',
        ),
      },
    ];
    const content = pictures.map(({ mediaType }, i) => ({
      type: "image",
      attrs: { attachmentHash: String(i).repeat(64), alt: mediaType },
    }));
    await createArtifactExport({
      artifacts: [
        {
          id: "drawings",
          title: "Drawings",
          parentId: null,
          markdown: null,
          pdfBody: JSON.stringify({ type: "doc", content }),
        },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
      readImage: (_id, hash) => Promise.resolve(pictures[Number(hash[0])]),
    });
    const rendered = JSON.stringify(pdfMake.state.definition?.content);
    expect(rendered.match(/data:image\/png;base64,/g)).toHaveLength(
      pictures.length,
    );
  });

  function pictureRequest(signal: AbortSignal) {
    const canvas = installPdfCanvas();
    const png = canvas.createCanvas(4, 4).toDataURL("image/png").split(",")[1];
    const bytes = Uint8Array.from(atob(png), (character) =>
      character.charCodeAt(0),
    );
    return {
      artifacts: [
        {
          id: "drawing",
          title: "Drawing",
          parentId: null,
          markdown: null,
          pdfBody: JSON.stringify({
            type: "doc",
            content: [
              {
                type: "image",
                attrs: {
                  attachmentHash: "e".repeat(64),
                  alt: "Picture description",
                },
              },
            ],
          }),
        },
      ],
      format: "pdf" as const,
      archive: false,
      archiveTitle: "ignored",
      signal,
      readImage: () => Promise.resolve({ bytes, mediaType: "image/png" }),
    };
  }

  it.each(["timeout", "cancel"])(
    "releases a stalled decode on %s",
    async (reason) => {
      const { createArtifactExport } = await import("@/lib/artifacts");
      const controller = new AbortController();
      const request = pictureRequest(controller.signal);
      const decode = vi
        .spyOn(Image.prototype, "decode")
        .mockReturnValue(new Promise<void>(() => undefined));
      const revoke = vi.spyOn(URL, "revokeObjectURL");
      onTestFinished(() => {
        decode.mockRestore();
        revoke.mockRestore();
        vi.useRealTimers();
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const exporting = createArtifactExport(request);
      const settled = exporting.then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(() => expect(decode).toHaveBeenCalled());
      if (reason === "cancel") controller.abort();
      await vi.advanceTimersByTimeAsync(reason === "cancel" ? 0 : 30_000);
      expect(revoke).toHaveBeenCalledTimes(1);
      if (reason === "cancel") {
        expect(await settled).toMatchObject({ name: "AbortError" });
        expect(pdfMake.createPdf).not.toHaveBeenCalled();
      } else {
        await expect(exporting).resolves.toMatchObject({
          suggestedName: "Drawing.pdf",
        });
        expect(JSON.stringify(pdfMake.state.definition?.content)).toContain(
          "Picture description",
        );
      }
    },
  );

  it("falls back to descriptions when both table layouts reject pictures", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");
    const rejectLayout = () => ({
      getBlob: () =>
        Promise.reject(
          new Error("Content cannot fit on a page within the available space."),
        ),
    });
    pdfMake.createPdf
      .mockImplementationOnce(rejectLayout)
      .mockImplementationOnce(rejectLayout);

    await createArtifactExport(tablePictureRequest("Picture description"));
    expect(pdfMake.createPdf).toHaveBeenCalledTimes(3);
    const originalLayout = JSON.stringify(pdfMake.createPdf.mock.calls[0]?.[0]);
    const noHeaderRepeatLayout = JSON.stringify(
      pdfMake.createPdf.mock.calls[1]?.[0],
    );
    expect(originalLayout).toContain('"headerRows":1');
    expect(noHeaderRepeatLayout).not.toContain('"headerRows":1');
    expect(originalLayout).toContain("data:image/png;base64,");
    expect(noHeaderRepeatLayout).toContain("data:image/png;base64,");
    const rendered = JSON.stringify(pdfMake.state.definition?.content);
    expect(rendered).toContain("Picture description");
    expect(rendered).toContain("Image unavailable");
    expect(rendered).not.toContain("data:image/png;base64,");
  });

  it.each([
    "In C++17 and C++20 it differs.",
    "Use i++ and j++ here.",
    "++all of it++",
  ])("keeps every plus sign of %j", async (text) => {
    const { createArtifactExport } = await import("@/lib/artifacts");

    await createArtifactExport({
      artifacts: [
        { id: "plus-pdf", title: "Plus PDF", parentId: null, markdown: text },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(pdfMake.state.definition).toMatchObject({
      content: [{ text: [{ text }] }],
    });
  });

  it("writes underlined words without plus signs", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");
    const fragment = new Y.Doc().getXmlFragment("artifact-body");
    prosemirrorJSONToYXmlFragment(
      artifactDocumentBundle.schema,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Read " },
              { type: "text", text: "this", marks: [{ type: "underline" }] },
              { type: "text", text: " first." },
            ],
          },
        ],
      },
      fragment,
    );
    const markdown = serializeArtifactMarkdown(fragment);

    await createArtifactExport({
      artifacts: [
        { id: "underline-pdf", title: "Underline", parentId: null, markdown },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(markdown).toBe("Read this first.");
    expect(pdfMake.state.definition).toMatchObject({
      content: [{ text: [{ text: "Read this first." }] }],
    });
  });

  it("preserves Mermaid and wireframe sources as labeled code blocks", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");
    const mermaidSource = "flowchart TD\n  A --> B";
    const wireframeSource =
      '<div data-kind="hero">\n  <h1>Exact wireframe</h1>\n</div>';

    await createArtifactExport({
      artifacts: [
        {
          id: "visual-pdf",
          title: "Visual PDF",
          parentId: null,
          markdown: createBody(
            `\`\`\`mermaid\n${mermaidSource}\n\`\`\`\n\n\`\`\`wireframe\n${wireframeSource}\n\`\`\``,
          ),
        },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(pdfMake.state.definition).toMatchObject({
      content: [
        {
          stack: [
            { text: "Mermaid source", bold: true },
            {
              text: mermaidSource,
              fontSize: 9,
              background: "#f3f4f6",
              preserveLeadingSpaces: true,
            },
          ],
        },
        {
          stack: [
            { text: "UI preview source", bold: true },
            {
              text: wireframeSource,
              fontSize: 9,
              background: "#f3f4f6",
              preserveLeadingSpaces: true,
            },
          ],
        },
      ],
    });
  });

  it("renders nested task lists as markerless stacks with inline checkboxes", async () => {
    const { createArtifactExport } = await import("@/lib/artifacts");

    await createArtifactExport({
      artifacts: [
        {
          id: "tasks-pdf",
          title: "Tasks PDF",
          parentId: null,
          markdown: createBody(
            "- [ ] Draft copy\n- [x] Ship release\n  - [ ] Notify team",
          ),
        },
      ],
      format: "pdf",
      archive: false,
      archiveTitle: "ignored",
    });

    expect(pdfMake.state.definition).toMatchObject({
      content: [
        {
          stack: [
            {
              stack: [
                {
                  text: [{ text: "☐ " }, { text: "Draft copy" }],
                },
              ],
            },
            {
              stack: [
                {
                  text: [{ text: "☑ " }, { text: "Ship release" }],
                },
                {
                  stack: [
                    {
                      stack: [
                        {
                          text: [{ text: "☐ " }, { text: "Notify team" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(pdfMake.state.definition)).not.toContain('"ul"');
  });
});
