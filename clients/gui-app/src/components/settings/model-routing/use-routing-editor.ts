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
  type RoutingSaveStatus,
} from "./routing-save-queue";
import type { RoutingStore } from "./routing-store";

/**
 * A configuration's save queue, by store key, kept past the page while a write
 * is out or unsettled: coming back must not start over from a read older than
 * that write.
 */
const unsettled = new Map<string, RoutingSaveQueue>();

/** The latest draft of each queue's page. */
const drafts = new WeakMap<RoutingSaveQueue, RoutingDraft>();

function openQueue(key: string, initial: RoutingSaved): RoutingSaveQueue {
  const held = unsettled.get(key);
  if (held !== undefined) return held;
  const queue = new RoutingSaveQueue(initial);
  queue.subscribe(() => {
    const { busy, status } = queue.snapshot();
    if (busy || status.kind === "unknown") unsettled.set(key, queue);
    else if (unsettled.get(key) === queue) unsettled.delete(key);
  });
  return queue;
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
): RoutingEditor {
  const [queue] = useState(() => openQueue(store.key, initial));
  const state = useSyncExternalStore(
    queue.subscribe,
    queue.snapshot,
    queue.snapshot,
  );
  const [draft, setDraft] = useState(
    () => drafts.get(queue) ?? draftFromPolicy(initial.policy, null),
  );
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
  const edit = useCallback(
    (change: (draft: RoutingDraft) => RoutingDraft): void => {
      const before = draftRef.current;
      const next = withSavableTiers(change(before));
      if (next === before) return;
      show(next);
      const policy = policyFromDraft(next);
      if (samePolicy(policy, policyFromDraft(before))) return;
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
      const taken = queue.adopt(
        since,
        saved,
        samePolicy(saved.policy, sent)
          ? { kind: "saved" }
          : {
              kind: "failed",
              message:
                "That change wasn't saved, so the saved settings are back.",
            },
      );
      if (taken) show(draftFromPolicy(saved.policy, draftRef.current));
    },
    [queue, reread, show],
  );
  const unknownSent =
    state.status.kind === "unknown" ? state.status.sent : null;
  useEffect(() => {
    if (unknownSent === null) return;
    void reconcile(unknownSent);
  }, [reconcile, unknownSent]);

  const incoming = store.read.kind === "ready" ? store.read.saved : null;
  // Each read is taken in once. The one on hand when a write's answer arrives
  // was made before that write, and must not put the old values back.
  const taken = useRef(incoming);
  useEffect(() => {
    if (incoming === null || incoming === taken.current) return;
    // A numbered read says how new it is, so it can wait for the writes to end.
    // An unnumbered one made while writing is one of those writes coming back.
    if (state.busy && incoming.revision !== null) return;
    taken.current = incoming;
    if (state.busy || !isNewer(incoming, state.saved)) return;
    if (queue.adopt(queue.snapshot(), incoming, state.status))
      show(draftFromPolicy(incoming.policy, draftRef.current));
  }, [incoming, queue, show, state.busy, state.saved, state.status]);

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
