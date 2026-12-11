import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  useChatMessageActions,
  type ChatMessageActionsInput,
} from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatTileUiAction } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { fakeChatActions } from "./use-chat-message-actions-fixtures";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

const PROFILE = { userId: "me", userName: "Me", email: "me@example.com" };

function sentBy(userId: string, messageId: string, at: number): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: at,
    sessionAnchor: null,
  };
}

function rowFor(messageId: string): ChatMessageModel {
  return {
    id: `row-${messageId}`,
    role: "user",
    content: "hi",
    segments: [],
    structuredContent: CONTENT,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: messageId,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

function wrapper({ children }: { children: ReactNode }): ReactNode {
  return <TabHostProvider hostId="host-1">{children}</TabHostProvider>;
}

/** A chat where a teammate wrote `theirs`, between two of the viewer's own. */
const TRANSCRIPT: ReadonlyArray<OpenMessage> = [
  sentBy("me", "mine-before", 1),
  sentBy("teammate", "theirs", 2),
  sentBy("me", "mine-after", 3),
];

function inputWith(
  overrides: Partial<ChatMessageActionsInput>,
): ChatMessageActionsInput {
  return {
    dispatchUi: () => undefined,
    activeInlineEdit: null,
    canModifyMessages: true,
    canAct: true,
    messageDelivery: null,
    setupCardShown: false,
    workingRowShown: false,
    interviewDeliveryRetryProtocolSupported: false,
    currentComposerSettings: SETTINGS,
    editSettings: SETTINGS,
    slashCatalog: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    isActive: true,
    currentEpicId: "epic-1",
    node: { id: "chat-1", instanceId: "tile-1", name: "Chat" },
    chatTitle: null,
    chatParentId: null,
    messages: TRANSCRIPT,
    events: [],
    transcriptWindow: null,
    profile: PROFILE,
    chatActions: fakeChatActions(() => null),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget: () => undefined,
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    getDraftBlobBridgeSupported: () => false,
    ...overrides,
  };
}

function onEditOf(
  input: ChatMessageActionsInput,
  messageId: string,
): (() => void) | null | "no actions" {
  const { result } = renderHook(() => useChatMessageActions(input), {
    wrapper,
  });
  const actions = result.current.messageActionsFor(rowFor(messageId));
  if (actions === null || actions.type !== "user") return "no actions";
  return actions.onEdit;
}

describe("which messages offer Edit, as the chat's message actions give them", () => {
  it("gives the viewer's message after a teammate's an Edit that opens the edit", () => {
    const dispatchUi = vi.fn<(action: ChatTileUiAction) => void>();
    const onEdit = onEditOf(inputWith({ dispatchUi }), "mine-after");
    if (onEdit === null || onEdit === "no actions") {
      throw new Error("Expected an Edit");
    }
    onEdit();
    expect(dispatchUi).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "beginInlineEdit",
        targetMessageId: "mine-after",
      }),
    );
  });

  it("gives the viewer's message above a teammate's no Edit", () => {
    expect(onEditOf(inputWith({}), "mine-before")).toBeNull();
  });

  it("gives a teammate's own message no Edit", () => {
    expect(onEditOf(inputWith({}), "theirs")).toBeNull();
  });

  it("gives no Edit while messages cannot be changed", () => {
    expect(
      onEditOf(inputWith({ canModifyMessages: false }), "mine-after"),
    ).toBe("no actions");
  });
});
