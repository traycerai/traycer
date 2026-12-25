import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/schemas";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import { useChatSetupFailureRestoreDriver } from "@/hooks/chats/use-chat-setup-failure-restore-driver";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import type { SentChatMessageAction } from "@/stores/chats/chat-session-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * The setup driver puts a send back in the composer when worktree setup fails
 * before its first message ran. It asks the tile's draft target before it
 * marks the failure handled, and leaves a send whose desktop draft take is not
 * settled to the rejection that settles it.
 */
const IDENTITY = {
  epicId: "epic-setup-driver",
  chatId: "chat-setup-driver",
  hostId: "host-setup-driver",
  snapshotHostId: "host-setup-driver",
  userId: "owner-setup-driver",
};
const ADDRESS: ChatDraftAddress = {
  epicId: IDENTITY.epicId,
  chatId: IDENTITY.chatId,
};
const BASE = {
  hasBinaryPayload: false as const,
  epicId: IDENTITY.epicId,
  chatId: IDENTITY.chatId,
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
    { type: "paragraph", content: [{ type: "text", text: "ship the fix" }] },
  ],
};

let harnesses: LegacyChatSessionHarness[] = [];

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  for (const harness of harnesses) harness.handle.dispose();
  harnesses = [];
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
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

function setupFailed(
  harness: LegacyChatSessionHarness,
  messageId: string,
): void {
  const event: ChatEvent = {
    eventId: `setup-failed-${messageId}`,
    type: "setup.failed",
    timestamp: 5,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "error",
    metadata: { workspacePath: "/repo", setupExitCode: 2 },
  };
  act(() => {
    harness
      .callbacks()
      .onEventAppended({ ...BASE, kind: "eventAppended", event });
  });
}

function mount(
  harness: LegacyChatSessionHarness,
  target: ChatRestoreDraftTarget,
) {
  return renderHook(
    (props: { readonly target: ChatRestoreDraftTarget }) =>
      useChatSetupFailureRestoreDriver({
        handle: harness.handle,
        draftTarget: props.target,
      }),
    { initialProps: { target } },
  );
}

function targetAt(address: ChatDraftAddress | null): ChatRestoreDraftTarget {
  return { resolve: () => address };
}

describe("useChatSetupFailureRestoreDriver: waits for a composer that takes the restore", () => {
  it("takes nothing and marks nothing handled while the target is null, then restores once when it resolves", () => {
    const harness = open();
    const sent = send(harness, false);
    setupFailed(harness, sent.messageId);
    const view = mount(harness, targetAt(null));

    expect(harness.handle.store.getState().pendingUserMessages).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(CONTENT);

    view.rerender({ target: targetAt(ADDRESS) });

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(CONTENT);
    expect(harness.handle.store.getState().pendingUserMessages).toEqual([]);

    // A further ask restores nothing a second time.
    useComposerDraftStore
      .getState()
      .replaceDraft(
        ADDRESS,
        { type: "doc", content: [{ type: "paragraph" }] },
        null,
      );
    view.rerender({ target: targetAt(ADDRESS) });
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(CONTENT);
  });

  it("merges the restored prompt first over input typed while the send was held", () => {
    const harness = open();
    const sent = send(harness, false);
    setupFailed(harness, sent.messageId);
    const view = mount(harness, targetAt(null));
    const typed: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "typed meanwhile" }],
        },
      ],
    };
    useComposerDraftStore.getState().replaceDraft(ADDRESS, typed, null);

    view.rerender({ target: targetAt(ADDRESS) });

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
      appendBlocks(CONTENT, typed.content ?? []),
    );
  });

  it("restores into the address the target resolves to, not the plain chat address", () => {
    const harness = open();
    const sent = send(harness, false);
    const elsewhere: ChatDraftAddress = {
      ...ADDRESS,
      chatId: "another-chat",
    };
    setupFailed(harness, sent.messageId);

    mount(harness, targetAt(elsewhere));

    expect(readComposerDraftSnapshot(elsewhere).content).toEqual(CONTENT);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(CONTENT);
  });
});

describe("useChatSetupFailureRestoreDriver: a send whose draft take is unsettled", () => {
  it("leaves the failure unhandled, so it restores once the host confirms the message", () => {
    const harness = open();
    const sent = send(harness, true);
    setupFailed(harness, sent.messageId);
    mount(harness, plainRestoreTarget(IDENTITY.epicId, IDENTITY.chatId));

    // Deferred to the rejection that settles the take: nothing written.
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(CONTENT);
    expect(harness.handle.store.getState().pendingUserMessages).toHaveLength(1);

    // The host confirmed the message instead: nothing is left for the take to
    // settle, and the driver asks again without a new setup.failed.
    act(() => {
      harness.callbacks().onMessageAccepted({
        ...BASE,
        kind: "messageAccepted",
        message: {
          role: "user",
          messageId: sent.messageId,
          sender: { type: "user", userId: IDENTITY.userId },
          message: { kind: "user", content: CONTENT, browserAnnotations: [] },
          timestamp: 2,
          sessionAnchor: null,
        },
      });
    });

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(CONTENT);
  });
});
