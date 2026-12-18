/**
 * A new task's opening chat draws in Focused from its first frame with no
 * note of its bot, and keeps its list when the task's record for it lands.
 */
import "./chat-tile-queue-edit-stubs";
import {
  onTestFinished,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  clearLandedInitialChats,
  markInitialChatLanded,
} from "@/lib/epics/landed-initial-chats";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  installAnimationDouble,
  type AnimationDoubles,
} from "@/components/chat/__tests__/animation-double";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  registerInitialChatHandoff,
  retireNewTaskOpening,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  holdChatRecordList,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  renderChatTileOpening,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { publishBot } from "./chat-tile-old-history-harness";

let animations: AnimationDoubles | null = null;

beforeEach(() => {
  animations = installAnimationDouble();
  resetQueueEditTileTest();
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  animations?.restore();
  animations = null;
  useInitialChatHandoffStore.getState().consume({
    hostId: CHAT_ARTIFACT.hostId,
    userId: "owner-1",
    epicId: EPIC_ID,
  });
  retireNewTaskOpening(EPIC_ID);
  clearLandedInitialChats();
  cleanUpQueueEditTileTest();
});

describe("a new task's opening chat with no note of its bot", () => {
  it("draws the conversation from the first frame and keeps its list when the bot's record lands", async () => {
    // No snapshot arrives, so the opening handoff stays live and drawn.
    __setChatStreamClientFactoryForTests(() => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }));
    // The task has opened and its chat list has not answered: no record yet.
    const releaseRecordList = holdChatRecordList();
    onTestFinished(releaseRecordList);
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    markInitialChatLanded(CHAT_ARTIFACT.hostId, EPIC_ID, CHAT_ARTIFACT.id);
    registerInitialChatHandoff({
      hostId: CHAT_ARTIFACT.hostId,
      userId: "owner-1",
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      content: QUEUED_CONTENT,
      settings: QUEUED_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "opening-message",
      clientActionId: "opening-action",
      createdAt: 1,
    });
    renderChatTileOpening({
      chatId: CHAT_ARTIFACT.id,
      hostId: CHAT_ARTIFACT.hostId,
    });
    await settleLegendList();
    const transcript = document.querySelector("[data-chat-transcript]");
    expect(transcript).not.toBeNull();
    expect(document.querySelector("[data-courier-bubble-box]")).not.toBeNull();

    publishBot({ version: 1, state: "new" }, 1);
    await settleLegendList();

    expect(document.querySelector("[data-chat-transcript]")).toBe(transcript);
    expect(document.querySelector("[data-courier-bubble-box]")).not.toBeNull();
  });
});
