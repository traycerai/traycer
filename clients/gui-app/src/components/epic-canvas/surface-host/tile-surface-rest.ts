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
 * An engine draws no fade on in content it skips, so the record would return
 * with one frame in its old colours, and a change that comes during a fade
 * would start from there. Each fade is therefore noted before the record
 * rests, and set on by the time gone since: in every frame until one ends,
 * which measures the record again, and whenever the record is laid out. An
 * animation without an end (a spinner) goes on from where it is. `finish` of an
 * animation arrives at its end; `transitionend` and `animationend`, which a
 * browser sends for drawn content only, arrive when the record is back.
 *
 * Only changes ask, so a record in which nothing changes or fades is measured
 * once, after the switch that hid it is on screen, and takes no frame after.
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

/** An animation with an end, as it stood when the record last came to rest. */
interface NotedFade {
  readonly animation: Animation;
  readonly time: number;
  readonly endTime: number;
  readonly notedAt: number;
}

interface RestingRecord {
  readonly element: HTMLElement;
  /** Those in the record, which its own observer and animations leave out. */
  readonly shadowRoots: Set<ShadowRoot>;
  fades: ReadonlyArray<NotedFade>;
  /** The next frame that sets `fades` on, while there are any. */
  fadesFrame: number;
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
    setFadesOn(record);
    record.element.style.contentVisibility = "visible";
    laidOut.add(record);
  }
  asked.clear();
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
    // Before it rests: Chrome ends every fade that is looked up in content it
    // skips.
    noteFades(record);
    record.element.style.removeProperty("content-visibility");
  }
  laidOut.clear();
}

function noteFades(record: RestingRecord): void {
  record.fades = [record.element, ...record.shadowRoots]
    .flatMap(runningToAnEnd)
    .map((animation) => ({
      animation,
      time: Number(animation.currentTime),
      endTime: Number(animation.effect?.getComputedTiming().endTime),
      notedAt: pageTime(),
    }));
  cancelAnimationFrame(record.fadesFrame);
  if (record.fades.length > 0) setFadesOnInNextFrame(record);
}

/**
 * Lays nothing out. It is for a part of the app that reads a size in the record
 * in the instant something there changes: that read has the engine style the
 * change, and a fade that turns back does so from where it stands.
 */
function setFadesOnInNextFrame(record: RestingRecord): void {
  record.fadesFrame = requestAnimationFrame(() => {
    if (record.fades.some((fade) => timeReached(fade) >= fade.endTime)) {
      askForMeasuringFrame(record);
      return;
    }
    setFadesOn(record);
    setFadesOnInNextFrame(record);
  });
}

function timeReached({ time, notedAt }: NotedFade): number {
  return time + pageTime() - notedAt;
}

/** Sets each noted fade to where it would be had the record been drawn. */
function setFadesOn(record: RestingRecord): void {
  for (const fade of record.fades) {
    const { animation, endTime } = fade;
    // A fade that was dropped since has no time, and stays dropped.
    if (animation.currentTime === null) continue;
    const reached = timeReached(fade);
    if (reached >= endTime) {
      animation.finish();
      continue;
    }
    // Chrome counts a fade on that it does not draw, and draws nothing new for
    // the time it counts already. So the fade is first set to another time, and
    // asked for its timing, which makes the engine work that out.
    animation.currentTime = reached - 1;
    animation.effect?.getComputedTiming();
    animation.currentTime = reached;
  }
}

function pageTime(): number {
  return Number(document.timeline.currentTime);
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
      animation.timeline === document.timeline &&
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
    // (`measureRestingTileSurface`), and what this module writes.
    const inside = mutations.filter(
      ({ target, attributeName }) =>
        target !== element || attributeName !== "style",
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
    fades: [],
    fadesFrame: 0,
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
    cancelAnimationFrame(record.fadesFrame);
    setFadesOn(record);
    element.style.removeProperty("content-visibility");
  };
}

/** Asks for a measuring frame after `element` was given a new size, if it rests. */
export function measureRestingTileSurface(element: HTMLElement): void {
  const record = restingRecords.get(element);
  if (record !== undefined) askForMeasuringFrame(record);
}
