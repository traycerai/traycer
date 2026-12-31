import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";
import type { SentChatMessageAction } from "@/stores/chats/chat-session-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { InitialChatHandoffScope } from "@/stores/epics/initial-chat-handoff-store";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A refused send comes back to the composer through the handoff driver. The
 * slot it writes is the draft target's, asked at each step: while the target
 * answers `null` the prompt stays in its recovery state and nothing is
 * acknowledged, and a restored prompt lands at the slot the composer shows.
 */
const IDENTITY = {
  epicId: "epic-handoff-target",
  chatId: "chat-handoff-target",
  hostId: "host-handoff-target",
  snapshotHostId: "host-handoff-target",
  userId: "owner-handoff-target",
};
const ADDRESS: ChatDraftAddress = {
  epicId: IDENTITY.epicId,
  chatId: IDENTITY.chatId,
};
const SCOPE: InitialChatHandoffScope = {
  hostId: IDENTITY.hostId,
  userId: IDENTITY.userId,
  epicId: IDENTITY.epicId,
};
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "refused prompt" }] },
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
  useComposerDraftStore.setState({ drafts: {} });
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
  useComposerDraftStore.setState({ drafts: {} });
});

function refusedSend(): {
  readonly harness: LegacyChatSessionHarness;
  readonly sent: SentChatMessageAction;
} {
  const harness = createLegacyChatSessionHarness(IDENTITY);
  harnesses.push(harness);
  emitLegacySnapshot(harness.callbacks(), IDENTITY, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
  const sent = harness.handle.store.getState().sendMessage({
    content: sendable(CONTENT),
    sender: { type: "user", userId: IDENTITY.userId },
    settings: SETTINGS,
    attachments: buildAttachmentsFromJSONContent(CONTENT),
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
  });
  if (sent === null) throw new Error("expected a send");
  harness.callbacks().onActionAck({
    hasBinaryPayload: false,
    epicId: IDENTITY.epicId,
    chatId: IDENTITY.chatId,
    kind: "actionAck",
    clientActionId: sent.clientActionId,
    action: "send",
    status: "rejected",
    reason: "Worktree creation failed",
    code: "WORKTREE_CREATE_FAILED",
    backgroundStopTaskIds: [],
    token: null,
  });
  return { harness, sent };
}

function mount(
  harness: LegacyChatSessionHarness,
  target: ChatRestoreDraftTarget,
) {
  const getDraftBlobBridgeSupported = (): boolean => false;
  const isQueueEditOpen = (): boolean => false;
  return renderHook(
    (props: { readonly target: ChatRestoreDraftTarget }) =>
      useInitialChatHandoffDriver({
        handle: harness.handle,
        nodeId: IDENTITY.chatId,
        draftTarget: props.target,
        scope: SCOPE,
        profileUserId: IDENTITY.userId,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen,
      }),
    { initialProps: { target } },
  );
}

function targetAt(address: ChatDraftAddress | null): ChatRestoreDraftTarget {
  return { resolve: () => address };
}

describe("initial-chat-handoff driver: a refused prompt follows the draft target", () => {
  it("keeps the prompt in its recovery state while the target is null, then restores and acknowledges once it resolves", () => {
    const { harness, sent } = refusedSend();
    const view = mount(harness, targetAt(null));

    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(CONTENT);
    expect(
      harness.handle.store.getState().failedSendRestoration?.clientActionId,
    ).toBe(sent.clientActionId);

    act(() => view.rerender({ target: targetAt(ADDRESS) }));

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(CONTENT);
    expect(harness.handle.store.getState().failedSendRestoration).toBeNull();
  });

  it("restores into the address the target resolves to, not the tile's own chat address", () => {
    const { harness } = refusedSend();
    const elsewhere: ChatDraftAddress = {
      ...ADDRESS,
      chatId: "another-chat",
    };

    mount(harness, targetAt(elsewhere));

    expect(readComposerDraftSnapshot(elsewhere).content).toEqual(CONTENT);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(CONTENT);
  });
});
