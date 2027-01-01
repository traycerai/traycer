import { onTestFinished, vi } from "vitest";
import { nextRecordObservation } from "@/lib/chats/record-stream-coverage";
import { wholeChatListDemand } from "@/hooks/chats/use-whole-chat-list-demand";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** The component fixture already holds every row and has no record-list RPC. */
export function answerWholeConfirmationFromFixture(
  handle: OpenEpicStoreHandle,
): void {
  const { store } = handle;
  const demand = wholeChatListDemand(store);
  const confirm = demand.confirm;
  const fixture = vi.spyOn(demand, "confirm").mockImplementation((after) => {
    const release = confirm(after);
    queueMicrotask(() => {
      const state = store.getState();
      const answer = state.chatRecordListAnswerSequence.getState() + 1;
      state.recordChatPublicationRedirectRevision(null, false, answer, null);
      demand.finishSnapshot(nextRecordObservation(), answer, () => []);
      store.setState({
        chatRecordListAuthoritative: true,
        chatRecordListCycle: state.statusCycle,
        chatRecordListWholeAnswerSeq: answer,
        chatRecordListWithoutAgents: false,
      });
    });
    return release;
  });
  onTestFinished(() => {
    fixture.mockRestore();
  });
}
