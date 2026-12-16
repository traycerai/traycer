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
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

vi.mock("@/components/epic-canvas/panels/epic-usage-entry-point", () => ({
  EpicUsageRequestDialog: () => null,
}));
vi.mock("@/providers/resources-stream-mount", () => ({
  EpicResourcesFallbackMount: () => null,
}));
vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: () => null,
}));

const ArtifactContext = createContext("");
vi.mock(
  "@/components/epic-canvas/canvas/tile-canvas",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/canvas/tile-canvas")
    >()),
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
  }),
);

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
    "keeps the caret when %s change on the same document",
    async (change) => {
      const { update } = await mountTile("focus-rebuild");
      const oldEditor = placeCaret();
      if (change === "comment anchors") projection.commentsUnavailable = true;
      else projection.children = ["child"];
      update(false);
      expect(editorRoot()).toBe(oldEditor);
      expectCaret();
    },
  );

  it("keeps the editor and caret through a read-only flip", async () => {
    const { rig, update } = await mountTile("focus-permission");
    const oldEditor = placeCaret();
    projection.viewer = true;
    act(() => {
      rig.poolHandle.store.setState({
        displayedWriterByArtifactId: { [rig.documents[0].artifactId]: "lost" },
      });
    });
    update(false);
    const readOnlyEditor = editorRoot();
    expect(readOnlyEditor).toBe(oldEditor);
    expect(readOnlyEditor.getAttribute("contenteditable")).toBe("false");
    expect(document.activeElement).toBe(readOnlyEditor);

    projection.viewer = false;
    act(() => {
      rig.poolHandle.store.setState({
        displayedWriterByArtifactId: {
          [rig.documents[0].artifactId]: "writable",
        },
      });
    });
    update(false);
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
    expectCaret();
  });

  describe("reading position across a canvas fallback", () => {
    const SAVED_SCROLL_TOP = 160;
    const NEW_SCROLL_TOP = 40;

    function readSavedScrollTop(): number | undefined {
      const anchor = readReadingPosition(
        readingPositionIdentityForTileInstance("test-tile-instance"),
        "native",
        isTileScrollAnchor,
      );
      return anchor?.kind === "native" ? anchor.scrollTop : undefined;
    }

    function chatInput(): HTMLInputElement {
      return screen.getByLabelText<HTMLInputElement>("Chat input");
    }

    async function mountScrolled(focus: "document" | "chat") {
      const clientHeight = vi
        .spyOn(Element.prototype, "clientHeight", "get")
        .mockReturnValue(320);
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000);
      const mounted = await mountTile("focus-fallback");
      if (focus === "document") placeCaret();
      else act(() => chatInput().focus());
      const scroller = screen.getByTestId("focus-tile");
      scroller.scrollTop = SAVED_SCROLL_TOP;
      fireEvent.scroll(scroller);
      expect(readSavedScrollTop()).toBe(SAVED_SCROLL_TOP);
      return {
        fallBack() {
          const away = editorRoot();
          mounted.update(true);
          expect(away.isConnected).toBe(false);
        },
        async resume() {
          mounted.update(false);
          await waitFor(() =>
            expect(editorRoot().textContent).toBe(WAIT_RIG_BASE_TEXT),
          );
          return screen.getByTestId("focus-tile");
        },
        collapseLayout: () => clientHeight.mockReturnValue(0),
        layOut: () => clientHeight.mockReturnValue(320),
      };
    }

    // The replacement is built while the tile has no height, so its restore
    // waits for a frame.
    async function resumeBeforeLayout(focus: "document" | "chat") {
      const tile = await mountScrolled(focus);
      vi.useFakeTimers({
        toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
      });
      tile.fallBack();
      tile.collapseLayout();
      const replacement = await tile.resume();
      expect(replacement.scrollTop).toBe(0);
      return { tile, replacement };
    }

    function runFrame(): void {
      act(() => {
        vi.advanceTimersToNextFrame();
      });
    }

    // jsdom does not move the scroll box on a wheel event.
    function scrollTo(replacement: HTMLElement, wheel: boolean): void {
      if (wheel) fireEvent.wheel(replacement, { deltaY: NEW_SCROLL_TOP });
      replacement.scrollTop = NEW_SCROLL_TOP;
      fireEvent.scroll(replacement);
      expect(readSavedScrollTop()).toBe(NEW_SCROLL_TOP);
    }

    it("restores the position and keeps the caret with no input", async () => {
      const tile = await mountScrolled("document");
      tile.fallBack();
      const replacement = await tile.resume();
      expectCaret();
      expect(replacement.scrollTop).toBe(SAVED_SCROLL_TOP);
    });

    it("waits for layout, then restores the position and keeps the caret", async () => {
      const { tile, replacement } = await resumeBeforeLayout("document");
      expectCaret();
      tile.layOut();
      runFrame();
      expect(replacement.scrollTop).toBe(SAVED_SCROLL_TOP);
      expectCaret();
    });

    it.each([
      { input: "a wheel and a scroll", wheel: true },
      { input: "a scroll alone", wheel: false },
    ])(
      "keeps the caret and the replacement's new position after $input before the retry",
      async ({ wheel }) => {
        const { tile, replacement } = await resumeBeforeLayout("document");
        tile.layOut();
        scrollTo(replacement, wheel);
        runFrame();
        expect(replacement.scrollTop).toBe(NEW_SCROLL_TOP);
        expectCaret();
      },
    );

    it("keeps the replacement's new position without moving focus off the chat input", async () => {
      const { tile, replacement } = await resumeBeforeLayout("chat");
      expect(document.activeElement).toBe(chatInput());
      tile.layOut();
      scrollTo(replacement, true);
      runFrame();
      expect(replacement.scrollTop).toBe(NEW_SCROLL_TOP);
      expect(document.activeElement).toBe(chatInput());
    });

    it("restores the saved position after a pointer press elsewhere while the tile is away", async () => {
      const tile = await mountScrolled("document");
      tile.fallBack();
      fireEvent.pointerDown(screen.getByTestId("outside"));
      const replacement = await tile.resume();
      expect(replacement.scrollTop).toBe(SAVED_SCROLL_TOP);
    });

    it("restores the position and keeps focus in chat after typing a space during fallback", async () => {
      const tile = await mountScrolled("document");
      tile.fallBack();
      act(() => chatInput().focus());
      await userEvent.keyboard(" ");
      expect(chatInput().value).toBe(" ");
      const replacement = await tile.resume();
      expect(document.activeElement).toBe(chatInput());
      expect(replacement.scrollTop).toBe(SAVED_SCROLL_TOP);
    });

    it("reopens at the new position when the canvas drops again before the retry", async () => {
      const { tile, replacement } = await resumeBeforeLayout("document");
      tile.layOut();
      scrollTo(replacement, true);
      tile.fallBack();
      const resumed = await tile.resume();
      runFrame();
      expect(resumed.scrollTop).toBe(NEW_SCROLL_TOP);
    });
  });

  it("keeps the displayed document focused and editable while the server changes", async () => {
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
    expect(editor.isConnected).toBe(true);
    expect(editor.closest("[inert]")).toBeNull();
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(document.activeElement).toBe(editor);
    await userEvent.keyboard("X");
    expect(editorRoot().textContent).toBe("publishedX words");

    await rig.poolServesAgain(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(editorRoot().closest("[inert]")).toBeNull();
  });
});
