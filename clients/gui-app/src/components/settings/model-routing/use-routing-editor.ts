import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  draftFromPolicy,
  policyFromDraft,
  samePolicy,
  withSavableTiers,
  type RoutingDraft,
} from "./routing-draft";
import {
  RoutingSaveQueue,
  type RoutingSaved,
  type RoutingSaveQueueState,
  type RoutingSaveStatus,
} from "./routing-save-queue";
import type { RoutingStore } from "./routing-store";

/**
 * A configuration's save queue, by store key, kept past the page while a write
 * is out or unsettled, or has saved a revision no read has shown yet: coming
 * back must not start over from a read older than that write.
 */
const unsettled = new Map<string, RoutingSaveQueue>();

/** When each queue last learnt what is saved. */
const savedAt = new WeakMap<RoutingSaveQueue, number>();

/** The latest draft of each queue's page. */
const drafts = new WeakMap<RoutingSaveQueue, RoutingDraft>();

/** Whether a write is out, or one's answer is still to be settled. */
function isOpen({ busy, status }: RoutingSaveQueueState): boolean {
  return busy || status.kind === "unknown";
}

/**
 * Whether a read that found no item is later than what `queue` last saved, so
 * the item was removed since. With no item there is no revision to compare.
 */
function readFoundRemoved(
  queue: RoutingSaveQueue,
  read: RoutingSaved,
  readAt: number,
): boolean {
  return (
    read.revision === null &&
    queue.snapshot().saved.revision !== null &&
    readAt > (savedAt.get(queue) ?? 0)
  );
}

function openQueue(
  key: string,
  initial: RoutingSaved,
  readAt: number,
): RoutingSaveQueue {
  const held = unsettled.get(key);
  if (held !== undefined) {
    const state = held.snapshot();
    const { revision } = state.saved;
    const readIsBehind =
      revision !== null &&
      (initial.revision === null
        ? !readFoundRemoved(held, initial, readAt)
        : initial.revision < revision);
    if (isOpen(state) || readIsBehind) return held;
    unsettled.delete(key);
  }
  const queue = new RoutingSaveQueue(initial);
  let saved = initial;
  queue.subscribe(() => {
    const state = queue.snapshot();
    if (state.saved !== saved) {
      saved = state.saved;
      savedAt.set(queue, Date.now());
    }
    if (isOpen(state) || state.saved.revision !== null)
      unsettled.set(key, queue);
    else if (unsettled.get(key) === queue) unsettled.delete(key);
  });
  return queue;
}

/** The draft a page opens on: what is being written, else what is saved. */
function openDraft(queue: RoutingSaveQueue): RoutingDraft {
  const state = queue.snapshot();
  const held = drafts.get(queue) ?? null;
  if (state.status.kind === "unknown" && state.status.sent === state.accepted)
    return draftFromPolicy(state.status.sent, held);
  if (held !== null && isOpen(state)) return held;
  // A save that failed with the page closed leaves its change in the draft.
  return draftFromPolicy(state.saved.policy, held);
}

/** Retry and an explicit read-back answer the same question. */
function statusAfterRead(
  state: RoutingSaveQueueState,
  incoming: RoutingSaved,
): RoutingSaveStatus | null {
  const { status } = state;
  if (
    status.kind === "saved" &&
    incoming.revision === null &&
    !samePolicy(incoming.policy, state.saved.policy)
  )
    return { kind: "idle" };
  if (status.kind !== "unknown") return status;
  if (samePolicy(incoming.policy, status.sent)) return { kind: "saved" };
  // The computer has no service revision. A stale copy cannot disprove
  // an accepted write, however many times we see it.
  if (state.accepted !== null && !samePolicy(incoming.policy, state.accepted))
    return null;
  return {
    kind: "failed",
    message: "That change wasn't saved, so the saved settings are back.",
  };
}

export interface RoutingEditor {
  readonly draft: RoutingDraft;
  /** Applies a change to the draft as it is now; a change to what is saved saves at once. */
  readonly edit: (change: (draft: RoutingDraft) => RoutingDraft) => void;
  readonly status: RoutingSaveStatus;
  /** Clears a passing message such as "Saved". */
  readonly settle: () => void;
  /** Asks again whether a write whose answer was lost arrived. */
  readonly checkAgain: () => void;
}

/** Whether a read says something other than what the page already holds. */
function isNewer(incoming: RoutingSaved, saved: RoutingSaved): boolean {
  if (incoming.revision !== null && saved.revision !== null)
    return incoming.revision > saved.revision;
  // An item saved for the first time, or removed somewhere else.
  if (incoming.revision !== saved.revision) return true;
  return !samePolicy(incoming.policy, saved.policy);
}

/**
 * The page's draft over one store and its save queue. Mount it once per
 * store key, never per revision: a save keeps focus, Undo and
 * an open picker.
 */
export function useRoutingEditor(
  store: RoutingStore,
  initial: RoutingSaved,
  readAt: number,
  afterFailure: boolean,
): RoutingEditor {
  const [queue] = useState(() => openQueue(store.key, initial, readAt));
  const state = useSyncExternalStore(
    queue.subscribe,
    queue.snapshot,
    queue.snapshot,
  );
  const [draft, setDraft] = useState(() => openDraft(queue));
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const show = useCallback(
    (next: RoutingDraft): void => {
      drafts.set(queue, next);
      draftRef.current = next;
      setDraft(next);
    },
    [queue],
  );

  const prepareWrite = store.prepareWrite;
  const readable = store.read.kind === "ready";
  const canSave = useRef(readable);
  useLayoutEffect(() => {
    canSave.current = readable;
  }, [readable]);
  const edit = useCallback(
    (change: (draft: RoutingDraft) => RoutingDraft): void => {
      const before = draftRef.current;
      const next = withSavableTiers(change(before));
      if (next === before) return;
      const policy = policyFromDraft(next);
      const changed = !samePolicy(policy, policyFromDraft(before));
      // Unmounting the name field commits its text. Keep an unfinished
      // tier locally, but never submit a change behind the failed row.
      if (changed && !canSave.current) return;
      show(next);
      if (!changed) return;
      queue.submit(policy, prepareWrite(policy));
    },
    [prepareWrite, queue, show],
  );

  const [handled, setHandled] = useState(state.status);
  if (handled !== state.status) {
    setHandled(state.status);
    if (state.status.kind === "failed")
      setDraft(draftFromPolicy(state.saved.policy, draft));
    else if (
      state.status.kind === "unknown" &&
      state.status.sent === state.accepted
    )
      setDraft(draftFromPolicy(state.status.sent, draft));
  }

  const reread = store.reread;
  const takeRead = useCallback(
    (since: RoutingSaveQueueState, saved: RoutingSaved) => {
      const status = statusAfterRead(since, saved);
      if (status !== null && queue.adopt(since, saved, status))
        show(draftFromPolicy(saved.policy, draftRef.current));
    },
    [queue, show],
  );
  const reconcile = useCallback(async (): Promise<void> => {
    const since = queue.snapshot();
    if (since.status.kind !== "unknown") return;
    const saved = await reread();
    if (saved !== null) takeRead(since, saved);
  }, [queue, reread, takeRead]);
  // Retry itself counts as the read-back. A stale answer must not start a loop.
  const checked = useRef<RoutingSaveStatus | null>(null);
  useEffect(() => {
    if (state.status.kind !== "unknown" || checked.current === state.status)
      return;
    checked.current = state.status;
    if (readable) void reconcile();
  }, [readable, reconcile, state.status]);

  const incoming = store.read.kind === "ready" ? store.read.saved : null;
  // Consume each read once. A read that overlaps a write can supply
  // the fallback on refusal, but cannot confirm or undo that write.
  const taken = useRef(afterFailure ? null : incoming);
  useLayoutEffect(() => {
    if (incoming === null) {
      taken.current = null;
      return;
    }
    // Two reads that find no item are one object, however far apart.
    if (
      incoming === taken.current &&
      !readFoundRemoved(queue, incoming, readAt)
    )
      return;
    // A numbered read says how new it is, so it can wait for the writes to end.
    if (state.busy && incoming.revision !== null) return;
    // A good Retry can confirm that nothing changed, too. Take it
    // before painting the editor or starting another lost-write read.
    const recovered = taken.current === null;
    taken.current = incoming;
    if (state.busy) {
      if (state.saved.revision === null) queue.rememberForRefusal(incoming);
      return;
    }
    if (state.status.kind === "unknown" && recovered)
      checked.current = state.status;
    if (
      !recovered &&
      state.accepted === null &&
      !isNewer(incoming, state.saved)
    )
      return;
    takeRead(state, incoming);
  }, [incoming, queue, readAt, state, takeRead]);

  return {
    draft,
    edit,
    status: state.status,
    settle: useCallback(() => queue.settle(), [queue]),
    checkAgain: useCallback(() => {
      void reconcile();
    }, [reconcile]),
  };
}
