import type {
  CompatibleChatRecordSummary,
  UnarchivedRecordListStamp,
} from "@traycer/protocol/host/epic/chat-records";
import type {
  ArchiveChatPageRequest,
  ScopedChatRefreshOutcome,
  ScopedChatRefreshRequest,
  ScopedChatRefreshTarget,
  ScopedChatSnapshotReceipt,
  ScopedChatSnapshotRequest,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { StoreApi } from "zustand";
import { applyChatRecordHeadRows, chatRecordKey } from "./chat-record-head";
import { applyChatRecordStarterRows } from "./chat-record-starters";
import { applyChatRecordInitialPermissionModeRows } from "./chat-record-initial-permission-modes";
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
}

type ScopedChatPlanes = Pick<
  OpenEpicState,
  | "chatRecordRefs"
  | "chatRecordHeads"
  | "chatRecordStarters"
  | "chatRecordInitialPermissionModes"
  | "evictedChatIds"
  | "absentIds"
>;

interface ScopedChatWorker {
  applySnapshot(
    request: ScopedChatSnapshotRequest,
  ): Promise<ScopedChatSnapshotReceipt | null>;
  settleRefresh(request: ScopedChatRefreshRequest): Promise<readonly string[]>;
  applyArchivePage(
    request: ArchiveChatPageRequest,
  ): Promise<readonly number[] | null>;
}

export interface ScopedChatRecordApplication {
  applyScopedChatListSnapshot(answer: ScopedChatListSnapshot): Promise<boolean>;
  settleScopedChatRefresh(
    request: ScopedChatRefreshRequest,
    onSettled: (outcomes: readonly ScopedChatRefreshOutcome[]) => void,
  ): Promise<void>;
  applyArchiveChatPage(
    request: ArchiveChatPageRequest,
    refsFence: number,
    stillTakingPage: () => boolean,
  ): Promise<boolean>;
}

/** Fence snapshots already dispatched as well as the reusable stamp. */
export function invalidateScopedChatListStamp(
  store: Pick<StoreApi<OpenEpicState>, "getState" | "setState">,
): void {
  const state = store.getState();
  if (state.writeSessionEnded || state.chatListCoverage !== "unarchived")
    return;
  store.setState({
    scopedChatListStamp: null,
    chatRecordsStreamInvalidationSeq:
      state.chatRecordsStreamInvalidationSeq + 1,
  });
}

/**
 * Claims each scoped list answer once for a session. The worker publishes
 * before its reply, so neither metadata nor a reusable stamp can be committed
 * for a snapshot it has not accepted.
 */
export function createScopedChatRecordApplication(
  store: Pick<StoreApi<OpenEpicState>, "getState" | "setState" | "subscribe">,
  worker: ScopedChatWorker,
  readViewer: () => string,
  refreshOmitted: (
    targets: readonly ScopedChatRefreshTarget[],
    absentIdsGeneration: number,
  ) => void,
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
      answeredForViewer === readViewer()
    );
  };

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
      if (replacing) store.setState({ scopedChatSnapshotReplacing: false });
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
      !isCurrent(answer.answeredForViewer) ||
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
        refsFence,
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
    refreshOmitted(omitted, replacing ? generation + 1 : generation);
    return true;
  }

  function applyScopedChatListSnapshot(
    answer: ScopedChatListSnapshot,
  ): Promise<boolean> {
    if (
      !isCurrent(answer.answeredForViewer) ||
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
        !isCurrent(answer.answeredForViewer) ||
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
    const currentRefs = exactScopedRefreshRefs(
      current.chatRecordRefs,
      outcomes.map(({ target }) => target),
    );
    const settled = outcomes.filter(
      ({ target }) =>
        accepted.has(target.chatId) &&
        currentRefs.get(target.chatId) === refs.get(target.chatId) &&
        sameScopedRefWithdrawal(
          start.chatRecordRefs,
          current.chatRecordRefs,
          target,
        ),
    );
    if (settled.length === 0) return;
    store.setState(
      scopedChatRefreshPlanes(current, settled, request.answeredForViewer),
    );
    onSettled(settled);
  }

  async function applyArchiveChatPage(
    request: ArchiveChatPageRequest,
    refsFence: number,
    stillTakingPage: () => boolean,
  ): Promise<boolean> {
    if (!isCurrent(request.answeredForViewer) || !stillTakingPage())
      return false;
    const observed = await worker.applyArchivePage(request);
    if (
      observed === null ||
      !isCurrent(request.answeredForViewer) ||
      !stillTakingPage()
    ) {
      return false;
    }
    const indexes = new Set(observed);
    if (
      indexes.size !== observed.length ||
      observed.some((index) => index >= request.records.length)
    ) {
      return false;
    }
    const state = store.getState();
    const records = request.records.filter(
      (row, index) =>
        indexes.has(index) &&
        scopedSnapshotMayObserveRef(state.chatRecordRefs, row, refsFence),
    );
    if (records.length === 0) return true;
    store.setState({
      chatRecordRefs: applyChatRecordRefPointReads(
        state.chatRecordRefs,
        records.map((row) => ({
          row,
          readById: isChatVisibleToUser(
            row.origin,
            row.ownerUserId,
            request.answeredForViewer,
            request.answeredForViewer,
          )
            ? "projected"
            : "unprojected",
        })),
      ),
      chatRecordHeads: applyChatRecordHeadRows(state.chatRecordHeads, records),
      chatRecordStarters: applyChatRecordStarterRows(
        state.chatRecordStarters,
        records,
      ),
      chatRecordInitialPermissionModes:
        applyChatRecordInitialPermissionModeRows(
          state.chatRecordInitialPermissionModes,
          records,
        ),
      absentIds: absentIdsAfterRows(state.absentIds, records),
    });
    return true;
  }

  return {
    applyScopedChatListSnapshot,
    settleScopedChatRefresh,
    applyArchiveChatPage,
  };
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
      sameScopedRefWithdrawal(before, after, target)
    );
  });
}

function sameScopedRefWithdrawal(
  before: ChatRecordRefs,
  after: ChatRecordRefs,
  target: ScopedChatRefreshTarget,
): boolean {
  const key = chatRecordKey(target.ownerUserId, target.chatId);
  return (
    before.removedAt[target.chatId] === after.removedAt[target.chatId] &&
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
  keep: ReadonlySet<string>,
): Readonly<Record<string, T>> {
  const entries = Object.entries(held).filter(([key]) => keep.has(key));
  return entries.length === Object.keys(held).length
    ? held
    : Object.fromEntries(entries);
}

function dropKeys<T>(
  held: Readonly<Record<string, T>>,
  drop: ReadonlySet<string>,
): Readonly<Record<string, T>> {
  if (drop.size === 0) return held;
  const entries = Object.entries(held).filter(([key]) => !drop.has(key));
  return entries.length === Object.keys(held).length
    ? held
    : Object.fromEntries(entries);
}

function applyEvictionRows(
  held: ReadonlySet<string>,
  rows: readonly CompatibleChatRecordSummary[],
): ReadonlySet<string> {
  let next: Set<string> | null = null;
  for (const row of rows) {
    if (row.origin !== "own") continue;
    if (row.evicted === (next ?? held).has(row.chatId)) continue;
    next ??= new Set(held);
    if (row.evicted) next.add(row.chatId);
    else next.delete(row.chatId);
  }
  return next ?? held;
}

/** Applies the metadata and refs for the rows the scoped snapshot can still observe. */
export function scopedChatSnapshotPlanes(
  state: OpenEpicState,
  answer: ScopedChatListSnapshot,
  refsFence: number,
  replacing: boolean,
): ScopedChatPlanes {
  const held = state.chatRecordRefs;
  const rows = answer.records.filter(
    (row) =>
      !Object.hasOwn(state.chatRetractions, row.chatId) &&
      scopedSnapshotMayObserveRef(held, row, refsFence) &&
      !state.confirmedChatDeletions.some(
        (deleted) =>
          deleted.chatId === row.chatId &&
          deleted.ownerUserId === row.ownerUserId &&
          deleted.originHostId === row.originHostId,
      ),
  );
  const newer = replacing
    ? Object.entries(held.byKey).filter(
        ([, ref]) => (ref.deltaSeq ?? 0) > refsFence,
      )
    : null;
  const keptKeys = newer === null ? null : new Set(newer.map(([key]) => key));
  const keptEvictions =
    newer === null
      ? state.evictedChatIds
      : new Set(
          newer
            .map(([, ref]) => ref.chatId)
            .filter((id) => state.evictedChatIds.has(id)),
        );
  return {
    chatRecordRefs: chatRecordRefsFromScopedSnapshot(held, rows, refsFence, {
      publicIdStated: answer.publicIdStated,
      replaceAuthority: replacing,
    }),
    chatRecordHeads: applyChatRecordHeadRows(
      keptKeys === null
        ? state.chatRecordHeads
        : keepKeys(state.chatRecordHeads, keptKeys),
      rows,
    ),
    chatRecordStarters: applyChatRecordStarterRows(
      keptKeys === null
        ? state.chatRecordStarters
        : keepKeys(state.chatRecordStarters, keptKeys),
      rows,
    ),
    chatRecordInitialPermissionModes: applyChatRecordInitialPermissionModeRows(
      keptKeys === null
        ? state.chatRecordInitialPermissionModes
        : keepKeys(state.chatRecordInitialPermissionModes, keptKeys),
      rows,
    ),
    evictedChatIds: applyEvictionRows(keptEvictions, rows),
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

/** Reconciles exact worker-accepted outcomes without creating retractions. */
export function scopedChatRefreshPlanes(
  state: OpenEpicState,
  outcomes: readonly ScopedChatRefreshOutcome[],
  viewer: string,
): ScopedChatPlanes & Pick<OpenEpicState, "chatPublicationTargetCoverage"> {
  const dropped = new Set<string>();
  const droppedIds = new Set<string>();
  const rows: CompatibleChatRecordSummary[] = [];
  for (const outcome of outcomes) {
    if (outcome.kind === "row") {
      rows.push(outcome.row);
    } else {
      const { target } = outcome;
      dropped.add(chatRecordKey(target.ownerUserId, target.chatId));
      droppedIds.add(target.chatId);
    }
  }
  const held = state.chatRecordRefs;
  const byKey = dropKeys(held.byKey, dropped);
  const refs =
    dropped.size === 0
      ? held
      : {
          ...held,
          byKey,
          seq: held.seq + 1,
          withdrawnAt: {
            ...held.withdrawnAt,
            ...Object.fromEntries(
              [...dropped].map((key) => [key, held.seq + 1]),
            ),
          },
        };
  const evicted = [...droppedIds].some((id) => state.evictedChatIds.has(id))
    ? new Set([...state.evictedChatIds].filter((id) => !droppedIds.has(id)))
    : state.evictedChatIds;
  return {
    chatRecordRefs: applyChatRecordRefPointReads(
      refs,
      rows.map((row) => ({
        row,
        readById: isChatVisibleToUser(
          row.origin,
          row.ownerUserId,
          viewer,
          viewer,
        )
          ? "projected"
          : "unprojected",
      })),
    ),
    chatRecordHeads: applyChatRecordHeadRows(
      dropKeys(state.chatRecordHeads, dropped),
      rows,
    ),
    chatRecordStarters: applyChatRecordStarterRows(
      dropKeys(state.chatRecordStarters, dropped),
      rows,
    ),
    chatRecordInitialPermissionModes: applyChatRecordInitialPermissionModeRows(
      dropKeys(state.chatRecordInitialPermissionModes, dropped),
      rows,
    ),
    evictedChatIds: applyEvictionRows(evicted, rows),
    absentIds: absentIdsAfterRows(state.absentIds, rows),
    chatPublicationTargetCoverage:
      droppedIds.size === 0
        ? state.chatPublicationTargetCoverage
        : state.chatPublicationTargetCoverage.filter(
            (id) => !droppedIds.has(id),
          ),
  };
}
