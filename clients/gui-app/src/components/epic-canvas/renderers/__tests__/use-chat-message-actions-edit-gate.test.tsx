import { useReducer, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  useChatMessageActions,
  type ChatMessageActionsInput,
} from "@/components/epic-canvas/renderers/use-chat-message-actions";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
  type ChatTileUiAction,
  type InlineEditState,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { COURIER_REPLY_TO_ATTR } from "@traycer/protocol/host/courier/reply-quote";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { windowWithAGap } from "@/lib/chat/__tests__/transcript-window-fixtures";
import {
  clearCourierReply,
  readCourierReply,
  setCourierReply,
} from "@/stores/courier/courier-reply-store";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type {
  AcceptedChatAction,
  PendingChatAction,
} from "@/stores/chats/chat-session-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { fakeChatActions } from "./use-chat-message-actions-fixtures";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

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
    sendWaits: false,
    sendWaitsRefusal: () => null,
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
    forkParent: { kind: "known", parentId: null },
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
    supplyFiles: supplyWithNoComputer,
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
});

function onDeleteRequestOf(
  input: ChatMessageActionsInput,
  messageId: string,
): (() => void) | null | "no actions" {
  const { result } = renderHook(() => useChatMessageActions(input), {
    wrapper,
  });
  const actions = result.current.messageActionsFor(rowFor(messageId));
  if (actions === null || actions.type !== "user") return "no actions";
  return actions.onDeleteRequest;
}

describe("which messages offer Delete from here, as the chat's message actions give them", () => {
  it("gives the viewer's message after a teammate's a Delete that asks to confirm", () => {
    const dispatchUi = vi.fn<(action: ChatTileUiAction) => void>();
    const onDeleteRequest = onDeleteRequestOf(
      inputWith({ dispatchUi }),
      "mine-after",
    );
    if (onDeleteRequest === null || onDeleteRequest === "no actions") {
      throw new Error("Expected a Delete");
    }
    onDeleteRequest();
    expect(dispatchUi).toHaveBeenCalledWith({
      type: "setConfirmingDeleteMessageId",
      confirmingDeleteMessageId: "mine-after",
    });
  });

  it("gives the viewer's message above a teammate's no Delete", () => {
    expect(onDeleteRequestOf(inputWith({}), "mine-before")).toBeNull();
  });

  it("gives a teammate's own message no Delete", () => {
    expect(onDeleteRequestOf(inputWith({}), "theirs")).toBeNull();
  });
});

describe("a message with a row below it that names no sender", () => {
  it("still offers Edit and Delete", () => {
    const input = inputWith({
      messages: [sentBy("me", "mine", 1), sentBy("", "unnamed", 2)],
    });
    expect(onEditOf(input, "mine")).toBeInstanceOf(Function);
    expect(onDeleteRequestOf(input, "mine")).toBeInstanceOf(Function);
  });
});

describe("a message with a teammate's reaction below it", () => {
  it("still offers Edit and Delete", () => {
    const reaction = sentBy("teammate", "reaction", 2);
    if (reaction.role !== "user" || reaction.message.kind !== "user") {
      throw new Error("expected a typed person row");
    }
    const input = inputWith({
      messages: [
        sentBy("me", "mine", 1),
        {
          ...reaction,
          message: {
            ...reaction.message,
            content: personReactionContent({
              onMessageId: "answer",
              onBlockId: "block-1",
              emoji: "👍",
            }),
          },
        },
      ],
    });
    expect(onEditOf(input, "mine")).toBeInstanceOf(Function);
    expect(onDeleteRequestOf(input, "mine")).toBeInstanceOf(Function);
  });
});

describe("a Delete armed on a message that loses its gate", () => {
  const MINE: ReadonlyArray<OpenMessage> = [sentBy("me", "mine", 1)];
  const WITH_TEAMMATE: ReadonlyArray<OpenMessage> = [
    ...MINE,
    sentBy("teammate", "theirs", 2),
  ];

  function arm(canModifyMessages: boolean) {
    const dispatchUi = vi.fn<(action: ChatTileUiAction) => void>();
    const deleteMessageSuffix = vi.fn<ChatActions["deleteMessageSuffix"]>(
      () => null,
    );
    const inputFor = (
      messages: ReadonlyArray<OpenMessage>,
    ): ChatMessageActionsInput =>
      inputWith({
        messages,
        dispatchUi,
        canModifyMessages,
        confirmingDeleteMessageId: "mine",
        chatActions: {
          ...fakeChatActions(() => null),
          deleteMessageSuffix,
        },
      });
    const { result, rerender } = renderHook(
      (props: { readonly input: ChatMessageActionsInput }) =>
        useChatMessageActions(props.input),
      { wrapper, initialProps: { input: inputFor(MINE) } },
    );
    rerender({ input: inputFor(WITH_TEAMMATE) });
    return { dispatchUi, deleteMessageSuffix, result };
  }

  const DISARM = {
    type: "setConfirmingDeleteMessageId",
    confirmingDeleteMessageId: null,
  } as const;

  it("is disarmed, and a confirm that outlived the gate deletes nothing", () => {
    const { dispatchUi, deleteMessageSuffix, result } = arm(true);

    expect(dispatchUi).toHaveBeenCalledWith(DISARM);
    const actions = result.current.messageActionsFor(rowFor("mine"));
    if (actions === null || actions.type !== "user") {
      throw new Error("Expected user actions");
    }
    actions.onDeleteConfirm();
    expect(deleteMessageSuffix).not.toHaveBeenCalled();
  });

  it("stays armed while nothing in the chat can be changed", () => {
    const { dispatchUi } = arm(false);

    expect(dispatchUi).not.toHaveBeenCalledWith(DISARM);
  });
});

function editOf(messageId: string): InlineEditState {
  return {
    sessionId: "edit-session-1",
    targetMessageId: messageId,
    originalMessage: rowFor(messageId),
    initialContent: CONTENT,
    currentContent: CONTENT,
    revision: 0,
    dirty: true,
    pendingClientActionId: null,
    pendingMessageId: null,
  };
}

/** The open edit's actions for `messageId`, from the real hook. */
function openEdit(input: ChatMessageActionsInput, messageId: string) {
  const { result } = renderHook(() => useChatMessageActions(input), {
    wrapper,
  });
  const actions = result.current.messageActionsFor(rowFor(messageId));
  if (actions === null || actions.type !== "user" || actions.editing === null) {
    throw new Error("Expected the open edit");
  }
  return { editing: actions.editing, result };
}

describe("an open edit while the chat's agent is being installed", () => {
  function pressSave(sendWaits: boolean) {
    const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
    const input = inputWith({
      sendWaits,
      // Unchanged, so it does not lock the other messages' actions.
      activeInlineEdit: { ...editOf("mine-after"), dirty: false },
      chatActions: fakeChatActions(editUserMessage),
      messages: [sentBy("me", "mine", 1), sentBy("me", "mine-after", 2)],
    });
    const { editing, result } = openEdit(input, "mine-after");
    act(() => {
      editing.onSubmit();
    });
    return { editing, editUserMessage, result };
  }

  it("holds Save and sends nothing, while Delete and another message's Edit stay", () => {
    const { editing, editUserMessage, result } = pressSave(true);

    expect(editing.canSubmit).toBe(false);
    expect(editUserMessage).not.toHaveBeenCalled();
    const open = result.current.messageActionsFor(rowFor("mine-after"));
    const other = result.current.messageActionsFor(rowFor("mine"));
    if (open?.type !== "user" || other?.type !== "user") {
      throw new Error("Expected user actions");
    }
    expect(open.onDeleteRequest).toBeInstanceOf(Function);
    expect(other.onEdit).toBeInstanceOf(Function);
  });

  it("sends the edit once it is installed", () => {
    const { editing, editUserMessage } = pressSave(false);

    expect(editing.canSubmit).toBe(true);
    expect(editUserMessage).toHaveBeenCalledTimes(1);
  });

  /**
   * An edit whose Save has asked the revert question while the agent was
   * ready, over the tile's own UI state.
   */
  function askRevertQuestion() {
    const { window, messages } = windowWithAGap();
    const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
    const input = inputWith({
      messages,
      transcriptWindow: window,
      chatActions: fakeChatActions(editUserMessage),
    });
    const { result, rerender } = renderHook(
      (props: { readonly agentInstalling: boolean }) => {
        const [ui, dispatchUi] = useReducer(chatTileUiReducer, {
          ...createInitialChatTileUiState(),
          inlineEdit: editOf("m-1"),
        });
        return useChatMessageActions({
          ...input,
          sendWaits: props.agentInstalling,
          sendWaitsRefusal: () =>
            props.agentInstalling ? "Preparing Codex… 40%" : null,
          dispatchUi,
          activeInlineEdit: ui.inlineEdit,
          revertOnEditOpen: ui.revertOnEditOpen,
          revertOnEditRevertArtifacts: ui.revertOnEditRevertArtifacts,
        });
      },
      { wrapper, initialProps: { agentInstalling: false } },
    );
    const actions = result.current.messageActionsFor(rowFor("m-1"));
    if (actions?.type !== "user" || actions.editing === null) {
      throw new Error("Expected the open edit");
    }
    const { onSubmit } = actions.editing;
    act(() => {
      onSubmit();
    });
    expect(result.current.revertOnEdit.open).toBe(true);
    expect(editUserMessage).not.toHaveBeenCalled();
    return { editUserMessage, result, rerender };
  }

  interface RevertAnswers {
    readonly onRevert: (revertArtifacts: boolean) => void;
    readonly onDontRevert: () => void;
  }

  it.each([
    ["Revert", (question: RevertAnswers) => question.onRevert(true)],
    ["Don't revert", (question: RevertAnswers) => question.onDontRevert()],
  ] as const)(
    "says why and keeps the edit when %s answers a question asked before the install began",
    (_name, answer) => {
      const { editUserMessage, result, rerender } = askRevertQuestion();
      rerender({ agentInstalling: true });
      const toastsBefore = toast.getToasts().length;

      act(() => {
        answer(result.current.revertOnEdit);
      });

      expect(editUserMessage).not.toHaveBeenCalled();
      expect(toast.getToasts().slice(toastsBefore)).toEqual([
        expect.objectContaining({ title: "Preparing Codex… 40%" }),
      ]);
      expect(result.current.revertOnEdit.open).toBe(false);
      const actions = result.current.messageActionsFor(rowFor("m-1"));
      if (actions?.type !== "user") throw new Error("Expected user actions");
      expect(actions.editing).not.toBeNull();
    },
  );

  it("sends the edit once when the revert question is answered with no install", () => {
    const { editUserMessage, result } = askRevertQuestion();

    act(() => {
      result.current.revertOnEdit.onDontRevert();
    });

    expect(editUserMessage).toHaveBeenCalledTimes(1);
  });
});

describe("a message whose rows below are not all loaded", () => {
  it("still offers Edit, and sending its edit asks the revert question instead of sending", () => {
    const { window, messages } = windowWithAGap();
    const dispatchUi = vi.fn<(action: ChatTileUiAction) => void>();
    const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
    const input = inputWith({
      messages,
      transcriptWindow: window,
      dispatchUi,
      chatActions: fakeChatActions(editUserMessage),
    });
    expect(onEditOf(input, "m-1")).toBeInstanceOf(Function);

    const { editing } = openEdit(
      { ...input, activeInlineEdit: editOf("m-1") },
      "m-1",
    );
    editing.onSubmit();

    expect(dispatchUi).toHaveBeenCalledWith({
      type: "setRevertOnEditOpen",
      open: true,
    });
    expect(editUserMessage).not.toHaveBeenCalled();
  });
});

describe("whether an open edit says it clears later messages", () => {
  it("does for an earlier message and not for the last", () => {
    const input = inputWith({});
    expect(
      openEdit(
        { ...input, activeInlineEdit: editOf("mine-before") },
        "mine-before",
      ).editing.clearsLaterMessages,
    ).toBe(true);
    expect(
      openEdit(
        { ...input, activeInlineEdit: editOf("mine-after") },
        "mine-after",
      ).editing.clearsLaterMessages,
    ).toBe(false);
  });
});

/** An edit the host has not answered yet. */
function pendingEdit(clientActionId: string): PendingChatAction {
  return {
    clientActionId,
    action: "editUserMessage",
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId: "sent-1",
    restore: null,
    sentContentHashes: null,
    sender: null,
    settings: null,
    accountContext: null,
    sentFromHostId: null,
    deliveryPolicy: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    messageConfirmedByHost: false,
    hashOnlyRetry: false,
    wireContent: null,
    createdAt: 1,
    connectionEpoch: 0,
  };
}

/** An edit the host has taken. */
function acceptedEdit(clientActionId: string): AcceptedChatAction {
  return {
    clientActionId,
    action: "editUserMessage",
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId: "sent-1",
    acceptedAt: 2,
    restore: null,
    sender: null,
    settings: null,
    accountContext: null,
    deliveryPolicy: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    connectionEpoch: 0,
    // Neither the pending edit nor the transcript has shown the host the
    // replacement message yet.
    confirmedByHost: false,
  };
}

describe("a reply the message box holds when an edit is sent", () => {
  const REPLY_KEY = { hostId: "host-1", chatId: "chat-1" };
  const ACTION_ID = "action-1";
  const MESSAGES: ReadonlyArray<OpenMessage> = [
    sentBy("me", "first", 1),
    sentBy("me", "second", 2),
    sentBy("me", "third", 3),
  ];

  afterEach(() => {
    clearCourierReply(REPLY_KEY);
  });

  function quoting(messageId: string): void {
    setCourierReply(REPLY_KEY, {
      author: "You",
      text: "quoted",
      quoted: { kind: "message", messageId },
    });
  }

  /** The edit of `second` sent, the host not yet answered. */
  function sendEditOfSecond() {
    const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => ({
      clientActionId: ACTION_ID,
      messageId: "sent-1",
    }));
    const inputFor = (
      answer: Pick<
        ChatMessageActionsInput,
        "pendingActions" | "acceptedActions"
      >,
    ): ChatMessageActionsInput =>
      inputWith({
        messages: MESSAGES,
        activeInlineEdit: editOf("second"),
        chatActions: fakeChatActions(editUserMessage),
        ...answer,
      });
    const { result, rerender } = renderHook(
      (props: { readonly input: ChatMessageActionsInput }) =>
        useChatMessageActions(props.input),
      {
        wrapper,
        initialProps: {
          input: inputFor({ pendingActions: {}, acceptedActions: {} }),
        },
      },
    );
    act(() => {
      result.current.revertOnEdit.onDontRevert();
    });
    expect(editUserMessage).toHaveBeenCalledTimes(1);
    const sent = editUserMessage.mock.results.at(0);
    if (sent?.type !== "return" || sent.value === null) {
      throw new Error("the edit was not sent");
    }
    const { clientActionId } = sent.value;
    rerender({
      input: inputFor({
        pendingActions: { [clientActionId]: pendingEdit(clientActionId) },
        acceptedActions: {},
      }),
    });
    return {
      hostTakes: () =>
        rerender({
          input: inputFor({
            pendingActions: {},
            acceptedActions: {
              [clientActionId]: acceptedEdit(clientActionId),
            },
          }),
        }),
      hostRefuses: () =>
        rerender({
          input: inputFor({ pendingActions: {}, acceptedActions: {} }),
        }),
    };
  }

  it("is still there while the edit is pending, and gone once the host takes an edit that clears the message it quotes", () => {
    quoting("third");
    const edit = sendEditOfSecond();
    expect(readCourierReply(REPLY_KEY)?.quoted).toEqual({
      kind: "message",
      messageId: "third",
    });

    edit.hostTakes();

    expect(readCourierReply(REPLY_KEY)).toBeNull();
  });

  it("stays when the host refuses the edit", () => {
    quoting("third");
    const edit = sendEditOfSecond();

    edit.hostRefuses();

    expect(readCourierReply(REPLY_KEY)?.quoted).toEqual({
      kind: "message",
      messageId: "third",
    });
  });

  it("stays when the box holds a different quote by the time the host takes the edit", () => {
    quoting("third");
    const edit = sendEditOfSecond();
    quoting("second");

    edit.hostTakes();

    expect(readCourierReply(REPLY_KEY)?.quoted).toEqual({
      kind: "message",
      messageId: "second",
    });
  });

  it("stays when it quotes a message before the edited one", () => {
    quoting("first");
    const edit = sendEditOfSecond();

    edit.hostTakes();

    expect(readCourierReply(REPLY_KEY)?.quoted).toEqual({
      kind: "message",
      messageId: "first",
    });
  });
});

describe("an edit of a reply, as it is sent", () => {
  const QUOTED = { kind: "message", messageId: "theirs" } as const;
  const WRITTEN: JsonContent["content"] = [
    { type: "paragraph", content: [{ type: "text", text: "Agreed" }] },
  ];

  function replyContent(quote: JsonContent): JsonContent {
    return { type: "doc", content: [quote, ...(WRITTEN ?? [])] };
  }

  /** What the composer's editor gives back: the quote without its id. */
  function withoutQuotedId(content: JsonContent): JsonContent {
    const [quote, ...rest] = content.content ?? [];
    return { ...content, content: [{ ...quote, attrs: {} }, ...rest] };
  }

  function sentContentOfEdit(
    original: JsonContent,
    edited: JsonContent,
  ): JsonContent {
    const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
    const row: ChatMessageModel = {
      ...rowFor("mine-after"),
      structuredContent: original,
    };
    const input = inputWith({
      chatActions: fakeChatActions(editUserMessage),
      activeInlineEdit: {
        ...editOf("mine-after"),
        originalMessage: row,
        initialContent: original,
        currentContent: edited,
      },
    });
    const { result } = renderHook(() => useChatMessageActions(input), {
      wrapper,
    });
    const actions = result.current.messageActionsFor(row);
    if (
      actions === null ||
      actions.type !== "user" ||
      actions.editing === null
    ) {
      throw new Error("Expected the open edit");
    }
    actions.editing.onSubmit();
    expect(editUserMessage).toHaveBeenCalledTimes(1);
    return editUserMessage.mock.calls[0][0].content;
  }

  it("sends the quote of an unchanged reply leading to the message it answers again", () => {
    const original = replyContent(
      courierReplyQuoteNode({
        author: "Dana",
        text: "Ship it",
        quoted: QUOTED,
      }),
    );

    const sent = sentContentOfEdit(original, withoutQuotedId(original));

    expect(sent.content?.[0].attrs?.[COURIER_REPLY_TO_ATTR]).toEqual(QUOTED);
  });

  it("sends a quote whose line gained a mention as edited, mention and all", () => {
    const original = replyContent(
      courierReplyQuoteNode({
        author: "Dana",
        text: "Ship it",
        quoted: QUOTED,
      }),
    );
    const [quote, ...rest] = withoutQuotedId(original).content ?? [];
    const lines = quote.content ?? [];
    const last = lines[lines.length - 1];
    const mention: JsonContent = {
      type: "mention",
      attrs: { id: "src/foo.ts", label: "foo.ts" },
    };
    const edited: JsonContent = {
      ...original,
      content: [
        {
          ...quote,
          content: [
            ...lines.slice(0, -1),
            { ...last, content: [...(last.content ?? []), mention] },
          ],
        },
        ...rest,
      ],
    };

    const sent = sentContentOfEdit(original, edited);

    expect(sent.content?.[0].attrs?.[COURIER_REPLY_TO_ATTR]).toBeUndefined();
    expect(JSON.stringify(sent)).toContain('"mention"');
  });

  it("sends a quote the edit changed as edited", () => {
    const original = replyContent(
      courierReplyQuoteNode({
        author: "Dana",
        text: "Ship it",
        quoted: QUOTED,
      }),
    );
    const changed = replyContent(
      courierReplyQuoteNode({
        author: "Dana",
        text: "Ship it now",
        quoted: QUOTED,
      }),
    );

    const sent = sentContentOfEdit(original, withoutQuotedId(changed));

    expect(sent.content?.[0].attrs?.[COURIER_REPLY_TO_ATTR]).toBeUndefined();
  });
});
