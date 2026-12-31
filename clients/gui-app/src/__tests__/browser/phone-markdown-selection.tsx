import { useEffect, useMemo, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { FloatingDraftPopover } from "@/components/comments";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import { useCollabTileEditor } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { useDragToDismissKeyboard } from "@/components/layout/shell/use-drag-to-dismiss-keyboard";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { applyCommentDecorationSnapshot, ArtifactToolbar } from "@/editor-core";
import { startCommentDraft } from "@/lib/comments/start-comment-draft";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { answerClaimedSystemBack } from "@/lib/system-back-claims";
import {
  useCommentThreadsStore,
  useDraftRange,
} from "@/stores/comments/comment-threads-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { createPageQueryClient } from "./page-query-client";
import { PhoneNavigationDrawer } from "./phone-navigation-drawer";
import "@/index.css";
import "@/editor-core/styles/editor.css";
import "../../../../mobile/src/web/index.native.css";

/**
 * A SELECTION IN A MARKDOWN ARTIFACT ON THE PHONE: the real editor, its
 * selection bar and the new-comment box, over the dock the phone's tile gives
 * them. `browser-tests/` selects words with real input; the probe stands in
 * for the keyboard of an iPhone, which lies over the page, and for Back.
 */
const EPIC_ID = "phone-markdown-epic";
const ARTIFACT_ID = "phone-markdown-artifact";
const TILE_ID = "phone-markdown-tile";
const CELLS = Array.from({ length: 8 }, (_unused, index) => index + 1);
const DOCUMENT_HTML = [
  "<h1>Review of the rollout</h1>",
  ...Array.from(
    { length: 14 },
    (_unused, index) =>
      `<p>Paragraph ${String(index + 1)} says what was found, in a sentence long enough that a phone has to wrap it onto a second line.</p>`,
  ),
  `<table><tbody><tr>${CELLS.map((cell) => `<th><p>Column ${String(cell)}</p></th>`).join("")}</tr><tr>${CELLS.map((cell) => `<td><p>A longer value ${String(cell)}</p></td>`).join("")}</tr></tbody></table>`,
  "<p>The last paragraph of the review.</p>",
].join("");

setMobileApp(true);
setMobileAppPlatform("ios");
setPhoneLayoutOnly(true);
const session = openStoreForTest({
  epicId: EPIC_ID,
  userId: "user-1",
  factories: silentLaneFactories(),
  writeCommand: null,
});

declare global {
  interface Window {
    __phoneMarkdownProbe?: {
      readonly keyboard: (heightPx: number) => void;
      readonly back: () => boolean;
    };
  }
}
window.__phoneMarkdownProbe = {
  keyboard: (heightPx) => {
    document.documentElement.style.setProperty(
      "--keyboard-inset",
      `${String(heightPx)}px`,
    );
    setNativeKeyboardSnapshot(
      { open: heightPx > 0, transitioning: false },
      heightPx,
    );
  },
  back: answerClaimedSystemBack,
};

export function PhoneMarkdownSelectionFixture(): ReactElement {
  // As the app's shell does: a tap outside the text closes the keyboard.
  useDragToDismissKeyboard();
  const doc = useMemo(() => new Y.Doc(), []);
  const fragment = useMemo(() => doc.getXmlFragment("default"), [doc]);
  const awareness = useMemo(() => new Awareness(doc), [doc]);
  const user = useMemo(() => ({ name: "You", color: "#4488cc" }), []);
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const draft = useDraftRange(EPIC_ID);
  const setDraft = useCommentThreadsStore((state) => state.setDraft);
  const editor = useCollabTileEditor({
    doc,
    fragment,
    awareness,
    editable: true,
    user,
    onCommentShortcut: null,
    anchorScope: null,
    placeholderText: "Write something",
    titlePlaceholderText: "Title",
  });
  useEffect(() => {
    if (editor === null || editor.state.doc.textContent.length > 0) return;
    editor.commands.setContent(DOCUMENT_HTML);
  }, [editor]);
  useEffect(() => {
    if (editor === null) return;
    applyCommentDecorationSnapshot(editor, {
      activeThreadId: null,
      hoverThreadId: null,
      flashThreadId: null,
      resolvedThreadIds: new Set(),
      liveThreadIds: null,
      draftRange: draft,
    });
  }, [editor, draft]);
  return (
    <TileDockContext value={dock}>
      <div className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground">
        <div
          ref={setScroller}
          data-testid="phone-markdown-scroller"
          data-artifact-body-scroll=""
          className="min-h-0 flex-1 overflow-y-auto px-6 py-8 [&_.tableWrapper]:my-3 [&_.tableWrapper]:overflow-x-auto [&_.tableWrapper>table]:my-0"
        >
          {editor === null ? null : <EditorContent editor={editor} />}
        </div>
        <div
          ref={setDock}
          data-tile-dock=""
          data-mobile-shell-touch-scope=""
          className="shrink-0 bg-popover text-popover-foreground not-empty:border-t not-empty:pb-[calc(max(0px,var(--safe-area-inset-bottom)-var(--keyboard-inset))+0.5rem)]"
        />
      </div>
      {editor === null ? null : (
        <>
          <ArtifactToolbar
            editor={editor}
            className={undefined}
            scrollTarget={scroller}
            commentAction={{
              onStart: () => {
                startCommentDraft(
                  editor,
                  {
                    epicId: EPIC_ID,
                    tabId: "phone-markdown-tab",
                    tileId: TILE_ID,
                    artifactId: ARTIFACT_ID,
                    bodyDoc: doc,
                  },
                  setDraft,
                );
              },
            }}
            sendToAction={{
              render: () => (
                <Button variant="ghost" size="sm">
                  Send to
                </Button>
              ),
            }}
            suppressBubbleMenu={draft !== null}
            dock={dock}
          />
          <FloatingDraftPopover
            epicId={EPIC_ID}
            hostClient={null}
            artifactType="spec"
            artifactId={ARTIFACT_ID}
            tileId={TILE_ID}
            editor={editor}
            onCreated={() => undefined}
            canUseServer
            canSubmit={() => true}
          />
        </>
      )}
    </TileDockContext>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: "traycer-green" }}
    >
      <TooltipProvider>
        <EpicSessionContext.Provider value={session}>
          <PhoneMarkdownSelectionFixture />
          <PhoneNavigationDrawer />
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </ResolvedThemeContext.Provider>
  </QueryClientProvider>,
);
