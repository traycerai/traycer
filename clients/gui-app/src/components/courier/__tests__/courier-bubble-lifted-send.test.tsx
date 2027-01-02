import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  sendTool,
  subagentWithSend,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { ChatMessage } from "@/components/chat/chat-message";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { ChatSessionHandleContext } from "@/components/courier/chat-history-fact";
import { CourierTouchLayer } from "@/components/courier/courier-touch-actions";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useChatDrafts } from "@/stores/task-bots/chat-draft-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  closeThreadDraftTile,
  prepareThreadDraftEnvironment,
} from "@/components/courier/__tests__/thread-draft-tiles";

const mobile = vi.hoisted(() => ({ phone: false }));
// A bubble's actions are drawn when the page is idle, which it is here at once.
vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    run();
    return () => undefined;
  },
}));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mobile.phone,
}));

const EPIC_ID = "epic-lifted-thread-bubble";
const HOST = "host-lifted-thread-bubble";
const BOT = "bot-lifted-thread-bubble";
const THREAD = "thread-lifted-thread-bubble";
const ROW_ID = "assistant:T";
const PERSISTED_ID = "p-T";

function noHold(): () => void {
  return () => undefined;
}

function mixedSenderTurn(): ChatMessageModel {
  return {
    ...makeMessageAt(1, "assistant", 1),
    id: ROW_ID,
    persistentMessageId: PERSISTED_ID,
    completedAt: 2,
    segments: [
      sendTool("bot-send", "Direct reply"),
      subagentWithSend("scout", "sub-send", "Scout reply"),
    ],
  };
}

function renderThreadMessages(): void {
  const messages = [mixedSenderTurn()];
  const rows = projectCourierTranscript({
    messages,
    exchangePeers: NO_EXCHANGE_PEERS,
    judgingApprovalIds: new Set(),
  });
  const session = holdChatSession({
    epicId: EPIC_ID,
    chatId: THREAD,
    hostId: HOST,
    connectionStatus: "open",
    pendingApprovals: [],
    accessVerdict: { kind: "allowed" },
  });
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "A bot",
      userId: "owner-1",
      hostId: HOST,
      chatKind: "bot",
    }),
    chatProjection(THREAD, {
      title: "A thread",
      userId: "owner-1",
      hostId: HOST,
      parentId: BOT,
      threadOf: BOT,
      chatKind: "thread",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);

  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <ChatExpansionTestProviders tileInstanceId="lifted-send-thread-tile">
            <CourierSkinContext value>
              <CourierTouchLayer holdView={noHold}>
                <ChatSessionHandleContext value={session}>
                  <CourierConversationScope
                    taskId={EPIC_ID}
                    chatId={THREAD}
                    sessionHostId={HOST}
                    messageInput
                    loaded
                    messages={messages}
                    transcriptWindow={null}
                  >
                    {rows.map((message) => (
                      <ChatMessage
                        key={message.id}
                        message={message}
                        actions={null}
                        backgroundToolBlockIds={new Set<string>()}
                        nextStepActions={null}
                      />
                    ))}
                  </CourierConversationScope>
                </ChatSessionHandleContext>
              </CourierTouchLayer>
            </CourierSkinContext>
          </ChatExpansionTestProviders>
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function bubbleFor(text: string): HTMLElement {
  const bubble = screen
    .getByText(text)
    .closest<HTMLElement>("[data-courier-bubble-group]");
  if (bubble === null) throw new Error(`No bubble group for ${text}`);
  return bubble;
}

function givePhoneBubblesBounds(): void {
  const boxes = screen.getAllByText(/Direct reply|Scout reply/).map((text) => {
    const box = text.closest<HTMLElement>("[data-courier-bubble-box]");
    if (box === null) throw new Error("No bubble box for projected send");
    return box;
  });
  boxes.forEach((box, index) => {
    box.getBoundingClientRect = () =>
      new DOMRect(16, 300 + index * 60, 200, 40);
  });
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  mobile.phone = false;
  recordNegotiatedHostManifest(HOST, {
    "epic.createChat": { major: 1, minor: 8 },
  });
});

afterEach(() => {
  cleanup();
  useChatDrafts.setState(new Map(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  coolAllEpics();
  resetNegotiatedManifests();
});

describe("thread actions on the bot and subagent sends in one turn", () => {
  it("offers Create thread only on the bot reply in the desktop capsule and forks through the persisted turn", async () => {
    prepareThreadDraftEnvironment(EPIC_ID);
    renderThreadMessages();

    const directBubble = within(bubbleFor("Direct reply"));
    const scoutBubble = within(bubbleFor("Scout reply"));
    const create = directBubble.getByRole("button", {
      name: "Create thread",
    });
    expect(
      scoutBubble.queryByRole("button", { name: "Create thread" }),
    ).toBeNull();

    fireEvent.click(create);

    await waitFor(() => expect(useChatDrafts.getState().size).toBe(1));
    const [draft] = Array.from(useChatDrafts.getState().values());
    expect(draft.fork?.forkSource).toMatchObject({
      sourceChatId: THREAD,
      boundary: "assistantMessage",
      assistantMessageId: PERSISTED_ID,
    });
    await closeThreadDraftTile(EPIC_ID, draft.id);
  });

  it("offers Create thread only on the bot reply in the phone Message actions menu", () => {
    mobile.phone = true;
    renderThreadMessages();
    givePhoneBubblesBounds();

    const directText = screen.getByText("Direct reply");
    fireEvent.pointerDown(directText);
    fireEvent.click(directText);
    const dialog = screen.getByRole("dialog", { name: "Message actions" });
    const actions = within(dialog).getByRole("menu", { name: "Actions" });
    within(actions).getByRole("menuitem", { name: "Create thread" });

    cleanup();
    renderThreadMessages();
    givePhoneBubblesBounds();

    const scoutText = screen.getByText("Scout reply");
    fireEvent.pointerDown(scoutText);
    fireEvent.click(scoutText);
    const scoutDialog = screen.getByRole("dialog", { name: "Message actions" });
    expect(
      within(
        within(scoutDialog).getByRole("menu", { name: "Actions" }),
      ).queryByRole("menuitem", { name: "Create thread" }),
    ).toBeNull();
  });
});
