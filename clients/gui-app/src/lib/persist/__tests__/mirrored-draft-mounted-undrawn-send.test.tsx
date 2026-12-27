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
import { Selection } from "@tiptap/pm/state";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  confirmTaskMessage,
  openChatWithMainAuth,
} from "./chat-draft-send-recovery.fixture";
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

async function mountSubmit(two: Renderer) {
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

function expectDraft(window: Renderer, content: JsonContent): void {
  expect(window.composer.readComposerDraftSnapshot(address).content).toEqual(
    content,
  );
}

it("sends the mounted editor content for held, drawn, and undrawn projections", async () => {
  const { main, one, two, projections, first } = await openWindows();
  const { EMPTY_COMPOSER_DRAFT } =
    await import("@/stores/composer/composer-draft-store");
  const mounted = await mountSubmit(two);
  try {
    for (const mode of ["held", "drawn", "undrawn"] as const) {
      if (mode !== "held") {
        typeInWindow(one, lines("base"));
        await main.flush();
        await first.session.flush(null);
        await act(async () => main.flush());
        expect(mounted.box.textContent).toBe("base");
      }
      projections.hold();
      typeInWindow(one, lines("new base"));
      await main.flush();
      if (mode === "drawn") {
        act(() => projections.deliver(projections.count()));
        expect(mounted.box.textContent).toBe("new base");
      }
      if (mode === "undrawn") {
        act(() => {
          projections.deliver(projections.count());
          mounted.result.current.submitDraft("enter");
        });
      } else {
        act(() => mounted.result.current.submitDraft("enter"));
      }
      const sent = mode === "drawn" ? "new base" : "base";
      expect(mounted.sentContents.at(-1)).toBe(sent);
      expect(mounted.sourceContents.at(-1)).toEqual(lines(sent));
      projections.release();
      const messageId = mounted.messageIds.at(-1);
      if (messageId === undefined) throw new Error("expected the mounted send");
      confirmTaskMessage(two, messageId);
      await act(async () => main.flush());
      if (mode === "drawn") {
        expectDraft(one, EMPTY_COMPOSER_DRAFT.content);
        expectDraft(two, EMPTY_COMPOSER_DRAFT.content);
        expect(mounted.box.textContent).toBe("");
      } else {
        expectDraft(one, lines("new "));
        expectDraft(two, lines("new "));
        expect(mounted.box.textContent).toBe("new ");
      }
    }
  } finally {
    projections.release();
    cleanup();
  }
});

it.each([
  { name: "front", position: 1, expected: "!base", splitFlush: false },
  { name: "middle", position: 3, expected: "ba!se", splitFlush: false },
  { name: "end", position: null, expected: "base!", splitFlush: false },
  {
    name: "end after flush",
    position: null,
    expected: "base!",
    splitFlush: true,
  },
] as const)(
  "sends mounted typing at the $name against the held projection",
  async (insertion) => {
    const { main, one, two, projections } = await openWindows();
    const { EMPTY_COMPOSER_DRAFT } =
      await import("@/stores/composer/composer-draft-store");
    const mounted = await mountSubmit(two);
    try {
      projections.hold();
      typeInWindow(one, lines("new base"));
      await main.flush();
      const { view, state } = mounted.editor;
      if (insertion.splitFlush) {
        act(() => {
          mounted.beginComposerInput(view);
          view.dispatch(
            state.tr.setSelection(Selection.atEnd(state.doc)).insertText("!"),
          );
        });
        await act(async () => main.flush());
        expect(mounted.box.textContent).toBe("new base!");
        act(() => mounted.result.current.submitDraft("enter"));
      } else {
        act(() => {
          mounted.beginComposerInput(view);
          const selection =
            insertion.position === null
              ? Selection.atEnd(state.doc)
              : Selection.near(state.doc.resolve(insertion.position));
          view.dispatch(state.tr.setSelection(selection).insertText("!"));
          mounted.result.current.submitDraft("enter");
        });
      }
      expect(mounted.sentContents.at(-1)).toBe(
        insertion.splitFlush ? "new base!" : insertion.expected,
      );
      projections.release();
      const messageId = mounted.messageIds.at(-1);
      if (messageId !== undefined) confirmTaskMessage(two, messageId);
      await act(async () => main.flush());
      const remaining = insertion.splitFlush
        ? EMPTY_COMPOSER_DRAFT.content
        : lines("new ");
      expectDraft(one, remaining);
      expectDraft(two, remaining);
      expect(mounted.box.textContent).toBe(insertion.splitFlush ? "" : "new ");
    } finally {
      projections.release();
      cleanup();
    }
  },
);

it.each([
  "immediately",
  "after acknowledgement",
  "after editing",
  "after switching back",
  "/btw",
  "/side",
] as const)(
  "sends a second message once from the same desktop editor %s",
  async (when) => {
    const { main, renderer } = await openChatWithMainAuth(harness);
    const mounted = await mountSubmit(renderer);
    const { view } = mounted.editor;
    const write = (text: string) => {
      mounted.beginComposerInput(view);
      view.dispatch(view.state.tr.insertText(text));
    };
    const submit = () => mounted.result.current.submitDraft("enter");
    try {
      mounted.setActive(true);
      act(() => write("first"));
      act(submit);
      const first = mounted.messageIds[0];
      if (!first) throw new Error("first send was not accepted");
      await act(async () => main.flush());
      expect(mounted.box.textContent).toBe("");
      const side = when === "/btw" || when === "/side";
      const question = side ? when + " second" : "second";
      act(() => {
        write(question);
        if (when === "immediately") submit();
      });
      act(() => confirmTaskMessage(renderer, first));
      await act(async () => main.flush());
      if (when === "after editing") act(() => write("!"));
      if (when === "after switching back") {
        mounted.setActive(false);
        mounted.setActive(true);
        expect(screen.getByRole("textbox", { name: "test" })).toBe(mounted.box);
      }
      if (side) {
        const draft = renderer.composer.readComposerDraftSnapshot(address);
        expect(draft.draftId).toEqual(expect.any(String));
        act(submit);
        expect(mounted.sideDrafts).toEqual([draft.draftId]);
        expect(mounted.sentContents).toEqual(["first"]);
        return;
      }
      if (when !== "immediately") act(submit);
      const second = when === "after editing" ? "second!" : "second";
      expect(mounted.sentContents).toEqual(["first", second]);
      expect(mounted.sourceContents).toEqual([lines("first"), lines(second)]);
      expect(mounted.results).toEqual([first, expect.any(String)]);
      expect(
        renderer.session.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(2);
      expect(mounted.box.textContent).toBe("");
    } finally {
      cleanup();
    }
  },
);
