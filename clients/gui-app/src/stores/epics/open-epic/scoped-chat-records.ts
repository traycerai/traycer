import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  CompatibleChatRecordSummary,
  UnarchivedRecordListStamp,
} from "@traycer/protocol/host/epic/chat-records";
import type {
  ScopedChatRefreshOutcome,
  ScopedChatRefreshRequest,
  ScopedChatRefreshTarget,
  ScopedChatSnapshotReceipt,
  ScopedChatSnapshotRequest,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { StoreApi } from "zustand";
import { chatRecordKey, chatRecordWatermarkRank } from "./chat-record-head";
import {
  applyChatRecordRefPointReads,
  chatRecordRefsFromScopedSnapshot,
  scopedSnapshotMayObserveRef,
  type ChatRecordRef,
  type ChatRecordRefs,
} from "./chat-record-refs";
import { isChatVisibleToUser } from "./projection-helpers";
import type { OpenEpicState } from "./store";

/** The dispatch facts accompanying a complete unarchived snapshot. */
export interface ScopedChatListSnapshot {
  readonly records: readonly CompatibleChatRecordSummary[];
  readonly stamp: UnarchivedRecordListStamp | null;
  readonly answerSequence: number;
  readonly issuedAtSeq: number;
  readonly refsIssuedAtSeq: number;
  readonly refsViewerGeneration: number;
  readonly snapshotIncompleteSeq: number;
  readonly deltaIncompleteSeq: number;
  readonly chatRecordsStreamInvalidationSeq: number;
  readonly answeredForViewer: string;
  readonly publicIdStated: boolean;
  readonly publicationRedirectRevision: string | null;
  readonly publicationRedirectRevisionSupported: boolean;
  /** {@link OpenEpicState.chatListCoverageEpoch} at dispatch. */
  readonly coverageEpoch: number;
}

interface ScopedChatWorker {
  applySnapshot(
    request: ScopedChatSnapshotRequest,
  ): Promise<ScopedChatSnapshotReceipt | null>;
  settleRefresh(request: ScopedChatRefreshRequest): Promise<readonly string[]>;
}

/**
 * How the main-thread planes take in a partial list's rows: under the transfer
 * watermarks the whole list and the stream fold theirs under.
 */
export interface ScopedChatRecordFolds {
  /** The head, starter and permission mode planes with `rows` folded in. */
  readonly rowsPatch: (
    current: OpenEpicState,
    rows: readonly CompatibleChatRecordSummary[],
  ) => Partial<OpenEpicState>;
  /**
   * The evictions once `rows`, already folded by `rowsPatch`, have restated
   * theirs. A row they leave out keeps its own where `keeps` its key.
   */
  readonly evictionsPatch: (
    rows: readonly CompatibleChatRecordSummary[],
    keeps: (key: string) => boolean,
  ) => Partial<Pick<OpenEpicState, "evictedChatIds">>;
  /**
   * Forgets each copy's transfer watermark but those named here, so the rows
   * of a list that replaces the authority are not judged by what the previous
   * one stated.
   */
  readonly retainWatermarks: (
    keepsRow: (key: string) => boolean,
    keepsRemoval: (key: string) => boolean,
  ) => void;
}

/** What the application reads from, and asks of, the session it writes for. */
interface ScopedChatRecordSession {
  readonly readViewer: () => string;
  readonly refreshOmitted: (
    targets: readonly ScopedChatRefreshTarget[],
    absentIdsGeneration: number,
  ) => void;
  /** Folds the stream deltas held while a list replaced the authority. */
  readonly replayStreamFolds: () => void;
}

export interface ScopedChatRecordApplication {
  applyScopedChatListSnapshot(answer: ScopedChatListSnapshot): Promise<boolean>;
  settleScopedChatRefresh(
    request: ScopedChatRefreshRequest,
    onSettled: (outcomes: readonly ScopedChatRefreshOutcome[]) => void,
  ): Promise<void>;
}

type ChangeListener = (delta: ChatRecordDelta | null) => void;
const changes = new WeakMap<
  StoreApi<OpenEpicState>["getState"],
  Set<ChangeListener>
>();

/** A null change means continuity was lost. A scoped snapshot must be
 * fenced in both cases, but a consumer of individual rows can keep its
 * unaffected groups through an ordinary push. */
export function subscribeScopedChatChanges(
  store: Pick<StoreApi<OpenEpicState>, "getState">,
  listener: ChangeListener,
): () => void {
  const listeners = changes.get(store.getState) ?? new Set<ChangeListener>();
  changes.set(store.getState, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type ScopedStore = Pick<StoreApi<OpenEpicState>, "getState" | "setState">;

export function invalidateScopedChatListStamp(store: ScopedStore): void {
  invalidateScopedChatListForChanges(store, [null]);
}

/** Fence snapshots already dispatched as well as the reusable stamp. */
export function invalidateScopedChatListForChanges(
  store: ScopedStore,
  deltas: ReadonlyArray<ChatRecordDelta | null>,
): void {
  const state = store.getState();
  if (state.writeSessionEnded || state.chatListCoverage !== "unarchived")
    return;
  store.setState({
    scopedChatListStamp: null,
    chatRecordsStreamInvalidationSeq:
      state.chatRecordsStreamInvalidationSeq + 1,
  });
  for (const listener of changes.get(store.getState) ?? []) {
    for (const delta of deltas) listener(delta);
  }
}

/**
 * Claims each scoped list answer once for a session. The worker publishes
 * before its reply, so neither metadata nor a reusable stamp can be committed
 * for a snapshot it has not accepted.
 */
export function createScopedChatRecordApplication(
  store: Pick<StoreApi<OpenEpicState>, "getState" | "setState" | "subscribe">,
  worker: ScopedChatWorker,
  folds: ScopedChatRecordFolds,
  session: ScopedChatRecordSession,
): ScopedChatRecordApplication {
  let epoch: string | null = null;
  let appliedViewer: number | null = null;
  let lastAppliedSequence = 0;
  let lastAppliedRefsFence = 0;
  let claim: {
    readonly sequence: number;
    readonly applied: Promise<boolean>;
  } | null = null;
  store.subscribe((state, previous) => {
    if (
      state.scopedChatListStamp !== null &&
      (state.hostTransportStatus !== previous.hostTransportStatus ||
        state.chatDeltaIncompleteSeq !== previous.chatDeltaIncompleteSeq)
    ) {
      store.setState({ scopedChatListStamp: null });
    }
  });

  const isCurrent = (answeredForViewer: string): boolean => {
    const state = store.getState();
    return (
      !state.writeSessionEnded &&
      state.chatListCoverage === "unarchived" &&
      answeredForViewer.length > 0 &&
      answeredForViewer === session.readViewer()
    );
  };

  // Every coverage change moves the epoch, so a snapshot asked before a
  // pending widening, or before a round trip, is refused here.
  const isCurrentAnswer = (answer: ScopedChatListSnapshot): boolean =>
    isCurrent(answer.answeredForViewer) &&
    store.getState().chatListCoverageEpoch === answer.coverageEpoch;

  async function apply(answer: ScopedChatListSnapshot): Promise<boolean> {
    const replacing = replacesAuthority(answer);
    if (replacing) {
      const current = store.getState();
      // Without a stream epoch on these refs, a cut cannot displace writes
      // that arrived while it was in flight. The next request captures them.
      if (current.chatRecordRefs.seq !== answer.refsIssuedAtSeq) {
        store.setState({ scopedChatListStamp: null });
        return false;
      }
      store.setState({
        scopedChatListStamp: null,
        scopedChatSnapshotReplacing: true,
      });
    }
    try {
      return await publishSnapshot(answer, replacing);
    } finally {
      if (replacing) {
        session.replayStreamFolds();
        store.setState({ scopedChatSnapshotReplacing: false });
      }
    }
  }

  function replacesAuthority(answer: ScopedChatListSnapshot): boolean {
    const nextEpoch = answer.stamp?.cutAt.epoch ?? null;
    return (
      (appliedViewer !== null &&
        appliedViewer !== answer.refsViewerGeneration) ||
      (epoch !== null && nextEpoch !== null && epoch !== nextEpoch)
    );
  }

  async function publishSnapshot(
    answer: ScopedChatListSnapshot,
    replacing: boolean,
  ): Promise<boolean> {
    const start = store.getState();
    const generation = start.absentIdsGeneration;
    const refsFence = answer.refsIssuedAtSeq;
    const receipt = await worker.applySnapshot({
      records: answer.records,
      answerSequence: answer.answerSequence,
      issuedAtSeq: answer.issuedAtSeq,
      answeredForViewer: answer.answeredForViewer,
      replaceAuthority: replacing,
    });
    const current = store.getState();
    if (
      receipt === null ||
      !isCurrentAnswer(answer) ||
      current.absentIdsGeneration !== generation ||
      current.chatRecordRefs.viewerGeneration !== answer.refsViewerGeneration
    ) {
      return false;
    }
    const observed = new Set(receipt.observed);
    if (
      observed.size !== receipt.observed.length ||
      receipt.observed.some((index) => index >= answer.records.length)
    ) {
      return false;
    }
    const nextEpoch = answer.stamp?.cutAt.epoch ?? null;
    epoch = replacing ? nextEpoch : (nextEpoch ?? epoch);
    appliedViewer = answer.refsViewerGeneration;
    lastAppliedSequence = answer.answerSequence;
    lastAppliedRefsFence = refsFence;
    const records = answer.records.filter((_, index) => observed.has(index));
    store.setState({
      ...(replacing ? { absentIdsGeneration: generation + 1 } : {}),
      ...scopedChatSnapshotPlanes(
        current,
        { ...answer, records },
        folds,
        replacing,
      ),
      scopedChatListStamp: scopedStampAfterApply(current, answer, refsFence),
      chatRecordRefsAreScoped: true,
    });
    current.recordChatPublicationRedirectRevision(
      answer.publicationRedirectRevision,
      answer.publicationRedirectRevisionSupported,
      answer.answerSequence,
      records
        .filter((row) =>
          isChatVisibleToUser(
            row.origin,
            row.ownerUserId,
            answer.answeredForViewer,
            answer.answeredForViewer,
          ),
        )
        .map((row) => row.chatId),
    );
    current.setChatRecordListFailed(false);
    current.markChatRecordListAuthoritative();
    const omitted = currentScopedOmissions(
      receipt.omitted,
      start.chatRecordRefs,
      store.getState().chatRecordRefs,
      refsFence,
    );
    session.refreshOmitted(omitted, replacing ? generation + 1 : generation);
    return true;
  }

  function applyScopedChatListSnapshot(
    answer: ScopedChatListSnapshot,
  ): Promise<boolean> {
    if (
      !isCurrentAnswer(answer) ||
      store.getState().chatRecordRefs.viewerGeneration !==
        answer.refsViewerGeneration
    ) {
      return Promise.resolve(false);
    }
    if (claim?.sequence === answer.answerSequence) return claim.applied;
    if (claim !== null && claim.sequence > answer.answerSequence) {
      return Promise.resolve(false);
    }
    const prior = claim?.applied ?? Promise.resolve(false);
    const applyCurrent = (): Promise<boolean> => {
      if (
        !isCurrentAnswer(answer) ||
        store.getState().chatRecordRefs.viewerGeneration !==
          answer.refsViewerGeneration ||
        answer.answerSequence <= lastAppliedSequence ||
        answer.refsIssuedAtSeq < lastAppliedRefsFence
      ) {
        return Promise.resolve(false);
      }
      return apply(answer);
    };
    const applied = prior.then(applyCurrent, applyCurrent);
    claim = { sequence: answer.answerSequence, applied };
    const release = (): void => {
      if (claim?.applied === applied) claim = null;
    };
    void applied.then((accepted) => {
      if (!accepted) release();
    }, release);
    return applied;
  }

  async function settleScopedChatRefresh(
    request: ScopedChatRefreshRequest,
    onSettled: (outcomes: readonly ScopedChatRefreshOutcome[]) => void,
  ): Promise<void> {
    if (!isCurrent(request.answeredForViewer)) return;
    const start = store.getState();
    const refs = exactScopedRefreshRefs(
      start.chatRecordRefs,
      request.outcomes.map(({ target }) => target),
    );
    const outcomes = request.outcomes.filter(({ target }) =>
      refs.has(target.chatId),
    );
    if (outcomes.length === 0) return;
    const accepted = new Set(
      await worker.settleRefresh({ ...request, outcomes }),
    );
    const current = store.getState();
    if (
      !isCurrent(request.answeredForViewer) ||
      current.absentIdsGeneration !== start.absentIdsGeneration
    ) {
      return;
    }
    const settled = outcomes.filter(({ target }) =>
      accepted.has(target.chatId),
    );
    if (settled.length === 0) return;
    store.setState(
      scopedChatRefreshPlanes(
        current,
        { outcomes: settled, before: start.chatRecordRefs },
        folds,
        request.answeredForViewer,
      ),
    );
    onSettled(settled);
  }

  return { applyScopedChatListSnapshot, settleScopedChatRefresh };
}

/** The refs a snapshot could have observed must still identify the omission. */
function currentScopedOmissions(
  omitted: readonly ScopedChatRefreshTarget[],
  before: ChatRecordRefs,
  after: ChatRecordRefs,
  refsFence: number,
): readonly ScopedChatRefreshTarget[] {
  const beforeRefs = exactScopedRefreshRefs(before, omitted);
  const afterRefs = exactScopedRefreshRefs(after, omitted);
  return omitted.filter((target) => {
    const ref = beforeRefs.get(target.chatId);
    return (
      ref !== undefined &&
      (ref?.deltaSeq ?? 0) <= refsFence &&
      afterRefs.get(target.chatId) === ref &&
      sameRefWithdrawal(before, after, targetKeyOf(target))
    );
  });
}

function targetKeyOf(target: ScopedChatRefreshTarget): string {
  return chatRecordKey(target.ownerUserId, target.originHostId, target.chatId);
}

function rowKeyOf(row: CompatibleChatRecordSummary): string {
  return chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
}

/** The copies of chats the person deleted here, by key. */
export function deletedChatKeys(state: OpenEpicState): ReadonlySet<string> {
  return new Set(
    state.confirmedChatDeletions.map(({ ownerUserId, originHostId, chatId }) =>
      chatRecordKey(ownerUserId, originHostId, chatId),
    ),
  );
}

function sameRefWithdrawal(
  before: ChatRecordRefs,
  after: ChatRecordRefs,
  key: string,
): boolean {
  return (
    before.removedAt[key] === after.removedAt[key] &&
    before.withdrawnAt[key] === after.withdrawnAt[key]
  );
}

function absentIdsAfterRows(
  held: ReadonlySet<string>,
  rows: readonly CompatibleChatRecordSummary[],
): ReadonlySet<string> {
  if (held.size === 0) return held;
  let next: Set<string> | null = null;
  for (const { chatId } of rows) {
    if (!held.has(chatId)) continue;
    next ??= new Set(held);
    next.delete(chatId);
  }
  return next ?? held;
}

function scopedStampAfterApply(
  state: OpenEpicState,
  answer: ScopedChatListSnapshot,
  refsFence: number,
): UnarchivedRecordListStamp | null {
  return state.chatSnapshotIncompleteSeq === answer.snapshotIncompleteSeq &&
    state.chatDeltaIncompleteSeq === answer.deltaIncompleteSeq &&
    state.chatRecordsStreamInvalidationSeq ===
      answer.chatRecordsStreamInvalidationSeq &&
    state.chatRecordRefs.seq === refsFence
    ? answer.stamp
    : null;
}

function keepKeys<T>(
  held: Readonly<Record<string, T>>,
  keeps: (key: string) => boolean,
): Readonly<Record<string, T>> {
  const entries = Object.entries(held).filter(([key]) => keeps(key));
  return entries.length === Object.keys(held).length
    ? held
    : Object.fromEntries(entries);
}

/** A row's metadata and eviction go with its entry: all are kept but those `after` dropped. */
export function keepsWithEntry(
  before: ChatRecordRefs,
  after: ChatRecordRefs,
): (key: string) => boolean {
  return (key) =>
    !Object.hasOwn(before.byKey, key) || Object.hasOwn(after.byKey, key);
}

/** The metadata planes that lose a key `keeps` does not name. */
function narrowedPlanes(
  state: OpenEpicState,
  keeps: (key: string) => boolean,
): Partial<OpenEpicState> {
  const chatRecordHeads = keepKeys(state.chatRecordHeads, keeps);
  const chatRecordStarters = keepKeys(state.chatRecordStarters, keeps);
  const chatRecordInitialPermissionModes = keepKeys(
    state.chatRecordInitialPermissionModes,
    keeps,
  );
  return {
    ...(chatRecordHeads === state.chatRecordHeads ? {} : { chatRecordHeads }),
    ...(chatRecordStarters === state.chatRecordStarters
      ? {}
      : { chatRecordStarters }),
    ...(chatRecordInitialPermissionModes ===
    state.chatRecordInitialPermissionModes
      ? {}
      : { chatRecordInitialPermissionModes }),
  };
}

/**
 * The metadata planes and evictions `keeps` names, with `rows` folded in. A
 * row that states a watermark and has no entry in `refs` was refused there,
 * and is folded nowhere.
 */
export function foldedRowPlanes(
  state: OpenEpicState,
  rows: readonly CompatibleChatRecordSummary[],
  folds: ScopedChatRecordFolds,
  after: {
    readonly refs: ChatRecordRefs;
    readonly keeps: (key: string) => boolean;
  },
): Partial<OpenEpicState> {
  const { refs, keeps } = after;
  const kept = narrowedPlanes(state, keeps);
  const admitted = rows.filter(
    (row) =>
      row.ownerEpoch === null || Object.hasOwn(refs.byKey, rowKeyOf(row)),
  );
  return {
    ...kept,
    ...folds.rowsPatch({ ...state, ...kept }, admitted),
    ...folds.evictionsPatch(admitted, keeps),
  };
}

/**
 * Applies the metadata and refs for the rows the scoped snapshot can still
 * observe. A copy the person deleted since the worker took it is not among
 * them, but the worker let the chat's older copies go for it, so it still
 * says that they go.
 */
function scopedChatSnapshotPlanes(
  state: OpenEpicState,
  answer: ScopedChatListSnapshot,
  folds: ScopedChatRecordFolds,
  replacing: boolean,
): Partial<OpenEpicState> {
  const held = state.chatRecordRefs;
  const refsFence = answer.refsIssuedAtSeq;
  const deleted = deletedChatKeys(state);
  const rows = answer.records.filter(
    (row) =>
      !deleted.has(rowKeyOf(row)) &&
      scopedSnapshotMayObserveRef(held, row, refsFence, replacing),
  );
  const chatRecordRefs = chatRecordRefsFromScopedSnapshot(
    held,
    answer.records,
    refsFence,
    {
      publicIdStated: answer.publicIdStated,
      replaceAuthority: replacing,
      deleted,
    },
  );
  const keeps = replacing
    ? (key: string): boolean =>
        Object.hasOwn(held.byKey, key) &&
        (held.byKey[key].deltaSeq ?? 0) > refsFence
    : keepsWithEntry(held, chatRecordRefs);
  if (replacing) {
    folds.retainWatermarks(
      keeps,
      (key) => deleted.has(key) || Object.hasOwn(chatRecordRefs.removedAt, key),
    );
  }
  return {
    ...foldedRowPlanes(state, rows, folds, { refs: chatRecordRefs, keeps }),
    chatRecordRefs,
    absentIds: replacing
      ? new Set<string>()
      : absentIdsAfterRows(state.absentIds, rows),
  };
}

/** A refresh may act with no ref or one exact ref. Omit ambiguous ids. */
function exactScopedRefreshRefs(
  refs: ChatRecordRefs,
  targets: readonly ScopedChatRefreshTarget[],
): ReadonlyMap<string, ChatRecordRef | null> {
  const byId = new Map(targets.map((target) => [target.chatId, target]));
  const seen = new Set<string>();
  const exact = new Map<string, ChatRecordRef | null>(
    targets.map(({ chatId }) => [chatId, null]),
  );
  for (const ref of Object.values(refs.byKey)) {
    const target = byId.get(ref.chatId);
    if (target === undefined) continue;
    if (
      seen.has(ref.chatId) ||
      ref.ownerUserId !== target.ownerUserId ||
      ref.hostId !== target.originHostId
    ) {
      exact.delete(ref.chatId);
    } else {
      exact.set(ref.chatId, ref);
    }
    seen.add(ref.chatId);
  }
  return exact;
}

/**
 * Which rows a refresh answered may still be written, by what changed since it
 * was sent to the worker (`before`). The person's own delete and an exact
 * withdrawal refuse a row. A removal or an entry the stream has written
 * refuses it unless the row states a later transfer watermark, as the worker,
 * which already holds the row, judges them.
 */
function answeredRowGate(
  before: ChatRecordRefs,
  state: OpenEpicState,
): (row: CompatibleChatRecordSummary) => boolean {
  const { chatRecordRefs: after } = state;
  const deleted = deletedChatKeys(state);
  return (row) => {
    const key = rowKeyOf(row);
    if (
      row.ownerEpoch === null ||
      deleted.has(key) ||
      before.withdrawnAt[key] !== after.withdrawnAt[key]
    ) {
      return false;
    }
    const rank = chatRecordWatermarkRank(row.ownerEpoch);
    const removed =
      Object.hasOwn(after.removedAt, key) &&
      after.removedAt[key] !== before.removedAt[key] &&
      after.removedAt[key].watermark >= rank;
    const restated =
      Object.hasOwn(after.byKey, key) &&
      after.byKey[key] !== before.byKey[key] &&
      chatRecordWatermarkRank(after.byKey[key].ownerEpoch) >= rank;
    return !removed && !restated;
  };
}

/**
 * Follows the outcomes the worker accepted, without creating retractions. A
 * row answered from another host is a later copy of a chat that moved there,
 * so the copy it was asked for goes with it.
 *
 * The worker applied them before anything that arrived here since they were
 * sent (`before` is what was held then), so they are applied to what was held
 * then, and each newer entry stands beside the result as it does there. The
 * copy that was asked for goes unless its own entry moved, and the answered
 * row is written where {@link answeredRowGate} admits it.
 */
function scopedChatRefreshPlanes(
  state: OpenEpicState,
  refresh: {
    readonly outcomes: readonly ScopedChatRefreshOutcome[];
    readonly before: ChatRecordRefs;
  },
  folds: ScopedChatRecordFolds,
  viewer: string,
): Partial<OpenEpicState> {
  const { before } = refresh;
  const held = state.chatRecordRefs;
  const takes = answeredRowGate(before, state);
  const dropped = new Set<string>();
  const goneIds = new Set<string>();
  const rows: CompatibleChatRecordSummary[] = [];
  for (const outcome of refresh.outcomes) {
    const { target } = outcome;
    if (outcome.kind === "row") {
      if (takes(outcome.row)) rows.push(outcome.row);
      if (outcome.row.originHostId === target.originHostId) continue;
    } else {
      goneIds.add(target.chatId);
    }
    const key = targetKeyOf(target);
    if (
      before.byKey[key] === held.byKey[key] &&
      sameRefWithdrawal(before, held, key)
    ) {
      dropped.add(key);
    }
  }
  const seq = held.seq + 1;
  const keeps = (key: string): boolean => !dropped.has(key);
  const refs =
    dropped.size === 0
      ? held
      : {
          ...held,
          byKey: keepKeys(held.byKey, keeps),
          seq,
          withdrawnAt: {
            ...held.withdrawnAt,
            ...Object.fromEntries([...dropped].map((key) => [key, seq])),
          },
        };
  const answered = applyChatRecordRefPointReads(
    {
      ...refs,
      byKey: keepKeys(
        refs.byKey,
        (key) => refs.byKey[key] === before.byKey[key],
      ),
    },
    rows.map((row) => ({
      row,
      readById: isChatVisibleToUser(row.origin, row.ownerUserId, viewer, viewer)
        ? "projected"
        : "unprojected",
    })),
  );
  const newer = keepKeys(
    refs.byKey,
    (key) =>
      refs.byKey[key] !== before.byKey[key] &&
      !Object.hasOwn(answered.byKey, key),
  );
  const chatRecordRefs = {
    ...answered,
    byKey: { ...answered.byKey, ...newer },
  };
  const keepsEntry = keepsWithEntry(refs, chatRecordRefs);
  return {
    ...foldedRowPlanes(state, rows, folds, {
      refs: chatRecordRefs,
      keeps: (key) => keeps(key) && keepsEntry(key),
    }),
    chatRecordRefs,
    absentIds: absentIdsAfterRows(state.absentIds, rows),
    chatPublicationTargetCoverage:
      goneIds.size === 0
        ? state.chatPublicationTargetCoverage
        : state.chatPublicationTargetCoverage.filter((id) => !goneIds.has(id)),
  };
}
