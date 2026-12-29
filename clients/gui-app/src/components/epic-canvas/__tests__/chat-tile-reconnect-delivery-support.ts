import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { holdLiveSend } from "@/hooks/chats/reconnect-send-order";
import {
  HOST_ID,
  SAVED_CREATOR_USER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  beforeEach,
  afterEach,
  beforeAll,
  expect,
  vi,
  onTestFinished,
} from "vitest";
import { screen } from "@testing-library/react";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  FIRST_TEXT,
  CHAT_ADDRESS,
  textOnlyDraftOf,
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

const identity = {
  ...CHAT_ADDRESS,
  hostId: HOST_ID,
  snapshotHostId: HOST_ID,
  userId: SAVED_CREATOR_USER_ID,
};

export function otherWindow(
  connection: "live" | "offline",
  predecessor: Promise<"release"> | null,
) {
  const locks = installFakeWebLocks();
  if (predecessor) holdLiveSend(identity, () => predecessor);
  const other = createLegacyChatSessionHarness(identity);
  onTestFinished(() => {
    other.handle.dispose();
    locks.releaseAll();
    locks.restore();
  });
  const open = () =>
    emitLegacySnapshot(other.callbacks(), identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
  open();
  const content = textOnlyDraftOf(FIRST_TEXT);
  other.handle.store.getState().sendMessage({
    content: sendable(content),
    settings: PICKED_SETTINGS,
    sender: { type: "user", userId: identity.userId },
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  if (connection === "offline")
    other.callbacks().onConnectionStatus("reconnecting", null, null, null);
  nextFakeWebLocksClient();
  return { other, open };
}
