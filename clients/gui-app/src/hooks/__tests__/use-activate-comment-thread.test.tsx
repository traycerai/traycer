import { act, cleanup, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { useActivateCommentThread } from "@/hooks/comments/use-activate-comment-thread";
import { FrameFullscreenContext } from "@/components/comments/frame-comment-surface-context";
import { putTileInFront } from "@/lib/comments/__tests__/comment-tile-test-support";
import { registerCommentEditor } from "@/lib/comments/comment-editor-registry";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  installShellForm,
  SHELL_WIDTH_COLUMN_256,
} from "../../../__tests__/mobile-level2-form-harness";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const ARTIFACT_ID = "spec-1";
const THREAD_ID = "thread-1";

const viewport = { isMobile: true };
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.isMobile,
  isMobileViewport: () => viewport.isMobile,
}));

function activate(fullscreen: HTMLElement | null): void {
  const { result } = renderHook(
    () =>
      useActivateCommentThread({
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        viewTabId: TAB_ID,
        tileInstanceId: "tile-1",
      }),
    {
      wrapper: ({ children }) => (
        <FrameFullscreenContext.Provider value={fullscreen}>
          {children}
        </FrameFullscreenContext.Provider>
      ),
    },
  );
  act(() => result.current(THREAD_ID));
}

/**
 * Every field the hook writes, back to empty. `setActivePanelIdAndExpand`
 * touches two slices of the left-panel store and `revealCommentsPanel` a
 * third, so resetting the active-panel map alone would leave a test's expand
 * and reveal state visible to the next one.
 */
function resetStores(): void {
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
    commentsPanelRevealedByTabId: {},
  });
  useMobileSwitcherStore.setState({ openTabId: null });
  useMobileTaskPanelStore.setState({ openTabId: null });
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
}

beforeEach(() => {
  viewport.isMobile = true;
  resetStores();
});

afterEach(() => {
  cleanup();
  resetStores();
});

describe("useActivateCommentThread", () => {
  it("opens the task's drawer on Comments for a phone", () => {
    // The phone has no sidebar mounted, so selecting the panel alone would write
    // a selection nothing on screen reads - the anchor tap would look inert.
    activate(null);

    expect(useMobileTaskPanelStore.getState().openTabId).toBe(TAB_ID);
    expect(useMobileSwitcherStore.getState().openTabId).toBeNull();
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "comments",
    );
  });

  it("opens the task drawer from Comments in the pane form", () => {
    const shell = installShellForm(SHELL_WIDTH_COLUMN_256);
    try {
      useMobileTaskPanelStore.getState().setOpen(TAB_ID, true);

      activate(null);

      expect(useMobileTaskPanelStore.getState().openTabId).toBe(TAB_ID);
      expect(useMobileTaskPanelStore.getState().openedFrom).toBeNull();
      expect(useMobileSwitcherStore.getState().openTabId).toBeNull();
      expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
        "comments",
      );
    } finally {
      shell.dispose();
    }
  });

  it("selects and flashes the thread so the panel opens on it", () => {
    activate(null);

    const state = useCommentThreadsStore.getState();
    expect(state.activeByEpicId[EPIC_ID]).toBe(THREAD_ID);
    expect(state.flashByEpicId[EPIC_ID]?.threadId).toBe(THREAD_ID);
  });

  it("leaves the drawer closed on a desktop viewport, where the sidebar holds the panel", () => {
    viewport.isMobile = false;

    activate(null);

    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "comments",
    );
  });

  describe("with a surface in the named tile", () => {
    function activateAndReveal(
      fullscreen: HTMLElement | null,
    ): Mock<(threadId: string) => boolean> {
      const reveal = vi.fn<(threadId: string) => boolean>(() => true);
      putTileInFront(TAB_ID, "tile-1");
      const unregister = registerCommentEditor({
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        tileInstanceId: "tile-1",
        isActive: true,
        isOnScreen: true,
        reveal,
      });
      activate(fullscreen);
      unregister();
      const threads = useCommentThreadsStore.getState();
      expect(threads.activeByEpicId[EPIC_ID]).toBe(THREAD_ID);
      expect(threads.flashByEpicId[EPIC_ID]?.threadId).toBe(THREAD_ID);
      expect(reveal).toHaveBeenCalledWith(THREAD_ID);
      return reveal;
    }

    it("opens the sheet on a narrow viewport with no fullscreen surface", () => {
      viewport.isMobile = true;
      activateAndReveal(null);

      expect(useMobileTaskPanelStore.getState().openTabId).toBe(TAB_ID);
      expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
        "comments",
      );
    });

    it("opens the sheet on a narrow viewport even while a board is fullscreen", () => {
      // The sheet is the only comments surface a narrow viewport mounts, so
      // fullscreen must not route the activation to the unmounted desktop
      // panel.
      viewport.isMobile = true;
      activateAndReveal(document.createElement("div"));

      expect(useMobileTaskPanelStore.getState().openTabId).toBe(TAB_ID);
      expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
        "comments",
      );
    });

    it("expands the left panel and leaves the sheet closed on a desktop viewport", () => {
      viewport.isMobile = false;
      activateAndReveal(null);

      expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
      expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
        "comments",
      );
    });
  });
});
