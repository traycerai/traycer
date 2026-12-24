import {
  getEpicAgentActivity,
  subscribeAgentActivity,
} from "@/stores/agent-activity-store";
import {
  closeSentDraft,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

/** How long a first turn has to be reported before its opening ends anyway. */
const FIRST_TURN_REPORT_MS = 60_000;

/**
 * Ends a delivered first message's opening once its chat's first turn is over,
 * or when no turn was reported in time.
 * The chat's tile ends it sooner by drawing the message itself, but a chat
 * behind another tab, or whose tab was closed, has no tile that does.
 */
export function retireSentDraftAfterTurn(draftId: string): void {
  const sent = useInitialChatHandoffStore.getState().sentDrafts.get(draftId);
  if (sent === undefined || sent.chatId === null) return;
  const { epicId, chatId } = sent;
  const working = (): boolean =>
    getEpicAgentActivity(epicId).working.has(chatId);
  let started = working();
  const stopActivity = subscribeAgentActivity(() => {
    if (working()) started = true;
    else if (started) closeSentDraft(draftId);
  });
  const unreported = window.setTimeout(() => {
    if (!started) closeSentDraft(draftId);
  }, FIRST_TURN_REPORT_MS);
  const stopOpenings = useInitialChatHandoffStore.subscribe((state) => {
    if (state.sentDrafts.has(draftId)) return;
    window.clearTimeout(unreported);
    stopActivity();
    stopOpenings();
  });
}
