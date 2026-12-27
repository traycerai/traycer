import { beforeEach, afterEach, beforeAll, vi } from "vitest";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  settleEvictedSendHostTier,
  resetEvictedSendFixture,
  teardownEvictedSendFixture,
} from "./chat-tile-evicted-send-support";
type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;
export function asSnapshotMessage(frame: SendFrame) {
  return {
    role: "user" as const,
    messageId: frame.messageId,
    sender: frame.sender,
    message: {
      kind: "user" as const,
      content: frame.content,
      browserAnnotations: frame.browserAnnotations,
    },
    timestamp: 4,
    sessionAnchor: null,
  };
}

export function installDeliveryFixture() {
  beforeAll(settleEvictedSendHostTier);

  beforeEach(resetEvictedSendFixture);

  beforeEach(() => {
    useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  });

  afterEach(() => {
    vi.useRealTimers();
    teardownEvictedSendFixture();
    useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  });
}
