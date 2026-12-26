import { createElement } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  address,
  createMirroredDraftDeliveryHarness,
  holdComposerProjections,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const harness = createMirroredDraftDeliveryHarness();

function lines(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function typeInWindow(window: Renderer, content: JsonContent): void {
  window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, content, null);
  window.composer.recordComposerAuthoredEdit(address);
}

async function openWindows() {
  installFreshIndexedDb();
  const { main, ledger, renderer: one } = await harness.start();
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  const connect = async (window: Renderer) => {
    const { recordNegotiatedHostManifest } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    recordNegotiatedHostManifest(target.hostId, CHECKED_DRAFT_MANIFEST);
    const mirrored = mirrorComputer(window.mirror, computer);
    await mirrored.listed;
    window.mirror.bindComposerDraftHost(address, target.hostId);
    return mirrored;
  };
  const first = await connect(one);
  typeInWindow(one, lines("base"));
  await main.flush();
  await first.session.refresh();
  await first.session.flush(null);
  await main.flush();

  const projections = holdComposerProjections(main, "w2");
  const two = await harness.openRenderer(main, ledger, "w2");
  const second = await connect(two);
  return { main, computer, one, two, projections, first, second };
}

it("sends the mounted editor content for held, drawn, and undrawn projections", async () => {
  for (const mode of ["held", "drawn", "undrawn"] as const) {
    const { main, one, two, projections } = await openWindows();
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
    render(
      createElement(ComposerDraftEditorHarness, {
        ...address,
        hostId: target.hostId,
        editorRef,
        selectionRef: { current: null },
        isActive: false,
        onReady: ready.resolve,
      }),
    );
    await ready.promise;
    screen.getByRole("textbox", { name: "test" });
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
    let sentContent: string | null = null;
    const messageIds: string[] = [];
    let sourceContent: JsonContent | null = null;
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
          sentContent = input.content.content?.[0]?.content?.[0]?.text ?? null;
          const delivery = input.restore.draftDeliveries?.[0];
          if (delivery?.source?.address.kind === "chat-composer") {
            sourceContent = (
              JSON.parse(delivery.source.row) as { content: JsonContent }
            ).content;
          }
          const dispatched = two.session.handle.store.getState().sendMessage({
            content: sendable(input.content),
            sender: { type: "user", userId: target.accountId },
            settings: PICKED_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: input.restore,
          });
          if (dispatched === null) return false;
          messageIds.push(dispatched.messageId);
          return true;
        },
        onSideChat: null,
        targetHostId: target.hostId,
        queueEditTargetId: null,
        supplyFiles: () => null,
        getDraftBlobBridgeSupported: () => false,
      }),
    );

    try {
      projections.hold();
      typeInWindow(one, lines("new base"));
      await main.flush();
      if (mode === "drawn") {
        act(() => projections.deliver(projections.count()));
      }
      if (mode === "undrawn") {
        act(() => {
          projections.deliver(projections.count());
          result.current.submitDraft("enter");
        });
      } else {
        act(() => result.current.submitDraft("enter"));
      }
      expect(sentContent).toBe(mode === "drawn" ? "new base" : "base");
      expect(sourceContent).toEqual(
        mode === "drawn" ? lines("new base") : lines("base"),
      );
      projections.release();
      confirmTaskMessage(two, messageIds[0]);
      await act(async () => main.flush());
      if (mode === "undrawn") {
        expect(one.composer.readComposerDraftSnapshot(address).content).toEqual(
          lines("new base"),
        );
        expect(two.composer.readComposerDraftSnapshot(address).content).toEqual(
          lines("new base"),
        );
      }
    } finally {
      projections.release();
      cleanup();
    }
  }
});
