import {
  getEpicAgentActivity,
  subscribeAgentActivity,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  collectPanes,
  resolveActivePaneTab,
} from "@/stores/epics/canvas/tile-tree";
import {
  closeSentDraft,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";

/**
 * How long a first turn has to be reported, and a tab in front to draw a
 * finished one, before the opening ends anyway.
 */
const FIRST_TURN_MS = 60_000;

/**
 * Ends a delivered first message's opening once its chat's first turn is over,
 * or when no turn was reported in time.
 * The chat's tile ends it by drawing the message itself, so a tab in front
 * keeps it past a turn that is over before that. A chat behind another tab, or
 * whose tab was closed, has no tile that does.
 */
export function retireSentDraftAfterTurn(draftId: string): void {
  const sent = useInitialChatHandoffStore.getState().sentDrafts.get(draftId);
  if (sent === undefined || sent.chatId === null) return;
  const { epicId, chatId } = sent;
  const working = (): boolean =>
    getEpicAgentActivity(epicId).working.has(chatId);
  let started = working();
  let inTime = true;
  const stopActivity = subscribeAgentActivity(() => {
    if (working()) started = true;
    else if (started && !(inTime && isInFront(sent))) closeSentDraft(draftId);
  });
  const deadline = window.setTimeout(() => {
    inTime = false;
    if (!working()) closeSentDraft(draftId);
  }, FIRST_TURN_MS);
  const stopOpenings = useInitialChatHandoffStore.subscribe((state) => {
    if (state.sentDrafts.has(draftId)) return;
    window.clearTimeout(deadline);
    stopActivity();
    stopOpenings();
  });
}

/** Whether a pane of an open task has the draft's tab, or its chat's, in front. */
function isInFront(sent: InitialChatHandoff): boolean {
  const { canvasByTabId, openTabOrder, tabsById } =
    useEpicCanvasStore.getState();
  return openTabOrder.some((tabId) => {
    const canvas = canvasByTabId[tabId];
    if (canvas === undefined || tabsById[tabId]?.epicId !== sent.epicId)
      return false;
    return collectPanes(canvas.root).some((pane) => {
      const front = resolveActivePaneTab(pane.activeTabId, pane.tabInstanceIds);
      const id = front === null ? null : canvas.tilesByInstanceId[front]?.id;
      return id === sent.key || id === sent.chatId;
    });
  });
}
