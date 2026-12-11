import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

/**
 * How long this window must stay unseen before its resources streams are
 * suspended.
 *
 * Suspending and resuming is not free: the return re-subscribes every stream
 * in the window, and the host takes a sample at once and a follow-up a second
 * later. For a cycle of V s seen and H s hidden, the host's census count per
 * cycle is (V + H) / 5 with the streams kept open, and (V + 10) / 5 + 2 with
 * them suspended after this grace, so a hide breaks even at 20 s and saves
 * beyond it, while a shorter one - switching to another app and back - keeps
 * every stream as it was.
 */
export const RESOURCES_SUSPEND_GRACE_MS = 10_000;

/**
 * Whether this window's resources streams are suspended: true once the window
 * has been unseen (`isDocumentVisible`) for {@link RESOURCES_SUSPEND_GRACE_MS}.
 *
 * "Unseen" is what `isDocumentVisible` reports: minimised or hidden anywhere,
 * covered or on another Space on macOS. A window that is visible but has lost
 * focus is seen. On Windows and Linux a covered window reads as seen, and on
 * macOS a window whose browser tile keeps background throttling off (a WebRTC
 * video plane) reads as seen while covered: there only minimise and hide
 * suspend.
 *
 * One timer, armed when the window goes unseen and cleared when it is seen
 * again. A return inside the grace changes nothing; only a return after a
 * suspension resumes.
 */
let suspended = false;
let graceTimer: number | null = null;
let installed = false;
const listeners = new Set<() => void>();

function apply(): void {
  if (isDocumentVisible()) {
    if (graceTimer !== null) {
      window.clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (suspended) {
      suspended = false;
      notify();
    }
    return;
  }
  if (suspended || graceTimer !== null) return;
  graceTimer = window.setTimeout(() => {
    graceTimer = null;
    if (isDocumentVisible()) return;
    suspended = true;
    notify();
  }, RESOURCES_SUSPEND_GRACE_MS);
}

function notify(): void {
  for (const listener of listeners) listener();
}

function install(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  subscribeDocumentVisibility(apply);
  apply();
}

export function areResourcesSuspended(): boolean {
  install();
  return suspended;
}

/** Hears each suspend and resume edge; returns its unsubscribe. */
export function subscribeResourcesSuspension(listener: () => void): () => void {
  install();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
