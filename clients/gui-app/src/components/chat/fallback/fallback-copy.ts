import {
  fallbackRungRefusalKindSchema,
  type FallbackActionOutcome,
  type FallbackRungRefusalDetail,
  type FallbackRungRefusalKind,
} from "@traycer/protocol/host/chat-fallback";
import type { FallbackWaitDisposition } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { FALLBACK_REASON_LABELS } from "@traycer/protocol/host/notifications/presentation";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { ACCOUNT_NOT_CHANGED } from "@/lib/traycer-accounts/traycer-account-hint";
import { limitedFamilyQualifier } from "@/lib/rate-limits/rate-limit-copy";
import type { ProfileRateLimitSeverity } from "@/lib/rate-limits/rate-limit-scope-match";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/*
 * User-facing copy for the provider-fallback chat surfaces.
 *
 * Keep vocabulary consistent across cards. Never display "tier", "ladder",
 * "rung", "grace", "fallback", "Inherit", raw reason codes or invented
 * times. Required terms include
 * "profile", "Local sign-in", "equivalent model", "Don't switch",
 * "Stop waiting", and provider names from `PROVIDER_DISPLAY_NAMES`.
 *
 * A bare "Cancel" is banned for the card refusals on purpose: every one keeps
 * the error and leaves the queue paused, so "Cancel" would read as a no-op
 * undo of something that has not happened yet.
 *
 * Use real buttons. Fill the primary action when present and outline the
 * alternatives. Keep actions out of links and ghost captions. Use the
 * gear for routing settings.
 */

/**
 * Adapter reasons are open strings so an unknown label cannot break the
 * whole frame. A string-keyed Map avoids casting into the shared record.
 * Omit unknown labels to avoid exposing codes or inventing a category.
 */
const REASON_LABEL_BY_CODE: ReadonlyMap<string, string> = new Map(
  Object.entries(FALLBACK_REASON_LABELS),
);

export function fallbackReasonLabelFor(reason: string): string | null {
  return REASON_LABEL_BY_CODE.get(reason) ?? null;
}

/** "Don't switch" - the countdown card's refusal for a switch. Never "Cancel". */
export const DONT_SWITCH_LABEL = "Don't switch";
/** The countdown card's refusal when the plan is a wait. */
export const DONT_WAIT_LABEL = "Don't wait";
/** "Stop waiting" - the waiting card's and the background row's refusal. */
export const STOP_WAITING_LABEL = "Stop waiting";
/**
 * `chat.fallback.proceed` ends a switch countdown early. Wait starts
 * automatically and transient retries go straight to `retrying`.
 */
export const SWITCH_NOW_LABEL = "Switch now";
/**
 * The picker's entry where there is no destination chip to click: the filled
 * button on a wait-plan countdown and on the waiting card.
 */
export const CHOOSE_ANOTHER_MODEL_LABEL = "Choose another model…";
/**
 * The failed-turn picker offers a switch directly, so its label needs
 * neither "instead" nor "another".
 */
export const SWITCH_LABEL = "Switch to…";
export const SIGN_IN_INSTEAD_LABEL = "Sign in instead";
/**
 * The return card's filled answer. Its other answer is "Stay on {account}",
 * built where the account name is known.
 */
export const SWITCH_BACK_LABEL = "Switch back";
/**
 * Beside a disabled action row while the chat stream is down (or this reader
 * cannot steer the chat). Without it the greyed buttons read as broken.
 */
export const RECONNECTING_LABEL = "Reconnecting…";
/** Beside the countdown card's disabled row while the host resolves its plan. */
export const DECIDING_LABEL = "Deciding…";
export const ROUTING_SETTINGS_LABEL = "Model routing settings";
/** The settled card's receipt when routing ran no step at all. */
export const NOTHING_COULD_BE_TRIED_LABEL = "Nothing could be tried";
/**
 * The Message Queue panel's Paused pill tooltip when the host paused the queue
 * because a turn failed (`queue.pausedReason` `turn_error`).
 */
export const QUEUE_PAUSED_AFTER_ERROR_TOOLTIP =
  "Waiting for the chat to recover after the last turn failed.";
/**
 * `routing` spans countdown, choice, wait, retry, switch and replacement
 * even after the frame disappears. Release also skips rows whose settings
 * the new provider rejected. The client cannot distinguish these cases,
 * so promise no timing and leave specifics to the row's own reason.
 */
export const QUEUE_PAUSED_BY_ROUTING_TOOLTIP =
  "Held by routing after the last turn failed.";

/**
 * What a switch costs, stated on every surface that offers one.
 *
 * Not a warning and not hedging: a fresh provider session is a real consequence
 * (context is reseeded from the transcript) and the user is entitled to know it
 * before a countdown spends it for them.
 */
export const FRESH_SESSION_HELPER =
  "Starts a fresh session from this transcript.";

/**
 * The return banner displaces the advisory, so include the risk of staying
 * on an account running low. Match the advisory wording and family qualifier
 * so both read as one finding. The headline joins this clause to the reset
 * with " · ". Shared limits or missing scope data leave `limitedFamilies`
 * empty for profile-wide copy.
 */
export function fallbackLowUsageClause(input: {
  readonly accountName: string;
  readonly severity: ProfileRateLimitSeverity;
  readonly limitedFamilies: ReadonlyArray<string>;
}): string {
  const qualifier = limitedFamilyQualifier(input.limitedFamilies);
  return input.severity === "hard_limit"
    ? `${input.accountName} has reached its ${qualifier}rate limit`
    : `${input.accountName} is running low on ${qualifier}usage`;
}

/**
 * Informational only because each chat chooses separately. Hide at zero.
 */
export function siblingSwitchingClause(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 other agent in this task is also switching"
    : `${count} other agents in this task are also switching`;
}

/**
 * Join costs on one line with " · ". The announcer speaks the clauses as
 * sentences. A switch moves queued items to new settings, a wait leaves
 * them in place and a return moves them back to avoid interleaving providers.
 * Use the DTO's `queuedItemsMoving` to match the settlement notice and hide
 * zero counts so they don't read as a problem.
 */
export function queuedMovingClause(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 queued message moves with it"
    : `${count} queued messages move with it`;
}

export function queuedWaitingClause(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 queued message waits with it"
    : `${count} queued messages wait with it`;
}

export function queuedReturningClause(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "moves 1 queued message back"
    : `moves ${count} queued messages back`;
}

export function joinCostClauses(
  clauses: ReadonlyArray<string | null>,
): string | null {
  const present = clauses.filter((clause): clause is string => clause !== null);
  return present.length === 0 ? null : present.join(" · ");
}

/**
 * Even an accepted hold can lack a token, and reopening from `choosing` is
 * normal. Refusal proves neither advancement nor a running countdown.
 * Leave the next step to the card or menu without promising a retry.
 */
export const COUNTDOWN_NOT_PAUSED_LABEL = "Couldn't pause the countdown.";
/**
 * Transport failure is distinct from outcomes in successful responses.
 * Keep the chooser heading and status announcement identical.
 */
export function hostUnreachableLabel(chatKind: ChatTitleKind): string {
  return `Couldn't reach this ${chatNoun(chatKind)}'s host just now.`;
}

/** Why a chat was not moved to the Traycer account a switch names. */
export function describeAccountRefusal(
  error: HostRpcError | null,
  chatKind: ChatTitleKind,
): string {
  if (error === null) return ACCOUNT_NOT_CHANGED;
  if (isHostTransportFailure(error)) return hostUnreachableLabel(chatKind);
  return error.code === "PROFILE_NOT_FOUND"
    ? error.message
    : ACCOUNT_NOT_CHANGED;
}

/**
 * Use the same wording for `attempt_not_latest` on listings and actions.
 * The supplied IDs don't match a current attempt. A listing can also
 * return this outcome when there is no durable attempt.
 */
function chatMovedOnLabel(chatKind: ChatTitleKind): string {
  return `This ${chatNoun(chatKind)} has moved on since that message.`;
}

/**
 * Explain `no_verified_reset` only after the host refuses a Wait press.
 */
const NO_VERIFIED_RESET_TEXT =
  "The provider hasn't said when this limit resets, so there's nothing to wait for.";

/**
 * Explain only beyond_cap here because the user can raise the cap.
 * A standing no-reset claim could contradict a wait receipt. Trust the
 * host disposition since the reset time alone cannot establish the cap.
 * Show a verified time when available. Keep the switch exhaustive so new
 * cases fail compilation.
 */
export function describeWaitDisposition(
  disposition: FallbackWaitDisposition,
  resetsAtLabel: string | null,
): string | null {
  switch (disposition) {
    case "eligible":
      // The Wait button explains availability.
      return null;
    case "checking":
      // There is no Wait action to explain while the host checks.
      return null;
    case "no_verified_reset":
      return null;
    case "beyond_cap":
      // Explain that the reset exceeds the configured wait.
      return resetsAtLabel === null
        ? "This limit resets later than Traycer is set to wait."
        : `This limit resets at ${resetsAtLabel} — longer than Traycer is set to wait.`;
    case "attempt_unavailable":
      // An owed answer can also block waiting. The disposition gives no
      // specific cause or remedy to show here.
      return null;
  }
}

/**
 * For routing settings only. The failed-turn picker offers the full model
 * list. Name the provider and model so the user can find the setting. A
 * final period could look like part of the slug. Use "set up" and avoid
 * policy terms like "group" and "equivalence".
 */
export function noSwitchDestinationText(providerModelLabel: string): string {
  return `No other model is set up for ${providerModelLabel}`;
}

/**
 * The next frame confirms `applied` without a duplicate toast. Other
 * outcomes are chat facts delivered successfully, even after a lost race.
 * Keep the switch exhaustive so new outcomes fail compilation.
 */
export function describeFallbackOutcome(
  outcome: FallbackActionOutcome,
  chatKind: ChatTitleKind,
): string | null {
  switch (outcome) {
    case "applied":
      return null;
    case "traversal_advanced":
      return `This ${chatNoun(chatKind)} already resumed.`;
    case "no_active_traversal":
      // Settlement can overtake the card. Avoid implying a broken button.
      return `That's already been decided for this ${chatNoun(chatKind)}.`;
    case "choice_lease_stale":
      // Both stale-lease shapes (a token this session never minted, and one
      // whose hold has since been released) land here by decision - the client
      // cannot tell them apart and the remedy is identical: re-read the DTO.
      return "The menu is out of date — reopen it to choose.";
    case "rung_unavailable":
      // Failed preparation or an unusable destination can produce this
      // without a newer turn. Claim no cause.
      return "That action isn't available right now.";
    case "attempt_not_latest":
      return chatMovedOnLabel(chatKind);
    case "rung_target_unavailable":
      // The latest attempt still stands. Use "right now" to avoid implying
      // the chat moved on. Reopening the menu lets the user choose again.
      return "That destination isn't available right now.";
    case "return_unavailable":
      // Closing the offer could look like success. The chat stayed put and
      // the host's durable notice explains why.
      return "Couldn't switch back — see the note in the transcript.";
  }
}

/**
 * `none` hides the actions and can leave a sentence. Named subsets exclude
 * a refused wait. Keep `all` when pressing again can work.
 */
export type RefusalRemainingActions =
  | "none"
  | "retry_and_switch"
  | "switch"
  | "all";

/** What the failed-turn card says, inline, where a refused action was. */
export interface RefusalNoteCopy {
  /**
   * Omit duplicate feedback when routing already shows a countdown or
   * waiting card.
   */
  readonly text: string | null;
  readonly remaining: RefusalRemainingActions;
}

/**
 * Actions left for `retryable: false`. Cover every kind so additions
 * fail compilation.
 */
const REFUSAL_REMAINING_BY_KIND: Readonly<
  Record<FallbackRungRefusalKind, RefusalRemainingActions>
> = {
  turn_running: "none",
  routing_active: "none",
  worktree_missing: "none",
  no_workspace: "none",
  message_changed: "none",
  message_unreplayable: "none",
  prelaunch_failed: "retry_and_switch",
  reset_passed: "retry_and_switch",
  no_verified_reset: "retry_and_switch",
  host_unavailable: "all",
  settings_missing: "none",
  storage_failed: "all",
  target_unusable: "switch",
  unknown: "all",
};

/**
 * The two kinds whose row goes away whatever `retryable` says: the chat is
 * busy with something else, and the host brings the actions back itself (by
 * naming the attempt again) once it is not.
 */
const ROW_HIDDEN_KINDS: ReadonlySet<FallbackRungRefusalKind> = new Set([
  "turn_running",
  "routing_active",
]);

/**
 * The sentence for one refusal kind. `hostLabel` is the TAB host's directory
 * label - never anything from the detail, whose strings are the host's fixed
 * copy and carry no identifiers by contract.
 */
function refusalKindText(
  kind: FallbackRungRefusalKind,
  hostLabel: string | null,
  chatKind: ChatTitleKind,
): string | null {
  const noun = chatNoun(chatKind);
  switch (kind) {
    case "turn_running":
      return `This ${noun} is busy. The actions come back when the current turn ends.`;
    case "routing_active":
      return null;
    case "worktree_missing":
      return hostLabel === null
        ? `This ${noun}'s worktree no longer exists on its host. Start a new bot from this task.`
        : `This ${noun}'s worktree no longer exists on ${hostLabel}. Start a new bot from this task.`;
    case "no_workspace":
      return `This ${noun} has no folder to run in any more. Start a new bot from this task.`;
    case "message_changed":
      return "The original message changed, so it can't be replayed. Send it again from the composer.";
    case "message_unreplayable":
      return "Something this message refers to is no longer available, so it can't be replayed. Send it again from the composer.";
    case "prelaunch_failed":
      return "Couldn't start the replacement turn. Try again, or switch.";
    case "reset_passed":
      return "That limit has reset. Retry instead.";
    case "no_verified_reset":
      return NO_VERIFIED_RESET_TEXT;
    case "host_unavailable":
      return `This ${noun}'s host is restarting. Try again in a moment.`;
    case "settings_missing":
      return `This ${noun} has no model set. Pick one in the composer and send again.`;
    case "storage_failed":
      return `Couldn't save this ${noun}'s state just now. Try again.`;
    case "target_unusable":
      return "That model can't be used right now. Pick another.";
    case "unknown":
      return null;
  }
}

/**
 * `chat.fallback.runManualRung@1.1` sends an open kind. Unrecognized kinds
 * and `unknown` use the host's fixed label and retain every button. Honor
 * `retryable` unless the busy chat requires hiding the row.
 */
export function describeRefusalDetail(
  detail: FallbackRungRefusalDetail,
  hostLabel: string | null,
  chatKind: ChatTitleKind,
): RefusalNoteCopy {
  // A blank label is no sentence at all; the caller then says the neutral one.
  const hostSentence = detail.label.trim() === "" ? null : detail.label;
  const parsed = fallbackRungRefusalKindSchema.safeParse(detail.kind);
  if (!parsed.success) return { text: hostSentence, remaining: "all" };
  const kind = parsed.data;
  const text =
    refusalKindText(kind, hostLabel, chatKind) ??
    (kind === "unknown" ? hostSentence : null);
  if (ROW_HIDDEN_KINDS.has(kind)) return { text, remaining: "none" };
  return {
    text,
    remaining: detail.retryable ? "all" : REFUSAL_REMAINING_BY_KIND[kind],
  };
}

export type ManualRungKind = "retry" | "wait_once" | "switch";

/**
 * For missing explanations, including 1.0 hosts upgraded to `detail: null`,
 * name the action without guessing a cause and allow another press.
 */
function neutralRefusalText(rung: ManualRungKind): string {
  switch (rung) {
    case "retry":
      return "Couldn't retry just now.";
    case "wait_once":
      return "Couldn't start the wait just now.";
    case "switch":
      return "Couldn't switch just now.";
  }
}

/**
 * Inline feedback for manual actions. The next frame confirms `applied`.
 * Handle `attempt_not_latest` before details and hide all actions. For
 * other refusals without details, keep just Switch for an unavailable
 * target and all actions otherwise.
 */
export function describeManualRungRefusal(input: {
  readonly outcome: FallbackActionOutcome;
  readonly detail: FallbackRungRefusalDetail | null;
  readonly rung: ManualRungKind;
  readonly hostLabel: string | null;
  readonly chatKind: ChatTitleKind;
}): RefusalNoteCopy | null {
  const { outcome, detail, rung, hostLabel, chatKind } = input;
  if (outcome === "applied") return null;
  if (outcome === "attempt_not_latest") {
    // The card has room for the next step, which a toast or a picker footer
    // does not.
    return {
      text: `${chatMovedOnLabel(chatKind)} Send a new message to continue.`,
      remaining: "none",
    };
  }
  if (detail !== null) {
    const copy = describeRefusalDetail(detail, hostLabel, chatKind);
    // Give feedback whenever buttons remain. `routing_active` hides the
    // row and the routing card explains why.
    if (copy.text === null && copy.remaining !== "none") {
      return { text: neutralRefusalText(rung), remaining: copy.remaining };
    }
    return copy;
  }
  if (outcome === "rung_target_unavailable") {
    return {
      text: describeFallbackOutcome(outcome, chatKind),
      remaining: "switch",
    };
  }
  if (outcome === "rung_unavailable") {
    return { text: neutralRefusalText(rung), remaining: "all" };
  }
  return { text: describeFallbackOutcome(outcome, chatKind), remaining: "all" };
}

/**
 * Name only the replay model and account in the Switch footer. The picker
 * already shows provider and effort.
 */
export function routingSwitchLine(
  modelLabel: string,
  accountLabel: string,
): string {
  return `Replays on ${modelLabel} · ${accountLabel} in a new session`;
}
