import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isValidElement,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { render, within } from "@testing-library/react";
import type { ExternalToast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatActiveTurn,
  ChatQueueState,
  ChatRunSettings,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  RESTORE_REASON_PATH_MOVED,
  type RestoreResultEntry,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import type { TokenUsage } from "@traycer/protocol/persistence/epic/foundation";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  ChatMessage,
  InterviewSegment,
} from "@/stores/composer/chat-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

const toastSuccess = vi.hoisted(() =>
  vi.fn<(message: ReactNode, options: ExternalToast | undefined) => string>(
    () => "success-toast",
  ),
);
const toastWarning = vi.hoisted(() =>
  vi.fn<(message: ReactNode, options: ExternalToast | undefined) => string>(
    () => "warning-toast",
  ),
);
const toastDismiss = vi.hoisted(() => vi.fn<(id: string) => void>());
const toastInfo = vi.hoisted(() =>
  vi.fn<(message: ReactNode, options: ExternalToast | undefined) => string>(
    () => "info-toast",
  ),
);

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccess,
    warning: toastWarning,
    info: toastInfo,
    dismiss: toastDismiss,
  },
}));

import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import {
  canModifyChatMessages,
  chatActivityIndicator,
  refusingPersonWrites,
  chatMessageEditingForInlineEdit,
  chatTileUiReducer,
  createInitialChatTileUiState,
  normalizeInlineEditForSession,
  type ChatTileUiState,
  findPendingInterview,
  findUnanswerableInterviews,
  editablePersistentMessageId,
  resolvedTurnStatus,
  selectContextUsage,
  selectProviderUsage,
  shouldGenerateChatTitleForSubmittedMessage,
  showRestoreResultToast,
  showEditRevertDetails,
  type InlineEditState,
} from "../chat-tile-session-state";
import type {
  AcceptedChatAction,
  ChatSessionState,
  PendingChatAction,
  PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

beforeEach(() => {
  toastSuccess.mockClear();
  toastWarning.mockClear();
  toastInfo.mockClear();
  toastDismiss.mockClear();
  useDesktopDialogStore.setState({
    activeDialog: null,
    reportIssueAvailable: false,
    reportIssueContext: null,
    reportIssueDraftId: 0,
  });
});

afterEach(() => {
  useDesktopDialogStore.setState({
    activeDialog: null,
    reportIssueAvailable: false,
    reportIssueContext: null,
    reportIssueDraftId: 0,
  });
});

const CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "hello" }],
    },
  ],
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

function inlineEditState(dirty: boolean): InlineEditState {
  return {
    sessionId: "session-1",
    targetMessageId: "persisted-message-1",
    originalMessage: MESSAGE,
    initialContent: CONTENT,
    currentContent: CONTENT,
    revision: 0,
    dirty,
    comments: null,
    pendingClientActionId: null,
    pendingMessageId: null,
  };
}

function renderInlineEdit(dirty: boolean) {
  const editing = chatMessageEditingForInlineEdit({
    editing: inlineEditState(dirty),
    isActive: true,
    canModifyMessages: true,
    editSettings: SETTINGS,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: true,
    currentEpicId: "epic-1",
    currentChatId: "chat-1",
    clearsLaterMessages: false,
    editCommentsSupported: null,
    onKeepComments: vi.fn(),
    onSnapshot: vi.fn(),
    onSubmit: vi.fn(),
    onCancel: vi.fn(),
  });

  if (editing === null) {
    throw new Error("Expected inline edit view model");
  }
  return editing;
}

describe("editablePersistentMessageId", () => {
  it("refuses external rows while keeping an ordinary persistent user row editable", () => {
    expect(editablePersistentMessageId(MESSAGE)).toBe("persisted-message-1");

    const externalMessage: ChatMessage = {
      ...MESSAGE,
      externalMessage: {
        sender: { displayName: "Ada", provider: "slack" },
        replyable: true,
        late: false,
      },
    };
    expect(externalMessage.persistentMessageId).toBe("persisted-message-1");
    expect(editablePersistentMessageId(externalMessage)).toBeNull();
  });
});

describe("refusingPersonWrites", () => {
  /** Every action answers its own name, so a call through is visible. */
  function namedActions(): ChatActions {
    const sent = { clientActionId: "sent", messageId: "m" };
    return {
      sendMessage: () => sent,
      deleteMessageSuffix: () => "deleteMessageSuffix",
      editUserMessage: () => sent,
      revertFileChanges: () => "revertFileChanges",
      stopTurn: () => "stopTurn",
      stopBackgroundItem: () => "stopBackgroundItem",
      stopAllBackgroundItems: () => "stopAllBackgroundItems",
      stopBackgroundSession: () => "stopBackgroundSession",
      pauseQueue: () => "pauseQueue",
      resumeQueue: () => "resumeQueue",
      queueEdit: () => "queueEdit",
      queueSettingsUpdate: () => "queueSettingsUpdate",
      submitQueueEdit: () => "submitQueueEdit",
      checkSendDelivery: () => undefined,
      restampQueuedItemSettings: () => undefined,
      updateActivePermissionMode: () => "updateActivePermissionMode",
      updateActiveProfile: () => "updateActiveProfile",
      queueCancel: () => "queueCancel",
      queueReorder: () => "queueReorder",
      queueSteerNow: () => "queueSteerNow",
      queueAbortSteer: () => "queueAbortSteer",
      approvalDecision: () => "approvalDecision",
      fileEditApprovalDecision: () => "fileEditApprovalDecision",
      restoreCheckpoint: () => "restoreCheckpoint",
      interviewAnswer: () => "interviewAnswer",
      interviewSkip: () => "interviewSkip",
      interviewDeliveryRetry: () => "interviewDeliveryRetry",
      ackFailedSendRestoration: () => undefined,
      ackAcceptedAction: () => undefined,
      takeSetupFailedRestoration: () => null,
      messageDeliveryRestored: () => null,
    };
  }

  function personWrites(actions: ChatActions): unknown[] {
    const content: JsonContent = { type: "doc", content: [] };
    const restore = { content, browserAnnotations: [] };
    return [
      actions.sendMessage({
        content: sendable(content),
        sender: { type: "user", userId: "u" },
        settings: SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore,
      }),
      actions.editUserMessage({
        targetMessageId: "m",
        content: sendable(content),
        sender: { type: "user", userId: "u" },
        settings: SETTINGS,
        keptAnnotationIds: undefined,
        commentsMustStay: false,
        revertFileChanges: false,
        revertArtifacts: false,
      }),
      actions.deleteMessageSuffix("m"),
      actions.queueEdit("q", content),
      actions.submitQueueEdit({
        queueItemId: "q",
        editSessionId: "e",
        content: sendable(content),
        restore,
        settings: SETTINGS,
        intent: "save",
        steerRestartConfirmed: false,
        steerInitiatorId: "tile",
      }),
      actions.queueSteerNow("q", null, false, {
        initiatorId: "tile",
        editSettings: null,
      }),
    ];
  }

  it("refuses every write a person makes to the chat while it is an agent's, read at each call", () => {
    let agent = true;
    const actions = refusingPersonWrites(namedActions(), () => agent);

    expect(personWrites(actions)).toEqual([null, null, null, null, null, null]);
    // Stop, approvals, answers and the queue's own controls go as ever.
    expect(actions.stopTurn()).toBe("stopTurn");
    expect(actions.approvalDecision("a", { approved: true })).toBe(
      "approvalDecision",
    );
    expect(actions.queueCancel("q")).toBe("queueCancel");

    agent = false;
    expect(personWrites(actions)).not.toContain(null);
  });
});

describe("chatMessageEditingForInlineEdit", () => {
  it("allows resubmitting unchanged non-empty content", () => {
    expect(renderInlineEdit(false).canSubmit).toBe(true);
    expect(renderInlineEdit(true).canSubmit).toBe(true);
  });

  it("lets a message that is only a file be resubmitted", () => {
    const fileOnly: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "fileAttachment",
              attrs: {
                id: "file-1",
                hash: "a".repeat(64),
                fileName: "report.pdf",
                mediaType: "application/pdf",
                size: 10,
                uploadState: null,
              },
            },
          ],
        },
      ],
    };
    const editing = chatMessageEditingForInlineEdit({
      editing: { ...inlineEditState(true), currentContent: fileOnly },
      isActive: true,
      canModifyMessages: true,
      editSettings: SETTINGS,
      mentionRoots: [],
      fallbackToGlobalMentionRoots: true,
      currentEpicId: "epic-1",
      currentChatId: "chat-1",
      clearsLaterMessages: false,
      editCommentsSupported: null,
      onKeepComments: vi.fn(),
      onSnapshot: vi.fn(),
      onSubmit: vi.fn(),
      onCancel: vi.fn(),
    });

    expect(editing?.canSubmit).toBe(true);
  });

  it("carries the workspace fallback policy into the inline editor", () => {
    expect(renderInlineEdit(false).fallbackToGlobalMentionRoots).toBe(true);
  });
});

describe("chatTileUiReducer - inline edit revisions", () => {
  const TYPED: JsonContent = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "more" }] }],
  };

  function openEdit(): ChatTileUiState {
    return chatTileUiReducer(createInitialChatTileUiState(), {
      type: "beginInlineEdit",
      sessionId: "session-1",
      targetMessageId: "persisted-message-1",
      originalMessage: MESSAGE,
      initialContent: CONTENT,
      comments: null,
    });
  }

  it("refuses a pending mark whose sent revision the edit has moved past (DRIVE RED)", () => {
    // The send carried revision 0; the user typed while it was in flight, so
    // the committed edit is revision 1. Marking THAT pending hands an unsent
    // document to the acknowledgement, which closes the editor over text the
    // user can still see.
    const typed = chatTileUiReducer(openEdit(), {
      type: "updateInlineEdit",
      changed: { currentContent: TYPED },
      revision: 1,
    });
    const marked = chatTileUiReducer(typed, {
      type: "markInlineEditPending",
      targetMessageId: "persisted-message-1",
      clientActionId: "ca-1",
      messageId: "m-1",
      sentRevision: 0,
    });

    expect(marked.inlineEdit?.pendingClientActionId).toBeNull();
    expect(marked.inlineEdit?.currentContent).toEqual(TYPED);
    expect(marked.inlineEdit?.dirty).toBe(true);
  });

  it("accepts the correction after a REJECTED send, whose raw ids the projection cannot clear (DRIVE RED)", () => {
    // A rejected dispatch is settled by `projectInlineEditAgainstState`, not by
    // an action, so the raw record still names the failed send while the editor
    // the user sees has been reopened. Refusing updates on those ids froze that
    // editor for good - the correction never reached the reducer, the retry's
    // mark was refused as a revision mismatch, and its acknowledgement closed
    // an editor still tracking the first attempt.
    const sent = chatTileUiReducer(openEdit(), {
      type: "markInlineEditPending",
      targetMessageId: "persisted-message-1",
      clientActionId: "ca-1",
      messageId: "m-1",
      sentRevision: 0,
    });
    expect(sent.inlineEdit?.pendingClientActionId).toBe("ca-1");

    const corrected = chatTileUiReducer(sent, {
      type: "updateInlineEdit",
      changed: { currentContent: TYPED },
      revision: 1,
    });
    expect(corrected.inlineEdit?.currentContent).toEqual(TYPED);

    // And the retry's own mark is accepted, replacing the dead ids.
    const retried = chatTileUiReducer(corrected, {
      type: "markInlineEditPending",
      targetMessageId: "persisted-message-1",
      clientActionId: "ca-2",
      messageId: "m-2",
      sentRevision: 1,
    });
    expect(retried.inlineEdit?.pendingClientActionId).toBe("ca-2");
    expect(retried.inlineEdit?.pendingMessageId).toBe("m-2");
  });

  it("marks pending when the sent revision is the committed one (positive control)", () => {
    const typed = chatTileUiReducer(openEdit(), {
      type: "updateInlineEdit",
      changed: { currentContent: TYPED },
      revision: 1,
    });
    const marked = chatTileUiReducer(typed, {
      type: "markInlineEditPending",
      targetMessageId: "persisted-message-1",
      clientActionId: "ca-1",
      messageId: "m-1",
      sentRevision: 1,
    });

    expect(marked.inlineEdit?.pendingClientActionId).toBe("ca-1");
    expect(marked.inlineEdit?.pendingMessageId).toBe("m-1");
  });
});

function pendingAction(
  overrides: Partial<PendingChatAction>,
): PendingChatAction {
  return {
    wireContent: null,
    clientActionId: "ca-1",
    action: "editUserMessage",
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId: "persisted-message-1",
    restore: null,
    sender: null,
    settings: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    sentContentHashes: null,
    messageConfirmedByHost: false,
    accountContext: null,
    deliveryPolicy: null,
    hashOnlyRetry: false,
    sentFromHostId: null,
    createdAt: 1_000,
    connectionEpoch: 0,
    ...overrides,
  };
}

function acceptedAction(
  overrides: Partial<AcceptedChatAction>,
): AcceptedChatAction {
  return {
    clientActionId: "ca-1",
    action: "editUserMessage",
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId: "persisted-message-1",
    acceptedAt: 2_000,
    restore: null,
    sender: null,
    settings: null,
    accountContext: null,
    deliveryPolicy: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    connectionEpoch: 0,
    confirmedByHost: false,
    ...overrides,
  };
}

function userRow(messageId: string): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: 1_000,
    sessionAnchor: null,
  };
}

function normalizeState(input: {
  readonly messages?: ChatSessionState["messages"];
  readonly pendingActions?: Record<string, PendingChatAction>;
  readonly acceptedActions?: Record<string, AcceptedChatAction>;
}): Pick<
  ChatSessionState,
  "messages" | "pendingActions" | "acceptedActions" | "transcriptWindow"
> {
  return {
    messages: input.messages ?? [],
    pendingActions: input.pendingActions ?? {},
    acceptedActions: input.acceptedActions ?? {},
    transcriptWindow: emptyTranscriptWindow(),
  };
}

describe("normalizeInlineEditForSession", () => {
  it("passes null through unchanged", () => {
    expect(normalizeInlineEditForSession(null, normalizeState({}))).toBeNull();
  });

  it("a DIFFERENT-id edit (queue-style: a replacement row lands under a new id) clears via the durable-row shortcut", () => {
    const edit: InlineEditState = {
      ...inlineEditState(true),
      targetMessageId: "message-1",
      pendingMessageId: "message-2",
      pendingClientActionId: "ca-1",
    };
    const state = normalizeState({ messages: [userRow("message-2")] });
    expect(normalizeInlineEditForSession(edit, state)).toBeNull();
  });

  it("keeps an edit open while its dispatched row has not landed and its action is still pending", () => {
    const edit: InlineEditState = {
      ...inlineEditState(true),
      targetMessageId: "persisted-message-1",
      pendingMessageId: "message-2",
      pendingClientActionId: "ca-1",
    };
    const state = normalizeState({
      messages: [userRow("persisted-message-1")],
      pendingActions: { "ca-1": pendingAction({ clientActionId: "ca-1" }) },
    });
    expect(normalizeInlineEditForSession(edit, state)).toBe(edit);
  });

  it("closes an edit once its action moves from pending to ACCEPTED, even before the replacement row lands", () => {
    const edit: InlineEditState = {
      ...inlineEditState(true),
      targetMessageId: "persisted-message-1",
      pendingMessageId: "message-2",
      pendingClientActionId: "ca-1",
    };
    const state = normalizeState({
      messages: [userRow("persisted-message-1")],
      acceptedActions: { "ca-1": acceptedAction({ clientActionId: "ca-1" }) },
    });
    expect(normalizeInlineEditForSession(edit, state)).toBeNull();
  });

  it("reopens editable (ids cleared) once its action is neither pending nor accepted - a rejected dispatch", () => {
    const edit: InlineEditState = {
      ...inlineEditState(true),
      targetMessageId: "persisted-message-1",
      pendingMessageId: "message-2",
      pendingClientActionId: "ca-1",
    };
    const state = normalizeState({
      messages: [userRow("persisted-message-1")],
    });
    const normalized = normalizeInlineEditForSession(edit, state);
    expect(normalized).not.toBeNull();
    expect(normalized?.pendingClientActionId).toBeNull();
    expect(normalized?.pendingMessageId).toBeNull();
    // Reopened editable, not discarded: the user's in-progress content
    // (`dirty`/`currentContent`) survives the rejection untouched.
    expect(normalized?.dirty).toBe(true);
  });

  it("an edit with no pendingClientActionId at all (nothing dispatched yet) passes through unchanged", () => {
    const edit: InlineEditState = {
      ...inlineEditState(true),
      targetMessageId: "persisted-message-1",
      pendingMessageId: null,
      pendingClientActionId: null,
    };
    expect(normalizeInlineEditForSession(edit, normalizeState({}))).toBe(edit);
  });
});

describe("showRestoreResultToast", () => {
  const FAILED_RESULT = {
    filePath: "/Users/alice/private-project/secrets.txt",
    status: "failed" as const,
    operation: "edit" as const,
    reason: "Restore rejected for token sk-secret-123",
  };

  it("keeps Show details primary and adds a privacy-safe secondary report action", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });

    showRestoreResultToast([FAILED_RESULT]);

    const options = readWarningOptions();
    expect(toastWarning.mock.lastCall?.[0]).toBe(
      "0 restored, 0 skipped, 1 failed",
    );
    expectToastAction(options.action, "Show details");
    expectToastAction(options.cancel, "Report issue");
    clickToastAction(options.action, "Show details");
    expect(shownDetails()).toEqual([
      [
        "failed: /Users/alice/private-project/secrets.txt",
        "Restore rejected for token sk-secret-123",
      ],
    ]);

    clickToastAction(options.cancel, "Report issue");
    expect(useDesktopDialogStore.getState().reportIssueContext).toEqual({
      title: "File restore incomplete",
      message: null,
      code: null,
      source: "File restore",
    });
    expect(
      JSON.stringify(useDesktopDialogStore.getState().reportIssueContext),
    ).not.toMatch(/alice|private-project|secrets\.txt|sk-secret-123/);
  });

  it("keeps Show details but omits reporting when capability is unavailable", () => {
    showRestoreResultToast([FAILED_RESULT]);

    const options = readWarningOptions();
    expect(toastWarning.mock.lastCall?.[0]).toBe(
      "0 restored, 0 skipped, 1 failed",
    );
    expectToastAction(options.action, "Show details");
    expect(options.cancel).toBeUndefined();
  });

  it("shows the details without a time limit, and closes them at the next undo", () => {
    showRestoreResultToast([FAILED_RESULT]);
    clickToastAction(readWarningOptions().action, "Show details");
    const details = toastInfo.mock.lastCall?.[1];
    expect(details?.duration).toBe(Infinity);
    toastDismiss.mockClear();

    showRestoreResultToast([{ ...FAILED_RESULT, status: "restored" }]);

    expect(toastDismiss.mock.calls).toEqual([[details?.id]]);
  });

  it("leaves skipped-only restore notifications on the success path", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });

    showRestoreResultToast([
      {
        filePath: "/Users/alice/private-project/unchanged.txt",
        status: "skipped",
        operation: "edit",
        reason: "Already matches",
      },
    ]);

    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastSuccess.mock.lastCall?.[0]).toBe(
      "0 restored, 1 skipped, 0 failed",
    );
    const options = toastSuccess.mock.lastCall?.[1];
    if (options === undefined) {
      throw new Error("Expected success toast options.");
    }
    expectToastAction(options.action, "Show details");
    expect(options).not.toHaveProperty("cancel");
  });

  it("warns about a moved path with its sentence and file, and offers no report", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });

    showRestoreResultToast([
      movedResult("/repo/src/moved.ts"),
      {
        filePath: "/repo/src/restored.ts",
        status: "restored",
        operation: "edit",
        reason: null,
      },
    ]);

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastWarning.mock.lastCall?.[0]).toBe(
      "1 restored, 1 skipped, 0 failed",
    );
    const options = readWarningOptions();
    expect(options).not.toHaveProperty("cancel");
    const description = renderDescription(options);
    description.getByText(
      "Not undone: this path now leads to a different file than the one that was edited.",
    );
    description.getByText("/repo/src/moved.ts");
    expect(description.queryByText("/repo/src/restored.ts")).toBeNull();
    clickToastAction(options.action, "Show details");
    expect(shownDetails()).toEqual([
      [
        "skipped: /repo/src/moved.ts",
        "this path now leads to a different file than the one that was edited",
      ],
    ]);
  });

  it("names the first three of five moved paths and counts the rest", () => {
    showRestoreResultToast(
      [1, 2, 3, 4, 5].map((n) => movedResult(`/repo/src/moved-${n}.ts`)),
    );

    const description = renderDescription(readWarningOptions());
    description.getByText(
      "Not undone: these paths now lead to different files than the ones that were edited.",
    );
    description.getByText("/repo/src/moved-1.ts");
    description.getByText("/repo/src/moved-2.ts");
    description.getByText("/repo/src/moved-3.ts");
    description.getByText("and 2 more");
    expect(description.queryByText("/repo/src/moved-4.ts")).toBeNull();
  });

  it("keeps the report action and the moved-path sentence when another file failed", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });

    showRestoreResultToast([movedResult("/repo/src/moved.ts"), FAILED_RESULT]);

    const options = readWarningOptions();
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expectToastAction(options.cancel, "Report issue");
    renderDescription(options).getByText(
      "Not undone: this path now leads to a different file than the one that was edited.",
    );
  });

  it.each<{
    readonly reason: string;
    readonly status: "failed" | "skipped";
    readonly toastKind: "warning" | "success";
    readonly expectedCopy: string;
  }>([
    {
      reason: "kept_only_copy",
      status: "failed",
      toastKind: "warning",
      expectedCopy: "kept, because it may be the only good copy left",
    },
    {
      reason: "blob_missing",
      status: "failed",
      toastKind: "warning",
      expectedCopy: "the saved copy is missing or damaged",
    },
    {
      reason: RESTORE_REASON_PATH_MOVED,
      status: "skipped",
      toastKind: "warning",
      expectedCopy:
        "this path now leads to a different file than the one that was edited",
    },
    {
      reason: "outside_root",
      status: "skipped",
      toastKind: "success",
      expectedCopy: "left alone, because it is outside this chat's folders",
    },
    {
      reason: "not_undoable",
      status: "skipped",
      toastKind: "success",
      expectedCopy: "left alone, because this change can't be undone",
    },
    {
      reason: "fs_error",
      status: "failed",
      toastKind: "warning",
      expectedCopy:
        "the file changed during Undo, or couldn't be read or written",
    },
    {
      reason: "future_host_reason",
      status: "failed",
      toastKind: "warning",
      expectedCopy: "future_host_reason",
    },
  ])(
    "formats Show details reason $reason ($status)",
    ({ reason, status, toastKind, expectedCopy }) => {
      const filePath = `/workspace/app/src/${reason}.ts`;
      showRestoreResultToast([
        {
          filePath,
          status,
          operation: "edit",
          reason,
        },
      ]);

      const options = readToastOptions(toastKind);
      clickToastAction(options.action, "Show details");
      expect(shownDetails()).toEqual([
        [`${status}: ${filePath}`, expectedCopy],
      ]);
    },
  );

  it.each<{
    readonly label: string;
    readonly reason: string | null;
  }>([
    { label: "null", reason: null },
    { label: "empty string", reason: "" },
  ])(
    "shows the file alone in Show details when reason is $label",
    ({ reason }) => {
      showRestoreResultToast([
        {
          filePath: "/workspace/app/src/no-reason.ts",
          status: "failed",
          operation: "edit",
          reason,
        },
      ]);

      const options = readWarningOptions();
      clickToastAction(options.action, "Show details");
      expect(shownDetails()).toEqual([
        ["failed: /workspace/app/src/no-reason.ts"],
      ]);
    },
  );

  it("shows individual reasons directly when an edit with Revert has mixed results", () => {
    showEditRevertDetails([movedResult("/repo/link"), FAILED_RESULT], null);
    expect(shownDetails()).toEqual([
      [
        "skipped: /repo/link",
        "this path now leads to a different file than the one that was edited",
      ],
      ["failed: " + FAILED_RESULT.filePath, FAILED_RESULT.reason],
    ]);
  });

  it("keeps a fast Revert result separate from the previous details closing", () => {
    showEditRevertDetails([FAILED_RESULT], null);
    const oldId = toastInfo.mock.lastCall?.[1]?.id;
    showEditRevertDetails(
      [{ ...FAILED_RESULT, status: "restored", reason: null }],
      null,
    );
    expect(toastDismiss).toHaveBeenCalledWith(oldId);
    showEditRevertDetails([FAILED_RESULT], null);
    expect(toastInfo.mock.lastCall?.[1]?.id).not.toBe(oldId);
  });

  it("stays silent after editing with a complete Revert", () => {
    showEditRevertDetails(
      [{ ...FAILED_RESULT, status: "restored", reason: null }],
      null,
    );
    expect(toastInfo).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("lists each file that was not restored as its own entry", () => {
    showRestoreResultToast([
      movedResult("/repo/src/moved.ts"),
      {
        filePath: "/repo/src/restored.ts",
        status: "restored",
        operation: "edit",
        reason: null,
      },
      FAILED_RESULT,
    ]);

    clickToastAction(readWarningOptions().action, "Show details");
    expect(shownDetails()).toEqual([
      [
        "skipped: /repo/src/moved.ts",
        "this path now leads to a different file than the one that was edited",
      ],
      [
        "failed: /Users/alice/private-project/secrets.txt",
        "Restore rejected for token sk-secret-123",
      ],
    ]);
  });
});

function movedResult(filePath: string): RestoreResultEntry {
  return {
    filePath,
    status: "skipped",
    operation: "edit",
    reason: RESTORE_REASON_PATH_MOVED,
  };
}

function renderDescription(options: ExternalToast) {
  if (!isValidElement(options.description)) {
    throw new Error("Expected a rendered toast description.");
  }
  return within(render(options.description).container);
}

/** The "Restore details" toast as the lines of each of its files. */
function shownDetails(): (string | null)[][] {
  expect(toastInfo).toHaveBeenCalledTimes(1);
  const [title, options] = toastInfo.mock.lastCall ?? [];
  expect(title).toBe("Restore details");
  if (!isValidElement(options?.description)) {
    throw new Error("Expected a rendered toast description.");
  }
  const list = within(render(options.description).container).getByRole("list", {
    name: "Files that were not restored",
  });
  return Array.from(list.children, (file) =>
    Array.from(file.children, (line) => line.textContent),
  );
}

function readWarningOptions(): ExternalToast {
  return readToastOptions("warning");
}

function readToastOptions(kind: "warning" | "success"): ExternalToast {
  const options = (kind === "warning" ? toastWarning : toastSuccess).mock
    .lastCall?.[1];
  if (options === undefined) {
    throw new Error(`Expected ${kind} toast options.`);
  }
  return options;
}

function clickToastAction(
  action: ExternalToast["action"],
  label: string,
): void {
  if (typeof action !== "object" || action === null || !("onClick" in action)) {
    throw new Error(`Expected ${label} action.`);
  }
  action.onClick({} as ReactMouseEvent<HTMLButtonElement>);
}

function expectToastAction(
  action: ExternalToast["action"],
  label: string,
): void {
  if (typeof action !== "object" || action === null || !("label" in action)) {
    throw new Error(`Expected ${label} action.`);
  }
  expect(action.label).toBe(label);
}

const ACTIVE_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: false,
  turnId: "turn-1",
  status: "running",
  harnessId: "codex",
  model: "codex-test",
  reasoningEffort: null,
  serviceTier: null,
  profileId: null,
  userMessageId: "message-1",
  startedAt: 0,
  updatedAt: 0,
};

const EMPTY_QUEUE: ChatQueueState = { status: "idle", items: [] };

function promptQueueItems(itemCount: number): OpenChatQueuedPromptItem[] {
  return Array.from({ length: itemCount }, (_, index) => ({
    kind: "prompt" as const,
    queueItemId: `item-${index}`,
    messageId: `message-${index}`,
    message: {
      kind: "user" as const,
      content: CONTENT,
      browserAnnotations: [],
    },
    sender: { type: "user" as const, userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: null,
    delivery: "next_turn" as const,
    status: "pending" as const,
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 0,
    updatedAt: 0,
  }));
}

function runnableQueue(itemCount: number): ChatSessionState["queue"] {
  return { status: "running", items: promptQueueItems(itemCount) };
}

describe("resolvedTurnStatus - no turnInProgress from the host (older-host fallback heuristic)", () => {
  it("passes null through unchanged (idle chat)", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: EMPTY_QUEUE,
          backgroundItems: undefined,
          turnInProgress: undefined,
        },
        null,
      ),
    ).toBeNull();
  });

  it("returns the turn status when a turn is genuinely active", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: ACTIVE_TURN,
          queue: EMPTY_QUEUE,
          backgroundItems: undefined,
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBe("running");
  });

  it("returns the turn status when a turn is genuinely active even alongside a queued item or background work", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: ACTIVE_TURN,
          queue: runnableQueue(1),
          backgroundItems: [
            {
              taskId: "t1",
              kind: "subagent",
              title: "Sub",
              blockId: "t1",
              parentTaskId: null,
              scheduledFor: null,
            },
          ],
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBe("running");
  });

  it("falls back to null when runStatus is running purely because of a pending queued item (no active turn)", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: runnableQueue(1),
          backgroundItems: undefined,
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBeNull();
  });

  it("falls back to null when runStatus is running purely because of visible background work (no active turn) - the reported regression", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: EMPTY_QUEUE,
          backgroundItems: [
            {
              taskId: "t1",
              kind: "subagent",
              title: "Sub",
              blockId: "t1",
              parentTaskId: null,
              scheduledFor: null,
            },
          ],
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBeNull();
  });

  it("keeps the turn status when running is explained by neither the queue nor background work (the pre-turn activating window)", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: EMPTY_QUEUE,
          backgroundItems: undefined,
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBe("running");
  });

  it("a paused queue with pending items does not count as runnable", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: { status: "paused", items: runnableQueue(1).items },
          backgroundItems: undefined,
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBe("running");
  });

  it("an empty backgroundItems array does not count as visible background work", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: EMPTY_QUEUE,
          backgroundItems: [],
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBe("running");
  });

  it("known gap: a turn still activating with another item queued behind it is (incorrectly) treated as not active", () => {
    // Documents the precision gap the host-sent `turnInProgress` layer
    // exists to close - see the next describe block.
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: runnableQueue(1),
          backgroundItems: undefined,
          turnInProgress: undefined,
        },
        "running",
      ),
    ).toBeNull();
  });
});

describe("resolvedTurnStatus - turnInProgress present (host-sent, exact)", () => {
  it("turnInProgress: true overrides the heuristic even when it would say not-active (closes the activating+queued-behind gap)", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: runnableQueue(1),
          backgroundItems: undefined,
          turnInProgress: true,
        },
        "running",
      ),
    ).toBe("running");
  });

  it("turnInProgress: false overrides the heuristic even when it would say active (background-only phase)", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: EMPTY_QUEUE,
          backgroundItems: undefined,
          turnInProgress: false,
        },
        "running",
      ),
    ).toBeNull();
  });

  it("turnInProgress: false wins even when activeTurn is (unexpectedly) non-null", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: ACTIVE_TURN,
          queue: EMPTY_QUEUE,
          backgroundItems: undefined,
          turnInProgress: false,
        },
        "running",
      ),
    ).toBeNull();
  });

  it("null turnStatus (already idle) short-circuits regardless of turnInProgress", () => {
    expect(
      resolvedTurnStatus(
        {
          activeTurn: null,
          queue: EMPTY_QUEUE,
          backgroundItems: undefined,
          turnInProgress: true,
        },
        null,
      ),
    ).toBeNull();
  });
});

describe("chatActivityIndicator", () => {
  const MONITOR_ITEM = {
    taskId: "t1",
    kind: "monitor" as const,
    title: "Monitor",
    blockId: "t1",
    parentTaskId: null,
    scheduledFor: null,
  };

  type ActivityState = Parameters<typeof chatActivityIndicator>[0];

  function activityState(overrides: Partial<ActivityState>): ActivityState {
    return {
      runStatus: "idle",
      activeTurn: null,
      queue: EMPTY_QUEUE,
      backgroundItems: [],
      turnInProgress: false,
      managedCommands: [],
      fatalClose: null,
      ...overrides,
    };
  }

  function shell(status: ManagedCommand["status"]): ManagedCommand {
    return {
      id: "cmd-1",
      monitoring: false,
      description: "dev server",
      command: "bun run dev",
      cwd: "/work/repo",
      cadence: null,
      status,
      chatId: "chat-1",
      relaunchOnHostRestart: false,
      createdAtMs: 1,
      updatedAtMs: 1,
    };
  }

  it("reads null for an idle chat", () => {
    expect(chatActivityIndicator(activityState({}))).toBeNull();
  });

  it("reads turn while the host reports a genuine turn in progress", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          activeTurn: ACTIVE_TURN,
          turnInProgress: true,
        }),
      ),
    ).toBe("turn");
  });

  it("reads background when only a Monitor/background task keeps the chat non-idle", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          backgroundItems: [MONITOR_ITEM],
        }),
      ),
    ).toBe("background");
  });

  it("reads turn (not background) while a detached subagent is still running", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          backgroundItems: [
            {
              taskId: "t2",
              kind: "subagent" as const,
              title: "Explore the codebase",
              blockId: "t2",
              parentTaskId: null,
              scheduledFor: null,
            },
          ],
        }),
      ),
    ).toBe("turn");
  });

  it("reads turn (not background) while a detached workflow fleet is still running", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          backgroundItems: [
            MONITOR_ITEM,
            {
              taskId: "workflow-task",
              kind: "workflow" as const,
              title: "review-changes",
              blockId: "workflow-task",
              parentTaskId: null,
              phase: null,
              activeLabel: null,
              agentsStarted: null,
              agentsFinished: null,
            },
          ],
        }),
      ),
    ).toBe("turn");
  });

  it("prioritizes the turn when a turn and background work run simultaneously", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          activeTurn: ACTIVE_TURN,
          backgroundItems: [MONITOR_ITEM],
          turnInProgress: true,
        }),
      ),
    ).toBe("turn");
  });

  it("reads turn (not background) while a runnable queue drains between turns", () => {
    expect(
      chatActivityIndicator(
        activityState({ runStatus: "running", queue: runnableQueue(1) }),
      ),
    ).toBe("turn");
  });

  it("reads turn from Enter on an idle host: a local send owns a turn before any host frame", () => {
    expect(
      chatActivityIndicator(
        activityState({
          pendingTurn: {
            messageId: "message-1",
            sentAt: 1,
            settings: SETTINGS,
          },
        }),
      ),
    ).toBe("turn");
  });

  it("reads turn on an idle host while a Stop is held", () => {
    expect(
      chatActivityIndicator(
        activityState({
          heldStop: { messageId: "message-1", clientActionId: "stop-1" },
        }),
      ),
    ).toBe("turn");
  });

  it("reads turn on an idle host across a queue-drain gap (continuity)", () => {
    expect(
      chatActivityIndicator(
        activityState({ queueTurnContinuity: true, queue: runnableQueue(1) }),
      ),
    ).toBe("turn");
  });

  it("reads turn on an idle host for an actual draining carry with no pendingTurn, held Stop or continuity", () => {
    expect(
      chatActivityIndicator(
        activityState({
          drainingQueueItems: promptQueueItems(1),
          pendingTurn: null,
          heldStop: null,
          queueTurnContinuity: false,
        }),
      ),
    ).toBe("turn");
  });

  it("reads turn for a carry that sits ahead of a queued prompt on an idle host", () => {
    expect(
      chatActivityIndicator(
        activityState({
          drainingQueueItems: promptQueueItems(1),
          queue: runnableQueue(1),
        }),
      ),
    ).toBe("turn");
  });

  it("still reads null for an idle host whose only queued work is raw and parked in the dock", () => {
    expect(
      chatActivityIndicator(
        activityState({ queue: runnableQueue(1), drainingQueueItems: [] }),
      ),
    ).toBeNull();
  });

  it("still reads null for an idle host with only a parked queue, no continuity and no local obligation", () => {
    expect(
      chatActivityIndicator(
        activityState({
          queue: { status: "paused", items: runnableQueue(1).items },
          pendingTurn: null,
          heldStop: null,
          queueTurnContinuity: false,
        }),
      ),
    ).toBeNull();
  });

  it("keeps the stopping phase on the turn tier", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "stopping",
          activeTurn: ACTIVE_TURN,
          turnInProgress: true,
        }),
      ),
    ).toBe("turn");
  });

  it("falls back to the older-host heuristic when turnInProgress is absent", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          backgroundItems: [MONITOR_ITEM],
          turnInProgress: undefined,
        }),
      ),
    ).toBe("background");
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          backgroundItems: undefined,
          turnInProgress: undefined,
        }),
      ),
    ).toBe("turn");
  });

  it("reads background for a running shell while the agent itself is idle", () => {
    // A shell outlives the turn that started it, so `runStatus` is back to
    // "idle" while the process is still live - the chat must not read idle.
    expect(
      chatActivityIndicator(
        activityState({
          managedCommands: [
            shell({ state: "running", pid: 4242, startedAtMs: 1 }),
          ],
        }),
      ),
    ).toBe("background");
  });

  it("reads null once the chat's only shell has exited", () => {
    expect(
      chatActivityIndicator(
        activityState({
          managedCommands: [
            shell({
              state: "exited",
              exitCode: 0,
              signal: null,
              exitedAtMs: 2,
            }),
          ],
        }),
      ),
    ).toBeNull();
  });

  it("reads null for a stopped or interrupted shell", () => {
    expect(
      chatActivityIndicator(
        activityState({
          managedCommands: [
            shell({ state: "stopped", stoppedAtMs: 2 }),
            shell({ state: "interrupted", interruptedAtMs: 3 }),
          ],
        }),
      ),
    ).toBeNull();
  });

  it("prioritizes the turn when a shell runs alongside an active turn", () => {
    expect(
      chatActivityIndicator(
        activityState({
          runStatus: "running",
          activeTurn: ACTIVE_TURN,
          turnInProgress: true,
          managedCommands: [
            shell({ state: "running", pid: 4242, startedAtMs: 1 }),
          ],
        }),
      ),
    ).toBe("turn");
  });
});

describe("canModifyChatMessages", () => {
  const PENDING_USER_MESSAGE: PendingUserMessage = {
    clientActionId: "action-1",
    messageId: "message-1",
    content: CONTENT,
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    attachments: [],
    timestamp: 0,
    restore: { content: CONTENT, browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };

  function gateState(
    overrides: Partial<Parameters<typeof canModifyChatMessages>[0]["state"]>,
  ): Parameters<typeof canModifyChatMessages>[0]["state"] {
    return {
      runStatus: "idle",
      activeTurn: null,
      queue: EMPTY_QUEUE,
      backgroundItems: undefined,
      turnInProgress: undefined,
      pendingUserMessages: [],
      pendingActions: {},
      ...overrides,
    };
  }

  it("allows edit/delete on a fully idle chat", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({}),
      }),
    ).toBe(true);
  });

  it("denies when the viewer cannot act", () => {
    expect(
      canModifyChatMessages({
        canAct: false,
        messageInput: true,
        state: gateState({}),
      }),
    ).toBe(false);
  });

  it("denies while the host reports a turn genuinely in progress (pre-turn activating window included)", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({ runStatus: "running", turnInProgress: true }),
      }),
    ).toBe(false);
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({ runStatus: "stopping", turnInProgress: true }),
      }),
    ).toBe(false);
  });

  it("allows when runStatus is running purely because visible background work outlives the settled turn - the reported regression", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "running",
          turnInProgress: false,
          backgroundItems: [
            {
              taskId: "t1",
              kind: "command",
              title: "bun test",
              blockId: "t1",
              parentTaskId: null,
              scheduledFor: null,
              individualStopUnavailable: null,
            },
          ],
        }),
      }),
    ).toBe(true);
  });

  it("older-host fallback: background-only running phase opens the gate without turnInProgress", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "running",
          turnInProgress: undefined,
          backgroundItems: [
            {
              taskId: "t1",
              kind: "monitor",
              title: "Monitor",
              blockId: "t1",
              parentTaskId: null,
              scheduledFor: null,
            },
          ],
        }),
      }),
    ).toBe(true);
  });

  it("older-host fallback: an unexplained running status (activating window) keeps the gate closed", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({ runStatus: "running", turnInProgress: undefined }),
      }),
    ).toBe(false);
  });

  it("allows while queued items are parked with no turn in progress - they survive the rewrite and send against the new head", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "running",
          turnInProgress: false,
          queue: runnableQueue(1),
        }),
      }),
    ).toBe(true);
  });

  it("allows while the queue is paused after an errored turn", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          queue: { status: "paused", items: runnableQueue(1).items },
        }),
      }),
    ).toBe(true);
  });

  it("denies while an optimistic user message is still unconfirmed", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          pendingUserMessages: [PENDING_USER_MESSAGE],
        }),
      }),
    ).toBe(false);
  });

  it("denies while a prompt is draining (carried) and another stays queued, before any turn frame names it", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "running",
          turnInProgress: false,
          pendingTurn: null,
          heldStop: null,
          queueTurnContinuity: true,
          drainingQueueItems: promptQueueItems(1),
          queue: runnableQueue(1),
        }),
      }),
    ).toBe(false);
  });

  it("denies an actual draining carry with no continuity latch and a queued prompt behind it", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "running",
          turnInProgress: false,
          pendingTurn: null,
          heldStop: null,
          queueTurnContinuity: false,
          drainingQueueItems: promptQueueItems(1),
          queue: runnableQueue(1),
        }),
      }),
    ).toBe(false);
  });

  it("denies an actual draining carry that is alone (empty raw queue) with no latch", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "idle",
          pendingTurn: null,
          heldStop: null,
          queueTurnContinuity: false,
          drainingQueueItems: promptQueueItems(1),
        }),
      }),
    ).toBe(false);
  });

  it("denies a held Stop whose send is still queued: pendingTurn is gone but the stop is not dispatched", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "running",
          turnInProgress: false,
          pendingTurn: null,
          heldStop: { messageId: "message-1", clientActionId: "stop-1" },
          queue: runnableQueue(1),
        }),
      }),
    ).toBe(false);
  });

  it("still allows queue-only continuity with no held Stop: the next prompt waits in the dock, no turn is running", () => {
    expect(
      canModifyChatMessages({
        canAct: true,
        messageInput: true,
        state: gateState({
          runStatus: "running",
          turnInProgress: false,
          pendingTurn: null,
          heldStop: null,
          queueTurnContinuity: true,
          queue: runnableQueue(1),
        }),
      }),
    ).toBe(true);
  });
});

// ── Escape hatch: host-pending interviews with no answerable card ────────────

function interviewMessage(
  id: string,
  segments: ReadonlyArray<{
    readonly blockId: string;
    readonly status: InterviewSegment["status"];
  }>,
): ChatMessage {
  return {
    ...MESSAGE,
    id,
    role: "assistant",
    persistentMessageId: id,
    segments: segments.map((segment) => ({
      id: segment.blockId,
      kind: "interview",
      status: segment.status,
      toolName: "AskUserQuestion",
      questions: [],
      answers: [],
      draftAnswers: [],
      outcome: null,
      settlement: null,
      error: null,
      delivery: null,
      forkedWithoutAnswer: false,
    })),
  };
}

describe("findUnanswerableInterviews", () => {
  it("flags a host-pending block the transcript already settled", () => {
    // The phantom-interview shape: the harness errored the AskUserQuestion, the
    // block persisted as `errored`, but the pending wait was rehydrated from a
    // dangling `interview.requested`. No card renders, yet sends are rejected.
    const messages = [
      interviewMessage("m-1", [
        { blockId: "settled-block", status: "errored" },
      ]),
    ];

    expect(
      findUnanswerableInterviews(
        messages,
        [{ blockId: "settled-block", requestedAt: 10 }],
        null,
      ),
    ).toEqual([{ blockId: "settled-block", requestedAt: 10 }]);
  });

  it("flags a host-pending block that is absent from the transcript", () => {
    expect(
      findUnanswerableInterviews(
        [],
        [{ blockId: "ghost-block", requestedAt: 7 }],
        null,
      ),
    ).toEqual([{ blockId: "ghost-block", requestedAt: 7 }]);
  });

  it("leaves an answerable streaming block to the interview card", () => {
    const messages = [
      interviewMessage("m-1", [
        { blockId: "streaming-block", status: "streaming" },
      ]),
    ];
    const pending = [{ blockId: "streaming-block", requestedAt: 10 }];

    // The two derivations partition the host's pending set - a block routed to
    // the card must never also raise the escape hatch.
    expect(findUnanswerableInterviews(messages, pending, null)).toEqual([]);
    expect(
      findPendingInterview(messages, (id) => id === "streaming-block")?.blockId,
    ).toBe("streaming-block");
  });

  it("separates a stuck block from an answerable one in the same chat", () => {
    const messages = [
      interviewMessage("m-1", [
        { blockId: "settled-block", status: "errored" },
      ]),
      interviewMessage("m-2", [
        { blockId: "streaming-block", status: "streaming" },
      ]),
    ];

    expect(
      findUnanswerableInterviews(
        messages,
        [
          { blockId: "settled-block", requestedAt: 10 },
          { blockId: "streaming-block", requestedAt: 20 },
        ],
        null,
      ),
    ).toEqual([{ blockId: "settled-block", requestedAt: 10 }]);
  });

  it("orders stuck blocks oldest first", () => {
    expect(
      findUnanswerableInterviews(
        [],
        [
          { blockId: "newer-block", requestedAt: 20 },
          { blockId: "older-block", requestedAt: 10 },
        ],
        null,
      ).map((interview) => interview.blockId),
    ).toEqual(["older-block", "newer-block"]);
  });

  it("returns one stable empty reference so the composer memo cannot churn", () => {
    // `renderedMessages` changes on every streaming token; a fresh `[]` here
    // would re-identify the composer's props each token.
    const first = findUnanswerableInterviews([], [], null);
    const second = findUnanswerableInterviews(
      [
        interviewMessage("m-1", [
          { blockId: "streaming-block", status: "streaming" },
        ]),
      ],
      [{ blockId: "streaming-block", requestedAt: 10 }],
      null,
    );

    expect(first).toEqual([]);
    expect(second).toBe(first);
  });

  /**
   * The windowed line, where "not in `messages`" stopped being evidence.
   *
   * The three cases below are the three states the host's judgement can be in
   * for a pending id, and only ONE of them may reach the dismiss affordance.
   * The other two are a question the reader can still answer.
   */
  describe("on the windowed line", () => {
    it("does not offer to dismiss a question the host placed at an ordinal", () => {
      // The bug this fixes. The block is answerable and merely cold - its row
      // outside the retained window - so the rendered scan misses it, and
      // before the host's answer this offered to settle it as errored.
      expect(
        findUnanswerableInterviews(
          [],
          [{ blockId: "cold-block", requestedAt: 10 }],
          [{ blockId: "cold-block", ordinal: 7 }],
        ),
      ).toEqual([]);
    });

    it("offers to dismiss a question the host says no row renders", () => {
      // `ordinal: null` is a judgement, not an absence: the host walked the
      // whole transcript and found nothing that could ever draw a card. This
      // is the phantom-interview case, and suppressing the notice here would
      // leave the chat wedged with no way out.
      expect(
        findUnanswerableInterviews(
          [],
          [{ blockId: "stuck-block", requestedAt: 10 }],
          [{ blockId: "stuck-block", ordinal: null }],
        ),
      ).toEqual([{ blockId: "stuck-block", requestedAt: 10 }]);
    });

    it("does not offer to dismiss a question the host has not judged", () => {
      // An id that became pending AFTER the snapshot: `interviewRequested`
      // publishes it, and the block delta that would have rendered it was
      // dropped because its row is evicted. Absent from the judgement is
      // "unjudged", never "unrenderable" - the next snapshot decides.
      expect(
        findUnanswerableInterviews(
          [],
          [{ blockId: "fresh-block", requestedAt: 10 }],
          [{ blockId: "other-block", ordinal: null }],
        ),
      ).toEqual([]);
    });

    it("still keeps a rendered streaming block out of the notice", () => {
      // The rendered scan is not replaced by the judgement, it is narrowed by
      // it: a block this client can already draw needs no host opinion.
      const messages = [
        interviewMessage("m-1", [
          { blockId: "live-block", status: "streaming" },
        ]),
      ];

      expect(
        findUnanswerableInterviews(
          messages,
          [{ blockId: "live-block", requestedAt: 10 }],
          [{ blockId: "live-block", ordinal: null }],
        ),
      ).toEqual([]);
    });

    it("separates a cold question from a genuinely stuck one in the same chat", () => {
      expect(
        findUnanswerableInterviews(
          [],
          [
            { blockId: "stuck-block", requestedAt: 10 },
            { blockId: "cold-block", requestedAt: 20 },
          ],
          [
            { blockId: "stuck-block", ordinal: null },
            { blockId: "cold-block", ordinal: 3 },
          ],
        ),
      ).toEqual([{ blockId: "stuck-block", requestedAt: 10 }]);
    });
  });
});

/**
 * A minimal `ChatSessionRecord` - `ChatSessionState["chat"]` post
 * `chatRecordWithoutTranscript`, so it carries no `messages`/`events` fields.
 * `shouldGenerateChatTitleForSubmittedMessage` only reads `isTitleEditedByUser`
 * off it, but the fixture is typed through the real field so a widening back
 * to `Chat` would surface here too.
 */
function chatRecord(
  isTitleEditedByUser: boolean,
): NonNullable<ChatSessionState["chat"]> {
  return {
    id: "chat-1",
    parentId: null,
    userId: "owner-1",
    hostId: "host-1",
    title: "Chat",
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
}

function persistedUserMessage(
  messageId: string,
): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: 4,
    sessionAnchor: null,
  };
}

function pendingUserMessage(clientActionId: string): PendingUserMessage {
  const accountContext: AccountContext = { type: "PERSONAL" };
  return {
    clientActionId,
    messageId: `message-${clientActionId}`,
    content: CONTENT,
    attachments: [],
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    timestamp: 4,
    accountContext,
    deliveryPolicy: null,
    restore: { content: CONTENT, browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };
}

/**
 * Off the windowed line there is no window and no derived payload, which is
 * what makes `state.messages` the whole transcript there.
 */
const LEGACY_LINE = {
  transcriptWindow: emptyTranscriptWindow(),
  transcriptDerived: null,
} as const;

/** A windowed session holding `rowCount` rows, with the skeleton described. */
function windowedLine(input: {
  readonly rowCount: number;
  readonly skeleton: readonly (RowSkeletonEntry | undefined)[];
  readonly skeletonComplete: boolean;
}): {
  readonly transcriptWindow: TranscriptWindow;
  readonly transcriptDerived: ChatTranscriptDerived;
} {
  return {
    transcriptWindow: {
      ...emptyTranscriptWindow(),
      epoch: 1,
      rowCount: input.rowCount,
      skeleton: input.skeleton,
      skeletonComplete: input.skeletonComplete,
    },
    transcriptDerived: {
      latestAssistantUsage: null,
      pinnedTodo: null,
      pinnedTaskTodoItems: [],
      latestForkableAssistantMessageId: null,
      restorableSetupInterruption: null,
      interviewAnswerability: [],
      latestAssistantAuthFailureTurnKey: null,
      setupCardWindows: [],
    },
  };
}

function skeletonEntry(
  rowId: string,
  role: RowSkeletonEntry["role"],
): RowSkeletonEntry {
  return { rowId, createdAt: 0, role, byteLength: 10, bodyDigest: "d0" };
}

describe("shouldGenerateChatTitleForSubmittedMessage", () => {
  it("generates a title for the first message on a fresh, unedited chat", () => {
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [],
        ...LEGACY_LINE,
        content: CONTENT,
      }),
    ).toBe(true);
  });

  it("does not generate a title once the user has edited it themselves", () => {
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(true),
        messages: [],
        pendingUserMessages: [],
        ...LEGACY_LINE,
        content: CONTENT,
      }),
    ).toBe(false);
  });

  it("does not generate a title for an empty submission", () => {
    const empty: JsonContent = { type: "doc", content: [] };
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [],
        ...LEGACY_LINE,
        content: empty,
      }),
    ).toBe(false);
  });

  it("does not generate a title while a send is already pending", () => {
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [pendingUserMessage("action-1")],
        ...LEGACY_LINE,
        content: CONTENT,
      }),
    ).toBe(false);
  });

  it("does not generate a title once the transcript already has a user message", () => {
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [persistedUserMessage("m1")],
        pendingUserMessages: [],
        ...LEGACY_LINE,
        content: CONTENT,
      }),
    ).toBe(false);
  });

  it("still reads a null chat (no snapshot yet) as not user-edited", () => {
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: null,
        messages: [],
        pendingUserMessages: [],
        ...LEGACY_LINE,
        content: CONTENT,
      }),
    ).toBe(true);
  });

  // ─── The windowed line, where `messages` stops being the transcript ──────

  it("does not re-title an established chat whose user rows are all unhydrated", () => {
    // The failure this fixes. `messages` is empty because nothing in the
    // window is hydrated - not because nobody has ever spoken. The skeleton
    // knows better.
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [],
        ...windowedLine({
          rowCount: 2,
          skeleton: [
            skeletonEntry("row-0", "user"),
            skeletonEntry("row-1", "assistant"),
          ],
          skeletonComplete: true,
        }),
        content: CONTENT,
      }),
    ).toBe(false);
  });

  it("still titles a brand-new windowed chat, whose skeleton is empty AND incomplete", () => {
    // `rowCount === 0` has to be checked before completeness: no chunk is ever
    // sent for an empty transcript, so its skeleton never becomes `complete`
    // and this chat would otherwise read as unknown and never be titled.
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [],
        ...windowedLine({
          rowCount: 0,
          skeleton: [],
          skeletonComplete: false,
        }),
        content: CONTENT,
      }),
    ).toBe(true);
  });

  it("holds off while the skeleton is still streaming and has shown no user row", () => {
    // `unknown`. Folded into "do not generate" because the two failures are
    // not symmetric - re-titling rewrites what the user has been reading.
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [],
        ...windowedLine({
          rowCount: 4,
          skeleton: [undefined, skeletonEntry("row-1", "assistant")],
          skeletonComplete: false,
        }),
        content: CONTENT,
      }),
    ).toBe(false);
  });

  it("titles a chat whose complete skeleton holds only system rows", () => {
    // A setup card renders as `system` and is not a person speaking, so a
    // chat that has only ever shown one is still awaiting its first message.
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [],
        ...windowedLine({
          rowCount: 1,
          skeleton: [skeletonEntry("row-0", "system")],
          skeletonComplete: true,
        }),
        content: CONTENT,
      }),
    ).toBe(true);
  });

  it("answers from a PARTIAL skeleton the moment one user row is delivered", () => {
    // Chunks add entries and never retract one, so a delivered `user` entry
    // is decisive however much of the skeleton is still outstanding.
    expect(
      shouldGenerateChatTitleForSubmittedMessage({
        chat: chatRecord(false),
        messages: [],
        pendingUserMessages: [],
        ...windowedLine({
          rowCount: 40,
          skeleton: [undefined, skeletonEntry("row-1", "user")],
          skeletonComplete: false,
        }),
        content: CONTENT,
      }),
    ).toBe(false);
  });
});

const USAGE_A: TokenUsage = {
  inputTokens: 10,
  outputTokens: 20,
  totalTokens: 30,
};

const USAGE_B: TokenUsage = {
  inputTokens: 400,
  outputTokens: 500,
  totalTokens: 900,
};

function assistantMessageWithUsage(
  messageId: string,
  usage: TokenUsage | null,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude-sonnet-4",
      displayName: "Claude Sonnet 4",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [],
    startedAt: 5,
    timestamp: 5,
    turnId: "turn-1",
    usage,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

it("ignores empty provider readings without reviving earlier credits or dropping zero", () => {
  const transcriptDerived = {
    ...derivedWith(USAGE_A),
    latestProviderUsage: { sessionCredits: 0 },
  };
  expect(
    selectProviderUsage({ liveProviderUsage: {}, transcriptDerived }),
  ).toBeUndefined();
  expect(
    selectProviderUsage({ liveProviderUsage: undefined, transcriptDerived }),
  ).toEqual({ sessionCredits: 0 });
});

describe("selectContextUsage", () => {
  it("prefers the live turn's usage over both persisted sources", () => {
    expect(
      selectContextUsage({
        liveTurnUsage: USAGE_A,
        messages: [assistantMessageWithUsage("a-1", USAGE_B)],
        transcriptDerived: derivedWith(USAGE_B),
      }),
    ).toBe(USAGE_A);
  });

  it("scans backwards for the last usage-bearing assistant row off the windowed line", () => {
    expect(
      selectContextUsage({
        liveTurnUsage: null,
        messages: [
          assistantMessageWithUsage("a-1", USAGE_A),
          assistantMessageWithUsage("a-2", USAGE_B),
          // A later row that never reported usage must not blank the chip.
          assistantMessageWithUsage("a-3", null),
        ],
        transcriptDerived: null,
      }),
    ).toBe(USAGE_B);
  });

  it("reads the host's fold on the windowed line, where the scan would find nothing", () => {
    // The shape the chip is being fixed for: a chat long enough to be windowed
    // holds no hydrated assistant row at all, so the backwards scan returns
    // null and the chip reads blank. The host looked at the whole transcript.
    expect(
      selectContextUsage({
        liveTurnUsage: null,
        messages: [],
        transcriptDerived: derivedWith(USAGE_A),
      }),
    ).toBe(USAGE_A);
  });

  it("reports the host's null rather than falling back to a hydrated row", () => {
    // Not a `??` chain. `latestAssistantUsage: null` is an ANSWER - the chip's
    // empty form - so a hydrated row must not override the party that can see
    // the whole transcript.
    expect(
      selectContextUsage({
        liveTurnUsage: null,
        messages: [assistantMessageWithUsage("a-1", USAGE_B)],
        transcriptDerived: derivedWith(null),
      }),
    ).toBeNull();
  });
});

function derivedWith(
  latestAssistantUsage: TokenUsage | null,
): ChatTranscriptDerived {
  return {
    latestAssistantUsage,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    interviewAnswerability: [],
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  };
}
