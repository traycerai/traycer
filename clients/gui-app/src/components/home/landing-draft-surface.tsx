import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { FirstTaskLandingGuide } from "@/components/onboarding/first-task-guide";
import { useRouterState } from "@tanstack/react-router";
import {
  allocateLandingDraftId,
  useLandingDraftRetirements,
} from "@/lib/persist/landing-sends-port";
import { landingDraftPresentation } from "@/lib/drafts/landing-draft-retirement";
import { IntroDraftHero } from "@/components/task-bots/intro-conversation";
import { useIntroDraft } from "@/components/task-bots/intro-drafts";
import { LandingComposer } from "@/components/home/composer/landing-composer";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { HostUpdateBanner } from "@/components/home/host-update-banner";
import { AccessCheckNotice } from "@/components/home/access-check-notice";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { parseSystemTabOverlayView } from "@/lib/system-tab-overlay-search";
import { useDraftSurfaceId } from "@/providers/draft-surface-hooks";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  useLandingDraftShell,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { LandingTerminalPaneAnchor } from "@/components/home/terminal-panel/landing-terminal-host";
import "./home-touch-targets.css";
import { isMobileApp } from "@/lib/mobile-app";
import {
  landingSurfaceOwnsFocus,
  restoreLandingSurfaceFocus,
} from "@/components/home/landing-surface-focus-restore";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import { registerSurfaceFocusRestore } from "@/lib/focus/surface-focus-restore";
import { focusRegisteredActiveComposer } from "@/lib/composer/composer-focus-registry";
import {
  landingPanelLayoutFor,
  UNBOUND_LANDING_PAGE_ID,
  useLandingPanelStore,
} from "@/stores/home/landing-panel-store";
import { LandingAppearanceWallpaper } from "@/components/home/landing-appearance-wallpaper";
import { cn } from "@/lib/utils";
import { LandingVisibleDraftImagePrefetch } from "./visible-draft-image-prefetch";
import { MobileDrawerTaskPaintReporter } from "@/components/layout/shell/mobile-drawer-history-gate";

/**
 * Route-independent landing body. Its exact draft runtime remains the
 * boundary; this surface only supplies a keyed shell for the top-level host.
 */
export function LandingDraftSurface() {
  const boundDraftId = useDraftSurfaceId();
  const draftId = useLandingDraftRetirements(() =>
    boundDraftId !== null &&
    landingDraftPresentation(boundDraftId, undefined) === "allowed"
      ? boundDraftId
      : null,
  );
  const { workspaceFolders, settings } = useLandingDraftShell(draftId);
  const activity = useTabSurfaceActivity();
  const paneActivationFocusIntent = usePaneActivationFocusIntent();
  const intro = useIntroDraft(draftId);

  const pendingDraftId = usePendingDraftId(draftId);
  const composerMountId = draftId ?? pendingDraftId;
  const systemModalOpen = useRouterState({
    select: (state) => {
      const overlay = parseSystemTabOverlayView(state.location.search);
      return overlay.settingsOverlay || overlay.historyOverlay;
    },
  });
  const workspaceSurface = useMemo(
    () => ({ kind: "home" as const, draftId }),
    [draftId],
  );
  const hostStarting = useHostReadinessController().startPageAwaitingHost;
  const workspaceControls = useMemo(
    () => renderLandingWorkspaceControls.bind(null, workspaceSurface),
    [workspaceSurface],
  );
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const appearanceSurfaceRef = useRef<HTMLDivElement | null>(null);
  const lastFocusedElementRef = useRef<HTMLElement | null>(null);
  const focusRestorationTargetRef = useRef<HTMLElement | null>(null);
  const surfaceEffectivelyFocused = activity.focused && !systemModalOpen;
  const previouslyEffectivelyFocusedRef = useRef(false);

  useComposerFocusPoint(appearanceSurfaceRef, composerMountId);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null) return;
    const rememberFocusedElement = (event: globalThis.FocusEvent): void => {
      if (
        event.target instanceof HTMLElement &&
        landingSurfaceOwnsFocus(surface, event.target)
      ) {
        lastFocusedElementRef.current = event.target;
      }
    };
    // Native focus events follow the DOM tree. The landing terminal is owned
    // by a sibling React root and portaled into this surface's anchor, so a
    // React onFocusCapture here cannot observe it even though its DOM lives
    // below this node. `focus` in the capture phase rather than `focusin`:
    // a browser page taking focus fires `focus` on its `<webview>` and no
    // `focusin`.
    document.addEventListener("focus", rememberFocusedElement, true);
    return () =>
      document.removeEventListener("focus", rememberFocusedElement, true);
  }, []);

  useLayoutEffect(() => {
    if (
      !surfaceEffectivelyFocused ||
      previouslyEffectivelyFocusedRef.current ||
      focusRestorationTargetRef.current !== null ||
      isMobileApp() ||
      paneActivationFocusIntent.shouldYieldAutoFocus()
    ) {
      return;
    }
    const panel = landingPanelLayoutFor(
      useLandingPanelStore.getState(),
      draftId ?? UNBOUND_LANDING_PAGE_ID,
    );
    if (panel.panelOpen) return;
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((row) => row.id === draftId);
    if (
      draftId !== null &&
      (draft?.content !== EMPTY_LANDING_DRAFT_CONTENT ||
        draft.selection !== null)
    ) {
      return;
    }
    // An empty draft can take input as soon as its editor registers. Drafts
    // with a caret or terminal keep the regular focus restoration below.
    focusRegisteredActiveComposer();
  }, [draftId, paneActivationFocusIntent, surfaceEffectivelyFocused]);

  useEffect(() => {
    const newlyFocused =
      surfaceEffectivelyFocused && !previouslyEffectivelyFocusedRef.current;
    previouslyEffectivelyFocusedRef.current = surfaceEffectivelyFocused;
    if (!surfaceEffectivelyFocused) {
      focusRestorationTargetRef.current = lastFocusedElementRef.current;
      return;
    }
    if (!newlyFocused || paneActivationFocusIntent.shouldYieldAutoFocus()) {
      return;
    }
    // The surface becoming focused is not a user gesture, and on the installed
    // mobile app that alone must not raise the software keyboard - the same
    // rule the composer's own autofocus obeys, restated here because this path
    // reaches the composer and the terminal through their focus REGISTRIES and
    // therefore never runs their guards. Explicit focus (tapping the composer,
    // tapping the terminal) is unaffected: it is the gesture the rule asks for.
    if (isMobileApp()) return;
    restoreLandingSurfaceFocus(
      draftId,
      surfaceRef.current,
      focusRestorationTargetRef.current,
    );
  }, [draftId, paneActivationFocusIntent, surfaceEffectivelyFocused]);

  useEffect(() => {
    if (!surfaceEffectivelyFocused) return;
    return registerSurfaceFocusRestore(() => {
      if (isMobileApp()) return;
      restoreLandingSurfaceFocus(draftId, surfaceRef.current, null);
    });
  }, [draftId, surfaceEffectivelyFocused]);

  return (
    <div
      ref={surfaceRef}
      data-home-touch-scope
      // `contain-layout`: this surface is its own layout root, as a canvas
      // tile is (the tile host transforms it), so a `fixed` descendant fills
      // the surface below the app header rather than the viewport. The phone
      // composer sheet (`composer-shell.tsx`) relies on that being true on
      // both surfaces that mount it. Nothing else in here positions against
      // the viewport; the overlays that do are portalled out.
      //
      // `overflow-clip`, never `overflow-hidden`: the collapsed terminal panel
      // keeps its open width parked past this row's right edge
      // (`landingTerminalPanelStyle`). `hidden` would still make the row a
      // scroll container, so anything that scrolls an element inside that
      // panel into view (its tab strip does on mount) would scroll the whole
      // page sideways and leave a blank band where the panel sits.
      className="relative flex min-h-0 flex-1 overflow-clip bg-background text-foreground contain-layout"
      data-primary-focus-scope="true"
      data-testid="landing-draft-surface"
    >
      <MobileDrawerTaskPaintReporter ready={surfaceEffectivelyFocused} />
      <LandingVisibleDraftImagePrefetch
        draftId={draftId}
        active={surfaceEffectivelyFocused}
      />
      {/* The column track must be minmax(0,1fr), not the implicit `auto`: an
          auto track's minimum is its items' min-content, so the composer
          toolbar's intrinsic width would lock the whole column wider than a
          narrow viewport (or the space left beside the terminal panel) and
          the outer overflow-clip would clip the right edge instead of
          letting content reflow. */}
      {/* The bot's greeting takes every row above the composer, as a
          conversation does, so its choices fit; the composer keeps its own
          height at the bottom, on a phone too. The greeting starts at the top
          of its row, leaving the spare height below its choices. Below md the
          body scrolls, so a grown composer and an expanded setup failure stay
          reachable; in short landscape the greeting keeps its full height
          above the composer and the page scrolls to its choices. */}
      <div
        ref={appearanceSurfaceRef}
        className={cn(
          "landing-appearance-surface relative isolate grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-hidden max-md:overflow-y-auto max-md:short-landscape:content-start",
          "grid-rows-[auto_minmax(0,1fr)_auto] max-md:short-landscape:grid-rows-[auto_auto_auto]",
        )}
      >
        <LandingAppearanceWallpaper />
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 pt-3 max-md:px-4">
          <HostUpdateBanner className={undefined} />
          <AccessCheckNotice />
        </div>

        <section className="relative mx-auto flex w-full max-w-3xl items-start justify-center px-6 pt-3 pb-6 max-md:px-4">
          {/* Every draft opens on the bot's greeting. A draft opened as a new
              task or factory is marked as one; any other draft (one a control
              staged a sandbox or a terminal on) is greeted as a new task. */}
          {intro === null ? (
            <UnmarkedDraftGreeting
              key={composerMountId}
              draftId={composerMountId}
            />
          ) : (
            <IntroDraftHero intro={intro} />
          )}
        </section>

        <div
          data-composer-placement="top"
          className="relative mx-auto flex w-full max-w-3xl flex-col px-6 max-md:px-4 md:pb-6"
        >
          <div className="shrink-0">
            <SurfaceActivityProvider active={surfaceEffectivelyFocused}>
              <LandingComposer
                key={composerMountId}
                draftId={draftId}
                pendingCreateId={draftId === null ? pendingDraftId : null}
                initialSettings={settings}
                workspaceControls={workspaceControls}
              />
            </SurfaceActivityProvider>
          </div>

          <FirstTaskLandingGuide
            enabled={firstTaskGuideEnabled(
              surfaceEffectivelyFocused,
              hostStarting,
            )}
            rootRef={surfaceRef}
            workspaceFolders={workspaceFolders}
          />
        </div>
      </div>
      {draftId === null ? null : (
        <LandingTerminalPaneAnchor draftId={draftId} />
      )}
    </div>
  );
}

function usePendingDraftId(draftId: string | null): string {
  // Pre-mint the mount identity for the null-draft landing so the first
  // substantive edit (which creates a draft and flips this surface's id
  // null->id) does not remount the Tiptap editor and throw the caret to the
  // document end. Switching between existing drafts still remounts via a
  // changing key.
  //
  // Bound->null rotation is a render-phase state adjustment (React docs
  // pattern): a passive effect would leave one committed frame still keyed by
  // the retired draft id (a stale interactive editor). Adjusting here
  // re-renders synchronously before commit, so the new pending id is the first
  // key after the transition - exactly one remount, no stale frame.
  const [pendingDraftId, setPendingDraftId] = useState(allocateLandingDraftId);
  const [prevDraftId, setPrevDraftId] = useState<string | null>(draftId);
  if (draftId !== prevDraftId) {
    setPrevDraftId(draftId);
    if (draftId === null) {
      setPendingDraftId(allocateLandingDraftId());
    }
  }
  return pendingDraftId;
}

/**
 * Publishes the composer's centre, as percentages of the artwork surface, in
 * `--wallpaper-focus-x/y`. The wallpaper mask reads them, so the clearing it
 * burns for the composer follows the composer instead of sitting at a fixed
 * point. `layoutKey` re-measures on the layout changes a ResizeObserver cannot
 * see: a composer remount, and a row template that moves it without resizing
 * it.
 */
function useComposerFocusPoint(
  surfaceRef: RefObject<HTMLDivElement | null>,
  layoutKey: string,
): void {
  useEffect(() => {
    const surface = surfaceRef.current;
    const composer =
      surface?.querySelector<HTMLElement>("[data-composer-shell]") ?? null;
    if (surface === null || composer === null) return;
    let frame: number | null = null;
    const measure = (): void => {
      frame = null;
      const box = surface.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return;
      const target = composer.getBoundingClientRect();
      const x = ((target.left + target.width / 2 - box.left) / box.width) * 100;
      const y = ((target.top + target.height / 2 - box.top) / box.height) * 100;
      surface.style.setProperty("--wallpaper-focus-x", `${x.toFixed(2)}%`);
      surface.style.setProperty("--wallpaper-focus-y", `${y.toFixed(2)}%`);
    };
    const schedule = (): void => {
      if (frame === null) frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(surface);
    observer.observe(composer);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [layoutKey, surfaceRef]);
}

/**
 * A draft not marked as a new task or factory, greeted as a new task from
 * when this mount first drew it.
 */
function UnmarkedDraftGreeting(props: { readonly draftId: string }) {
  const [openedAt] = useState(() => Date.now());
  return (
    <IntroDraftHero
      intro={{ draftId: props.draftId, kind: "task", openedAt }}
    />
  );
}

function firstTaskGuideEnabled(
  surfaceEffectivelyFocused: boolean,
  hostStarting: boolean,
): boolean {
  return surfaceEffectivelyFocused && !hostStarting;
}

function renderLandingWorkspaceControls(
  surface: { readonly kind: "home"; readonly draftId: string | null },
  disabled: boolean,
) {
  return <HostWorkspaceSelector surface={surface} disabled={disabled} />;
}
