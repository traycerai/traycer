import type { DiffEditorOptions } from "@/components/diff/use-diff-click-to-edit";
/**
 * Independent regression coverage for the click-to-edit partial-diff attach fix.
 *
 * Unlike `diff-content-primitive.test.tsx` (which mocks `@pierre/diffs`) and
 * unlike `pierre-diffs-partial-diff-hydration.test.ts` (library-only, no React),
 * this suite mounts the real production `DiffContentPrimitive` against the real
 * unmocked `@pierre/diffs` parse/hydrate APIs.
 *
 * The React `<FileDiff>` leaf is instrumented (not replaced with a fake parse
 * pipeline) so we can observe the `FileDiffMetadata` objects the primitive
 * actually hands the library after pre-hydration. Attach is then proven against
 * those same objects via the real `FileDiff`/`Editor` classes: jsdom never
 * paints a `[contenteditable][role=textbox]` node (the highlighter/render path
 * only emits the editor global `<style>` tag here), so attach is asserted the
 * same way the library-level suite does - `Editor.applyEdits` succeeds rather
 * than throwing "Editor is not attached" / "Could not update render cache for
 * partial diff".
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanup,
  render,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import {
  FileDiff as FileDiffCore,
  type FileContents,
  type FileDiffMetadata,
} from "@pierre/diffs";
import { Editor } from "@pierre/diffs/edit";
import type { WorkerPoolManager } from "@pierre/diffs/worker";
import type { ReactNode } from "react";
import { DiffContentPrimitive } from "@/components/diff/diff-content-primitive";
import { registerDiffWorkerPoolCreator } from "@/lib/diff/diff-worker-pool-demand";

const capturedFileDiffs: FileDiffMetadata[] = [];
interface CapturedFileRender {
  readonly file: FileContents;
  readonly edit: boolean;
}
const capturedFileRenders: CapturedFileRender[] = [];

/**
 * The worker pool `useWorkerPool()` reads from React context. No provider is
 * ever mounted in this file's render tree, so every existing test's `pool`
 * has always been `undefined` - this mock keeps that default, and lets the
 * two new empty-file-editor tests below control it explicitly, the same
 * store-vs-context seam `use-diff-highlight-ready.test.tsx` drives directly.
 */
const poolState = vi.hoisted(() => ({
  pool: undefined as WorkerPoolManager | undefined,
}));

interface FakeWorkerPoolManager {
  readonly setRenderOptions: () => Promise<void>;
  readonly primeFileHighlightCache: () => Promise<void>;
  readonly primeDiffHighlightCache: () => Promise<void>;
  readonly subscribeToStatChanges: () => () => void;
}

/**
 * Same seam as `use-diff-highlight-ready.test.tsx`'s fake: a prototype-less
 * object asserted to the class type, with the members the gates actually call
 * assigned onto it (`as unknown as` is lint-forbidden; the real class has
 * ~90 members, too many to overlap with a direct `as`).
 */
function fakeWorkerPoolManager(): WorkerPoolManager {
  const fake: FakeWorkerPoolManager = {
    setRenderOptions: () => Promise.resolve(),
    primeFileHighlightCache: () => Promise.resolve(),
    primeDiffHighlightCache: () => Promise.resolve(),
    subscribeToStatChanges: () => () => {},
  };
  return Object.assign(Object.create(null) as WorkerPoolManager, fake);
}

vi.mock("@pierre/diffs/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@pierre/diffs/react")>();
  return {
    ...actual,
    useWorkerPool: () => poolState.pool,
    FileDiff: (props: {
      readonly fileDiff: FileDiffMetadata;
      readonly edit?: boolean;
      readonly editorOptions?: DiffEditorOptions;
      readonly options?: unknown;
    }): ReactNode => {
      capturedFileDiffs.push(props.fileDiff);
      return (
        <div
          data-testid="instrumented-file-diff"
          data-edit={String(props.edit === true)}
          data-is-partial={String(props.fileDiff.isPartial)}
          data-type={props.fileDiff.type}
          data-name={props.fileDiff.name}
        />
      );
    },
    File: (props: {
      readonly file: FileContents;
      readonly edit?: boolean;
      readonly editorOptions?: DiffEditorOptions;
      readonly options?: unknown;
    }): ReactNode => {
      capturedFileRenders.push({ file: props.file, edit: props.edit === true });
      return (
        <div
          data-testid="instrumented-file"
          data-edit={String(props.edit === true)}
          data-name={props.file.name}
        />
      );
    },
  };
});

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "light",
    themePreset: "neutral",
  }),
}));

// Same genuine jsdom gaps the library-level suite documents: canvas 2D +
// single-arg postMessage. Real browsers provide both.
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

const RENAME_PURE_PATCH = `diff --git a/old.ts b/new.ts
similarity index 100%
rename from old.ts
rename to new.ts
`;

const RENAME_CHANGED_PATCH = `diff --git a/old.ts b/new.ts
similarity index 80%
rename from old.ts
rename to new.ts
index 1111111..2222222 100644
--- a/old.ts
+++ b/new.ts
@@ -1,2 +1,2 @@
 same
-old
+new
`;

// Same empty-untracked-file shape `git-diff-empty-file-edit.test.ts` proves
// against the raw library: zero hunks, so `isConfirmedEmptyNewFileDiff`
// matches and `DiffContentPrimitive` renders `<File>` instead of `<FileDiff>`
// once an edit session is present.
const EMPTY_NEW_FILE_PATCH = `diff --git a/empty.txt b/empty.txt
new file mode 100644
index 000000000..e69de29bb
`;

const CHANGE_OLD: FileContents = {
  name: "src/app.ts",
  contents: "context before\nold line\ncontext after\n",
};
const CHANGE_NEW: FileContents = {
  name: "src/app.ts",
  contents: "context before\nnew line\ncontext after\n",
};

const EMPTY_EDITOR_OPTIONS: DiffEditorOptions = {};

function applyEditError(editor: Editor<"file-diff">): string | null {
  try {
    editor.applyEdits([
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 0 },
        },
        newText: "X",
      },
    ]);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function requireCapturedFileDiff(): FileDiffMetadata {
  expect(capturedFileDiffs.length).toBeGreaterThan(0);
  const latest = capturedFileDiffs.at(-1);
  if (latest === undefined)
    throw new Error("No FileDiff metadata was captured");
  return latest;
}

/**
 * Prove the real library accepts the metadata DiffContentPrimitive produced:
 * non-partial fileDiffs attach and survive a second fully-hydrated object for
 * the same file (the live→pinned swap shape).
 */
async function assertLibraryAcceptsHydratedDiff(
  first: FileDiffMetadata,
  second: FileDiffMetadata | null,
): Promise<void> {
  expect(first.isPartial).toBe(false);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const instance = new FileDiffCore({ useTokenTransformer: true });
  instance.hydrate({ fileDiff: first, fileContainer: container });
  const attached = Promise.withResolvers<void>();
  const editor = new Editor("file-diff", {
    onAttach: () => attached.resolve(),
  });
  await instance.prepareForEditing();
  const detach = editor.edit(instance);
  await attached.promise;
  expect(applyEditError(editor)).toBeNull();
  if (second !== null) {
    expect(second.isPartial).toBe(false);
    instance.render({ fileDiff: second, forceRender: true });
    expect(applyEditError(editor)).toBeNull();
  }
  detach();
  container.remove();
}

async function assertLibraryRejectsPartialDiff(
  fileDiff: FileDiffMetadata,
): Promise<void> {
  expect(fileDiff.isPartial).toBe(true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const instance = new FileDiffCore({ useTokenTransformer: true });
  instance.hydrate({ fileDiff, fileContainer: container });
  const editor = new Editor("file-diff", {});
  await expect(instance.prepareForEditing()).rejects.toThrow(
    "loadDiffFiles is required",
  );
  expect(() => editor.edit(instance)).toThrow(
    "a complete diff is required before editing",
  );
  container.remove();
}

function renderPrimitive(args: {
  readonly patch: string;
  readonly cacheScope: string;
  readonly ignoreWhitespace?: boolean;
  readonly editSession:
    | {
        readonly oldFile: FileContents | null;
        readonly newFile: FileContents;
      }
    | undefined;
}): RenderResult {
  return render(
    <DiffContentPrimitive
      patch={args.patch}
      cacheScope={args.cacheScope}
      mode="unified"
      wordWrap={false}
      backgrounds
      lineNumbers
      indicatorStyle="bars"
      fileHeaders={false}
      isEmptyFile={false}
      editSession={
        args.editSession === undefined
          ? undefined
          : {
              editorOptions: EMPTY_EDITOR_OPTIONS,
              ignoreWhitespace: args.ignoreWhitespace,
              oldFile: args.editSession.oldFile,
              newFile: args.editSession.newFile,
            }
      }
    />,
  );
}

describe("<DiffContentPrimitive /> edit hydration (real @pierre/diffs)", () => {
  beforeEach(() => {
    capturedFileDiffs.length = 0;
    capturedFileRenders.length = 0;
  });

  afterEach(() => {
    cleanup();
    poolState.pool = undefined;
  });

  it("pre-hydrates a change diff so the live→pinned parse swap still attaches", async () => {
    // Read path: partial metadata from parsePatchFiles. `useDiffsDiffHighlightReady`
    // primes its cache in an effect for this non-edit render (`enabled` is
    // true whenever there is no `editSession` yet), so the very first paint
    // can be `DiffHighlightLoading` with nothing captured yet - wait for the
    // highlight-ready transition instead of asserting synchronously.
    const live = renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "live-oid",
      editSession: undefined,
    });
    await waitFor(() => {
      expect(capturedFileDiffs).toHaveLength(1);
    });
    const liveDiff = requireCapturedFileDiff();
    expect(liveDiff.isPartial).toBe(true);
    expect(liveDiff.type).toBe("change");

    // Edit path: same patch body, different cacheScope (mirrors pinned vs live
    // identity / re-parse), with baseline files already loaded.
    capturedFileDiffs.length = 0;
    live.rerender(
      <DiffContentPrimitive
        patch={CHANGE_PATCH}
        cacheScope="pinned-oid"
        mode="unified"
        wordWrap={false}
        backgrounds
        lineNumbers
        indicatorStyle="bars"
        fileHeaders={false}
        isEmptyFile={false}
        editSession={{
          editorOptions: EMPTY_EDITOR_OPTIONS,
          oldFile: CHANGE_OLD,
          newFile: CHANGE_NEW,
        }}
      />,
    );
    expect(capturedFileDiffs).toHaveLength(1);
    const hydrated = requireCapturedFileDiff();
    expect(hydrated.isPartial).toBe(false);
    expect(hydrated.type).toBe("change");

    // A second re-parse with a third cache key + the SAME stable old/new file
    // object identities (what editableFiles preserves across keystrokes) must
    // also hand the library a non-partial model that attaches cleanly.
    const stableOld = CHANGE_OLD;
    const stableNew = CHANGE_NEW;
    capturedFileDiffs.length = 0;
    live.rerender(
      <DiffContentPrimitive
        patch={CHANGE_PATCH}
        cacheScope="pinned-oid-rerender"
        mode="unified"
        wordWrap={false}
        backgrounds
        lineNumbers
        indicatorStyle="bars"
        fileHeaders={false}
        isEmptyFile={false}
        editSession={{
          editorOptions: EMPTY_EDITOR_OPTIONS,
          oldFile: stableOld,
          newFile: stableNew,
        }}
      />,
    );
    const rehydrated = requireCapturedFileDiff();
    await assertLibraryAcceptsHydratedDiff(hydrated, rehydrated);
  });

  it("attaches an editable diff when the worktree grew after the patch was drawn", async () => {
    const newFile = {
      ...CHANGE_NEW,
      contents: CHANGE_NEW.contents + "extra\n",
    };
    renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "before-append",
      editSession: { oldFile: CHANGE_OLD, newFile },
    });
    const diff = requireCapturedFileDiff();
    expect(diff.hunks.at(-1)?.additionCount).toBe(4);
    await assertLibraryAcceptsHydratedDiff(diff, null);
  });

  it("moves the change marker when a rewrite keeps the same number of lines", () => {
    renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "before-rewrite",
      editSession: {
        oldFile: CHANGE_OLD,
        newFile: {
          ...CHANGE_NEW,
          contents: "replacement\nold line\ncontext after\n",
        },
      },
    });
    const diff = requireCapturedFileDiff();
    expect(diff.hunks.flatMap((hunk) => hunk.hunkContent)).toMatchObject([
      { type: "change", additionLineIndex: 0, additions: 1 },
      { type: "context", lines: 2 },
    ]);
  });

  it("finds a rewrite in the unchanged lines omitted from a Git patch", () => {
    renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "before-tail-change",
      editSession: {
        oldFile: { ...CHANGE_OLD, contents: CHANGE_OLD.contents + "tail\n" },
        newFile: { ...CHANGE_NEW, contents: CHANGE_NEW.contents + "updated\n" },
      },
    });
    const changes = requireCapturedFileDiff().hunks.flatMap((hunk) =>
      hunk.hunkContent.filter((block) => block.type === "change"),
    );
    expect(changes.map((change) => change.additionLineIndex)).toEqual([1, 3]);
  });

  it("keeps Git's narrow hunk for CRLF context and an unterminated last line", () => {
    const patch = [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -2,2 +2,2 @@",
      " context\r",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    renderPrimitive({
      patch,
      cacheScope: "crlf",
      editSession: {
        oldFile: { ...CHANGE_OLD, contents: "prefix\r\ncontext\r\nold" },
        newFile: { ...CHANGE_NEW, contents: "prefix\r\ncontext\r\nnew" },
      },
    });
    expect(requireCapturedFileDiff().hunks).toMatchObject([
      { additionStart: 2, additionCount: 2 },
    ]);
  });

  it.each([
    ["ignores an indentation change with Git -w", true, "  prefix", "\n", [7]],
    ["shows an indentation change by default", false, "  prefix", "\n", [0, 7]],
    ["accepts a CRLF worktree with an LF index", false, "prefix", "\r\n", [7]],
    [
      "preserves non-breaking spaces with Git -w",
      true,
      "\u00a0prefix",
      "\n",
      [0, 7],
    ],
  ] as const)("%s", (...args) => {
    const [, ignoreWhitespace, prefix, eol, expected] = args;
    const middle = ["2", "3", "4", "5", "6", "7"];
    const contents = [prefix, ...middle, "new", ""].join(eol);
    renderPrimitive({
      patch:
        "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -7,2 +7,2 @@\n 7\n-old\n+new\n",
      cacheScope: "whitespace",
      ignoreWhitespace,
      editSession: {
        oldFile: {
          ...CHANGE_OLD,
          contents: ["prefix", ...middle, "old", ""].join("\n"),
        },
        newFile: { ...CHANGE_NEW, contents },
      },
    });
    const diff = requireCapturedFileDiff();
    const changes = diff.hunks.flatMap((hunk) =>
      hunk.hunkContent.filter((block) => block.type === "change"),
    );
    expect(changes.map((change) => change.additionLineIndex)).toEqual(expected);
    expect(diff.additionLines.join("")).toBe(contents);
  });

  it("shows raw changes and a lost final newline when rebuilding a stale -w patch", () => {
    renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "stale-whitespace",
      ignoreWhitespace: true,
      editSession: {
        oldFile: { ...CHANGE_OLD, contents: "pre fix\nold\nsame\ntail\n" },
        newFile: { ...CHANGE_NEW, contents: "prefix\r\nnew\r\nsame\r\ntail" },
      },
    });
    const changes = requireCapturedFileDiff().hunks.flatMap((hunk) =>
      hunk.hunkContent.filter((block) => block.type === "change"),
    );
    expect(changes.map((change) => change.additionLineIndex)).toEqual([0, 3]);
  });

  it("keeps a real non-empty change diff in FileDiff when host metadata incorrectly says zero bytes", () => {
    render(
      <DiffContentPrimitive
        patch={CHANGE_PATCH}
        cacheScope="host-zero-size-regression"
        mode="split"
        wordWrap={false}
        backgrounds
        lineNumbers
        indicatorStyle="bars"
        fileHeaders={false}
        // This is the exact production boundary regression: the host used to
        // publish zero for every changed file. The parsed/hydrated diff is the
        // final authority and must keep this non-empty file in-place.
        isEmptyFile
        editSession={{
          editorOptions: EMPTY_EDITOR_OPTIONS,
          oldFile: CHANGE_OLD,
          newFile: CHANGE_NEW,
        }}
      />,
    );

    expect(capturedFileDiffs).toHaveLength(1);
    const fileDiffNode = document.querySelector(
      '[data-testid="instrumented-file-diff"]',
    );
    expect(fileDiffNode).toBeInstanceOf(HTMLElement);
    expect(fileDiffNode?.getAttribute("data-edit")).toBe("true");
    expect(requireCapturedFileDiff().type).toBe("change");
  });

  it("keeps the hydrated FileDiffMetadata identity stable when only editorOptions churn", () => {
    const oldFile = CHANGE_OLD;
    const newFile = CHANGE_NEW;
    const rendered = renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "stable-identity",
      editSession: { oldFile, newFile },
    });
    expect(capturedFileDiffs).toHaveLength(1);
    const first = requireCapturedFileDiff();

    // Fresh editorOptions object every render (production builds a new
    // editSession literal each time) - hydration must key on old/new identity,
    // not the session wrapper.
    capturedFileDiffs.length = 0;
    rendered.rerender(
      <DiffContentPrimitive
        patch={CHANGE_PATCH}
        cacheScope="stable-identity"
        mode="unified"
        wordWrap={false}
        backgrounds
        lineNumbers
        indicatorStyle="bars"
        fileHeaders={false}
        isEmptyFile={false}
        editSession={{
          editorOptions: { ...EMPTY_EDITOR_OPTIONS },
          oldFile,
          newFile,
        }}
      />,
    );
    expect(capturedFileDiffs).toHaveLength(1);
    expect(requireCapturedFileDiff()).toBe(first);
  });

  it("opens the full file when the worktree has returned to the index", () => {
    renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "restored",
      editSession: { oldFile: CHANGE_OLD, newFile: { ...CHANGE_OLD } },
    });
    expect(capturedFileRenders).toMatchObject([
      { edit: true, file: CHANGE_OLD },
    ]);
  });

  it("uses the plain editor for pure renames and hydrates changed renames", async () => {
    capturedFileDiffs.length = 0;
    renderPrimitive({
      patch: RENAME_PURE_PATCH,
      cacheScope: "rename-pure",
      editSession: {
        oldFile: null,
        newFile: { name: "new.ts", contents: "identical body\n" },
      },
    });
    expect(capturedFileRenders).toMatchObject([
      { edit: true, file: { name: "new.ts", contents: "identical body\n" } },
    ]);

    capturedFileDiffs.length = 0;
    renderPrimitive({
      patch: RENAME_CHANGED_PATCH,
      cacheScope: "rename-changed",
      editSession: {
        oldFile: { name: "old.ts", contents: "same\nold\n" },
        newFile: { name: "new.ts", contents: "same\nnew\n" },
      },
    });
    expect(capturedFileDiffs).toHaveLength(1);
    const changed = requireCapturedFileDiff();
    expect(changed.type).toBe("rename-changed");
    expect(changed.isPartial).toBe(false);
    await assertLibraryAcceptsHydratedDiff(changed, null);
  });

  it("keeps a change/rename-changed diff partial and read-only when the required old side is missing", async () => {
    // `hydrateFileDiffForEdit` cannot hydrate a "change"/"rename-changed"
    // diff without an old side, so it must stay partial - a legitimately
    // missing required side (e.g. a race between the diff-type computation
    // and the content fetch) - rather than silently claim a working editor.
    // The real library never re-attempts hydration for a partial diff once
    // `edit` is true, so getting this wrong would permanently strand the
    // editor exactly like the original bug this whole fix closes.
    const change = renderPrimitive({
      patch: CHANGE_PATCH,
      cacheScope: "missing-old-side-change",
      editSession: { oldFile: null, newFile: CHANGE_NEW },
    });
    expect(capturedFileDiffs).toHaveLength(1);
    const changeFileDiff = requireCapturedFileDiff();
    expect(changeFileDiff.type).toBe("change");
    expect(changeFileDiff.isPartial).toBe(true);
    expect(
      change.container
        .querySelector('[data-testid="instrumented-file-diff"]')
        ?.getAttribute("data-edit"),
    ).toBe("false");
    await assertLibraryRejectsPartialDiff(changeFileDiff);
    change.unmount();

    capturedFileDiffs.length = 0;
    const renameChanged = renderPrimitive({
      patch: RENAME_CHANGED_PATCH,
      cacheScope: "missing-old-side-rename-changed",
      editSession: {
        oldFile: null,
        newFile: { name: "new.ts", contents: "same\nnew\n" },
      },
    });
    expect(capturedFileDiffs).toHaveLength(1);
    const renameFileDiff = requireCapturedFileDiff();
    expect(renameFileDiff.type).toBe("rename-changed");
    expect(renameFileDiff.isPartial).toBe(true);
    expect(
      renameChanged.container
        .querySelector('[data-testid="instrumented-file-diff"]')
        ?.getAttribute("data-edit"),
    ).toBe("false");
    await assertLibraryRejectsPartialDiff(renameFileDiff);
  });

  it("also pre-hydrates untracked/new diffs via parseDiffFromFile (isPartial false)", async () => {
    // The library's own loadDiffFiles path never hydrates type==="new"
    // (canHydrateDiff excludes it). This fix's synchronous path uses
    // parseDiffFromFile for new/deleted instead, which DOES clear isPartial.
    // That is a structural improvement over the pre-fix world for untracked
    // files - documented here rather than treated as out of scope.
    renderPrimitive({
      patch: NEW_FILE_PATCH,
      cacheScope: "new-file",
      editSession: {
        oldFile: null,
        newFile: {
          name: "src/fresh.ts",
          contents: "first line\nsecond line\n",
        },
      },
    });
    expect(capturedFileDiffs).toHaveLength(1);
    const fresh = requireCapturedFileDiff();
    expect(fresh.type).toBe("new");
    expect(fresh.isPartial).toBe(false);
    await assertLibraryAcceptsHydratedDiff(fresh, null);
  });

  it("hydrates independent multi-file edit surfaces without cross-talk", async () => {
    // Bundle view mounts one DiffContentPrimitive per file, each with its own
    // editSession. Two concurrent primitives must not share metadata identity
    // or leave either partial.
    const fileAOld: FileContents = {
      name: "a.ts",
      contents: "a-old\n",
    };
    const fileANew: FileContents = {
      name: "a.ts",
      contents: "a-new\n",
    };
    const fileBOld: FileContents = {
      name: "b.ts",
      contents: "b-old\n",
    };
    const fileBNew: FileContents = {
      name: "b.ts",
      contents: "b-new\n",
    };
    const patchA = `diff --git a/a.ts b/a.ts
index 1111111..2222222 100644
--- a/a.ts
+++ b/a.ts
@@ -1 +1 @@
-a-old
+a-new
`;
    const patchB = `diff --git a/b.ts b/b.ts
index 1111111..2222222 100644
--- a/b.ts
+++ b/b.ts
@@ -1 +1 @@
-b-old
+b-new
`;

    render(
      <>
        <DiffContentPrimitive
          patch={patchA}
          cacheScope="bundle:a"
          mode="unified"
          wordWrap={false}
          backgrounds
          lineNumbers
          indicatorStyle="bars"
          fileHeaders={false}
          isEmptyFile={false}
          editSession={{
            editorOptions: EMPTY_EDITOR_OPTIONS,
            oldFile: fileAOld,
            newFile: fileANew,
          }}
        />
        <DiffContentPrimitive
          patch={patchB}
          cacheScope="bundle:b"
          mode="unified"
          wordWrap={false}
          backgrounds
          lineNumbers
          indicatorStyle="bars"
          fileHeaders={false}
          isEmptyFile={false}
          editSession={{
            editorOptions: EMPTY_EDITOR_OPTIONS,
            oldFile: fileBOld,
            newFile: fileBNew,
          }}
        />
      </>,
    );

    expect(capturedFileDiffs).toHaveLength(2);
    const [a, b] = capturedFileDiffs;
    expect(a.name).toBe("a.ts");
    expect(b.name).toBe("b.ts");
    expect(a.isPartial).toBe(false);
    expect(b.isPartial).toBe(false);
    expect(a).not.toBe(b);
    await assertLibraryAcceptsHydratedDiff(a, null);
    await assertLibraryAcceptsHydratedDiff(b, null);
  });

  it("renders the plain File editor for a confirmed-empty new file once the pool resolves to unavailable (no provider mounted)", async () => {
    // No creator is ever registered anywhere in this file, so once this
    // component's own mount asks for the pool, availability settles to
    // "unavailable" the same way it does for every other test here -
    // confirmed explicitly, not assumed, since this is the first test to
    // exercise the emptyFileEditSession branch at all.
    const rendered = render(
      <DiffContentPrimitive
        patch={EMPTY_NEW_FILE_PATCH}
        cacheScope="empty-new-file-no-provider"
        mode="unified"
        wordWrap={false}
        backgrounds
        lineNumbers
        indicatorStyle="bars"
        fileHeaders={false}
        isEmptyFile
        editSession={{
          editorOptions: EMPTY_EDITOR_OPTIONS,
          oldFile: null,
          newFile: { name: "empty.txt", contents: "" },
        }}
      />,
    );

    await waitFor(() => {
      expect(capturedFileRenders).toHaveLength(1);
    });
    expect(
      rendered.container.querySelector('[data-testid="diff-highlighting"]'),
    ).toBeNull();
    expect(capturedFileDiffs).toHaveLength(0);
    expect(capturedFileRenders[0]?.file.name).toBe("empty.txt");
    expect(capturedFileRenders[0]?.edit).toBe(true);
  });

  it("holds the empty-file editor behind the highlight loader until the pool reaches React context, then renders File instead", async () => {
    // The regression fix 3 closes: before it, `<File>` mounted as soon as
    // `emptyFileEditSession` was non-null, regardless of `highlightReady` -
    // before the pool ever reached context - and stayed on the main thread
    // for that editor's whole lifetime. The gate now precedes the branch.
    const manager = fakeWorkerPoolManager();
    registerDiffWorkerPoolCreator(() => manager);

    const props = {
      patch: EMPTY_NEW_FILE_PATCH,
      cacheScope: "empty-new-file-pool-context",
      mode: "unified" as const,
      wordWrap: false,
      backgrounds: true,
      lineNumbers: true,
      indicatorStyle: "bars" as const,
      fileHeaders: false,
      isEmptyFile: true,
      editSession: {
        editorOptions: EMPTY_EDITOR_OPTIONS,
        oldFile: null,
        newFile: { name: "empty.txt", contents: "" },
      },
    };
    const rendered = render(<DiffContentPrimitive {...props} />);

    await waitFor(() => {
      expect(
        rendered.container.querySelector('[data-testid="diff-highlighting"]'),
      ).not.toBeNull();
    });
    expect(capturedFileRenders).toHaveLength(0);

    // The provider re-renders and the pool reaches context.
    poolState.pool = manager;
    rendered.rerender(<DiffContentPrimitive {...props} />);

    await waitFor(() => {
      expect(capturedFileRenders).toHaveLength(1);
    });
    expect(
      rendered.container.querySelector('[data-testid="diff-highlighting"]'),
    ).toBeNull();
    expect(capturedFileRenders[0]?.file.name).toBe("empty.txt");
  });
});
