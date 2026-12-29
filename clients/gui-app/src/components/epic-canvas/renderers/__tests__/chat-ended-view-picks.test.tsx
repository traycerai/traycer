/**
 * The ended view of a new task's first chat: the picker a button leaves open,
 * and the computer picked for its box.
 */
// Load the shared boundary mocks before importing the components under test.
import {
  CHAT_ID,
  INSTANCE_ID,
  TASK_KEY,
  PIN_KEY,
  NODE,
  tileTree,
  open,
  editor,
  endedEditor,
  draftText,
  closeHostList,
  refuse,
  cancelMessage,
  addTab,
  openInOtherTab,
  noPick,
} from "@/components/epic-canvas/renderers/__tests__/chat-ended-view-fixture";
import {
  NEW_TARGET,
  SANDBOX_HOST,
  TASK_PIN_HOST,
  answerHost,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";

import {
  type RenderResult,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ReactNode } from "react";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { registerActiveModelPicker } from "@/lib/commands/active-model-picker-registry";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatOpeningTileRef } from "@/stores/epics/canvas/types";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import {
  readOpeningSend,
  recordOpeningSend,
  showOpeningNewBot,
} from "@/stores/sandboxes/opening-send-store";

describe("the control a button that ended the start leaves open", () => {
  async function chooseAnotherHost(): Promise<void> {
    await refuse({ kind: "shape" });
    fireEvent.click(
      await screen.findByTestId("sandbox-refusal-choose-another-host"),
    );
  }

  it("Use another host: the host list", async () => {
    noPick();
    open(null);

    await chooseAnotherHost();
    await endedEditor();

    await closeHostList();
  });

  it("Use another host, then the tile closed: the next New bot box opens with the list closed", async () => {
    noPick();
    const { tile } = open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
      </EpicSurfaceActiveContext>,
    );
    await chooseAnotherHost();
    await endedEditor();
    await screen.findByTestId("settings-host-switcher-list");

    act(() =>
      useEpicCanvasStore
        .getState()
        .closeCanvasTab("tab-1", "pane-1", INSTANCE_ID),
    );
    tile.unmount();
    act(() => {
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
    });
    await editor();

    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
  });

  it("Use a named computer: that computer picked, the list closed and the caret in the box", async () => {
    open(null);

    await chooseAnotherHost();
    // Whatever the box held for this task before the message is back.
    noPick();
    const box = await endedEditor();

    // The message that came back occupies the draft, so the pick is the draft's.
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
  });

  it("Use a computer that died before the message was back: the host list, and no other pick", async () => {
    open(null);

    await chooseAnotherHost();
    noPick();
    const authority = mountTestSelectionAuthority({
      accountId: "user-1",
      hosts: [
        {
          hostId: TASK_PIN_HOST,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
    });
    authority.goCold(TASK_PIN_HOST);
    await endedEditor();

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
    await closeHostList();
  });

  it("Change shape or region: the sandbox it asked for staged, with its shape sheet open", async () => {
    open(null);
    await refuse({ kind: "shape" });

    fireEvent.click(await screen.findByTestId("sandbox-refusal-change-shape"));
    await endedEditor();

    expect(readStagedSandbox(TASK_KEY)?.target).toEqual(NEW_TARGET);
    expect(await screen.findByTestId("sandbox-shape-sheet")).toBeTruthy();
  });

  /** The New bot box's model picker, which this file's toolbar mock leaves out. */
  function modelPicker() {
    const openForHarness = vi.fn<(harnessId: string) => void>();
    onTestFinished(
      registerActiveModelPicker({
        toggle: () => undefined,
        openForHarness,
        getSurfaceKey: () => TASK_KEY,
        getSelectionSummary: () => null,
      }),
    );
    return openForHarness;
  }

  async function chooseModel(): Promise<void> {
    await refuse({ kind: "no-provider" });
    fireEvent.click(await screen.findByTestId("sandbox-refusal-choose-model"));
  }

  it("Choose a model: the model picker opens once, not again after another tab", async () => {
    answerHost(SANDBOX_HOST, { harnesses: [], providers: [] });
    const opened = modelPicker();
    const { client, tile } = open(null);

    await chooseModel();
    await endedEditor();
    expect(opened.mock.calls).toEqual([["traycer"]]);

    tile.rerender(tileTree(client, NODE, false));
    tile.rerender(tileTree(client, NODE, true));
    await editor();

    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("Choose a model in another tab: the dialog there opens the models, and the tile's box does not", async () => {
    answerHost(SANDBOX_HOST, { harnesses: [], providers: [] });
    const opened = modelPicker();
    const showTile = openInOtherTab(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );

    await chooseModel();
    await screen.findByRole("dialog");
    await editor();
    expect(opened.mock.calls).toEqual([["traycer"]]);
    act(() => useNewConversationModalOpenStore.getState().close());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    showTile();
    await endedEditor();

    expect(opened).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "closed before its list was opened",
      () => useNewConversationModalOpenStore.getState().close(),
    ],
    [
      "taken by another task",
      () =>
        useNewConversationModalOpenStore.getState().open({
          epicId: "epic-2",
          tabId: "tab-2",
          placement: null,
          parentId: null,
          hostId: null,
        }),
    ],
  ])(
    "Use another host in another tab, the dialog there %s: the next box opens with the list closed",
    async (_name, leave) => {
      noPick();
      const showTile = openInOtherTab(null);
      await refuse({ kind: "shape" });
      fireEvent.click(
        await screen.findByTestId("sandbox-refusal-choose-another-host"),
      );
      await waitFor(() =>
        expect(
          useNewConversationModalOpenStore.getState().request,
        ).toMatchObject({ tabId: "tab-2" }),
      );

      act(leave);
      showTile();
      await endedEditor();

      expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
    },
  );

  it("Use another host, then another tab: the list is closed on the way back", async () => {
    noPick();
    const { client, tile } = open(null);
    await refuse({ kind: "shape" });
    fireEvent.click(
      await screen.findByTestId("sandbox-refusal-choose-another-host"),
    );
    await endedEditor();
    await screen.findByTestId("settings-host-switcher-list");

    tile.rerender(tileTree(client, NODE, false));
    tile.rerender(tileTree(client, NODE, true));
    await editor();

    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
  });
});

describe("the computer picked for an empty ended box", () => {
  async function startEmptyBoxWithPick(around: ReactNode) {
    noPick();
    const view = open(around);
    await cancelMessage();
    await endedEditor();
    // Clearing the returned message and settings leaves the box truly empty
    // (no text, settings or folders) so `pickNewBotHost` stores the pick on `PIN_KEY`.
    act(() =>
      useNewConversationModalStore.getState().clearDraft("epic-1", null),
    );
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toBeUndefined();
    return view;
  }

  function closeTile(
    tile: RenderResult,
    paneId: string,
    instanceId: string,
  ): void {
    act(() =>
      useEpicCanvasStore.getState().closeCanvasTab("tab-1", paneId, instanceId),
    );
    tile.unmount();
  }

  function closeTaskTab(tile: RenderResult): void {
    act(() => useEpicCanvasStore.getState().closeTab("tab-1"));
    tile.unmount();
  }

  it("keeps the picked computer across switching to another tab and back when the box is empty", async () => {
    const { client, tile } = await startEmptyBoxWithPick(null);

    tile.rerender(tileTree(client, NODE, false));
    await waitFor(() =>
      expect(screen.queryByTestId("composer-editor")).toBeNull(),
    );
    tile.rerender(tileTree(client, NODE, true));
    await editor();

    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
  });

  it("drops the picked computer when the empty ended tile is closed", async () => {
    const { tile } = await startEmptyBoxWithPick(null);

    closeTile(tile, "pane-1", INSTANCE_ID);

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
  });

  it("keeps the picked computer when the empty ended tile closes while the task's New bot dialog is open", async () => {
    addTab();
    const { tile } = await startEmptyBoxWithPick(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    await screen.findByRole("dialog");

    closeTile(tile, "pane-1", INSTANCE_ID);

    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
  });

  it("keeps the draft's picked computer when the ended tile closes with a returned message", async () => {
    noPick();
    const { tile } = open(null);
    await cancelMessage();
    await endedEditor();

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });

    closeTile(tile, "pane-1", INSTANCE_ID);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });
  });

  it("keeps the picked computer when the task's New bot dialog opens and closes while the empty ended tile is open", async () => {
    addTab();
    await startEmptyBoxWithPick(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    const dialog = await screen.findByTestId(
      "epic-sidebar-new-conversation-modal",
    );
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-new-conversation-modal"),
      ).toBeNull(),
    );
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();

    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
  });

  it("keeps the picked computer while a second ended tile stays open, and drops it once the second closes too", async () => {
    const { client, tile } = await startEmptyBoxWithPick(null);
    const secondSendId = "send-2";
    const secondChatId = pendingSandboxSendChatId(secondSendId);
    const secondNode: ChatOpeningTileRef = {
      type: "chat-opening",
      id: secondChatId,
      instanceId: "opening-tile-2",
      name: "New chat",
      hostId: UNKNOWN_HOST_PLACEHOLDER,
    };
    act(() => {
      useEpicCanvasStore.getState().openTileInTab("tab-1", secondNode);
      recordOpeningSend({
        sendId: secondSendId,
        epicId: "epic-1",
        instanceId: secondNode.instanceId,
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        createdAt: 2_000,
        typed: null,
        selection: null,
      });
      showOpeningNewBot(secondChatId, {
        epicId: "epic-1",
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
    });
    const secondTile = render(tileTree(client, secondNode, true));

    closeTile(tile, "pane-1", INSTANCE_ID);
    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );

    closeTile(secondTile, "pane-1", secondNode.instanceId);
    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
  });

  it("drops the picked computer when its task tab is closed, and keeps the opening record for when the tab reopens", async () => {
    const { client, tile } = await startEmptyBoxWithPick(null);

    closeTaskTab(tile);

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
    expect(readOpeningSend(CHAT_ID)).not.toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain("tab-1");

    let reopenedTabId = "";
    act(() => {
      reopenedTabId = useEpicCanvasStore
        .getState()
        .resolveTargetTabForEpic("epic-1", undefined);
    });
    expect(reopenedTabId).toBe("tab-1");
    expect(useEpicCanvasStore.getState().openTabOrder).toContain("tab-1");
    const canvas = useEpicCanvasStore.getState().canvasByTabId[reopenedTabId];
    const reopenedNode = canvas?.tilesByInstanceId[INSTANCE_ID];
    if (reopenedNode?.type !== "chat-opening")
      throw new Error("expected the opening tile in the reopened tab");

    render(tileTree(client, reopenedNode, true));
    await endedEditor();
  });

  it("drops a computer picked in the task's empty New bot dialog when the ended tile sits in a closed task tab", async () => {
    noPick();
    addTab();
    const { tile } = open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );
    await cancelMessage();
    await endedEditor();
    act(() =>
      useNewConversationModalStore.getState().clearDraft("epic-1", null),
    );

    closeTaskTab(tile);

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    const dialog = await screen.findByTestId(
      "epic-sidebar-new-conversation-modal",
    );
    fireEvent.click(
      await within(dialog).findByTestId("settings-host-switcher"),
    );
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-new-conversation-modal"),
      ).toBeNull(),
    );

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
  });

  it("keeps the draft's picked computer and text when its task tab closes with text in the box", async () => {
    noPick();
    const { tile } = open(null);
    await cancelMessage();
    await endedEditor();
    const textBefore = draftText();
    expect(textBefore).toContain("fix the login bug");

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });

    closeTaskTab(tile);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });
    expect(draftText()).toBe(textBefore);
  });
});
