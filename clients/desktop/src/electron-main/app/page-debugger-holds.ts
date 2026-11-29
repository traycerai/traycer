import { describeLogError, log } from "./logger";

/** A page's debugger as these holds use it; Electron's `Debugger` is one. */
export interface HoldableDebugger {
  isAttached(): boolean;
  attach(protocolVersion: string): void;
  detach(): void;
  on(event: "detach", listener: () => void): unknown;
}

/**
 * One user's claim on a window page's debugger. The page stays attached while
 * any claim is held, so no user detaches it under another.
 */
export interface PageDebuggerHold {
  /**
   * Attaches again after something outside these holds detached the page
   * (DevTools opening, the page going away). False when that fails.
   */
  ensureAttached(): boolean;
  release(): void;
}

interface Holds {
  count: number;
  /** The current attachment was made here, so the last release detaches it. */
  attachedHere: boolean;
}

/**
 * The main-process users of a window page's debugger: the agent focus guard
 * and the JS heap measurement. Neither refuses, or detaches under, the other.
 * Only the measurement toggles session-wide state (worker auto-attach), and
 * the guard sends nothing that depends on it.
 */
const holdsByDebugger = new WeakMap<HoldableDebugger, Holds>();

/** Attached, but not by these holds: whose sessions it carries is unknown. */
export function isAttachedOutsideHolds(debuggerApi: HoldableDebugger): boolean {
  const holds = holdsByDebugger.get(debuggerApi);
  return (
    debuggerApi.isAttached() && (holds === undefined || !holds.attachedHere)
  );
}

/** Holds the page's debugger, attaching it if no one has. Null when attaching fails. */
export function holdPageDebugger(
  debuggerApi: HoldableDebugger,
): PageDebuggerHold | null {
  const shared = holdsFor(debuggerApi);
  if (!attach(debuggerApi, shared)) return null;
  shared.count += 1;
  let released = false;
  return {
    ensureAttached: () => attach(debuggerApi, shared),
    release: () => {
      if (released) return;
      released = true;
      shared.count -= 1;
      if (shared.count > 0) return;
      if (!shared.attachedHere || !debuggerApi.isAttached()) return;
      shared.attachedHere = false;
      try {
        debuggerApi.detach();
      } catch (error) {
        log.warn("[debugger] page debugger detach failed", {
          error: describeLogError(error),
        });
      }
    },
  };
}

/** One record per page for its lifetime, so its detach listener is added once. */
function holdsFor(debuggerApi: HoldableDebugger): Holds {
  const existing = holdsByDebugger.get(debuggerApi);
  if (existing !== undefined) return existing;
  const created: Holds = { count: 0, attachedHere: false };
  holdsByDebugger.set(debuggerApi, created);
  debuggerApi.on("detach", () => {
    created.attachedHere = false;
  });
  return created;
}

function attach(debuggerApi: HoldableDebugger, holds: Holds): boolean {
  if (debuggerApi.isAttached()) return true;
  try {
    debuggerApi.attach("1.3");
  } catch (error) {
    log.warn("[debugger] page debugger could not attach", {
      error: describeLogError(error),
    });
    return false;
  }
  holds.attachedHere = true;
  return true;
}
