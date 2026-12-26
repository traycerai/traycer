import { useRef, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { Editor } from "@tiptap/core";
import { EditorView } from "@tiptap/pm/view";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../composer-prompt-editor";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../picker/composer-picker-store";
import {
  useComposerHashPaste,
  type ComposerFileRoute,
  type ComposerPasteEditorHandle,
} from "@/hooks/composer/use-composer-paste";
import type { IFileDropHost } from "@traycer-clients/shared/platform/runner-host";
import {
  readFileAttachmentUploadStatus,
  type FileAttachmentUploadTarget,
  type PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import {
  freshHostId,
  okPut,
  targetFor,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  REMOTE_REFUSAL_DESCRIPTION,
  attachedFileIds,
  attachedFileNames,
  folderFile,
  pdfFile,
  performWithEntries,
} from "@/lib/composer/__tests__/file-drop-fixtures";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
  },
}));

const hostBinding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => hostBinding.current,
}));

afterEach(() => {
  cleanup();
  vi.mocked(toast.error).mockClear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  hostBinding.current = null;
});

/**
 * Real-editor integration coverage for the fix round on paste/drop
 * path insertion. Mounts the actual `ComposerPromptEditor` wired to the
 * actual `useComposerHashPaste` handlers - the seam the prior pass
 * called out as untested (plain div / mocked handle would hide ProseMirror
 * ownership races, position mapping, undo grouping, and unmount liveness).
 */
describe("composer path paste/drop integration (real editor)", () => {
  describe("dropped-path computer identity", () => {
    it("records the local computer and full path for a real file drop", async () => {
      setLocalHostBinding("H1", "Ava's Mac");
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () =>
          Promise.resolve(["/repo/data/orders.csv"]),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
      });
      const file = new File(["csv"], "orders.csv", { type: "text/csv" });

      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: makeFileTransfer([file]),
      });
      await flushMicrotasks();

      expect(pathSpanTexts(handleRef.current)).toEqual(["data/orders.csv"]);
      expect(
        handleRef.current?.getJSON().content?.[0]?.content?.[0]?.marks,
      ).toEqual([
        {
          type: "code",
          attrs: {
            droppedPath: {
              hostId: "H1",
              hostName: "Ava's Mac",
              path: "/repo/data/orders.csv",
              text: "data/orders.csv",
            },
          },
        },
      ]);
    });

    it("records each path independently when two files are dropped", async () => {
      setLocalHostBinding("H1", "Ava's Mac");
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: (files) =>
          Promise.resolve(files.map((file) => `/repo/data/${file.name}`)),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
      });
      const files = [
        new File(["a"], "a.csv", { type: "text/csv" }),
        new File(["b"], "b.csv", { type: "text/csv" }),
      ];

      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: makeFileTransfer(files),
      });
      await flushMicrotasks();

      const textNodes =
        handleRef.current?.getJSON().content?.[0]?.content ?? [];
      expect(pathSpanTexts(handleRef.current)).toEqual([
        "data/a.csv",
        "data/b.csv",
      ]);
      expect(
        textNodes
          .filter((node) => node.text?.startsWith("data/"))
          .map((node) => node.marks?.[0]?.attrs?.droppedPath),
      ).toEqual([
        {
          hostId: "H1",
          hostName: "Ava's Mac",
          path: "/repo/data/a.csv",
          text: "data/a.csv",
        },
        {
          hostId: "H1",
          hostName: "Ava's Mac",
          path: "/repo/data/b.csv",
          text: "data/b.csv",
        },
      ]);
    });

    it.each([
      {
        name: "without a local id",
        hostId: null,
        hostName: "Ava's Mac",
        expected: { type: "code" },
      },
      {
        name: "without a known name",
        hostId: "H1",
        hostName: null,
        expected: {
          type: "code",
          attrs: {
            droppedPath: {
              hostId: "H1",
              hostName: null,
              path: "/repo/data/orders.csv",
              text: "data/orders.csv",
            },
          },
        },
      },
    ])(
      "saves the correct facts $name",
      async ({ hostId, hostName, expected }) => {
        setLocalHostBinding(hostId, hostName);
        const fileDrops = makeFileDrops({
          resolveDroppedFilePaths: () =>
            Promise.resolve(["/repo/data/orders.csv"]),
          copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
        });
        const handleRef = await mountedHandle(fileDrops, {
          mentionRoots: ["/repo"],
        });
        const file = new File(["csv"], "orders.csv", { type: "text/csv" });

        fireEvent.drop(screen.getByTestId("composer-editor"), {
          dataTransfer: makeFileTransfer([file]),
        });
        await flushMicrotasks();

        expect(
          handleRef.current?.getJSON().content?.[0]?.content?.[0]?.marks,
        ).toEqual([expected]);
      },
    );
  });

  it.each([
    { name: "after inline code", marks: [{ type: "code" }], gap: " " },
    { name: "after plain text", marks: [], gap: "" },
  ])(
    "keeps a path dropped right $name apart from code alone",
    async ({ marks, gap }) => {
      setLocalHostBinding("H1", "Ava's Mac");
      const handleRef = await mountedHandle(
        makeFileDrops({
          resolveDroppedFilePaths: () =>
            Promise.resolve(["/repo/data/orders.csv"]),
          copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
        }),
        {
          mentionRoots: ["/repo"],
          initialContent: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "abc", marks }],
              },
            ],
          },
          initialSelection: { from: 4, to: 4 },
        },
      );

      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: makeFileTransfer([
          new File(["csv"], "orders.csv", { type: "text/csv" }),
        ]),
      });
      await flushMicrotasks();

      const runs = handleRef.current?.getJSON().content?.[0]?.content ?? [];
      expect(runs.map((run) => run.text).join("")).toBe(
        `abc${gap}data/orders.csv `,
      );
      expect(runs.find((run) => run.text === "data/orders.csv")?.marks).toEqual(
        [
          {
            type: "code",
            attrs: {
              droppedPath: {
                hostId: "H1",
                hostName: "Ava's Mac",
                path: "/repo/data/orders.csv",
                text: "data/orders.csv",
              },
            },
          },
        ],
      );
    },
  );

  it("inserts a dropped path as plain text inside a code block", async () => {
    const fileDrops = makeFileDrops({
      resolveDroppedFilePaths: () => Promise.resolve(["/repo/data/orders.csv"]),
      copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
    });
    const handleRef = await mountedHandle(fileDrops, {
      initialContent: {
        type: "doc",
        content: [{ type: "codeBlock" }],
      },
      initialSelection: { from: 1, to: 1 },
    });
    const file = new File(["csv"], "orders.csv", { type: "text/csv" });

    fireEvent.drop(screen.getByTestId("composer-editor"), {
      dataTransfer: makeFileTransfer([file]),
    });
    await flushMicrotasks();

    const document = handleRef.current?.getJSON();
    expect(document?.content?.[0]).toMatchObject({
      type: "codeBlock",
      content: [{ type: "text", text: "data/orders.csv " }],
    });
    expect(JSON.stringify(document)).not.toContain("droppedPath");
  });

  describe("native-only clipboard fallback", () => {
    it("inserts a native VS Code file path when the DOM clipboard is empty", async () => {
      const readNativeClipboardFilePaths = vi.fn(() =>
        Promise.resolve(["/repo/from-vscode.txt"]),
      );
      const fileDrops: IFileDropHost = {
        resolveDroppedFilePaths: () => Promise.resolve([]),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
        readNativeClipboardFilePaths,
      };
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
      });

      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeEmptyTransfer([]),
      });
      await flushMicrotasks();

      expect(readNativeClipboardFilePaths).toHaveBeenCalledOnce();
      expect(pathSpanTexts(handleRef.current)).toEqual(["from-vscode.txt"]);
    });

    it("does not read native formats when the DOM exposes ordinary text", async () => {
      const readNativeClipboardFilePaths = vi.fn(() =>
        Promise.resolve(["/repo/from-vscode.txt"]),
      );
      const fileDrops: IFileDropHost = {
        resolveDroppedFilePaths: () => Promise.resolve([]),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
        readNativeClipboardFilePaths,
      };
      const handleRef = await mountedHandle(fileDrops, undefined);

      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeUriListPlainTransfer(
          "https://example.com",
          "https://example.com",
        ),
      });
      await flushMicrotasks();

      expect(readNativeClipboardFilePaths).not.toHaveBeenCalled();
      expect(pathSpanTexts(handleRef.current)).toEqual([]);
    });

    it("settles the editor job for repeated empty and failed native reads", async () => {
      const readNativeClipboardFilePaths = vi
        .fn<() => Promise<readonly string[]>>(() => Promise.resolve([]))
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error("native read failed"))
        .mockImplementationOnce(() => {
          throw new Error("native read threw");
        });
      const fileDrops: IFileDropHost = {
        resolveDroppedFilePaths: () => Promise.resolve([]),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
        readNativeClipboardFilePaths,
      };
      const handleRef = await mountedHandle(fileDrops, undefined);
      const on = vi.spyOn(Editor.prototype, "on");
      const off = vi.spyOn(Editor.prototype, "off");
      const editorDom = screen.getByTestId("composer-editor");

      [0, 1, 2, 3].forEach(() => {
        fireEvent.paste(editorDom, { clipboardData: makeEmptyTransfer([]) });
      });
      await waitFor(() => {
        expect(readNativeClipboardFilePaths).toHaveBeenCalledTimes(4);
      });
      await flushMicrotasks();

      expect(
        on.mock.calls.filter(([event]) => event === "transaction"),
      ).toHaveLength(4);
      expect(
        off.mock.calls.filter(([event]) => event === "transaction"),
      ).toHaveLength(4);
      expect(pathSpanTexts(handleRef.current)).toEqual([]);
    });
  });

  // ProseMirror must not also insert text/plain for file-like
  // clipboards that carry a textual sibling (e.g. VS Code uri-list + plain).
  describe("finding 1 - file-like paste/drop ownership (no ProseMirror text race)", () => {
    it("keeps a stable URI-only workspace path relative and avoids a plain-text duplicate", async () => {
      const copyDroppedFilePaths = vi.fn((paths: readonly string[]) =>
        Promise.resolve(paths),
      );
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () => Promise.resolve([]),
        copyDroppedFilePaths,
      });
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
      });

      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeUriListPlainTransfer(
          "file:///repo/external/notes.txt",
          "/repo/external/notes.txt",
        ),
      });
      await flushMicrotasks();

      expect(copyDroppedFilePaths).toHaveBeenCalledOnce();
      expect(pathSpanTexts(handleRef.current)).toEqual(["external/notes.txt"]);
      expect(plainTextOutsideCode(handleRef.current)).toEqual([" "]);
      expect(handleRef.current?.getJSON()).toEqual(
        paragraphWithCodeSpan("external/notes.txt"),
      );
    });

    it("inserts a single path span for a Files + text/plain clipboard, not a plain-text duplicate", async () => {
      const file = new File(["notes"], "notes.txt", { type: "text/plain" });
      const resolveDroppedFilePaths = vi.fn(() =>
        Promise.resolve(["/repo/notes.txt"]),
      );
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths,
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
      });

      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeFilesAndPlainTransfer(file, "/repo/notes.txt"),
      });
      await flushMicrotasks();

      expect(resolveDroppedFilePaths).toHaveBeenCalledOnce();
      expect(pathSpanTexts(handleRef.current)).toEqual(["notes.txt"]);
      expect(plainTextOutsideCode(handleRef.current)).toEqual([" "]);
    });

    it("inserts a single path span on drop when dataTransfer also carries text/html and text/plain", async () => {
      const authored = vi.fn();
      const file = new File(["notes"], "notes.txt", { type: "text/plain" });
      const resolveDroppedFilePaths = vi.fn(() =>
        Promise.resolve(["/repo/notes.txt"]),
      );
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths,
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
        initialContent: paragraphText("AAAABBBB"),
        initialSelection: { from: 5, to: 5 },
        onAuthoredDocumentChange: authored,
      });

      vi.spyOn(EditorView.prototype, "posAtCoords").mockReturnValue({
        pos: 9,
        inside: -1,
      });
      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: makeFilesWithTextDrop(file, {
          plain: "/repo/notes.txt",
          html: "<p>/repo/notes.txt</p>",
        }),
        clientX: 0,
        clientY: 0,
      });
      await flushMicrotasks();

      expect(resolveDroppedFilePaths).toHaveBeenCalledOnce();
      expect(authored).toHaveBeenCalledOnce();
      expect(textRuns(handleRef.current)).toEqual([
        { text: "AAAA", code: false },
        { text: "notes.txt", code: true },
        { text: " BBBB", code: false },
      ]);
    });
  });

  // The concurrent race that relies on the same position mapping.
  describe("finding 2 - paste-time position capture through caret moves", () => {
    it("inserts at the original paste position after a real post-paste edit moves the caret", async () => {
      let resolvePaths: ((paths: readonly string[]) => void) | null = null;
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () =>
          new Promise((resolve) => {
            resolvePaths = resolve;
          }),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      // Seed "AAAABBBB" with caret between the two halves (pos 5).
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
        initialContent: paragraphText("AAAABBBB"),
        initialSelection: { from: 5, to: 5 },
      });

      const file = new File(["x"], "mid.txt", { type: "text/plain" });
      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeFileTransfer([file]),
      });

      // Append at the end via a real document transaction so the mappable
      // position is tracked through an intervening edit (proves mapping, not
      // "current selection at resolve time"). insertDictatedText when unfocused
      // appends at Selection.atEnd without replacing the whole doc.
      act(() => {
        handleRef.current?.insertDictatedText("ZZZ");
      });

      expect(resolvePaths).not.toBeNull();
      await act(async () => {
        resolvePaths?.(["/repo/mid.txt"]);
        await flushMicrotasksRaw();
      });

      // Path should land between AAAA and BBBB (original paste caret), not
      // after the later "ZZZ " append at end (which would mean "current
      // selection at resolve time").
      expect(pathSpanTexts(handleRef.current)).toEqual(["mid.txt"]);
      const joined = textRuns(handleRef.current)
        .map((run) => run.text)
        .join("");
      expect(joined).toContain("AAAA");
      expect(joined).toContain("BBBB");
      expect(joined).toContain("ZZZ");
      expect(joined.indexOf("AAAA")).toBeLessThan(joined.indexOf("mid.txt"));
      expect(joined.indexOf("mid.txt")).toBeLessThan(joined.indexOf("BBBB"));
      expect(joined.indexOf("BBBB")).toBeLessThan(joined.indexOf("ZZZ"));
    });

    it("keeps a deferred path before same-caret typing through undo and redo", async () => {
      let resolvePaths: ((paths: readonly string[]) => void) | null = null;
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () =>
          new Promise((resolve) => {
            resolvePaths = resolve;
          }),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const handleRef = await mountedHandle(fileDrops, {
        mentionRoots: ["/repo"],
        initialContent: paragraphText("AB"),
        initialSelection: { from: 3, to: 3 },
      });
      const editor = screen.getByTestId("composer-editor");
      act(() => {
        handleRef.current?.focus();
      });

      fireEvent.paste(editor, {
        clipboardData: makeFileTransfer([
          new File(["x"], "mid.txt", { type: "text/plain" }),
        ]),
      });
      act(() => {
        handleRef.current?.insertDictatedText("NEW");
      });

      fireEvent.keyDown(editor, { key: "z", code: "KeyZ", ctrlKey: true });
      fireEvent.keyDown(editor, {
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
        shiftKey: true,
      });

      expect(resolvePaths).not.toBeNull();
      await act(async () => {
        resolvePaths?.(["/repo/mid.txt"]);
        await flushMicrotasksRaw();
      });

      expect(pathSpanTexts(handleRef.current)).toEqual(["mid.txt"]);
      const joined = textRuns(handleRef.current)
        .map((run) => run.text)
        .join("");
      expect(joined.indexOf("AB")).toBeLessThan(joined.indexOf("mid.txt"));
      expect(joined.indexOf("mid.txt")).toBeLessThan(joined.indexOf("NEW"));
    });
  });
  // `hasClaimableFileTransfer` parses URI content instead
  // of trusting the `text/uri-list` type name alone, so an ordinary link
  // paste isn't silently swallowed.
  describe("round-2 finding 3 - ordinary link paste is not claimed as file-like", () => {
    it("does not swallow an ordinary https:// link paste (text/uri-list + text/plain, no file:// entries)", async () => {
      const resolveDroppedFilePaths = vi.fn(() => Promise.resolve([]));
      const copyDroppedFilePaths = vi.fn((paths: readonly string[]) =>
        Promise.resolve([...paths]),
      );
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths,
        copyDroppedFilePaths,
      });
      const handleRef = await mountedHandle(fileDrops, undefined);

      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeUriListPlainTransfer(
          "https://example.com",
          "https://example.com",
        ),
      });
      await flushMicrotasks();

      expect(resolveDroppedFilePaths).not.toHaveBeenCalled();
      expect(copyDroppedFilePaths).not.toHaveBeenCalled();
      expect(pathSpanTexts(handleRef.current)).toEqual([]);
      const joined = textRuns(handleRef.current)
        .map((run) => run.text)
        .join("");
      expect(joined).toContain("https://example.com");
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  // Commit after unmount must not insert or toast.
  describe("finding 7 - unmount liveness guard on path resolution", () => {
    it("does not insert or toast when path resolution settles after unmount", async () => {
      let resolvePaths: ((paths: readonly string[]) => void) | null = null;
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () =>
          new Promise((resolve) => {
            resolvePaths = resolve;
          }),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const { unmount } = await mountedHandleWithUnmount(fileDrops, {
        mentionRoots: ["/repo"],
      });

      const file = new File(["x"], "stale.txt", { type: "text/plain" });
      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeFileTransfer([file]),
      });

      unmount();

      // Resolution after unmount must not throw and must not surface a toast
      // (commit returns false when the editor is destroyed).
      await act(async () => {
        resolvePaths?.(["/repo/stale.txt"]);
        await flushMicrotasksRaw();
      });

      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.queryByTestId("composer-editor")).toBeNull();
    });
  });
  // Round-3: https drag-enter may light the overlay (type-name only), but
  // drop clears it and does not claim the transfer. Real editor confirms
  // ordinary drop text is not doubled by a path-span pipeline.
  describe("round-3 - https uri drag-enter/drop does not claim or double-insert", () => {
    it("clears ownership on drop and inserts ordinary https text once without resolvers", async () => {
      const resolveDroppedFilePaths = vi.fn(() => Promise.resolve([]));
      const copyDroppedFilePaths = vi.fn((paths: readonly string[]) =>
        Promise.resolve([...paths]),
      );
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths,
        copyDroppedFilePaths,
      });
      const handleRef = await mountedHandle(fileDrops, undefined);
      const editor = screen.getByTestId("composer-editor");

      fireEvent.dragEnter(editor, {
        dataTransfer: makeEmptyTransfer(["text/uri-list"]),
      });
      // Overlay state lives on the paste hook; drop must still clear depth
      // even when the payload is not claimable as a file path.
      fireEvent.drop(editor, {
        dataTransfer: makeHttpsUriDrop(
          "https://example.com/doc",
          "https://example.com/doc",
        ),
        clientX: 0,
        clientY: 0,
      });
      await flushMicrotasks();

      expect(resolveDroppedFilePaths).not.toHaveBeenCalled();
      expect(copyDroppedFilePaths).not.toHaveBeenCalled();
      expect(pathSpanTexts(handleRef.current)).toEqual([]);

      const joined = textRuns(handleRef.current)
        .map((run) => run.text)
        .join("");
      // At most one ordinary text insertion of the URL - never a path span
      // and never a doubled plain+path pair from claiming the transfer.
      const occurrences = joined.split("https://example.com/doc").length - 1;
      expect(occurrences).toBeLessThanOrEqual(1);
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  // A placement change keeps the editor but can move the composer's target to
  // another machine while a path is still resolving. A path typed after that
  // names a file the agent cannot read, so the answer is read against the
  // target as it is when the resolution lands, not as it was at the gesture.
  describe("a path resolution in flight when the composer's target changes", () => {
    it("uploads a dropped file instead of typing its path", async () => {
      const resolution = Promise.withResolvers<readonly string[]>();
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () => resolution.promise,
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const route = observableFileRoute();
      const composer = await mountedComposer(fileDrops, { fileRoute: route });
      const editor = screen.getByTestId("composer-editor");

      fireEvent.drop(editor, {
        dataTransfer: makeFileTransfer([pdfFile("report.pdf")]),
      });
      expect(pasteBusy()).toBe("true");
      composer.setPathsReachTarget(false);
      resolution.resolve(["/repo/report.pdf"]);
      await waitFor(() => expect(pasteBusy()).toBe("false"));

      expect(pathSpanTexts(composer.handleRef.current)).toEqual([]);
      await waitFor(() => expect(route.put).toHaveBeenCalledTimes(1));
      expect(route.put.mock.calls[0][0].request).toMatchObject({
        kind: "file",
        fileName: "report.pdf",
        mediaType: "application/pdf",
      });
      expect(attachedFileNames(composer.document())).toEqual(["report.pdf"]);
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
    });

    it("uploads the file of a drop and refuses its folder, typing no path", async () => {
      const resolution = Promise.withResolvers<void>();
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: async (files) => {
          await resolution.promise;
          return files.map((file) => `/repo/${file.name}`);
        },
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const route = observableFileRoute();
      const composer = await mountedComposer(fileDrops, { fileRoute: route });

      performWithEntries(
        "drop",
        screen.getByTestId("composer-editor"),
        [pdfFile("report.pdf"), folderFile("my-folder")],
        new Set(["my-folder"]),
      );
      expect(pasteBusy()).toBe("true");
      composer.setPathsReachTarget(false);
      resolution.resolve();
      await waitFor(() => expect(pasteBusy()).toBe("false"));

      expect(pathSpanTexts(composer.handleRef.current)).toEqual([]);
      await waitFor(() => expect(route.put).toHaveBeenCalledTimes(1));
      expect(attachedFileNames(composer.document())).toEqual(["report.pdf"]);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith("Couldn't attach my-folder.", {
        description: REMOTE_REFUSAL_DESCRIPTION,
      });
    });

    it("refuses a native-clipboard path by name, typing nothing", async () => {
      const resolution = Promise.withResolvers<readonly string[]>();
      const fileDrops: IFileDropHost = {
        resolveDroppedFilePaths: () => Promise.resolve([]),
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
        readNativeClipboardFilePaths: () => resolution.promise,
      };
      const route = observableFileRoute();
      const composer = await mountedComposer(fileDrops, { fileRoute: route });

      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: makeEmptyTransfer([]),
      });
      expect(pasteBusy()).toBe("true");
      composer.setPathsReachTarget(false);
      resolution.resolve(["/repo/from-vscode.txt"]);
      await waitFor(() => expect(pasteBusy()).toBe("false"));

      expect(pathSpanTexts(composer.handleRef.current)).toEqual([]);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't attach from-vscode.txt.",
        { description: REMOTE_REFUSAL_DESCRIPTION },
      );
      expect(route.put).not.toHaveBeenCalled();
    });

    it("uploads a re-routed file through the route the composer has when the path resolves", async () => {
      const resolution = Promise.withResolvers<readonly string[]>();
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () => resolution.promise,
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const routeA = observableFileRoute();
      const routeB = observableFileRoute();
      routeA.put.mockName("the first route's put");
      routeB.put.mockName("the second route's put");
      const composer = await mountedComposer(fileDrops, { fileRoute: routeA });

      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: makeFileTransfer([pdfFile("report.pdf")]),
      });
      expect(pasteBusy()).toBe("true");
      composer.moveTarget({ fileRoute: routeB, pathsReachTarget: false });
      resolution.resolve(["/repo/report.pdf"]);
      await uploadsSettled(composer);

      expect(routeA.put).not.toHaveBeenCalled();
      expect(routeB.put).toHaveBeenCalledTimes(1);
      expect(routeB.put.mock.calls[0][0].target.hostId).toBe(
        routeB.target.hostId,
      );
      expect(routeB.put.mock.calls[0][0].request).toMatchObject({
        kind: "file",
        fileName: "report.pdf",
        mediaType: "application/pdf",
      });
      expect(attachedFileNames(composer.document())).toEqual(["report.pdf"]);
      expect(pathSpanTexts(composer.handleRef.current)).toEqual([]);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("still types the path when the target is back on this machine by the time it resolves", async () => {
      const resolution = Promise.withResolvers<readonly string[]>();
      const fileDrops = makeFileDrops({
        resolveDroppedFilePaths: () => resolution.promise,
        copyDroppedFilePaths: (paths) => Promise.resolve([...paths]),
      });
      const route = observableFileRoute();
      const composer = await mountedComposer(fileDrops, { fileRoute: route });

      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: makeFileTransfer([pdfFile("report.pdf")]),
      });
      composer.setPathsReachTarget(false);
      composer.setPathsReachTarget(true);
      resolution.resolve(["/repo/report.pdf"]);
      await waitFor(() => expect(pasteBusy()).toBe("false"));

      expect(pathSpanTexts(composer.handleRef.current)).toEqual(["report.pdf"]);
      expect(attachedFileNames(composer.document())).toEqual([]);
      expect(route.put).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface MountOptions {
  readonly mentionRoots: ReadonlyArray<string>;
  readonly initialContent: JsonContent;
  readonly initialSelection: {
    readonly from: number;
    readonly to: number;
  } | null;
  readonly fileRoute: ComposerFileRoute | null;
  readonly onAuthoredDocumentChange: (() => void) | undefined;
}

const DEFAULT_MOUNT: MountOptions = {
  mentionRoots: ["/repo"],
  initialContent: { type: "doc", content: [{ type: "paragraph" }] },
  initialSelection: null,
  fileRoute: null,
  onAuthoredDocumentChange: undefined,
};

async function mountedHandle(
  fileDrops: IFileDropHost,
  options: Partial<MountOptions> | undefined,
): Promise<{ current: ComposerPromptEditorHandle | null }> {
  const { handleRef } = await mountedComposer(fileDrops, options);
  return handleRef;
}

async function mountedHandleWithUnmount(
  fileDrops: IFileDropHost,
  options: Partial<MountOptions> | undefined,
): Promise<{
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly unmount: () => void;
}> {
  const { handleRef, unmount } = await mountedComposer(fileDrops, options);
  return { handleRef, unmount };
}

/** What a composer's placement decides: where a file goes, and whether a path reaches it. */
interface ComposerTarget {
  readonly fileRoute: ComposerFileRoute | null;
  readonly pathsReachTarget: boolean;
}

/**
 * The editor mounted with paths typed (`pathsReachTarget`), as on this
 * machine. `moveTarget` re-renders the SAME mounted editor with another
 * route and another answer in one render, which is what a placement change
 * does to a composer; `setPathsReachTarget` moves the answer alone.
 */
async function mountedComposer(
  fileDrops: IFileDropHost,
  options: Partial<MountOptions> | undefined,
): Promise<{
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly unmount: () => void;
  readonly moveTarget: (target: ComposerTarget) => void;
  readonly setPathsReachTarget: (pathsReachTarget: boolean) => void;
  readonly document: () => JsonContent;
}> {
  const opts = { ...DEFAULT_MOUNT, ...(options ?? {}) };
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  let target: ComposerTarget = {
    fileRoute: opts.fileRoute,
    pathsReachTarget: true,
  };
  const harness = (): ReactElement => (
    <Harness
      handleRef={handleRef}
      fileDrops={fileDrops}
      mentionRoots={opts.mentionRoots}
      initialContent={opts.initialContent}
      initialSelection={opts.initialSelection}
      fileRoute={target.fileRoute}
      pathsReachTarget={target.pathsReachTarget}
      onAuthoredDocumentChange={opts.onAuthoredDocumentChange}
    />
  );
  const view = render(harness());
  await waitFor(() => expect(handleRef.current?.isReady()).toBe(true));
  const moveTarget = (next: ComposerTarget): void => {
    target = next;
    view.rerender(harness());
  };
  return {
    handleRef,
    unmount: view.unmount,
    moveTarget,
    setPathsReachTarget: (pathsReachTarget) => {
      moveTarget({ ...target, pathsReachTarget });
    },
    document: () => {
      const handle = handleRef.current;
      if (handle === null) throw new Error("the editor is not mounted");
      return handle.getJSON();
    },
  };
}

interface ObservableFileRoute extends ComposerFileRoute {
  readonly target: FileAttachmentUploadTarget;
  readonly put: Mock<PutFileBlob>;
}

/** A file route whose host takes every upload, so a put can be observed. */
function observableFileRoute(): ObservableFileRoute {
  return {
    target: targetFor(freshHostId("composer-host")),
    awaitsUpload: true,
    put: okPut(),
    settleDraft: () => undefined,
  };
}

function Harness({
  handleRef,
  fileDrops,
  mentionRoots,
  initialContent,
  initialSelection,
  fileRoute,
  pathsReachTarget,
  onAuthoredDocumentChange,
}: {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly fileDrops: IFileDropHost;
  readonly mentionRoots: ReadonlyArray<string>;
  readonly initialContent: JsonContent;
  readonly initialSelection: {
    readonly from: number;
    readonly to: number;
  } | null;
  readonly fileRoute: ComposerFileRoute | null;
  readonly pathsReachTarget: boolean;
  readonly onAuthoredDocumentChange: (() => void) | undefined;
}) {
  const [pickerStore] = useState<ComposerPickerStore>(() =>
    createComposerPickerStore(),
  );
  const editorRef = useRef<ComposerPasteEditorHandle | null>(null);
  // The hook the chat family actually runs. Every pin in this file is about
  // the FILE-PATH half of paste/drop - resolution, display paths, the
  // insertion commit, ProseMirror ownership - which lives in the shared base
  // (`useComposerPasteEvents` + `filePaths`) and is identical under either
  // ingest. It is wired through this hook rather than the deleted base64
  // adapter so the coverage sits on the code that ships.
  const paste = useComposerHashPaste(editorRef, {
    fileDrops,
    mentionRoots,
    fileRoute,
    pathsReachTarget,
  });
  const setHandle = (instance: ComposerPromptEditorHandle | null): void => {
    handleRef.current = instance;
    editorRef.current = instance;
  };
  return (
    <>
      <ComposerPromptEditor
        ref={setHandle}
        initialContent={initialContent}
        initialSelection={initialSelection}
        pickerStore={pickerStore}
        placeholder="test"
        editorClassName={undefined}
        isActive={false}
        disabled={false}
        slashProviderId="claude"
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        stabilizeImageAttachmentCaret={false}
        onDocumentChange={() => undefined}
        onAuthoredDocumentChange={onAuthoredDocumentChange}
        onSelectionChange={() => undefined}
        onSubmit={() => undefined}
        onPaste={paste.onPaste}
        onDragOver={paste.onDragOver}
        onDrop={paste.onDrop}
        onKeyDown={undefined}
        onFocus={() => undefined}
        onBlur={() => undefined}
        onEditorReady={null}
      />
      <span
        data-testid="paste-busy"
        data-busy={String(paste.isResolvingFilePaths || paste.isAttachingFiles)}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Clipboard / drop fixtures
// ---------------------------------------------------------------------------

interface TransferLike {
  readonly files: ReadonlyArray<File>;
  readonly types: ReadonlyArray<string>;
  readonly items: ReadonlyArray<{
    readonly kind: string;
    getAsFile: () => File | null;
  }>;
  getData: (type: string) => string;
}

function makeFileDrops(host: {
  readonly resolveDroppedFilePaths: IFileDropHost["resolveDroppedFilePaths"];
  readonly copyDroppedFilePaths: IFileDropHost["copyDroppedFilePaths"];
}): IFileDropHost {
  return {
    ...host,
    readNativeClipboardFilePaths: () => Promise.resolve([]),
  };
}

function makeFileTransfer(files: ReadonlyArray<File>): TransferLike {
  return {
    files,
    types: files.length > 0 ? ["Files"] : [],
    items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
    getData: () => "",
  };
}

function makeUriListPlainTransfer(uri: string, plain: string): TransferLike {
  return {
    files: [],
    types: ["text/uri-list", "text/plain"],
    items: [],
    getData: (type) => {
      if (type === "text/uri-list") return uri;
      if (type === "text/plain") return plain;
      return "";
    },
  };
}

function makeFilesAndPlainTransfer(file: File, plain: string): TransferLike {
  return {
    files: [file],
    types: ["Files", "text/plain"],
    items: [{ kind: "file", getAsFile: () => file }],
    getData: (type) => (type === "text/plain" ? plain : ""),
  };
}

function makeFilesWithTextDrop(
  file: File,
  text: { readonly plain: string; readonly html: string },
): TransferLike {
  return {
    files: [file],
    types: ["Files", "text/plain", "text/html"],
    items: [{ kind: "file", getAsFile: () => file }],
    getData: (type) => {
      if (type === "text/plain") return text.plain;
      if (type === "text/html") return text.html;
      return "";
    },
  };
}

function makeEmptyTransfer(types: ReadonlyArray<string>): TransferLike {
  return { files: [], types, items: [], getData: () => "" };
}

function makeHttpsUriDrop(uri: string, plain: string): TransferLike {
  return {
    files: [],
    types: ["text/uri-list", "text/plain"],
    items: [],
    getData: (type) => {
      if (type === "text/uri-list") return uri;
      if (type === "text/plain") return plain;
      return "";
    },
  };
}

// ---------------------------------------------------------------------------
// Doc assertions
// ---------------------------------------------------------------------------

interface TextRun {
  readonly text: string;
  readonly code: boolean;
}

function textRuns(handle: ComposerPromptEditorHandle | null): TextRun[] {
  const content = handle?.getJSON();
  const paragraph = content?.content?.[0];
  return (paragraph?.content ?? []).flatMap((node) => {
    if (node.type !== "text") return [];
    const marks = node.marks ?? [];
    return [
      {
        text: node.text ?? "",
        code: marks.some((mark) => mark.type === "code"),
      },
    ];
  });
}

function pathSpanTexts(handle: ComposerPromptEditorHandle | null): string[] {
  return textRuns(handle)
    .filter((run) => run.code)
    .map((run) => run.text);
}

/** Whether a path resolution or a file upload hand-off is still running. */
function pasteBusy(): string | null {
  return screen.getByTestId("paste-busy").getAttribute("data-busy");
}

/**
 * The paste hand-off has finished and no attached file is still uploading: a
 * node's outcome (its settlement and any failure toast) is written in the same
 * step that reports it, so what is asserted after this is final.
 */
async function uploadsSettled(composer: {
  readonly document: () => JsonContent;
}): Promise<void> {
  await waitFor(() => expect(pasteBusy()).toBe("false"));
  await waitFor(() => {
    for (const id of attachedFileIds(composer.document())) {
      expect(readFileAttachmentUploadStatus(id)).not.toBe("uploading");
    }
  });
}

function plainTextOutsideCode(
  handle: ComposerPromptEditorHandle | null,
): string[] {
  return textRuns(handle)
    .filter((run) => !run.code)
    .map((run) => run.text);
}

function paragraphText(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}

function paragraphWithCodeSpan(path: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: path, marks: [{ type: "code" }] },
          { type: "text", text: " " },
        ],
      },
    ],
  };
}

function setLocalHostBinding(
  hostId: string | null,
  hostName: string | null,
): void {
  hostBinding.current = {
    directory: {
      getLocalHostId: () => hostId,
      findById: (requestedHostId: string) =>
        requestedHostId === hostId && hostName !== null
          ? { label: hostName }
          : undefined,
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await flushMicrotasksRaw();
  });
}

async function flushMicrotasksRaw(): Promise<void> {
  await Promise.all(Array.from({ length: 10 }, () => Promise.resolve()));
}
