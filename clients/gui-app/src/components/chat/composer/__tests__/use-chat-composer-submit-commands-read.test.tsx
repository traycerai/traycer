/**
 * Whether a submitted `/review this` is read as a command. A box that takes
 * text only (`commandsRead: false`) sends it as the text it is, even when
 * "review" is a command the harness lists.
 */
import "../../../../../__tests__/test-browser-apis";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useChatComposerSubmit } from "@/components/chat/composer/use-chat-composer-submit";
import type { SlashCommand } from "@/lib/composer/types";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

const REVIEW: SlashCommand = {
  harnessId: "claude",
  name: "review",
  description: "Review the change",
  argumentHint: null,
  kind: "slash-command",
  metadata: {},
  source: "provider",
  preview: {
    kind: "text",
    primary: "Review the change",
    secondary: null,
    mono: false,
  },
};

const TYPED: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "/review this" }] },
  ],
};

function fakeEditor(): ComposerPromptEditorHandle {
  return {
    isReady: () => true,
    getEditorIncarnation: () => null,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => TYPED,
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
    rewriteImageAttachmentHashById: () => false,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

/** Submits "/review this" with "review" a known command; returns what was sent. */
async function sentContent(commandsRead: boolean): Promise<JsonContent> {
  const pickerStore = createComposerPickerStore();
  pickerStore.getState().setKnownSlashCommands(new Map([["review", REVIEW]]));
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "commands-read-submit",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: { harnessId: "claude", modelSlug: "sonnet", profileId: null },
      reasoning: "medium",
      serviceTier: "auto",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  const submit = vi.fn((_input: ChatComposerSubmitInput) => true);
  const { result } = renderHook(() =>
    useChatComposerSubmit({
      taskId: "chat-commands-read",
      draftAddress: epic1Chat("chat-commands-read"),
      draftStored: true,
      commandsRead,
      editorRef: { current: fakeEditor() },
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
      onSubmitMessage: submit,
      onSideChat: null,
      targetHostId: null,
      queueEditTargetId: null,
      getDraftBlobBridgeSupported: () => false,
    }),
  );
  await act(async () => {
    result.current.submitDraft("enter");
    await Promise.resolve();
  });
  const sent = submit.mock.lastCall?.[0];
  if (sent === undefined) throw new Error("nothing was sent");
  return sent.content;
}

function leadingNodeTypes(content: JsonContent): string[] {
  return (content.content?.[0]?.content ?? []).map((node) => node.type ?? "");
}

afterEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
});

describe("a submitted leading /command", () => {
  it("is sent as text when the box does not read commands, even for a known command", async () => {
    const content = await sentContent(false);

    expect(content.content?.[0]?.type).toBe("paragraph");
    expect(leadingNodeTypes(content)).toEqual(["text"]);
    expect(content.content?.[0]?.content?.[0]?.text).toBe("/review this");
  });

  it("becomes the command atom when the box reads commands", async () => {
    const content = await sentContent(true);

    expect(leadingNodeTypes(content)[0]).toBe("slashCommand");
  });
});
