/**
 * An artifact with an empty body and children, open across a hold of the
 * task's index: the placeholder the tile hands the editor stays empty. The
 * real tile body over the real session provider, with everything around the
 * editor mocked away as in the has-children suite.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { CollabTileBody } from "../collab-tile-body";

const { editorCalls, queryHash } = vi.hoisted(() => ({
  editorCalls: [] as { readonly placeholderText: string }[],
  queryHash: "body-empty-parent-query",
}));
let editor: Editor | null = null;

const EPIC_ID = "epic-held-empty-parent";
const TAB_ID = "tab-held-empty-parent";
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
    useOpenEpicId: () => "epic-held-empty-parent",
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

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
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

let rig: IndexLaneRig;

const NODE: EpicNodeRef = {
  id: PARENT,
  type: "spec",
  name: "Spec",
  instanceId: "instance-1",
  hostId: "host-1",
};

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

const placeholder = (): string | undefined =>
  editorCalls.at(-1)?.placeholderText;

beforeEach(() => {
  editorCalls.length = 0;
  editor = new Editor({ extensions: [StarterKit], content: "<p></p>" });
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  rig.lane.upsert([
    entryOf(PARENT, { kind: "spec" }),
    entryOf("child", { kind: "spec", parentId: PARENT }),
  ]);
});

afterEach(() => {
  cleanup();
  editor?.destroy();
  editor = null;
  disposeIndexLaneRig();
});

describe("an empty parent artifact's placeholder across a hold of the task's index", () => {
  it("stays empty through the hold and after it", async () => {
    render(
      <WhenTaskOpen>
        <CollabTileBody
          node={NODE}
          viewTabId={TAB_ID}
          tileId="tile-1"
          isActive
          testId="collab-tile"
        />
      </WhenTaskOpen>,
      { wrapper: rig.Wrapper },
    );
    await waitFor(() => expect(placeholder()).toBe(""));

    act(() => rig.lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();

    expect(placeholder()).toBe("");

    act(() => rig.lane.setIndexConfirmed(true));

    expect(placeholder()).toBe("");
  });
});
