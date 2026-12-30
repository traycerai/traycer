import { createElement } from "react";
import { render, renderHook, screen } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import {
  address,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

export async function mountSubmit(two: Renderer) {
  const { beginComposerInput } =
    await import("@/lib/composer/composer-authored-edit");
  const { ComposerDraftEditorHarness } =
    await import("@/components/chat/composer/__tests__/composer-draft-test-support");
  const { useChatComposerSubmit } =
    await import("@/components/chat/composer/use-chat-composer-submit");
  const { createComposerToolbarStore } =
    await import("@/stores/composer/composer-toolbar-store");
  const { createComposerPickerStore } =
    await import("@/components/chat/composer/picker/composer-picker-store");
  const ready = Promise.withResolvers<void>();
  const editorRef = { current: null };
  const surface = (isActive: boolean) =>
    createElement(ComposerDraftEditorHarness, {
      ...address,
      hostId: target.hostId,
      editorRef,
      selectionRef: { current: null },
      isActive,
      onReady: ready.resolve,
    });
  const { container, rerender } = render(surface(false));
  await ready.promise;
  const box = screen.getByRole("textbox", { name: "test" });
  const input = container.querySelector<HTMLElement>("[data-composer-editor]");
  if (input === null) throw new Error("mounted composer editor missing");
  const editor = editorOf(input);
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "mounted-undrawn-send",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: { harnessId: "codex", modelSlug: "gpt-5", profileId: null },
      reasoning: "medium",
      serviceTier: "auto",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  const pickerStore = createComposerPickerStore();
  const sentContents: string[] = [];
  const messageIds: string[] = [];
  const sourceContents: JsonContent[] = [];
  const results: Array<string | null> = [];
  const sideDrafts: Array<string | undefined> = [];
  const { result } = renderHook(() =>
    useChatComposerSubmit({
      taskId: address.chatId,
      draftAddress: address,
      draftStored: true,
      textOnly: false,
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
      sendNoticeRef: null,
      workspaceBlocked: false,
      imagesUnsupported: false,
      attachmentPreparationPending: false,
      onSubmitMessage: (input) => {
        sentContents.push(input.content.content?.[0]?.content?.[0]?.text ?? "");
        const source = input.restore.draftDeliveries?.[0]?.source;
        if (source?.address.kind === "chat-composer") {
          sourceContents.push(
            (JSON.parse(source.row) as { content: JsonContent }).content,
          );
        }
        const dispatched = two.session.handle.store.getState().sendMessage({
          content: sendable(input.content),
          sender: { type: "user", userId: target.accountId },
          settings: PICKED_SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: input.restore,
        });
        results.push(dispatched?.messageId ?? null);
        if (dispatched === null) return false;
        messageIds.push(dispatched.messageId);
        return true;
      },
      onSideChat: (input) => {
        sideDrafts.push(input.draftDeliveries?.[0]?.draftId);
        return true;
      },
      targetHostId: target.hostId,
      queueEditTargetId: null,
      supplyFiles: () => null,
      getDraftBlobBridgeSupported: () => false,
    }),
  );
  return {
    box,
    editor,
    result,
    sentContents,
    messageIds,
    sourceContents,
    results,
    sideDrafts,
    setActive: (active: boolean) => rerender(surface(active)),
    beginComposerInput,
  };
}
