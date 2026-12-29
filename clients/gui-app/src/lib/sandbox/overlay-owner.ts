import { useLayoutEffect, useSyncExternalStore } from "react";

/**
 * The one top-layer surface a window may show: a fullscreen MCP App, or an
 * expanded artifact (`components/artifacts/artifact-expansion.tsx`).
 *
 * - **Blockers.** Approvals, download and link confirmations, dialogs outside
 *   the claimant's surface and composer focus prevent or end either claim.
 *   A pending interview blocks only MCP Apps. The reader may need to inspect
 *   an artifact to answer the question.
 * - **One claim.** A second claim while one is held is refused, and the
 *   surface that asked keeps its current mode. So two artifacts, or an
 *   artifact and an app, can never be expanded at once.
 *
 * While the claim is held the transcript row behind it is kept mounted by the
 * virtualized list ({@link useFullscreenPinnedRowKeys}): unmounting it would
 * destroy the app's document, and would take an expanded artifact's surface
 * down with its row. A row can also be held with no claim at all
 * ({@link holdTranscriptRow}): a comment draft's composer is the only copy of
 * the reader's unsent text, and it outlasts the claim when a blocker lowers
 * the surface it was written in.
 */

export type FullscreenClaim = {
  /** Drops the surface back to inline. Called when the claim is yielded. */
  readonly exit: () => void;
  /** The transcript row (message id) to keep mounted, if known. */
  readonly pinnedRowKey: string | null;
} & (
  | { readonly kind: "app" }
  | {
      readonly kind: "artifact";
      /** Nested dialogs such as the canvas Pages popover belong to the artifact. */
      readonly surface: () => HTMLElement | null;
    }
);

const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';
const COMPOSER_SELECTOR = "[data-composer-editor]";
const NO_PINNED_ROWS: readonly string[] = [];

let current: FullscreenClaim | null = null;
let pinnedRowKeys: readonly string[] = NO_PINNED_ROWS;
let stopWatching: (() => void) | null = null;
const blockers = new Set<object>();
let appBlockers = 0;
const heldRows = new Map<object, string>();
const listeners = new Set<() => void>();

function emit(): void {
  const keys = new Set(heldRows.values());
  const claimed = current?.pinnedRowKey ?? null;
  if (claimed !== null) keys.add(claimed);
  pinnedRowKeys = keys.size === 0 ? NO_PINNED_ROWS : [...keys];
  for (const listener of listeners) listener();
}

/**
 * The transcript row `element` sits in, by the LIST key, so a long turn drawn
 * as several items names the one the element is in. `null` outside the
 * transcript (a tile).
 */
export function transcriptRowKeyOf(element: Element | null): string | null {
  const row = element?.closest("[data-message-id]") ?? null;
  return (
    row?.getAttribute("data-row-key") ??
    row?.getAttribute("data-message-id") ??
    null
  );
}

/**
 * Keep the transcript row `key` mounted until the returned release runs,
 * whatever holds the top layer. Releasing twice is harmless.
 */
export function holdTranscriptRow(key: string): () => void {
  const token = {};
  heldRows.set(token, key);
  emit();
  return () => {
    if (heldRows.delete(token)) emit();
  };
}

/**
 * A closed, hidden or inert dialog — or one inside a hidden or inert ancestor
 * (such as a background keep-alive pane) — is not on screen and does not block
 * fullscreen. `aria-hidden` is deliberately NOT excluded: Radix Select inside
 * an open Dialog runs `hideOthers`, which marks the still-open Dialog
 * `aria-hidden="true"`. `data-state="closed"` and
 * `data-overlay-surface="closed"` are checked on the dialog element itself so
 * an open modal cannot be masked by an ancestor attribute.
 */
function isActiveDialog(dialog: Element): boolean {
  if (
    dialog.getAttribute("data-state") === "closed" ||
    dialog.getAttribute("data-overlay-surface") === "closed"
  ) {
    return false;
  }
  return dialog.closest("[hidden], [inert]") === null;
}

/** An open dialog that `surface` does not contain. `contains` counts itself. */
function dialogOpenOutside(surface: HTMLElement | null): boolean {
  return Array.from(document.querySelectorAll(DIALOG_SELECTOR)).some(
    (dialog) =>
      isActiveDialog(dialog) && (surface === null || !surface.contains(dialog)),
  );
}

/**
 * Blurs a focused composer editor only when focus in it is the sole reason a
 * claim for `surface` is refused (no held blockers, no active dialog outside
 * `surface`). On iOS / WebKit, tapping Expand does not blur a focused editor
 * before `click` runs; checking other blockers first keeps focus and typed
 * text intact whenever an approval or outside dialog would refuse the raise.
 */
export function blurComposerIfSoleBlocker(
  surface: HTMLElement | null,
): boolean {
  if (!composerFocused() || blockers.size > 0 || dialogOpenOutside(surface)) {
    return false;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  active.blur();
  return true;
}

function composerFocused(): boolean {
  const active = document.activeElement;
  return active !== null && active.closest(COMPOSER_SELECTOR) !== null;
}

function isFullscreenBlockedOutside(surface: HTMLElement | null): boolean {
  return blockers.size > 0 || dialogOpenOutside(surface) || composerFocused();
}

/** App confirmations are siblings of the app, so every dialog blocks it. */
export function isAppFullscreenBlocked(): boolean {
  return appBlockers > 0 || isFullscreenBlockedOutside(null);
}

function surfaceOf(claim: FullscreenClaim): HTMLElement | null {
  return claim.kind === "artifact" ? claim.surface() : null;
}

/**
 * The surface raised over the task right now, when its claim named one. Keys
 * pressed while it is up are its own: what sits behind it is inert.
 */
/** Whether anything, an artifact or an app, holds fullscreen now. */
export function hasFullscreenClaim(): boolean {
  return current !== null;
}

export function fullscreenSurface(): HTMLElement | null {
  return current === null ? null : surfaceOf(current);
}

function watch(): () => void {
  const observer = new MutationObserver(() => {
    const claim = current;
    if (claim === null) return;
    if (dialogOpenOutside(surfaceOf(claim))) yieldFullscreen();
  });
  // `role`, `hidden`, `inert`, `data-state` and `data-overlay-surface` too: a
  // primitive or hand-rolled drawer may open a mounted dialog in place rather
  // than adding a node.
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "role",
      "hidden",
      "inert",
      "data-state",
      "data-overlay-surface",
    ],
  });
  const onFocusIn = (event: FocusEvent): void => {
    const target = event.target;
    if (target instanceof Element && target.closest(COMPOSER_SELECTOR)) {
      yieldFullscreen();
    }
  };
  document.addEventListener("focusin", onFocusIn, true);
  return () => {
    observer.disconnect();
    document.removeEventListener("focusin", onFocusIn, true);
  };
}

/**
 * `true` when the claim now holds fullscreen; `false` when another does or
 * something that needs the reader is up.
 */
export function claimFullscreen(claim: FullscreenClaim): boolean {
  if (current === claim) return true;
  if (current !== null) return false;
  const blocked =
    claim.kind === "app"
      ? isAppFullscreenBlocked()
      : isFullscreenBlockedOutside(claim.surface());
  if (blocked) return false;
  current = claim;
  stopWatching = watch();
  emit();
  return true;
}

/** The claim's holder left fullscreen itself (or unmounted). */
export function releaseFullscreen(claim: FullscreenClaim): void {
  if (current !== claim) return;
  current = null;
  stopWatching?.();
  stopWatching = null;
  emit();
}

/** Something needs the reader: whichever app is fullscreen drops to inline. */
export function yieldFullscreen(): void {
  const claim = current;
  if (claim === null) return;
  releaseFullscreen(claim);
  claim.exit();
}

/**
 * Hold fullscreen off until the returned release runs: any claim ends now and
 * none is admitted meanwhile. Releasing twice is harmless.
 */
export function holdFullscreenBlocker(): () => void {
  const token = {};
  blockers.add(token);
  yieldFullscreen();
  return () => {
    blockers.delete(token);
  };
}

/** Holds a blocker for as long as `needsReader` is true. */
export function useFullscreenBlocker(needsReader: boolean): void {
  // Layout, not passive: the block starts in the commit that shows the UI.
  useLayoutEffect(() => {
    if (!needsReader) return;
    return holdFullscreenBlocker();
  }, [needsReader]);
}

/** Several mounted chats can have unanswered questions at the same time. */
export function useAppFullscreenBlocker(active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return;
    appBlockers += 1;
    if (current?.kind === "app") yieldFullscreen();
    return () => {
      appBlockers -= 1;
    };
  }, [active]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Runs `run` once no surface is raised: at once, or when the one up now
 * lowers, unless the returned stop ran first.
 */
export function onceNothingRaised(run: () => void): () => void {
  if (current === null) {
    run();
    return () => undefined;
  }
  const stop = subscribe(() => {
    if (current !== null) return;
    stop();
    run();
  });
  return stop;
}

function getPinnedRowKeys(): readonly string[] {
  return pinnedRowKeys;
}

/** The transcript rows the list must keep mounted. Stable while unchanged. */
export function useFullscreenPinnedRowKeys(): readonly string[] {
  return useSyncExternalStore(subscribe, getPinnedRowKeys, getPinnedRowKeys);
}
