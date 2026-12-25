/**
 * Regression pin for the debounced-rename race in `flushPersist`
 * (`use-artifact-doc-title-follow.ts`).
 *
 * `use-artifact-doc-title-follow.test.ts` covers only the pure reducer
 * (`nextTitleFollow` / `leadingDocTitle`) - the HOOK itself, which owns the
 * 800ms debounce and the RPC dispatch, had zero coverage. That is exactly why
 * a PR could remove the flush-time re-validation guard without any test
 * turning red: a sidebar/remote rename landing inside the debounce window
 * was silently clobbered by the stale, already-scheduled RPC.
 *
 * This file renders the HOOK (not the reducer) over a REAL Tiptap `Editor`,
 * with `vi.useFakeTimers()` driving the 800ms window, and mocks only the
 * hook's three external dependencies: the open-epic handle (a fake store
 * whose `artifacts` slice this file mutates between ticks), the rename
 * mutation (`useEpicRenameArtifact`), and the canvas store's
 * `renameArtifactInTab` selector.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

interface RenameVariables {
  readonly epicId: string;
  readonly artifactId: string;
  readonly title: string;
}

interface RenameResponse {
  readonly updated: boolean;
}

const ARTIFACT_ID = "artifact-1";
const EPIC_ID = "epic-1";
const VIEW_TAB_ID = "tab-1";
const HOST_ID = "host-1";
const DEFAULT_TITLE = "New spec";

const mocks = await vi.hoisted(async () => {
  const { createStore } = await import("zustand/vanilla");
  const { idleWriteAdmission } =
    await import("@/stores/epics/open-epic/test-support/write-admission-fixture");
  const { EMPTY_ROOMS_PROJECTION } =
    await import("@/stores/epics/open-epic/runtime/epic-runtime-projection");
  const artifactsState: {
    byId: Record<string, ArtifactProjection>;
    allIds: string[];
  } = { byId: {}, allIds: [] };
  const handle = {
    store: createStore(() => ({
      ...idleWriteAdmission,
      artifacts: artifactsState,
      permissionRole: "owner" as const,
      accessLost: false,
      epicDeleted: null,
      artifactRooms: EMPTY_ROOMS_PROJECTION.artifactRooms,
    })),
  };
  return {
    artifactsState,
    handle,
    renameArtifactInTab:
      vi.fn<(tabId: string, artifactId: string, name: string) => void>(),
    mutateAsync:
      vi.fn<(variables: RenameVariables) => Promise<RenameResponse>>(),
  };
});

vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => mocks.handle,
}));

vi.mock("@/hooks/epic/use-epic-node-mutations", () => ({
  useEpicRenameArtifact: () => ({ mutateAsync: mocks.mutateAsync }),
}));

vi.mock("@/stores/epics/canvas/store", () => ({
  useEpicCanvasStore: <T,>(
    selector: (state: {
      readonly renameArtifactInTab: typeof mocks.renameArtifactInTab;
    }) => T,
  ): T => selector({ renameArtifactInTab: mocks.renameArtifactInTab }),
}));

import { useArtifactDocTitleFollow } from "../use-artifact-doc-title-follow";

const noReadinessSubscription = (_listener: () => void) => () => undefined;

const editors: Editor[] = [];

function makeEditor(): Editor {
  const editor = new Editor({ extensions: [StarterKit], content: "" });
  editors.push(editor);
  return editor;
}

function artifactNode(): EpicArtifactRef {
  return {
    id: ARTIFACT_ID,
    instanceId: "inst-1",
    type: "spec",
    name: DEFAULT_TITLE,
    hostId: HOST_ID,
  };
}

/** Replaces the whole `artifacts` slice with one row, `ARTIFACT_ID`. */
function setArtifact(overrides: Partial<ArtifactProjection>): void {
  const artifact: ArtifactProjection = {
    id: ARTIFACT_ID,
    kind: "spec",
    title: DEFAULT_TITLE,
    folderName: "",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: true,
    ...overrides,
  };
  mocks.artifactsState.byId = { [ARTIFACT_ID]: artifact };
  mocks.artifactsState.allIds = [ARTIFACT_ID];
}

function renderTitleFollow(editor: Editor) {
  return renderHook(() =>
    useArtifactDocTitleFollow({
      editor,
      epicId: EPIC_ID,
      node: artifactNode(),
      viewTabId: VIEW_TAB_ID,
      editable: true,
      serverReady: true,
      isServerReady: () => true,
      subscribeReadiness: noReadinessSubscription,
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.mutateAsync.mockReset();
  mocks.mutateAsync.mockResolvedValue({ updated: true });
  mocks.renameArtifactInTab.mockReset();
  mocks.handle.store.setState({
    occupiedWriteFields: {},
    writeSessionEnded: false,
  });
  setArtifact({});
});

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  vi.useRealTimers();
});

describe("useArtifactDocTitleFollow - flushPersist re-validates before sending", () => {
  it("keeps only the live heading while a rename key is occupied, then reevaluates once", () => {
    const editor = makeEditor();
    mocks.handle.store.setState({
      occupiedWriteFields: { "rename:artifact-1": true },
    });
    const { unmount } = renderTitleFollow(editor);

    act(() => {
      editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
      editor.commands.setContent("<h1>Zeta Quill</h1>", { emitUpdate: true });
      editor.commands.setContent("<h1>Zeta Quill Nine</h1>", {
        emitUpdate: true,
      });
      vi.advanceTimersByTime(800);
    });
    expect(mocks.mutateAsync).not.toHaveBeenCalled();

    act(() => {
      mocks.handle.store.setState({ occupiedWriteFields: {} });
    });
    expect(mocks.mutateAsync).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
      title: "Zeta Quill Nine",
    });
    unmount();
  });

  it("rechecks a refused catch-up on a later heading edit", async () => {
    mocks.mutateAsync.mockRejectedValueOnce(new Error("rename failed"));
    const editor = makeEditor();
    mocks.handle.store.setState({
      occupiedWriteFields: { "rename:artifact-1": true },
    });
    const { unmount } = renderTitleFollow(editor);

    act(() => {
      editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
      mocks.handle.store.setState({ occupiedWriteFields: {} });
    });
    await act(async () => Promise.resolve());
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);

    act(() => {
      editor.commands.setContent("<h1>Zeta Quill</h1>", { emitUpdate: true });
    });
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(mocks.mutateAsync).toHaveBeenNthCalledWith(2, {
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
      title: "Zeta Quill",
    });
    unmount();
  });

  it.each(["peer title", "explicit title"])(
    "abandons buffered heading when an observed %s breaks title follow",
    (title) => {
      const editor = makeEditor();
      mocks.handle.store.setState({
        occupiedWriteFields: { "rename:artifact-1": true },
      });
      const { unmount } = renderTitleFollow(editor);
      act(() => {
        editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
        setArtifact({ title });
        mocks.handle.store.setState({ occupiedWriteFields: {} });
      });
      expect(mocks.mutateAsync).not.toHaveBeenCalled();
      unmount();
    },
  );

  it("uses only the currently observed row while a peer update has not arrived", () => {
    const editor = makeEditor();
    mocks.handle.store.setState({
      occupiedWriteFields: { "rename:artifact-1": true },
    });
    const { unmount } = renderTitleFollow(editor);
    act(() => {
      editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
      mocks.handle.store.setState({ occupiedWriteFields: {} });
    });
    expect(mocks.mutateAsync).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
      title: "Zeta",
    });
    unmount();
  });

  it("does not flush a deferred heading on unmount or session teardown", () => {
    const editor = makeEditor();
    mocks.handle.store.setState({
      occupiedWriteFields: { "rename:artifact-1": true },
    });
    const { unmount } = renderTitleFollow(editor);
    act(() => {
      editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
    });
    unmount();
    expect(mocks.mutateAsync).not.toHaveBeenCalled();

    const nextEditor = makeEditor();
    mocks.handle.store.setState({
      occupiedWriteFields: { "rename:artifact-1": true },
      writeSessionEnded: false,
    });
    const next = renderTitleFollow(nextEditor);
    act(() => {
      nextEditor.commands.setContent("<h1>Quill</h1>", { emitUpdate: true });
      mocks.handle.store.setState({
        occupiedWriteFields: {},
        writeSessionEnded: true,
      });
    });
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    next.unmount();
  });

  it("COMPETING RENAME: a sidebar/remote rename landing inside the 800ms window is not clobbered", () => {
    const editor = makeEditor();
    const { unmount } = renderTitleFollow(editor);

    act(() => {
      editor.commands.setContent("<h1>A</h1>", { emitUpdate: true });
    });

    // BEFORE the debounce fires: a sidebar/remote rename lands, breaking the
    // "title follows the doc" link exactly as an explicit rename always does.
    setArtifact({ title: "Explicit sidebar name" });

    act(() => {
      vi.advanceTimersByTime(800);
    });

    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    unmount();
  });

  it("ORDINARY SEQUENTIAL TYPING still persists (anti-vacuity control)", async () => {
    const editor = makeEditor();
    const { unmount } = renderTitleFollow(editor);

    act(() => {
      editor.commands.setContent("<h1>A</h1>", { emitUpdate: true });
    });
    act(() => {
      vi.advanceTimersByTime(800);
    });
    expect(mocks.mutateAsync).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
      title: "A",
    });

    // The first rename settles before the next edit, as a real round trip
    // does, and leaves its local echo - exactly what `renameArtifactInTab`
    // plus the doc's own live rename would leave behind - so the next edit is
    // read against "A", not the create-flow default.
    await act(async () => Promise.resolve());
    setArtifact({ title: "A" });

    act(() => {
      editor.commands.setContent("<h1>B</h1>", { emitUpdate: true });
    });
    act(() => {
      vi.advanceTimersByTime(800);
    });

    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(mocks.mutateAsync).toHaveBeenNthCalledWith(2, {
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
      title: "B",
    });
    unmount();
  });

  it("FAILED RPC DOES NOT BREAK FOLLOWING: a rejected send still lets the next edit persist", async () => {
    mocks.mutateAsync.mockReset();
    mocks.mutateAsync.mockRejectedValueOnce(new Error("rename failed"));
    const editor = makeEditor();
    const { unmount } = renderTitleFollow(editor);

    act(() => {
      editor.commands.setContent("<h1>A</h1>", { emitUpdate: true });
    });
    // Async: the rejection has to settle (a microtask) before the next
    // assertion, and before the second edit's flush decision can be trusted.
    await act(() => vi.advanceTimersByTimeAsync(800));

    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    // No optimistic write - the store never moved off the create-flow
    // default, since the removed guard was the only thing that would have
    // written it and this hook never did that itself.
    expect(mocks.artifactsState.byId[ARTIFACT_ID].title).toBe(DEFAULT_TITLE);

    mocks.mutateAsync.mockResolvedValue({ updated: true });
    act(() => {
      editor.commands.setContent("<h1>B</h1>", { emitUpdate: true });
    });
    await act(() => vi.advanceTimersByTimeAsync(800));

    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(mocks.mutateAsync).toHaveBeenNthCalledWith(2, {
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
      title: "B",
    });
    unmount();
  });
});
