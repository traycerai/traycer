/**
 * Artifact paste/drop: prepare → insert at caret → finish commit, with
 * abort on failure/uninserted and size/type classification.
 * Non-image path paste is disabled (`beginPathInsertion: () => null`).
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { ArtifactImageNode } from "@/editor-core/nodes/image/artifact-image-node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  artifactImageFinishResponseFixtures,
  MAX_ARTIFACT_IMAGE_BYTES,
} from "@traycer/protocol/host/epic/unary-schemas";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import type { ArtifactImagePreparation } from "@/hooks/artifacts/use-artifact-image-operations";
import {
  observeOwedArtifactImages,
  type OwedArtifactImage,
  type OwedArtifactImageOutcome,
} from "@/lib/artifacts/owed-artifact-images";
import { useArtifactImagePaste } from "@/hooks/artifacts/use-artifact-image-paste";
import {
  artifactImagesSettled,
  beginArtifactImageSettlement,
  subscribeArtifactImageSettlement,
} from "@/hooks/artifacts/artifact-image-settlement-barrier";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const sessionHost = vi.hoisted(() => ({
  activeHostId: null as string | null,
  requestUserId: null as string | null,
  request: vi.fn((_method: string, _params: unknown): Promise<unknown> =>
    Promise.resolve({ ok: false }),
  ),
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => sessionHost.activeHostId,
}));

// One object per session, as the production context value is: the hook tells
// a move by comparing session clients.
const sessionClient = vi.hoisted(() => ({
  getActiveHostId: () => sessionHost.activeHostId,
  getRequestContextUserId: () => sessionHost.requestUserId,
  request: sessionHost.request,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => sessionClient,
}));

const prepareBytes = vi.hoisted(() =>
  vi.fn(
    (_client: unknown, _bytes: Uint8Array): Promise<ArtifactImagePreparation> =>
      Promise.resolve({
        ok: true as const,
        operationId: "op-1",
        attachmentHash: "hash-1",
        mediaType: "image/png" as const,
        src: "images/hash-1.png",
      }),
  ),
);
const commit = vi.hoisted(() => vi.fn());
const abort = vi.hoisted(() => vi.fn());
const reportableErrorToast = vi.hoisted(() => vi.fn());
// The owner of an image handed over is covered in its own suite; here the
// hand-over is the observable.
const finishOwedArtifactImage = vi.hoisted(() =>
  vi.fn(
    (_image: OwedArtifactImage): Promise<OwedArtifactImageOutcome> =>
      new Promise(() => undefined),
  ),
);
const resolveDroppedFilePaths = vi.hoisted(() =>
  vi.fn((_files: ReadonlyArray<File>) => Promise.resolve([] as string[])),
);

vi.mock("@/hooks/artifacts/use-artifact-image-operations", () => ({
  useArtifactImageOperations: () => ({
    supported: true,
    prepareBytes,
    prepareRemote: vi.fn(),
    commit,
    abort,
  }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths,
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve([...paths]),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast,
}));
vi.mock("@/lib/artifacts/owed-artifact-images", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/artifacts/owed-artifact-images")
    >();
  // The real owner runs, and has no session to commit on: the hand-over is
  // what the calls and its observers show.
  finishOwedArtifactImage.mockImplementation(actual.finishOwedArtifactImage);
  return { ...actual, finishOwedArtifactImage };
});

function makeEditor(): Editor {
  return makeEditorForDoc(new Y.Doc());
}

function makeEditorForDoc(ydoc: Y.Doc): Editor {
  const fragment = ydoc.getXmlFragment("default");
  const awareness = new Awareness(ydoc);
  const user = deriveCollabUser({ userName: "P", email: "p@x.io" });
  return new Editor({
    editable: true,
    extensions: buildArtifactExtensions({
      doc: ydoc,
      fragment,
      awareness,
      user,
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
    content: {
      type: "doc",
      content: [{ type: "paragraph" }],
    },
  });
}

function countImages(editor: Editor): number {
  let count = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === "image") count += 1;
    return true;
  });
  return count;
}

function imageAlts(editor: Editor): string[] {
  const alts: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "image") {
      alts.push(String(node.attrs.alt ?? ""));
    }
    return true;
  });
  return alts;
}

function countFragmentImages(fragment: Y.XmlFragment | Y.XmlElement): number {
  let count = 0;
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "image") count += 1;
    count += countFragmentImages(child);
  }
  return count;
}

function fragmentImageElements(fragment: Y.XmlFragment): Y.XmlElement[] {
  return fragment
    .toArray()
    .filter(
      (child): child is Y.XmlElement =>
        child instanceof Y.XmlElement && child.nodeName === "image",
    );
}

function editorFragment(editor: Editor): Y.XmlFragment {
  const collaboration = editor.extensionManager.extensions.find(
    (extension) => extension.name === "collaboration",
  );
  const options: unknown = collaboration?.options;
  if (typeof options !== "object" || options === null) {
    throw new Error("expected collaboration options");
  }
  if (!("fragment" in options)) {
    throw new Error("expected collaboration fragment option");
  }
  const fragment: unknown = options.fragment;
  if (!(fragment instanceof Y.XmlFragment)) {
    throw new Error("expected collaboration fragment");
  }
  return fragment;
}

function editorUndoManager(editor: Editor): Y.UndoManager {
  const undoState: unknown = yUndoPluginKey.getState(editor.state);
  if (typeof undoState !== "object" || undoState === null) {
    throw new Error("Expected collaborative undo");
  }
  const undoManager: unknown = Reflect.get(undoState, "undoManager");
  if (!(undoManager instanceof Y.UndoManager)) {
    throw new Error("Expected the collaborative UndoManager");
  }
  return undoManager;
}

function tinyPngFile(name: string): File {
  const bytes = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  return new File([bytes], name, { type: "image/png" });
}

function makeFileTransfer(files: ReadonlyArray<File>): {
  readonly files: ReadonlyArray<File>;
  readonly types: ReadonlyArray<string>;
  readonly items: ReadonlyArray<{
    readonly kind: string;
    readonly type: string;
    getAsFile: () => File | null;
  }>;
  getData: (type: string) => string;
} {
  return {
    files,
    types: files.length > 0 ? ["Files"] : [],
    items: files.map((file) => ({
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    })),
    getData: () => "",
  };
}

function dispatchNativeDrop(
  target: HTMLElement,
  transfer: {
    readonly files: ReadonlyArray<File>;
    readonly types: ReadonlyArray<string>;
    readonly items: ReadonlyArray<{
      readonly kind: string;
      readonly type: string;
      getAsFile: () => File | null;
    }>;
    getData: (type: string) => string;
  },
): Event {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: transfer });
  target.dispatchEvent(event);
  return event;
}

function editorHasAbsolutePathOrCode(editor: Editor, path: string): boolean {
  if (editor.getText().includes(path)) return true;
  if (editor.getHTML().includes(path)) return true;
  let hasCode = false;
  editor.state.doc.descendants((node) => {
    if (
      node.type.name === "code" ||
      node.marks.some((m) => m.type.name === "code")
    ) {
      hasCode = true;
      return false;
    }
    return true;
  });
  return hasCode;
}

afterEach(() => {
  cleanup();
  prepareBytes.mockReset();
  prepareBytes.mockImplementation(() =>
    Promise.resolve({
      ok: true as const,
      operationId: "op-1",
      attachmentHash: "hash-1",
      mediaType: "image/png" as const,
      src: "images/hash-1.png",
    }),
  );
  commit.mockReset();
  abort.mockReset();
  reportableErrorToast.mockReset();
  finishOwedArtifactImage.mockClear();
  sessionHost.activeHostId = null;
  sessionHost.requestUserId = null;
  sessionHost.request.mockReset();
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out" });
  resolveDroppedFilePaths.mockReset();
  resolveDroppedFilePaths.mockResolvedValue([]);
});

/** The host the tile's session is served by, unless a case names the pool. */
const TILE_HOST_ID = "tile-host";

/**
 * What `epic.fetchArtifactAttachment` answers for the session's server, and
 * the version it negotiated for that method.
 */
function serveAttachment(
  answer: Record<string, unknown> | Error,
  version: { major: number; minor: number } | null,
): void {
  const hostId = sessionHost.activeHostId ?? TILE_HOST_ID;
  sessionHost.activeHostId = hostId;
  recordNegotiatedHostManifest(
    hostId,
    version === null ? {} : { "epic.fetchArtifactAttachment": version },
  );
  if (answer instanceof Error) sessionHost.request.mockRejectedValue(answer);
  else sessionHost.request.mockResolvedValue(answer);
}

const ATTACHMENT_MISSING = { ok: false, reason: "missing" } as const;
const NEGOTIATED_1_1 = { major: 1, minor: 1 } as const;

beforeEach(() => {
  // A server at 1.1 that holds no bytes for the hash: a refusal removes.
  serveAttachment(ATTACHMENT_MISSING, NEGOTIATED_1_1);
  prepareBytes.mockClear();
  commit.mockResolvedValue(
    artifactImageFinishResponseFixtures.commit.committed,
  );
  abort.mockResolvedValue(artifactImageFinishResponseFixtures.abort.aborted);
  reportableErrorToast.mockClear();
  resolveDroppedFilePaths.mockClear();
});
const noReadinessSubscription = (_listener: () => void) => () => undefined;

/** A server's refusal of the image itself (read-only, lost access, invalid). */
function imageRefusal(): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    { code: "E_READ_ONLY", message: "This artifact is read-only." },
    "finish-image-refused",
    "epic.finishArtifactImage",
  );
  markTargetAnswer(error);
  return error;
}

function numberedPreparations(): void {
  prepareBytes.mockImplementation(() => {
    const operationId = `op-${String(prepareBytes.mock.calls.length)}`;
    return Promise.resolve({
      ok: true as const,
      operationId,
      attachmentHash: "hash-1",
      mediaType: "image/png" as const,
      src: "images/hash-1.png",
    });
  });
}

/** Admission the test opens and closes, with the readiness subscription. */
function controllableReadiness(initial: boolean) {
  const state = { ready: initial };
  const listeners = new Set<() => void>();
  return {
    readiness: {
      canInsert: () => state.ready,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    set: (ready: boolean): void => {
      state.ready = ready;
      act(() => {
        for (const listener of [...listeners]) listener();
      });
    },
  };
}

describe("useArtifactImagePaste", () => {
  it("maps the paste selection while preparation is pending", async () => {
    let resolvePrepare = (_value: ArtifactImagePreparation): void => {
      throw new Error("prepare promise was not initialized");
    };
    prepareBytes.mockImplementationOnce(
      () =>
        new Promise<ArtifactImagePreparation>((resolve) => {
          resolvePrepare = resolve;
        }),
    );
    const editor = makeEditor();
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "paragraph" }, { type: "paragraph" }],
    });
    editor.commands.setTextSelection(1);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });
    await waitFor(() => expect(prepareBytes).toHaveBeenCalledTimes(1));

    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.insertContent("typed after paste");
    resolvePrepare({
      ok: true,
      operationId: "op-1",
      attachmentHash: "hash-1",
      mediaType: "image/png",
      src: "images/hash-1.png",
    });

    await waitFor(() => expect(countImages(editor)).toBe(1));
    expect(editor.state.doc.firstChild?.type.name).toBe("image");
    expect(editor.getText()).toContain("typed after paste");
    expect(editor.state.selection.$from.parent.textContent).toBe(
      "typed after paste",
    );
    editor.destroy();
  });

  it("waits while admission is closed, then prepares and inserts the image once it opens", async () => {
    const editor = makeEditor();
    const gate = controllableReadiness(false);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", gate.readiness),
    );
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("waiting.png")]);
    });
    await waitFor(() =>
      expect(result.current.paste.isIngestingImages).toBe(true),
    );
    expect(prepareBytes).not.toHaveBeenCalled();
    expect(countImages(editor)).toBe(0);

    gate.set(true);

    await waitFor(() => expect(countImages(editor)).toBe(1));
    expect(prepareBytes).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      ),
    );
    editor.destroy();
  });

  it("holds an image paste at the real editor handler while admission is closed, leaving text editing available", async () => {
    const editor = makeEditor();
    const gate = controllableReadiness(false);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", gate.readiness),
    );
    const transferZone = render(
      <div
        data-testid="gated-transfer-zone"
        onPaste={result.current.paste.onPaste}
      />,
    );
    const image = tinyPngFile("held.png");

    fireEvent.paste(screen.getByTestId("gated-transfer-zone"), {
      clipboardData: makeFileTransfer([image]),
    });
    expect(prepareBytes).not.toHaveBeenCalled();
    expect(countImages(editor)).toBe(0);

    act(() => {
      editor.commands.insertContent("still editable");
    });
    expect(editor.getText()).toContain("still editable");

    gate.set(true);

    await waitFor(() => expect(countImages(editor)).toBe(1));
    expect(prepareBytes).toHaveBeenCalledTimes(1);
    transferZone.unmount();
    editor.destroy();
  });

  it("aborts a prepared image when server admission closes during preparation, then prepares it again and commits one image", async () => {
    numberedPreparations();
    let resolvePrepare = (_value: ArtifactImagePreparation): void => {
      throw new Error("prepare promise was not initialized");
    };
    prepareBytes.mockImplementationOnce(
      () =>
        new Promise<ArtifactImagePreparation>((resolve) => {
          resolvePrepare = resolve;
        }),
    );
    const editor = makeEditor();
    let ready = true;
    let readinessChanged: () => void = () => undefined;
    const subscribe = (listener: () => void) => {
      readinessChanged = listener;
      return () => {
        readinessChanged = () => undefined;
      };
    };
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => ready,
        subscribe,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("pending.png")]);
    });
    await waitFor(() => expect(prepareBytes).toHaveBeenCalledTimes(1));
    act(() => {
      ready = false;
      readinessChanged();
      ready = true;
      readinessChanged();
    });
    resolvePrepare({
      ok: true,
      operationId: "op-1",
      attachmentHash: "hash-1",
      mediaType: "image/png",
      src: "images/hash-1.png",
    });

    await waitFor(() => {
      expect(abort).toHaveBeenCalledWith(sessionClient, "artifact-1", "op-1");
    });
    await waitFor(() => expect(countImages(editor)).toBe(1));
    expect(prepareBytes).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-2",
        0,
      ),
    );
    expect(commit).toHaveBeenCalledTimes(1);
    editor.destroy();
  });

  it("holds a later file when admission closes during its byte read and prepares it when admission reopens", async () => {
    let resolveSecondBytes = (_bytes: ArrayBuffer): void => {
      throw new Error("second file byte read was not initialized");
    };
    const second = tinyPngFile("second.png");
    Object.defineProperty(second, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveSecondBytes = resolve;
        }),
    });
    numberedPreparations();
    const editor = makeEditor();
    const gate = controllableReadiness(true);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", gate.readiness),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("first.png"), second]);
    });
    await waitFor(() => expect(prepareBytes).toHaveBeenCalledTimes(1));
    gate.set(false);
    resolveSecondBytes(new Uint8Array([1, 2, 3]).buffer);
    expect(countImages(editor)).toBe(0);

    gate.set(true);

    await waitFor(() => expect(prepareBytes).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(countImages(editor)).toBe(2));
    await waitFor(() => {
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-2",
        0,
      );
    });
    expect(abort).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("ingests a pasteable image at the caret and finishes with commit", async () => {
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });

    await waitFor(() => {
      expect(countImages(editor)).toBe(1);
    });
    await waitFor(() => {
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
    });
    expect(prepareBytes).toHaveBeenCalledTimes(1);
    const image = editor.state.doc.firstChild;
    expect(image?.type.name).toBe("image");
    expect(image?.attrs).toMatchObject({
      src: "images/hash-1.png",
      alt: "shot.png",
      attachmentHash: "hash-1",
    });
    editor.destroy();
  });

  it("keeps the editor handoff waiting until failed Finish rolls back the inserted image", async () => {
    let rejectFinish: (error: Error) => void = () => {
      throw new Error("Finish was not started");
    };
    commit.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFinish = reject;
        }),
    );
    const editor = makeEditor();
    const settled = vi.fn(() => expect(countImages(editor)).toBe(0));
    const unsubscribe = subscribeArtifactImageSettlement(editor, settled);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );
    act(() => result.current.paste.attachImageFiles([tinyPngFile("shot.png")]));
    await waitFor(() => expect(countImages(editor)).toBe(1));
    expect(artifactImagesSettled(editor)).toBe(false);
    expect(settled).not.toHaveBeenCalled();
    act(() => {
      rejectFinish(new Error("synthetic failure"));
    });
    await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));
    expect(settled).toHaveBeenCalledTimes(1);
    expect(countImages(editor)).toBe(0);
    unsubscribe();
    editor.destroy();
  });

  it("keeps a surviving sibling unsettled after the origin editor closes until Finish answers, and hands the image to its owner", async () => {
    let rejectFinish: (error: Error) => void = () => {
      throw new Error("Finish was not started");
    };
    commit.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFinish = reject;
        }),
    );
    const ydoc = new Y.Doc();
    const origin = makeEditorForDoc(ydoc);
    const sibling = makeEditorForDoc(ydoc);
    const siblingSettled = vi.fn(() => expect(countImages(sibling)).toBe(1));
    const unsubscribe = subscribeArtifactImageSettlement(
      sibling,
      siblingSettled,
    );
    const hook = renderHook(() =>
      useArtifactImagePaste(origin, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );
    act(() =>
      hook.result.current.paste.attachImageFiles([tinyPngFile("a.png")]),
    );
    await waitFor(() => {
      expect(countImages(origin)).toBe(1);
      expect(countImages(sibling)).toBe(1);
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
    });
    hook.unmount();
    act(() => origin.destroy());
    // Closing the tile hands the image to its owner, which commits it again.
    expect(finishOwedArtifactImage).toHaveBeenCalledTimes(1);
    expect(finishOwedArtifactImage.mock.calls[0][0]).toMatchObject({
      epicId: "epic-1",
      artifactId: "artifact-1",
      src: "images/hash-1.png",
      attachmentHash: "hash-1",
    });
    expect(artifactImagesSettled(sibling)).toBe(false);
    expect(siblingSettled).not.toHaveBeenCalled();

    act(() => rejectFinish(new Error("synthetic failure")));
    await waitFor(() => expect(artifactImagesSettled(sibling)).toBe(true));
    expect(siblingSettled).toHaveBeenCalledTimes(1);
    // The tile ignores its own commit's answer: the owner owns the image.
    expect(countImages(sibling)).toBe(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    unsubscribe();
    sibling.destroy();
  });

  it("keeps a shared callback subscribed on a sibling after the other sibling unsubscribes", () => {
    const ydoc = new Y.Doc();
    const first = makeEditorForDoc(ydoc);
    const second = makeEditorForDoc(ydoc);
    const wake = vi.fn();
    const stopFirst = subscribeArtifactImageSettlement(first, wake);
    const stopSecond = subscribeArtifactImageSettlement(second, wake);
    stopFirst();
    act(() => beginArtifactImageSettlement(second)());
    expect(wake).toHaveBeenCalledTimes(1);
    stopSecond();
    act(() => beginArtifactImageSettlement(second)());
    expect(wake).toHaveBeenCalledTimes(1);
    first.destroy();
    second.destroy();
  });

  it("rolls back an image restored by redo without removing an unrelated image", async () => {
    let rejectFinish: (error: Error) => void = () => {
      throw new Error("Finish was not started");
    };
    commit.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFinish = reject;
        }),
    );
    const editor = makeEditor();
    const unrelatedAttrs = {
      type: "image",
      attrs: {
        src: "images/other.png",
        alt: "shot.png",
        attachmentHash: "hash-1",
        mediaType: "image/png",
      },
    };
    editor.commands.setContent({
      type: "doc",
      content: [unrelatedAttrs, { type: "paragraph" }],
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editorUndoManager(editor).stopCapturing();
    const fragment = editorFragment(editor);
    const unrelatedImage = fragmentImageElements(fragment).at(0);
    if (unrelatedImage === undefined) {
      throw new Error("Expected the pre-existing collaborative image");
    }
    const settled = vi.fn(() => expect(countImages(editor)).toBe(1));
    const unsubscribe = subscribeArtifactImageSettlement(editor, settled);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => result.current.paste.attachImageFiles([tinyPngFile("shot.png")]));
    await waitFor(() => {
      expect(countImages(editor)).toBe(2);
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
    });
    expect(artifactImagesSettled(editor)).toBe(false);
    expect(settled).not.toHaveBeenCalled();
    const firstInsertedImage = fragmentImageElements(fragment).at(1);
    if (
      firstInsertedImage === undefined ||
      firstInsertedImage === unrelatedImage
    ) {
      throw new Error("Expected a distinct inserted Y.XmlElement");
    }

    act(() => {
      expect(editor.commands.undo()).toBe(true);
    });
    await waitFor(() => expect(countImages(editor)).toBe(1));
    act(() => {
      expect(editor.commands.redo()).toBe(true);
    });
    await waitFor(() => expect(countImages(editor)).toBe(2));
    const restoredImage = fragmentImageElements(fragment).at(1);
    if (restoredImage === undefined || restoredImage === firstInsertedImage) {
      throw new Error("Expected redo to restore a new Y.XmlElement identity");
    }
    expect(restoredImage).not.toBe(unrelatedImage);
    expect(artifactImagesSettled(editor)).toBe(false);
    expect(settled).not.toHaveBeenCalled();

    act(() => rejectFinish(new Error("synthetic failure")));
    await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));
    expect(settled).toHaveBeenCalledTimes(1);
    expect(countImages(editor)).toBe(1);
    expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
    expect(unrelatedImage.getAttributes()).toEqual(unrelatedAttrs.attrs);
    unsubscribe();
    editor.destroy();
  });

  it("does not restore a failed image when redone while preserving unrelated history", async () => {
    let rejectFinish: (error: Error) => void = () => {
      throw new Error("Finish was not started");
    };
    commit.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFinish = reject;
        }),
    );
    const editor = makeEditor();
    const unrelatedAttrs = {
      type: "image",
      attrs: {
        src: "images/other.png",
        alt: "shot.png",
        attachmentHash: "hash-1",
        mediaType: "image/png",
      },
    };
    editor.commands.setContent({
      type: "doc",
      content: [unrelatedAttrs, { type: "paragraph" }],
    });
    const fragment = editorFragment(editor);
    const unrelatedImage = fragmentImageElements(fragment).at(0);
    if (unrelatedImage === undefined) {
      throw new Error("Expected the pre-existing collaborative image");
    }
    const undoManager = editorUndoManager(editor);
    undoManager.stopCapturing();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.insertContent("unrelated edit");
    undoManager.stopCapturing();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => result.current.paste.attachImageFiles([tinyPngFile("shot.png")]));
    await waitFor(() => {
      expect(countImages(editor)).toBe(2);
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
    });
    act(() => {
      expect(editor.commands.undo()).toBe(true);
    });
    await waitFor(() => expect(countImages(editor)).toBe(1));
    expect(editor.getText()).toContain("unrelated edit");

    act(() => rejectFinish(new Error("synthetic failure")));
    await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));
    expect(countImages(editor)).toBe(1);
    expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
    expect(unrelatedImage.getAttributes()).toEqual(unrelatedAttrs.attrs);

    act(() => {
      editor.commands.redo();
    });
    await waitFor(() => expect(countImages(editor)).toBe(1));
    expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
    expect(editor.getText()).toContain("unrelated edit");

    act(() => {
      expect(editor.commands.undo()).toBe(true);
    });
    // The insertion also split a paragraph; undo that surviving structural
    // change before undoing the earlier, independent text edit.
    if (editor.getText().includes("unrelated edit")) {
      act(() => {
        expect(editor.commands.undo()).toBe(true);
      });
    }
    await waitFor(() =>
      expect(editor.getText()).not.toContain("unrelated edit"),
    );
    expect(countImages(editor)).toBe(1);
    act(() => {
      expect(editor.commands.redo()).toBe(true);
    });
    await waitFor(() => expect(editor.getText()).toContain("unrelated edit"));
    expect(countImages(editor)).toBe(1);
    expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
    editor.destroy();
  });

  it("keeps a sibling editor from redoing a failed pending image in a shared document", async () => {
    let rejectFinish: (error: Error) => void = () => {
      throw new Error("Finish was not started");
    };
    commit.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFinish = reject;
        }),
    );
    const ydoc = new Y.Doc();
    const editorA = makeEditorForDoc(ydoc);
    const editorB = makeEditorForDoc(ydoc);
    const unrelatedAttrs = {
      type: "image",
      attrs: {
        src: "images/other.png",
        alt: "shot.png",
        attachmentHash: "hash-1",
        mediaType: "image/png",
      },
    };
    editorA.commands.setContent({
      type: "doc",
      content: [unrelatedAttrs, { type: "paragraph" }],
    });
    await waitFor(() => expect(countImages(editorB)).toBe(1));
    const fragment = editorFragment(editorA);
    const unrelatedImage = fragmentImageElements(fragment).at(0);
    if (unrelatedImage === undefined) {
      throw new Error("Expected the pre-existing collaborative image");
    }
    const undoManagerB = editorUndoManager(editorB);
    undoManagerB.stopCapturing();
    editorB.commands.setTextSelection(editorB.state.doc.content.size - 1);
    editorB.commands.insertContent("sibling history");
    undoManagerB.stopCapturing();
    const settled = vi.fn(() => expect(countImages(editorA)).toBe(1));
    const unsubscribe = subscribeArtifactImageSettlement(editorA, settled);
    const hookA = renderHook(() =>
      useArtifactImagePaste(editorA, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );
    const hookB = renderHook(() =>
      useArtifactImagePaste(editorB, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() =>
      hookA.result.current.paste.attachImageFiles([tinyPngFile("shot.png")]),
    );
    await waitFor(() => {
      expect(countImages(editorA)).toBe(2);
      expect(countImages(editorB)).toBe(2);
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
    });
    expect(artifactImagesSettled(editorA)).toBe(false);
    act(() => {
      expect(editorB.commands.undo()).toBe(true);
    });
    await waitFor(() => {
      expect(countImages(editorA)).toBe(1);
      expect(countImages(editorB)).toBe(1);
    });

    act(() => rejectFinish(new Error("synthetic failure")));
    await waitFor(() => expect(artifactImagesSettled(editorA)).toBe(true));
    expect(settled).toHaveBeenCalledTimes(1);
    act(() => {
      editorB.commands.redo();
    });
    await waitFor(() => {
      expect(countImages(editorA)).toBe(1);
      expect(countImages(editorB)).toBe(1);
    });
    expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
    expect(unrelatedImage.getAttributes()).toEqual(unrelatedAttrs.attrs);

    act(() => {
      expect(editorB.commands.undo()).toBe(true);
    });
    if (editorA.getText().includes("sibling history")) {
      act(() => {
        expect(editorB.commands.undo()).toBe(true);
      });
    }
    await waitFor(() =>
      expect(editorA.getText()).not.toContain("sibling history"),
    );
    expect(countImages(editorA)).toBe(1);
    act(() => {
      expect(editorB.commands.redo()).toBe(true);
    });
    await waitFor(() => expect(editorA.getText()).toContain("sibling history"));
    expect(countImages(editorA)).toBe(1);
    expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
    unsubscribe();
    hookA.unmount();
    hookB.unmount();
    editorA.destroy();
    editorB.destroy();
    ydoc.destroy();
  });

  it.each(["same editor", "sibling editor"] as const)(
    "does not undo a failed image back into the document after Delete in the %s",
    async (deleteBy) => {
      let rejectFinish: (error: Error) => void = () => {
        throw new Error("Finish was not started");
      };
      commit.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFinish = reject;
          }),
      );
      const ydoc = new Y.Doc();
      const editor = makeEditorForDoc(ydoc);
      const deleteEditor =
        deleteBy === "same editor" ? editor : makeEditorForDoc(ydoc);
      const unrelatedAttrs = {
        type: "image",
        attrs: {
          src: "images/other.png",
          alt: "shot.png",
          attachmentHash: "hash-1",
          mediaType: "image/png",
        },
      };
      editor.commands.setContent({
        type: "doc",
        content: [unrelatedAttrs, { type: "paragraph" }],
      });
      if (deleteEditor !== editor) {
        await waitFor(() => expect(countImages(deleteEditor)).toBe(1));
      }
      const fragment = editorFragment(editor);
      const unrelatedImage = fragmentImageElements(fragment).at(0);
      if (unrelatedImage === undefined) {
        throw new Error("Expected the pre-existing collaborative image");
      }
      const undoManager = editorUndoManager(deleteEditor);
      undoManager.stopCapturing();
      deleteEditor.commands.setTextSelection(
        deleteEditor.state.doc.content.size - 1,
      );
      deleteEditor.commands.insertContent("unrelated delete history");
      undoManager.stopCapturing();
      const hookA = renderHook(() =>
        useArtifactImagePaste(editor, "epic-1", "artifact-1", {
          canInsert: () => true,
          subscribe: noReadinessSubscription,
        }),
      );
      const hookB =
        deleteEditor === editor
          ? null
          : renderHook(() =>
              useArtifactImagePaste(deleteEditor, "epic-1", "artifact-1", {
                canInsert: () => true,
                subscribe: noReadinessSubscription,
              }),
            );

      act(() =>
        hookA.result.current.paste.attachImageFiles([tinyPngFile("shot.png")]),
      );
      await waitFor(() => {
        expect(countImages(editor)).toBe(2);
        expect(countImages(deleteEditor)).toBe(2);
        expect(commit).toHaveBeenCalledWith(
          sessionClient,
          "artifact-1",
          "op-1",
          0,
        );
      });
      const imagePositions: number[] = [];
      deleteEditor.state.doc.descendants((node, position) => {
        if (node.type.name === "image") imagePositions.push(position);
        return true;
      });
      const insertedImagePosition = imagePositions.at(1);
      if (insertedImagePosition === undefined) {
        throw new Error("Expected the pending image position");
      }
      act(() => {
        deleteEditor.commands.setNodeSelection(insertedImagePosition);
        deleteEditor.commands.keyboardShortcut("Delete");
      });
      await waitFor(() => {
        expect(countImages(editor)).toBe(1);
        expect(countImages(deleteEditor)).toBe(1);
      });
      expect(editor.getText()).toContain("unrelated delete history");

      act(() => rejectFinish(new Error("synthetic failure")));
      await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));
      expect(countImages(editor)).toBe(1);
      expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);

      act(() => {
        deleteEditor.commands.undo();
      });
      await waitFor(() => expect(countImages(editor)).toBe(1));
      expect(countImages(deleteEditor)).toBe(1);
      expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
      expect(editor.getText()).toContain("unrelated delete history");
      act(() => {
        expect(deleteEditor.commands.undo()).toBe(true);
      });
      await waitFor(() =>
        expect(editor.getText()).not.toContain("unrelated delete history"),
      );
      expect(countImages(editor)).toBe(1);
      act(() => {
        expect(deleteEditor.commands.redo()).toBe(true);
      });
      await waitFor(() =>
        expect(editor.getText()).toContain("unrelated delete history"),
      );
      expect(countImages(editor)).toBe(1);
      expect(fragmentImageElements(fragment)).toEqual([unrelatedImage]);
      hookA.unmount();
      hookB?.unmount();
      editor.destroy();
      if (deleteEditor !== editor) deleteEditor.destroy();
      ydoc.destroy();
    },
  );

  it.each(["same editor", "sibling editor"] as const)(
    "blocks dragstart for a pending image in the %s but permits text-only dragstart",
    async (dragFrom) => {
      let rejectFinish: (error: Error) => void = () => {
        throw new Error("Finish was not started");
      };
      commit.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFinish = reject;
          }),
      );
      const ydoc = new Y.Doc();
      const editorA = makeEditorForDoc(ydoc);
      const editorB = makeEditorForDoc(ydoc);
      const unrelatedAttrs = {
        type: "image",
        attrs: {
          src: "images/other.png",
          alt: "shot.png",
          attachmentHash: "hash-1",
          mediaType: "image/png",
        },
      };
      editorA.commands.setContent({
        type: "doc",
        content: [
          unrelatedAttrs,
          {
            type: "paragraph",
            content: [{ type: "text", text: "move this text" }],
          },
        ],
      });
      await waitFor(() => expect(countImages(editorB)).toBe(1));
      const unrelatedImage = fragmentImageElements(editorFragment(editorA)).at(
        0,
      );
      if (unrelatedImage === undefined) {
        throw new Error("Expected the pre-existing collaborative image");
      }
      const dragEditor = dragFrom === "same editor" ? editorA : editorB;
      const hookA = renderHook(() =>
        useArtifactImagePaste(editorA, "epic-1", "artifact-1", {
          canInsert: () => true,
          subscribe: noReadinessSubscription,
        }),
      );
      const hookB = renderHook(() =>
        useArtifactImagePaste(editorB, "epic-1", "artifact-1", {
          canInsert: () => true,
          subscribe: noReadinessSubscription,
        }),
      );
      act(() =>
        hookA.result.current.paste.attachImageFiles([tinyPngFile("shot.png")]),
      );
      await waitFor(() => {
        expect(countImages(editorA)).toBe(2);
        expect(countImages(editorB)).toBe(2);
        expect(commit).toHaveBeenCalledWith(
          sessionClient,
          "artifact-1",
          "op-1",
          0,
        );
      });
      const imagePositions: number[] = [];
      dragEditor.state.doc.descendants((node, position) => {
        if (node.type.name === "image") imagePositions.push(position);
        return true;
      });
      const committedImagePosition = imagePositions.at(0);
      const pendingImagePosition = imagePositions.at(1);
      if (
        committedImagePosition === undefined ||
        pendingImagePosition === undefined
      ) {
        throw new Error("Expected the pending image in the selected document");
      }
      const textPositions: number[] = [];
      dragEditor.state.doc.descendants((node, position) => {
        if (node.isText && node.text === "move this text") {
          textPositions.push(position);
        }
        return true;
      });
      const textPosition = textPositions.at(0);
      if (textPosition === undefined) {
        throw new Error("Expected selectable synthetic text");
      }
      act(() => {
        dragEditor.commands.setTextSelection(textPosition);
      });
      expect(dragEditor.state.selection.empty).toBe(true);
      const externalTextDrop = dispatchNativeDrop(dragEditor.view.dom, {
        files: [],
        types: ["text/plain"],
        items: [],
        getData: (type) =>
          type === "text/plain" ? "synthetic external text" : "",
      });
      expect(externalTextDrop.defaultPrevented).toBe(false);
      const externalImage = tinyPngFile("external.png");
      const externalImageDrop = dispatchNativeDrop(dragEditor.view.dom, {
        files: [externalImage],
        types: ["Files"],
        items: [
          {
            kind: "file",
            type: externalImage.type,
            getAsFile: () => externalImage,
          },
        ],
        getData: () => "",
      });
      expect(externalImageDrop.defaultPrevented).toBe(false);

      act(() => {
        dragEditor.commands.setNodeSelection(committedImagePosition);
      });
      const committedImageDragStart = new Event("dragstart", {
        bubbles: true,
        cancelable: true,
      });
      dragEditor.view.dom.dispatchEvent(committedImageDragStart);
      expect(committedImageDragStart.defaultPrevented).toBe(false);

      act(() => {
        dragEditor.commands.setNodeSelection(pendingImagePosition);
      });
      const imageDragStart = new Event("dragstart", {
        bubbles: true,
        cancelable: true,
      });
      dragEditor.view.dom.dispatchEvent(imageDragStart);
      expect(imageDragStart.defaultPrevented).toBe(true);

      act(() => {
        dragEditor.commands.setTextSelection({
          from: textPosition,
          to: textPosition + "move this text".length,
        });
      });
      const textDragStart = new Event("dragstart", {
        bubbles: true,
        cancelable: true,
      });
      dragEditor.view.dom.dispatchEvent(textDragStart);
      expect(textDragStart.defaultPrevented).toBe(false);

      act(() => rejectFinish(new Error("synthetic failure")));
      await waitFor(() => expect(artifactImagesSettled(editorA)).toBe(true));
      expect(countImages(editorA)).toBe(1);
      expect(countImages(editorB)).toBe(1);
      expect(fragmentImageElements(editorFragment(editorA))).toEqual([
        unrelatedImage,
      ]);
      expect(unrelatedImage.getAttributes()).toEqual(unrelatedAttrs.attrs);
      hookA.unmount();
      hookB.unmount();
      editorA.destroy();
      editorB.destroy();
      ydoc.destroy();
    },
  );

  it("restores a text caret when undo removes a pasted image", async () => {
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });
    await waitFor(() => {
      expect(countImages(editor)).toBe(1);
    });

    act(() => {
      expect(editor.commands.undo()).toBe(true);
    });
    await waitFor(() => {
      expect(countImages(editor)).toBe(0);
    });
    expect({
      type: editor.state.selection.constructor.name,
      empty: editor.state.selection.empty,
      parentIsTextblock: editor.state.selection.$from.parent.isTextblock,
    }).toEqual({
      type: "TextSelection",
      empty: true,
      parentIsTextblock: true,
    });
    editor.destroy();
  });

  it("aborts prepared operations that were not inserted", async () => {
    const editor = makeEditor();
    editor.setEditable(false);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });

    await waitFor(() => {
      expect(abort).toHaveBeenCalledWith(sessionClient, "artifact-1", "op-1");
    });
    expect(countImages(editor)).toBe(0);
    expect(commit).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("removes the inserted node and surfaces when finish commit rejects", async () => {
    commit.mockRejectedValueOnce(
      new Error("The artifact image could not be committed."),
    );
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });

    await waitFor(() => {
      expect(reportableErrorToast).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(countImages(editor)).toBe(0);
    });
    expect(commit).toHaveBeenCalledWith(sessionClient, "artifact-1", "op-1", 0);
    editor.destroy();
  });

  const SAME_SRC_IMAGE = {
    type: "image",
    attrs: {
      src: "images/hash-1.png",
      alt: "earlier.png",
      attachmentHash: "hash-1",
      mediaType: "image/png",
    },
  } as const;

  /** A collaborative editor whose body already holds an image at the pasted src. */
  function editorWithEarlierCopy(): Editor {
    const editor = makeEditor();
    editor.commands.setContent({
      type: "doc",
      content: [SAME_SRC_IMAGE, { type: "paragraph" }],
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editorUndoManager(editor).stopCapturing();
    return editor;
  }

  /** Pastes one image into `editor`, holding its first commit until `answer`. */
  function pasteWithHeldCommit(editor: Editor) {
    const answer = Promise.withResolvers<never>();
    commit.mockReturnValueOnce(answer.promise);
    const hook = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );
    act(() => {
      hook.result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });
    return { hook, answer };
  }

  it("a refused first commit removes every image at its src from the collaborative body when the attachment is absent, shows today's message once, and undo or redo restores none", async () => {
    const editor = editorWithEarlierCopy();
    const { answer } = pasteWithHeldCommit(editor);
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(countImages(editor)).toBe(2);

    answer.reject(imageRefusal());
    await waitFor(() => expect(countImages(editor)).toBe(0));

    expect(sessionHost.request).toHaveBeenCalledWith(
      "epic.fetchArtifactAttachment",
      { epicId: "epic-1", artifactId: "artifact-1", hash: "hash-1" },
    );
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    act(() => {
      editor.commands.undo();
    });
    expect(countImages(editor)).toBe(0);
    act(() => {
      editor.commands.redo();
    });
    expect(countImages(editor)).toBe(0);
    editor.destroy();
  });

  it("a refused first commit removes the image's replacement when the same document replaced its element with an equal one before the refusal landed", async () => {
    const editor = makeEditor();
    const fragment = editorFragment(editor);
    const { answer } = pasteWithHeldCommit(editor);
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    // An older host's merge re-creates the element: same attributes, new item.
    act(() => {
      fragment.doc?.transact(() => {
        const inserted = fragmentImageElements(fragment).at(0);
        if (inserted === undefined) throw new Error("expected the image");
        const replacement = new Y.XmlElement("image");
        for (const [name, value] of Object.entries(inserted.getAttributes()))
          if (value !== undefined) replacement.setAttribute(name, value);
        const index = fragment.toArray().indexOf(inserted);
        fragment.delete(index, 1);
        fragment.insert(index, [replacement]);
      });
    });
    expect(countImages(editor)).toBe(1);

    answer.reject(imageRefusal());
    await waitFor(() => expect(countImages(editor)).toBe(0));

    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    editor.destroy();
  });

  it.each([
    [
      "found",
      { ok: true, bytesBase64: "AQID", mediaType: "image/png" },
      NEGOTIATED_1_1,
    ],
    [
      "downloading",
      { ok: false, reason: "downloading", receivedBytes: 1, totalBytes: 2 },
      NEGOTIATED_1_1,
    ],
    ["missing at 1.0", ATTACHMENT_MISSING, { major: 1, minor: 0 }],
  ] as const)(
    "a refused first commit removes nothing from the collaborative body when the attachment read answers %s, and shows today's message once",
    async (_name, attachment, version) => {
      serveAttachment(attachment, version);
      const editor = editorWithEarlierCopy();
      const { answer } = pasteWithHeldCommit(editor);
      await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));

      answer.reject(imageRefusal());
      await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
      await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));

      expect(countImages(editor)).toBe(2);
      expect(reportableErrorToast).toHaveBeenCalledTimes(1);
      editor.destroy();
    },
  );

  it.each([
    ["absent", ATTACHMENT_MISSING, 0],
    ["present", { ok: true, bytesBase64: "AQID", mediaType: "image/png" }, 2],
  ] as const)(
    "with no collaborative body a refused first commit removes every image node at its src only when the attachment is %s",
    async (_name, attachment, remaining) => {
      serveAttachment(attachment, NEGOTIATED_1_1);
      const editor = new Editor({
        extensions: [StarterKit, ArtifactImageNode],
        content: "<p></p>",
      });
      editor.commands.setContent({
        type: "doc",
        content: [SAME_SRC_IMAGE, { type: "paragraph" }],
      });
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      const { answer } = pasteWithHeldCommit(editor);
      await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
      expect(countImages(editor)).toBe(2);

      answer.reject(imageRefusal());
      await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
      await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));

      expect(countImages(editor)).toBe(remaining);
      expect(reportableErrorToast).toHaveBeenCalledTimes(1);
      editor.destroy();
    },
  );

  it("hands the image to the owner, without a message or a removal, when the first commit is answered E_EPIC_READ_ONLY", async () => {
    prepareBytes.mockResolvedValue({
      ok: true as const,
      operationId: "op-ro",
      attachmentHash: "hash-read-only",
      mediaType: "image/png" as const,
      src: "images/hash-read-only.png",
    });
    const readOnly = HostRpcError.fromWireEnvelope(
      { code: "E_EPIC_READ_ONLY", message: "This task is read-only." },
      "finish-image-read-only",
      "epic.finishArtifactImage",
    );
    markTargetAnswer(readOnly);
    commit.mockRejectedValueOnce(readOnly);
    const heard: string[] = [];
    const stop = observeOwedArtifactImages({
      owed: (image) => heard.push(`owed:${image.attachmentHash}`),
      settled: () => undefined,
    });
    const editor = makeEditor();
    renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    ).result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);

    await waitFor(() => expect(heard).toEqual(["owed:hash-read-only"]));
    await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));
    stop();

    expect(countImages(editor)).toBe(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(sessionHost.request).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("hands the image to the owner when the tile closes mid-commit, and ignores its own commit's refusal afterwards", async () => {
    prepareBytes.mockResolvedValue({
      ok: true as const,
      operationId: "op-closed",
      attachmentHash: "hash-closed",
      mediaType: "image/png" as const,
      src: "images/hash-closed.png",
    });
    const heard: string[] = [];
    const stop = observeOwedArtifactImages({
      owed: (image) => heard.push(`owed:${image.attachmentHash}`),
      settled: () => undefined,
    });
    const editor = makeEditor();
    const { hook, answer } = pasteWithHeldCommit(editor);
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));

    hook.unmount();
    expect(heard).toEqual(["owed:hash-closed"]);
    expect(finishOwedArtifactImage).toHaveBeenCalledTimes(1);

    answer.reject(imageRefusal());
    await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));
    stop();

    expect(countImages(editor)).toBe(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(sessionHost.request).not.toHaveBeenCalled();
    expect(finishOwedArtifactImage).toHaveBeenCalledTimes(1);
    editor.destroy();
  });

  it("retries not-yet-converged and keeps the node after commit", async () => {
    commit.mockResolvedValueOnce(
      artifactImageFinishResponseFixtures.commit.notYetConverged,
    );
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });

    await waitFor(() => {
      expect(commit).toHaveBeenCalledTimes(2);
    });
    expect(countImages(editor)).toBe(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("hands an image whose operation the server no longer holds to its owner, and leaves the node in the body", async () => {
    commit.mockResolvedValueOnce(
      artifactImageFinishResponseFixtures.commit.unknownOperation,
    );
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });

    await waitFor(() => {
      expect(finishOwedArtifactImage).toHaveBeenCalledTimes(1);
    });
    const [owed] = finishOwedArtifactImage.mock.calls[0];
    expect(owed).toMatchObject({
      epicId: "epic-1",
      artifactId: "artifact-1",
      src: "images/hash-1.png",
      attachmentHash: "hash-1",
    });
    expect(owed.bytes).toEqual(prepareBytes.mock.calls[0][1]);
    expect(countImages(editor)).toBe(1);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(prepareBytes).toHaveBeenCalledTimes(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    editor.destroy();
  });

  it.each([
    ["found", { ok: true, bytesBase64: "AQID", mediaType: "image/png" }, 0],
    ["missing", ATTACHMENT_MISSING, 1],
  ] as const)(
    "verifies an unknown pool finish against the same requester when the attachment is %s: found is committed, missing is handed to the owner with the node kept",
    async (_availability, attachment, handedOver) => {
      sessionHost.activeHostId = POOL_HOST_ID;
      sessionHost.requestUserId = "viewer-1";
      sessionHost.request.mockResolvedValueOnce(attachment);
      useAuthStore.setState({ status: "signed-in" });
      const error = HostRpcError.fromWireEnvelope(
        {
          code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
          message: "The image finish outcome is unknown.",
        },
        "finish-image-op-1",
        "epic.finishArtifactImage",
      );
      markTargetAnswer(error);
      commit.mockRejectedValueOnce(error);

      const editor = makeEditor();
      const { result } = renderHook(() =>
        useArtifactImagePaste(editor, "epic-1", "artifact-1", {
          canInsert: () => true,
          subscribe: noReadinessSubscription,
        }),
      );

      act(() => {
        result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
      });

      await waitFor(() => {
        expect(commit).toHaveBeenCalledWith(
          sessionClient,
          "artifact-1",
          "op-1",
          0,
        );
        expect(sessionHost.request).toHaveBeenCalledWith(
          "epic.fetchArtifactAttachment",
          { epicId: "epic-1", artifactId: "artifact-1", hash: "hash-1" },
        );
      });
      await waitFor(() => expect(artifactImagesSettled(editor)).toBe(true));
      await act(() => Promise.resolve());
      expect(finishOwedArtifactImage).toHaveBeenCalledTimes(handedOver);
      expect(countImages(editor)).toBe(1);
      expect(reportableErrorToast).not.toHaveBeenCalled();
      expect(sessionHost.activeHostId).toBe(POOL_HOST_ID);
      expect(sessionHost.requestUserId).toBe("viewer-1");
      expect(abort).not.toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
      );
      editor.destroy();
    },
  );

  it("does not read a pool attachment after requester authorization is unavailable", async () => {
    sessionHost.activeHostId = POOL_HOST_ID;
    sessionHost.requestUserId = null;
    useAuthStore.setState({ status: "signed-out" });
    const error = HostRpcError.fromWireEnvelope(
      {
        code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
        message: "The image finish outcome is unknown.",
      },
      "finish-image-op-1",
      "epic.finishArtifactImage",
    );
    markTargetAnswer(error);
    commit.mockRejectedValueOnce(error);
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });

    await waitFor(() => {
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
      expect(finishOwedArtifactImage).toHaveBeenCalledTimes(1);
    });
    expect(countImages(editor)).toBe(1);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(sessionHost.request).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalledWith(sessionClient, "artifact-1", "op-1");
    editor.destroy();
  });

  it("removes the inserted node after bounded not-yet-converged retries", async () => {
    commit.mockResolvedValue(
      artifactImageFinishResponseFixtures.commit.notYetConverged,
    );
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });

    await waitFor(
      () => {
        expect(reportableErrorToast).toHaveBeenCalled();
      },
      { timeout: 3_000 },
    );
    expect(commit).toHaveBeenCalledTimes(7);
    expect(countImages(editor)).toBe(0);
    editor.destroy();
  });

  it("settles multi-image paste: removes only failed nodes and retains successful commits", async () => {
    let prepareCount = 0;
    prepareBytes.mockImplementation(() => {
      prepareCount += 1;
      const n = prepareCount;
      return Promise.resolve({
        ok: true as const,
        operationId: `op-${n}`,
        attachmentHash: `hash-${n}`,
        mediaType: "image/png" as const,
        src: `images/hash-${n}.png`,
      });
    });
    commit.mockImplementation(
      (_client: unknown, _artifactId: string, operationId: string) => {
        if (operationId === "op-1") {
          return Promise.reject(imageRefusal());
        }
        return Promise.resolve(
          artifactImageFinishResponseFixtures.commit.committed,
        );
      },
    );

    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([
        tinyPngFile("one.png"),
        tinyPngFile("two.png"),
        tinyPngFile("three.png"),
      ]);
    });

    await waitFor(() => {
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-1",
        0,
      );
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-2",
        0,
      );
      expect(commit).toHaveBeenCalledWith(
        sessionClient,
        "artifact-1",
        "op-3",
        0,
      );
    });
    await waitFor(() => {
      expect(reportableErrorToast).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(countImages(editor)).toBe(2);
    });
    expect(imageAlts(editor).sort()).toEqual(["three.png", "two.png"]);
    expect(abort).not.toHaveBeenCalledWith(sessionClient, "artifact-1", "op-2");
    expect(abort).not.toHaveBeenCalledWith(sessionClient, "artifact-1", "op-3");
    editor.destroy();
  });

  it("rolls back through Yjs after the editor view is destroyed", async () => {
    let rejectCommit: (reason: unknown) => void = () => {};
    commit.mockImplementation(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectCommit = reject;
        }),
    );
    const editor = makeEditor();
    const fragment = editorFragment(editor);
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });
    await waitFor(() => expect(countImages(editor)).toBe(1));
    editor.destroy();
    rejectCommit(imageRefusal());

    await waitFor(() => expect(countFragmentImages(fragment)).toBe(0));
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  });

  it("rolls back through the document after the editor view is destroyed and another editor shows it", async () => {
    let rejectCommit: (reason: unknown) => void = () => {};
    commit.mockImplementation(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectCommit = reject;
        }),
    );
    const ydoc = new Y.Doc();
    const editor = makeEditorForDoc(ydoc);
    const fragment = editorFragment(editor);
    const { result, rerender } = renderHook(
      (shown: Editor) =>
        useArtifactImagePaste(shown, "epic-1", "artifact-1", {
          canInsert: () => true,
          subscribe: noReadinessSubscription,
        }),
      { initialProps: editor },
    );

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile("shot.png")]);
    });
    await waitFor(() => expect(countImages(editor)).toBe(1));
    const replacement = makeEditorForDoc(ydoc);
    editor.destroy();
    rerender(replacement);
    rejectCommit(imageRefusal());

    await waitFor(() => expect(countFragmentImages(fragment)).toBe(0));
    expect(reportableErrorToast).toHaveBeenCalledTimes(1);
    replacement.destroy();
  });

  it("rejects oversized images before prepare and classifies non-images as skips", async () => {
    const editor = makeEditor();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    const oversized = new File(
      [new Uint8Array(MAX_ARTIFACT_IMAGE_BYTES + 1)],
      "huge.png",
      { type: "image/png" },
    );
    act(() => {
      result.current.paste.attachImageFiles([oversized]);
    });
    await waitFor(() => {
      expect(reportableErrorToast).toHaveBeenCalled();
    });
    expect(prepareBytes).not.toHaveBeenCalled();
    expect(countImages(editor)).toBe(0);

    reportableErrorToast.mockClear();
    const textFile = new File(["hello"], "notes.txt", { type: "text/plain" });
    act(() => {
      result.current.paste.attachImageFiles([textFile]);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(prepareBytes).not.toHaveBeenCalled();
    expect(countImages(editor)).toBe(0);
    // Non-image files are filtered, not toasted as failures.
    expect(reportableErrorToast).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("does not insert absolute machine paths or inline-code for non-image paste", async () => {
    const absolutePath = "/Users/me/projects/secret/notes.txt";
    resolveDroppedFilePaths.mockResolvedValue([absolutePath]);
    const editor = makeEditor();
    const initialText = editor.getText();
    const { result } = renderHook(() =>
      useArtifactImagePaste(editor, "epic-1", "artifact-1", {
        canInsert: () => true,
        subscribe: noReadinessSubscription,
      }),
    );

    render(
      <div
        data-testid="artifact-paste-zone"
        onPaste={result.current.paste.onPaste}
        onDrop={result.current.paste.onDrop}
      />,
    );

    const textFile = new File(["notes"], "notes.txt", { type: "text/plain" });
    fireEvent.paste(screen.getByTestId("artifact-paste-zone"), {
      clipboardData: makeFileTransfer([textFile]),
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // beginPathInsertion is disabled: no resolve, no absolute path, no code span.
    expect(resolveDroppedFilePaths).not.toHaveBeenCalled();
    expect(result.current.paste.isResolvingFilePaths).toBe(false);
    expect(editor.getText()).toBe(initialText);
    expect(editorHasAbsolutePathOrCode(editor, absolutePath)).toBe(false);
    expect(prepareBytes).not.toHaveBeenCalled();
    expect(countImages(editor)).toBe(0);
    editor.destroy();
  });
});
