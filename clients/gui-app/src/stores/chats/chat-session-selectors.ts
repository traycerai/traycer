import {
  foldRestorableSetupInterruption,
  selectRestorableSetupInterruption as protocolSelectRestorableSetupInterruption,
  type RestorableSetupInterruption,
} from "@traycer/protocol/persistence/chat-transcript/setup-interruption";
import {
  isWindowedTranscript,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";

export type { RestorableSetupInterruption };

/**
 * Most recent setup interruption carrying a `messageId` (the gating-path
 * emission) and not cleared by a later retry/success for the same workspace.
 * Drives composer restore for setup failures and stop-during-setup
 * cancellations.
 *
 * useChatSetupFailureRestoreDriver uses the same protocol rule as the host
 * so both agree even on empty strings. The setup card builds a separate
 * per-lifecycle view of the stream.
 */
export function selectRestorableSetupInterruption(
  state: Pick<
    ChatSessionState,
    "events" | "transcriptDerived" | "transcriptWindow" | "setupFacts"
  >,
): RestorableSetupInterruption | null {
  // On the windowed line the host has ALREADY answered this over the whole
  // event log, and the scan below could not: a path-less interruption occupies
  // no ordinal, so it is in no row's record set, and `loadRange` - addressed by
  // ordinal - can never ask for it. Anything the client has not been PUSHED it
  // will never obtain.
  //
  // Only post-snapshot appends can advance the host's answer. A hydrated
  // historical failure may have a clearing successor outside this window.
  // Tagged subscriptions keep that evidence outside the transcript.
  if (isWindowedTranscript(state)) {
    return foldRestorableSetupInterruption({
      baseline: state.transcriptDerived.restorableSetupInterruption,
      laterEvents: state.transcriptWindow.turns
        ? (state.setupFacts ?? [])
        : state.transcriptWindow.liveEvents,
    });
  }
  return protocolSelectRestorableSetupInterruption(state.events);
}
