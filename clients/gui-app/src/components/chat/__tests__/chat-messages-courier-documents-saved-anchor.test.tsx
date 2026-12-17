import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  BOT,
  EPIC_ID,
  HOST,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  sceneIdentity,
  sendTool,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { setLegendListScrollContainerScrollHeightOverride } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import * as chatSessionRegistry from "@/lib/registries/chat-session-registry";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  ArtifactOperationSegment,
  ChatMessage,
} from "@/stores/composer/chat-store";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

function documentEdit(): ArtifactOperationSegment {
  return {
    id: "document-change",
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId: "ticket-1",
    title: "Release notes",
    change: null,
    changedAt: 3,
  };
}

function conversation(): ReadonlyArray<ChatMessage> {
  const rows: ChatMessage[] = [
    userRow(0, "Initial request", 100),
    bubbleRow(1, "Earlier reply", 110, false),
    userRow(2, "Check the release notes", 200),
    {
      ...makeMessageAt(3, "assistant", 210),
      completedAt: 220,
      segments: [
        documentEdit(),
        sendTool("send-long", "The notes are updated."),
      ],
    },
  ];
  for (let index = 4; index < 24; index += 1) {
    rows.push(userRow(index, `Follow-up ${String(index)}`, 300 + index * 10));
  }
  return rows;
}

describe("saved Focused reading place after a leading document line", () => {
  it("reopens a legacy send part at its saved offset without following the end", async () => {
    const messages = conversation();
    const identity = sceneIdentity(null);
    saveChatTabState({
      identity,
      mode: "free-scrolling",
      anchorMessageId: "message-3#send-long",
      anchorRowKey: "message-3",
      anchorIndex: 3,
      offset: -24,
    });
    setLegendListScrollContainerScrollHeightOverride(2_400);
    const owner = messages.at(3);
    const tail = messages.at(-1);
    if (owner === undefined || tail === undefined)
      throw new Error("expected owner and tail rows");
    const span = (ordinal: number, id: string) => ({
      fromOrdinal: ordinal,
      rowIds: [id],
      rowContext: {},
      messageIds: [],
      eventIds: [],
      contextBytes: 0,
    });
    const window: TranscriptWindow = {
      ...emptyTranscriptWindow(),
      epoch: 1,
      rowCount: messages.length,
      skeleton: messages.map((message) => ({
        rowId: message.id,
        createdAt: message.createdAt,
        role: message.role,
        byteLength: 80,
        bodyDigest: message.id,
      })),
      skeletonComplete: true,
      skeletonStreamCoveredThrough: messages.length,
      indexRevisionRebuilding: false,
      spans: [span(3, owner.id), span(messages.length - 1, tail.id)],
    };
    const handle: ChatSessionStoreHandle = createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: HOST,
      epicId: EPIC_ID,
      chatId: BOT,
      userId: "saved-reader",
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
    handle.store.setState({
      transcriptWindow: window,
      connectionStatus: "open",
      snapshotLoaded: true,
      connectionEpoch: 0,
      transcriptBaselineEpoch: 0,
    });
    const registry = vi
      .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
      .mockReturnValue(handle);
    try {
      mount({ ...scene(null, [owner, tail]), transcriptWindow: window });
      await settle();
      const scroller = document.querySelector<HTMLElement>(
        "[data-testid='chat-messages-scroll']",
      );
      if (scroller === null) throw new Error("expected transcript scroller");
      expect(scroller.dataset.scrollMode).toBe("free-scrolling");
      expect(scroller.scrollTop).toBeGreaterThan(0);
      expect(scroller.scrollTop).toBeLessThan(500);
    } finally {
      registry.mockRestore();
      handle.dispose();
    }
  });
});
