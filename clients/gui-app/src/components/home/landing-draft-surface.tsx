import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { FirstTaskLandingGuide } from "@/components/onboarding/first-task-guide";
import { useRouterState } from "@tanstack/react-router";
import {
  allocateLandingDraftId,
  useLandingDraftRetirements,
} from "@/lib/persist/landing-sends-port";
import { landingDraftPresentation } from "@/lib/drafts/landing-draft-retirement";
import { HomeHero } from "@/components/home/home-hero";
import { IntroDraftHero } from "@/components/task-bots/intro-conversation";
import { useIntroDraft } from "@/components/task-bots/intro-drafts";
import { LandingComposer } from "@/components/home/composer/landing-composer";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { HostUpdateBanner } from "@/components/home/host-update-banner";
import { AccessCheckNotice } from "@/components/home/access-check-notice";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import { CurrentTasksSection } from "@/components/home/current-tasks-section";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { parseSystemTabOverlayView } from "@/lib/system-tab-overlay-search";
import { useDraftSurfaceId } from "@/providers/draft-surface-hooks";
import { useLandingDraftShell } from "@/stores/home/landing-draft-store";
import { LandingTerminalPaneAnchor } from "@/components/home/terminal-panel/landing-terminal-host";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import "./home-touch-targets.css";
import { isMobileApp } from "@/lib/mobile-app";
import {
  landingSurfaceOwnsFocus,
  restoreLandingSurfaceFocus,
} from "@/components/home/landing-surface-focus-restore";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import { registerSurfaceFocusRestore } from "@/lib/focus/surface-focus-restore";
import { LandingAppearanceWallpaper } from "@/components/home/landing-appearance-wallpaper";
import { Palette } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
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
  const showGreeting = useSettingsStore((state) => state.showGreeting);
  const showRecentHistory = useSettingsStore(
    (state) => state.showRecentHistory,
  );
  const paneActivationFocusIntent = usePaneActivationFocusIntent();
  // A new task or factory from the task list opens on the bot's greeting,
  // whatever the Start Page settings, with nothing listed under it.
  const intro = useIntroDraft(draftId);
  const heroShown = showGreeting || intro !== null;
  const listShown = showRecentHistory && intro === null;
  const layout =
    intro === null ? startPageLayout(heroShown, listShown) : INTRO_DRAFT_LAYOUT;

  const pendingDraftId = usePendingDraftId(draftId);
  const composerMountId = draftId ?? pendingDraftId;
  const systemModalOpen = useRouterState({
    select: (state) => {
      const overlay = parseSystemTabOverlayView(state.location.search);
      return overlay.settingsOverlay || overlay.historyOverlay;
    },
  });
  // Phones omit the Current tasks section: the hamburger drawer already
  // carries "Recent tasks" + "All tasks" off the same `useHistoryQuery`, so an
  // inline copy is pure duplication at this width.
  const isMobile = useIsMobileViewport();
  const setNavOpen = useMobileNavStore((state) => state.setOpen);
  const stripMounted = useMobileStripForm() !== null;
  const { openHistory } = useSystemTabModalActions();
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

  useComposerFocusPoint(
    appearanceSurfaceRef,
    `${composerMountId}:${layout.placement}`,
  );

  useEffect(() => {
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
      {/* Desktop splits the window between the greeting and the composer row.
          Current tasks share that composer row and scroll inside it.
          Below md the body scrolls, and the composer track keeps its own
          height so a grown composer and an expanded setup failure stay
          reachable. With both the greeting and the recent list off there is
          no pair to balance, so the hero row collapses and the composer
          centres itself in the remainder. */}
      <div
        ref={appearanceSurfaceRef}
        className={cn(
          "landing-appearance-surface relative isolate grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-hidden max-md:overflow-y-auto max-md:short-landscape:content-start",
          layout.rows,
        )}
      >
        <LandingAppearanceWallpaper />
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-6 pt-3 max-md:px-4">
          <HostUpdateBanner className={undefined} />
          <AccessCheckNotice />
        </div>

        <section
          className={cn(
            "relative mx-auto flex w-full max-w-3xl items-end justify-center px-6 pb-10 pt-3 max-md:px-4 max-md:pb-6",
            !heroShown && "invisible",
            layout.hero,
          )}
        >
          {intro === null ? (
            <HomeHero workspaceFolders={workspaceFolders} />
          ) : (
            <IntroDraftHero intro={intro} />
          )}
        </section>

        {/* Composer and Current tasks share this row, so adding a folder grows
            the composer downward into the scrollable task list. */}
        <div
          data-composer-placement={layout.placement}
          className={cn(
            "relative mx-auto flex w-full max-w-3xl flex-col px-6 max-md:px-4",
            layout.composer,
          )}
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

          {listShown && isMobile ? (
            /* Recent tasks live in the hamburger drawer at this width, which is
               not discoverable from a landing page that is otherwise empty
               below the composer. `mt-auto` drops this into that dead space at
               the bottom of the row; the bottom inset keeps it clear of the
               home indicator. */
            <button
              type="button"
              data-testid="home-view-history"
              className="mt-auto shrink-0 self-center pt-4 pb-safe-bottom-gutter text-ui-xs text-muted-foreground transition-colors active:text-foreground"
              onClick={() => {
                // The strip has replaced the drawer, so this goes to the list itself.
                if (stripMounted) openHistory();
                else setNavOpen(true);
              }}
            >
              View history
            </button>
          ) : null}
          {listShown && !isMobile ? (
            <div className="flex min-h-0 flex-1 flex-col pb-6">
              {!systemModalOpen && activity.visible ? (
                <CurrentTasksSection />
              ) : null}
            </div>
          ) : null}
        </div>
        <CustomizeStartPageButton greeting={intro !== null} />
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

interface StartPageLayout {
  readonly rows: string;
  readonly hero: string;
  readonly composer: string;
  readonly placement: "centered" | "top";
}

/**
 * Below md in short landscape the Start Page's greeting collapses and the
 * composer takes the height.
 */
const SHORT_LANDSCAPE_HERO_COLLAPSE =
  "max-md:short-landscape:h-0 max-md:short-landscape:overflow-hidden max-md:short-landscape:p-0";

/**
 * Where the composer sits, and the classes that put it there. With neither the
 * greeting nor the recent list there is no pair to balance above and below it,
 * so the hero row collapses outright (the hero stays MOUNTED - unmounting it
 * would reconcile the composer against its slot and remount the editor) and
 * the composer centres itself in the whole remainder. Any other combination
 * keeps the fractional two-row split described at the grid itself.
 *
 * Desktop is that split from `md` up, and Current tasks share the composer
 * row. Below md there is no list, the body scrolls, and the composer's row
 * keeps its own height so a grown composer is not clipped.
 */
function startPageLayout(
  showGreeting: boolean,
  showRecentHistory: boolean,
): StartPageLayout {
  return showGreeting || showRecentHistory
    ? {
        rows: cn(
          "md:grid-rows-[auto_minmax(0,1fr)_minmax(0,1fr)]",
          "max-md:grid-rows-[auto_minmax(0,1fr)_minmax(min-content,1.4fr)] max-md:short-landscape:grid-rows-[auto_0_auto]",
        ),
        hero: SHORT_LANDSCAPE_HERO_COLLAPSE,
        composer: "md:min-h-0",
        placement: "top",
      }
    : {
        rows: cn(
          "md:grid-rows-[auto_minmax(0,0fr)_minmax(0,1fr)]",
          "max-md:grid-rows-[auto_0_minmax(min-content,1fr)] max-md:short-landscape:grid-rows-[auto_0_auto]",
        ),
        hero: cn("h-0 overflow-hidden", SHORT_LANDSCAPE_HERO_COLLAPSE),
        composer: "justify-center",
        placement: "centered",
      };
}

/**
 * A new task's or factory's greeting takes every row above the composer, as
 * a conversation does, so its choices fit; the composer keeps its own height
 * at the bottom. The greeting starts at the top of its row, leaving the spare
 * height below its choices. Below md it is the Start Page's own split, except
 * in short landscape, where the greeting keeps its full height above the
 * composer and the page scrolls to its choices.
 */
const INTRO_DRAFT_LAYOUT: StartPageLayout = {
  rows: cn(
    "md:grid-rows-[auto_minmax(0,1fr)_auto]",
    "max-md:grid-rows-[auto_minmax(0,1fr)_minmax(min-content,1.4fr)] max-md:short-landscape:grid-rows-[auto_auto_auto]",
  ),
  hero: "items-start pb-6",
  composer: "md:pb-6",
  placement: "top",
};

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
 * The start page's only entry into its own appearance. Every setting it opens
 * (wallpaper, greeting, recent tasks) lives in Settings, so this is a shortcut
 * into that panel rather than a second editor. It sits in the surface's
 * bottom-left corner, out of the composer's way. Phones have no room for it and
 * reach the same panel through the drawer. A new task's or factory's
 * `greeting` is not the start page, so it has none of its settings.
 */
function CustomizeStartPageButton(props: { readonly greeting: boolean }) {
  const { openSettings } = useSystemTabModalActions();
  const isMobile = useIsMobileViewport();
  if (props.greeting || isMobile || isMobileApp()) return null;
  return (
    <div className="absolute bottom-3 left-3 z-10">
      <TooltipWrapper
        label="Customize start page"
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          variant="muted"
          size="icon"
          aria-label="Customize start page"
          onClick={() => {
            // Appearance draws one area at a time and opens on Themes, so
            // the start page's settings are asked for by name - the same
            // request a settings search result makes.
            useSettingsSearchStore
              .getState()
              .requestReveal(
                "appearance",
                APPEARANCE.definitions.startPage.anchor,
              );
            openSettings({
              section: "appearance",
              resetToGeneral: false,
              tab: null,
              draft: null,
              hostId: null,
            });
          }}
        >
          <Palette className="size-3.5" />
        </Button>
      </TooltipWrapper>
    </div>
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
