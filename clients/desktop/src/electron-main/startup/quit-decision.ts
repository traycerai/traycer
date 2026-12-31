import { log } from "../app/logger";
import type { QuitDecision } from "../../ipc-contracts/app-lifecycle-types";

// Keep quit decisions exhaustive so a new answer cannot silently discard
// unsynced edits. Cancelling must leave the app running.

export interface QuitDecisionDeps {
  /** Flush shell state and let the quit proceed. */
  readonly authorizeQuitAfterFlush: () => void;
  /**
   * Abandon the quit and leave the app running.
   * The first before-quit pass already prevented the quit without closing
   * windows. Clear the quitting state and leave no flag that would let
   * the next quit bypass interception.
   */
  readonly stayOpen: () => void;
}

export function applyQuitDecision(
  decision: QuitDecision,
  deps: QuitDecisionDeps,
): void {
  switch (decision) {
    case "proceed":
    case "userConfirmedDiscard":
      log.info("[desktop] quit decision resolved", { decision });
      deps.authorizeQuitAfterFlush();
      return;
    case "userCancelled":
      log.info("[desktop] quit declined by the user - staying alive");
      deps.stayOpen();
      return;
    default:
      // Thrown, not swallowed: the caller's `.catch` already stays alive on a
      // failed decision, which is the safe direction for an answer nothing
      // here understood. Returning instead would leave main waiting for ever.
      throw unhandledQuitDecision(decision);
  }
}

/**
 * The `never` parameter is what makes a new {@link QuitDecision} member a build
 * failure at the switch above rather than a silent fall-through to "quit".
 */
function unhandledQuitDecision(decision: never): Error {
  return new Error(`unhandled quit decision: ${String(decision)}`);
}
