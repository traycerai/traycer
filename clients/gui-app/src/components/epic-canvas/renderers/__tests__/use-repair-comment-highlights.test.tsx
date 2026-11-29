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
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { CommentThreadCard } from "@/components/comments/comment-thread-card";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { scanThreadAnchorsFromDoc } from "@/lib/comments/comment-filter-utils";
import {
  useAnchorPositionsStore,
  useArtifactAnchorPositions,
} from "@/stores/comments/anchor-positions-store";
import { useCollabTileEditor } from "../use-collab-tile-editor";
import { useRepairCommentHighlights } from "../use-repair-comment-highlights";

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
    const mounted = mountEditor(collaboration, true, [item], false);
    let unmountRepair: (() => void) | undefined;
    const card = render(<StoredThreadCard item={item} />);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());
      expect(screen.getByText("Anchor missing")).toBeTruthy();
      const editor = mounted.result.current;
      if (editor === null)
        throw new Error("collaboration editor did not mount");

      const repair = renderHook(() =>
        useRepairCommentHighlights({
          editor,
          fragment: collaboration.doc.getXmlFragment("default"),
          threads: [item],
          editable: true,
        }),
      );
      unmountRepair = repair.unmount;

      await waitFor(() => {
        expect(
          useAnchorPositionsStore
            .getState()
            .mapByKey[`${EPIC_ID}::${ARTIFACT_ID}`]?.positions.has(
              item.threadId,
            ),
        ).toBe(true);
        expect(screen.queryByText("Anchor missing")).toBeNull();
      });
      expect(markedRanges(editor, item.threadId)).toEqual([
        [8, 8 + QUOTE.length],
      ]);
    } finally {
      unmountRepair?.();
      card.unmount();
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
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
