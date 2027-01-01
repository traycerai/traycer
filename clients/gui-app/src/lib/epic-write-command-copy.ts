/**
 * What the UI is allowed to say about ONE outstanding write command, and which
 * actions it may offer.
 *
 * - `queued` is accepted locally and NOT sent. Nothing durable holds it, so the
 *   copy must not imply it is saved anywhere.
 * - `sending` is in flight, with no earlier attempt in doubt.
 * - `unknown-outcome` is sent with no answer. The queue NEVER auto-retries it
 *   (see `command-overlay.ts`), so it must not read as in-flight - and retry is
 *   the user's decision to take, never one this surface takes for them. A write
 *   stays in this stage while a retry of it waits or is under way, since the
 *   earlier attempt may still have run, and no other retry is offered then.
 *
 * Rejection and supersession are terminal. A remote merge can supersede a
 * host commit, so never describe it as saved everywhere. Old hosts do not
 * send `E_EPIC_READ_ONLY`, a distinct refusal that retry cannot fix.
 */
import {
  commandOutcomeUnknown,
  type CommandRecord,
} from "@traycer-clients/shared/replica-runtime";
import {
  isUnconfirmedWriteExpiry,
  type EpicWriteCommandIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host-error-toast";
import {
  poolReplacementWriteFailureDetail,
  type PoolReplacementReparentFailure,
} from "@/lib/local-epic-write-outcome";

export type EpicWriteCommandRow =
  | CommandRecord<EpicWriteCommandIntent>
  | PoolReplacementReparentFailure;

/** The host's verdict when the epic itself refuses writes. Non-retryable. */
const READ_ONLY_CODE = "E_EPIC_READ_ONLY";

export type EpicWriteCommandStage =
  | "queued"
  | "sending"
  | "unknown-outcome"
  | "committed"
  | "rejected"
  | "read-only"
  | "superseded";

export interface EpicWriteCommandPresentation {
  readonly stage: EpicWriteCommandStage;
  /** Short status, shown beside the change. */
  readonly statusLabel: string;
  /**
   * The sentence under it. For an authority verdict this is the HOST's own
   * message, never a client-side paraphrase - `CommandResolution.reason` is
   * specified as "human-readable, from the authority. Never synthesised
   * client-side."
   */
  readonly detail: string | null;
  /**
   * Offer a retry without triggering one. The write may have run already.
   */
  readonly canRetry: boolean;
  /**
   * Only terminal records can be cleared to dismiss outstanding alerts.
   * Removing a pending overlay could silently roll back an in-flight edit.
   */
  readonly canDiscard: boolean;
}

/** What the user asked for, in their words rather than the wire's. */
export function describeEpicWriteCommandIntent(
  intent: EpicWriteCommandIntent,
): string {
  switch (intent.kind) {
    case "rename-artifact":
      return `Rename to “${intent.title}”`;
    case "delete-artifact":
      return "Delete";
    case "reparent-artifact":
      return intent.parentId === null ? "Move to top level" : "Move";
    case "update-artifact-status":
      return "Change status";
    case "update-epic-title":
      return `Rename task to “${intent.title}”`;
  }
}

export function presentEpicWriteCommand(
  command: EpicWriteCommandRow,
): EpicWriteCommandPresentation {
  if (command.state === "abandoned") {
    return {
      stage: "rejected",
      statusLabel: "Refused",
      detail: poolReplacementWriteFailureDetail(),
      canRetry: false,
      canDiscard: true,
    };
  }
  // Check uncertainty before pending state to avoid implying delivery.
  const expired = isUnconfirmedWriteExpiry(command.resolution);
  if (commandOutcomeUnknown(command) || expired) {
    const awaitsPerson = command.delivery === "unknown-outcome";
    return {
      stage: "unknown-outcome",
      statusLabel: "Outcome unknown",
      detail: awaitsPerson
        ? "This was sent, but its result never came back, so it may or may not have been applied. It is not retried automatically."
        : HOST_UNKNOWN_OUTCOME_NOTICE,
      canRetry: awaitsPerson && command.intent.kind !== "delete-artifact",
      canDiscard: expired,
    };
  }
  switch (command.state) {
    case "pending":
      return command.delivery === "sending"
        ? {
            stage: "sending",
            statusLabel: "Sending",
            detail: "This change is on its way to the host.",
            canRetry: false,
            canDiscard: false,
          }
        : {
            stage: "queued",
            statusLabel: "Not sent yet",
            detail:
              "This change is waiting in this window and has not reached the host. Keep the window open until it sends.",
            canRetry: false,
            canDiscard: false,
          };
    case "committed":
      return presentCommitted(command.resolution);
    case "rejected":
      return presentRejected(command.resolution);
    case "superseded":
      return {
        stage: "superseded",
        statusLabel: "Replaced",
        detail:
          "A newer change from another device replaced this one. Make it again if you still want it.",
        canRetry: false,
        canDiscard: true,
      };
  }
}

/**
 * Name the committing host when known. Its acknowledgement does not
 * guarantee durability across devices. Another device can replace the edit.
 */
function presentCommitted(
  resolution: CommandRecord<EpicWriteCommandIntent>["resolution"],
): EpicWriteCommandPresentation {
  const host =
    resolution !== null && resolution.kind === "committed"
      ? resolution.hostId
      : null;
  return {
    stage: "committed",
    statusLabel: "Applied by the host",
    detail:
      host === null
        ? "The host applied this change. A change from another device can still replace it."
        : `Host ${host} applied this change. A change from another device can still replace it.`,
    canRetry: false,
    canDiscard: true,
  };
}

function presentRejected(
  resolution: CommandRecord<EpicWriteCommandIntent>["resolution"],
): EpicWriteCommandPresentation {
  if (resolution === null || resolution.kind !== "rejected") {
    return {
      stage: "rejected",
      statusLabel: "Refused",
      detail: "The host refused this change.",
      canRetry: false,
      canDiscard: true,
    };
  }
  if (resolution.code === READ_ONLY_CODE) {
    return {
      stage: "read-only",
      statusLabel: "This task is read-only",
      detail: resolution.reason,
      // Never a retry: read-only is a property of the epic, not a transient
      // failure, so re-sending the same change can only be refused again.
      canRetry: false,
      canDiscard: true,
    };
  }
  return {
    stage: "rejected",
    statusLabel: "Refused",
    detail: resolution.reason,
    canRetry: resolution.retryable,
    canDiscard: true,
  };
}
