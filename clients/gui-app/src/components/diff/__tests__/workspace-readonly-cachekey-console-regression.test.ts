import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { File } from "@pierre/diffs";

const originalGetContextDescriptor = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext",
);
let originalPostMessage: typeof window.postMessage;
beforeAll(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      font: "",
      measureText: (text: string) => ({ width: text.length * 8 }),
    }),
  });
  originalPostMessage = window.postMessage.bind(window);
  const realPostMessage = originalPostMessage;
  window.postMessage = (message: unknown) => realPostMessage(message, "*");
});

afterAll(() => {
  if (originalGetContextDescriptor !== undefined) {
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "getContext",
      originalGetContextDescriptor,
    );
  }
  window.postMessage = originalPostMessage;
});

function makeContainer(): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

describe("workspace file refresh", () => {
  it.each([undefined, "file-key"])(
    "paints the shorter read-only file after reactivation (key %s)",
    async (cacheKey) => {
      const errors = vi.spyOn(console, "error");
      const container = makeContainer();
      const instance = new File({});
      const lines = () =>
        Array.from(
          container.shadowRoot?.querySelectorAll(
            "[data-content] > [data-line]",
          ) ?? [],
          (line) => line.textContent,
        );
      try {
        const file = {
          name: "src/index.ts",
          contents: "line one\nline two\nline three",
          cacheKey,
        };
        instance.hydrate({ file, fileContainer: container });
        await vi.waitFor(() =>
          expect(lines()).toEqual(["line one", "line two", "line three"]),
        );
        // A key identifies immutable contents. A changed disk file needs a new key.
        instance.render({
          file: {
            ...file,
            contents: "line one",
            cacheKey: cacheKey === undefined ? undefined : "new-file-key",
          },
        });
        await vi.waitFor(() => expect(lines()).toEqual(["line one"]));
        expect(errors).not.toHaveBeenCalled();
      } finally {
        instance.cleanUp();
        container.remove();
        errors.mockRestore();
      }
    },
  );
});
