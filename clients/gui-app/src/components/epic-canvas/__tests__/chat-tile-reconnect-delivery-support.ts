import { beforeEach, afterEach, beforeAll, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  FIRST_TEXT,
  SECOND_TEXT,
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

export function rowFor(text: string): HTMLElement {
  const row = screen.getByText(text).closest<HTMLElement>("[data-row-key]");
  if (!row) throw new Error("missing message row");
  return row;
}

export function expectTypedOrder() {
  // LegendList reuses absolutely positioned cells in a different DOM order.
  const top = (text: string) =>
    Number.parseFloat(rowFor(text).parentElement?.style.top ?? "");
  expect(top(FIRST_TEXT)).toBeLessThan(top(SECOND_TEXT));
}
