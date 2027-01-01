import { useEffect, useMemo, useState } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import { useStore } from "zustand";
import { shallow } from "zustand/shallow";
import {
  useDraftRestoreRetryRevision,
  type ChatRestoreDraftTarget,
} from "@/hooks/chats/use-chat-restore-draft-target";
import {
  selectRestorableSetupInterruption,
  type RestorableSetupInterruption,
} from "@/stores/chats/chat-session-selectors";
import {
  setupFailedRestorationAwaitsCustody,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  readComposerDraftSnapshot,
  restoreComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { mergedIntoDraft } from "./use-chat-message-delivery-restore-driver";

/**
 * Drives the "restore-to-composer" half of setup-failure handling for chats.
 *
 * Watches the latest restorable setup interruption chat event for this
 * chat-session handle. When a new failure/cancellation event arrives that
 * names a `messageId`, the driver:
 *
 *  1. Reads the locally-cached pending content without consuming it
 *     (`peekSetupFailedRestoration`).
 *  2. Puts it back into the composer draft at the tile's restore target,
 *     ahead of anything typed there while the send was held, through
 *     `restoreComposerDraft`: on the desktop main admits it only over the
 *     slot as it was read, and claims the event with the saved row.
 *  3. Only once it landed, here or by another window's claim, takes the
 *     content out of `pendingUserMessages` via `takeSetupFailedRestoration`,
 *     so the queued message no longer appears as in-flight; later queued
 *     messages stay in the queue (the host decides queue state, not the
 *     renderer). A refused restore consumes nothing and is asked again.
 *  4. For a path-less failure (the generic `SETUP_AWAIT_FAILED` catch-all,
 *     which the in-transcript setup card cannot anchor without a
 *     `workspacePath`), toasts the failure so it isn't silent - the parity
 *     the old failure banner provided. This fires strictly after a
 *     restoration that landed here, so a historical failure replayed on a
 *     cold snapshot open never re-announces itself.
 *
 * The hook reads `selectRestorableSetupInterruption` rather than the latest
 * setup status event. The orchestrator's binding-change observer can append a
 * transition-only setup event (`messageId: null`) for the same transition that
 * already produced the gating event carrying the queued message id; selecting
 * strictly the latest event would let that transition-only emission shadow the
 * gating one and skip the restore. The restorable selector keeps the gating
 * event visible regardless of arrival order while banners continue to read the
 * freshest setup status separately.
 *
 * Already-restored events are tracked by `eventId` so a stale snapshot or a
 * `setup.failed` echoed across reconnects does not re-restore a draft the
 * user may have edited. Windowed snapshots can repeat an interruption. Use its
 * eventId to recognize replays for this handle.
 *
 * An event is marked handled only once the restore is decided. Three waits
 * leave it unmarked, to be asked again: the target composer cannot take a
 * restore yet, main refused the restore (asked again when main's projection
 * moves, {@link useDraftRestoreRetryRevision}), or the send still waits on
 * the desktop to settle the draft it took
 * ({@link setupFailedRestorationAwaitsCustody}). In the last case the
 * rejection that settles the take hands the draft back through main, and the
 * re-asked read then finds nothing left to restore.
 */
interface ChatSetupFailureRestoreDriverOptions {
  readonly handle: ChatSessionStoreHandle;
  readonly draftTarget: ChatRestoreDraftTarget;
}

type SetupInterruptionFacts = Pick<
  ChatSessionState,
  "events" | "transcriptDerived" | "transcriptWindow" | "setupFacts"
>;

/**
 * Reads the interruption from a session, and answers with the same object while
 * it stays the same one. Followed by itself, and not by the log it is read
 * from: that would draw the chat's whole tile again for every piece of a reply.
 */
function setupInterruptionReader(): (
  state: ChatSessionState,
) => RestorableSetupInterruption | null {
  let last: {
    readonly facts: SetupInterruptionFacts;
    readonly interruption: RestorableSetupInterruption | null;
  } | null = null;
  return (state) => {
    const facts: SetupInterruptionFacts = {
      events: state.events,
      transcriptDerived: state.transcriptDerived,
      transcriptWindow: state.transcriptWindow,
      setupFacts: state.setupFacts,
    };
    if (last !== null && shallow(last.facts, facts)) return last.interruption;
    const interruption = replaceEqualDeep(
      last === null ? null : last.interruption,
      selectRestorableSetupInterruption(facts),
    );
    last = { facts, interruption };
    return interruption;
  };
}

export function useChatSetupFailureRestoreDriver(
  options: ChatSetupFailureRestoreDriverOptions,
): void {
  const { handle, draftTarget } = options;
  const selectInterruption = useMemo(() => setupInterruptionReader(), []);
  const interruption = useStore(handle.store, selectInterruption);
  // Subscribed only so the effect asks again once the take settles; the
  // effect reads the store itself before deciding.
  const awaitsCustody = useStore(
    handle.store,
    (state) =>
      interruption !== null &&
      setupFailedRestorationAwaitsCustody(state, interruption.messageId),
  );
  const replaceDraft = useComposerDraftStore((state) => state.replaceDraft);
  const retryRevision = useDraftRestoreRetryRevision();
  // Dedupe set is keyed alongside the chat-session handle so opening a
  // fresh chat on the same nodeId doesn't inherit the previous chat's
  // already-handled eventIds. Reset during render so the effect sees
  // the fresh set immediately.
  const [dedupe, setDedupe] = useState<{
    readonly handle: ChatSessionStoreHandle;
    readonly ids: Set<string>;
  }>(() => ({ handle, ids: new Set() }));
  if (dedupe.handle !== handle) {
    setDedupe({ handle, ids: new Set() });
  }

  useEffect(() => {
    if (interruption === null) return;
    const eventId = interruption.eventId;
    if (dedupe.ids.has(eventId)) return;
    const store = handle.store.getState();
    if (setupFailedRestorationAwaitsCustody(store, interruption.messageId))
      return;
    const address = draftTarget.resolve();
    if (address === null) return;
    const content = store.peekSetupFailedRestoration(interruption.messageId);
    if (content === null) {
      dedupe.ids.add(eventId);
      return;
    }
    const restored = restoreComposerDraft(
      address,
      () => {
        const draft = readComposerDraftSnapshot(address).content;
        replaceDraft(address, mergedIntoDraft(content, draft), null);
      },
      store.draftRestoreClaim("setup-interruption", eventId),
    );
    if (restored === "refused") return;
    dedupe.ids.add(eventId);
    store.takeSetupFailedRestoration(interruption.messageId);
    if (restored !== "restored") return;
    // A failure without a workspace path has no inline card. Toast only after
    // restoring here so a replay cannot repeat the warning.
    if (
      interruption.eventType === "setup.failed" &&
      (interruption.workspacePath === null ||
        interruption.workspacePath.length === 0)
    ) {
      reportableErrorToast(
        "Setup failed before the first message could run.",
        undefined,
        {
          title: "Folder setup failed",
          message: "Setup failed before the first message could run.",
          code: null,
          source: "Agent setup",
        },
      );
    }
  }, [
    awaitsCustody,
    dedupe,
    draftTarget,
    interruption,
    handle.store,
    replaceDraft,
    retryRevision,
  ]);
}
