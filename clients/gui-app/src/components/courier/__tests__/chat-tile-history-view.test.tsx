import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  openAssistantMessageSchema,
  type OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  personSend,
  personSendMessage,
} from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  ChatTileHistoryViewContext,
  useChatHistoryWithholdsViews,
  useChatTileHistoryView,
} from "@/components/courier/chat-history-fact";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  isTailHydrated,
} from "@/stores/chats/transcript-window";
import {
  selectChatTilePersonReply,
  useChatTileHistoryViewStore,
} from "@/stores/courier/chat-tile-history-view-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { ChatHistoryFact } from "@traycer/protocol/host/epic/chat-records";

const CHAT_ID = "unavailable-windowed-chat";
const TILE_ID = "unavailable-windowed-tile";
const EPIC_ID = "unavailable-windowed-epic";
const HOST_ID = "unavailable-windowed-host";
const UNAVAILABLE: ChatHistoryFact = {
  version: 1,
  state: "unavailable",
  reason: "no-evidence",
};

function createSession(): ChatSessionStoreHandle {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
}

function snapshotWindow(
  epoch: number,
  rowCount: number,
  tailFromOrdinal: number,
  tailMessages: ReadonlyArray<OpenMessage>,
) {
  return applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch,
      rowCount,
      indexRevision: null,
      tail: {
        fromOrdinal: tailFromOrdinal,
        messages: [...tailMessages],
        events: [],
      },
    },
    null,
    null,
  );
}

function HistoryDecision(): ReactNode {
  const withholds = useChatHistoryWithholdsViews(CHAT_ID, UNAVAILABLE);
  return (
    <span data-testid="view-decision">
      {withholds ? "plain" : "conversation"}
    </span>
  );
}

function TileProbe(props: {
  readonly handle: ChatSessionStoreHandle;
}): ReactNode {
  const tileView = useChatTileHistoryView(CHAT_ID, TILE_ID, props.handle);
  return (
    <ChatTileHistoryViewContext value={tileView}>
      <HistoryDecision />
    </ChatTileHistoryViewContext>
  );
}

afterEach(() => {
  cleanup();
  useChatTileHistoryViewStore.setState({ personReplyByTileInstanceId: {} });
});

describe("the unavailable-history decision for a windowed chat tile", () => {
  it("waits for the current connection's snapshot baseline before deciding", async () => {
    const handle = createSession();
    try {
      const personReply = openAssistantMessageSchema.parse(
        personSendMessage(
          "assistant-reconnect-reply",
          personSend("person-reconnect-send", "The work is complete.", 4),
          4,
        ),
      );
      const hydratedTail = snapshotWindow(2, 1, 0, [personReply]);
      act(() => {
        handle.store.setState({
          snapshotLoaded: true,
          connectionEpoch: 2,
          transcriptBaselineEpoch: 1,
          messages: [personReply],
          transcriptWindow: hydratedTail,
        });
      });

      render(<TileProbe handle={handle} />);
      expect(screen.getByTestId("view-decision").textContent).toBe("plain");
      expect(
        selectChatTilePersonReply(TILE_ID)(
          useChatTileHistoryViewStore.getState(),
        ),
      ).toBeNull();

      act(() => {
        handle.store.setState({
          snapshotLoaded: true,
          connectionEpoch: 2,
          transcriptBaselineEpoch: 2,
          messages: [personReply],
          transcriptWindow: hydratedTail,
        });
      });
      await waitFor(() => {
        expect(
          selectChatTilePersonReply(TILE_ID)(
            useChatTileHistoryViewStore.getState(),
          ),
        ).toBe(true);
      });
      expect(screen.getByTestId("view-decision").textContent).toBe(
        "conversation",
      );
    } finally {
      handle.dispose();
    }
  });

  it("waits for a hydrated tail, then keeps its decision across a different reconnect snapshot", async () => {
    const handle = createSession();
    try {
      const personReply = openAssistantMessageSchema.parse(
        personSendMessage(
          "assistant-reply",
          personSend("person-send", "The work is complete.", 4),
          4,
        ),
      );
      const deferredTail = snapshotWindow(1, 1, 1, []);
      expect(isTailHydrated(deferredTail)).toBe(false);
      act(() => {
        handle.store.setState({
          snapshotLoaded: true,
          connectionEpoch: 1,
          transcriptBaselineEpoch: 1,
          messages: [personReply],
          transcriptWindow: deferredTail,
        });
      });

      render(<TileProbe handle={handle} />);
      expect(screen.getByTestId("view-decision").textContent).toBe("plain");
      expect(
        selectChatTilePersonReply(TILE_ID)(
          useChatTileHistoryViewStore.getState(),
        ),
      ).toBeNull();

      const hydratedTail = snapshotWindow(1, 1, 0, [personReply]);
      expect(isTailHydrated(hydratedTail)).toBe(true);
      act(() => {
        handle.store.setState({
          snapshotLoaded: true,
          connectionEpoch: 1,
          transcriptBaselineEpoch: 1,
          messages: [personReply],
          transcriptWindow: hydratedTail,
        });
      });
      await waitFor(() => {
        expect(
          selectChatTilePersonReply(TILE_ID)(
            useChatTileHistoryViewStore.getState(),
          ),
        ).toBe(true);
      });
      expect(screen.getByTestId("view-decision").textContent).toBe(
        "conversation",
      );

      const changedReconnect = snapshotWindow(2, 1, 1, []);
      act(() => {
        handle.store.setState({
          snapshotLoaded: false,
          connectionEpoch: 2,
          messages: [],
          transcriptWindow: changedReconnect,
        });
      });
      act(() => {
        handle.store.setState({
          snapshotLoaded: true,
          connectionEpoch: 2,
          messages: [],
          transcriptWindow: changedReconnect,
        });
      });

      expect(
        selectChatTilePersonReply(TILE_ID)(
          useChatTileHistoryViewStore.getState(),
        ),
      ).toBe(true);
      expect(screen.getByTestId("view-decision").textContent).toBe(
        "conversation",
      );
    } finally {
      handle.dispose();
    }
  });
});
