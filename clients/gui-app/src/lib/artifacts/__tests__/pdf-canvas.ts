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
