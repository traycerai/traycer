import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  isTransientHostRpcFailure,
  mayHaveReachedHost,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  GithubToolsRefusal,
  NEEDS_PERMISSION_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { toast } from "sonner";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import {
  allowsHostUpdateGuidance,
  HOST_UPDATE_SKEW_COPY,
} from "@/lib/host/version-skew-copy";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  hostDirectoryEntryNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { readDoorReason } from "@traycer/protocol/framework/door-reason";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { isCredentialRefusal } from "@traycer/protocol/host-transport/door-refusal";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import {
  hasEarlierLocalShutdownReceipt,
  localShutdownRefusalSource,
} from "@traycer-clients/shared/host-transport/local-shutdown-refusal";
import { staleWriteOfHostError } from "@/lib/environment/stale-write";
import { showStaleWriteNotice } from "@/lib/environment/write-outcome";
import { emitHostErrorNotification } from "@/stores/notifications/app-local-notifications-store";
import { useAuthStore, type CloudVerdictLoss } from "@/stores/auth/auth-store";
import { isDoorCoverDrawn } from "@/stores/host/drawn-door-cover-store";
import { hostOfFailedCall } from "@/lib/host/refused-host";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import {
  epicShareRefusalFromErrorCode,
  type EpicShareRefusal,
  type EpicSharePromotionPendingReason,
} from "@traycer/protocol/host/epic/share-refusal";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
export { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
export { toastHostUnknownOutcome } from "@/lib/host/host-write-notice";
import { REMOVED_PROFILE_PIN_TEXT } from "@/components/providers/profile-sync-copy";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import { TASK_MOVING_CODE } from "@traycer/protocol/host/epic/task-move-cloud";
import { queryClient } from "@/lib/query-client";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { TASK_MOVING_MESSAGE } from "@/lib/task-move/task-move-progress";
import {
  ConfigurationNotReadError,
  SettingsSaveSignInEndedError,
} from "@/lib/environment/settings-save-follow";

/**
 * One stable id for every PRE-SEND transport notice, across every call site.
 *
 * Being unable to reach the host is a SESSION-WIDE condition, not a property
 * of whichever mutation happened to be in flight, so a flap that catches five
 * gestures must read as one line rather than five. `hostErrorDedupeKey` keys
 * by operation, which is right for genuine per-operation failures and wrong
 * here.
 */
const TRANSPORT_NOTICE_TOAST_ID = "host-transport-notice";

export function showPreSendTransportNotice(message: string): void {
  toast(message, { id: TRANSPORT_NOTICE_TOAST_ID });
}

/**
 * The ambiguous arm gets its OWN id rather than sharing the one above.
 *
 * One id is right for one statement. "The host never saw it" and "the host may
 * have done it" are two, and the second is the one with consequences - a user
 * who reads it decides whether to check before repeating a delete. Sharing an
 * id would let a later pre-send notice replace it with the more reassuring
 * copy, which is the overclaim this split exists to remove, reintroduced by
 * the deduplication rather than by the wording. At most two lines per flap.
 */
const TRANSPORT_UNKNOWN_OUTCOME_TOAST_ID = "host-transport-notice-unknown";

/**
 * Whether this failure is the transport itself, and therefore says nothing
 * about the operation the user asked for.
 *
 * Deliberately NOT `isTransientHostRpcFailure`, which is a broader predicate
 * that also matches `fatalDetails.retryable === true` - the host-side JWKS
 * outage. That case was REACHED and ANSWERED by the host, has its own
 * deliberate copy, and is not a connection statement; folding it in here would
 * silently swallow that copy.
 *
 * `HostRequestAbortedError` is NOT handled here even though it extends
 * `HostTransportFailureError` - the callers return early on it, above, which
 * is what makes it silent. An exclusion here as well would be unreachable, and
 * a mutation probe proved it: deleting it left every test green, because the
 * early return had already taken the case. An untestable branch that looks
 * like a safety net is worse than no branch, so there is exactly one
 * mechanism and the probe can reach it.
 *
 * The `fatalDetails` clause is load-bearing and the class check alone is NOT
 * enough. `RemoteSession.notReadyRejection` settles every request parked
 * against a session that has gone TERMINAL - protocol
 * incompatibility, revoked access - as a plain `HostTransportFailureError`
 * whose `code` is the generic `RPC_ERROR` and whose real verdict rides in
 * `fatalDetails`. Classifying those as transport is this epic's central
 * distinction violated in the opposite direction: it promises a reconnect that
 * is not scheduled (the session is closed; nothing is redialling) and buries
 * the one thing the user could act on. A verdict means the host was reached
 * and answered, which is never a statement about the connection.
 *
 * `RetryableTransportError` is exempt from that clause, and the exemption is
 * the whole reason this is a function rather than one expression. On the
 * retryable subclass `fatalDetails` carries the OPPOSITE meaning: it is the
 * host's own attestation that it sat in `awaitingRequest` and never dispatched
 * the call (`ws-rpc-client.ts`'s `RPC_REQUEST_TIMEOUT` arm), which is exactly
 * the no-dispatch guarantee that licenses retrying a non-idempotent method.
 * Reading that attestation as a verdict routes a recoverable transport
 * condition to `reportableErrorToast` once retries are exhausted - a durable
 * failure row plus a Report Issue button for ordinary network weather. So the
 * discriminator is "was the host reached AND did it refuse", and only the
 * non-retryable subclass can answer yes.
 */
function isTransportClassFailure(error: HostRpcError): boolean {
  if (error instanceof RetryableTransportError) {
    return true;
  }
  return (
    error instanceof HostTransportFailureError && error.fatalDetails === null
  );
}

/**
 * The AMBIGUOUS post-send drop - the one condition {@link transportNoticeToast}
 * narrates as "may or may not have gone through".
 *
 * Exported for the one kind of caller that can do better than narrating it: a
 * request carrying an IDEMPOTENCY KEY is replayable, and its outcome is
 * DECIDABLE by asking the host what exists, so telling that user it is
 * unknowable is a worse answer than looking. Such a caller suppresses the
 * notice on this predicate and raises its own only after its existence poll
 * comes back negative. Every other caller keeps the notice, because for them
 * the ambiguity is real.
 *
 * NO CALLER YET, deliberately: the keyed `epic.create` dispatch and its poll
 * land together, and retiring the notice before the poll exists would trade a
 * vague sentence for silence. This is the seam they attach to.
 *
 * An abort is a caller-owned cancellation, not a network condition, so it is
 * never ambiguous. Every other failure is ambiguous exactly when
 * {@link mayHaveReachedHost} says the request may have reached the host, never
 * by its class: a session its caller closed before the request left ends it in
 * the class an unattested post-send drop has, and one that ends with a sent
 * request pending ends it in the class a refusal has.
 */
export function isUnknownOutcomeTransportFailure(error: HostRpcError): boolean {
  if (error instanceof HostRequestAbortedError) return false;
  return mayHaveReachedHost(error);
}

/**
 * The transport-class branch shared by both gesture-path helpers.
 *
 * Three things it deliberately does NOT do, each of which the reportable path
 * does and each of which was actively harmful for a transient network state:
 *
 *  - No Report Issue context. A flaky link is not a defect, and attaching a
 *    report affordance to one converts ordinary network weather into support
 *    tickets. We have already been burned by support issues minted by our own
 *    toasts; at ~158 call sites this was that shape at scale.
 *  - No `emitHostErrorNotification`. A blip must not deposit a host-error
 *    entry that outlives the condition that produced it.
 *  - Not `toast.error`. The condition is transient and self-healing, so it is
 *    stated as a condition rather than framed as a failure.
 *
 * It is also NOT silent, and that is the deliberate part. Silence is correct
 * for background work, and correct for a surface that disables its own
 * affordance (chat's composer gates on `connectionStatus === "open"`, so the
 * disabled composer IS the feedback). A generic mutation has no such
 * affordance: the user clicked, nothing happened, and with no notice at all
 * they either retry blindly or believe it worked.
 *
 * RESIDUAL GAP, stated rather than papered over: this covers every caller that
 * routes through these helpers, which is all ~158 of them, but it cannot
 * constrain a future caller that reaches for `reportableErrorToast` directly
 * with a host error. A lexical guard (grep/lint for the pairing) would look
 * like a fence and would not be one - the property is not lexically decidable.
 * The helper test is the real coverage; this paragraph is the rest.
 */
function transportNoticeToast(error: HostRpcError, fallback: string): void {
  // The two arms are NOT stylistic variants of one message - they differ on
  // whether the operation may already have happened.
  //
  // `mayHaveReachedHost` false is the transport's guarantee that the host never
  // ran the request: the frame never made it onto the wire, or the host
  // attested it did not dispatch the request. That is what makes "didn't go
  // through" a true statement.
  //
  // Every other failure here has no such guarantee: the request may have been
  // dispatched, executed, and had only its RESPONSE lost. Telling that user it
  // did not go through invites them to do it again - and at ~158 gesture call
  // sites the set of things being repeated includes deletes, revokes and
  // archives.
  //
  // Neither arm narrates RECOVERY, and that is a correction rather than an
  // omission. "Reconnecting" was false for two of the errors that reach here:
  // a request-only unary timeout (`RemoteSession.unaryTimeoutError`) tombstones
  // one stream and leaves the session `ready` with nothing redialling, and the
  // host-attested no-dispatch timeout was ANSWERED by a healthy host. Worse,
  // the two are not separable at this boundary - a genuine post-send socket
  // drop, where a redial really is running, arrives as the same class with the
  // same null `fatalDetails` as the unary timeout. With no fact available to
  // tell them apart, the only honest copy is the one that claims neither, and
  // telling a user to wait for a recovery that is not coming is the worse
  // error of the two. Narrating the connection is the session-level
  // affordance's job; this toast's job is the gesture's outcome.
  if (!mayHaveReachedHost(error)) {
    if (localShutdownRefusalSource(error) !== null) {
      showPreSendTransportNotice(
        summarizeHostErrorDetail(error.message) || fallback,
      );
      return;
    }
    if (
      error instanceof RetryableTransportError &&
      hasEarlierLocalShutdownReceipt(error)
    ) {
      showPreSendTransportNotice(fallback);
      return;
    }
    showPreSendTransportNotice(
      "That didn't go through — the Traycer host never received it.",
    );
    return;
  }
  // `description: undefined`, stated: Sonner merges an update into the toast
  // already under this id, so leaving it out would keep a refused retry's
  // guidance line from `toastUnknownOutcomeAfterRefusedRetry`.
  toast(HOST_UNKNOWN_OUTCOME_NOTICE, {
    id: TRANSPORT_UNKNOWN_OUTCOME_TOAST_ID,
    description: undefined,
  });
}

/**
 * Whether {@link toastFromHostError} says nothing for this error: a recoverable
 * `UNAUTHORIZED` the app is already handling, or an aborted request. A caller
 * that reports several failures as one uses it so a silent one is not the one
 * it reports.
 */
export function isSilentHostError(error: HostRpcError): boolean {
  return (
    shouldSuppressRecoverableUnauthorized(error) ||
    error instanceof HostRequestAbortedError
  );
}

/**
 * The notice for a write whose retry episode a refusal ended (the retrying
 * messenger's `RetryEpisodeOutcomeUnknownError`) after a poll found no trace
 * of it.
 *
 * The outcome stays unknown: the poll's `absent` is only its last look at the
 * end of its budget, and an earlier send still in flight can apply after it.
 * So this never says the write failed. The refusal ended only the retry, and
 * its guidance (update the host, no access to the task) is said beside the
 * uncertainty, labelled as the retry's, through the same mapper every
 * refusal goes through - never the host's own text. A refusal with no
 * guidance of its own, or one that is itself an unknown outcome, adds no
 * line.
 */
export function toastUnknownOutcomeAfterRefusedRetry(
  finalRefusal: HostRpcError,
  fallback: string,
): void {
  const guidance =
    finalRefusal.code === "E_IDEMPOTENCY_OUTCOME_UNKNOWN" &&
    reasonedDoorRefusal(finalRefusal) === null
      ? fallback
      : hostErrorToastMessage(finalRefusal, fallback);
  showUnknownOutcomeAfterRefusedRetry(guidance === fallback ? null : guidance);
}

/**
 * {@link toastUnknownOutcomeAfterRefusedRetry} for a refusal the caller
 * recognised itself from the refusal's type and has client-owned guidance
 * for, which the code mapper cannot give: the code on the wire is shared by
 * unrelated refusals. The caller's `guidance` is the only text said; the
 * refusal's own message never is.
 */
export function toastUnknownOutcomeWithRetryGuidance(guidance: string): void {
  showUnknownOutcomeAfterRefusedRetry(guidance);
}

function showUnknownOutcomeAfterRefusedRetry(guidance: string | null): void {
  // The description is always stated, `undefined` included: Sonner merges an
  // update into the toast already under this id, so an omitted one would
  // keep an earlier notice's line.
  toast(HOST_UNKNOWN_OUTCOME_NOTICE, {
    id: TRANSPORT_UNKNOWN_OUTCOME_TOAST_ID,
    description:
      guidance === null ? undefined : `The retry was refused: ${guidance}`,
  });
}

/**
 * The red toast for a refusal the caller recognised itself from the refusal's
 * type and has client-owned guidance for. The headline is the caller's
 * `fallback` and the description is the caller's `guidance`; the refusal's own
 * message is never rendered.
 */
export function toastHostRefusalWithGuidance(
  error: HostRpcError,
  fallback: string,
  guidance: string,
): void {
  reportableErrorToast(
    fallback,
    { description: guidance },
    createReportIssueContext({
      title: "Host operation failed",
      message: null,
      code: error.code,
      source: "Host",
    }),
  );
}

/**
 * A profile refused for its state, by the code a host sends this client. The
 * host's sentence names the next step and no account, so it is the whole
 * toast, with no report action: nothing is broken. No button: a toast cannot
 * be sure Settings would show the accounts of the computer that refused.
 * Returns whether it toasted.
 */
function toastedProfileRefusal(error: HostRpcError): boolean {
  switch (error.code) {
    case "PROFILE_NOT_FOUND":
    case "PROFILE_DISABLED":
    case "PROFILE_NOT_READY":
    case "PROFILE_NOT_INHERITED":
      toast.error(error.message);
      return true;
    default:
      return false;
  }
}

const SIMULATOR_UNAVAILABLE_GUIDANCE_PREFIX =
  /^simulator unavailable \(state=(?:off|installing|unsupported)\):\s*/;

/**
 * Maps a HostRpcError to its toast copy.
 * Permission errors get distinct copy from network/RPC
 * errors so the user knows whether to retry or ask for access.
 *
 * Call this in every mutation hook's `onError` callback.
 */
export function toastFromHostError(
  error: HostRpcError,
  fallback: string,
): void {
  // Silent, and the abort deliberately BEFORE the transport branch: an aborted
  // request is not a network condition at all - a caller-owned authority was
  // replaced or disposed (tab closed, host rebound). Saying "reconnecting" for
  // what was effectively a user navigation would be a NEW false statement, and
  // saying "couldn't do X" for something they themselves cancelled is no
  // better.
  if (isSilentHostError(error)) return;
  if (error.cause instanceof GithubToolsRefusal) {
    toast.error(error.cause.message);
    return;
  }
  // Nothing went wrong on any computer, so there is nothing to report. Told
  // only on the page that pressed, while it is open to the account that did.
  if (error instanceof SettingsSaveSignInEndedError) {
    if (!error.notice.shows()) return;
    const shown = toast.error(fallback);
    error.notice.hold(() => toast.dismiss(shown));
    return;
  }
  if (error instanceof HostBelowMinimumError) {
    hostUpdateNeededToast();
    return;
  }
  const staleWrite = staleWriteOfHostError(error);
  if (staleWrite !== null) {
    showStaleWriteNotice(staleWrite);
    return;
  }
  if (isTransportClassFailure(error)) {
    transportNoticeToast(error, fallback);
    return;
  }
  if (error.code === "E_CHAT_KIND_UNSTATED") {
    toast(CHAT_KIND_UNSTATED_FORK_MESSAGE);
    return;
  }
  if (error.code === "E_CHAT_HISTORY_PENDING") {
    toast(CHAT_HISTORY_PENDING_FORK_MESSAGE);
    return;
  }
  if (toastedProfileRefusal(error)) return;
  // Failed installs and hub failures carry diagnostic text and stay
  // reportable. Only the actionable states carry guidance for the person.
  if (
    error.method === "simulator.open" &&
    error.code === "RPC_ERROR" &&
    SIMULATOR_UNAVAILABLE_GUIDANCE_PREFIX.test(error.message)
  ) {
    toast.error(
      error.message.replace(SIMULATOR_UNAVAILABLE_GUIDANCE_PREFIX, "") ||
        fallback,
    );
    return;
  }
  rereadMovesOnMovingRefusal(error);
  const message = hostErrorToastMessage(error, fallback);
  emitHostFatalErrorNotification(error, message);
  const dedupeKey = hostErrorDedupeKey(error);
  reportableErrorToast(
    message,
    dedupeKey === null ? undefined : { id: `host-error:${dedupeKey}` },
    createReportIssueContext({
      title: "Host operation failed",
      message: null,
      code: error.code,
      source: "Host",
    }),
  );
}

/**
 * The share gate refused because the task is on its way to the cloud, and
 * waiting is the advice.
 */
function isTaskStillSettingUp(refusal: EpicShareRefusal): boolean {
  return (
    refusal.kind === "promotion-pending" &&
    (refusal.reason === "busy" || refusal.reason === "recent-attempt")
  );
}

/**
 * A save's own failure line. One whose sign-in ended shows only where its
 * notice does (`toastFromHostError`).
 */
export function toastSaveFailure(error: unknown, text: string): void {
  if (error instanceof SettingsSaveSignInEndedError) {
    toastFromHostError(error, text);
    return;
  }
  toast.error(text);
}

/**
 * {@link toastFromHostError} for a press of Fork that has to attach the task
 * to a team first. The attachment answers with the share gate's refusals, whose
 * copy is written for an invite; here a task still on its way to the cloud is a
 * task still being set up. Any other share refusal gets `fallback`.
 */
export function toastFromHostErrorOnFork(
  error: HostRpcError,
  fallback: string,
): void {
  const shareRefusal =
    reasonedDoorRefusal(error) === null
      ? epicShareRefusalFromErrorCode(error.code)
      : null;
  if (shareRefusal === null) {
    toastFromHostError(error, fallback);
    return;
  }
  reportableErrorToast(
    isTaskStillSettingUp(shareRefusal)
      ? "This task is still being set up. Fork again in a moment."
      : fallback,
    undefined,
    createReportIssueContext({
      title: "Host operation failed",
      message: null,
      code: error.code,
      source: "Host",
    }),
  );
}

/** What a Send refused at its attachment has to say about the refusal. */
export type SendRefusal =
  /** Nothing: an abort, or a session the app is already recovering. */
  | { readonly kind: "silent" }
  /** Still on its way to the cloud, so the advice is to send again. */
  | { readonly kind: "setting-up" }
  /** A specific notice that gives the person something to do. */
  | { readonly kind: "actionable"; readonly message: string }
  /** Nothing to act on: the surface says what became of the message. */
  | { readonly kind: "failed" };

/**
 * Sorts a Send's attachment failure for the surface that says what became of
 * the message. A specific notice stays when it gives the person something to
 * do. One with nothing to act on gives way: a transport notice, a stale-setting
 * notice, a transient session check, a generic permission sentence and the
 * share gate's invite copy.
 */
export function classifySendRefusal(error: unknown): SendRefusal {
  if (!(error instanceof HostRpcError) || isSilentHostError(error)) {
    return { kind: "silent" };
  }
  if (error instanceof HostBelowMinimumError) {
    return { kind: "actionable", message: HOST_UPDATE_SKEW_COPY.title };
  }
  const byReason = reasonedDoorRefusal(error);
  if (byReason !== null) {
    const message = reasonedDoorRefusalMessage(byReason, "");
    return message.length === 0
      ? { kind: "failed" }
      : { kind: "actionable", message };
  }
  const shareRefusal = epicShareRefusalFromErrorCode(error.code);
  if (shareRefusal !== null) {
    return isTaskStillSettingUp(shareRefusal)
      ? { kind: "setting-up" }
      : { kind: "failed" };
  }
  if (error.code === "FORBIDDEN") {
    const message = teamPlanRequiredToastMessage(error.message);
    return message === null
      ? { kind: "failed" }
      : { kind: "actionable", message };
  }
  if (
    isTransportClassFailure(error) ||
    staleWriteOfHostError(error) !== null ||
    (error.code === "UNAUTHORIZED" && hostRefusalOf(error)?.retryable === true)
  ) {
    return { kind: "failed" };
  }
  const message = hostErrorToastMessage(error, "");
  return message.length === 0
    ? { kind: "failed" }
    : { kind: "actionable", message };
}

/**
 * The toast for a refused Send, carrying `line`. A transport failure stays a
 * plain notice, as `transportNoticeToast` says why; anything else is reportable.
 */
export function toastSendRefusal(error: unknown, line: string): void {
  if (!(error instanceof HostRpcError)) return;
  if (isTransportClassFailure(error)) {
    toast(line);
    return;
  }
  emitHostFatalErrorNotification(error, line);
  const dedupeKey = hostErrorDedupeKey(error);
  reportableErrorToast(
    line,
    dedupeKey === null ? undefined : { id: `host-error:${dedupeKey}` },
    createReportIssueContext({
      title: "Host operation failed",
      message: null,
      code: error.code,
      source: "Host",
    }),
  );
}

/**
 * The advice a batch notice carries for its refusals: each DISTINCT piece
 * once, in the order it first appears in the batch.
 *
 * Advice about one agent ("This agent is still working …") would have no
 * referent in a plural notice, so those causes are counted and reworded with
 * their own count ("2 are still working: …"). Advice that is not about one
 * agent (no access to the task, a newer host, a host's own verdict) reads the same
 * for any number and is kept verbatim. A refusal whose copy is only the
 * write's generic `fallback` adds nothing.
 */
export function batchRefusalAdvice(
  refusals: readonly HostRpcError[],
  fallback: string,
): readonly string[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const refusal of refusals) {
    const message = hostErrorToastMessage(refusal, fallback);
    if (message === fallback) continue;
    if (!counts.has(message)) order.push(message);
    counts.set(message, (counts.get(message) ?? 0) + 1);
  }
  return order.map((message) =>
    pluralAgentAdvice(message, counts.get(message) ?? 1),
  );
}

/** One agent's advice, said of `count` agents; other advice unchanged. */
function pluralAgentAdvice(message: string, count: number): string {
  const one = count === 1;
  switch (message) {
    case AGENT_BUSY_TURN_MESSAGE:
      return one
        ? "1 is still working: wait for it to go idle, or stop it, then archive. Stopping ends a turn, not a running subagent or a scheduled wake."
        : `${count} are still working: wait for them to go idle, or stop them, then archive. Stopping ends a turn, not a running subagent or a scheduled wake.`;
    case AGENT_BUSY_BACKGROUND_MESSAGE:
      return one
        ? "1 has background items still running, which archiving won't stop: wait for them to finish, or stop them in its conversation."
        : `${count} have background items still running, which archiving won't stop: wait for them to finish, or stop them in their conversations.`;
    case AGENT_NOT_LOCAL_MESSAGE:
      return one
        ? "1 runs on another host: archive it from that host."
        : `${count} run on other hosts: archive them from those hosts.`;
    default:
      return message;
  }
}

/**
 * The one notice for a batch of writes some of which a reached host refused:
 * `lead` (the batch's counts, or that its result could not be confirmed),
 * then {@link batchRefusalAdvice}. It keeps the ordinary host-error
 * notification and Report Issue context, taken from the first refusal that
 * carries advice, under the caller's per-action `toastId`.
 */
export function toastFromHostRefusalsInBatch(
  refusals: readonly HostRpcError[],
  fallback: string,
  lead: string,
  toastId: string,
): void {
  if (refusals.length === 0) return;
  const guided =
    refusals.find(
      (refusal) => hostErrorToastMessage(refusal, fallback) !== fallback,
    ) ?? refusals[0];
  const message = [lead, ...batchRefusalAdvice(refusals, fallback)].join(" ");
  emitHostFatalErrorNotification(guided, message);
  reportableErrorToast(
    message,
    { id: toastId },
    createReportIssueContext({
      title: "Host operation failed",
      message: null,
      code: guided.code,
      source: "Host",
    }),
  );
}

/** Whether `toastFromHostError` would narrate this as a transport failure. */
export function isHostTransportFailure(error: HostRpcError): boolean {
  return isTransportClassFailure(error);
}

/**
 * Error policy for background best-effort host mutations - calls fired by
 * presence changes or stream frames rather than a user gesture (e.g. marking
 * the viewed entity's notifications read). These self-heal on reconnect, so a
 * restarting or unreachable host must not stack operation-named toasts for
 * work the user never initiated: transient failures (transport-level, or a
 * fatal frame the host marked retryable) and capability gaps stay silent.
 * Only a host that was reached and genuinely rejected the operation toasts,
 * through the same copy mapping as gesture-driven mutations.
 */
export function toastFromBackgroundHostError(
  error: HostRpcError,
  fallback: string,
): void {
  if (error instanceof HostBelowMinimumError) return;
  if (
    error.code === "E_HOST_UNSUPPORTED" &&
    reasonedDoorRefusal(error) === null
  )
    return;
  // Traycer cloud refused a computer's own method before sending it: the
  // surface that needs a computer says so in place.
  if (error.code === "E_COMPUTER_NEEDED") return;
  if (isTransientHostRpcFailure(error)) return;
  toastFromHostError(error, fallback);
}

export function toastFromHostErrorWithDetail(
  error: HostRpcError,
  fallback: string,
): void {
  if (error instanceof HostBelowMinimumError) {
    hostUpdateNeededToast();
    return;
  }
  if (shouldSuppressRecoverableUnauthorized(error)) return;
  const staleWrite = staleWriteOfHostError(error);
  if (staleWrite !== null) {
    showStaleWriteNotice(staleWrite);
    return;
  }
  if (error instanceof HostRequestAbortedError) return;
  if (isTransportClassFailure(error)) {
    transportNoticeToast(error, fallback);
    return;
  }
  if (error.code === "E_CHAT_KIND_UNSTATED") {
    toast(CHAT_KIND_UNSTATED_FORK_MESSAGE);
    return;
  }
  if (error.code === "E_CHAT_HISTORY_PENDING") {
    toast(CHAT_HISTORY_PENDING_FORK_MESSAGE);
    return;
  }
  if (toastedProfileRefusal(error)) return;
  const message = hostErrorToastMessageWithDetail(error, fallback);
  emitHostFatalErrorNotification(error, message);
  const dedupeKey = hostErrorDedupeKey(error);
  reportableErrorToast(
    message,
    dedupeKey === null ? undefined : { id: `host-error:${dedupeKey}` },
    createReportIssueContext({
      title: "Host operation failed",
      message: null,
      code: error.code,
      source: "Host",
    }),
  );
}

/**
 * A credential refusal reaches this file only after recovery has run: the
 * call was refreshed and sent once more, or recovery ended it. A sign-out
 * on the way flips auth status to `signed-out`, and
 * `AuthSessionExpiredToastBridge` says so. Still signed in, the refusal says
 * nothing only while the window is drawing the door cover of the host the
 * call was sent to: the person sees that cover. A blocking state stored for
 * a host no cover is drawn for does not count. Anything else gets the caller's
 * own line. The `retryable` variant keeps its own copy: it is not a
 * credential statement.
 */
function shouldSuppressRecoverableUnauthorized(error: HostRpcError): boolean {
  if (useAuthStore.getState().status === "signed-out") return false;
  const byReason = reasonedDoorRefusal(error);
  if (byReason !== null)
    return isCredentialRefusal(byReason) && doorStateCovers(error);
  if (error.code !== "UNAUTHORIZED") return false;
  if (hostRefusalOf(error)?.retryable === true) return false;
  return doorStateCovers(error);
}

function doorStateCovers(error: HostRpcError): boolean {
  const hostId = hostOfFailedCall(error);
  return hostId !== null && isDoorCoverDrawn(hostId);
}

/** Signed in, a fresh credential was just refused, so the caller's own line is said. */
function signInAdvice(fallback: string): string {
  return useAuthStore.getState().status === "signed-out"
    ? SIGN_IN_AGAIN_MESSAGE
    : fallback;
}

/** Not retryable; with no reason, an unknown one, or a retryable refusal the code decides. Read before any code. */
function reasonedDoorRefusal(error: HostRpcError): FatalErrorDetails | null {
  const refusal = hostRefusalOf(error);
  if (refusal === null || refusal.retryable === true) return null;
  const reason = readDoorReason(refusal.doorReason);
  return reason === "absent" || reason === "unrecognised" ? null : refusal;
}

/** The door's own notice says what is wrong with the computer. */
function reasonedDoorRefusalMessage(
  refusal: FatalErrorDetails,
  fallback: string,
): string {
  return isCredentialRefusal(refusal) ? signInAdvice(fallback) : fallback;
}

/** A recognised reason decides first; a reasonless `UNAUTHORIZED` is a credential refusal. */
export function credentialRefusalHeadline(
  error: HostRpcError,
  generic: string,
): string | null {
  const byReason = reasonedDoorRefusal(error);
  if (byReason !== null) return reasonedDoorRefusalMessage(byReason, generic);
  return error.code === "UNAUTHORIZED" ? signInAdvice(generic) : null;
}

const SIGN_IN_AGAIN_MESSAGE = "Please sign in again.";

/**
 * Copy for a terminal verdict riding on a transport-class failure - the one
 * case whose real cause is NOT the `code` on the error. Returns `null` when it
 * does not apply and the ordinary code mapping should run.
 *
 * PRECONDITION: the error is not transport-class. Both exported callers return
 * on `isTransportClassFailure` before reaching the code mapping, which is what
 * makes the single check below sufficient - a retryable attestation matches
 * this branch's shape exactly (`RPC_ERROR` + a non-empty `reason`), so without
 * that guard the host's raw timeout text would render as a verdict and the
 * classifier fix would simply move the bug one layer down.
 *
 * That guard is not restated here. Re-testing the caller's precondition would
 * add a branch no test can reach, and an unreachable branch that looks like a
 * safety net is worse than none - the same call already made for
 * `HostRequestAbortedError` above, and for the same reason. The composition is
 * covered where it is observable instead: at the exported helpers, driven with
 * the real retryable-attestation shape.
 *
 * Split out from {@link hostErrorToastMessage} to keep that function under the
 * complexity ceiling, and because it reads the CLASS and `fatalDetails`, never
 * `code`.
 */
function hostTerminalVerdictMessage(error: HostRpcError): string | null {
  // A terminal verdict carried on a transport-class failure. Its wire `code`
  // is the generic `RPC_ERROR` - the real one lives in `fatalDetails` - so
  // every code-keyed branch would miss and the user would get the caller's
  // fallback, which names an operation that was never attempted ("Couldn't
  // load epics.") for a session that is closed for good.
  //
  // The verdict's own `reason` is used rather than new invented copy: it is
  // host-authored, states the CONDITION ("Host access was revoked"), and is
  // already what
  // `emitHostErrorNotification` puts in the durable row's detail. Bounded,
  // because host detail is unbounded by construction.
  const verdict = error.fatalDetails;
  if (verdict !== null && error.code === "RPC_ERROR" && verdict.reason !== "") {
    return truncateWithEllipsis(verdict.reason, HOST_ERROR_DETAIL_MAX_CHARS);
  }
  return null;
}

/**
 * The host's role-gate refusal phrases, verbatim.
 *
 * An untyped wire contract: `traycer-host`'s `auth-helpers.ts` writes these
 * into `EpicAccessForbiddenError` messages ("User 'x' does not have editor
 * access to epic 'y'"), and the FORBIDDEN branch below matches on them to
 * explain the refusal. The wire carries no structured denial reason, so the
 * phrase is the whole contract - the host repo pins both sides in
 * `role-gate-phrase-contract.test.ts` (it reads this file), and drift there
 * degrades gracefully here to the generic permission sentence.
 */
export const EDITOR_ACCESS_DENIED_PHRASE = "does not have editor access";
export const OWNER_ACCESS_DENIED_PHRASE = "does not have owner access";
/**
 * The cloud refuses a share with a team that has no paid plan in this fixed
 * phrase; it is the only 403 whose remedy is a plan, not a role.
 */
export const TEAM_PLAN_REQUIRED_PHRASE = "requires a paid team plan";

export function teamPlanRequiredToastMessage(message: string): string | null {
  return message.includes(TEAM_PLAN_REQUIRED_PHRASE)
    ? "This team needs the Sync plan before it can share tasks."
    : null;
}

/**
 * The host's `TaskNotOpenedError`, verbatim. It arrives as `RPC_ERROR`, so the
 * sentence is what tells it from a failure.
 */
const TASK_NOT_OPENED_MESSAGE =
  "Open this task in Traycer first, then try again.";

/**
 * What an `E_HOST_UNSUPPORTED` rejection says: the active host predates the
 * method. Exported so a surface that renders the verdict inline (the
 * Providers card) says the same sentence as the toast.
 */
export const HOST_UNSUPPORTED_MESSAGE =
  "This needs a newer Traycer host. Update the host to continue.";

/**
 * The host's epic role gates (`defineEditorResolver` / `defineOwnerResolver`)
 * state the missing role in a fixed phrase, so - like the AGENT_BUSY branches
 * below - the phrase is what we branch on. The copy is rewritten rather than
 * passed through: the raw host text names user and epic ids, which mean
 * nothing in a toast. Without this, someone clicking anything editor-gated
 * (cloning a shared agent, for one) got the bare generic, indistinguishable
 * from a bug.
 *
 * The editor gate refuses only a caller holding no role on the task, so the
 * line names the task, never a role: what distinguishes it from the generic
 * sentence below is that it is this TASK they cannot change.
 */
function forbiddenToastMessage(message: string): string {
  if (message.includes(EDITOR_ACCESS_DENIED_PHRASE)) {
    return "You can't make changes to this task.";
  }
  if (message.includes(OWNER_ACCESS_DENIED_PHRASE)) {
    return "Only this task's owner can do that.";
  }
  return (
    teamPlanRequiredToastMessage(message) ??
    "You don't have permission to do that."
  );
}

const AGENT_BUSY_BACKGROUND_MESSAGE =
  "This agent has background items still running. Archiving won't stop them — wait for them to finish, or stop them in its conversation.";
const AGENT_BUSY_TURN_MESSAGE =
  "This agent is still working. Stopping it ends a turn, but not a running subagent or a scheduled wake. Wait for it to go idle, or stop it, then archive.";
const AGENT_NOT_LOCAL_MESSAGE =
  "This agent runs on another host. Archive it from that host instead.";

/** A write refused because its task moves: the move is read again, so the task shows it. */
function rereadMovesOnMovingRefusal(error: HostRpcError): void {
  if (error.code !== TASK_MOVING_CODE) return;
  void queryClient.invalidateQueries({ queryKey: taskMoveQueryKeys.moves() });
}

/**
 * A write refused for the task's own state: a create while the task's chat
 * file is still in its old format, any write while the task moves, or a rename
 * of a task nobody has opened in the new version yet.
 */
function taskRefusalMessage(error: HostRpcError): string | null {
  if (error.message === TASK_NOT_OPENED_MESSAGE) return error.message;
  if (error.code === "TASK_UPDATING") return TASK_UPDATING_MESSAGE;
  return error.code === TASK_MOVING_CODE ? TASK_MOVING_MESSAGE : null;
}

function hostErrorToastMessage(error: HostRpcError, fallback: string) {
  const byReason = reasonedDoorRefusal(error);
  if (byReason !== null) return reasonedDoorRefusalMessage(byReason, fallback);
  const verdict = hostTerminalVerdictMessage(error);
  if (verdict !== null) {
    return verdict;
  }
  // The computer's text carries the profile id; the pin's words replace it.
  if (error.code === "removed-by-person") return REMOVED_PROFILE_PIN_TEXT;
  const taskMessage = taskRefusalMessage(error);
  if (taskMessage !== null) return taskMessage;
  // The host refused an account its environment holds, in its own words.
  if (error.code === "environment-managed") return error.message;
  // A save whose computer left the environment its page read: nothing was saved.
  if (error.code === "host-left-environment") return error.message;
  // A save whose computer hasn't read its configuration yet: try again soon.
  if (error instanceof ConfigurationNotReadError) return error.message;
  if (isLastOwnerRevokeError(error.message)) {
    return "Can't revoke the only Owner. Transfer ownership first.";
  }
  // Archive refusals. The host sends these as `RPC_ERROR` with a machine
  // prefix rather than a dedicated wire code, so - like the last-owner case
  // above - the prefix is what we branch on. Without a branch these fall to
  // the bare fallback ("Couldn't archive agent."), which tells the user
  // nothing and is indistinguishable from a permissions or missing-record
  // failure. The copy is rewritten here rather than passed through: the raw
  // host text is written for an agent reading a tool result.
  if (error.message.startsWith("AGENT_BUSY:")) {
    // The host emits two arms and marks the one stop cannot clear with this
    // exact phrase (`archiveBlockedMessage` in `agent-archive.ts`, which pins
    // the disjointness in its own test). The other arm stays hedged for the
    // same reason the host's does: "stop it" is only sometimes the remedy.
    return error.message.includes("still running in the background")
      ? AGENT_BUSY_BACKGROUND_MESSAGE
      : AGENT_BUSY_TURN_MESSAGE;
  }
  if (error.message.startsWith("TARGET_NOT_LOCAL:")) {
    return AGENT_NOT_LOCAL_MESSAGE;
  }
  // An optional method the active host predates (declared `degrade:
  // unsupported`). This is a version gap, not a failed operation, so the copy
  // points at the fix rather than restating the operation name.
  if (error.code === "E_HOST_UNSUPPORTED") {
    return allowsHostUpdateGuidance(hostOfFailedCall(error))
      ? HOST_UNSUPPORTED_MESSAGE
      : fallback;
  }
  // Traycer cloud refused a computer's own method: no update fixes it, and
  // the refusal's own wording is not for the person.
  if (error.code === "E_COMPUTER_NEEDED") return fallback;
  // BEFORE the `FORBIDDEN` arm, and that ordering is the fix -
  // `s5-status-truthfulness` instance 5. An owner's refused share used to
  // arrive as a plain 403/`FORBIDDEN` and land on that arm, so the app told a
  // user they lacked permission on their OWN epic. A share refusal is about
  // the epic's state (still local, not yet promoted), not an authorization
  // failure, and the two need different words and different next steps.
  const shareRefusal = epicShareRefusalFromErrorCode(error.code);
  if (shareRefusal !== null) return shareRefusalMessage(shareRefusal);
  return codeKeyedMessage(error, fallback);
}

/** The plain `code` switchboard, split out to keep either half readable. */
function codeKeyedMessage(error: HostRpcError, fallback: string): string {
  if (
    (error.method === "providers.signOutProfile" ||
      error.method === "providers.setProfileEnabled") &&
    error.code === "binding-changed"
  ) {
    return "This connection changed. Refresh and try again.";
  }
  // authn refuses an Undo 403 for the person's role; the grant refusal is
  // drawn on the row, not here.
  if (
    error.method === "environment.undo" &&
    error.code === "E_ROLE_FORBIDDEN"
  ) {
    return NEEDS_PERMISSION_MESSAGE;
  }
  if (error.code === "FORBIDDEN") {
    return forbiddenToastMessage(error.message);
  }
  if (error.code === "UNAUTHORIZED") {
    if (hostRefusalOf(error)?.retryable === true) {
      return "The host couldn't verify your session. Try again in a moment.";
    }
    return signInAdvice(fallback);
  }
  if (error.code === "WORKTREE_BUSY") {
    return "Worktree is in use by an active agent or terminal. Stop those runs and try again.";
  }
  if (error.code === "WORKTREE_REBIND_BLOCKED") {
    return "Stop the active run before rebinding the worktree.";
  }
  if (error.code === "WORKTREE_MISSING") {
    return "A bound folder is missing on disk. Restore it, re-bind, or remove it to continue.";
  }
  if (error.code === "WORKTREE_REMOVE_LAST_ENTRY") {
    return "Keep at least one folder linked — add another before removing this one.";
  }
  return hostErrorToastForSimpleCode(error.code) ?? fallback;
}

const CHAT_KIND_UNSTATED_FORK_MESSAGE =
  "This conversation is still being checked — try again in a moment.";
const CHAT_HISTORY_PENDING_FORK_MESSAGE =
  "This conversation's earlier history is still loading — try again in a moment.";
const CHAT_HISTORY_UNAVAILABLE_FORK_MESSAGE =
  "This conversation's earlier history couldn't be verified, so it can't be forked or cloned.";

function hostErrorToastForSimpleCode(
  code: HostRpcError["code"],
): string | null {
  if (code === "PROVIDER_DISABLED") {
    return "This provider is disabled. Enable it in Settings → Providers.";
  }
  if (code === "TERMINAL_DELETING") {
    return "This terminal is being deleted. Try again in a moment.";
  }
  if (code === "E_HOST_STORAGE_FULL") {
    return "The host computer is out of disk space. Free some space on it, then try again.";
  }
  if (code === "E_CHAT_KIND_UNSTATED") {
    return CHAT_KIND_UNSTATED_FORK_MESSAGE;
  }
  if (code === "E_CHAT_HISTORY_PENDING") {
    return CHAT_HISTORY_PENDING_FORK_MESSAGE;
  }
  if (code === "E_CHAT_HISTORY_UNAVAILABLE") {
    return CHAT_HISTORY_UNAVAILABLE_FORK_MESSAGE;
  }
  return null;
}

/**
 * Honest copy for each way the share gate refuses -
 * `s5-status-truthfulness` instance 5, rendering half.
 *
 * Every one of these used to collapse into one of two useless sentences:
 * "You don't have permission to do that." (false about the user's own
 * account) or the bare "Couldn't invite collaborators." fallback, which lost
 * the reason and any retry guidance. The host now sends a distinct code per
 * outcome, so each one can say what happened and what to do next.
 *
 * The `promotion-pending` reasons are split rather than sharing one string
 * BECAUSE their advice differs: three of them mean "wait", `failed` is the
 * one where waiting is not the answer, and `unverified` is the one whose
 * advice this client decides for itself (see `shareUnverifiedMessage`).
 * Collapsing them would re-lose exactly what the taxonomy recovered.
 */
export function shareRefusalMessage(refusal: EpicShareRefusal): string {
  switch (refusal.kind) {
    case "needs-cloud-sync":
      // The host could not show that this epic is in the cloud. Cloud sync is
      // on every plan, so this is a state of the epic, never of the account.
      return "This task isn't synced to the cloud yet, so it can't be shared. The task keeps working locally either way.";
    case "not-owned":
      return "This task was created on this computer by a different account, so it can't be shared from yours. Sign in with the account that created it.";
    case "promotion-pending":
      return sharePendingMessage(refusal.reason);
    case "refused":
      return "Couldn't share this task right now.";
  }
}

const SHARE_PENDING_OFFLINE_MESSAGE =
  "Couldn't reach the cloud to finish copying this task. Check your connection and invite again.";

/**
 * The host refused because this session holds no cloud verdict. That is all
 * the host can know - the verdict crosses the wire as a boolean - so what to
 * DO about it is decided here, from why this client lost the verdict.
 *
 * Until the host sent this reason it rode `offline`, and "check your
 * connection" was the advice whatever the cause. It is right for one of them.
 */
function shareUnverifiedMessage(loss: CloudVerdictLoss): string {
  switch (loss) {
    case "session-rejected":
      return "Your session has expired. Sign in again, then invite.";
    case "account-unavailable":
      return "This account is no longer available, so this task can't be shared from it.";
    case "ended-elsewhere":
      return "This window's cloud session was ended from another window, so this task can't be shared from here right now. That window says why.";
    case "unreachable":
      return SHARE_PENDING_OFFLINE_MESSAGE;
  }
}

function sharePendingMessage(reason: EpicSharePromotionPendingReason): string {
  switch (reason) {
    case "recent-attempt":
      return "This task is still being copied to the cloud. Nothing is lost — try inviting again in a moment.";
    case "busy":
      return "This task is busy right now, so it hasn't finished reaching the cloud. Let the current work settle, then invite again.";
    case "offline":
      return SHARE_PENDING_OFFLINE_MESSAGE;
    case "unverified":
      return shareUnverifiedMessage(useAuthStore.getState().cloudVerdictLoss);
    case "failed":
      return "This task couldn't be copied to the cloud, so there's nothing for a collaborator to open yet. Retrying won't help on its own — reopen the task, or contact support if it persists.";
  }
}

/**
 * Typed branch helper for callers that need to handle `WORKTREE_BUSY`
 * differently from a generic toast.
 */
export function isWorktreeBusyError(error: HostRpcError): boolean {
  return error.code === "WORKTREE_BUSY";
}

function hostErrorToastMessageWithDetail(
  error: HostRpcError,
  fallback: string,
) {
  const message = hostErrorToastMessage(error, fallback);
  if (message !== fallback) return message;
  if (
    (error.code === "E_HOST_UNSUPPORTED" &&
      !allowsHostUpdateGuidance(hostOfFailedCall(error))) ||
    error.code === "E_COMPUTER_NEEDED"
  ) {
    return fallback;
  }
  const detail = summarizeHostErrorDetail(error.message);
  if (detail.length === 0 || detail === fallback) return fallback;
  return `${fallback} ${detail}`;
}

/**
 * How much of one host detail line a toast will show before cutting it.
 *
 * Sized from the failure this exists for: a `git worktree add` refusal names
 * one branch, one absolute path and the git reason - around 190 characters
 * for a realistic worktree under a nested repo - and cutting THAT is what a
 * cap must not do, since the last clause ("a branch named 'x' already exists")
 * is the whole point. Anything materially longer is a diagnostic dump, not a
 * sentence, and the ellipsis is the honest thing to show for it.
 */
const HOST_ERROR_DETAIL_MAX_CHARS = 240;

/**
 * Bound a free-form host message down to something a toast can be.
 *
 * Host detail is UNBOUNDED by construction, and the producer this helper's
 * `epic.createChat` caller targets is the clearest case: `worktreeCreateFailed`
 * joins ONE line per failed workspace, each carrying an absolute path plus raw
 * git stderr. Appended verbatim that is an arbitrarily tall toast full of local
 * paths and command diagnostics.
 *
 * So: the first non-empty line, character-capped, and an explicit count of what
 * was dropped. The count is not decoration - taking the first line silently
 * would hide that two other folders also failed, which is exactly the kind of
 * quiet omission this whole change set exists to remove. Blank lines are
 * dropped before counting so a trailing newline never claims a phantom entry.
 *
 * No details/expand affordance deliberately: the first line names the first
 * failing folder AND its reason, which is what someone acts on, and a
 * disclosure widget is a surface to design rather than a bound to enforce.
 */
function summarizeHostErrorDetail(raw: string): string {
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";
  const head = truncateWithEllipsis(lines[0], HOST_ERROR_DETAIL_MAX_CHARS);
  return lines.length === 1 ? head : `${head} (+${lines.length - 1} more)`;
}

function truncateWithEllipsis(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trimEnd()}…`;
}

function isLastOwnerRevokeError(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("cannot revoke the last owner") ||
    normalized.includes("can't revoke the last owner") ||
    normalized.includes("cannot revoke the only owner") ||
    normalized.includes("can't revoke the only owner")
  );
}

/**
 * One connection-level cause produces one dedupe key, regardless of which
 * request tripped over it. Keying by `method:requestId` minted a fresh feed
 * entry and toast per failed call, so an auth outage (e.g. a JWKS fetch
 * failing) stacked identical "Please sign in again." rows as fast as
 * background calls hit it. With a cause key, the store's upsert and sonner's
 * id-replacement collapse repeats into one entry that resurfaces (unread,
 * fresh timestamp, latest detail) each time the cause fires again.
 */
function hostErrorDedupeKey(error: HostRpcError): string | null {
  if (error.fatalDetails !== null) {
    return `${error.code}:${error.fatalDetails.code}`;
  }
  if (error instanceof HostTransportFailureError) {
    return "transport";
  }
  return null;
}

function emitHostFatalErrorNotification(
  error: HostRpcError,
  message: string,
): void {
  if (error.fatalDetails === null) return;
  // A capability gap (older host lacking an optional method) is not a genuine
  // operation failure - it carries fatal details but must not spawn a
  // persistent app-local failure row. The one-shot toast already delivers the
  // upgrade guidance; a lingering feed entry would just be noise. This mirrors
  // `toastFromBackgroundHostError`, which suppresses `E_HOST_UNSUPPORTED`
  // outright. A refusal its reason decides is not a capability gap.
  if (
    error.code === "E_HOST_UNSUPPORTED" &&
    reasonedDoorRefusal(error) === null
  )
    return;
  const dedupeKey = hostErrorDedupeKey(error);
  emitHostErrorNotification({
    id: dedupeKey ?? `${error.method}:${error.requestId}`,
    message,
    detail: error.fatalDetails.reason,
    payload: null,
  });
}

function hostUpdateNeededToast(): void {
  toast(HOST_UPDATE_SKEW_COPY.title, { id: TRANSPORT_NOTICE_TOAST_ID });
}

/** Check at a press, including presses that schedule work for a later effect. */
export function showHostUpdateNeededForGesture(hostId: string | null): boolean {
  if (hostId === null) return false;
  const entry = readHostDirectoryEntry(hostId);
  if (
    entry === null ||
    !hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)
  ) {
    return false;
  }
  hostUpdateNeededToast();
  return true;
}
