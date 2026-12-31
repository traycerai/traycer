import { flushSync } from "react-dom";
import { aNativeTileIsPresented } from "@/lib/browser-view/tiles/tile-rect-registry";
import type {
  LayoutDockMode,
  LayoutEditorEntryMethod,
} from "@/stores/layout/layout-editor-store";

// runLayoutEditorMotion guards entry and exit. The shell reflows once.
// Compositing snapshots avoids reflowing text mid-transition. On exit,
// object-fit: cover can enlarge the narrower snapshot.
// On fallback, keep session state until any CSS inspector slide-out ends.

/**
 * Set on `:root` for the life of a transition, so the stylesheet can name
 * exactly two groups and un-name them again. The names are deliberately not
 * permanent: a `view-transition-name` that outlives its transition joins every
 * LATER one, and the app column is on screen for the whole session.
 *
 * Two tokens, the phase and the dock side (L-66), because the exit's shell
 * snapshot grows where the entry's shrinks and the stylesheet has to be able to
 * treat them differently. Token-matched with `~=`, never `=`.
 */
const TRANSITION_ATTRIBUTE = "data-layout-transition";

const EXITING_ATTRIBUTE = "data-exiting";

/**
 * The inspector that arrived inside a view transition, whose snapshot has
 * already played the slide. Stamped before the new state is captured and never
 * taken off: the panel's own `layout-inspector-in` would otherwise start the
 * moment the transition ends and replay an arrival the user just watched
 * (G2-01).
 */
const ENTERED_ATTRIBUTE = "data-entered";

/**
 * `flushSync` with nothing of its own to do, which is how the fallback entry
 * lands the work the door has already scheduled before it begins the session:
 * `flushSync` flushes every pending root, not only what its callback writes.
 */
function noop(): void {
  return undefined;
}

let runningTransition: ViewTransition | null = null;

let inspectorNode: HTMLElement | null = null;

export interface LayoutEditorMotionInput {
  readonly phase: "enter" | "exit";
  readonly entry: LayoutEditorEntryMethod;
  readonly dockMode: LayoutDockMode;
  /**
   * The session change itself - beginning or ending a session. It runs exactly
   * once on every path, inside the transition where there is one, so a guard
   * or a failed transition changes the motion and never the outcome.
   */
  readonly apply: () => void;
}

/**
 * Accept the inspector ref from layout-editor.tsx. Querying by selector
 * would couple this module to component markup without a type check.
 */
export function setLayoutInspectorNode(node: HTMLElement | null): void {
  inspectorNode = node;
}

/**
 * Both reduced-motion gates, which the editor honours together:
 * the OS media query, and the app's own "Panel animations" switch, which
 * `theme-applier.ts` mirrors onto `<html data-reduce-panel-motion>`.
 */
export function prefersReducedMotion(): boolean {
  return (
    document.documentElement.hasAttribute("data-reduce-panel-motion") ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Whether the door is mid-flight right now.
 *
 * Read by the gestures that must not start against a shell that is still
 * moving: during a View Transition the app column on screen is a SNAPSHOT, so
 * a drag armed against it would measure boxes that are not where the real
 * elements are about to be.
 */
export function layoutTransitionRunning(): boolean {
  return document.documentElement.hasAttribute(TRANSITION_ATTRIBUTE);
}

export function runLayoutEditorMotion(input: LayoutEditorMotionInput): void {
  // A re-open inside the previous session's slide-out. `endSession` flushes
  // the pending teardown, so the new session begins in this same task and
  // React never unmounts the panel - which is still wearing the exit
  // attribute, and would sit at `translateX(100%)` for the rest of the
  // animation before sliding back in. The pending `finish()` then
  // removes an attribute that is already gone.
  if (input.phase === "enter")
    inspectorNode?.removeAttribute(EXITING_ATTRIBUTE);
  const startViewTransition = viewTransitionStarter();
  if (startViewTransition === undefined || !shellTransitionAllowed(input)) {
    if (input.phase === "enter") {
      // Nothing is gliding here, so `apply` would otherwise run in the very
      // task the door called it from - ahead of the commit for the work the
      // door has already scheduled, which on the way in is the sample tab's
      // activation. Regions register in the draw that `beginSession` causes.
      // With the activation uncommitted, that draw can still find the OUTGOING
      // surface shown and register that tab's instances for a commit; a
      // deep-link target then rings a node in the tab being hidden.
      // Landing that commit first is what the transition path gets
      // for free by running a frame later.
      flushSync(noop);
      input.apply();
    } else slideInspectorOut(input.apply);
    return;
  }
  const root = document.documentElement;
  root.setAttribute(TRANSITION_ATTRIBUTE, `${input.phase} ${input.dockMode}`);
  const transition = startViewTransition(() => {
    // The old state is captured before this callback and the new state when it
    // returns, so the React commit has to land INSIDE it: without `flushSync`
    // the store write would render on a later task and both snapshots would be
    // the same picture.
    flushSync(input.apply);
    // That commit is what mounted the panel, so its node is in hand here - and
    // the stamp lands before the new state is captured, which is what keeps the
    // snapshot the panel at rest.
    if (input.phase === "enter") {
      inspectorNode?.setAttribute(ENTERED_ATTRIBUTE, "1");
    }
  });
  runningTransition = transition;
  // `finished` rejects when the update callback throws and fulfils when the
  // transition is skipped, and the names have to come off on both: a name left
  // behind would put the app column in the next transition's snapshot, and the
  // next transition may be the one that is guarded off.
  //
  // Only for the transition that is still the current one, though. Starting a
  // second one skips the first, so a close within the entry's own 220ms would
  // otherwise un-name the groups the close itself is about to capture.
  void transition.finished
    .catch(() => undefined)
    .finally(() => {
      if (runningTransition !== transition) return;
      runningTransition = null;
      root.removeAttribute(TRANSITION_ATTRIBUTE);
    });
}

/**
 * Native tiles paint outside the page and would stay still during a
 * transition. A floating inspector causes no shell reflow to animate.
 * Respect both reduced-motion settings and give keyboard users immediate
 * entry without requiring them to follow a visual transition.
 */
function shellTransitionAllowed(input: LayoutEditorMotionInput): boolean {
  return (
    input.entry === "pointer" &&
    input.dockMode !== "float" &&
    !prefersReducedMotion() &&
    !aNativeTileIsPresented()
  );
}

/**
 * Hold the session open until the inspector has slid out, then hand over.
 *
 * The inspector's body is session state, so ending the session first and
 * animating afterwards would slide out an inspector that had already snapped
 * back to the empty index. The stylesheet decides whether there is anything to
 * wait for - under either reduced-motion gate the exit animation is `none`, so
 * there are no animations to collect and the teardown is immediate.
 */
function slideInspectorOut(apply: () => void): void {
  const inspector = inspectorNode;
  if (inspector === null) {
    apply();
    return;
  }
  inspector.setAttribute(EXITING_ATTRIBUTE, "1");
  const finish = (): void => {
    inspector.removeAttribute(EXITING_ATTRIBUTE);
    apply();
  };
  // Read after the attribute lands: `getAnimations()` flushes pending style,
  // so the exit animation the attribute just started is in the answer.
  const animations = elementAnimations(inspector);
  if (animations.length === 0) {
    finish();
    return;
  }
  // `allSettled`, because an animation cancelled by its node going away
  // rejects, and a cancelled exit still has to end the session.
  void Promise.allSettled(
    animations.map((animation) => animation.finished),
  ).then(finish);
}

/**
 * lib.dom.d.ts requires both APIs, but jsdom lacks them and webviews
 * before Chrome 111 lack startViewTransition. Model them as optional so
 * the type checker allows runtime guards.
 */
interface DocumentMaybeWithViewTransitions {
  readonly startViewTransition:
    | ((callback: () => void) => ViewTransition)
    | undefined;
}

interface ElementMaybeWithAnimations {
  readonly getAnimations: (() => ReadonlyArray<Animation>) | undefined;
}

function viewTransitionStarter():
  | ((callback: () => void) => ViewTransition)
  | undefined {
  const doc: DocumentMaybeWithViewTransitions = document;
  const start = doc.startViewTransition;
  return start === undefined ? undefined : start.bind(document);
}

function elementAnimations(element: HTMLElement): ReadonlyArray<Animation> {
  const node: ElementMaybeWithAnimations = element;
  return node.getAnimations?.() ?? [];
}
