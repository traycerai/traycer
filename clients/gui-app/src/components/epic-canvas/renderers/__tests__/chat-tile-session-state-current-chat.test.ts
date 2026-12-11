import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  chatMessageEditingForInlineEdit,
  type InlineEditState,
} from "../chat-tile-session-state";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const MESSAGE: ChatMessage = {
  id: "message-1",
  role: "user",
  content: "hello",
  segments: [],
  structuredContent: CONTENT,
  attachments: [],
  settings: null,
  createdAt: 0,
  completedAt: null,
  stopped: null,
  persistentMessageId: "persisted-message-1",
  senderLabel: null,
  assistantMeta: null,
  statusLabel: null,
  agentSenderInfo: null,
  agentMessage: null,
  runState: null,
  sessionAnchor: null,
  steerBadge: null,
};

const EDITING: InlineEditState = {
  sessionId: "session-1",
  targetMessageId: "persisted-message-1",
  originalMessage: MESSAGE,
  initialContent: CONTENT,
  currentContent: CONTENT,
  revision: 0,
  dirty: false,
  pendingClientActionId: null,
  pendingMessageId: null,
};

function editingFor(
  editing: InlineEditState | null,
  currentChatId: string,
  currentEpicId: string,
) {
  return chatMessageEditingForInlineEdit({
    editing,
    isActive: true,
    canModifyMessages: true,
    editSettings: SETTINGS,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: true,
    currentEpicId,
    currentChatId,
    clearedCount: 4,
    onSnapshot: vi.fn(),
    onSubmit: vi.fn(),
    onCancel: vi.fn(),
  });
}

describe("chatMessageEditingForInlineEdit current chat", () => {
  it("passes the chat being edited through", () => {
    expect(editingFor(EDITING, "chat-7", "epic-1")?.currentChatId).toBe(
      "chat-7",
    );
  });

  it("passes how many messages sending clears through", () => {
    expect(editingFor(EDITING, "chat-7", "epic-1")?.clearedCount).toBe(4);
  });

  it("passes the chat through alongside the task", () => {
    const editing = editingFor(EDITING, "thread-9", "epic-2");
    expect(editing?.currentChatId).toBe("thread-9");
    expect(editing?.currentEpicId).toBe("epic-2");
  });

  it("follows a different chat on the next call", () => {
    expect(editingFor(EDITING, "chat-a", "epic-1")?.currentChatId).toBe(
      "chat-a",
    );
    expect(editingFor(EDITING, "chat-b", "epic-1")?.currentChatId).toBe(
      "chat-b",
    );
  });

  it("returns null with no editing state", () => {
    expect(editingFor(null, "chat-7", "epic-1")).toBeNull();
  });
});
