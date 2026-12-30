import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type {
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  applyInterviewSettlement,
  isInterviewBlockSettled,
  reconcileInterviewDelivery,
  type ReducibleInterviewBlock,
} from "@traycer/protocol/host/agent/gui/interview-settlement";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";

type Assistant = Extract<OpenMessage, { readonly role: "assistant" }>;
export type InterviewBlock = Extract<
  OpenContentBlock,
  { readonly type: "interview" }
>;

type InterviewFraming = Pick<InterviewBlock, "toolName" | "questions">;
type SeatedInterview = ReducibleInterviewBlock &
  InterviewFraming & {
    readonly deliveryVersion: number | undefined;
    readonly deliveryObservedAt: number;
    readonly resolvedAt: number | null;
  };

export interface RangeInterviewProgress {
  readonly messageId: string;
  readonly turnId: string;
  readonly blockId: string;
  readonly reusedBlockId: boolean;
  readonly recordVersion: number | undefined;
  readonly indistinguishableSettlements: ReadonlySet<string>;
  readonly settlements: readonly SeatedInterview[];
}

export function interviewProgressKey(fact: RangeInterviewProgress): string {
  return JSON.stringify([fact.messageId, fact.turnId, fact.blockId]);
}

export function interviewBlockIdIsRepeated(
  blocks: readonly OpenContentBlock[],
  blockId: string,
): boolean {
  const matches = (block: OpenContentBlock) =>
    block.type === "interview" && block.blockId === blockId;
  return blocks.findIndex(matches) !== blocks.findLastIndex(matches);
}

/** Record the settled openings and any known reuse on the installed copy. */
export function seatedInterviewProgress(
  message: Assistant,
): readonly RangeInterviewProgress[] {
  const byBlockId = new Map<string, InterviewBlock[]>();
  for (const block of message.blocks) {
    if (block.type !== "interview") continue;
    const peers = byBlockId.get(block.blockId);
    if (peers === undefined) byBlockId.set(block.blockId, [block]);
    else peers.push(block);
  }
  const progress: RangeInterviewProgress[] = [];
  for (const [blockId, blocks] of byBlockId) {
    const reusedBlockId = blocks.length > 1;
    const indistinguishableSettlements = new Set<string>();
    const seen = new Set<string>();
    for (const { settlement } of blocks) {
      if (settlement === null) continue;
      const key = settlementKey(settlement);
      if (seen.has(key)) indistinguishableSettlements.add(key);
      seen.add(key);
    }
    const settlements = blocks.flatMap((block) =>
      block.settlement !== null &&
      (block.outcome !== null || block.delivery?.status === "delivered") &&
      !indistinguishableSettlements.has(settlementKey(block.settlement))
        ? [seatedInterviewOf(block, message.blocksVersion, null)]
        : [],
    );
    if (reusedBlockId || settlements.length > 0)
      progress.push({
        messageId: message.messageId,
        turnId: assistantTurnKey(message),
        blockId,
        reusedBlockId,
        recordVersion: message.blocksVersion,
        indistinguishableSettlements,
        settlements,
      });
  }
  return progress;
}

function settlementKey(
  settlement: NonNullable<InterviewBlock["settlement"]>,
): string {
  return JSON.stringify([settlement.source, settlement.settlementId]);
}

function seatedInterviewOf(
  block: InterviewBlock,
  recordVersion: number | undefined,
  resolvedAt: number | null,
): SeatedInterview {
  const {
    toolName,
    questions,
    status,
    answers,
    error,
    outcome,
    draftAnswers,
    settlement,
    delivery,
    timestamp,
  } = block;
  return {
    toolName,
    questions,
    status,
    answers,
    error,
    outcome,
    draftAnswers,
    settlement,
    delivery,
    timestamp,
    deliveryVersion: recordVersion,
    deliveryObservedAt: timestamp,
    resolvedAt,
    diagnostics: [],
    settlementExtensions: {},
  };
}

export interface RangeInterviewObservation {
  readonly messageId: string;
  readonly turnId: string;
  readonly block: InterviewBlock;
  readonly reusedBlockId: boolean;
  /** A durable lifecycle write whose body the host has yet to confirm. */
  readonly awaitingBody?: boolean;
  /** The canonical lifecycle frame's time, when this client observed it. */
  readonly resolvedAt: number | null;
}

/** Carry a live decision into a fenced reread once its original request retires. */
export function observedInterviewProgress(
  observation: RangeInterviewObservation,
): RangeInterviewProgress {
  const { messageId, turnId, block, reusedBlockId, resolvedAt } = observation;
  return {
    messageId,
    turnId,
    blockId: block.blockId,
    reusedBlockId,
    recordVersion: undefined,
    indistinguishableSettlements: new Set(),
    settlements: reusedBlockId
      ? []
      : [seatedInterviewOf(block, undefined, resolvedAt)],
  };
}

type InterviewOpening = Pick<
  InterviewBlock,
  "blockId" | "toolName" | "questions" | "settlement"
>;

export function matchesRangeInterview(
  left: InterviewOpening,
  right: InterviewOpening,
): boolean {
  if (left.blockId !== right.blockId) return false;
  if (sharesInterviewSettlement(left, right)) return true;
  return (
    left.toolName === right.toolName &&
    jsonValuesEqual(left.questions, right.questions)
  );
}

function sharesInterviewSettlement(
  left: Pick<InterviewBlock, "settlement">,
  right: Pick<InterviewBlock, "settlement">,
): boolean {
  return (
    left.settlement !== null &&
    right.settlement !== null &&
    left.settlement.settlementId === right.settlement.settlementId &&
    left.settlement.source === right.settlement.source
  );
}

export function matchingRangeInterview(
  message: OpenMessage | null,
  block: InterviewBlock,
  openingIsUnique: boolean,
): InterviewBlock | undefined {
  if (message?.role !== "assistant") return undefined;
  const peers = message.blocks.filter(
    (peer): peer is InterviewBlock =>
      peer.type === "interview" && peer.blockId === block.blockId,
  );
  if (peers.includes(block)) return block;
  const authorities = peers.filter((peer) =>
    sharesInterviewSettlement(block, peer),
  );
  if (authorities.length > 0)
    return authorities.length === 1 ? authorities[0] : undefined;
  // A request update can rewrite its questions. The durable record and a
  // unique block ID identify the opening independently of that framing.
  return openingIsUnique && peers.length === 1 ? peers[0] : undefined;
}

/** The selected record owns its framing until another settlement wins. */
function settledInterviewQuestions(
  selected: Pick<InterviewBlock, "settlement">,
  settled: Pick<InterviewBlock, "settlement" | "questions">,
  peer: Pick<InterviewBlock, "settlement" | "questions">,
): InterviewBlock["questions"] {
  return peer.questions.length > 0 &&
    (settled.questions.length === 0 ||
      (sharesInterviewSettlement(settled, peer) &&
        !sharesInterviewSettlement(selected, peer)))
    ? peer.questions
    : settled.questions;
}

function mergeDurableInterviewFact(
  selected: InterviewBlock,
  peer: InterviewBlock | SeatedInterview | undefined,
): InterviewBlock {
  const block = mergeInterviewFact(selected, peer);
  if (peer === undefined || peer === block || !isInterviewBlockSettled(block))
    return block;
  const questions = settledInterviewQuestions(selected, block, peer);
  const toolName = block.toolName ?? peer.toolName;
  const title = block.title ?? ("title" in peer ? peer.title : null);
  const description =
    block.description ?? ("description" in peer ? peer.description : null);
  const metadata =
    block.metadata ?? ("metadata" in peer ? peer.metadata : null);
  return questions === block.questions &&
    toolName === block.toolName &&
    title === block.title &&
    description === block.description &&
    metadata === block.metadata
    ? block
    : { ...block, questions, toolName, title, description, metadata };
}

type InterviewLifecycleFacts = Pick<
  ReducibleInterviewBlock,
  | "status"
  | "settlement"
  | "outcome"
  | "answers"
  | "draftAnswers"
  | "delivery"
  | "error"
  | "timestamp"
>;

/** Compare lifecycle facts independently of the record supplying the other blocks. */
export function mergeInterviewFact<Block extends ReducibleInterviewBlock>(
  block: Block,
  peer: InterviewLifecycleFacts | undefined,
): Block {
  if (peer === undefined || peer === block || !isInterviewBlockSettled(peer))
    return block;
  const { settlement, outcome } = peer;
  if (settlement === null || outcome === null)
    return mergeLegacyInterviewFact(block, peer);
  if (
    block.settlement?.settlementId === settlement.settlementId &&
    block.settlement.source !== settlement.source
  )
    return block;
  const applied = applyInterviewSettlement(block, {
    settlementId: settlement.settlementId,
    source: settlement.source,
    outcome,
    answers: peer.answers,
    draftAnswers: peer.draftAnswers,
    reason: peer.error,
    delivery: peer.delivery,
    diagnostic: null,
    timestamp: peer.timestamp,
  });
  const merged = applied.changed ? { ...block, ...applied.patch } : block;
  return retainFilledRuntimeAnswers(merged, peer);
}

/** A range can already carry the repaired payload under its original ID. */
function retainFilledRuntimeAnswers<Block extends ReducibleInterviewBlock>(
  block: Block,
  peer: InterviewLifecycleFacts,
): Block {
  return block.settlement?.source === "runtime" &&
    sharesInterviewSettlement(block, peer) &&
    block.outcome === "answered" &&
    peer.outcome === "answered" &&
    block.answers.length === 0 &&
    peer.answers.length > 0
    ? {
        ...block,
        answers: peer.answers,
        timestamp: Math.max(block.timestamp, peer.timestamp),
      }
    : block;
}

function mergeLegacyInterviewFact<Block extends ReducibleInterviewBlock>(
  block: Block,
  peer: InterviewLifecycleFacts,
): Block {
  if (
    sharesInterviewSettlement(block, peer) &&
    peer.delivery?.status === "delivered" &&
    (block.delivery === null ||
      block.delivery.deliveryId === peer.delivery.deliveryId)
  )
    return withObservedDelivery(block, peer);
  if (
    block.settlement !== null ||
    block.outcome !== null ||
    (isInterviewBlockSettled(block) && peer.outcome === null)
  )
    return block;
  return {
    ...block,
    status: peer.status,
    answers: peer.answers,
    error: peer.error,
    outcome: peer.outcome,
    draftAnswers: peer.draftAnswers,
    settlement: peer.settlement,
    delivery: peer.delivery,
    timestamp: Math.max(block.timestamp, peer.timestamp),
  };
}

function withObservedDelivery<Block extends ReducibleInterviewBlock>(
  block: Block,
  peer: InterviewLifecycleFacts,
): Block {
  if (peer.delivery === null || peer.settlement === null) return block;
  const reconciled = reconcileInterviewDelivery(block, {
    settlementId: peer.settlement.settlementId,
    delivery: peer.delivery,
    timestamp: peer.timestamp,
  });
  return reconciled.changed ? { ...block, ...reconciled.patch } : block;
}

function deliveryObservationIsNewer(
  known: SeatedInterview,
  observed: SeatedInterview,
): boolean {
  if (
    known.deliveryVersion !== undefined &&
    observed.deliveryVersion !== undefined &&
    known.deliveryVersion !== observed.deliveryVersion
  )
    return observed.deliveryVersion > known.deliveryVersion;
  return observed.deliveryObservedAt > known.deliveryObservedAt;
}

function mergeSeatedInterview(
  known: SeatedInterview,
  observed: SeatedInterview,
): SeatedInterview {
  const merged = mergeInterviewFact(known, observed);
  const sameSettlement = sharesInterviewSettlement(known, observed);
  const observedId = observed.delivery?.deliveryId;
  const differentItem = known.delivery?.deliveryId !== observedId;
  const newerDelivery = deliveryObservationIsNewer(known, observed);
  // Only an ordered observation of an installed copy can correct the outbox
  // identity. Replaying a fact into wire records still respects explicit IDs.
  const block =
    sameSettlement && differentItem && newerDelivery
      ? withObservedDelivery(merged, observed)
      : merged;
  const deliveryOwner =
    sharesInterviewSettlement(block, observed) &&
    block.delivery?.deliveryId === observedId &&
    (!sameSettlement || differentItem || newerDelivery)
      ? observed
      : known;
  return {
    ...block,
    questions: settledInterviewQuestions(known, block, observed),
    toolName: block.toolName ?? observed.toolName,
    deliveryVersion: deliveryOwner.deliveryVersion,
    deliveryObservedAt: deliveryOwner.deliveryObservedAt,
    resolvedAt:
      (sharesInterviewSettlement(block, observed)
        ? observed.resolvedAt
        : null) ??
      (sharesInterviewSettlement(block, known) ? known.resolvedAt : null),
  };
}

function latestComparableVersion(
  earlier: RangeInterviewProgress,
  incoming: RangeInterviewProgress,
): number | undefined {
  const first = earlier.recordVersion;
  const next = incoming.recordVersion;
  return first === undefined || next === undefined
    ? undefined
    : Math.max(first, next);
}

function mergeRepeatedInterviewProgress(
  earlier: RangeInterviewProgress,
  incoming: RangeInterviewProgress,
): RangeInterviewProgress {
  const indistinguishableSettlements = new Set([
    ...earlier.indistinguishableSettlements,
    ...incoming.indistinguishableSettlements,
  ]);
  const witnessed = [
    ...(earlier.reusedBlockId ? earlier.settlements : []),
    ...(incoming.reusedBlockId ? incoming.settlements : []),
  ];
  const settlements = new Map<string, SeatedInterview>();
  for (const fact of witnessed) {
    if (fact.settlement === null) continue;
    const key = settlementKey(fact.settlement);
    if (indistinguishableSettlements.has(key) || settlements.has(key)) continue;
    const known = earlier.settlements.find((item) =>
      sharesInterviewSettlement(item, fact),
    );
    const observed = incoming.settlements.find((item) =>
      sharesInterviewSettlement(item, fact),
    );
    settlements.set(
      key,
      known !== undefined && observed !== undefined
        ? mergeSeatedInterview(known, observed)
        : fact,
    );
  }
  const group = incoming.reusedBlockId ? incoming : earlier;
  return {
    ...group,
    recordVersion:
      earlier.reusedBlockId && incoming.reusedBlockId
        ? latestComparableVersion(earlier, incoming)
        : group.recordVersion,
    indistinguishableSettlements,
    settlements: [...settlements.values()],
  };
}

/** Reduce the observed history of one durable block on the outstanding read. */
export function mergeSeatedInterviewProgress(
  earlier: RangeInterviewProgress | undefined,
  incoming: RangeInterviewProgress,
): RangeInterviewProgress {
  if (earlier === undefined) return incoming;
  if (earlier.reusedBlockId || incoming.reusedBlockId)
    return mergeRepeatedInterviewProgress(earlier, incoming);
  const [known] = earlier.settlements;
  const [observed] = incoming.settlements;
  return {
    ...incoming,
    recordVersion: latestComparableVersion(earlier, incoming),
    settlements: [mergeSeatedInterview(known, observed)],
  };
}

function carriesInterviewFact(
  installed: InterviewBlock,
  observed: InterviewBlock,
): boolean {
  return (
    installed.status === observed.status &&
    installed.outcome === observed.outcome &&
    jsonValuesEqual(installed.settlement, observed.settlement) &&
    (observed.answers.length === 0 ||
      jsonValuesEqual(installed.answers, observed.answers)) &&
    jsonValuesEqual(installed.draftAnswers, observed.draftAnswers) &&
    (observed.error === null || installed.error === observed.error) &&
    (observed.delivery === null ||
      (installed.delivery?.deliveryId === observed.delivery.deliveryId &&
        mergeInterviewFact(installed, observed) === installed))
  );
}

export function interviewBodyConfirms(
  record: OpenMessage,
  observation: RangeInterviewObservation,
): boolean {
  if (
    record.role !== "assistant" ||
    record.messageId !== observation.messageId ||
    assistantTurnKey(record) !== observation.turnId
  )
    return false;
  const block = matchingRangeInterview(
    record,
    observation.block,
    !observation.reusedBlockId,
  );
  return block !== undefined && carriesInterviewFact(block, observation.block);
}

interface ProvisionalTransfer {
  readonly observation: RangeInterviewObservation;
  readonly owner: InterviewBlock;
}

interface ProvisionalOwners {
  readonly transfers: ReadonlyMap<string, readonly ProvisionalTransfer[]>;
  readonly ambiguousTurns: Set<string>;
}

function matchesProvisionalOpening(
  owner: { readonly reusedBlockId: boolean },
  observed: RangeInterviewObservation,
  exact: boolean,
): boolean {
  return exact || (!observed.reusedBlockId && !owner.reusedBlockId);
}

function findProvisionalOwners(
  served: readonly OpenMessage[],
  live: readonly OpenMessage[],
  observations: readonly RangeInterviewObservation[],
): ProvisionalOwners {
  const provisional = observations.filter(({ messageId }) =>
    isTransientLiveAssistantMessageId(messageId),
  );
  for (const message of live) {
    if (
      message.role !== "assistant" ||
      !isTransientLiveAssistantMessageId(message.messageId)
    )
      continue;
    for (const block of message.blocks) {
      if (block.type !== "interview" || !isInterviewBlockSettled(block))
        continue;
      if (
        provisional.some(
          (observed) =>
            observed.messageId === message.messageId &&
            matchesRangeInterview(observed.block, block) &&
            carriesInterviewFact(observed.block, block),
        )
      )
        continue;
      provisional.push({
        messageId: message.messageId,
        turnId: assistantTurnKey(message),
        block,
        reusedBlockId: interviewBlockIdIsRepeated(
          message.blocks,
          block.blockId,
        ),
        resolvedAt: null,
      });
    }
  }
  const transfers = new Map<string, ProvisionalTransfer[]>();
  const ambiguousTurns = new Set<string>();
  for (const observed of provisional) {
    const candidates = served.flatMap((message) => {
      if (
        message.role !== "assistant" ||
        assistantTurnKey(message) !== observed.turnId
      )
        return [];
      return message.blocks.flatMap((block) =>
        block.type === "interview" &&
        matchesRangeInterview(observed.block, block)
          ? [
              {
                messageId: message.messageId,
                block,
                reusedBlockId: interviewBlockIdIsRepeated(
                  message.blocks,
                  block.blockId,
                ),
              },
            ]
          : [],
      );
    });
    const exact = candidates.filter(({ block }) =>
      sharesInterviewSettlement(observed.block, block),
    );
    const owners = exact.length > 0 ? exact : candidates;
    const [candidate] = owners;
    if (
      owners.length !== 1 ||
      !matchesProvisionalOpening(candidate, observed, exact.length > 0)
    ) {
      if (owners.length > 0) ambiguousTurns.add(observed.turnId);
      continue;
    }
    const { messageId, block: owner } = candidate;
    const transfer = { observation: observed, owner };
    const forRecord = transfers.get(messageId);
    if (forRecord === undefined) transfers.set(messageId, [transfer]);
    else forRecord.push(transfer);
  }
  return { transfers, ambiguousTurns };
}

interface AbsorbedRangeInterview {
  readonly observation: RangeInterviewObservation;
  readonly installed: InterviewBlock;
}

interface ReconciledInterviewMessage {
  readonly message: Assistant;
  readonly source: Assistant;
  readonly absorbed: readonly AbsorbedRangeInterview[];
  readonly changedTransfer: boolean;
  readonly ambiguous: boolean;
}

// Check both directions so pre-enrichment framing cannot match two blocks
// after the durable record reuses an ID.
function pairedDurableInterview(
  selected: Assistant,
  block: InterviewBlock,
  message: OpenMessage | null,
  openingIsUnique: boolean,
): InterviewBlock | undefined {
  const peer = matchingRangeInterview(message, block, openingIsUnique);
  return peer !== undefined &&
    matchingRangeInterview(selected, peer, openingIsUnique) === block
    ? peer
    : undefined;
}

function observedInterviewAnswerAt(
  installed: InterviewBlock,
  observations: readonly RangeInterviewObservation[],
): number | null {
  if (installed.outcome !== "answered") return null;
  return (
    observations.findLast(
      ({ block, resolvedAt }) =>
        resolvedAt !== null && sharesInterviewSettlement(installed, block),
    )?.resolvedAt ?? null
  );
}

interface RangeInterviewRecord {
  readonly selected: Assistant;
  readonly served: Assistant;
  readonly held: Assistant | null;
  readonly observations: readonly RangeInterviewObservation[];
  readonly provisional: readonly ProvisionalTransfer[];
  readonly servedProgress: readonly RangeInterviewProgress[];
}

function durableOpeningIsUnique(
  record: RangeInterviewRecord,
  blockId: string,
  progress: RangeInterviewProgress | undefined,
): boolean {
  return (
    progress?.reusedBlockId !== true &&
    !record.observations.some(
      (entry) => entry.reusedBlockId && entry.block.blockId === blockId,
    ) &&
    [record.selected, record.served, record.held].every(
      (copy) =>
        copy === null || !interviewBlockIdIsRepeated(copy.blocks, blockId),
    )
  );
}

function cachedInterviewSettlement(
  block: InterviewBlock,
  record: Assistant,
  progress: RangeInterviewProgress | undefined,
  openingIsUnique: boolean,
): SeatedInterview | undefined {
  if (progress === undefined) return undefined;
  return openingIsUnique
    ? progress.settlements[0]
    : progress.settlements.find(
        (peer) =>
          sharesInterviewSettlement(block, peer) &&
          record.blocks.filter(
            (other) =>
              other.type === "interview" &&
              other.blockId === block.blockId &&
              sharesInterviewSettlement(other, peer),
          ).length === 1,
      );
}

function hasUnconfirmedOpening(
  record: RangeInterviewRecord,
  block: InterviewBlock,
  progress: RangeInterviewProgress | undefined,
  cached: SeatedInterview | undefined,
): boolean {
  if (interviewBlockIdIsRepeated(record.selected.blocks, block.blockId))
    return false;
  return (
    (progress?.reusedBlockId === true &&
      cached === undefined &&
      !hasNewerRecordVersion(record.selected, progress)) ||
    record.observations.some(
      (fact) =>
        fact.reusedBlockId &&
        fact.block.blockId === block.blockId &&
        !sharesInterviewSettlement(block, fact.block),
    )
  );
}

function reconcileInterviewBlock(
  record: RangeInterviewRecord,
  block: InterviewBlock,
): {
  readonly installed: InterviewBlock;
  readonly absorbed: readonly AbsorbedRangeInterview[];
  readonly resolvedAt: number | null;
  readonly changedTransfer: boolean;
  readonly ambiguous: boolean;
} {
  const { selected, served, held, observations, provisional, servedProgress } =
    record;
  const progress = servedProgress.find(
    (entry) => entry.blockId === block.blockId,
  );
  const openingIsUnique = durableOpeningIsUnique(
    record,
    block.blockId,
    progress,
  );
  const wire = pairedDurableInterview(selected, block, served, openingIsUnique);
  const previous = pairedDurableInterview(
    selected,
    block,
    held,
    openingIsUnique,
  );
  let installed = mergeDurableInterviewFact(block, previous);
  installed = mergeDurableInterviewFact(installed, wire);
  const related = observations.filter(
    ({ block: observed }) =>
      matchingRangeInterview(selected, observed, openingIsUnique) === block,
  );
  const transferred = provisional
    .filter(
      ({ owner, observation }) =>
        owner === wire &&
        (openingIsUnique ||
          sharesInterviewSettlement(owner, observation.block)),
    )
    .map(({ observation }) => observation);
  for (const { block: observed } of related) {
    installed = mergeDurableInterviewFact(installed, observed);
  }
  for (const { block: observed } of transferred) {
    installed = mergeInterviewFact(installed, observed);
  }
  const cached = cachedInterviewSettlement(
    installed,
    selected,
    progress,
    openingIsUnique,
  );
  installed = mergeDurableInterviewFact(installed, cached);
  const absorbed = transferred
    .filter((observation) => carriesInterviewFact(installed, observation.block))
    .map((observation) => ({ observation, installed }));
  return {
    installed,
    absorbed,
    resolvedAt:
      observedInterviewAnswerAt(installed, [...related, ...transferred]) ??
      (installed.outcome === "answered" &&
      cached !== undefined &&
      sharesInterviewSettlement(installed, cached)
        ? cached.resolvedAt
        : null),
    changedTransfer: absorbed.length > 0 && !jsonValuesEqual(wire, installed),
    ambiguous: hasUnconfirmedOpening(record, installed, progress, cached),
  };
}

function reconcileInterviewMessage(
  record: RangeInterviewRecord,
): ReconciledInterviewMessage {
  const { selected } = record;
  let blocks: readonly OpenContentBlock[] = selected.blocks;
  const absorbed: AbsorbedRangeInterview[] = [];
  const dispositions = new Map<number, number>();
  let changedTransfer = false;
  let ambiguous = false;
  for (const [index, block] of selected.blocks.entries()) {
    if (block.type !== "interview") continue;
    const result = reconcileInterviewBlock(record, block);
    if (result.resolvedAt !== null) dispositions.set(index, result.resolvedAt);
    if (result.installed !== block) {
      const next = blocks.slice();
      next[index] = result.installed;
      blocks = next;
    }
    absorbed.push(...result.absorbed);
    changedTransfer ||= result.changedTransfer;
    ambiguous ||= result.ambiguous;
  }
  for (const [index, resolvedAt] of [...dispositions].reverse()) {
    blocks = withRuntimeDisposalRetiredForInterview(blocks, index, resolvedAt);
  }
  return {
    source: selected,
    message:
      blocks === selected.blocks
        ? selected
        : { ...selected, blocks: [...blocks] },
    absorbed,
    changedTransfer,
    ambiguous,
  };
}

interface TransferredRangeInterview extends AbsorbedRangeInterview {
  readonly seatedBlocks: readonly OpenContentBlock[];
}

export interface ReconciledRangeInterviews {
  readonly messages: readonly OpenMessage[];
  readonly rewrites: readonly {
    readonly source: Assistant;
    readonly message: Assistant;
  }[];
  readonly transferred: readonly TransferredRangeInterview[];
  readonly changedTransferTurns: ReadonlySet<string>;
  readonly ambiguousTurns: ReadonlySet<string>;
  readonly ambiguousRecordTurns: ReadonlyMap<string, string>;
}

function retainsAmbiguousInterviewRecord(
  selected: Assistant,
  held: Assistant,
  progress: readonly RangeInterviewProgress[],
  observations: readonly RangeInterviewObservation[],
): boolean {
  if (
    selected === held ||
    (selected.blocksVersion !== undefined &&
      held.blocksVersion !== undefined &&
      selected.blocksVersion > held.blocksVersion)
  )
    return false;
  const grewWhileReading = (blockId: string) =>
    interviewBlockIdIsRepeated(held.blocks, blockId) &&
    !interviewBlockIdIsRepeated(selected.blocks, blockId);
  return (
    progress.some(
      (fact) => fact.reusedBlockId && grewWhileReading(fact.blockId),
    ) ||
    observations.some(
      (fact) => fact.reusedBlockId && grewWhileReading(fact.block.blockId),
    )
  );
}

function hasNewerRecordVersion(
  selected: Assistant,
  progress: RangeInterviewProgress,
): boolean {
  return (
    selected.blocksVersion !== undefined &&
    progress.recordVersion !== undefined &&
    selected.blocksVersion > progress.recordVersion
  );
}

function omitsKnownInterview(
  selected: Assistant,
  progress: readonly RangeInterviewProgress[],
  observations: readonly RangeInterviewObservation[],
): boolean {
  const carries = (blockId: string) =>
    selected.blocks.some(
      (block) => block.type === "interview" && block.blockId === blockId,
    );
  return (
    progress.some((fact) => {
      if (hasNewerRecordVersion(selected, fact)) return false;
      if (!carries(fact.blockId)) return true;
      if (!fact.reusedBlockId) return false;
      const peers = selected.blocks.filter(
        (block): block is InterviewBlock =>
          block.type === "interview" && block.blockId === fact.blockId,
      );
      return (
        peers.length > 1 &&
        fact.settlements.some(
          (known) =>
            !peers.some((peer) => sharesInterviewSettlement(peer, known)),
        )
      );
    }) || observations.some((fact) => !carries(fact.block.blockId))
  );
}

function reconcileDurableRecord(input: {
  readonly selected: Assistant;
  readonly served: Assistant;
  readonly held: OpenMessage | null;
  readonly transfers: readonly ProvisionalTransfer[];
  readonly observations: readonly RangeInterviewObservation[];
  readonly progress: readonly RangeInterviewProgress[];
}): ReconciledInterviewMessage {
  const { selected, served, held, transfers } = input;
  const turnId = assistantTurnKey(selected);
  const heldRecord =
    held?.role === "assistant" && assistantTurnKey(held) === turnId
      ? held
      : null;
  const observations = input.observations.filter(
    (fact) => fact.messageId === selected.messageId && fact.turnId === turnId,
  );
  const progress = input.progress.filter(
    (fact) => fact.messageId === selected.messageId && fact.turnId === turnId,
  );
  // Keep the full copy when an overtaken reply cannot distinguish its openings.
  const retained =
    heldRecord !== null &&
    retainsAmbiguousInterviewRecord(
      selected,
      heldRecord,
      progress,
      observations,
    )
      ? heldRecord
      : selected;
  const reconciled = reconcileInterviewMessage({
    selected: retained,
    served,
    held: heldRecord,
    observations,
    provisional: transfers,
    servedProgress: progress,
  });
  return {
    ...reconciled,
    ambiguous:
      retained !== selected ||
      omitsKnownInterview(retained, progress, observations) ||
      reconciled.ambiguous ||
      reconciled.absorbed.length < transfers.length,
  };
}

export function reconcileRangeInterviews(input: {
  readonly served: readonly OpenMessage[];
  readonly selected: readonly OpenMessage[];
  readonly held: (messageId: string) => OpenMessage | null;
  readonly live: readonly OpenMessage[];
  readonly observations: readonly RangeInterviewObservation[];
  readonly servedProgress: readonly RangeInterviewProgress[];
  readonly onlyMessageIds?: ReadonlySet<string>;
}): ReconciledRangeInterviews {
  const { served, selected, held, live, observations, servedProgress } = input;
  const provisional = findProvisionalOwners(served, live, observations);
  const transferred: TransferredRangeInterview[] = [];
  const rewrites: {
    readonly source: Assistant;
    readonly message: Assistant;
  }[] = [];
  const changedTransferTurns = new Set<string>();
  const ambiguousRecordTurns = new Map<string, string>();
  let messages: OpenMessage[] | null = null;
  for (const [index, message] of selected.entries()) {
    const wire = served[index];
    if (
      message.role !== "assistant" ||
      wire.role !== "assistant" ||
      (input.onlyMessageIds !== undefined &&
        !input.onlyMessageIds.has(message.messageId))
    )
      continue;
    const turnId = assistantTurnKey(message);
    const reconciled = reconcileDurableRecord({
      selected: message,
      served: wire,
      held: held(message.messageId),
      transfers: provisional.transfers.get(message.messageId) ?? [],
      observations,
      progress: servedProgress,
    });
    if (reconciled.ambiguous) {
      provisional.ambiguousTurns.add(turnId);
      ambiguousRecordTurns.set(message.messageId, turnId);
    }
    if (reconciled.message !== message) {
      messages ??= [...selected];
      messages[index] = reconciled.message;
    }
    if (reconciled.source !== reconciled.message)
      rewrites.push({ source: reconciled.source, message: reconciled.message });
    for (const entry of reconciled.absorbed)
      transferred.push({ ...entry, seatedBlocks: reconciled.message.blocks });
    if (reconciled.changedTransfer) changedTransferTurns.add(turnId);
  }
  return {
    messages: messages ?? selected,
    rewrites,
    transferred,
    changedTransferTurns,
    ambiguousTurns: provisional.ambiguousTurns,
    ambiguousRecordTurns,
  };
}

/** Release only a provisional interview whose durable owner was served. */
export function retireTransferredInterviews(
  messages: readonly OpenMessage[],
  transferred: readonly TransferredRangeInterview[],
): readonly OpenMessage[] {
  if (transferred.length === 0) return messages;
  return messages.flatMap((message) => {
    if (
      message.role !== "assistant" ||
      !isTransientLiveAssistantMessageId(message.messageId)
    )
      return [message];
    const owned = transferred.filter(
      ({ observation }) => observation.messageId === message.messageId,
    );
    const blocks = message.blocks.filter(
      (block) =>
        !owned.some((entry) =>
          block.type === "interview"
            ? matchesRangeInterview(entry.observation.block, block) &&
              carriesInterviewFact(entry.installed, block)
            : entry.seatedBlocks.some((seated) =>
                jsonValuesEqual(block, seated),
              ),
        ),
    );
    if (blocks.length === message.blocks.length) return [message];
    return blocks.length === 0 ? [] : [{ ...message, blocks }];
  });
}

const CLAUDE_RUNTIME_DISPOSED_ERROR_CODE = "CLAUDE_RUNTIME_DISPOSED";

/**
 * Retire a disposal only when this is its nearest preceding interview and the
 * canonical settlement frame came after the disposal. The block's timestamp
 * can also include later delivery updates and cannot date the settlement.
 */
export function withRuntimeDisposalRetiredForInterview(
  blocks: ReadonlyArray<OpenContentBlock>,
  targetInterviewIndex: number,
  targetSettledAt: number,
): ReadonlyArray<OpenContentBlock> {
  let nearestInterviewIndex = -1;
  const retained: OpenContentBlock[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.type === "interview") nearestInterviewIndex = index;
    if (
      block.type === "error" &&
      block.code === CLAUDE_RUNTIME_DISPOSED_ERROR_CODE &&
      nearestInterviewIndex === targetInterviewIndex &&
      targetSettledAt > block.timestamp
    ) {
      continue;
    }
    retained.push(block);
  }
  // Same reference when nothing matched, so a fold that changes nothing keeps
  // the row's identity and every memoized renderer below it.
  return retained.length === blocks.length ? blocks : retained;
}
