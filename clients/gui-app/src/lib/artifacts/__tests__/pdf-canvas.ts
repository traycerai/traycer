import { createRequire } from "node:module";
import { vi, onTestFinished } from "vitest";

// Use PDF.js's Node canvas for real pixel decoding and drawing in the DOM test.
export function installPdfCanvas() {
  const require = createRequire(import.meta.url);
  interface CanvasModule {
    Image: new () => {
      set src(value: Buffer | string);
      decode(): Promise<void>;
    };
    createCanvas(
      width: number,
      height: number,
    ): {
      toDataURL(type: string): string;
      getContext(type: "2d"): {
        fillRect(x: number, y: number, w: number, h: number): void;
      };
    };
  }
  const canvas = createRequire(require.resolve("pdfjs-dist/package.json"))(
    "@napi-rs/canvas",
  ) as CanvasModule;
  const blobs = new Map<string, Blob>();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL(blob: Blob) {
        const key = `blob:picture-${blobs.size}`;
        blobs.set(key, blob);
        return key;
      }
      static override revokeObjectURL(url: string) {
        blobs.delete(url);
      }
    },
  );
  vi.stubGlobal(
    "Image",
    class extends canvas.Image {
      private blob: Blob | undefined;
      override set src(value: Buffer | string) {
        if (typeof value === "string") this.blob = blobs.get(value);
        else super.src = value;
      }
      override async decode() {
        if (!this.blob) throw new Error("Expected a local object URL");
        super.src = Buffer.from(await this.blob.arrayBuffer());
        await super.decode();
      }
    },
  );
  const factory: {
    createElement(
      tag: string,
      options: ElementCreationOptions | undefined,
    ): unknown;
  } = document;
  const create = factory.createElement.bind(factory);
  const spy = vi
    .spyOn(factory, "createElement")
    .mockImplementation((name, options) =>
      name === "canvas" ? canvas.createCanvas(1, 1) : create(name, options),
    );
  onTestFinished(() => {
    spy.mockRestore();
    vi.unstubAllGlobals();
  });
  return canvas;
}

export function tablePictureRequest(headerAlt: string) {
  const canvas = installPdfCanvas();
  const png = canvas
    .createCanvas(400, 600)
    .toDataURL("image/png")
    .split(",")[1];
  const bytes = Uint8Array.from(atob(png), (character) =>
    character.charCodeAt(0),
  );
  const row = (type: string, key: string, alt: string) => {
    const image = {
      type: "image",
      attrs: { attachmentHash: key.repeat(64), mediaType: "image/png", alt },
    };
    return { type: "tableRow", content: [{ type, content: [image] }] };
  };
  const table = {
    type: "table",
    content: [row("tableHeader", "a", headerAlt), row("tableCell", "b", "")],
  };
  return {
    artifacts: [
      {
        id: "pictures",
        title: "Table images",
        parentId: null,
        markdown: null,
        pdfBody: JSON.stringify({ type: "doc", content: [table] }),
      },
    ],
    format: "pdf" as const,
    archive: false,
    archiveTitle: "ignored",
    readImage: () => Promise.resolve({ bytes, mediaType: "image/png" }),
  };
}
