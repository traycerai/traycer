/**
 * Whether the tile body's artifact has children decides its empty-body
 * placeholder: none while it has any. Read from the pinned row's child count
 * on a task read through the index lane, with the moves in flight from this
 * device that no answer shows yet; from the projection otherwise.
 *
 * The full `CollabTileBody` is rendered over a real open-epic store and the
 * real lane seam, with everything around the editor mocked away as in the
 * syncing suite. The placeholder is what the tile hands the editor, so the
 * mocked editor hook records it on every render.
 */
import "@vitest/web-worker";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { EPIC_NODE_PLACEHOLDER_TEXT } from "@/lib/artifacts/node-display";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { drawnIndexArtifact } from "@/stores/epics/artifact-index/index-write-overlay";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  openLaneSeam,
  type LaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { CollabTileBody } from "../collab-tile-body";

const { editorCalls, queryHash } = vi.hoisted(() => ({
  editorCalls: [] as { readonly placeholderText: string }[],
  queryHash: "body-has-children-query",
}));
let editor: Editor | null = null;

const PARENT = "parent";
const roomDoc = new Y.Doc();
const roomFragment = roomDoc.getXmlFragment("body");
const roomAwareness = new Awareness(roomDoc);

vi.mock("@tiptap/react", () => ({
  EditorContent: function EditorContentMarker(): ReactNode {
    return <div data-testid="editor-content" />;
  },
}));

vi.mock("../use-collab-tile-editor", () => ({
  useCollabTileEditor: (args: { readonly placeholderText: string }) => {
    editorCalls.push(args);
    return editor;
  },
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicArtifactFragment: () => roomFragment,
    useEpicArtifactBodyAwareness: () => roomAwareness,
    useEpicArtifactBodyAvailability: () => "ready",
    useEpicArtifactBodySubscribeAnswered: () => true,
    useEpicSnapshotLoaded: () => true,
    useEpicPermissionRole: () => "owner",
    useOpenEpicId: () => "epic-lane-writes",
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

const seams: LaneSeam[] = [];

beforeEach(() => {
  editorCalls.length = 0;
  editor = new Editor({ extensions: [StarterKit], content: "<p></p>" });
});

afterEach(() => {
  cleanup();
  for (const seam of seams.splice(0)) seam.dispose();
  editor?.destroy();
  editor = null;
});

const NODE: EpicNodeRef = {
  id: PARENT,
  type: "spec",
  name: "Spec",
  instanceId: "instance-1",
  hostId: "host-1",
};

const EMPTY_BODY_TEXT = EPIC_NODE_PLACEHOLDER_TEXT.spec;

/** A task whose lane lists `PARENT` with `children` live children, and a loose `moved` artifact. */
async function openTask(children: number): Promise<LaneSeam> {
  const entries: FakeIndexEntry[] = [
    entryOf(PARENT, { kind: "spec" }),
    entryOf("moved", { kind: "spec" }),
    ...Array.from({ length: children }, (_, index) =>
      entryOf(`child-${String(index)}`, { kind: "spec", parentId: PARENT }),
    ),
  ];
  const seam = await openLaneSeam(entries);
  seams.push(seam);
  seam.records.pin("moved");
  return seam;
}

function mountTile(seam: LaneSeam, onLane: boolean) {
  return render(
    <ArtifactIndexSessionContext.Provider
      value={onLane ? seam.records.session : null}
    >
      <EpicSessionContext.Provider value={seam.handle}>
        <CollabTileBody
          node={NODE}
          viewTabId="view-1"
          tileId="tile-1"
          isActive
          testId="collab-tile"
        />
      </EpicSessionContext.Provider>
    </ArtifactIndexSessionContext.Provider>,
  );
}

const placeholder = (): string | undefined =>
  editorCalls.at(-1)?.placeholderText;

/** The row of `PARENT` has been answered on the lane, so the tile's pin is live. */
async function pinLive(seam: LaneSeam): Promise<void> {
  await waitFor(() => {
    // The session reads the lane in the tasks it schedules.
    act(() => seam.records.settle());
    expect(readArtifactPin(seam.records.session, PARENT, "row").state).toBe(
      "live",
    );
  });
  await act(async () => {
    await seam.worker.settle();
  });
}

/** The projection lists `child` under `PARENT`, as a task read the old way would. */
function projectChild(seam: LaneSeam, child: string): void {
  const tree = seam.handle.store.getState().tree;
  act(() => {
    seam.handle.store.setState({
      tree: {
        ...tree,
        childrenByParent: { ...tree.childrenByParent, [PARENT]: [child] },
      },
    });
  });
}

describe("the tile body's empty-body placeholder on a task read through the index lane", () => {
  it("is empty for a live pin whose row has children", async () => {
    const seam = await openTask(2);
    mountTile(seam, true);

    await pinLive(seam);

    expect(placeholder()).toBe("");
  });

  it("shows for a live pin whose row has no children", async () => {
    const seam = await openTask(0);
    mountTile(seam, true);

    await pinLive(seam);

    expect(placeholder()).toBe(EMPTY_BODY_TEXT);
  });

  it("is empty once a move into the artifact is in flight from this device, before any answer shows it", async () => {
    const seam = await openTask(0);
    mountTile(seam, true);
    await pinLive(seam);
    expect(placeholder()).toBe(EMPTY_BODY_TEXT);

    // No answer carries the move, so only the overlay can show it.
    seam.holdEvidence();
    try {
      await act(async () => {
        await seam.handle.store.getState().enqueueWriteCommand({
          kind: "reparent-artifact",
          artifactId: "moved",
          parentId: PARENT,
        });
      });

      await waitFor(() =>
        expect(
          seam.handle.store.getState().indexWrites.childDeltas.get(PARENT),
        ).toBe(1),
      );
      await waitFor(() => expect(placeholder()).toBe(""));
      const pin = readArtifactPin(seam.records.session, PARENT, "row");
      expect(pin.state === "live" && pin.row.childCount).toBe(0);
    } finally {
      seam.releaseEvidence();
    }
  });

  it("does not read the projection: it shows for a row with no children while the projection lists one", async () => {
    const seam = await openTask(0);
    projectChild(seam, "projected-child");
    mountTile(seam, true);

    await pinLive(seam);

    expect(placeholder()).toBe(EMPTY_BODY_TEXT);
  });
});

describe("the tile body's empty-body placeholder when an artifact moves out of a folder on the lane", () => {
  it("stays empty while a move out of the folder is in flight, the pinned row still counting the folder once", async () => {
    const seam = await openLaneSeam([
      entryOf(PARENT, { kind: "spec" }),
      entryOf("a", {
        kind: "spec",
        parentId: PARENT,
        relativePath: "docs/a.md",
      }),
      entryOf("b", {
        kind: "spec",
        parentId: PARENT,
        relativePath: "docs/b.md",
      }),
      entryOf("elsewhere", { kind: "spec" }),
    ]);
    seams.push(seam);
    seam.records.pin("a");
    seam.records.pin("elsewhere");
    mountTile(seam, true);
    await pinLive(seam);
    const before = readArtifactPin(seam.records.session, PARENT, "row");
    expect(before.state === "live" && before.row.childCount).toBe(1);
    expect(placeholder()).toBe("");

    // No answer carries the move, so only the overlay shows it.
    seam.holdEvidence();
    try {
      await act(async () => {
        await seam.handle.store.getState().enqueueWriteCommand({
          kind: "reparent-artifact",
          artifactId: "a",
          parentId: "elsewhere",
        });
      });

      await act(async () => {
        await seam.worker.settle();
      });
      const moved = readArtifactPin(seam.records.session, "a", "row");
      const writes = seam.handle.store.getState().indexWrites;
      expect(
        moved.state === "live" &&
          drawnIndexArtifact(moved.row.artifact, writes).parentId,
      ).toBe("elsewhere");
      expect(writes.childDeltas.has(PARENT)).toBe(false);
      expect(placeholder()).toBe("");
      const after = readArtifactPin(seam.records.session, PARENT, "row");
      expect(after.state === "live" && after.row.childCount).toBe(1);
    } finally {
      seam.releaseEvidence();
    }
  });
});

describe("the tile body's empty-body placeholder off the lane", () => {
  it("is empty when the projection lists children", async () => {
    const seam = await openTask(0);
    projectChild(seam, "projected-child");

    mountTile(seam, false);

    expect(placeholder()).toBe("");
  });

  it("shows when the projection lists none", async () => {
    const seam = await openTask(0);

    mountTile(seam, false);

    expect(placeholder()).toBe(EMPTY_BODY_TEXT);
  });
});

describe("the tile body's scroll area", () => {
  it("is marked as the area the child index reads its window from", async () => {
    const seam = await openTask(0);

    const view = mountTile(seam, true);

    const area = view.getByTestId("collab-tile");
    expect(area.hasAttribute("data-artifact-body-scroll")).toBe(true);
  });
});
