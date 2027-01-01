import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  BOUND_TO_A,
  LOCAL_PICK,
  QUEUE_ITEM_ID,
  QUEUED_CONTENT,
  chatHarness,
  cleanUpQueueEditTileTest,
  editingPillQueueItemId,
  hostState,
  chatIsClassic,
  pickInEdit,
  queuedPromptItem,
  renderChatTile,
  toastTitles,
  waitForChatTileLoaded,
} from "./chat-tile-queue-edit-harness";
import * as toolbarStoreHook from "@/components/home/hooks/use-composer-toolbar-store";
import type {
  HarnessOption,
  ModelOption,
} from "@/components/home/data/landing-options";
import type {
  ComposerToolbarCatalog,
  ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import {
  composerText,
  draftText,
  resetQueueEditRowTile,
  typeAtEnd,
} from "./chat-tile-queue-edit-row-test-support";
import { drawQueueAsRows } from "./queue-rows-test-support";

// Which queued row a pencil press leaves in the composer while an edit is open.

beforeEach(drawQueueAsRows);

beforeEach(resetQueueEditRowTile);
afterEach(cleanUpQueueEditTileTest);

describe("chat-tile: pressing a pencil while a queued message is being edited", () => {
  async function renderTwoRows(): Promise<void> {
    chatIsClassic(true);
    hostState.boundFolder = BOUND_TO_A;
    chatHarness.teardown();
    chatHarness.install("owner", [
      queuedPromptItem(QUEUE_ITEM_ID, QUEUED_CONTENT),
      queuedPromptItem("queue-other", {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "other row" }] },
        ],
      }),
    ]);
    renderChatTile();
    await waitForChatTileLoaded();
  }

  async function beginFirstRowEdit(): Promise<void> {
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Edit queued message",
      })[0],
    );
    await waitFor(() => {
      expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    });
  }

  it("keeps the same row's pencil silent while an edit is active", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[0],
    );

    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(composerText()).toContain("edited queue item changed");
    expect(toastTitles()).toEqual([]);
  });

  it("refuses a different row during active typing without replacing or cancelling the edit", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );

    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(composerText()).toBe("edited queue item changed");
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });

  it("does not replay a pencil press after Cancel ends the edit", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];

    fireEvent.keyDown(otherPencil, { key: "Enter" });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel queued message editing" }),
    );
    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );

    expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
  });

  it("returns keyboard refusal focus to the active composer", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];
    const editor = screen.getByTestId("composer-editor");

    act(() => otherPencil.focus());
    fireEvent.keyDown(otherPencil, { key: "Enter" });
    fireEvent.click(otherPencil);

    await waitFor(() => expect(document.activeElement).toBe(editor));
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
  });

  it("refuses a switch after only the queued message's folder choice changed", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    pickInEdit(LOCAL_PICK);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );

    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });

  it("refuses a switch while a provider choice awaits its catalog, then allows one during a plain refresh", async () => {
    const captured: { current: ComposerToolbarStore | null } = {
      current: null,
    };
    const originalUseComposerToolbarStore =
      toolbarStoreHook.useComposerToolbarStore;
    const spy = vi
      .spyOn(toolbarStoreHook, "useComposerToolbarStore")
      .mockImplementation((...args) => {
        const store = originalUseComposerToolbarStore(...args);
        captured.current = store;
        return store;
      });
    try {
      await renderTwoRows();
      await beginFirstRowEdit();
      const toolbarStore = captured.current;
      if (toolbarStore === null)
        throw new Error("expected the tile's toolbar store");
      const store = toolbarStore.getState();
      const harness = (id: "claude" | "codex"): HarnessOption => ({
        id,
        label: id === "claude" ? "Claude" : "Codex",
        enabled: true,
        available: true,
        error: null,
        modes: ["gui", "tui"],
        requiresApiKey: false,
        supportedPermissionModes: ["supervised", "full_access"],
        nativeAutoJudge: false,
        availabilityPending: false,
      });
      const model = (
        harnessId: "claude" | "codex",
        slug: string,
      ): ModelOption => ({
        harnessId,
        slug,
        label: slug,
        description: null,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [
          { id: "medium", label: "Medium", description: null },
        ],
        defaultServiceTier: null,
        supportedServiceTiers: [],
        metadata: {},
      });
      const claudeModel = model("claude", "claude-sonnet");
      const codexModel = model("codex", "gpt-5.5");
      const knownCatalog: ComposerToolbarCatalog = {
        ...store.catalog,
        harnesses: [harness("claude"), harness("codex")],
        modelsHarnessId: "claude",
        modelsProfileId: null,
        models: [claudeModel, codexModel],
        modelsLoaded: true,
        modelsFailed: false,
        keepsUnavailablePick: false,
      };
      act(() => {
        store.setCatalog(knownCatalog);
      });
      const loadingCodexCatalog: ComposerToolbarCatalog = {
        ...knownCatalog,
        modelsHarnessId: "codex",
        models: [],
        modelsLoaded: false,
      };
      act(() => {
        store.setCatalog(loadingCodexCatalog);
        store.applyComposerSelection({
          selection: { harnessId: "codex", modelSlug: "", profileId: null },
          reasoning: store.values.reasoning,
          serviceTier: store.values.serviceTier,
        });
      });
      expect(toolbarStore.getState().pendingSettingsEmit).toBe(true);

      fireEvent.click(
        screen.getAllByRole("button", { name: "Edit queued message" })[1],
      );
      expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
      expect(composerText()).toContain("edited queue item");
      expect(toolbarStore.getState().pendingSettingsEmit).toBe(true);
      expect(toolbarStore.getState().values.selection.harnessId).toBe("codex");
      expect(toastTitles()).toEqual([
        "Finish editing the queued message first.",
      ]);

      act(() => {
        toolbarStore.getState().setCatalog({
          ...loadingCodexCatalog,
          models: [codexModel],
          modelsLoaded: true,
        });
      });
      expect(toolbarStore.getState().pendingSettingsEmit).toBe(false);
      expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
      expect(composerText()).toContain("edited queue item");

      act(() => {
        toolbarStore.getState().setCatalog(knownCatalog);
        toolbarStore.getState().applyComposerSelection({
          selection: {
            harnessId: "claude",
            modelSlug: claudeModel.slug,
            profileId: null,
          },
          reasoning: store.values.reasoning,
          serviceTier: store.values.serviceTier,
        });
      });
      expect(toolbarStore.getState().pendingSettingsEmit).toBe(false);
      act(() => {
        toolbarStore.getState().setCatalog({
          ...knownCatalog,
          modelsLoaded: false,
        });
      });
      expect(toolbarStore.getState().pendingSettingsEmit).toBe(false);

      fireEvent.click(
        screen.getAllByRole("button", { name: "Edit queued message" })[1],
      );
      await waitFor(() => expect(editingPillQueueItemId()).toBe("queue-other"));
      expect(toastTitles()).toEqual([
        "Finish editing the queued message first.",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("allows a fresh switch after Cancel ends a refused edit", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await typeAtEnd(" changed");
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];

    fireEvent.click(otherPencil);
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel queued message editing" }),
    );
    fireEvent.click(otherPencil);

    await waitFor(() => expect(editingPillQueueItemId()).toBe("queue-other"));
  });

  it("keeps an empty correction on the same row and refuses a different row", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await waitFor(() => expect(composerText()).toContain("edited queue item"));
    const editable = screen.getByTestId("composer-editor");
    act(() => {
      editable.textContent = "";
    });
    await waitFor(() => expect(draftText()).toBe(""));

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[0],
    );
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(draftText()).toBe("");
    expect(toastTitles()).toEqual([]);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Edit queued message" })[1],
    );
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(draftText()).toBe("");
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });

  it("preserves pointer focus and selection and refuses a switch during composition", async () => {
    await renderTwoRows();
    await beginFirstRowEdit();
    await waitFor(() => expect(composerText()).toContain("edited queue item"));
    const editor = screen.getByTestId("composer-editor");
    const text = editor.querySelector("p")?.firstChild;
    if (text === null || text === undefined || text.nodeType !== Node.TEXT_NODE)
      throw new Error("expected the queued message text node");
    act(() => {
      editor.focus();
      document.getSelection()?.collapse(text, 3);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await waitFor(() => {
      expect(document.getSelection()?.anchorNode).toBe(text);
      expect(document.getSelection()?.anchorOffset).toBe(3);
    });
    fireEvent.compositionStart(editor);
    const selectedNode = document.getSelection()?.anchorNode;
    const selectedOffset = document.getSelection()?.anchorOffset;
    const otherPencil = screen.getAllByRole("button", {
      name: "Edit queued message",
    })[1];

    const pointerDown = fireEvent.pointerDown(otherPencil, {
      pointerType: "mouse",
    });
    fireEvent.click(otherPencil);

    expect(pointerDown).toBe(false);
    expect(document.activeElement).toBe(editor);
    expect(document.getSelection()?.anchorNode).toBe(selectedNode);
    expect(document.getSelection()?.anchorOffset).toBe(selectedOffset);
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
    expect(draftText()).toBe("edited queue item");
    expect(toastTitles()).toEqual(["Finish editing the queued message first."]);
  });
});
