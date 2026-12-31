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
  if (held !== null && isOpen(state)) return held;
  // A save that failed with the page closed leaves its change in the draft.
  return draftFromPolicy(state.saved.policy, held);
}

/** What a read says of a write whose answer was lost. */
function lostWriteStatus(
  sent: RoutingSaved["policy"],
  saved: RoutingSaved,
): RoutingSaveStatus {
  return samePolicy(saved.policy, sent)
    ? { kind: "saved" }
    : {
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
  }

  const reread = store.reread;
  const reconcile = useCallback(
    async (sent: RoutingSaved["policy"]): Promise<void> => {
      const since = queue.snapshot();
      const saved = await reread();
      if (saved === null) return;
      if (queue.adopt(since, saved, lostWriteStatus(sent, saved)))
        show(draftFromPolicy(saved.policy, draftRef.current));
    },
    [queue, reread, show],
  );
  const unknownSent =
    state.status.kind === "unknown" ? state.status.sent : null;
  useEffect(() => {
    if (
      unknownSent === null ||
      !readable ||
      queue.snapshot().status.kind !== "unknown"
    )
      return;
    void reconcile(unknownSent);
  }, [queue, readable, reconcile, unknownSent]);

  const incoming = store.read.kind === "ready" ? store.read.saved : null;
  // Each read is taken in once. The one on hand when a write's answer arrives
  // was made before that write, and must not put the old values back.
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
    // An unnumbered one made while writing is one of those writes coming back.
    if (state.busy && incoming.revision !== null) return;
    // A good Retry can confirm that nothing changed, too. Take it
    // before painting the editor or starting another lost-write read.
    const recovered = taken.current === null;
    taken.current = incoming;
    if (state.busy || (!recovered && !isNewer(incoming, state.saved))) return;
    // This read answers a lost write as well as a read asked for.
    const status =
      state.status.kind === "unknown"
        ? lostWriteStatus(state.status.sent, incoming)
        : state.status;
    if (queue.adopt(queue.snapshot(), incoming, status))
      show(draftFromPolicy(incoming.policy, draftRef.current));
  }, [incoming, queue, readAt, show, state.busy, state.saved, state.status]);

  return {
    draft,
    edit,
    status: state.status,
    settle: useCallback(() => queue.settle(), [queue]),
    checkAgain: useCallback(() => {
      if (unknownSent !== null) void reconcile(unknownSent);
    }, [reconcile, unknownSent]),
  };
}
