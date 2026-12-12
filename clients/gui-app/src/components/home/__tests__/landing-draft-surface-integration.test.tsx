/**
 * The landing surface's own behaviour, rendered live over a recording
 * composer: the mount key a bound draft rotates through, where focus goes when
 * the surface or a modal over it comes and goes, and the wallpaper layer's
 * lifetime. The page that used to wrap it was removed with the start page, so
 * these run on the surface itself, bound to the active draft as the tab host
 * binds it.
 */
import {
  surfaceMocks,
  type ComposerCommit,
} from "./landing-draft-surface-test-mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  useActiveLandingDraftShell,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  useWorkspaceFoldersStore,
  type WorkspaceFolderInfo,
} from "@/stores/workspace/workspace-folders-store";
import { registerComposerFocus } from "@/lib/composer/composer-focus-registry";
import { resetTerminalFocusRegistryForTests } from "@/lib/terminals/terminal-focus-registry";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import { setMobileApp } from "@/lib/mobile-app";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useTabsStore } from "@/stores/tabs/store";
import { LandingTerminalHost } from "@/components/home/terminal-panel/landing-terminal-host";
import {
  PaneActivationFocusIntentContext,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import { DraftSurfaceProvider } from "@/providers/draft-surface-provider";
import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

const TEST_HOST_ID = "host-home";
const INITIAL_TAB_LAYOUT = {
  items: useTabsStore.getState().items,
  activeItemId: useTabsStore.getState().activeItemId,
};

/** The surface as the tab host binds it: to the active draft, or to none. */
function BoundLandingSurface() {
  const { draftId } = useActiveLandingDraftShell();
  return (
    <DraftSurfaceProvider draftId={draftId}>
      <LandingDraftSurface />
    </DraftSurfaceProvider>
  );
}

function setGlobalWorkspaceFolders(
  folders: ReadonlyArray<string>,
  folderInfoByPath: Readonly<Record<string, WorkspaceFolderInfo>>,
): void {
  useWorkspaceFoldersStore.setState({
    byHost: {
      [TEST_HOST_ID]: { folders, folderInfoByPath, primaryPath: null },
    },
  });
}

function commitSnapshots(): ReadonlyArray<ComposerCommit> {
  return surfaceMocks.composerCommits.filter((c) => c.phase === "commit");
}

function mounts(): ReadonlyArray<ComposerCommit> {
  return surfaceMocks.composerCommits.filter((c) => c.phase === "mount");
}

const noPaneFocusIntent: PaneActivationFocusIntent = {
  mark: () => undefined,
  shouldYieldAutoFocus: () => false,
};

function LayoutFocusCapture({
  capture,
}: {
  readonly capture: (activeElement: Element | null) => void;
}) {
  useLayoutEffect(() => {
    capture(document.activeElement);
  });
  return null;
}

beforeEach(() => {
  surfaceMocks.tabActivity = { visible: true, focused: true };
  surfaceMocks.delayComposerRegistration = false;
  surfaceMocks.systemModalOpen = false;
  surfaceMocks.composerCommits.length = 0;
  surfaceMocks.nextInstanceId = 0;
  surfaceMocks.appearanceEvents.length = 0;
  window.localStorage.clear();
  useLandingPanelStore.getState().resetForTests();
  useTabsStore.setState(INITIAL_TAB_LAYOUT);
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "test-user",
      userName: "alice",
      email: "alice@example.com",
    },
    contextMetadata: { userId: "test-user", username: "alice" },
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  draftRuntimeRegistry.resetForTesting();
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
  });
  useWorkspaceFoldersStore.setState({ byHost: {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetTerminalFocusRegistryForTests();
  resetPrimaryFocusCoordinatorForTests();
  useLandingPanelStore.getState().resetForTests();
  useTabsStore.setState(INITIAL_TAB_LAYOUT);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useWorkspaceFoldersStore.setState({ byHost: {} });
  setMobileApp(false);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

describe("the surface's composer, as the draft is bound and unbound", () => {
  it("keeps same-tick composer snapshots on one draft tab", () => {
    render(<BoundLandingSurface />);

    fireEvent.click(screen.getByTestId("landing-change-twice"));

    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    const draft = drafts[0];
    expect(extractPlainTextFromComposerJSONContent(draft.content)).toBe(
      "second draft",
    );
    expect(useLandingDraftStore.getState().activeDraftId).toBe(draft.id);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });

  it("never commits a null-draft frame still keyed by a pending-created draft id", () => {
    render(<BoundLandingSurface />);

    // Initial null session: pendingCreateId is the mount key.
    const initial = commitSnapshots().at(-1);
    expect(initial?.draftId).toBeNull();
    expect(initial?.pendingCreateId).toBeTruthy();
    const pendingKey = initial?.pendingCreateId ?? "";
    expect(initial?.effectiveKey).toBe(pendingKey);

    // The draft is created WITH that pre-minted id, as the composer's own
    // create does.
    act(() => {
      useLandingDraftStore.getState().createDraftWithId(pendingKey, null);
    });
    expect(useLandingDraftStore.getState().activeDraftId).toBe(pendingKey);
    const bound = commitSnapshots().at(-1);
    expect(bound?.draftId).toBe(pendingKey);
    expect(bound?.pendingCreateId).toBeNull();
    expect(bound?.effectiveKey).toBe(pendingKey);

    const commitsBeforeClear = surfaceMocks.composerCommits.length;
    const mountsBeforeClear = mounts().length;

    act(() => {
      useLandingDraftStore.getState().clearActiveDraft();
    });

    // A passive-effect rotation would leave a committed frame with
    // draftId=null and effectiveKey=pendingKey (the retired id) before
    // reminting. The render-phase rotation never produces that frame.
    const afterClear = surfaceMocks.composerCommits.slice(commitsBeforeClear);
    const nullCommits = afterClear.filter(
      (c) => c.phase === "commit" && c.draftId === null,
    );
    expect(nullCommits.length).toBeGreaterThan(0);
    expect(nullCommits.every((c) => c.effectiveKey !== pendingKey)).toBe(true);
    // Exactly one distinct new null-session key (no double remount).
    const nullKeys = [
      ...new Set(nullCommits.map((c) => c.effectiveKey).filter(Boolean)),
    ];
    expect(nullKeys).toHaveLength(1);
    expect(nullKeys[0]).not.toBe(pendingKey);

    // One remount for the rotation (not zero, not two).
    expect(mounts().length - mountsBeforeClear).toBe(1);

    // Flush passive effects: still no late second remint.
    act(() => {
      /* flush */
    });
    const lateNullKeys = [
      ...new Set(
        surfaceMocks.composerCommits
          .slice(commitsBeforeClear)
          .filter((c) => c.phase === "commit" && c.draftId === null)
          .map((c) => c.effectiveKey)
          .filter(Boolean),
      ),
    ];
    expect(lateNullKeys).toEqual(nullKeys);
  });

  it("remounts exactly once when a pre-existing bound draft goes null", () => {
    // Bind a draft whose id is NOT the surface's pending mint.
    const existingId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setActiveDraft(existingId);
    render(<BoundLandingSurface />);

    const bound = commitSnapshots().at(-1);
    expect(bound?.draftId).toBe(existingId);
    expect(bound?.effectiveKey).toBe(existingId);
    const mountsBeforeClear = mounts().length;
    const commitsBeforeClear = surfaceMocks.composerCommits.length;

    act(() => {
      useLandingDraftStore.getState().clearActiveDraft();
    });

    const afterClear = surfaceMocks.composerCommits.slice(commitsBeforeClear);
    // An intermediate stale-pending key would be an extra mount entry.
    expect(afterClear.filter((c) => c.phase === "mount")).toHaveLength(1);
    const nullCommits = afterClear.filter(
      (c) => c.phase === "commit" && c.draftId === null,
    );
    expect(nullCommits.length).toBeGreaterThan(0);
    // No committed null frame still keyed by the retired bound draft.
    expect(nullCommits.every((c) => c.effectiveKey !== existingId)).toBe(true);
    const nullKeys = [
      ...new Set(nullCommits.map((c) => c.effectiveKey).filter(Boolean)),
    ];
    expect(nullKeys).toHaveLength(1);

    // Flush passives: a useEffect remint would add a second mount or key.
    act(() => {
      /* flush */
    });
    expect(mounts().length - mountsBeforeClear).toBe(1);
    const lateNullKeys = [
      ...new Set(
        surfaceMocks.composerCommits
          .slice(commitsBeforeClear)
          .filter((c) => c.phase === "commit" && c.draftId === null)
          .map((c) => c.effectiveKey)
          .filter(Boolean),
      ),
    ];
    expect(lateNullKeys).toHaveLength(1);
  });
});

describe("where focus goes as the surface comes and goes", () => {
  function seedFocusedLandingTerminal(maximized: boolean): void {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().setActiveDraft("draft-a");
    useTabsStore.setState({
      items: [
        {
          kind: "tab",
          id: "item-draft-a",
          ref: { kind: "draft", id: "draft-a" },
        },
      ],
      activeItemId: "item-draft-a",
    });
    const terminalStore = useLandingPanelStore.getState();
    terminalStore.addTab({
      kind: "terminal",
      instanceId: "landing-terminal-focus-test",
      sessionId: "terminal-session-test",
      hostId: TEST_HOST_ID,
      cwd: "/tmp",
      name: "Terminal",
      titleSource: "default",
    });
    terminalStore.setPanelOpen("draft-a", true);
    terminalStore.setPanelMaximized("draft-a", maximized);
  }

  function renderLandingFocusHarness(focusIntent: PaneActivationFocusIntent) {
    const layoutFocus = { current: null as Element | null };
    const tree = () => (
      <PrimaryFocusCoordinatorProvider>
        <button type="button" data-testid="other-tab-control">
          Other tab
        </button>
        <PaneActivationFocusIntentContext.Provider value={focusIntent}>
          <BoundLandingSurface />
        </PaneActivationFocusIntentContext.Provider>
        <LayoutFocusCapture
          capture={(activeElement) => {
            layoutFocus.current = activeElement;
          }}
        />
        <LandingTerminalHost />
      </PrimaryFocusCoordinatorProvider>
    );
    const view = render(tree());
    return { tree, view, layoutFocus };
  }

  it("restores terminal focus through the real landing portal after tab reactivation", async () => {
    seedFocusedLandingTerminal(false);
    const { tree, view } = renderLandingFocusHarness(noPaneFocusIntent);
    const terminal = await screen.findByTestId("landing-terminal-panel-slot");
    expect(screen.getByTestId("landing-draft-surface").contains(terminal)).toBe(
      true,
    );
    const landingBody = document.querySelector(".landing-appearance-surface");
    expect(landingBody?.classList.contains("overflow-hidden")).toBe(true);
    expect(landingBody?.classList.contains("max-md:overflow-y-auto")).toBe(
      true,
    );
    terminal.focus();
    expect(document.activeElement).toBe(terminal);

    surfaceMocks.tabActivity = { visible: false, focused: false };
    view.rerender(tree());
    screen.getByTestId("other-tab-control").focus();

    surfaceMocks.tabActivity = { visible: true, focused: true };
    view.rerender(tree());

    expect(document.activeElement).toBe(terminal);
  });

  it("focuses the active terminal when a maximized landing surface mounts already focused", async () => {
    seedFocusedLandingTerminal(true);
    renderLandingFocusHarness(noPaneFocusIntent);

    expect(document.activeElement).toBe(
      await screen.findByTestId("landing-terminal-panel-slot"),
    );
  });

  it("does not focus a retained inactive composer while the focused editor registers asynchronously", async () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().setActiveDraft("draft-a");
    surfaceMocks.delayComposerRegistration = true;
    const inactiveComposer = document.createElement("button");
    inactiveComposer.type = "button";
    document.body.append(inactiveComposer);
    const unregisterInactive = registerComposerFocus(
      "retained-inactive-split-partner",
      {
        focus: () => inactiveComposer.focus(),
        containsActiveElement: (activeElement) =>
          activeElement === inactiveComposer,
        isEligible: () => inactiveComposer.isConnected,
      },
      false,
      () => true,
    );

    const { tree, view } = renderLandingFocusHarness(noPaneFocusIntent);

    expect(document.activeElement).not.toBe(inactiveComposer);

    surfaceMocks.delayComposerRegistration = false;
    view.rerender(tree());
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId("landing-submit"));
    });

    unregisterInactive();
    inactiveComposer.remove();
  });

  it("focuses the registered landing editor in the activation commit", () => {
    surfaceMocks.tabActivity = { visible: true, focused: false };
    const { tree, view, layoutFocus } =
      renderLandingFocusHarness(noPaneFocusIntent);
    const submit = screen.getByTestId("landing-submit");
    const otherTab = screen.getByTestId("other-tab-control");
    otherTab.focus();
    expect(document.activeElement).toBe(otherTab);

    // The landing surface is reactivated by navigation. Its layout commit
    // must return focus to the editor before any passive effects run.
    surfaceMocks.tabActivity = { visible: true, focused: true };
    view.rerender(tree());

    // rerender() flushes passive effects inside act; this sibling layout
    // effect records the active element at the commit boundary itself.
    expect(layoutFocus.current).toBe(submit);
    expect(document.activeElement).toBe(submit);
  });

  it("keeps saved nonempty draft focus restoration in the passive phase", () => {
    const draftId = "saved-draft-focus-test";
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === draftId
          ? {
              ...draft,
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "saved prompt" }],
                  },
                ],
              },
              selection: { from: 4, to: 4 },
            }
          : draft,
      ),
    }));

    surfaceMocks.tabActivity = { visible: true, focused: false };
    const { tree, view, layoutFocus } =
      renderLandingFocusHarness(noPaneFocusIntent);
    const submit = screen.getByTestId("landing-submit");
    const otherTab = screen.getByTestId("other-tab-control");
    otherTab.focus();
    expect(document.activeElement).toBe(otherTab);

    surfaceMocks.tabActivity = { visible: true, focused: true };
    view.rerender(tree());

    // A restored draft with content/caret keeps the prior passive restoration
    // timing; only a blank landing draft takes focus in the layout phase.
    expect(layoutFocus.current).toBe(otherTab);
    expect(document.activeElement).toBe(submit);
  });

  // The installed mobile app's rule: only a gesture may raise the software
  // keyboard. The surface reaches both endpoints through their focus
  // registries, so neither endpoint's own guard is on this path: the guard has
  // to be here, and these cases are what hold it.
  it("takes no focus on the mobile app when the landing surface becomes focused", async () => {
    setMobileApp(true);
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().setActiveDraft("draft-a");
    renderLandingFocusHarness(noPaneFocusIntent);

    // The composer IS registered and active: without that this would pass on a
    // surface that simply had no endpoint to focus.
    const submit = await screen.findByTestId("landing-submit");
    expect(document.activeElement).not.toBe(submit);
    expect(document.body.contains(submit)).toBe(true);
  });

  it("leaves a maximized landing terminal unfocused on the mobile app", async () => {
    setMobileApp(true);
    seedFocusedLandingTerminal(true);
    renderLandingFocusHarness(noPaneFocusIntent);

    const terminal = await screen.findByTestId("landing-terminal-panel-slot");
    expect(document.activeElement).not.toBe(terminal);
  });

  it("restores the maximized terminal after a system modal closes", async () => {
    seedFocusedLandingTerminal(true);
    const { tree, view } = renderLandingFocusHarness(noPaneFocusIntent);
    const terminal = await screen.findByTestId("landing-terminal-panel-slot");
    expect(document.activeElement).toBe(terminal);

    surfaceMocks.systemModalOpen = true;
    view.rerender(tree());
    screen.getByTestId("other-tab-control").focus();

    surfaceMocks.systemModalOpen = false;
    view.rerender(tree());

    expect(document.activeElement).toBe(terminal);
  });

  it("yields restoration to the control that activates an unfocused draft pane", () => {
    seedFocusedLandingTerminal(false);
    const focusIntent: PaneActivationFocusIntent = {
      mark: () => undefined,
      shouldYieldAutoFocus: () => true,
    };
    surfaceMocks.tabActivity = { visible: true, focused: false };
    const { tree, view } = renderLandingFocusHarness(focusIntent);
    const activatingControl = screen.getByTestId("landing-change-twice");
    activatingControl.focus();

    surfaceMocks.tabActivity = { visible: true, focused: true };
    view.rerender(tree());

    expect(document.activeElement).toBe(activatingControl);
  });

  // A dialog that opens from app state, with no trigger to give focus back to,
  // over the real landing surface.
  interface LandingScene {
    readonly surface: boolean;
    readonly terminalHost: boolean;
    readonly dialogOpen: boolean;
  }

  function renderLandingScene(initial: LandingScene) {
    const tree = (scene: LandingScene) => (
      <PrimaryFocusCoordinatorProvider>
        <PaneActivationFocusIntentContext.Provider value={noPaneFocusIntent}>
          {scene.surface ? <BoundLandingSurface /> : null}
        </PaneActivationFocusIntentContext.Provider>
        {scene.terminalHost ? <LandingTerminalHost /> : null}
        <Dialog open={scene.dialogOpen}>
          <DialogContent>
            <DialogTitle>Trigger-less dialog</DialogTitle>
          </DialogContent>
        </Dialog>
      </PrimaryFocusCoordinatorProvider>
    );
    const view = render(tree(initial));
    return { show: (scene: LandingScene) => view.rerender(tree(scene)) };
  }

  async function closeDialogOver(
    show: (scene: LandingScene) => void,
    scene: LandingScene,
  ): Promise<void> {
    vi.useFakeTimers();
    show({ ...scene, dialogOpen: false });
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();
  }

  it("focuses the composer of a surface that mounted under a trigger-less dialog once it closes", async () => {
    const { show } = renderLandingScene({
      surface: false,
      terminalHost: false,
      dialogOpen: true,
    });
    await screen.findByRole("dialog", { name: "Trigger-less dialog" });
    const scene = { surface: true, terminalHost: false, dialogOpen: true };
    show(scene);
    const submit = await screen.findByTestId("landing-submit");

    await closeDialogOver(show, scene);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(submit);
  });

  it("focuses a maximized terminal, not the composer it covers, when a trigger-less dialog opened over nothing closes", async () => {
    seedFocusedLandingTerminal(true);
    const scene = { surface: true, terminalHost: true, dialogOpen: false };
    const { show } = renderLandingScene(scene);
    const terminal = await screen.findByTestId("landing-terminal-panel-slot");
    await screen.findByTestId("landing-submit");
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    show({ ...scene, dialogOpen: true });
    await screen.findByRole("dialog", { name: "Trigger-less dialog" });

    await closeDialogOver(show, { ...scene, dialogOpen: true });

    expect(document.activeElement).toBe(terminal);
  });

  it("keeps a terminal's parked focus request across a dialog, so the terminal takes focus when it arrives", async () => {
    seedFocusedLandingTerminal(true);
    const scene = { surface: true, terminalHost: false, dialogOpen: false };
    const { show } = renderLandingScene(scene);
    const submit = await screen.findByTestId("landing-submit");
    expect(document.activeElement).toBe(submit);
    show({ ...scene, dialogOpen: true });
    await screen.findByRole("dialog", { name: "Trigger-less dialog" });

    await closeDialogOver(show, { ...scene, dialogOpen: true });
    show({ ...scene, terminalHost: true });

    expect(document.activeElement).toBe(
      await screen.findByTestId("landing-terminal-panel-slot"),
    );
  });

  it("places no focus on the mobile app when a surface that mounted under a trigger-less dialog sees it close", async () => {
    setMobileApp(true);
    const { show } = renderLandingScene({
      surface: false,
      terminalHost: false,
      dialogOpen: true,
    });
    await screen.findByRole("dialog", { name: "Trigger-less dialog" });
    const scene = { surface: true, terminalHost: false, dialogOpen: true };
    show(scene);
    await screen.findByTestId("landing-submit");

    await closeDialogOver(show, scene);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("the wallpaper layer", () => {
  it("stays mounted across tab visibility and folder edits", () => {
    const { rerender } = render(<BoundLandingSurface />);
    expect(screen.queryByTestId("appearance-wallpaper-stub")).not.toBeNull();
    expect(surfaceMocks.appearanceEvents).toEqual(["mount"]);
    const layer = screen.getByTestId("appearance-wallpaper-stub");

    // A retained tab going hidden and back must not remount the wallpaper: a
    // remount re-reads the blob and repaints from scratch (a visible flash).
    surfaceMocks.tabActivity = { visible: false, focused: false };
    rerender(<BoundLandingSurface />);
    surfaceMocks.tabActivity = { visible: true, focused: true };
    rerender(<BoundLandingSurface />);

    // Attaching a workspace folder re-renders the surface, not the wallpaper.
    act(() => {
      setGlobalWorkspaceFolders(["/tmp/attached"], {
        "/tmp/attached": {
          path: "/tmp/attached",
          name: "attached",
          repoIdentifier: null,
          hostId: TEST_HOST_ID,
        },
      });
    });

    expect(screen.getByTestId("appearance-wallpaper-stub")).toBe(layer);
    expect(surfaceMocks.appearanceEvents).toEqual(["mount"]);
  });
});
