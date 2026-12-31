import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";
import {
  setupFailedRestorationAwaitsCustody,
  type SentChatMessageAction,
} from "@/stores/chats/chat-session-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A send that took the desktop's draft (`draftDeliveries` on its restore copy,
 * an empty list included) is settled by main: the rejection or reconcile hands
 * the draft back. `setup.failed` must not restore such a send on its own, or
 * the rejection that follows finds its copy and action id gone and strands the
 * lease main holds at the composer's slot.
 */
const IDENTITY = {
  epicId: "epic-custody",
  chatId: "chat-custody",
  hostId: "host-custody",
  snapshotHostId: "host-custody",
  userId: "owner-custody",
};
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};
const CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "build it" }] },
  ],
};
const BASE = {
  hasBinaryPayload: false as const,
  epicId: IDENTITY.epicId,
  chatId: IDENTITY.chatId,
};

let harnesses: LegacyChatSessionHarness[] = [];

afterEach(() => {
  for (const harness of harnesses) harness.handle.dispose();
  harnesses = [];
});

function open(): LegacyChatSessionHarness {
  const harness = createLegacyChatSessionHarness(IDENTITY);
  harnesses.push(harness);
  emitLegacySnapshot(harness.callbacks(), IDENTITY, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
  return harness;
}

function send(
  harness: LegacyChatSessionHarness,
  taken: boolean,
): SentChatMessageAction {
  const sent = harness.handle.store.getState().sendMessage({
    content: sendable(CONTENT),
    sender: { type: "user", userId: IDENTITY.userId },
    settings: SETTINGS,
    attachments: buildAttachmentsFromJSONContent(CONTENT),
    deliveryPolicy: "auto",
    restore: taken
      ? { content: CONTENT, browserAnnotations: [], draftDeliveries: [] }
      : { content: CONTENT, browserAnnotations: [] },
  });
  if (sent === null) throw new Error("expected a send");
  return sent;
}

function ack(
  callbacks: ChatStreamCallbacks,
  clientActionId: string,
  status: "accepted" | "rejected",
): void {
  callbacks.onActionAck({
    ...BASE,
    kind: "actionAck",
    clientActionId,
    action: "send",
    status,
    reason: status === "rejected" ? "Worktree creation failed" : null,
    code: status === "rejected" ? "WORKTREE_CREATE_FAILED" : null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

function accepted(callbacks: ChatStreamCallbacks, messageId: string): void {
  callbacks.onMessageAccepted({
    ...BASE,
    kind: "messageAccepted",
    message: {
      role: "user",
      messageId,
      sender: { type: "user", userId: IDENTITY.userId },
      message: { kind: "user", content: CONTENT, browserAnnotations: [] },
      timestamp: 2,
      sessionAnchor: null,
    },
  });
}

describe("takeSetupFailedRestoration with a draft take outstanding", () => {
  it("defers a pending send without touching its restore copy or its slot", () => {
    const harness = open();
    const sent = send(harness, true);
    const before = harness.handle.store.getState();

    expect(before.takeSetupFailedRestoration(sent.messageId)).toBeNull();

    const after = harness.handle.store.getState();
    expect(after.pendingUserMessages).toEqual(before.pendingUserMessages);
    expect(after.pendingActions[sent.clientActionId]).toEqual(
      before.pendingActions[sent.clientActionId],
    );
    expect(after.pendingActions[sent.clientActionId].restore).not.toBeNull();
  });

  it("defers an accepted ack alone: the frame arriving is not host confirmation", () => {
    const harness = open();
    const sent = send(harness, true);
    ack(harness.callbacks(), sent.clientActionId, "accepted");
    const state = harness.handle.store.getState();
    expect(state.acceptedActions[sent.clientActionId]?.restore).not.toBeNull();

    expect(state.takeSetupFailedRestoration(sent.messageId)).toBeNull();
    expect(
      harness.handle.store.getState().acceptedActions[sent.clientActionId]
        ?.restore,
    ).not.toBeNull();
  });

  it("restores when messageAccepted lands before the ack: the host confirmed the message", () => {
    const harness = open();
    const sent = send(harness, true);
    accepted(harness.callbacks(), sent.messageId);

    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(sent.messageId),
    ).toEqual(CONTENT);
    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(sent.messageId),
    ).toBeNull();
  });

  it("restores after the ack and messageAccepted both arrived", () => {
    const harness = open();
    const sent = send(harness, true);
    ack(harness.callbacks(), sent.clientActionId, "accepted");
    accepted(harness.callbacks(), sent.messageId);

    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(sent.messageId),
    ).toEqual(CONTENT);
  });

  it("leaves nothing to restore once the rejection settled the take", () => {
    const harness = open();
    const sent = send(harness, true);
    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(sent.messageId),
    ).toBeNull();

    ack(harness.callbacks(), sent.clientActionId, "rejected");

    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(sent.messageId),
    ).toBeNull();
    expect(harness.handle.store.getState().pendingActions).toEqual({});
  });
});

describe("takeSetupFailedRestoration for a send that took no draft", () => {
  it("restores at once, as before: a web or legacy send has no take to settle", () => {
    const harness = open();
    const sent = send(harness, false);
    expect(
      setupFailedRestorationAwaitsCustody(
        harness.handle.store.getState(),
        sent.messageId,
      ),
    ).toBe(false);

    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(sent.messageId),
    ).toEqual(CONTENT);
  });
});
