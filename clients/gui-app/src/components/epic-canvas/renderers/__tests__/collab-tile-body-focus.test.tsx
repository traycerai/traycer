import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createContext, use, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { isTileScrollAnchor } from "@/hooks/scroll/scroll-anchor-types";
import {
  readReadingPosition,
  readingPositionIdentityForTileInstance,
  resetReadingPositionServiceForTests,
} from "@/lib/reading-position";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import {
  useWaitRigHooks,
  WAIT_RIG_BASE_TEXT,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { openAllOnPool } from "@/lib/registries/test-support/epic-session-wait-rig-more";
import { createAppQueryClient } from "@/lib/query-client";
import { CollabTileBody } from "../collab-tile-body";

const { projection } = vi.hoisted(() => ({
  projection: {
    commentsUnavailable: false,
    children: [] as readonly string[],
    viewer: false,
  },
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicCommentsHaveNoUsableRoom: () => projection.commentsUnavailable,
    useChildIdsOf: () => projection.children,
    useEpicPermissionRole: () => (projection.viewer ? "viewer" : "owner"),
  };
});

vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/editor-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/editor-core")>();
  return {
    ...actual,
    applyCommentDecorationSnapshot: () => undefined,
    ArtifactLinkPopover: () => null,
    ArtifactToolbar: () => null,
    deriveCollabUser: () => ({ name: "Guest", color: "#000" }),
    updateArtifactToolbarPosition: () => undefined,
  };
});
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
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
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

vi.mock("@/components/epic-canvas/panels/epic-connection-pill", () => ({
  EpicConnectionPill: () => null,
}));
vi.mock(
  "@/components/epic-canvas/panels/epic-write-commands-entry-point",
  () => ({
    EpicWriteCommandsEntryPoint: () => null,
  }),
);
vi.mock("@/components/epic-canvas/panels/epic-usage-entry-point", () => ({
  EpicUsageEntryPoint: () => null,
}));
vi.mock("@/components/epic-canvas/panels/epic-durability-remedies", () => ({
  EpicDurabilityRemedies: () => null,
}));
vi.mock("@/components/epic-canvas/panels/epic-sweep-action", () => ({
  EpicSweepAction: () => null,
}));
vi.mock("@/providers/resources-stream-mount", () => ({
  EpicResourcesFallbackMount: () => null,
}));
vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: () => null,
}));

const ArtifactContext = createContext("");
vi.mock("@/components/epic-canvas/canvas/tile-canvas", () => ({
  TileCanvas: function TileCanvas(props: { readonly tabId: string }) {
    const artifactId = use(ArtifactContext);
    return (
      <TabHostProvider hostId="host-a">
        <CollabTileBody
          node={{
            id: artifactId,
            instanceId: "test-tile-instance",
            type: "spec",
            name: "Document",
            hostId: "host-a",
          }}
          viewTabId={props.tabId}
          tileId="test-pane"
          isActive
          testId="focus-tile"
        />
      </TabHostProvider>
    );
  },
}));

const noop = (): void => undefined;
const OFFSET = "published".length;

function FocusSurface(props: {
  readonly rig: WaitRig;
  readonly withoutHandle: boolean;
}) {
  const { rig } = props;
  const snapshot = useSyncExternalStore(
    (listener) => rig.controller.subscribe(listener),
    () => rig.controller.readTabSnapshot(rig.epicId, rig.tabId),
  );
  return (
    <EpicSessionContext.Provider
      value={props.withoutHandle ? null : snapshot.handle}
    >
      <EpicSessionPresentationContext.Provider
        value={{
          ...snapshot.presentation,
          retry: noop,
          openOnOriginalHost: noop,
        }}
      >
        <ArtifactContext.Provider value={rig.documents[0].artifactId}>
          <EpicShell epicId={rig.epicId} tabId={rig.tabId} active={false} />
        </ArtifactContext.Provider>
      </EpicSessionPresentationContext.Provider>
      <input aria-label="Chat input" />
      <span data-testid="outside">Outside the canvas</span>
    </EpicSessionContext.Provider>
  );
}

function editorRoot(): HTMLElement {
  const editor = document.querySelector<HTMLElement>("[data-artifact-editor]");
  if (editor === null) throw new Error("Expected the document editor");
  return editor;
}

function placeCaret(): HTMLElement {
  const editor = editorRoot();
  const text = editor.querySelector("p")?.firstChild;
  if (text === null || text === undefined)
    throw new Error("Expected document text");
  act(() => {
    editor.focus();
    window.getSelection()?.setBaseAndExtent(text, OFFSET, text, OFFSET);
  });
  return editor;
}

function expectCaret(): void {
  const editor = editorRoot();
  expect(document.activeElement === editor, "the document has focus").toBe(
    true,
  );
  const selection = window.getSelection();
  expect(selection?.isCollapsed).toBe(true);
  expect(selection?.anchorNode).toBe(editor.querySelector("p")?.firstChild);
  expect(selection?.anchorOffset).toBe(OFFSET);
}

async function mountTile(name: string) {
  const rig = await openAllOnPool(name, 1);
  const queryClient = createAppQueryClient();
  const view = (withoutHandle: boolean) => (
    <QueryClientProvider client={queryClient}>
      <FocusSurface rig={rig} withoutHandle={withoutHandle} />
    </QueryClientProvider>
  );
  const mounted = render(view(false));
  await waitFor(() =>
    expect(editorRoot().textContent).toBe(WAIT_RIG_BASE_TEXT),
  );
  return {
    rig,
    update: (withoutHandle: boolean) => mounted.rerender(view(withoutHandle)),
  };
}

describe("focus in a collaborative document tile", () => {
  useWaitRigHooks();

  beforeEach(() => {
    resetReadingPositionServiceForTests();
    projection.commentsUnavailable = false;
    projection.children = [];
    projection.viewer = false;
  });

  it.each(["comment anchors", "the placeholder"])(
    "keeps the caret when %s rebuild the editor on the same document",
    async (change) => {
      const { update } = await mountTile("focus-rebuild");
      const oldEditor = placeCaret();
      if (change === "comment anchors") projection.commentsUnavailable = true;
      else projection.children = ["child"];
      update(false);
      expect(editorRoot()).not.toBe(oldEditor);
      expectCaret();
    },
  );

  it("gives the caret back after a read-only editor is replaced on the same document", async () => {
    const { update } = await mountTile("focus-permission");
    const oldEditor = placeCaret();
    projection.viewer = true;
    update(false);
    const readOnlyEditor = editorRoot();
    expect(readOnlyEditor).not.toBe(oldEditor);
    expect(readOnlyEditor.getAttribute("contenteditable")).toBe("false");
    expect(document.activeElement).not.toBe(readOnlyEditor);

    projection.viewer = false;
    update(false);
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
    expectCaret();
  });

  it.each(["no interaction", "a click elsewhere", "focus elsewhere"])(
    "handles %s during the writer seal",
    async (interaction) => {
      const { rig } = await mountTile("focus-seal");
      const editor = placeCaret();
      const seal = rig.poolHandle.sealBodyWriter;
      if (seal === undefined) throw new Error("Expected a body writer seal");
      const release = seal(rig.documents[0].artifactId);
      expect(editor.getAttribute("contenteditable")).toBe("false");
      // jsdom keeps DOM focus when contenteditable is removed.
      act(() => editor.blur());
      if (interaction === "a click elsewhere") {
        fireEvent.pointerDown(screen.getByTestId("outside"));
      }
      if (interaction === "focus elsewhere") {
        const input = screen.getByRole("textbox", { name: "Chat input" });
        act(() => {
          input.focus();
          input.blur();
        });
      }
      act(release);
      expect(editor.getAttribute("contenteditable")).toBe("true");
      if (interaction === "no interaction") expectCaret();
      else expect(document.activeElement).toBe(document.body);
    },
  );

  it.each([
    { input: "no scroll input", scrollTop: 160 },
    { input: "wheel input", scrollTop: 0 },
    { input: "wheel input during layout", scrollTop: 0 },
  ])("keeps the caret through the canvas fallback with $input", async (row) => {
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockReturnValue(320);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000);
    const { update } = await mountTile("focus-fallback");
    const oldEditor = placeCaret();
    const scroller = screen.getByTestId("focus-tile");
    scroller.scrollTop = 160;
    fireEvent.scroll(scroller);
    const identity =
      readingPositionIdentityForTileInstance("test-tile-instance");
    expect(
      readReadingPosition(identity, "native", isTileScrollAnchor),
    ).toMatchObject({
      scrollTop: 160,
    });
    update(true);
    expect(oldEditor.isConnected).toBe(false);
    if (row.input === "wheel input")
      fireEvent.wheel(screen.getByTestId("outside"));
    if (row.input === "wheel input during layout") {
      vi.useFakeTimers({
        toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
      });
      height.mockReturnValue(0);
    }

    update(false);
    await waitFor(() => expect(editorRoot()).not.toBe(oldEditor));
    expectCaret();
    if (row.input === "wheel input during layout") {
      fireEvent.wheel(screen.getByTestId("outside"));
      height.mockReturnValue(320);
      act(() => vi.advanceTimersToNextFrame());
    }
    expect(screen.getByTestId("focus-tile").scrollTop).toBe(row.scrollTop);
  });

  it("gives the next key to the recovered document after the canvas was inert", async () => {
    const { rig } = await mountTile("focus-inert");
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, rig.documents[0].artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe("host-a"));
    const editor = placeCaret();
    act(() => rig.computerGoesAway());
    await waitFor(() => expect(rig.presentation().kind).toBe("establishing"));
    expect(editor.closest("[inert]")).not.toBeNull();
    // jsdom does not implement inert focus loss.
    act(() => editor.blur());
    await rig.poolServesAgain(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(editorRoot().closest("[inert]")).toBeNull();
    expectCaret();
    await userEvent.keyboard("X");
    expect(editorRoot().textContent).toBe("publishedX words");
  });
});
