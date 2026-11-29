import { Editor } from "@tiptap/core";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { createStore } from "zustand/vanilla";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { CommentThreadCard } from "@/components/comments/comment-thread-card";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { scanThreadAnchorsFromDoc } from "@/lib/comments/comment-filter-utils";
import {
  useAnchorPositionsStore,
  useArtifactAnchorPositions,
} from "@/stores/comments/anchor-positions-store";
import { useCollabTileEditor } from "../use-collab-tile-editor";
import { useRepairCommentHighlights } from "../use-repair-comment-highlights";
import { CollabTileBody } from "../collab-tile-body";

interface BodyStoreState {
  readonly artifactRooms: {
    readonly readOnlyByArtifactId: Readonly<Record<string, boolean>>;
  };
}

const bodyFixture = vi.hoisted(() => ({
  fragment: null as import("yjs").XmlFragment | null,
  awareness: null as import("y-protocols/awareness").Awareness | null,
  threads: null as CommentThreadWire[] | null,
  store: null as import("zustand/vanilla").StoreApi<BodyStoreState> | null,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useChildIdsOf: () => [],
    useEpicArtifactBodyAvailability: () => "ready",
    useEpicArtifactBodyAwareness: () => bodyFixture.awareness,
    useEpicArtifactBodySubscribeAnswered: () => true,
    useEpicArtifactBodySyncing: () => false,
    useEpicArtifactFragment: () => bodyFixture.fragment,
    useEpicCommentsHaveNoUsableRoom: () => false,
    useEpicPermissionRole: () => "owner",
    useEpicSnapshotLoaded: () => true,
    useOpenEpicId: () => EPIC_ID,
  };
});
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({ store: bodyFixture.store, epicId: EPIC_ID }),
}));
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({
    threads: bodyFixture.threads,
    source: "state-lane",
  }),
  useEpicLaneCommentThreads: () => bodyFixture.threads,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", () => ({
  useEpicCommentThreadsForClient: () => ({
    data: undefined,
    dataUpdatedAt: 0,
    isStale: true,
    isPlaceholderData: true,
  }),
}));
vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/components/layout/shell/mobile-drawer-history-gate", () => ({
  MobileDrawerVisibleTilePaintReporter: () => null,
}));
vi.mock("@/components/sync/syncing-sweep-bar", () => ({
  SyncingSweepBar: () => null,
}));
vi.mock("@/editor-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/editor-core")>();
  return {
    ...actual,
    applyCommentDecorationSnapshot: () => undefined,
    ArtifactLinkPopover: () => null,
    ArtifactToolbar: () => null,
    updateArtifactToolbarPosition: () => undefined,
  };
});
vi.mock("@/components/epic-canvas/renderers/artifact-child-index", () => ({
  ArtifactChildIndex: () => null,
}));
vi.mock("@/hooks/host/use-load-deadline", () => ({
  useLoadDeadline: () => false,
}));
vi.mock("@/lib/layout-overrides", () => ({
  useArrangementValue: () => undefined,
  useReadingWidthStyle: () => ({ className: "", maxWidth: "100%" }),
  useRegionShown: () => false,
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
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
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock("../use-artifact-doc-title-follow", () => ({
  useArtifactDocTitleFollow: () => undefined,
}));
vi.mock("../use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock("../artifact-quote/artifact-quote-popover", () => ({
  ArtifactQuotePopover: () => null,
}));
vi.mock("../artifact-quote/use-artifact-quote-surface", () => ({
  useArtifactQuoteSurface: () => ({
    isOpen: false,
    snapshot: null,
    action: null,
    actions: { quoteToChat: () => undefined, quoteToNewChat: () => undefined },
    dismiss: () => undefined,
  }),
}));
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

vi.mock("@/hooks/comments/use-comment-thread-mutations", () => ({
  useDeleteCommentForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useDeleteCommentThreadForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useEditCommentForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useReplyToCommentThreadForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
  useSetCommentThreadResolvedForClient: () => ({
    isPending: false,
    mutateAsync: vi.fn(() => Promise.resolve(undefined)),
  }),
}));

const EPIC_ID = "epic-repair-highlight";
const ARTIFACT_ID = "artifact-repair-highlight";
const USER = deriveCollabUser({
  userName: "Tester",
  email: "tester@example.invalid",
});
const QUOTE = "a saved comment quote with enough length";
const NODE: EpicNodeRef = {
  id: ARTIFACT_ID,
  instanceId: "instance-repair-highlight",
  type: "spec",
  name: "Spec",
  hostId: "host-repair-highlight",
};

interface CollaborationDocument {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
}

function makeDocument(paragraphs: readonly string[]): CollaborationDocument {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const fragment = doc.getXmlFragment("default");
  const seeder = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user: USER,
      onCommentShortcut: null,
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  });
  seeder.commands.setContent({
    type: "doc",
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  });
  seeder.destroy();
  return { doc, awareness };
}

function thread(
  quotedText: string,
  resolved: boolean,
  threadId: string,
): CommentThreadWire {
  return {
    threadId,
    resolved,
    createdAt: 1,
    comments: [],
    data: { createdByUserId: "user-placeholder", quotedText },
  };
}

function mountEditor(
  collaboration: CollaborationDocument,
  editable: boolean,
  threads: readonly CommentThreadWire[] | null,
  repair: boolean,
) {
  return renderHook(() => {
    const editor = useCollabTileEditor({
      ...collaboration,
      fragment: collaboration.doc.getXmlFragment("default"),
      editable,
      user: USER,
      onCommentShortcut: null,
      anchorScope: { epicId: EPIC_ID, artifactId: ARTIFACT_ID },
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    });
    useRepairCommentHighlights({
      editor,
      fragment: collaboration.doc.getXmlFragment("default"),
      threads: repair ? threads : null,
      editable,
    });
    return editor;
  });
}

function StoredThreadCard({ item }: { readonly item: CommentThreadWire }) {
  const anchors = useArtifactAnchorPositions(EPIC_ID, ARTIFACT_ID);
  return (
    <CommentThreadCard
      epicId={EPIC_ID}
      hostClient={null}
      artifactType="spec"
      artifactId={ARTIFACT_ID}
      thread={item}
      currentUserId={null}
      canModerate={false}
      isExpanded={false}
      hasAnchor={anchors.positions.has(item.threadId)}
      onExpandedChange={() => undefined}
      onActivateAnchor={() => undefined}
    />
  );
}

function markedRanges(
  editor: Editor,
  threadId: string,
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  editor.state.doc.descendants((node, position) => {
    if (
      node.isText &&
      node.marks.some(
        (mark) =>
          mark.type.name === "threadAnchor" && mark.attrs.threadId === threadId,
      )
    ) {
      ranges.push([position, position + node.nodeSize]);
    }
  });
  return ranges;
}

afterEach(() => {
  cleanup();
  useAnchorPositionsStore.getState().clearForArtifact(EPIC_ID, ARTIFACT_ID);
});

describe("repairing saved comment highlights", () => {
  it("repairs a unique live quote on editor open and clears the real sidebar badge", async () => {
    const item = thread(QUOTE, false, "thread-repair");
    const collaboration = makeDocument([`before ${QUOTE} after`]);
    bodyFixture.fragment = collaboration.doc.getXmlFragment("default");
    bodyFixture.awareness = collaboration.awareness;
    bodyFixture.threads = [item];
    bodyFixture.store = createStore<BodyStoreState>(() => ({
      artifactRooms: { readOnlyByArtifactId: {} },
    }));
    const card = render(<StoredThreadCard item={item} />);
    let unmountBody: (() => void) | undefined;

    try {
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      const body = render(
        <CollabTileBody
          node={NODE}
          viewTabId="view-repair-highlight"
          tileId="tile-repair-highlight"
          isActive
          testId="collab-repair-highlight"
        />,
      );
      unmountBody = body.unmount;

      await waitFor(() => {
        expect(screen.queryByText("Anchor missing")).toBeNull();
      });
      expect(
        useAnchorPositionsStore
          .getState()
          .mapByKey[`${EPIC_ID}::${ARTIFACT_ID}`]?.positions.get(item.threadId),
      ).toBe(8);
    } finally {
      unmountBody?.();
      card.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
      bodyFixture.fragment = null;
      bodyFixture.awareness = null;
      bodyFixture.threads = null;
      bodyFixture.store = null;
    }
  });

  it.each([
    {
      label: "two overlapping occurrences",
      paragraphs: ["a".repeat(17)],
      quote: "a".repeat(16),
      resolved: false,
      editable: true,
    },
    {
      label: "two separate occurrences",
      paragraphs: [`${QUOTE} between ${QUOTE}`],
      quote: QUOTE,
      resolved: false,
      editable: true,
    },
    {
      label: "a quote shorter than sixteen characters",
      paragraphs: ["short saved quote"],
      quote: "short quote 123",
      resolved: false,
      editable: true,
    },
    {
      label: "a resolved thread",
      paragraphs: [QUOTE],
      quote: QUOTE,
      resolved: true,
      editable: true,
    },
    {
      label: "a read-only editor",
      paragraphs: [QUOTE],
      quote: QUOTE,
      resolved: false,
      editable: false,
    },
    {
      label: "a quote split across paragraphs",
      paragraphs: ["a saved comment", "quote with enough length"],
      quote: "a saved comment quote with enough length",
      resolved: false,
      editable: true,
    },
  ])("does not repair $label", async (scenario) => {
    const item = thread(scenario.quote, scenario.resolved, "thread-repair");
    const collaboration = makeDocument(scenario.paragraphs);
    const mounted = mountEditor(collaboration, scenario.editable, [item], true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");
      expect(
        scanThreadAnchorsFromDoc(editor.state.doc).positions.has(item.threadId),
      ).toBe(false);
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it("converges simultaneous repairs from two Yjs peers to one anchor", async () => {
    const seeded = makeDocument([`before ${QUOTE} after`]);
    const update = Y.encodeStateAsUpdate(seeded.doc);
    const leftDoc = new Y.Doc();
    const rightDoc = new Y.Doc();
    Y.applyUpdate(leftDoc, update);
    Y.applyUpdate(rightDoc, update);
    seeded.awareness.destroy();
    seeded.doc.destroy();
    const left = { doc: leftDoc, awareness: new Awareness(leftDoc) };
    const right = { doc: rightDoc, awareness: new Awareness(rightDoc) };
    const item = thread(QUOTE, false, "thread-repair");
    const leftEditor = mountEditor(left, true, [item], true);
    const rightEditor = mountEditor(right, true, [item], true);

    try {
      await waitFor(() => {
        expect(leftEditor.result.current).not.toBeNull();
        expect(rightEditor.result.current).not.toBeNull();
      });
      const leftInstance = leftEditor.result.current;
      const rightInstance = rightEditor.result.current;
      if (leftInstance === null || rightInstance === null) {
        throw new Error("both collaboration editors must mount");
      }
      await waitFor(() => {
        expect(markedRanges(leftInstance, item.threadId)).toHaveLength(1);
        expect(markedRanges(rightInstance, item.threadId)).toHaveLength(1);
      });

      const leftUpdate = Y.encodeStateAsUpdate(left.doc);
      const rightUpdate = Y.encodeStateAsUpdate(right.doc);
      act(() => {
        Y.applyUpdate(left.doc, rightUpdate);
        Y.applyUpdate(right.doc, leftUpdate);
      });

      await waitFor(() => {
        expect(markedRanges(leftInstance, item.threadId)).toHaveLength(1);
        expect(markedRanges(rightInstance, item.threadId)).toHaveLength(1);
        expect(
          scanThreadAnchorsFromDoc(leftInstance.state.doc).positions.get(
            item.threadId,
          ),
        ).toBe(
          scanThreadAnchorsFromDoc(rightInstance.state.doc).positions.get(
            item.threadId,
          ),
        );
      });
    } finally {
      leftEditor.unmount();
      rightEditor.unmount();
      left.awareness.destroy();
      right.awareness.destroy();
      left.doc.destroy();
      right.doc.destroy();
    }
  });
});
