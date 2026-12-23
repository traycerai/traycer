import {
  ADDRESS,
  doc,
  launchMain,
  openDraftWindow,
  BEFORE_CLEAR,
  temporaryDirectories,
  openWindowFile,
} from "./durable-drafts.fixture";
import "fake-indexeddb/auto";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import { draftTestWritePress } from "@/lib/drafts/__tests__/draft-test-request-methods";

describe("Clear local app state", () => {
  it("empties every window's landing drafts and removes them from main's copy of the window", async () => {
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    const landing = await import("@/stores/home/landing-draft-store");
    const removed: string[] = [];
    landing.setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        for (const edit of patch.landingDraftEdits ?? [])
          if (edit.kind === "remove") removed.push(edit.draftId);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const draftId = landing.useLandingDraftStore.getState().createDraft(null);

    await main.service.clear({ requestId: "clear" });
    expect(landing.useLandingDraftStore.getState().drafts).toEqual([]);
    expect(removed).toEqual([draftId]);
    landing.setLandingDraftDesktopProjectionBridge(null);
  });

  it("refuses the undo of a draft deleted before the clear", async () => {
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    const actions = await import("@/lib/drafts/draft-inventory-actions");
    const newChats = (
      await import("@/stores/epics/new-conversation-modal-store")
    ).useNewConversationModalStore;
    const landing = (await import("@/stores/home/landing-draft-store"))
      .useLandingDraftStore;
    newChats.getState().setContent("epic-1", doc("new agent"));
    const newChat = actions.deleteNewChatDraftRow(
      {
        epicId: "epic-1",
        draftId:
          newChats.getState().draftPatchesByEpicId["epic-1"]?.draftId ?? "",
        ownerHostId: null,
      },
      null,
      draftTestWritePress(),
    );
    const landingId = landing.getState().createDraft(null);
    const landingDraft = landing
      .getState()
      .drafts.find((draft) => draft.id === landingId);
    if (landingDraft === undefined) throw new Error("no landing draft");
    const landingRow = actions.deleteLandingDraftRow(landingDraft, null, null);
    if (!newChat.deleted || !landingRow.deleted) throw new Error("not deleted");

    await main.service.clear({ requestId: "clear" });
    expect(newChat.undo?.(draftTestWritePress())).toBe(false);
    expect(landingRow.undo?.(draftTestWritePress())).toBe(false);
    expect(newChats.getState().draftPatchesByEpicId).toEqual({});
    expect(landing.getState().drafts).toEqual([]);
  });

  it("empties an open composer that renders after the clear's admission and before its notice", async () => {
    const main = await launchMain();
    vi.resetModules();
    Reflect.set(globalThis, "runnerHost", { windows: { windowId: "w2" } });
    const entry = await import("../../../../preferences");
    const bridge = main.openWindow("w2");
    bridge.holdCleared = true;
    await entry.openDesktopPreferences(bridge);
    const { useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const { useChatComposerDraft } =
      await import("@/components/chat/composer/use-chat-composer-draft");
    const { createFakeComposerPromptEditorHandle, EMPTY_COMPOSER_DOC } =
      await import("@/components/chat/composer/__tests__/composer-prompt-editor-handle-fixtures");
    useComposerDraftStore.getState().setSnapshot(ADDRESS, doc("before"), null);
    const editor = createFakeComposerPromptEditorHandle({
      ready: true,
      content: doc("before"),
      selection: null,
      isEmpty: false,
      onFocus: null,
      onClear: null,
    });
    const view = renderHook(
      (chatTitle: string) =>
        useChatComposerDraft({
          address: ADDRESS,
          followsStoredDraft: true,
          hostId: "host-1",
          editorRef: editor.editorRef,
          editorReadyTick: 0,
          chatTitle,
          epicTitle: null,
        }),
      { initialProps: "before" },
    );

    await act(async () => {
      await main.service.clear({ requestId: "clear" });
    });
    view.rerender("rendered in the gap");
    act(() => {
      bridge.releaseCleared();
    });
    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(editor.resetContent).toHaveBeenLastCalledWith(EMPTY_COMPOSER_DOC, {
      from: 1,
      to: 1,
    });
    view.unmount();
  });

  it("clears every window's landing drafts in main, so a late projection, a late write or a reopen brings none back", async () => {
    vi.useRealTimers();
    const main = await launchMain();
    await openDraftWindow(main, "w2");
    const landing = await import("@/stores/home/landing-draft-store");
    const { disk, windows } = await openWindowFile(main);
    await windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
      activeLandingDraftId: BEFORE_CLEAR.id,
    });
    // Read before the clear, delivered after it, to a window that has not
    // taken its first projection yet.
    const late = windows.landingProjection("w2");

    await main.service.clear({ requestId: "clear" });
    landing.applyLandingDraftDesktopProjection(late);
    expect(landing.useLandingDraftStore.getState().drafts).toEqual([]);
    // A write the window made before it heard the clear lands after it.
    await windows.update("w2", {
      landingDraftEdits: [
        {
          kind: "create",
          draft: { ...BEFORE_CLEAR, id: "in-flight" },
          clearRevision: 0,
        },
      ],
    });
    expect(windows.get("w2").landingDrafts).toEqual([]);
    // So does a whole list from a window that predates the edits, after the
    // window started a draft: neither the old text nor the new draft moves.
    const after = { ...BEFORE_CLEAR, id: "after-clear", settings: null };
    await windows.update("w2", {
      landingDraftEdits: [
        {
          kind: "create",
          draft: after,
          clearRevision:
            windows.landingProjection("w2").landingClearRevision ?? 0,
        },
      ],
      activeLandingDraftId: after.id,
    });
    await windows.update("w2", {
      landingDrafts: [BEFORE_CLEAR],
      activeLandingDraftId: BEFORE_CLEAR.id,
    });
    expect(windows.get("w2")).toMatchObject({
      landingDrafts: [after],
      activeLandingDraftId: after.id,
    });
    await disk.flush();

    const reopened = await openWindowFile(main);
    expect(reopened.windows.get("w2").landingDrafts).toEqual([after]);
  });

  it("brings no landing draft back after a crash before the clear's own write reached the window file", async () => {
    vi.useRealTimers();
    const main = await launchMain();
    const { disk, windows, filePath } = await openWindowFile(main);
    await windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    const beforeClear = await readFile(filePath, "utf8");

    await main.service.clear({ requestId: "clear" });
    const after = { ...BEFORE_CLEAR, id: "after-clear" };
    await windows.update("w2", {
      landingDraftEdits: [
        {
          kind: "create",
          draft: after,
          clearRevision:
            windows.landingProjection("w2").landingClearRevision ?? 0,
        },
      ],
    });
    await disk.flush();
    expect(
      (await openWindowFile(main)).windows.get("w2").landingDrafts,
    ).toEqual([{ ...after, settings: null }]);

    // The window file as a crash right after the ledger took the clear left it.
    await writeFile(filePath, beforeClear);
    const relaunched = await openWindowFile(main);
    expect(relaunched.windows.get("w2").landingDrafts).toEqual([]);
  });

  it("brings no landing draft back from a window file that could not be read at the clear", async () => {
    vi.useRealTimers();
    const main = await launchMain();
    const first = await openWindowFile(main);
    await first.windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    const beforeClear = await readFile(first.filePath, "utf8");
    // The next launch cannot read the file: a temporaryDirectories.preferences holds its name.
    await rm(first.filePath);
    await mkdir(first.filePath);
    const { disk, windows } = await openWindowFile(main);
    expect(disk.loadedAuthoritatively()).toBe(false);

    await main.service.clear({ requestId: "clear" });
    await rm(first.filePath, { recursive: true });
    await writeFile(first.filePath, beforeClear);
    await windows.update("w3", { activeRoute: "/" });
    await disk.flush();
    expect(windows.get("w2").landingDrafts).toEqual([]);
    expect(
      (await openWindowFile(main)).windows.get("w2").landingDrafts,
    ).toEqual([]);
  });

  it("adds the drafts main lets back after an unreadable ledger, and keeps what the window typed since", async () => {
    vi.useRealTimers();
    const { PerWindowState } =
      await import("../../../../../desktop/src/electron-main/windows/per-window-state");
    const { DesktopStateStore } =
      await import("../../../../../desktop/src/electron-main/windows/desktop-state-store");
    temporaryDirectories.windows = await mkdtemp(
      join(tmpdir(), "traycer-windows-"),
    );
    const filePath = join(temporaryDirectories.windows, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const earlier = new DesktopStateStore({ filePath, logger });
    await earlier.load();
    await new PerWindowState(earlier).update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    // The next launch cannot read the ledger yet.
    let fence: { generation: number; cutoff: number } | null = null;
    const ledgerListeners = new Set<(change: { kind: string }) => void>();
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    disk.bindClearFence({
      clearFence: () => fence,
      onChange: (listener) => {
        ledgerListeners.add(listener);
        return () => {
          ledgerListeners.delete(listener);
        };
      },
    });
    const windows = new PerWindowState(disk);
    vi.resetModules();
    const landing = await import("@/stores/home/landing-draft-store");
    landing.setLandingDraftDesktopProjectionBridge({
      update: async (patch) => {
        await windows.update("w2", patch).catch(() => undefined);
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    try {
      landing.applyLandingDraftDesktopProjection(
        windows.landingProjection("w2"),
      );
      const live = landing.useLandingDraftStore.getState().createDraft(null);
      landing.useLandingDraftStore
        .getState()
        .setDraftContent(live, doc("typed"), null);
      const delivered: DesktopPerWindowSnapshot[] = [];
      windows.on("change", ({ snapshot }) => delivered.push(snapshot));
      fence = { generation: 2, cutoff: 0 };
      for (const listener of ledgerListeners)
        listener({ kind: "ledger-ready" });
      const restore = delivered.at(-1);
      if (restore === undefined) throw new Error("main sent no restore");

      // The window types on before the restore reaches it.
      landing.useLandingDraftStore
        .getState()
        .setDraftContent(live, doc("typed more"), null);
      landing.applyLandingDraftDesktopProjection(restore);
      const state = landing.useLandingDraftStore.getState();
      expect(state.drafts.map(({ id }) => id)).toEqual([live, BEFORE_CLEAR.id]);
      expect(state.drafts[0]?.content).toEqual(doc("typed more"));
      expect(state.activeDraftId).toBe(live);
    } finally {
      landing.setLandingDraftDesktopProjectionBridge(null);
      await disk.flush().catch(() => undefined);
    }
  });

  it("puts back no landing draft from a window that takes a projection of the clear before its notice", async () => {
    const main = await launchMain();
    vi.resetModules();
    Reflect.set(globalThis, "runnerHost", { windows: { windowId: "w2" } });
    const entry = await import("../../../../preferences");
    const bridge = main.openWindow("w2");
    await entry.openDesktopPreferences(bridge);
    const landing = await import("@/stores/home/landing-draft-store");
    const { PerWindowState } =
      await import("../../../../../desktop/src/electron-main/windows/per-window-state");
    const windows = new PerWindowState(null);
    main.attachSavedLandingWindows(windows, null);
    landing.setLandingDraftDesktopProjectionBridge({
      update: async (patch) => {
        await windows.update("w2", patch);
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    await windows.update("w2", {
      landingDraftEdits: [
        { kind: "create", draft: BEFORE_CLEAR, clearRevision: 0 },
      ],
    });
    landing.applyLandingDraftDesktopProjection(windows.landingProjection("w2"));
    expect(
      landing.useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toEqual([BEFORE_CLEAR.id]);

    bridge.holdCleared = true;
    await main.service.clear({ requestId: "clear" });
    landing.applyLandingDraftDesktopProjection(windows.landingProjection("w2"));
    expect(landing.useLandingDraftStore.getState().drafts).toEqual([]);
    expect(windows.get("w2").landingDrafts).toEqual([]);

    // What the window types next survives the clear's notice.
    landing.useLandingDraftStore.getState().createDraft(null);
    bridge.releaseCleared();
    await vi.advanceTimersByTimeAsync(0);
    expect(landing.useLandingDraftStore.getState().drafts).toHaveLength(1);
    landing.setLandingDraftDesktopProjectionBridge(null);
  });
});
