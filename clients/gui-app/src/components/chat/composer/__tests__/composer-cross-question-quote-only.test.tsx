import { createRef } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useChatComposerDraft } from "@/components/chat/composer/use-chat-composer-draft";
import { useChatComposerSubmit } from "@/components/chat/composer/use-chat-composer-submit";
import {
  createFakeComposerPromptEditorHandle,
  type FakeComposerPromptEditorHandleResult,
} from "@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  useComposerDraftStore,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";
import {
  buildQuoteBlockquote,
  appendQuoteToDraft,
} from "@/components/chat/quote/append-quote-to-draft";
import {
  seedCrossQuestionDraft,
  withdrawCrossQuestionDraft,
} from "@/lib/chats/cross-question-prefill";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";

const address: ChatDraftAddress = {
  epicId: "cross-question-send-task",
  chatId: "cross-question-send-chat",
};
const quote = buildQuoteBlockquote({
  text: "Question: Enable caching?",
  fenceLanguage: null,
});
const emptyDoc: JsonContent = { type: "doc", content: [{ type: "paragraph" }] };
function setup(withPrefill: boolean) {
  if (withPrefill) seedCrossQuestionDraft(address, quote);
  const content = withPrefill
    ? readComposerDraftSnapshot(address).content
    : emptyDoc;
  const fakeEditor = createFakeComposerPromptEditorHandle({
    ready: true,
    content,
    selection: null,
    isEmpty: false,
    onFocus: null,
    onClear: null,
  });
  const editorRef = createRef<ComposerPromptEditorHandle | null>();
  editorRef.current = fakeEditor.handle;
  const pickerStore = createComposerPickerStore();
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: `cross-question-submit-${String(withPrefill)}`,
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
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
  const onSubmitMessage = vi.fn((_input: ChatComposerSubmitInput) => true);
  const hooks = renderHook(() => ({
    draft: useChatComposerDraft({
      address,
      hostId: "host-1",
      editorRef,
      editorReadyTick: 1,
      chatTitle: null,
      epicTitle: null,
    }),
    submit: useChatComposerSubmit({
      taskId: address.epicId,
      draftAddress: address,
      editorRef,
      pickerStore,
      toolbarStore,
      activeTurnStatus: null,
      steerCapable: false,
      steerEnabled: true,
      steerProtocolSupported: true,
      getActiveTurnForSteer: () => null,
      hasPendingApprovals: false,
      sendDisabled: false,
      sendDisabledHint: null,
      workspaceBlocked: false,
      imagesUnsupported: false,
      attachmentPreparationPending: false,
      onSubmitMessage,
      onSideChat: null,
      targetHostId: null,
      queueEditTargetId: null,
      getDraftBlobBridgeSupported: () => false,
    }),
  }));
  return { ...hooks, fakeEditor, onSubmitMessage };
}

function typeBelowQuote(
  fakeEditor: FakeComposerPromptEditorHandleResult,
  text: string,
): JsonContent {
  const content = readComposerDraftSnapshot(address).content;
  const typed: JsonContent = {
    ...content,
    content: [
      ...(content.content ?? []),
      { type: "paragraph", content: [{ type: "text", text }] },
    ],
  };
  fakeEditor.setContent(typed, { from: 7, to: 7 });
  useComposerDraftStore
    .getState()
    .replaceDraft(address, typed, { from: 7, to: 7 });
  return typed;
}

afterEach(() => {
  cleanup();
  withdrawCrossQuestionDraft(address);
  useComposerDraftStore.setState({ drafts: {} });
});

describe("a Cross Question quote in the composer", () => {
  it("does not submit on Enter while the seeded quote is alone", () => {
    const { result, onSubmitMessage } = setup(true);
    expect(result.current.draft.draftHasText).toBe(false);
    act(() => result.current.submit.submitDraft("enter"));
    expect(onSubmitMessage).not.toHaveBeenCalled();
  });

  it("keeps the send button's text gate closed while only the quote is present", () => {
    const { result } = setup(true);
    expect(result.current.draft.draftHasText).toBe(false);
  });

  it("submits the quote with text typed below it", () => {
    const { result, fakeEditor, onSubmitMessage } = setup(true);
    const typed = typeBelowQuote(fakeEditor, "Why?");
    act(() => result.current.submit.submitDraft("enter"));
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0].content).toEqual(typed);
    expect(onSubmitMessage.mock.calls[0]?.[0].contentText).toContain(
      "Enable caching?",
    );
    expect(onSubmitMessage.mock.calls[0]?.[0].contentText).toContain("Why?");
  });

  it("does not submit after typed text is cleared", () => {
    const { result, fakeEditor, onSubmitMessage } = setup(true);
    typeBelowQuote(fakeEditor, "Why?");
    fakeEditor.setContent(emptyDoc, null);
    useComposerDraftStore.getState().replaceDraft(address, emptyDoc, null);
    act(() => result.current.submit.submitDraft("enter"));
    expect(onSubmitMessage).not.toHaveBeenCalled();
  });

  it("keeps a normal quote sendable", () => {
    appendQuoteToDraft(address, quote);
    const content = readComposerDraftSnapshot(address).content;
    const fakeEditor = createFakeComposerPromptEditorHandle({
      ready: true,
      content,
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: null,
    });
    const editorRef = createRef<ComposerPromptEditorHandle | null>();
    editorRef.current = fakeEditor.handle;
    const onSubmitMessage = vi.fn((_input: ChatComposerSubmitInput) => true);
    const pickerStore = createComposerPickerStore();
    const toolbarStore = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "cross-question-normal-quote",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "claude",
          modelSlug: "claude-sonnet",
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
    const { result } = renderHook(() =>
      useChatComposerSubmit({
        taskId: address.epicId,
        draftAddress: address,
        editorRef,
        pickerStore,
        toolbarStore,
        activeTurnStatus: null,
        steerCapable: false,
        steerEnabled: true,
        steerProtocolSupported: true,
        getActiveTurnForSteer: () => null,
        hasPendingApprovals: false,
        sendDisabled: false,
        sendDisabledHint: null,
        workspaceBlocked: false,
        imagesUnsupported: false,
        attachmentPreparationPending: false,
        onSubmitMessage,
        onSideChat: null,
        targetHostId: null,
        queueEditTargetId: null,
        getDraftBlobBridgeSupported: () => false,
      }),
    );
    act(() => result.current.submitDraft("enter"));
    expect(onSubmitMessage).toHaveBeenCalledTimes(1);
    expect(onSubmitMessage.mock.calls[0]?.[0].contentText).toContain(
      "Enable caching?",
    );
  });
});
