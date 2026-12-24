import { holdTileSurfaceFade } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";

/**
 * Keeps a hidden record's layout up to date while the record rests.
 *
 * A resting record (`data-resting`, `StableTileSurfaceHost`) is skipped by the
 * browser: `content-visibility: hidden` holds its last layout and lays out
 * nothing that changes in it. A change in one therefore asks for a measuring
 * frame: the record is laid out in that frame's size step and rests again
 * before the frame is painted. Its size observers hear the new sizes there, as
 * those of a chat on screen do, so it returns with its first frame right.
 *
 * An engine ends no fade in content it skips, and the record would return in
 * its old colours. A record with fades in it therefore stays laid out until
 * they are over, and is measured once more. Laid out, what is in it could take
 * the focus or a find hit, so it holds a fade for that time, which makes it
 * `inert`. An animation without an end (a spinner) does not count, and goes on
 * from where it is.
 *
 * Only changes ask, so a record in which nothing changes is measured once,
 * after the switch that hid it is on screen.
 */

const CONTENT_CHANGES: MutationObserverInit = {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
};

/** The text size, the fonts and the theme are all written on `<html>`. */
const PAGE_CHANGES: MutationObserverInit = {
  attributes: true,
  attributeFilter: ["class", "style", "data-theme"],
};

interface RestingRecord {
  readonly element: HTMLElement;
  /** Those in the record, which its own observer and animations leave out. */
  readonly shadowRoots: Set<ShadowRoot>;
  /** Set while it stays laid out for its fades. */
  releaseFade: (() => void) | null;
}

const restingRecords = new Map<Element, RestingRecord>();
const asked = new Set<RestingRecord>();
const laidOut = new Set<RestingRecord>();
let frameAsked = false;

function askForMeasuringFrame(record: RestingRecord): void {
  asked.add(record);
  if (frameAsked) return;
  frameAsked = true;
  requestAnimationFrame(() => {
    frameAsked = false;
    measureInThisFrame();
  });
}

/**
 * Lays the asked records out in this frame's size step. The page's own size
 * answers first and opens them. The body, one step further down the tree,
 * answers in the next round, together with everything in the records and last
 * of them, because this observer is the newest: there they rest again.
 */
function measureInThisFrame(): void {
  if (asked.size === 0) return;
  const focused = document.activeElement;
  const sizeStep = new ResizeObserver((entries) => {
    if (entries.some(({ target }) => target === document.body)) {
      sizeStep.disconnect();
      returnFocus(focused);
      restAgain();
      return;
    }
    layOutAsked();
    sizeStep.observe(document.body);
  });
  sizeStep.observe(document.documentElement);
}

function layOutAsked(): void {
  for (const record of asked) {
    record.element.style.contentVisibility = "visible";
    laidOut.add(record);
    // Here and not once it rests: what is skipped is styled only when it is
    // shown, and the switch would pay for it.
    if (record.releaseFade !== null && fadesIn(record).length === 0) {
      releaseFade(record);
    }
  }
  asked.clear();
}

function releaseFade(record: RestingRecord): void {
  record.releaseFade?.();
  record.releaseFade = null;
}

/**
 * An effect that runs in the size step can focus a part of a record that is
 * laid out there. The element that had the focus gets it back.
 */
function returnFocus(focused: Element | null): void {
  const taken = document.activeElement;
  if (!(taken instanceof HTMLElement) || taken === focused) return;
  if (!Array.from(laidOut).some(({ element }) => element.contains(taken))) {
    return;
  }
  taken.blur();
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
}

function restAgain(): void {
  for (const record of laidOut) {
    const fades = fadesIn(record);
    if (fades.length === 0) {
      record.element.style.removeProperty("content-visibility");
    } else {
      void staysLaidOutFor(record, fades);
    }
  }
  laidOut.clear();
}

async function staysLaidOutFor(
  record: RestingRecord,
  fades: ReadonlyArray<Animation>,
): Promise<void> {
  record.releaseFade ??= holdTileSurfaceFade(record.element);
  await Promise.allSettled(fades.map(({ finished }) => finished));
  if (restingRecords.get(record.element) === record) {
    askForMeasuringFrame(record);
  }
}

function fadesIn({
  element,
  shadowRoots,
}: RestingRecord): ReadonlyArray<Animation> {
  return [element, ...shadowRoots].flatMap(runningToAnEnd);
}

/** Typed as always present in `lib.dom.d.ts`, but jsdom has no animations. */
interface MaybeAnimated {
  readonly getAnimations:
    | ((options: GetAnimationsOptions) => ReadonlyArray<Animation>)
    | undefined;
}

function runningToAnEnd(tree: MaybeAnimated): ReadonlyArray<Animation> {
  const animations = tree.getAnimations?.({ subtree: true }) ?? [];
  return animations.filter(
    (animation) =>
      animation.playState === "running" &&
      Number.isFinite(animation.effect?.getComputedTiming().endTime),
  );
}

/** Watches everything a resting record is laid out from, until the returned stop runs. */
function watchRestingRecord(record: RestingRecord): () => void {
  const { element, shadowRoots } = record;
  const ask = (): void => askForMeasuringFrame(record);
  const stopped = new AbortController();
  const { signal } = stopped;
  const contentChanges = new MutationObserver((mutations) => {
    // The record's own style holds its place, whose writer asks for itself
    // (`measureRestingTileSurface`), and what this module writes. Its `inert`
    // changes no size.
    const inside = mutations.filter(
      ({ target, attributeName }) =>
        target !== element ||
        (attributeName !== "style" && attributeName !== "inert"),
    );
    if (inside.length === 0) return;
    for (const { addedNodes } of inside) {
      for (const node of addedNodes) {
        if (node instanceof Element) watchShadowRootsOf(node);
      }
    }
    ask();
  });
  const watchTree = (tree: Element | ShadowRoot): void => {
    contentChanges.observe(tree, CONTENT_CHANGES);
    // A picture that arrives changes its size and no element.
    tree.addEventListener("load", ask, { capture: true, signal });
    tree.addEventListener("error", ask, { capture: true, signal });
    for (const { shadowRoot } of tree.querySelectorAll("*")) {
      watchShadowRoot(shadowRoot);
    }
  };
  const watchShadowRoot = (root: ShadowRoot | null): void => {
    if (root === null || shadowRoots.has(root)) return;
    shadowRoots.add(root);
    watchTree(root);
  };
  const watchShadowRootsOf = (added: Element): void => {
    watchShadowRoot(added.shadowRoot);
    for (const { shadowRoot } of added.querySelectorAll("*")) {
      watchShadowRoot(shadowRoot);
    }
  };
  watchTree(element);
  const pageChanges = new MutationObserver(ask);
  pageChanges.observe(document.documentElement, PAGE_CHANGES);
  if ("fonts" in document) {
    document.fonts.addEventListener("loadingdone", ask, { signal });
  }
  return () => {
    contentChanges.disconnect();
    pageChanges.disconnect();
    stopped.abort();
  };
}

/**
 * Keeps `element`, a record that rests from this commit on, up to date until
 * the returned stop runs. Nothing is watched or measured in the frame that
 * shows the switch; the first measuring frame, the one after it, takes in
 * whatever changed until then.
 */
export function restTileSurface(element: HTMLElement): () => void {
  const record: RestingRecord = {
    element,
    shadowRoots: new Set(),
    releaseFade: null,
  };
  let stopWatching = (): void => undefined;
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      stopWatching = watchRestingRecord(record);
      restingRecords.set(element, record);
      asked.add(record);
      measureInThisFrame();
    });
  });
  return () => {
    cancelAnimationFrame(frame);
    stopWatching();
    restingRecords.delete(element);
    asked.delete(record);
    laidOut.delete(record);
    releaseFade(record);
    element.style.removeProperty("content-visibility");
  };
}

/** Asks for a measuring frame after `element` was given a new size, if it rests. */
export function measureRestingTileSurface(element: HTMLElement): void {
  const record = restingRecords.get(element);
  if (record !== undefined) askForMeasuringFrame(record);
}
