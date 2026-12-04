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
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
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

import { useArtifactDocTitleFollow } from "@/components/epic-canvas/renderers/use-artifact-doc-title-follow";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

const noReadinessSubscription = (_listener: () => void) => () => undefined;

const editors: Editor[] = [];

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

it.each(["remote", "handoff"] as const)(
  "persists the current heading when a title update was already queued: %s",
  async (mode) => {
    vi.useRealTimers();
    function heading(value: string) {
      const block = new Y.XmlElement("heading");
      block.setAttribute("level", 1 as never);
      block.insert(0, [new Y.XmlText(value)]);
      return block;
    }
    function body(value: string) {
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment("default");
      fragment.insert(0, [heading(value)]);
      return { doc, fragment, awareness: new Awareness(doc) };
    }
    const first = body("Alpha");
    const next = body("Bravo");
    const peer = new Y.Doc();
    const registration: { current: EditorHandoff | null } = { current: null };
    const user = { name: "Synthetic", color: "#112233" };
    const editorHook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        user,
        editable: true,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
        registerHandoff: (handoff) => {
          registration.current = handoff;
          return () => {
            registration.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(editorHook.result.current).not.toBeNull());
    const editor = editorHook.result.current;
    if (editor === null || registration.current === null)
      throw new Error("Missing handoff");
    const handoff = registration.current;
    const title = renderTitleFollow(editor);
    vi.useFakeTimers();
    try {
      act(() => editor.view.dispatch(editor.state.tr.insertText("!", 6)));
      expect(editor.state.doc.firstChild?.textContent).toBe("Alpha!");
      if (mode === "remote") {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        peer.transact(() => {
          const fragment = peer.getXmlFragment("default");
          fragment.delete(0, 1);
          fragment.insert(0, [heading("Bravo")]);
        });
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      } else {
        const prepared = handoff.prepareInstall(next);
        if (prepared === null) throw new Error("Missing proposal");
        act(() => prepared.install());
      }
      expect(editor.state.doc.firstChild?.textContent).toBe("Bravo");
      await act(() => vi.advanceTimersByTimeAsync(800));
      expect(mocks.mutateAsync).toHaveBeenCalledExactlyOnceWith({
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        title: "Bravo",
      });
    } finally {
      title.unmount();
      editorHook.unmount();
      first.doc.destroy();
      next.doc.destroy();
      peer.destroy();
    }
  },
);
