/** A paste into an artifact is refused when the artifact was deleted, as the task's reader says. */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import type { ArtifactImagePreparation } from "@/hooks/artifacts/use-artifact-image-operations";
import { useArtifactImagePaste } from "@/hooks/artifacts/use-artifact-image-paste";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import type { ArtifactBodyHold } from "@/lib/epic-replica-reads";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";

const ARTIFACT_ID = "artifact-1";

const session = vi.hoisted(() => ({
  client: {
    getActiveHostId: () => "host-test",
    getRequestContextUserId: () => null,
    request: (): Promise<unknown> => Promise.resolve({ ok: false }),
  },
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
const holdBody = vi.hoisted(() => vi.fn());
const commit = vi.hoisted(() => vi.fn());
const reportableErrorToast = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-test",
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => session.client,
}));
vi.mock(
  "@/hooks/artifacts/use-artifact-image-operations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/artifacts/use-artifact-image-operations")
    >()),
    useArtifactImageOperations: () => ({
      supported: true,
      prepareBytes,
      prepareRemote: vi.fn(),
      commit,
      abort: vi.fn(),
    }),
  }),
);
vi.mock("@/lib/epic-replica-reads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-replica-reads")>()),
  holdArtifactBody: holdBody,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve([...paths]),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

function makeEditor(): Editor {
  const ydoc = new Y.Doc();
  return new Editor({
    editable: true,
    extensions: buildArtifactExtensions({
      doc: ydoc,
      fragment: ydoc.getXmlFragment("default"),
      awareness: new Awareness(ydoc),
      user: deriveCollabUser({ userName: "P", email: "p@x.io" }),
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
}

function tinyPngFile(): File {
  const bytes = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  return new File([bytes], "shot.png", { type: "image/png" });
}

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return <InIndexLaneTask>{props.children}</InIndexLaneTask>;
}

function renderPaste(editor: Editor) {
  return renderHook(
    () =>
      useArtifactImagePaste(editor, TASK_EPIC_ID, ARTIFACT_ID, {
        canInsert: () => true,
        subscribe: () => () => undefined,
      }),
    { wrapper: Wrapper },
  );
}

/** Something holds the artifact's pin, as an open tile does, and the lane has answered it. */
async function pinAnswered(): Promise<() => void> {
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  const index =
    getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
  if (index === null) throw new Error("no index session");
  const release = index.acquirePin(ARTIFACT_ID, "row");
  await waitFor(() =>
    expect(
      indexPinOf(index.store.getState(), ARTIFACT_ID)?.answer,
    ).toBeTruthy(),
  );
  return release;
}

function tombstoneInProjection(): void {
  const handle = getOpenEpicRegistry().peek(TASK_EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  act(() =>
    handle.store.setState((state) => ({
      deletedArtifacts: {
        byId: {
          ...state.deletedArtifacts.byId,
          [ARTIFACT_ID]: {
            id: ARTIFACT_ID,
            kind: "spec",
            title: "Doc",
            deletedAt: "2026-12-04T00:00:00.000Z",
            status: null,
          },
        },
        allIds: [...state.deletedArtifacts.allIds, ARTIFACT_ID],
      },
    })),
  );
}

beforeEach(() => {
  resetIndexLaneTask();
  prepareBytes.mockClear();
  holdBody.mockReset();
  commit.mockReset();
  reportableErrorToast.mockClear();
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("useArtifactImagePaste through the index lane", () => {
  it("refuses a paste into an artifact whose pin was answered deleted", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf(ARTIFACT_ID)]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    await pinAnswered();

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalledTimes(1));
    expect(reportableErrorToast).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ description: "The artifact was deleted." }),
      expect.anything(),
    );
    expect(prepareBytes).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("pastes into a live artifact though the projection holds a tombstone for it", async () => {
    indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    await pinAnswered();
    tombstoneInProjection();

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });

    await waitFor(() => expect(prepareBytes).toHaveBeenCalledTimes(1));
    expect(reportableErrorToast).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("refuses by the projection's tombstone where the task has no index session", async () => {
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    await waitFor(() =>
      expect(getOpenEpicRegistry().peek(TASK_EPIC_ID)).not.toBeNull(),
    );
    tombstoneInProjection();

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalledTimes(1));
    expect(reportableErrorToast).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ description: "The artifact was deleted." }),
      expect.anything(),
    );
    expect(prepareBytes).not.toHaveBeenCalled();
    editor.destroy();
  });
  it("keeps the artifact's pin while an image settles, so a deletion that arrives after every tile closed ends the settlement", async () => {
    holdBody.mockRejectedValue(new Error("the body is not available"));
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    const releaseTile = await pinAnswered();
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    // The first attempt failed; the settlement now waits to try again.
    await waitFor(() => expect(holdBody).toHaveBeenCalled());
    const index =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("no index session");

    // The last tile showing the artifact closes; settling still holds its pin.
    releaseTile();
    expect(indexPinOf(index.store.getState(), ARTIFACT_ID)).not.toBeNull();
    act(() => lane.remove([markerOf(ARTIFACT_ID)]));

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
    for (const call of reportableErrorToast.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({ description: "The artifact was deleted." }),
      );
    }
    await waitFor(() =>
      expect(indexPinOf(index.store.getState(), ARTIFACT_ID)).toBeNull(),
    );
    editor.destroy();
  });
  it("ends an attempt that waits for the body when the artifact's pin answers deleted, sends no commit, and releases a body granted afterwards", async () => {
    let grant: (hold: ArtifactBodyHold) => void = () => undefined;
    holdBody.mockReturnValue(
      new Promise<ArtifactBodyHold>((resolve) => {
        grant = resolve;
      }),
    );
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    const releaseTile = await pinAnswered();
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    // The attempt is awaiting the body.
    await waitFor(() => expect(holdBody).toHaveBeenCalledTimes(1));
    releaseTile();

    act(() => lane.remove([markerOf(ARTIFACT_ID)]));

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
    for (const call of reportableErrorToast.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({ description: "The artifact was deleted." }),
      );
    }
    const late = { fragment: new Y.XmlFragment(), release: vi.fn() };
    grant(late);
    await waitFor(() => expect(late.release).toHaveBeenCalledTimes(1));
    expect(commit, "no commit after the deletion").not.toHaveBeenCalled();
    editor.destroy();
  });
});
