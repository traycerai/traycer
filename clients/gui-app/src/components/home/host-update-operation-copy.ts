import type {
  FleetUpdateView,
  FleetUpdateViewKind,
} from "@/lib/host/fleet-update/fleet-update-view";
import { formatHostTransfer } from "@/lib/host/host-progress-copy";
import { hostUpdateFailureMessage } from "@traycer-clients/shared/host-update/store-format-refusal-copy";
import { HOST_STORE_FORMAT_FLOOR_CODE } from "@traycer/protocol/config/host-update-attempt";

/**
 * The one place an update phase becomes words.
 *
 * Shared by the landing banner, the Settings selector badge and the
 * selected-host Overview so the three cannot describe the same attempt
 * differently — which is the whole reason the projection is a single function
 * one layer down.
 *
 * The governing rule: **"Updating this host…" is not**
 * **sufficient. Every active operation names its phase.** So there is no generic
 * fallback string here; each arm says what is actually happening.
 */

export interface UpdateOperationCopy {
  /** The sentence. Names the phase, never a generic "updating". */
  readonly primary: string;
  /**
   * The screen-reader label. Includes host name, target and phase so two hosts
   * updating at once are distinguishable by ear — the accessibility
   * requirement, and one that the visible copy alone does not satisfy because
   * the banner's host is implied by its placement.
   */
  readonly accessibleLabel: string;
  /**
   * Whether phase changes should be announced politely. Failures use alert
   * semantics instead, so the caller picks the live-region politeness from
   * this rather than hard-coding one for the whole banner.
   */
  readonly assertive: boolean;
  /**
   * Whether the CALLER still has to mark this view as not-current.
   *
   * `false` when {@link primary} already says so in words. A qualified view has
   * two possible renderings — a live phase the host could not confirm
   * ("Downloading update to v2, (last known)") and a phase we simply stopped
   * being able to refresh ("Last seen: Downloading update to v2") — and the
   * second carries the qualification inside the sentence. Without this flag a
   * surface appending its own marker produces "Last seen: Downloading update to
   * v2 (last known)", which reads as two different claims about one fact.
   */
  readonly needsQualifiedMarker: boolean;
}

export function describeUpdateOperation(input: {
  readonly view: FleetUpdateView;
  readonly hostName: string;
  /**
   * Whether this surface's CLI-FLOOR lane is active — the executing CLI on that
   * machine is below the projected release's floor, so the region is rendering
   * the remedy row and its `Show installation help` instead of Update now.
   *
   * It changes exactly one sentence: a work park's. See
   * {@link waitingForWorkSentence}. Everything else about a floor-blocked host
   * is already said by the remedy row itself, and this must never become a
   * general "the floor is unmet" annotation on unrelated phases — a download in
   * flight is not blocked by a floor the summary walk found on some other
   * candidate.
   *
   * `false` from the landing banner, and that is not an oversight: the banner
   * has no floor lane and no installation-help affordance, so the substituted
   * sentence would name a way forward that is nowhere on that screen. The
   * count sentence is at least honest there, and Settings is one click away.
   */
  readonly cliFloorBlocked: boolean;
  readonly automaticActivation?: boolean;
}): UpdateOperationCopy {
  const { view, hostName } = input;
  const sessionCount = view.blockingSessionCount;
  const primary =
    input.automaticActivation && view.kind === "waiting-to-activate"
      ? waitingForWorkSentence(sessionCount === 0 ? null : sessionCount, false)
      : primarySentence(view, input.cliFloorBlocked);
  return {
    primary,
    accessibleLabel: `${hostName}: ${primary}`,
    // A RETAINED failure is not asserted. `kind` is `unknown` for anything we
    // are only remembering, so this reads the present tense only — announcing
    // "update failed" with alert semantics for a failure we saw before losing
    // contact would interrupt someone over old news.
    assertive: view.kind === "failed",
    needsQualifiedMarker: view.qualified && !carriesQualificationInline(view),
  };
}

/** True exactly when {@link primarySentence} spells the qualification out. */
function carriesQualificationInline(view: FleetUpdateView): boolean {
  return view.kind === "unknown" && view.lastKnownKind !== null;
}

function primarySentence(
  view: FleetUpdateView,
  cliFloorBlocked: boolean,
): string {
  if (view.kind === "unknown") {
    const lastKnown = view.lastKnownKind;
    // Nothing retained: say only what is true, which is nothing.
    if (lastKnown === null || lastKnown === "unknown") {
      return "Update state unknown";
    }
    // The phase we last saw, marked as past IN THE SENTENCE. The projection
    // keeps this precisely so an offline host can still be described — the
    // experience contract's offline row asks for the last known state, and
    // before the view carried it the only available answer was the generic
    // unknown above.
    return `Last seen: ${phaseSentence(lastKnown, view, cliFloorBlocked)}`;
  }
  return phaseSentence(view.kind, view, cliFloorBlocked);
}

/**
 * The bare version label, ` v<target>`, or "" when the host reported none.
 *
 * Separate from {@link versionSuffix} because two sentences want the version
 * WITHOUT the preposition: "Installed v2.1.0", never "Installed to v2.1.0".
 */
function versionLabel(target: string | null): string {
  return target === null ? "" : ` v${target}`;
}

/**
 * Every phase that names a version as a destination uses this, and it is empty
 * when the host did not report one — a sentence must never read "Downloading
 * update to v".
 */
function versionSuffix(target: string | null): string {
  return target === null ? "" : ` to${versionLabel(target)}`;
}

/**
 * One phase's sentence, keyed by kind.
 *
 * A TABLE rather than a switch, and the switch is what it replaced. A
 * `Record<FleetUpdateViewKind, …>` keeps exactly the exhaustiveness the switch
 * gave — a new kind is a missing key and a type error — while costing no
 * cyclomatic budget. The switch had spent all of it: oxlint caps a function at
 * 16 and a switch spends one per arm, so the sixteenth view kind put this
 * function over on its own. Same construct the two badge tables and the two
 * gate tables now use, and the same one `STATUS_WORD` has always used.
 *
 * Each arm still takes the kind as data rather than reading `view.kind`, which
 * is what lets the retained-phase sentence reuse this table instead of growing
 * a parallel one. A second table is how "Downloading update" and "last seen
 * downloading" end up disagreeing about a version suffix.
 */
interface PhaseSentenceContext {
  readonly view: FleetUpdateView;
  readonly cliFloorBlocked: boolean;
  /** `view.targetVersion`, hoisted because most arms need it. */
  readonly target: string | null;
  /** ` to v<target>`, or "" when the host reported no target. */
  readonly to: string;
}

const PHASE_SENTENCE: Record<
  FleetUpdateViewKind,
  (context: PhaseSentenceContext) => string
> = {
  // The coarse marker's whole vocabulary: in flight, phase unknown. Never
  // narrower than that — "Installing" during a three-minute download reads as
  // a stall, and the marker cannot tell the two apart.
  updating: ({ to }) => `Updating host${to}`,
  downloading: ({ to }) => `Downloading update${to}`,
  preparing: ({ to }) => `Preparing update${to}`,
  applying: ({ to }) => `Installing update${to}`,
  "waiting-for-work": ({ view, cliFloorBlocked }) =>
    waitingForWorkSentence(view.blockingSessionCount, cliFloorBlocked),
  // A parked activation must NOT
  // keep saying "Updating". It is placed, it is waiting for a restart, and the
  // host is still serving in the meantime.
  "waiting-to-activate": () => "Update installed — restart host to finish",
  restarting: ({ to }) => `Restarting host${to}`,
  reconnecting: () => "Waiting for host to reconnect",
  verifying: ({ to }) => `Verifying updated host${to}`,
  complete: ({ target }) => completeSentence(target),
  failed: ({ view }) => failedSentence(view.errorMessage, view.errorCode),
  // The success first, because the ORDER is the message: the update landed, and
  // the leftover is bookkeeping. Leading with the bookkeeping would read as a
  // qualification on the success.
  //
  // A STATE, not an action. This was "Finalizing the update record." —
  // present-continuous, and wrong, because nothing is in progress: the record is
  // concluded by the next update RUN, so no work is happening on this host and
  // the card has no expiry of its own. (`complete` retires when the record goes
  // terminal and the host moves to `idle`; this kind is DEFINED by a record that
  // has not concluded.) A card with no Retry, no Diagnostics, no poll and no
  // affordance could therefore carry a claim of ongoing work indefinitely — the
  // one sentence on it that gets falser the longer it is shown.
  //
  // The closing clause is what makes the fact bearable: naming the record is
  // right (it is why `traycer host update` just exited non-zero, and a bare
  // "Updated" would leave that contradiction unexplained), but "still open"
  // alone is jargon on a surface offering nothing to do about it. Saying what
  // closes it says nothing is owed of the reader.
  //
  // Deliberately true in both worlds: today nothing on this host ever concludes
  // the record, and once the host reconciler closes that gap the state becomes
  // transient. This sentence survives that change; a present-continuous one
  // would only have become correct by accident.
  //
  // `to` collapses to "" for a null target, so this can never read "Updated to
  // v." — but that is a property of the FUNCTION, not a host state on this
  // route. No such host exists here: `targetVersion` is `z.string().min(1)` on
  // the wire (`protocol/host/status/contracts.ts`), `attemptOperationView`
  // copies it unmodified, and it is the only producer of this kind. The null
  // branch is reachable for other kinds, from the record and coarse legs.
  //
  // Stated that way because the earlier wording here claimed "a host that named
  // no version reads …", asserting a reachability that does not hold — the AA3
  // class, and with the same downstream cost: it is the sentence a reviewer
  // would cite to justify writing the null pin as a host scenario, which is
  // exactly what happened.
  "finalizing-record": ({ to }) =>
    `Updated${to}. The update record is still open; the next update reconciles it.`,
  // "Installed", not "Updated": the bytes are placed at the target and the host
  // is serving, but nothing verified that it is serving THEM. Q11's sentence may
  // claim the update landed because the version proves it; this one may not, and
  // the two must not converge in wording.
  //
  // A refusal is an ANSWER, so this is not "unreachable" either — naming what
  // the host did ("refused Traycer's authenticated check") is the whole
  // diagnostic value, and it is what tells a reader this is a credential or
  // permission problem rather than a broken update.
  //
  // Ends at the affordance, like `unavailable` below and the floor park above:
  // the card offers Diagnostics and the panel carries the detail. Naming a
  // terminal command here as well would be two remedies for one blocker — the
  // layered narration this page keeps deleting.
  //
  // `versionLabel`, not `to`: this sentence reads "Installed v2.1.0", never
  // "Installed to v2.1.0".
  "verification-refused": ({ target }) =>
    `Installed${versionLabel(target)}. The host is running but refused Traycer's authenticated check, so the update was not verified — see Diagnostics`,
  // Deliberately not "failed". The record could not be read; the update may be
  // fine. This wording points at the repair path Diagnostics offers.
  unavailable: () => "Update status unavailable — see Diagnostics",
  // Unreachable through `primarySentence`, which handles `unknown` above so it
  // can consult the retained phase. Kept because the table is exhaustive, and a
  // retained `unknown` — a host we never learned anything about — must still
  // produce a sentence.
  unknown: () => "Update state unknown",
  idle: () => "Host is up to date",
};

function phaseSentence(
  kind: FleetUpdateViewKind,
  view: FleetUpdateView,
  cliFloorBlocked: boolean,
): string {
  const target = view.targetVersion;
  return PHASE_SENTENCE[kind]({
    view,
    cliFloorBlocked,
    target,
    to: versionSuffix(target),
  });
}

function whilePhase(
  kind: FleetUpdateViewKind,
): (context: PhaseSentenceContext) => string {
  return (context) => {
    const sentence = PHASE_SENTENCE[kind](context);
    return `while ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;
  };
}

const LAST_SEEN_CLAUSE: Record<
  FleetUpdateViewKind,
  ((context: PhaseSentenceContext) => string) | null
> = {
  updating: whilePhase("updating"),
  downloading: whilePhase("downloading"),
  preparing: whilePhase("preparing"),
  applying: whilePhase("applying"),
  verifying: whilePhase("verifying"),
  restarting: whilePhase("restarting"),
  reconnecting: ({ to }) => `while restarting to finish the update${to}`,
  "waiting-for-work": ({ to }) =>
    `while the update${to} waited for work to finish`,
  "waiting-to-activate": ({ target }) =>
    target === null
      ? "with an update installed and waiting for a restart"
      : `with v${target} installed and waiting for a restart`,
  complete: null,
  failed: null,
  "finalizing-record": null,
  "verification-refused": null,
  unavailable: null,
  unknown: null,
  idle: null,
};

/**
 * The phase a host was last seen in, as the clause the Overview's offline
 * notice carries ("Can't reach build-box — last seen while downloading
 * update to v1.5.1."), or `null` when no update was in flight.
 *
 * Reads the RETAINED phase (`lastKnownKind`) for an `unknown` view and the
 * view's own kind otherwise. Only the in-flight phases earn a clause, the same
 * set the picker's retained word calls "updating"; a failure or a finished
 * update is not something the host was in the middle of.
 *
 * The running phases reuse {@link PHASE_SENTENCE}, so the clause and the card
 * cannot disagree about a version suffix. The two parks and the reconnect
 * are worded here because their card sentences are instructions ("restart
 * host to finish") or name a wait that no longer applies. A clause has to
 * describe the past.
 */
export function describeLastSeenUpdateClause(
  view: FleetUpdateView,
): string | null {
  const kind = view.kind === "unknown" ? view.lastKnownKind : view.kind;
  if (kind === null) return null;
  const clause = LAST_SEEN_CLAUSE[kind];
  if (clause === null) return null;
  const target = view.targetVersion;
  return clause({
    view,
    cliFloorBlocked: false,
    target,
    to: versionSuffix(target),
  });
}

/**
 * Names the BLOCKER rather than the phase, because this is the one active state
 * a person can act on — and the count is what makes the Force affordance beside
 * it legible. A `null` count keeps the sentence deliberately unquantified
 * rather than saying "0".
 */
function waitingForWorkSentence(
  blockingSessionCount: number | null,
  cliFloorBlocked: boolean,
): string {
  // The FLOOR outranks the count, because on a floor-blocked host the count is
  // not merely uninformative — it is false. Observed on real hardware: an
  // rc-era CLI in the slot, a host sitting `Online · Idle`, and the card
  // reading "Update waits for 0 sessions to finish" while the host's
  // reconciler refused the resume every tick. Nothing was finishing because
  // nothing was running; what the park was waiting for was a CLI that could
  // carry the release at all.
  //
  // It points at the affordance rather than restating the fix: the remedy row
  // is on screen with its own sentence and its own `Show installation help`,
  // and two full remedies for one blocker is the layered narration this page
  // keeps deleting — hence the same shape as `Update status unavailable — see
  // Diagnostics` above.
  //
  // That the row is the ONLY way forward is the CALLER's finding, not a fact
  // about the floor. It holds for a record-derived staged wait, whose Force
  // update… the floor gate withholds (a floored stage is not offerable), and
  // NOT for a bound attempt, whose Force routes to `host.update.continue`
  // against a different floor entirely and can render live beside this
  // sentence. So the Overview passes `false` whenever it is showing a working
  // force control for the park — see `host-overview-panel.tsx`, which is where
  // that question can be answered.
  //
  // Only the WORK park. `waiting-to-activate` names a restart, and a restart
  // into bytes that are already placed is not something a CLI upgrade unblocks;
  // substituting there would trade one wrong sentence for another.
  if (cliFloorBlocked) {
    return "Update waits for Traycer's command-line tools to be updated — see installation help";
  }
  // "Waits", not "will continue": the park is a fact about the stage, and
  // what resumes it is the next update run - a host's own automatic check
  // where one is enabled, or the next Update now - which this sentence has
  // no evidence of. The same copy serves the attempt's own park and the
  // record-derived legacy one.
  if (blockingSessionCount === null) {
    return "Update waits for work to finish";
  }
  return `Update waits for ${describeSessions(blockingSessionCount)} to finish`;
}

function completeSentence(targetVersion: string | null): string {
  return targetVersion === null
    ? "Host updated"
    : `Updated to v${targetVersion}`;
}

function failedSentence(
  errorMessage: string | null,
  errorCode: string | null,
): string {
  if (errorCode === HOST_STORE_FORMAT_FLOOR_CODE) {
    return `Update failed: ${hostUpdateFailureMessage(errorCode, errorMessage ?? "")}`;
  }
  return errorMessage === null
    ? "Update failed"
    : `Update failed: ${errorMessage}`;
}

function describeSessions(count: number): string {
  return count === 1 ? "1 session" : `${String(count)} sessions`;
}

/**
 * The percentage to render, or `null` for an explicitly indeterminate operation.
 *
 * `null` here means "use an indeterminate indicator", never "use zero". A
 * zero-width determinate bar and an unmeasured one are indistinguishable for
 * the first instant and then diverge into a claim the host never made.
 */
export function operationProgressPercent(view: FleetUpdateView): number | null {
  return view.progress.kind === "determinate"
    ? Math.round(view.progress.percent)
    : null;
}

/**
 * Whether to draw the progress BAR — as distinct from the numbers beside it.
 *
 * Shared by both surfaces rather than re-derived at each, because they had the
 * same expression written out twice and this adds a third condition to it.
 *
 * That third condition: a RETAINED phase never gets a bar. Text under "Last
 * seen: Downloading update to v2" is a claim about the past and reads as one;
 * an indeterminate bar is an animation, and motion is a claim about the
 * present that no amount of qualifying copy beside it can withdraw. A frozen
 * determinate bar is only marginally better — it invites the "is it stuck?"
 * reading that `projectProgress` already refuses to create for parked
 * attempts. The measured numbers still render, because a static "80 MB of
 * 200 MB" under an explicitly past-tense sentence claims nothing.
 *
 * A `restarting` kind projected from the DURABLE RECORD (D13 — an active
 * record whose holder a probe found alive, within the proof's five-second
 * life) draws the bar for the same reason the wire's `restarting` does, and
 * that is consistent rather than an exception: it is not a retained phase.
 * `kind` is the live phase and `qualified` is false, because a live holder is
 * an observation, not a memory. The instant the proof lapses the projection
 * returns to `unknown` + `lastKnownKind`, and the bar goes with it — through
 * the rule above, with no arm of its own here.
 */
export function showsProgressBar(view: FleetUpdateView): boolean {
  if (view.progress.kind === "none") return false;
  // Parked on live work: the bar would sit still while the sentence explains
  // that it is waiting, which reads as a stall rather than as a pause.
  if (view.kind === "waiting-for-work") return false;
  // `unknown` with progress can only be a retained attempt — a live view never
  // reaches this kind carrying measurements.
  if (view.kind === "unknown") return false;
  return true;
}

/**
 * The measured byte detail — `"80 MB of 200 MB"`, `"80 MB"`, or `null`.
 *
 * INDEPENDENT of {@link operationProgressPercent}, which is the whole point.
 * The contract asks for "real percentage/bytes when known" and the wire makes
 * the three fields separately nullable, so a host streaming an unsized body
 * reports bytes with no percentage at all. Gating the counters on the
 * percentage — which both surfaces effectively did by rendering neither —
 * discarded a complete `80 MB of 200 MB` and left an anonymous moving bar.
 *
 * Formatting goes through `formatHostTransfer`, the app's ONE byte vocabulary.
 * This deliberately does not roll its own: the file that owns that helper
 * records what happened when Settings and the boot surface each had their own
 * (the two disagreed on wording AND on units, MB against MiB, for the same
 * download), and a third copy here would be the same mistake with a longer
 * comment.
 */
export function operationProgressBytes(view: FleetUpdateView): string | null {
  const progress = view.progress;
  if (progress.kind === "none") return null;
  return formatHostTransfer(progress.bytes, progress.totalBytes);
}
