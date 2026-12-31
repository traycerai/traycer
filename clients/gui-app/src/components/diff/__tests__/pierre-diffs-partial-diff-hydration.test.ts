import { describe, it, expect, beforeAll } from "vitest";
import { FileDiff, parsePatchFiles } from "@pierre/diffs";
import { Editor } from "@pierre/diffs/edit";

// Preparing a partial diff is asynchronous. Only the object that was
// prepared can be handed to the editor, even if its replacement has the same path.
// jsdom has no canvas engine; @pierre/diffs' Editor needs a working 2D
// context for text metrics, and its tokenizer schedules work through a
// single-argument `window.postMessage` call that jsdom's stricter (2-arg)
// implementation rejects. Real browsers always have both - these shims only
// close jsdom-specific gaps so the real attach/edit code path can run. A fake
// 2D context can't structurally satisfy `CanvasRenderingContext2D`, so this
// replaces the descriptor directly rather than casting through it.
beforeAll(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      font: "",
      measureText: (text: string) => ({ width: text.length * 8 }),
    }),
  });
  const realPostMessage = window.postMessage.bind(window);
  window.postMessage = (message: unknown) => realPostMessage(message, "*");
});

const CHANGE_PATCH = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,3 @@
 context before
-old line
+new line
 context after
`;

const NEW_FILE_PATCH = `diff --git a/src/fresh.ts b/src/fresh.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/fresh.ts
@@ -0,0 +1,2 @@
+first line
+second line
`;

function makeContainer(): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

describe("@pierre/diffs partial-diff hydration contract (real, unmocked library)", () => {
  it("baseline: a single stable partial diff hydrates via loadDiffFiles and edits apply cleanly", async () => {
    const parsed = parsePatchFiles(CHANGE_PATCH, {
      cacheKeyPrefix: "control-key",
    });
    const fileDiff = parsed.flatMap((group) => group.files)[0];
    expect(fileDiff.isPartial).toBe(true);

    const instance = new FileDiff({ useTokenTransformer: true });
    instance.hydrate({ fileDiff, fileContainer: makeContainer() });
    instance.setOptions({
      ...instance.options,
      loadDiffFiles: () =>
        Promise.resolve({
          oldFile: {
            name: "src/app.ts",
            contents: "context before\nold line\ncontext after\n",
          },
          newFile: {
            name: "src/app.ts",
            contents: "context before\nnew line\ncontext after\n",
          },
        }),
    });

    const attached = Promise.withResolvers<void>();
    const editor = new Editor("file-diff", {
      onAttach: () => attached.resolve(),
    });
    await instance.prepareForEditing();
    const detach = editor.edit(instance);
    await attached.promise;

    expect(fileDiff.isPartial).toBe(false);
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

  it("rejects a stale preparation and can prepare the replacement diff", async () => {
    const liveFileDiff = parsePatchFiles(CHANGE_PATCH, {
      cacheKeyPrefix: "swap-key-live",
    }).flatMap((group) => group.files)[0];
    const pinnedFileDiff = parsePatchFiles(CHANGE_PATCH, {
      cacheKeyPrefix: "swap-key-pinned",
    }).flatMap((group) => group.files)[0];
    expect(liveFileDiff).not.toBe(pinnedFileDiff);

    const instance = new FileDiff({ useTokenTransformer: true });
    instance.hydrate({
      fileDiff: liveFileDiff,
      fileContainer: makeContainer(),
    });
    instance.setOptions({
      ...instance.options,
      loadDiffFiles: () =>
        Promise.resolve({
          oldFile: {
            name: "src/app.ts",
            contents: "context before\nold line\ncontext after\n",
          },
          newFile: {
            name: "src/app.ts",
            contents: "context before\nnew line\ncontext after\n",
          },
        }),
    });

    const pending = instance.prepareForEditing();
    instance.render({ fileDiff: pinnedFileDiff, forceRender: true });
    await expect(pending).rejects.toThrow("the diff did not finish loading");
    expect(liveFileDiff.isPartial).toBe(true);
    expect(pinnedFileDiff.isPartial).toBe(true);
    await instance.prepareForEditing();
    expect(pinnedFileDiff.isPartial).toBe(false);
  });

  it("keeps unsaved edits when a new partial diff arrives after attachment", async () => {
    const firstFileDiff = parsePatchFiles(CHANGE_PATCH, {
      cacheKeyPrefix: "post-attach-key-1",
    }).flatMap((group) => group.files)[0];

    const instance = new FileDiff({ useTokenTransformer: true });
    instance.hydrate({
      fileDiff: firstFileDiff,
      fileContainer: makeContainer(),
    });
    instance.setOptions({
      ...instance.options,
      loadDiffFiles: () =>
        Promise.resolve({
          oldFile: {
            name: "src/app.ts",
            contents: "context before\nold line\ncontext after\n",
          },
          newFile: {
            name: "src/app.ts",
            contents: "context before\nnew line\ncontext after\n",
          },
        }),
    });

    const attached = Promise.withResolvers<void>();
    const editor = new Editor("file-diff", {
      onAttach: () => attached.resolve(),
    });
    await instance.prepareForEditing();
    const detach = editor.edit(instance);
    await attached.promise;
    expect(firstFileDiff.isPartial).toBe(false);

    // The editor genuinely attached and a first edit applies cleanly.
    expect(() => {
      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: "A",
        },
      ]);
    }).not.toThrow();

    // A *later* re-render hands the instance a brand-new fileDiff object for
    // the same file - e.g. DiffContentPrimitive's parse memo recomputing.
    const secondFileDiff = parsePatchFiles(CHANGE_PATCH, {
      cacheKeyPrefix: "post-attach-key-2",
    }).flatMap((group) => group.files)[0];
    expect(secondFileDiff.isPartial).toBe(true);
    instance.render({ fileDiff: secondFileDiff, forceRender: true });

    expect(() => {
      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: "B",
        },
      ]);
    }).not.toThrow();
    expect(editor.getText()).toBe(
      "BAcontext before\nnew line\ncontext after\n",
    );

    detach();
  });

  it("an untracked/new file's diff is never hydrated at all - loadDiffFiles is never called and the editor never attaches", async () => {
    const fileDiff = parsePatchFiles(NEW_FILE_PATCH, {
      cacheKeyPrefix: "new-file-key",
    }).flatMap((group) => group.files)[0];
    expect(fileDiff.type).toBe("new");
    expect(fileDiff.isPartial).toBe(true);

    const instance = new FileDiff({ useTokenTransformer: true });
    instance.hydrate({ fileDiff, fileContainer: makeContainer() });
    let loadDiffFilesCalled = false;
    instance.setOptions({
      ...instance.options,
      loadDiffFiles: () => {
        loadDiffFilesCalled = true;
        return Promise.resolve({
          oldFile: null,
          newFile: {
            name: "src/fresh.ts",
            contents: "first line\nsecond line\n",
          },
        });
      },
    });

    const editor = new Editor("file-diff", {});
    await expect(instance.prepareForEditing()).rejects.toThrow(
      "provide a complete diff",
    );
    expect(loadDiffFilesCalled).toBe(false);
    expect(fileDiff.isPartial).toBe(true);
    expect(() => editor.edit(instance)).toThrow(
      "a complete diff is required before editing",
    );
  });
});
