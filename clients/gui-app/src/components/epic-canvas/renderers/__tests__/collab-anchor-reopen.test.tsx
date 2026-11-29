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
import { sortThreadsByDocumentOrder } from "@traycer/protocol/comments/comment-thread-ordering";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { CommentThreadCard } from "@/components/comments/comment-thread-card";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import type { AnchorPositionMap } from "@/lib/comments/comment-filter-utils";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import { useCollabTileEditor } from "../use-collab-tile-editor";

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

const EPIC_ID = "epic-anchor-reopen";
const ARTIFACT_ID = "artifact-anchor-reopen";
const USER = deriveCollabUser({
  userName: "Tester",
  email: "tester@example.invalid",
});

interface CollabDocument {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
}

function makeDocument(threadIds: ReadonlyArray<string>): CollabDocument {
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
  const marks = threadIds.map((threadId) => ({
    type: "threadAnchor",
    attrs: { threadId },
  }));
  seeder.commands.setContent({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "seed", marks }],
      },
    ],
  });
  seeder.destroy();
  return { doc, awareness };
}

function anchorMap(): AnchorPositionMap | undefined {
  const mapByKey = useAnchorPositionsStore.getState().mapByKey;
  const key = `${EPIC_ID}::${ARTIFACT_ID}`;
  return Object.hasOwn(mapByKey, key) ? mapByKey[key] : undefined;
}

function missingAnchorThread(): CommentThreadWire {
  return {
    threadId: "thread-missing",
    resolved: false,
    createdAt: 2,
    comments: [],
    data: { createdByUserId: "user-placeholder" },
  };
}

function mountCollabEditor(collaboration: CollabDocument, editable: boolean) {
  return renderHook(() =>
    useCollabTileEditor({
      ...collaboration,
      fragment: collaboration.doc.getXmlFragment("default"),
      editable,
      user: USER,
      onCommentShortcut: null,
      anchorScope: { epicId: EPIC_ID, artifactId: ARTIFACT_ID },
      placeholderText: "Write here",
      titlePlaceholderText: "Untitled",
    }),
  );
}

afterEach(() => {
  cleanup();
  useAnchorPositionsStore.getState().clearForArtifact(EPIC_ID, ARTIFACT_ID);
});

describe("collaboration anchor reports after an editor opens", () => {
  it.each([
    ["editable", true],
    ["read-only", false],
  ] as const)(
    "reports seeded anchors on a %s mount without a transaction",
    async (_mode, editable) => {
      const collaboration = makeDocument(["thread-present"]);
      const mounted = mountCollabEditor(collaboration, editable);

      try {
        await waitFor(() => expect(mounted.result.current).not.toBeNull());
        expect(mounted.result.current?.isEditable).toBe(editable);
        expect(anchorMap()?.positions).toEqual(
          new Map([["thread-present", 1]]),
        );
        // The sidebar resolves an unmatched thread as an orphan, preserving
        // its missing-anchor badge while the seeded anchor map is available.
        expect(
          sortThreadsByDocumentOrder(
            [missingAnchorThread()],
            anchorMap() ?? { positions: new Map() },
          )[0]?.anchorPosition,
        ).toBeNull();
      } finally {
        mounted.unmount();
        collaboration.awareness.destroy();
        collaboration.doc.destroy();
      }
    },
  );

  it("reports changed positions after a later document transaction", async () => {
    const collaboration = makeDocument(["thread-present"]);
    useAnchorPositionsStore.getState().setForArtifact(
      EPIC_ID,
      ARTIFACT_ID,
      { positions: new Map([["thread-present", 1]]) },
    );
    const mounted = mountCollabEditor(collaboration, true);

    try {
      await waitFor(() => expect(mounted.result.current).not.toBeNull());

      act(() => {
        mounted.result.current?.commands.insertContentAt(0, {
          type: "paragraph",
          content: [{ type: "text", text: "before" }],
        });
      });

      expect(anchorMap()?.positions).toEqual(
        new Map([["thread-present", 9]]),
      );
    } finally {
      mounted.unmount();
      collaboration.awareness.destroy();
      collaboration.doc.destroy();
    }
  });

  it("a replacement mount publishes its own anchor map and removes stale entries", async () => {
    const firstDocument = makeDocument(["thread-old"]);
    const firstMount = mountCollabEditor(firstDocument, true);

    try {
      await waitFor(() => expect(firstMount.result.current).not.toBeNull());
      useAnchorPositionsStore.getState().setForArtifact(EPIC_ID, ARTIFACT_ID, {
        positions: new Map([["thread-old", 1]]),
      });
      firstMount.unmount();

      const replacementDocument = makeDocument(["thread-new"]);
      const replacementMount = mountCollabEditor(replacementDocument, false);
      try {
        await waitFor(() => expect(replacementMount.result.current).not.toBeNull());
        expect(anchorMap()?.positions).toEqual(
          new Map([["thread-new", 1]]),
        );
      } finally {
        replacementMount.unmount();
        replacementDocument.awareness.destroy();
        replacementDocument.doc.destroy();
      }
    } finally {
      firstMount.unmount();
      firstDocument.awareness.destroy();
      firstDocument.doc.destroy();
    }
  });

  it("shows the missing-anchor badge on a real unmatched thread card", () => {
    render(
      <CommentThreadCard
        epicId={EPIC_ID}
        hostClient={null}
        artifactType="spec"
        artifactId={ARTIFACT_ID}
        thread={missingAnchorThread()}
        currentUserId={null}
        canModerate={false}
        isExpanded={false}
        hasAnchor={false}
        onExpandedChange={() => undefined}
        onActivateAnchor={() => undefined}
      />,
    );

    expect(screen.getByText("Anchor missing")).toBeTruthy();
  });
});
