/**
 * The single settlement authority for an interview block.
 *
 * The runtime accumulator and host use the same pure policy for live
 * settlements, detached rewrites, replay, reconciliation and forks. Keep
 * it free of I/O and host dependencies. Cleanup must preserve a user's
 * Skip reason, and a restart must not reopen an accepted interview.
 *
 * Replaying a settlementId preserves canonical authority. Diagnostics
 * deduplicate independently by diagnosticId, and a replay can still
 * report delivery progress.
 *
 * The key property is MONOTONICITY: no later, weaker event removes an
 * established fact. Every rule below is a specialization of that.
 */
import type {
  InterviewAnswer,
  InterviewBlock,
  InterviewDeliveryProjection,
  InterviewOutcome,
  InterviewSelectionEvidence,
  InterviewSettlementAuthority,
  InterviewSettlementDiagnostic,
} from "@traycer/protocol/persistence/epic/content-blocks";

/** Who produced a settlement. Reconciliation replays the ORIGINAL source. */
export type InterviewSettlementSource = InterviewSettlementAuthority["source"];

/**
 * One canonical settlement fact, as the durable interview event carries it.
 *
 * `answers` are submitted answers (the only form a provider ever sees).
 * `draftAnswers` are saved-but-unsent values from an explicit Skip - history
 * only. `reason` is user-visible text; content-free cleanup codes belong in
 * `diagnostic`, never here.
 *
 * Diagnostics can survive a lost settlement. Delivery progress belongs
 * only to the canonical settlement.
 */
export interface InterviewSettlement {
  readonly settlementId: string;
  readonly outcome: InterviewOutcome;
  readonly answers: InterviewAnswer[];
  readonly draftAnswers: InterviewAnswer[];
  readonly reason: string | null;
  readonly source: InterviewSettlementSource;
  /** Content-free cleanup/conflict/delivery code, or null. */
  readonly diagnostic: InterviewSettlementDiagnostic | null;
  /**
   * A detached settlement owns its outbox item. A new winner replaces the
   * projection even with null, since inheriting a previous item's delivery
   * would misreport the new answer. On replay of the same settlement, null
   * means unreported and clears nothing. Ignore unrelated projections.
   */
  readonly delivery: InterviewDeliveryProjection | null;
  /**
   * Wall-clock ms. Advance only on a real change so replay preserves
   * rendered order.
   */
  readonly timestamp: number;
}

export interface InterviewSettlementPatch {
  readonly status: InterviewBlock["status"];
  readonly answers: InterviewAnswer[];
  readonly error: string | null;
  readonly outcome: InterviewOutcome | null;
  readonly draftAnswers: InterviewAnswer[];
  readonly settlement: InterviewSettlementAuthority | null;
  readonly diagnostics: InterviewSettlementDiagnostic[];
  readonly delivery: InterviewDeliveryProjection | null;
  /**
   * Carried through unchanged by `applyInterviewSettlement`. See the schema
   * field for why it exists.
   */
  readonly settlementExtensions: Record<string, unknown>;
  readonly timestamp: number;
}

export interface InterviewSettlementResult {
  /**
   * False ⇒ the patch is field-for-field what the block already says. Callers
   * skip the write and, crucially, skip the broadcast: a re-applied settlement
   * must not look like a fresh one to a renderer.
   */
  readonly changed: boolean;
  readonly patch: InterviewSettlementPatch;
}

/** The block fields the reducer reads. Kept structural so a caller holding a
 * partially-parsed or raw-overlaid block can still reduce against it. */
export type ReducibleInterviewBlock = Pick<
  InterviewBlock,
  | "status"
  | "answers"
  | "error"
  | "outcome"
  | "draftAnswers"
  | "settlement"
  | "diagnostics"
  | "delivery"
  | "settlementExtensions"
  | "timestamp"
>;

/**
 * Both write paths return this shape when nothing changes. The
 * InterviewSettlementPatch type checks the owned fields at compile time.
 */
export function ownedPatch(
  block: ReducibleInterviewBlock,
): InterviewSettlementPatch {
  return {
    status: block.status,
    answers: block.answers,
    error: block.error,
    outcome: block.outcome,
    draftAnswers: block.draftAnswers,
    settlement: block.settlement,
    diagnostics: block.diagnostics,
    delivery: block.delivery,
    settlementExtensions: block.settlementExtensions,
    timestamp: block.timestamp,
  };
}

function sameStrings(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function sameNumbers(
  left: ReadonlyArray<number>,
  right: ReadonlyArray<number>,
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

/**
 * In-process callers may omit selection. Treat it like null on either
 * side so replaying an equivalent answer leaves the block unchanged.
 */
function sameSelection(
  left: InterviewSelectionEvidence | null,
  right: InterviewSelectionEvidence | null,
): boolean {
  const leftValue = left ?? null;
  const rightValue = right ?? null;
  if (leftValue === null || rightValue === null) {
    return leftValue === rightValue;
  }
  return (
    leftValue.questionIndex === rightValue.questionIndex &&
    leftValue.customText === rightValue.customText &&
    sameNumbers(leftValue.optionIndices, rightValue.optionIndices) &&
    sameStrings(leftValue.optionLabels, rightValue.optionLabels)
  );
}

/**
 * Compare bounded answer arrays structurally. Fresh arrays on replay
 * would otherwise trigger redundant persistence and broadcasts.
 */
function sameAnswers(
  left: ReadonlyArray<InterviewAnswer>,
  right: ReadonlyArray<InterviewAnswer>,
): boolean {
  return (
    left.length === right.length &&
    left.every((answer, index) => {
      const other = right[index];
      return (
        answer.questionId === other.questionId &&
        answer.question === other.question &&
        answer.notes === other.notes &&
        sameStrings(answer.values, other.values) &&
        sameSelection(answer.selection, other.selection)
      );
    })
  );
}

function sameDiagnostics(
  left: InterviewSettlementDiagnostic[],
  right: InterviewSettlementDiagnostic[],
): boolean {
  return left === right;
}

function sameAuthority(
  left: InterviewSettlementAuthority | null,
  right: InterviewSettlementAuthority | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.settlementId === right.settlementId && left.source === right.source
  );
}

/**
 * Compare every field. Even a generation-only change must persist or a
 * superseded attempt can outrank stored pending, delivering or failed
 * state. Delivered is terminal across generations.
 */
function sameDelivery(
  left: InterviewDeliveryProjection | null,
  right: InterviewDeliveryProjection | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.deliveryId === right.deliveryId &&
    left.status === right.status &&
    left.retryable === right.retryable &&
    left.generation === right.generation
  );
}

/**
 * Merge diagnostics, deduplicated by `diagnosticId`.
 *
 * Returns the SAME array reference when nothing is added, so `changed`
 * detection below stays a reference comparison rather than a deep walk over a
 * list that grows with every retry.
 */
function mergeDiagnostics(
  existing: InterviewSettlementDiagnostic[],
  incoming: InterviewSettlementDiagnostic | null,
): InterviewSettlementDiagnostic[] {
  if (incoming === null) return existing;
  if (existing.some((entry) => entry.diagnosticId === incoming.diagnosticId)) {
    return existing;
  }
  return [...existing, incoming];
}

/**
 * Adapters and durable metadata can bypass the schema's selection default.
 * Write explicit null for missing selections. sameSelection also handles
 * missing keys in existing blocks.
 */
function normalizeAnswer(answer: InterviewAnswer): InterviewAnswer {
  return answer.selection === undefined || answer.selection === null
    ? { ...answer, selection: null }
    : answer;
}

function normalizeAnswers(answers: InterviewAnswer[]): InterviewAnswer[] {
  return answers.some(
    (answer) => answer.selection === undefined || answer.selection === null,
  )
    ? answers.map(normalizeAnswer)
    : answers;
}

/**
 * Progress within an attempt. The delivered state is terminal across attempts.
 */
const DELIVERY_RANK: Readonly<
  Record<InterviewDeliveryProjection["status"], number>
> = {
  pending: 0,
  delivering: 1,
  failed: 2,
  delivered: 3,
};

/**
 * Callers must match the canonical settlement before merging outbox
 * updates. Replay, reconnect and reconciliation may reorder them.
 * A missing projection can be filled. Different delivery ids are
 * incomparable, so only reconcileInterviewDelivery can repair a wrong id.
 *
 * For one id, delivered wins before generation. Otherwise a newer attempt
 * wins, allowing a retry to move from failed to pending while rejecting
 * stale pending updates. Within an attempt use rank, then prefer
 * retryable: false on ties.
 *
 * Nonterminal updates converge regardless of arrival order. If two
 * delivered projections disagree, retain the first one's labels, including
 * generation. Their terminal state agrees.
 */
function mergeDelivery(
  existing: InterviewDeliveryProjection | null,
  incoming: InterviewDeliveryProjection | null,
): InterviewDeliveryProjection | null {
  if (incoming === null) return existing;
  if (existing === null) return incoming;

  if (existing.deliveryId !== incoming.deliveryId) return existing;

  // A later attempt cannot undo delivery to the provider.
  if (existing.status === "delivered") return existing;
  if (incoming.status === "delivered") return incoming;

  if (incoming.generation > existing.generation) return incoming;
  if (incoming.generation < existing.generation) return existing;
  if (DELIVERY_RANK[incoming.status] > DELIVERY_RANK[existing.status]) {
    return incoming;
  }
  if (DELIVERY_RANK[incoming.status] < DELIVERY_RANK[existing.status]) {
    return existing;
  }

  // Never promise an automatic retry the outbox has ruled out.
  return incoming.retryable ? existing : incoming;
}

/**
 * Preserve the first accepted GUI settlement because it records the user's
 * decision. GUI authority can displace runtime authority. Once an outcome
 * exists, a later failure is cleanup and may only contribute a diagnostic
 * or same-settlement delivery progress.
 */
function settlementWins(
  block: ReducibleInterviewBlock,
  settlement: InterviewSettlement,
): boolean {
  if (settlement.outcome === "failed" && block.outcome !== null) return false;
  const existing = block.settlement;
  if (existing !== null) {
    if (existing.source === "gui") return false;
    return settlement.source === "gui";
  }
  // An unknown source can parse as null while its outcome survives. Give
  // that outcome at least runtime authority. A runtime replay cannot claim
  // authorship or erase a Skip. Only a block missing both facts is open
  // to repair by the first settlement.
  if (block.outcome !== null) return settlement.source === "gui";
  return true;
}

/**
 * Apply one canonical settlement to an interview block.
 */
export function applyInterviewSettlement(
  block: ReducibleInterviewBlock,
  settlement: InterviewSettlement,
): InterviewSettlementResult {
  const incomingAnswers = normalizeAnswers(settlement.answers);
  // Only an explicit Skip can represent saved, unsent work.
  const incomingDrafts =
    settlement.outcome === "skipped"
      ? normalizeAnswers(settlement.draftAnswers)
      : [];

  const alreadyApplied =
    block.settlement !== null &&
    block.settlement.settlementId === settlement.settlementId;

  // Duplicates and cleanup must preserve the user-visible reason.
  const wins = !alreadyApplied && settlementWins(block, settlement);

  // Runtime adapters may first emit a structurally valid but empty resolution
  // and later provide the actual answers. Preserve the first settlement's
  // authority/identity, but allow this one monotone payload repair. It cannot
  // replace non-empty content, cross GUI authority, or change the outcome.
  const fillsEmptyRuntimeAnswers =
    !wins &&
    !alreadyApplied &&
    block.settlement?.source === "runtime" &&
    block.outcome === "answered" &&
    block.answers.length === 0 &&
    settlement.source === "runtime" &&
    settlement.outcome === "answered" &&
    incomingAnswers.length > 0;

  // Apart from the runtime repair above, only a winner can supply answers.
  // Keep existing answers on empty input unless a Skip wins. OpenCode can
  // resolve with real answers and later emit an empty resolution because
  // the converter cannot parse its question tool's English output.
  const answersSource = fillsEmptyRuntimeAnswers
    ? incomingAnswers
    : wins
      ? incomingAnswers.length > 0
        ? incomingAnswers
        : block.answers
      : block.answers;
  const outcome = wins ? settlement.outcome : block.outcome;

  // Legacy rows must remain readable even with contradictory drafts.
  // Enforce Skip-only drafts on every write, including a losing settlement
  // that adds only a diagnostic or delivery update.
  const mergedDrafts =
    outcome !== "skipped"
      ? []
      : wins
        ? incomingDrafts.length > 0
          ? incomingDrafts
          : block.draftAnswers
        : block.draftAnswers;

  // Old renderers use status, answers and error. Derive these from the
  // merged outcome. A winning Skip clears submitted answers and exposes
  // the skip reason. A failure without a reason preserves the old error.
  const answers = wins && outcome === "skipped" ? [] : answersSource;
  const status =
    outcome === null
      ? block.status
      : outcome === "answered"
        ? "completed"
        : "errored";
  const error = !wins
    ? block.error
    : outcome === "answered"
      ? null
      : outcome === "skipped"
        ? settlement.reason
        : (settlement.reason ?? block.error);

  const authority = wins
    ? { settlementId: settlement.settlementId, source: settlement.source }
    : block.settlement;
  const diagnostics = mergeDiagnostics(
    block.diagnostics,
    settlement.diagnostic,
  );
  // Only a replay may merge progress. A winner brings its own projection,
  // including null, and an unrelated loser cannot fill even an empty slot.
  const delivery = wins
    ? settlement.delivery
    : alreadyApplied
      ? mergeDelivery(block.delivery, settlement.delivery)
      : block.delivery;

  const changed =
    status !== block.status ||
    !sameAnswers(answers, block.answers) ||
    error !== block.error ||
    outcome !== block.outcome ||
    !sameAnswers(mergedDrafts, block.draftAnswers) ||
    !sameAuthority(authority, block.settlement) ||
    !sameDiagnostics(diagnostics, block.diagnostics) ||
    !sameDelivery(delivery, block.delivery);

  return {
    changed,
    patch: {
      status,
      answers,
      error,
      outcome,
      draftAnswers: mergedDrafts,
      settlement: authority,
      diagnostics,
      delivery,
      settlementExtensions: block.settlementExtensions,
      // Late diagnostics or delivery updates must never move a block back
      // in rendered order. Replays without changes leave its time intact.
      timestamp: changed
        ? Math.max(settlement.timestamp, block.timestamp)
        : block.timestamp,
    },
  };
}

/**
 * Only authoritative outbox reconciliation may replace a cached delivery
 * id for the same settlement. One settlement owns one item, but a fork or
 * interrupted write can leave the wrong id cached. Ordinary replay cannot
 * tell which id is correct.
 *
 * Ignore a missing or mismatched settlement. It may have changed since
 * the outbox read, and repair would attach delivery to the wrong answer.
 * Return the reducer's patch shape for the same persistence path.
 *
 * Exported for Phase 2: the host's outbox reconciliation calls this, and
 * nothing else may swap a delivery identity.
 */
export function reconcileInterviewDelivery(
  block: ReducibleInterviewBlock,
  authoritative: {
    /** The settlement this outbox item belongs to. */
    readonly settlementId: string;
    /** What the outbox actually holds for it. */
    readonly delivery: InterviewDeliveryProjection;
    readonly timestamp: number;
  },
): InterviewSettlementResult {
  const owned = ownedPatch(block);
  if (
    block.settlement === null ||
    block.settlement.settlementId !== authoritative.settlementId
  ) {
    return { changed: false, patch: owned };
  }

  // Repair a conflicting id wholesale. For the same id, preserve progress.
  const delivery =
    block.delivery !== null &&
    block.delivery.deliveryId === authoritative.delivery.deliveryId
      ? mergeDelivery(block.delivery, authoritative.delivery)
      : authoritative.delivery;

  // Repair legacy drafts here too, even if this block only sees outbox
  // reconciliation. Saved drafts require an explicit Skip.
  const draftAnswers = block.outcome === "skipped" ? block.draftAnswers : [];

  const changed =
    !sameDelivery(delivery, block.delivery) ||
    !sameAnswers(draftAnswers, block.draftAnswers);
  return {
    changed,
    patch: {
      ...owned,
      draftAnswers,
      delivery,
      timestamp: changed
        ? Math.max(authoritative.timestamp, block.timestamp)
        : block.timestamp,
    },
  };
}

/**
 * Authority, an outcome or a terminal legacy status each prevent reopening.
 * Legacy status alone cannot distinguish a Skip from a failure or supply
 * a canonical outcome. settledInterviewBlockIds also checks the event log.
 */
export function isInterviewBlockSettled(
  block: Pick<ReducibleInterviewBlock, "status" | "outcome" | "settlement">,
): boolean {
  return (
    block.settlement !== null ||
    block.outcome !== null ||
    block.status !== "streaming"
  );
}

/**
 * Hydration and notification reconciliation must agree. Accept either
 * block or event evidence because a crash can leave a durable settlement
 * event without its block projection, and old blocks can lack events.
 */
export function settledInterviewBlockIds(input: {
  readonly blocks: ReadonlyArray<
    Pick<ReducibleInterviewBlock, "status" | "outcome" | "settlement"> & {
      readonly blockId: string;
    }
  >;
  /** Block ids with a canonical settlement event in the durable log. */
  readonly settlementEventBlockIds: Iterable<string>;
}): ReadonlySet<string> {
  const settled = new Set<string>(input.settlementEventBlockIds);
  for (const block of input.blocks) {
    if (isInterviewBlockSettled(block)) settled.add(block.blockId);
  }
  return settled;
}
