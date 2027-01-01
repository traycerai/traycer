import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useReducedMotion } from "@/lib/animation/status-animation-clock";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * The one gate a transient, React-rendered animation asks before it runs.
 *
 * 1. The shared status clock's live OS preference. The media query alone
 *    cannot account for the app switch.
 * 2. The app's own "Panel animations" switch (`theme-library-store`), which
 *    `theme-applier.ts` mirrors onto `<html data-reduce-panel-motion>` for
 *    the stylesheet and which `usePanelAnimationDuration` and
 *    `lib/layout/editor-motion.ts` already combine with the OS query. This
 *    hook is the boolean form of the same pairing: the duration hook answers
 *    "how long", which a slider can legitimately set to 0, and cannot say
 *    whether motion is wanted at all.
 * 3. Pane visibility. `TopLevelTabHost` keeps inactive tabs mounted under
 *    `display: none`, and an animation in a pane that cannot paint is the
 *    exact always-on cost `status-animation-clock.ts` exists to avoid.
 *
 * Read usePanelAnimationDuration separately when timing matters.
 */
export function useMotionEnabled(): boolean {
  const paneVisible = usePaneVisible();
  return useMotionPreference() && paneVisible;
}

/**
 * The first two of {@link useMotionEnabled}'s three, for a caller that asks
 * for its pane's visibility itself, and only while it has something to move.
 */
export function useMotionPreference(): boolean {
  const reducedMotion = useReducedMotion();
  const panelAnimations = useThemeLibraryStore(
    (state) => state.panelAnimations,
  );
  return !reducedMotion && panelAnimations;
}
