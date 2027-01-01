import { createRef } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatActiveTurn,
  ChatQueueDeliveryPolicy,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { createComposerPickerStore } from "../picker/composer-picker-store";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { useChatComposerSubmit } from "../use-chat-composer-submit";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { Attachment } from "@/lib/composer/types";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

/**
 * A bot's or a thread's chat steers every send into a running turn, from Enter
 * as from Mod-Enter, and never asks to restart one: a send the turn could take
 * only by restarting (its settings differ, or a folder change is staged) is
 * sent to run next. Any other chat keeps Enter as a plain send and Mod-Enter
 * as the steer, with its dialog on drift.
 */

const DIRTY: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "and also" }] },
  ],
};

const RUNNING_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: true,
  turnId: "turn-1",
  status: "running",
  harnessId: "claude",
  model: "claude-sonnet",
  reasoningEffort: "medium",
  serviceTier: null,
  profileId: null,
  userMessageId: "message-1",
  startedAt: 1,
  updatedAt: 1,
};

interface Sent {
  readonly content: JsonContent;
  readonly contentText: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly settings: ChatRunSettings;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
  readonly restartConfirmed: boolean;
}

interface Mount {
  readonly activeTurn: ChatActiveTurn | null;
  readonly steerByDefault: boolean;
  readonly modelSlug?: string;
  readonly permission?: "supervised" | "full_access";
  readonly stagedWorktreeIntent?: boolean;
  readonly queueEditTargetId?: string;
  readonly steerEnabled?: boolean;
  readonly steerProtocolSupported?: boolean;
  readonly settingsEndTurn?: boolean;
}

function mount(input: Mount) {
  const onSubmitMessage = vi.fn((_input: Sent) => true);
  const editorRef = createRef<ComposerPromptEditorHandle | null>();
  editorRef.current = editorHandle(DIRTY);
  const pickerStore = createComposerPickerStore();
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "chat-submit-steer-by-default-test",
    values: {
      ultracode: false,
      permission: input.permission ?? "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: input.modelSlug ?? "claude-sonnet",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  const hook = renderHook(() =>
    useChatComposerSubmit({
      taskId: "task-steer-1",
      draftAddress: epic1Chat("task-steer-1"),
      draftStored: true,
      textOnly: false,
      editorRef,
      pickerStore,
      toolbarStore,
      activeTurnStatus:
        input.activeTurn === null ? null : input.activeTurn.status,
      steerCapable: true,
      steerEnabled: input.steerEnabled ?? true,
      steerByDefault: input.steerByDefault,
      hasStagedWorktreeIntent: () => input.stagedWorktreeIntent === true,
      steerProtocolSupported: input.steerProtocolSupported ?? true,
      getActiveTurnForSteer: () => input.activeTurn,
      hasPendingApprovals: false,
      sendDisabled: false,
      sendDisabledHint: null,
      sendNoticeRef: null,
      workspaceBlocked: false,
      imagesUnsupported: false,
      attachmentPreparationPending: false,
      onSubmitMessage,
      onSideChat: null,
      targetHostId: null,
      queueEditTargetId: input.queueEditTargetId ?? null,
      supplyFiles: () => null,
      getDraftBlobBridgeSupported: () => false,
      getSteerWithOtherSettingsEndsTurn: () => input.settingsEndTurn === true,
    }),
  );
  return { ...hook, onSubmitMessage };
}

function sentOnce(onSubmitMessage: {
  readonly mock: { readonly calls: ReadonlyArray<readonly [Sent]> };
}): Sent {
  expect(onSubmitMessage.mock.calls).toHaveLength(1);
  return onSubmitMessage.mock.calls[0][0];
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a bot's or a thread's chat, a send while a turn runs", () => {
  it.each(["enter", "mod-enter"] as const)(
    "steers a send from %s into the running turn",
    (source) => {
      const { result, onSubmitMessage } = mount({
        activeTurn: RUNNING_TURN,
        steerByDefault: true,
      });

      act(() => {
        result.current.submitDraft(source);
      });

      const sent = sentOnce(onSubmitMessage);
      expect(sent.deliveryPolicy).toBe("after_safe_point");
      expect(sent.contentText).toBe("and also");
      expect(sent.restartConfirmed).toBe(false);
      expect(result.current.steerConflict.open).toBe(false);
    },
  );

  it("steers a send into a turn that is still starting", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: { ...RUNNING_TURN, status: "starting" },
      steerByDefault: true,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("after_safe_point");
  });

  it("does not read the stored Mod-Enter preference", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: true,
      steerEnabled: false,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("after_safe_point");
  });

  it("steers silently when only the permission mode differs", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: true,
      permission: "full_access",
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("after_safe_point");
  });

  it.each(["enter", "mod-enter"] as const)(
    "sends %s to run next, with no restart dialog, when the model differs and the host runs it after the turn",
    (source) => {
      const { result, onSubmitMessage } = mount({
        activeTurn: RUNNING_TURN,
        steerByDefault: true,
        modelSlug: "claude-opus",
      });

      act(() => {
        result.current.submitDraft(source);
      });

      const sent = sentOnce(onSubmitMessage);
      expect(sent.deliveryPolicy).toBe("auto");
      expect(sent.settings).toMatchObject({ model: "claude-opus" });
      expect(sent.restartConfirmed).toBe(false);
      expect(result.current.steerConflict.open).toBe(false);
    },
  );

  it.each(["enter", "mod-enter"] as const)(
    "steers %s into the turn, with no dialog, when the model differs and the host ends the turn for it",
    (source) => {
      const { result, onSubmitMessage } = mount({
        activeTurn: RUNNING_TURN,
        steerByDefault: true,
        modelSlug: "claude-opus",
        settingsEndTurn: true,
      });

      act(() => {
        result.current.submitDraft(source);
      });

      const sent = sentOnce(onSubmitMessage);
      expect(sent.deliveryPolicy).toBe("after_safe_point");
      expect(sent.settings).toMatchObject({ model: "claude-opus" });
      expect(result.current.steerConflict.open).toBe(false);
    },
  );

  it("sends to run next when a folder change is staged to ride the send", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: true,
      stagedWorktreeIntent: true,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    const sent = sentOnce(onSubmitMessage);
    expect(sent.deliveryPolicy).toBe("auto");
    expect(result.current.steerConflict.open).toBe(false);
  });

  it.each(["enter", "mod-enter"] as const)(
    "saves a queue edit from %s as a plain save, with no restart dialog, even when the model differs",
    (source) => {
      const { result, onSubmitMessage } = mount({
        activeTurn: RUNNING_TURN,
        steerByDefault: true,
        queueEditTargetId: "queue-item-1",
        modelSlug: "claude-opus",
      });

      act(() => {
        result.current.submitDraft(source);
      });

      const sent = sentOnce(onSubmitMessage);
      expect(sent.deliveryPolicy).toBe("auto");
      expect(sent.settings).toMatchObject({ model: "claude-opus" });
      expect(sent.restartConfirmed).toBe(false);
      expect(result.current.steerConflict.open).toBe(false);
    },
  );

  it.each(["enter", "mod-enter"] as const)(
    "saves a queue edit from %s as a plain save when the settings are the turn's",
    (source) => {
      const { result, onSubmitMessage } = mount({
        activeTurn: RUNNING_TURN,
        steerByDefault: true,
        queueEditTargetId: "queue-item-1",
      });

      act(() => {
        result.current.submitDraft(source);
      });

      const sent = sentOnce(onSubmitMessage);
      expect(sent.deliveryPolicy).toBe("auto");
      expect(sent.restartConfirmed).toBe(false);
      expect(result.current.steerConflict.open).toBe(false);
    },
  );

  it("sends to run next when the host's protocol does not speak the steer", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: true,
      steerProtocolSupported: false,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("auto");
  });

  it("sends a plain message when no turn is running", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: null,
      steerByDefault: true,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("auto");
  });
});

describe("any other chat", () => {
  it("keeps Enter as a plain send while a turn runs", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: false,
    });

    act(() => {
      result.current.submitDraft("enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("auto");
  });

  it("keeps Mod-Enter as the steer", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: false,
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("after_safe_point");
  });

  it("sends what the restart dialog confirms as a steer with the restart confirmed", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: false,
      modelSlug: "claude-opus",
    });
    act(() => {
      result.current.submitDraft("mod-enter");
    });
    expect(result.current.steerConflict.open).toBe(true);

    act(() => {
      result.current.steerConflict.onRestart();
    });

    const sent = sentOnce(onSubmitMessage);
    expect(sent.deliveryPolicy).toBe("after_safe_point");
    expect(sent.restartConfirmed).toBe(true);
    expect(sent.settings).toMatchObject({ model: "claude-opus" });
    expect(result.current.steerConflict.open).toBe(false);
  });

  it("keeps Mod-Enter on a queue edit as the steer, as before", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: false,
      queueEditTargetId: "queue-item-1",
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(sentOnce(onSubmitMessage).deliveryPolicy).toBe("after_safe_point");
  });

  it("keeps the restart dialog for a Mod-Enter whose model differs, and sends nothing", () => {
    const { result, onSubmitMessage } = mount({
      activeTurn: RUNNING_TURN,
      steerByDefault: false,
      modelSlug: "claude-opus",
    });

    act(() => {
      result.current.submitDraft("mod-enter");
    });

    expect(onSubmitMessage).not.toHaveBeenCalled();
    expect(result.current.steerConflict.open).toBe(true);
    expect(result.current.steerConflict.changed).toEqual(["model"]);
  });
});

function editorHandle(content: JsonContent): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => content,
    isEmpty: () => false,
    clear: () => undefined,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    removeImageAttachmentById: () => undefined,
    changeAttachments: () => undefined,
    rewriteImageAttachmentHashById: () => false,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}
