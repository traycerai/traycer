import {
  ACCOUNT_A,
  BOT,
  ANCHOR,
  ADDRESS,
  OTHER_ADDRESS,
  IMAGE_HASH,
  doc,
  imageDoc,
  launchMain,
  openDraftWindow,
  openDraftWindowLateAttach,
  renderLateComposer,
  relaunchAfterChromiumLoss,
  readAccountBoxes,
  typeInBoxAt,
  composerText,
  typeThroughClearBeforeAttach,
} from "./durable-drafts.fixture";
import "fake-indexeddb/auto";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

describe("Clear local app state", () => {
  it("empties every window's composer drafts, and a window's next keystroke brings none back", async () => {
    const main = await launchMain();
    const invoking = await openDraftWindow(main, "w1");
    const sibling = await openDraftWindow(main, "w2");
    const drafts = sibling.composer.useComposerDraftStore;
    drafts.getState().setSnapshot(ADDRESS, doc("sibling"), null);
    drafts.getState().setSnapshot(OTHER_ADDRESS, doc("sibling's other"), null);
    invoking.composer.useComposerDraftStore
      .getState()
      .setSnapshot(OTHER_ADDRESS, doc("invoking window"), null);
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(composerText(sibling, ADDRESS)).toBeUndefined();
    expect(composerText(sibling, OTHER_ADDRESS)).toBeUndefined();
    drafts.getState().setSnapshot(ADDRESS, doc("typed after the clear"), null);
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(
      doc("typed after the clear"),
    );
    expect(composerText(next.window, OTHER_ADDRESS)).toBeUndefined();
  });

  it("resets what a window chose before a clear its retry snapshot tells it of, where a sibling has written the same record since", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
    });
    const { useSettingsStore } =
      await import("@/stores/settings/settings-store");
    useSettingsStore.getState().setTheme("dark");
    const { revision } = await main.service.clear({ requestId: "clear" });
    await main.service.setItem({
      requestId: "sibling-after-the-clear",
      id: { key: "traycer-gui-app:settings", accountId: null },
      clearRevision: revision,
      edit: {
        version: 1,
        fields: [{ kind: "set", path: ["showGreeting"], value: false }],
      },
    });

    await late.attach();
    expect(useSettingsStore.getState().showGreeting).toBe(false);
    expect(useSettingsStore.getState().theme).toBe("system");
  });

  it("reads a bot box written after a clear when the window's read began before it and its retry snapshot tells it of the clear", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
    });
    const { botBoxDraftsKey } = await import("@/lib/persist");
    const bots = late.window.bots.useBotDraftsStore;
    bots.persist.setOptions({ name: botBoxDraftsKey(ACCOUNT_A) });
    void bots.persist.rehydrate();
    const { revision } = await main.service.clear({ requestId: "clear" });
    await main.service.setItem({
      requestId: "sibling-box-after-the-clear",
      id: { key: "traycer-gui-app:bot-box-drafts-by-account", accountId: null },
      clearRevision: revision,
      edit: {
        version: 1,
        fields: [],
        operation: {
          kind: "bot-box-write",
          account: ACCOUNT_A,
          forgetBots: [],
          boxes: [
            {
              botId: BOT,
              key: ANCHOR,
              next: JSON.stringify({
                text: "written after the clear",
                content: null,
                seedId: 0,
                replyTo: null,
              }),
              when: { kind: "always" },
            },
          ],
        },
      },
    });

    await late.attach();
    await vi.waitFor(() => {
      expect(bots.getState().ownDraftsRead).toBe(true);
    });
    expect(bots.getState().threadBoxes[BOT]?.[ANCHOR]?.text).toBe(
      "written after the clear",
    );
  });

  it("drops what a window held through a clear its retry snapshot tells it of first, and applies that clear once", async () => {
    await typeThroughClearBeforeAttach("snapshot first");
  });

  it("drops what a window held through a clear whose notice comes before its retry, and applies that clear once", async () => {
    await typeThroughClearBeforeAttach("notice first");
  });

  it("drops what a window held through a clear whose admission it read before its retry snapshot", async () => {
    const main = await launchMain();
    let answerAdmission = (): void => {
      throw new Error("no admission read is waiting");
    };
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
      const read = bridge.admission.bind(bridge);
      bridge.admission = () =>
        new Promise((resolve) => {
          answerAdmission = () => resolve(read());
        });
    });
    const preferences = await import("@/lib/persist/preference-storage");
    late.window.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("before the clear"), null);

    const { revision } = await main.service.clear({ requestId: "clear" });
    answerAdmission();
    await vi.waitFor(() => {
      expect(preferences.desktopWriteAdmission()?.clearRevision).toBe(revision);
    });
    await late.attach();
    late.bridge.releaseCleared();
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toBeUndefined();
  });

  it("keeps what a window reloaded after a clear types before its retry attaches", async () => {
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    await main.service.clear({ requestId: "clear" });

    const reloaded = await openDraftWindowLateAttach(
      main,
      "w2",
      () => undefined,
    );
    reloaded.window.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("typed after the reload"), null);
    await reloaded.attach();
    expect(composerText(reloaded.window, ADDRESS)).toEqual(
      doc("typed after the reload"),
    );
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, ADDRESS)).toEqual(
      doc("typed after the reload"),
    );
  });

  it("empties a window's open composer at once, so its next keystroke brings nothing back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const { useChatComposerDraft } =
      await import("@/components/chat/composer/use-chat-composer-draft");
    const { createFakeComposerPromptEditorHandle, EMPTY_COMPOSER_DOC } =
      await import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures");
    sibling.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("before"), null);
    const editor = createFakeComposerPromptEditorHandle({
      ready: true,
      content: doc("before"),
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: null,
    });
    const view = renderHook(() =>
      useChatComposerDraft({
        address: ADDRESS,
        hostId: "host-1",
        editorRef: editor.editorRef,
        editorReadyTick: 0,
        chatTitle: null,
        epicTitle: null,
      }),
    );

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    expect(view.result.current.draftHasText).toBe(false);
    view.unmount();
  });

  it("empties an open composer once at a clear the retried open's snapshot tells its window of before the notice", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", (bridge) => {
      bridge.holdCleared = true;
    });
    const { editor, view, EMPTY_COMPOSER_DOC } = await renderLateComposer(late);

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
      await late.attach();
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    act(() => {
      late.bridge.releaseCleared();
    });

    expect(editor.resetContent).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("empties an open composer once for its own clear, which both its reply and the broadcast name", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", () => undefined);
    const { editor, view } = await renderLateComposer(late);
    await act(async () => {
      await late.attach();
    });
    const preferences = await import("@/lib/persist/preference-storage");

    await act(async () => {
      preferences.applyDesktopClear(await preferences.requestDesktopClear());
    });

    expect(preferences.appliedClearCount()).toBe(1);
    expect(editor.resetContent).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("keeps an open composer when its window first learns the clear revision, and empties it at the next clear", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", () => undefined);
    const { editor, view, EMPTY_COMPOSER_DOC } = await renderLateComposer(late);

    await act(async () => {
      await late.attach();
    });
    expect(editor.resetContent).not.toHaveBeenCalled();

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    view.unmount();
  });

  it("empties an open composer at a clear whose notice comes before its window's preferences first open", async () => {
    const main = await launchMain();
    const late = await openDraftWindowLateAttach(main, "w2", () => undefined);
    const { editor, view, EMPTY_COMPOSER_DOC } = await renderLateComposer(late);

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });

    await act(async () => {
      await late.attach();
    });
    expect(editor.resetContent).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("applies the first replacement of a chat's draft after the clear", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const { useChatComposerDraft } =
      await import("@/components/chat/composer/use-chat-composer-draft");
    const { createFakeComposerPromptEditorHandle } =
      await import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures");
    const editor = createFakeComposerPromptEditorHandle({
      ready: true,
      content: doc("before"),
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: null,
    });
    const view = renderHook(() =>
      useChatComposerDraft({
        address: ADDRESS,
        hostId: "host-1",
        editorRef: editor.editorRef,
        editorReadyTick: 0,
        chatTitle: null,
        epicTitle: null,
      }),
    );
    const drafts = sibling.composer.useComposerDraftStore;
    act(() => {
      drafts.getState().replaceDraft(ADDRESS, doc("before"), null);
    });

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    act(() => {
      drafts.getState().replaceDraft(ADDRESS, doc("after"), null);
    });
    expect(editor.syncContent).toHaveBeenLastCalledWith(doc("after"), null);
    view.unmount();
  });

  it("ends a read of a box the clear removed, whose image arrives after it, with no box", async () => {
    window.localStorage.setItem(
      `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`,
      JSON.stringify({
        state: {
          threadBoxes: {
            [BOT]: {
              [ANCHOR]: {
                text: "see",
                content: imageDoc(IMAGE_HASH, "w2"),
                seedId: 0,
                replyTo: null,
              },
            },
          },
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const imageStore = await import("@/lib/composer/landing-image-store");
    const image = Promise.withResolvers<undefined>();
    const imageAsked = Promise.withResolvers<undefined>();
    vi.spyOn(imageStore, "getImageBytes").mockImplementation(() => {
      imageAsked.resolve(undefined);
      return image.promise;
    });
    const read = readAccountBoxes(sibling, ACCOUNT_A);
    await imageAsked.promise;

    await main.service.clear({ requestId: "clear" });
    image.resolve(undefined);
    await read;
    const store = sibling.bots.useBotDraftsStore.getState();
    expect(store.threadBoxes).toEqual({});
    expect(store.boxesReading).toEqual({});

    await typeInBoxAt(sibling, ANCHOR, "typed after the clear");
    await main.flush();
    const next = await relaunchAfterChromiumLoss(main, "w1");
    const boxes = await readAccountBoxes(next.window, ACCOUNT_A);
    expect(boxes[BOT]?.[ANCHOR]?.text).toBe("typed after the clear");
  });
});
