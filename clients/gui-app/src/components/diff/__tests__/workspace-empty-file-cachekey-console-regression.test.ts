import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { File } from "@pierre/diffs";
import { Editor } from "@pierre/diffs/edit";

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

describe("discarding a workspace draft", () => {
  it("returns to the empty file after discarding both typed lines", async () => {
    const errors = vi.spyOn(console, "error");
    const container = makeContainer();
    const instance = new File({ useTokenTransformer: true });
    const file = { name: "empty.txt", contents: "" };
    const attached = Promise.withResolvers<void>();
    const editor = new Editor(
      "file",
      { onAttach: () => attached.resolve() },
      "empty-workspace",
    );
    const visible = () =>
      container.shadowRoot?.querySelector("[data-content]")?.textContent ?? "";
    try {
      instance.hydrate({
        file: { ...file, cacheKey: "empty-workspace" },
        fileContainer: container,
      });
      await instance.prepareForEditing();
      const detach = editor.edit(instance);
      await attached.promise;
      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: "line one\nline two",
        },
      ]);
      await vi.waitFor(() => expect(visible()).toContain("line two"));
      detach();
      instance.render({ file });
      await vi.waitFor(() => expect(visible()).not.toContain("line one"));
      expect(visible()).not.toContain("line two");
      expect(errors).not.toHaveBeenCalled();
    } finally {
      instance.cleanUp();
      container.remove();
      errors.mockRestore();
    }
  });
});
