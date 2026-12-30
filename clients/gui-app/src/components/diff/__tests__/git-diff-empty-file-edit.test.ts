import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  File,
  FileDiff,
  parseDiffFromFile,
  parsePatchFiles,
} from "@pierre/diffs";
import { Editor } from "@pierre/diffs/edit";

// Empty untracked files have no clickable hunk. Exercise both editor surfaces
// directly to distinguish the entry point from the first keystroke.
// Both patches are restored in `afterAll`: an unrestored `window.postMessage`
// override leaks into every other test file Vitest schedules onto the same
// worker for the rest of the run (React's scheduler falls back to
// `postMessage` for task scheduling in jsdom, so a forced-origin wrapper left
// in place silently corrupts an unrelated test's retry/scheduling timing -
// see `workspace-empty-file-edit.test.ts` for the incident this traced back
// to).
// Captured as a descriptor (not a direct `.getContext` value reference) so
// restoring it later never reads as an unbound method extraction.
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

describe("empty untracked Git-diff editor attach (real @pierre/diffs library)", () => {
  it("parses the host's empty-untracked patch as the confirmed zero-hunk new-file shape", () => {
    const parsed = parsePatchFiles(
      `diff --git a/empty.txt b/empty.txt
new file mode 100644
index 000000000..e69de29bb
`,
      { cacheKeyPrefix: "empty-untracked-host-patch" },
    );
    const fileDiff = parsed[0]?.files[0];

    expect(fileDiff.type).toBe("new");
    expect(fileDiff.hunks).toHaveLength(0);
    expect(fileDiff.additionLines).toHaveLength(0);
    expect(fileDiff.deletionLines).toHaveLength(0);
  });

  it("parseDiffFromFile(null, empty newFile) produces a full, non-partial diff", () => {
    const fileDiff = parseDiffFromFile(null, {
      name: "empty.txt",
      contents: "",
    });
    expect(fileDiff.isPartial).toBe(false);
    expect(fileDiff.type).toBe("new");
  });

  it("accepts the first edit via FileDiff on an empty new file", async () => {
    const fileDiff = parseDiffFromFile(null, {
      name: "empty-filediff-attach.txt",
      contents: "",
    });
    const instance = new FileDiff({ useTokenTransformer: true });
    instance.hydrate({ fileDiff, fileContainer: makeContainer() });

    const attached = Promise.withResolvers<void>();
    const editor = new Editor("file-diff", {
      onAttach: () => attached.resolve(),
    });
    await instance.prepareForEditing();
    const detach = editor.edit(instance);
    await attached.promise;

    expect(() => {
      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: "X",
        },
      ]);
    }).not.toThrow();
    expect(editor.getText()).toBe("X");

    detach();
  });

  it("attaches a real, edit-accepting editor via File for an empty new-file diff", async () => {
    const instance = new File({ useTokenTransformer: true });
    instance.hydrate({
      file: { name: "empty-file-attach.txt", contents: "" },
      fileContainer: makeContainer(),
    });

    const attached = Promise.withResolvers<void>();
    const editor = new Editor("file", { onAttach: () => attached.resolve() });
    await instance.prepareForEditing();
    const detach = editor.edit(instance);
    await attached.promise;

    expect(() => {
      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: "X",
        },
      ]);
    }).not.toThrow();

    detach();
  });

  it("typing the first character into a previously-empty untracked file reports the new content through onChange", async () => {
    const changes: string[] = [];
    const instance = new File({ useTokenTransformer: true });
    instance.hydrate({
      file: { name: "empty-file-typing.txt", contents: "" },
      fileContainer: makeContainer(),
    });

    const attached = Promise.withResolvers<void>();
    const editor = new Editor("file", {
      onAttach: () => attached.resolve(),
      onChange: ({ file }) => {
        changes.push(file.contents);
      },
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
        newText: "X",
      },
    ]);

    expect(changes).toContain("X");
    detach();
  });
});
