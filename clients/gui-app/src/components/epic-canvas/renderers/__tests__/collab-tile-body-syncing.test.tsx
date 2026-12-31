/**
 * The "Syncing…" strip over a LIVE editor (O4): turning the sync state on and
 * off shows and removes the strip, and the editor is never remounted across
 * either transition.
 *
 * The full `CollabTileBody` is rendered, with everything around the editor
 * mocked away: the strip's own subscription (`useEpicArtifactBodySyncing`,
 * `useLoadDeadline`, the sweep bar) stays REAL and reads a real zustand store
 * through the real `EpicSessionContext`. `EditorContent` is replaced by a
 * marker that counts mounts and unmounts, which is what "never remounted"
 * means for a component tree.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { LINK_DOWN_ESCALATION_MS } from "@/lib/link-down-escalation";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { EMPTY_TREE_SLICE } from "@/stores/epics/open-epic/types";
import { NO_INDEX_WRITES } from "@/stores/epics/artifact-index/index-write-overlay";
import { CollabTileBody } from "../collab-tile-body";

const { editorLife, queryHash } = vi.hoisted(() => ({
  editorLife: { mounts: 0, unmounts: 0 },
  queryHash: "body-syncing-query",
}));
let editor: Editor | null = null;

const ARTIFACT_ID = "artifact-1";
const TEST_ID = "collab-tile";

const roomDoc = new Y.Doc();
const roomFragment = roomDoc.getXmlFragment("body");
const roomAwareness = new Awareness(roomDoc);

vi.mock("@tiptap/react", () => ({
  EditorContent: function EditorContentMarker(): ReactNode {
    useEffect(() => {
      editorLife.mounts += 1;
      return () => {
        editorLife.unmounts += 1;
      };
    }, []);
    return <div data-testid="editor-content" />;
  },
}));

vi.mock("../use-collab-tile-editor", () => ({
  useCollabTileEditor: () => editor,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    // Everything the tile reads besides the strip's own selector.
    useEpicArtifactFragment: () => roomFragment,
    useEpicArtifactBodyAwareness: () => roomAwareness,
    useEpicArtifactBodyAvailability: () => "ready",
    useEpicArtifactBodySubscribeAnswered: () => true,
    useEpicShown: () => true,
    useChildIdsOf: () => [],
    useEpicPermissionRole: () => "owner",
    useOpenEpicId: () => "epic-1",
    useEpicCommentsHaveNoUsableRoom: () => false,
  };
});

vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/editor-core", () => ({
  applyCommentDecorationSnapshot: () => undefined,
  ArtifactLinkPopover: () => null,
  ArtifactToolbar: () => null,
  deriveCollabUser: () => ({ name: "Guest", color: "#000" }),
  updateArtifactToolbarPosition: () => undefined,
}));
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => ({
      data: undefined,
      dataUpdatedAt: 0,
    }),
  };
});
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQueryEntryHash: () => queryHash,
  };
});
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/scroll/use-native-div-scroll-restoration", () => ({
  useNativeDivScrollRestoration: () => ({
    scrollContainerRef: () => undefined,
    onScroll: () => undefined,
  }),
}));
vi.mock("@/lib/comments/comment-editor-registry", () => ({
  registerCommentEditor: () => () => undefined,
}));
vi.mock("@/lib/comments/start-comment-draft", () => ({
  startCommentDraft: () => ({ started: false }),
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock(
  "@/components/epic-canvas/tile-find/artifact-editor-find-adapter",
  () => ({ createArtifactEditorFindAdapter: () => null }),
);
vi.mock("../use-artifact-doc-title-follow", () => ({
  useArtifactDocTitleFollow: () => undefined,
}));
vi.mock("../use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

type StoreState = Pick<
  OpenEpicState,
  | "accessLost"
  | "epicDeleted"
  | "permissionRole"
  | "artifacts"
  | "deletedArtifacts"
  | "artifactRooms"
  | "isArtifactBodyReconnecting"
  | "tree"
  | "indexWrites"
>;

interface TestHandle {
  readonly store: StoreApi<StoreState>;
  readonly epicId: string;
}

function makeHandle(): TestHandle {
  const store = createStore<StoreState>(() => ({
    accessLost: false,
    epicDeleted: null,
    permissionRole: "owner",
    artifacts: { byId: {}, allIds: [] },
    deletedArtifacts: { byId: {}, allIds: [] },
    isArtifactBodyReconnecting: () => false,
    artifactRooms: {
      stateByArtifactId: { [ARTIFACT_ID]: "ready" },
      bodySyncingByArtifactId: {},
    },
    tree: EMPTY_TREE_SLICE,
    indexWrites: NO_INDEX_WRITES,
  }));
  return { store, epicId: "epic-1" };
}

/**
 * The tile reads only `handle.store` here - through the real selectors under
 * test - and the rest of the handle is the worker runtime this suite does not
 * start. The same narrowing the canvas suites use (`{} as OpenEpicStoreHandle`).
 */
function asOpenEpicHandle(handle: TestHandle): OpenEpicStoreHandle {
  return handle as OpenEpicStoreHandle;
}

function setSyncing(handle: TestHandle, on: boolean): void {
  act(() => {
    handle.store.setState({
      artifactRooms: {
        stateByArtifactId: { [ARTIFACT_ID]: "ready" },
        bodySyncingByArtifactId: on ? { [ARTIFACT_ID]: true } : {},
      },
    });
  });
}

const NODE: EpicNodeRef = {
  id: ARTIFACT_ID,
  type: "workspace-file",
  name: "notes.md",
  instanceId: "instance-1",
  hostId: "host-1",
  workspacePath: "/workspace",
  filePath: "notes.md",
};

function mountTile(handle: TestHandle) {
  return render(
    <EpicSessionContext.Provider value={asOpenEpicHandle(handle)}>
      <CollabTileBody
        node={NODE}
        viewTabId="view-1"
        tileId="tile-1"
        isActive
        testId={TEST_ID}
      />
    </EpicSessionContext.Provider>,
  );
}

const STRIP_ID = `${TEST_ID}-body-syncing`;

describe("CollabTileBody syncing strip", () => {
  beforeEach(() => {
    editorLife.mounts = 0;
    editorLife.unmounts = 0;
    editor = new Editor({ extensions: [StarterKit], content: "<p>Notes</p>" });
  });

  afterEach(() => {
    cleanup();
    editor?.destroy();
    editor = null;
    vi.useRealTimers();
  });

  it("shows a non-blocking strip while syncing and removes it when synced, never remounting the editor", () => {
    const handle = makeHandle();
    mountTile(handle);
    const editorBefore = screen.getByTestId("editor-content");
    expect(screen.queryByTestId(STRIP_ID)).toBeNull();
    expect(editorLife).toEqual({ mounts: 1, unmounts: 0 });

    setSyncing(handle, true);
    const strip = screen.getByTestId(STRIP_ID);
    expect(strip.textContent).toContain("Syncing…");
    expect(strip.className).toContain("pointer-events-none");
    // The words are for assistive tech only: the visible signal is the bar,
    // and a visible caption sat under the version-history button.
    expect(screen.getByTestId(`${STRIP_ID}-label`).className).toBe("sr-only");
    expect(screen.getByTestId("editor-content")).toBe(editorBefore);
    expect(editorLife).toEqual({ mounts: 1, unmounts: 0 });

    setSyncing(handle, false);
    expect(screen.queryByTestId(STRIP_ID)).toBeNull();
    expect(screen.getByTestId("editor-content")).toBe(editorBefore);
    expect(editorLife).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("escalates the label to 'Still syncing…' after LINK_DOWN_ESCALATION_MS", () => {
    vi.useFakeTimers();
    const handle = makeHandle();
    mountTile(handle);
    setSyncing(handle, true);
    expect(screen.getByTestId(STRIP_ID).textContent).toContain("Syncing…");
    expect(screen.getByTestId(STRIP_ID).textContent).not.toContain("Still");

    act(() => {
      vi.advanceTimersByTime(LINK_DOWN_ESCALATION_MS);
    });
    expect(screen.getByTestId(STRIP_ID).textContent).toContain(
      "Still syncing…",
    );
    expect(editorLife).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("a body that starts out syncing mounts the strip over the editor at once", () => {
    const handle = makeHandle();
    handle.store.setState({
      artifactRooms: {
        stateByArtifactId: { [ARTIFACT_ID]: "ready" },
        bodySyncingByArtifactId: { [ARTIFACT_ID]: true },
      },
    });
    mountTile(handle);
    expect(screen.getByTestId(STRIP_ID)).toBeTruthy();
    expect(screen.getByTestId("editor-content")).toBeTruthy();
  });
});

describe("CollabTileBody with edits kept on the device", () => {
  const UNSAVED = "Your latest changes aren't saved yet.";
  let waiting = false;
  const listeners = new Set<() => void>();

  function setWaiting(next: boolean): void {
    waiting = next;
    act(() => {
      for (const listener of listeners) listener();
    });
  }

  function pass(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    waiting = false;
    const registry = getOpenEpicRegistry();
    vi.spyOn(registry, "hasWaitingHeldEdits").mockImplementation(
      (epicId, artifactId) =>
        waiting && epicId === "epic-1" && artifactId === ARTIFACT_ID,
    );
    vi.spyOn(registry, "subscribe").mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    editor = new Editor({ extensions: [StarterKit], content: "<p>Notes</p>" });
  });

  afterEach(() => {
    cleanup();
    editor?.destroy();
    editor = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("says after a second that the changes aren't saved, until the edits are back", () => {
    waiting = true;
    mountTile(makeHandle());
    pass(999);
    expect(screen.queryByRole("status")).toBeNull();
    pass(1);
    expect(screen.getByRole("status").textContent).toBe(UNSAVED);

    setWaiting(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing about edits that are back within the second", () => {
    waiting = true;
    mountTile(makeHandle());
    pass(500);
    setWaiting(false);
    pass(60_000);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing when no edits wait", () => {
    mountTile(makeHandle());
    pass(60_000);
    setWaiting(false);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("CollabTileBody record loss through the index lane", () => {
  const sessions: ArtifactIndexSession[] = [];

  const SPEC_NODE: EpicNodeRef = {
    id: ARTIFACT_ID,
    type: "spec",
    name: "Spec",
    instanceId: "instance-2",
    hostId: "host-1",
  };

  function laneSession(lane: FakeEpicIndexLane): ArtifactIndexSession {
    const session = indexSessionOnLane("epic-1", lane);
    sessions.push(session);
    return session;
  }

  function mountSpec(session: ArtifactIndexSession | null, handle: TestHandle) {
    return render(
      <ArtifactIndexSessionContext.Provider value={session}>
        <EpicSessionContext.Provider value={asOpenEpicHandle(handle)}>
          <CollabTileBody
            node={SPEC_NODE}
            viewTabId="view-1"
            tileId="tile-2"
            isActive
            testId={TEST_ID}
          />
        </EpicSessionContext.Provider>
      </ArtifactIndexSessionContext.Provider>,
    );
  }

  beforeEach(() => {
    editor = new Editor({ extensions: [StarterKit], content: "<p>Notes</p>" });
  });

  afterEach(() => {
    cleanup();
    for (const session of sessions.splice(0)) session.dispose();
    editor?.destroy();
    editor = null;
  });

  it("keeps the body editable for a live pin of its kind, and while the pin has no answer", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    const session = laneSession(lane);
    session.acquirePin("warm-up", "row");
    await waitFor(() => expect(lane.sessions).toHaveLength(1));
    lane.session.hold();
    mountSpec(session, makeHandle());
    await waitFor(() =>
      expect(
        lane.session
          .sentOfKind("pin")
          .flatMap((frame) => frame.pins.map((pin) => pin.artifactId)),
      ).toContain(ARTIFACT_ID),
    );
    expect(editor?.isEditable).toBe(true);

    lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
    act(() => lane.session.resume());

    await waitFor(() =>
      expect(readArtifactPin(session, ARTIFACT_ID, "row").state).toBe("live"),
    );
    expect(editor?.isEditable).toBe(true);
  });

  it("makes the body read-only when the pin turns live as another kind", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
    mountSpec(laneSession(lane), makeHandle());
    await waitFor(() =>
      expect(lane.sessions[0]?.sentOfKind("pin")).toHaveLength(1),
    );
    expect(editor?.isEditable).toBe(true);

    act(() => lane.upsert([entryOf(ARTIFACT_ID, { kind: "ticket" })]));

    await waitFor(() => expect(editor?.isEditable).toBe(false));
  });

  it("makes the body read-only when the pin is answered deleted", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf(ARTIFACT_ID, { kind: "spec" })]);
    mountSpec(laneSession(lane), makeHandle());
    await waitFor(() =>
      expect(lane.sessions[0]?.sentOfKind("pin")).toHaveLength(1),
    );
    expect(editor?.isEditable).toBe(true);

    act(() => lane.remove([markerOf(ARTIFACT_ID)]));

    await waitFor(() => expect(editor?.isEditable).toBe(false));
  });
  describe("where the task has no index session", () => {
    const record = (kind: "spec" | "ticket") => ({
      id: ARTIFACT_ID,
      kind,
      title: "Doc",
      folderName: "doc",
      parentId: null,
      artifactRoomId: null,
      createdAt: 0,
      updatedAt: 0,
      status: null,
      createdManually: true,
    });

    it("makes the body read-only when the projection's record has another kind", () => {
      const handle = makeHandle();
      handle.store.setState({
        artifacts: {
          byId: { [ARTIFACT_ID]: record("spec") },
          allIds: [ARTIFACT_ID],
        },
      });
      mountSpec(null, handle);
      expect(editor?.isEditable).toBe(true);

      act(() =>
        handle.store.setState({
          artifacts: {
            byId: { [ARTIFACT_ID]: record("ticket") },
            allIds: [ARTIFACT_ID],
          },
        }),
      );

      expect(editor?.isEditable).toBe(false);
    });

    it("makes the body read-only when the projection tombstones the artifact", () => {
      const handle = makeHandle();
      mountSpec(null, handle);
      expect(editor?.isEditable).toBe(true);

      act(() =>
        handle.store.setState({
          deletedArtifacts: {
            byId: {
              [ARTIFACT_ID]: {
                id: ARTIFACT_ID,
                kind: "spec",
                title: "Doc",
                deletedAt: "2026-12-04T00:00:00.000Z",
                status: null,
              },
            },
            allIds: [ARTIFACT_ID],
          },
        }),
      );

      expect(editor?.isEditable).toBe(false);
    });
  });
});
