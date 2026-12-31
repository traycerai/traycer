/**
 * The direct-flush geometry coordinator used
 * in place of `ResizeObserver -> requestAnimationFrame`.
 *
 * ONE shared `ResizeObserver` for the host root and every registered slot.
 * Its callback applies every registered rect DIRECTLY - synchronously, in
 * the same task, no `requestAnimationFrame` hop - because `document.hidden`
 * is `true` in the automated renderer and a prior live investigation
 * established that rAF never services a state mirror there. Resize
 * observation already fires after layout and before paint; scheduling rAF
 * from that callback would push the record-box write a full rendering
 * opportunity late during a continuous divider drag, and can stall
 * indefinitely in that hidden renderer.
 *
 * A delivery that reports the host root recomputes EVERY registered rect: a
 * host-root move (a real `TopLevelTabHost` resize, e.g. a sidebar toggle)
 * moves every live record, not just the slot that happened to report in that
 * batch. Otherwise it reads only the slots the batch reports and the ones it
 * was asked for (`requestTileSurfaceGeometryPass`): by a show, and by a
 * remeasure that met a slot without area. A slot whose box did not change is
 * not read. A move that changes no size anywhere is reported by the layout
 * that makes it (`remeasureTileSurfaceGeometry`).
 * `getBoundingClientRect()` is read fresh for both the host and the slot at
 * apply time rather than trusted from the RO entry -
 * `ResizeObserverEntry.contentRect` only carries size, never position.
 *
 * Writing an absolutely positioned record does not resize its OWN observed
 * slot (the record is not a descendant of the slot), so applying rects
 * directly here cannot re-trigger this same observer in a feedback loop.
 *
 * Registration is callback-ref driven (a synchronous initial measurement on
 * attach, matching the design's structural-transfer requirement) and
 * StrictMode-safe by construction: every register call creates a fresh
 * registration object, and its own unregister closure only ever removes
 * that EXACT object (`registrations.get(key) === registration`), so a stale
 * cleanup from an earlier registration can never clobber a newer one that
 * has already replaced it - the same compare-before-clear discipline
 * the geometry scheduler needed for its own StrictMode replay.
 *
 * A same-key re-registration unobserves the
 * DISPLACED element before observing the new one, at replacement time -
 * the identity-guarded cleanup above correctly refuses to remove the new
 * mapping entry, but that guard alone left the old element observed
 * forever (its own late cleanup skips `unobserve` along with the deletion
 * it correctly declines). Repeated structural transfers would otherwise
 * retain every detached source element in the shared observer's target set
 * and pay a redundant all-record recompute pass per stale target.
 */

export interface TileSurfaceRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Whether a record can draw in `rect`: a slot without a box reports 0x0. */
export function isUsableTileSurfaceRect(rect: TileSurfaceRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

type TileSurfaceRectListener = (rect: TileSurfaceRect) => void;

interface SlotRegistration {
  readonly key: string;
  readonly slotElement: Element;
  readonly onRect: TileSurfaceRectListener;
}

let hostRegistration: { readonly element: Element } | null = null;
const slotRegistrations = new Map<string, SlotRegistration>();
let sharedObserver: ResizeObserver | null = null;
let passSentinel: HTMLElement | null = null;
let passRequested = false;
const passKeys = new Set<string>();

function ensureSharedObserver(): ResizeObserver {
  if (sharedObserver === null) {
    sharedObserver = new ResizeObserver(applyObservedRects);
  }
  return sharedObserver;
}

function applyObservedRects(entries: readonly ResizeObserverEntry[]): void {
  const requested = new Set(passKeys);
  passKeys.clear();
  passRequested = false;
  const resized = new Set(entries.map((entry) => entry.target));
  if (hostRegistration !== null && resized.has(hostRegistration.element)) {
    applyRegisteredRects(slotRegistrations.values());
    return;
  }
  applyRegisteredRects(
    Array.from(slotRegistrations.values()).filter(
      (registration) =>
        resized.has(registration.slotElement) ||
        requested.has(registration.key),
    ),
  );
}

function relativeRect(slotRect: DOMRect, hostRect: DOMRect): TileSurfaceRect {
  return {
    left: slotRect.left - hostRect.left,
    top: slotRect.top - hostRect.top,
    width: slotRect.width,
    height: slotRect.height,
  };
}

function applyRect(registration: SlotRegistration): void {
  if (hostRegistration === null) return;
  const hostRect = hostRegistration.element.getBoundingClientRect();
  registration.onRect(
    relativeRect(registration.slotElement.getBoundingClientRect(), hostRect),
  );
}

interface MeasuredSlot {
  readonly registration: SlotRegistration;
  readonly rect: TileSurfaceRect;
}

/**
 * Reads the host and every given slot, all of them BEFORE the caller delivers
 * any rect. A listener writes its record's box, so a read after that write
 * would lay the document out again - once per slot - where reading first costs
 * at most the one layout the first read needs, and none inside a
 * ResizeObserver callback, which runs on a document already laid out.
 */
function measureSlots(
  registrations: Iterable<SlotRegistration>,
): ReadonlyArray<MeasuredSlot> {
  if (hostRegistration === null) return [];
  const hostRect = hostRegistration.element.getBoundingClientRect();
  return Array.from(registrations, (registration) => ({
    registration,
    rect: relativeRect(
      registration.slotElement.getBoundingClientRect(),
      hostRect,
    ),
  }));
}

function applyRegisteredRects(registrations: Iterable<SlotRegistration>): void {
  for (const { registration, rect } of measureSlots(registrations)) {
    registration.onRect(rect);
  }
}

/**
 * Re-reads every registered slot's rect right now, outside any observer
 * callback. The shared `ResizeObserver` only fires on a SIZE change, so a
 * layout change that moves a slot without resizing it - "Reverse views" on
 * a top-level split, which swaps the two panes' `left` offsets while each
 * keeps its own width - never reaches the observer on its own,
 * and every hosted body stays painted at its pre-move rect while the pane
 * chrome around it (tab strip, sidebar) has already moved. The layout that
 * performs such a move calls this after commit, from a layout effect, so the
 * rects it reads are the post-move ones.
 *
 * A slot without area is not delivered here but read again in this frame's own
 * delivery. The caller runs in the middle of a commit, and there 0x0 has two
 * meanings: a pane that was collapsed, whose record must be cleared, and a
 * task that this commit hides, whose record must keep its box. The record tells
 * them apart by whether it is shown, and a slot says that in a layout effect of
 * its own, which can come after this one: tasks run theirs in the order of the
 * tab strip. Delivered too early, 0x0 lays the whole transcript of the chat
 * being left out at no width, and again at its own on return.
 *
 * It is asked for and not skipped, because the observer may have nothing to
 * report: a slot it last saw at 0x0 that gets an area and loses it again before
 * it next looks has not changed. The area was delivered at once, so the record
 * would stay over the neighbouring panes.
 */
export function remeasureTileSurfaceGeometry(): void {
  for (const { registration, rect } of measureSlots(
    slotRegistrations.values(),
  )) {
    if (isUsableTileSurfaceRect(rect)) registration.onRect(rect);
    else requestTileSurfaceGeometryPass(registration.key);
  }
}

/**
 * Asks for `key`'s slot to be read in the coming ResizeObserver delivery -
 * after this frame's layout and before its paint - without reading layout now.
 * It resizes the pass sentinel, which the shared observer watches, so the
 * delivery happens even when no slot changes size: a slot that was 0x0 under
 * a hidden ancestor and is still 0x0 once shown is reported only this way.
 * Several requests before one delivery resize the sentinel once.
 */
export function requestTileSurfaceGeometryPass(key: string): void {
  passKeys.add(key);
  if (passSentinel === null || passRequested) return;
  passRequested = true;
  passSentinel.style.width = passSentinel.style.width === "1px" ? "0px" : "1px";
}

/** Registers the element `requestTileSurfaceGeometryPass` resizes. */
export function registerTileSurfaceGeometryPassSentinel(
  element: HTMLElement,
): () => void {
  passSentinel = element;
  passRequested = false;
  passKeys.clear();
  ensureSharedObserver().observe(element);
  return () => {
    if (passSentinel === element) {
      sharedObserver?.unobserve(element);
      passSentinel = null;
    }
  };
}

/**
 * Reads one registered slot's rect now and delivers it, as registration does.
 * For a record whose body has not mounted yet: its first usable rect opens the
 * mount in the same commit.
 */
export function remeasureTileSurfaceGeometrySlot(key: string): void {
  const registration = slotRegistrations.get(key);
  if (registration !== undefined) applyRect(registration);
}

/**
 * Registers the plane's own root element as the coordinate origin every
 * slot rect is reported relative to. Exactly one host element is expected
 * live at a time; a later register replaces the origin outright (the
 * unregister closure only clears it if it is still the one that set it).
 */
export function registerTileSurfaceGeometryHost(element: Element): () => void {
  if (hostRegistration !== null) {
    ensureSharedObserver().unobserve(hostRegistration.element);
  }
  const registration = { element };
  hostRegistration = registration;
  ensureSharedObserver().observe(element);
  applyRegisteredRects(slotRegistrations.values());
  return () => {
    if (hostRegistration === registration) {
      sharedObserver?.unobserve(element);
      hostRegistration = null;
    }
  };
}

/**
 * Registers a slot element (a `ReadyTileSurfaceEnvironment.services.geometryAnchorElement`)
 * to report its host-relative rect to `onRect` - synchronously once on
 * registration, then on every subsequent layout change, directly in the RO
 * callback. `key` is the owning record's stable identity (its `instanceId`)
 * so a structural transfer's destination-slot registration cannot be
 * confused with a still-draining source-slot registration for a different
 * record.
 */
export function registerTileSurfaceGeometrySlot(
  key: string,
  slotElement: Element,
  onRect: TileSurfaceRectListener,
): () => void {
  const previous = slotRegistrations.get(key);
  if (previous !== undefined) {
    ensureSharedObserver().unobserve(previous.slotElement);
  }
  const registration: SlotRegistration = { key, slotElement, onRect };
  slotRegistrations.set(key, registration);
  ensureSharedObserver().observe(slotElement);
  applyRect(registration);
  return () => {
    if (slotRegistrations.get(key) === registration) {
      sharedObserver?.unobserve(slotElement);
      slotRegistrations.delete(key);
    }
  };
}

export function resetTileSurfaceGeometryCoordinatorForTesting(): void {
  if (sharedObserver !== null) sharedObserver.disconnect();
  sharedObserver = null;
  hostRegistration = null;
  passSentinel = null;
  passRequested = false;
  passKeys.clear();
  slotRegistrations.clear();
}
