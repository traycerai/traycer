import { createElement } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { Selection } from "@tiptap/pm/state";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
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

function expectDraft(window: Renderer, content: JsonContent): void {
  expect(window.composer.readComposerDraftSnapshot(address).content).toEqual(
    content,
  );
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
  return { main, one, two, projections, first, second };
}

async function mountSubmit(
  two: Renderer & { readonly retryDesktopTake?: true },
) {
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
  const { container } = render(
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
  const box = screen.getByRole("textbox", { name: "test" });
  const input = container.querySelector<HTMLElement>("[data-composer-editor]");
  if (input === null) throw new Error("mounted composer editor missing");
  const editor = editorOf(input);
  const toolbarStore = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "mounted-stale-id-send",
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
  const results: Array<string | null> = [];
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
        const dispatched = two.session.handle.store.getState().sendMessage({
          content: sendable(input.content),
          sender: { type: "user", userId: target.accountId },
          settings: PICKED_SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: input.restore,
          // Only the timer case holds Enter busy after a refused take.
          desktopAttempt: two.retryDesktopTake
            ? input.desktopAttempt
            : undefined,
        });
        results.push(dispatched?.messageId ?? null);
        return dispatched !== null;
      },
      onSideChat: null,
      targetHostId: target.hostId,
      queueEditTargetId: null,
      supplyFiles: () => null,
      getDraftBlobBridgeSupported: () => false,
    }),
  );
  return { box, editor, result, sentContents, results, beginComposerInput };
}

async function sendDirect(window: Renderer): Promise<string> {
  const content = window.composer.readComposerDraftSnapshot(address).content;
  const deliveries = window.mirror.captureComposerDraftDeliveries(
    { address, submittedContent: content },
    target.hostId,
  );
  const dispatched = window.session.handle.store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [], ...deliveries },
  });
  if (dispatched === null) throw new Error("expected the first send");
  window.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(window, dispatched.messageId);
  for (const delivery of deliveries.draftDeliveries ?? []) {
    await window.mirror.deleteDeliveredLandingDraft(
      delivery.target,
      delivery.draftId,
      null,
    );
  }
  return dispatched.messageId;
}

async function sendBaseThenType(
  main: DesktopStateTestMain,
  one: Renderer,
  newText: string,
): Promise<void> {
  await sendDirect(one);
  await main.flush();
  typeInWindow(one, lines(newText));
  await main.flush();
}

it("refuses held and undrawn sends from a retired id, including a same-text successor", async () => {
  const { main, one, two, projections } = await openWindows();
  const mounted = await mountSubmit({ ...two, retryDesktopTake: true });
  try {
    projections.hold();
    await sendBaseThenType(main, one, "new base");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    expect(mounted.box.textContent).toBe("base");
    act(() => mounted.result.current.submitDraft("enter"));
    expect(mounted.results.at(-1)).toBeNull();
    projections.release();
    await act(async () => main.flush());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expectDraft(one, lines("new base"));
    expectDraft(two, lines("new base"));
    expect(mounted.box.textContent).toBe("new base");

    typeInWindow(one, lines("base"));
    await act(async () => main.flush());
    expect(mounted.box.textContent).toBe("base");
    projections.hold();
    const priorId = one.composer.readComposerDraftSnapshot(address).draftId;
    await sendBaseThenType(main, one, "base");
    const successorId = one.composer.readComposerDraftSnapshot(address).draftId;
    expect(successorId).not.toBe(priorId);
    act(() => mounted.result.current.submitDraft("enter"));
    expect(mounted.result.current.handover.busy).toBe(true);
    expect(mounted.results.at(-1)).toBeNull();
    projections.release();
    await act(async () => main.flush());
    expect(two.composer.readComposerDraftSnapshot(address).draftId).toBe(
      successorId,
    );
    const sends = () =>
      two.session.sent.filter((frame) => frame.kind === "send");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(sends()).toHaveLength(0);
    expectDraft(one, lines("base"));
    expectDraft(two, lines("base"));
    expect(mounted.box.textContent).toBe("base");
    act(() => mounted.result.current.submitDraft("enter"));
    expect(sends()).toHaveLength(1);
    expect(mounted.sentContents.at(-1)).toBe("base");
    const accepted = mounted.results.at(-1);
    if (accepted === null || accepted === undefined)
      throw new Error("expected successor send to succeed");
    confirmTaskMessage(two, accepted);
    await act(async () => main.flush());

    typeInWindow(one, lines("base"));
    await act(async () => main.flush());
    projections.hold();
    await sendBaseThenType(main, one, "new base");
    expect(mounted.box.textContent).toBe("base");
    act(() => {
      projections.release();
      mounted.result.current.submitDraft("enter");
    });
    expect(mounted.results.at(-1)).toBeNull();
    await act(async () => main.flush());
    expectDraft(one, lines("new base"));
    expectDraft(two, lines("new base"));
    expect(mounted.box.textContent).toBe("new base");
  } finally {
    vi.useRealTimers();
    projections.release();
    cleanup();
  }
});

it.each([
  { replacement: "new base", afterRender: false },
  { replacement: "base", afterRender: false },
  { replacement: "base", afterRender: true },
])(
  "refuses the retired id and sends $replacement only on retry after projection (after render: $afterRender)",
  async ({ replacement, afterRender }) => {
    const { main, one, two, projections } = await openWindows();
    const mounted = await mountSubmit(two);
    try {
      projections.hold();
      await sendBaseThenType(main, one, replacement);
      const { view, state } = mounted.editor;
      act(() => {
        mounted.beginComposerInput(view);
        view.dispatch(
          state.tr.setSelection(Selection.atEnd(state.doc)).insertText("!"),
        );
        if (!afterRender) mounted.result.current.submitDraft("enter");
      });
      if (afterRender) act(() => mounted.result.current.submitDraft("enter"));
      expect(mounted.sentContents.at(-1)).toBe("base!");
      expect(mounted.results.at(-1)).toBeNull();
      if (replacement === "base") {
        await act(async () => main.flush());
        act(() => mounted.result.current.submitDraft("enter"));
        expect(mounted.results).toEqual([null, null]);
      }
      projections.release();
      await act(async () => main.flush());
      expectDraft(one, lines(replacement + "!"));
      expectDraft(two, lines(replacement + "!"));
      expect(mounted.box.textContent).toBe(replacement + "!");
      act(() => mounted.result.current.submitDraft("enter"));
      const accepted = mounted.results.at(-1);
      const attempts = replacement === "base" ? ["base!", "base!"] : ["base!"];
      expect(mounted.results).toEqual([
        ...attempts.map(() => null),
        expect.any(String),
      ]);
      if (!accepted) throw new Error("retry was refused");
      expect(mounted.sentContents).toEqual([...attempts, replacement + "!"]);
      expect(
        two.session.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(1);
      confirmTaskMessage(two, accepted);
      await act(async () => main.flush());
      expect(mounted.box.textContent).toBe("");
    } finally {
      projections.release();
      cleanup();
    }
  },
);

it("submits the successor content when end typing draws before Enter", async () => {
  const { main, one, two, projections } = await openWindows();
  const { EMPTY_COMPOSER_DRAFT } =
    await import("@/stores/composer/composer-draft-store");
  const mounted = await mountSubmit(two);
  try {
    projections.hold();
    await sendBaseThenType(main, one, "new base");
    const { view, state } = mounted.editor;
    act(() => {
      mounted.beginComposerInput(view);
      view.dispatch(
        state.tr.setSelection(Selection.atEnd(state.doc)).insertText("!"),
      );
    });
    await act(async () => main.flush());
    expect(mounted.box.textContent).toBe("new base!");
    act(() => mounted.result.current.submitDraft("enter"));
    expect(mounted.sentContents.at(-1)).toBe("new base!");
    const messageId = mounted.results.at(-1);
    if (messageId === null || messageId === undefined)
      throw new Error("expected successor send to succeed");
    projections.release();
    confirmTaskMessage(two, messageId);
    await act(async () => main.flush());
    expectDraft(one, EMPTY_COMPOSER_DRAFT.content);
    expectDraft(two, EMPTY_COMPOSER_DRAFT.content);
    expect(mounted.box.textContent).toBe("");
  } finally {
    projections.release();
    cleanup();
  }
});

it("keeps typing on a retired id until the replacement arrives", async () => {
  const { main, one, two, projections } = await openWindows();
  const mounted = await mountSubmit(two);
  try {
    projections.hold();
    await sendBaseThenType(main, one, "base");
    const { view } = mounted.editor;
    for (const letter of ["!", "?"]) {
      act(() => {
        mounted.beginComposerInput(view);
        view.dispatch(
          view.state.tr
            .setSelection(Selection.atEnd(view.state.doc))
            .insertText(letter),
        );
      });
      await act(async () => main.flush());
      act(() => mounted.result.current.submitDraft("enter"));
    }
    expect(mounted.results).toEqual([null, null]);
    expect(mounted.box.textContent).toBe("base!?");
    projections.release();
    await act(async () => main.flush());
    expectDraft(two, lines("base!?"));
    act(() => mounted.result.current.submitDraft("enter"));
    expect(mounted.results).toEqual([null, null, expect.any(String)]);
    expect(mounted.sentContents).toEqual(["base!", "base!?", "base!?"]);
    expect(
      two.session.sent.filter((frame) => frame.kind === "send"),
    ).toHaveLength(1);
  } finally {
    projections.release();
    cleanup();
  }
});
