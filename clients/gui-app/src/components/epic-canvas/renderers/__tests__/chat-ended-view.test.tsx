/** The ended view of a new task's first chat: the message, its box and sending again. */
// Load the shared boundary mocks before importing the components under test.
import {
  CHAT_ID,
  INSTANCE_ID,
  TASK_KEY,
  PIN_KEY,
  TYPED,
  NODE,
  newClient,
  tileTree,
  driverTree,
  open,
  editor,
  endedEditor,
  draftText,
  refuse,
  cancelMessage,
  addTab,
} from "@/components/epic-canvas/renderers/__tests__/chat-ended-view-fixture";
import {
  CODEX_DOWNLOADING,
  CODEX_READY,
  RESUME_TARGET,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEEDED,
  SEND_ID,
  SURFACE,
  TASK_PIN_HOST,
  answerHost,
  answerSandboxRows,
  createChatCalls,
  deferred,
  installImmediateExclusiveLocks,
  listAnswers,
  mocks,
  mountDroppableStrip,
  seed,
  openTask,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";

import { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { PendingSandboxSendStrip } from "@/components/sandboxes/pending-sandbox-sends";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import * as retirement from "@/lib/drafts/landing-draft-retirement";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { returnPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  SPEC_A,
  asPane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import {
  clearOpeningSends,
  holdOpeningText,
  readOpeningSend,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

describe("the tile once the start ended with no chat", () => {
  it("draws the message with the typed text below it, and says so once with nothing else to press", async () => {
    open(<PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />);

    await cancelMessage();
    const box = await endedEditor();

    expect(editorOf(box).getText()).toBe(`fix the login bug\n\n${TYPED}`);
    const lines = screen.getAllByTestId("sandbox-stopped-line");
    expect(lines).toHaveLength(1);
    expect(screen.getByTestId("chat-ended-view").contains(lines[0])).toBe(true);
    expect(
      within(screen.getByTestId("chat-ended-view"))
        .getAllByRole("status")
        .filter((status) => status.contains(lines[0])),
    ).toHaveLength(1);
    expect(
      within(lines[0]).queryByRole("button", {
        name: /Open draft|Add bot|Start/,
      }),
    ).toBeNull();

    act(() =>
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(PIN_KEY, SANDBOX_HOST),
    );

    expect(screen.getAllByTestId("sandbox-stopped-line")).toHaveLength(1);
  });

  it("leaves another message in the box, offers the returned one, and stages nothing", async () => {
    useNewConversationModalStore.getState().setContent("epic-1", {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    });
    open(<PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />);
    await refuse({ kind: "shape" });

    fireEvent.click(await screen.findByTestId("sandbox-refusal-change-shape"));
    const box = await endedEditor();

    expect(editorOf(box).getText()).toBe("mine");
    expect(
      within(screen.getByTestId("chat-ended-view")).getByRole("button", {
        name: "Open draft",
      }),
    ).toBeDefined();
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
    expect(screen.queryByTestId("sandbox-shape-sheet")).toBeNull();
  });

  it("keeps the message when the first key is pressed in its box", async () => {
    open(null);
    await cancelMessage();
    const box = await endedEditor();

    typeInto(box, " now");

    await waitFor(() =>
      expect(draftText()).toBe(`fix the login bug\n${TYPED} now`),
    );
  });

  it("replaces an empty New bot dialog that was open, whose first key would have erased the message", async () => {
    useNewConversationModalOpenStore.getState().open({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
    open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
      </EpicSurfaceActiveContext>,
    );
    await screen.findByRole("dialog");

    // A word held in the tile's box keeps the start from ending in it.
    reportChatTileComposing(INSTANCE_ID, true);
    // The dialog is over the tile: the strip's Cancel is what a person has.
    act(() => {
      useStagedSandboxStore
        .getState()
        .report(SURFACE, { failure: { kind: "shape" } });
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Cancel the message",
        hidden: true,
      }),
    );
    // Gone before the box is drawn: it would not show the message.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByTestId("chat-ended-view")).toBeNull();
    act(() => reportChatTileComposing(INSTANCE_ID, false));
    const box = await endedEditor();
    typeInto(box, " now");

    await waitFor(() =>
      expect(draftText()).toBe(`fix the login bug\n${TYPED} now`),
    );
  });

  it("mounts a dialog opened after the message was written again, and its first key keeps the text typed below", async () => {
    addTab();
    open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );
    // A word held in the tile's box keeps the typed text out of the draft.
    reportChatTileComposing(INSTANCE_ID, true);
    await cancelMessage();
    await waitFor(() => expect(draftText()).toBe("fix the login bug"));
    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    const dialogBox = async (): Promise<HTMLElement> => {
      const dialog = await screen.findByRole("dialog");
      const box = await within(dialog).findByTestId("composer-editor");
      await waitFor(() => expect(editorOf(box).isInitialized).toBe(true));
      return box;
    };
    await dialogBox();

    act(() => reportChatTileComposing(INSTANCE_ID, false));
    // Behind the modal dialog, and so hidden from role queries.
    await screen.findByTestId("chat-ended-view");
    typeInto(await dialogBox(), " now");

    await waitFor(() =>
      expect(draftText()).toBe(`fix the login bug\n${TYPED} now`),
    );
  });

  it("takes a later request for the New bot dialog itself, and comes to the front", async () => {
    open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
      </EpicSurfaceActiveContext>,
    );
    await cancelMessage();
    await endedEditor();
    act(() => {
      useEpicCanvasStore
        .getState()
        .prepareSetActiveTileTabFocusTarget(
          "tab-1",
          "pane-1",
          SPEC_A.instanceId,
        );
    });

    act(() => {
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
    });

    await waitFor(() =>
      expect(useNewConversationModalOpenStore.getState().request).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(asPane(canvas.root).activeTabId).toBe(INSTANCE_ID);
  });

  it("fills the draft behind another tab, and mounts the box only when the tile shows", async () => {
    const client = newClient();
    render(driverTree(client, null));
    const tile = render(tileTree(client, NODE, true));
    await refuse({ kind: "shape" });
    tile.rerender(tileTree(client, NODE, false));
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel the message" }),
    );

    await screen.findByTestId("chat-ended-view");
    expect(draftText()).toBe(`fix the login bug\n${TYPED}`);
    expect(screen.queryByTestId("composer-editor")).toBeNull();

    tile.rerender(tileTree(client, NODE, true));

    expect(editorOf(await editor()).getText()).toContain(TYPED);
  });

  it("waits for the word being composed, and keeps all of it", async () => {
    open(null);
    await refuse({ kind: "shape" });
    reportChatTileComposing(INSTANCE_ID, true);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel the message" }),
    );
    await waitFor(() =>
      expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
    );
    expect(screen.queryByTestId("chat-ended-view")).toBeNull();

    holdOpeningText(CHAT_ID, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: `${TYPED} too` }],
        },
      ],
    });
    act(() => reportChatTileComposing(INSTANCE_ID, false));

    expect(editorOf(await endedEditor()).getText()).toBe(
      `fix the login bug\n\n${TYPED} too`,
    );
  });
});

describe("a split with the ended view beside the focused tab", () => {
  it("draws no box while the New bot dialog is open there, and draws it again after", async () => {
    addTab();
    const client = newClient();
    render(driverTree(client, null));
    const beside = (node: ReactNode) => (
      <PaneSurfaceActivityContext.Provider
        value={{ visible: true, focused: false }}
      >
        {node}
      </PaneSurfaceActivityContext.Provider>
    );
    render(beside(tileTree(client, NODE, true)));
    await cancelMessage();
    await endedEditor();

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    act(() => useNewConversationModalOpenStore.getState().close());

    expect(editorOf(await editor()).getText()).toContain(TYPED);
  });
});

describe("a return that main refuses", () => {
  it("keeps the message held, says so, and leaves a later ending alone", async () => {
    const error = vi.spyOn(toast, "error");
    onTestFinished(() => error.mockRestore());
    // Another message in the box sends this one to Drafts, which main can't read.
    useNewConversationModalStore.getState().setContent("epic-1", {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    });
    const unreadable = vi
      .spyOn(retirement, "landingDraftAdmission")
      .mockReturnValue("unavailable");
    onTestFinished(() => unreadable.mockRestore());
    open(null);
    await refuse({ kind: "shape" });

    fireEvent.click(await screen.findByTestId("sandbox-refusal-change-shape"));

    expect(error).toHaveBeenCalledWith("Couldn't give this message back.");
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(screen.getByTestId("sandbox-refusal-change-shape")).toBeDefined();
    expect(readOpeningSend(CHAT_ID)?.ended).toBeNull();

    // It goes back later with nobody at a button.
    unreadable.mockRestore();
    act(() =>
      useNewConversationModalStore.getState().clearDraft("epic-1", null),
    );
    act(() => {
      returnPendingSandboxSend(SEND_ID);
    });
    expect(editorOf(await endedEditor()).getText()).toContain(
      "fix the login bug",
    );
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
  });
});

describe("a start its sandbox ended by itself", () => {
  it.each([
    [
      "suspended",
      "build-box is suspended. Your message wasn't sent. It's back in the composer.",
    ],
    ["destroyed", "Destroyed build-box · pending"],
  ] as const)(
    "the tile says the sandbox's own line: %s",
    async (state, words) => {
      onTestFinished(installImmediateExclusiveLocks());
      // A loaded task with no chat has a line for the strip, which the tile says.
      openTask(true, []);
      onTestFinished(() => __getOpenEpicRegistryForTests().disposeAll());
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        phase: "creating",
        created: true,
      });
      const rows = [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state,
        }),
      ];
      mocks.listReadAt = Date.now() + 60_000;
      mocks.sandboxes = rows;
      mocks.listSandboxes.mockResolvedValue(listAnswers(rows));
      answerHost(SANDBOX_HOST, CODEX_READY);
      open(<PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />);
      await endedEditor();

      const line = await screen.findByTestId("sandbox-stopped-line");
      expect(line.textContent).toBe(words);
    },
  );
});

describe("sending again from the ended view", () => {
  it("to a sandbox: a new chat on its way in the same pane, which Cancel brings back again", async () => {
    // The message stays on the sandbox it was to wake, so Send holds it again.
    useStagedSandboxStore.getState().stage(SURFACE, RESUME_TARGET);
    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "suspended",
        }),
      ],
      Date.now(),
    );
    mocks.wake.mockReturnValue(new Promise(() => undefined));
    answerHost(SANDBOX_HOST, CODEX_READY);
    open(null);
    await cancelMessage();
    const box = await endedEditor();

    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(readOpeningSend(CHAT_ID)).toBeNull());
    const [[nextChatId, next]] = Object.entries(
      useOpeningSendStore.getState().byChatId,
    );
    expect(nextChatId).not.toBe(CHAT_ID);
    const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(asPane(canvas.root).tabInstanceIds).toEqual([
      SPEC_A.instanceId,
      next.instanceId,
    ]);
    const node = canvas.tilesByInstanceId[next.instanceId];
    if (node?.type !== "chat-opening")
      throw new Error("expected an opening tile");
    cleanup();

    const client = newClient();
    render(driverTree(client, null));
    render(tileTree(client, node, true));
    await screen.findByTestId("sandbox-setup-line");
    act(() =>
      useStagedSandboxStore
        .getState()
        .report(`${PENDING_SEND_SURFACE_PREFIX}${next.sendId}`, {
          failure: { kind: "shape" },
        }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel the message" }),
    );

    expect(editorOf(await endedEditor()).getText()).toContain(
      "fix the login bug",
    );
  });

  it("to a computer that is on: its chat in the same pane, and no record left", async () => {
    answerHost(TASK_PIN_HOST, CODEX_READY);
    answerHost(SANDBOX_HOST, CODEX_READY);
    open(null);
    await refuse({ kind: "shape" });
    fireEvent.click(
      await screen.findByTestId("sandbox-refusal-choose-another-host"),
    );
    const box = await endedEditor();

    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(createChatCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(useOpeningSendStore.getState().byChatId).toEqual({}),
    );
    const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    const [, instanceId] = asPane(canvas.root).tabInstanceIds;
    expect(canvas.tilesByInstanceId[instanceId]).toMatchObject({
      type: "chat",
      id: createChatCalls()[0]?.input.chatId,
    });
  });
});

describe("Waiting for room", () => {
  const OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";

  async function queue(): Promise<{
    readonly client: QueryClient;
    readonly dropStrip: () => void;
  }> {
    mocks.capacityWaitSupported = true;
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      phase: "creating",
      created: true,
      elapsedSeconds: 240,
    });
    const queued = {
      ...sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "resuming",
      }),
      capacityWait: {
        operationId: OPERATION_ID,
        since: Date.now() - 240_000,
      },
      wakeOperationId: OPERATION_ID,
      capacityWaitSupported: true as const,
    } satisfies SandboxSummary;
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [queued];
    mocks.listSandboxes.mockResolvedValue(listAnswers([queued]));
    const view = mountDroppableStrip();
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)?.wakeOperationId).toBe(OPERATION_ID),
    );
    return view;
  }

  it("has one Cancel in the tile, which takes the message back", async () => {
    const view = await queue();
    view.dropStrip();
    render(tileTree(view.client, NODE, true));
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Cancel the message" }),
    ).toBeNull();
    fireEvent.click(cancel);

    expect(editorOf(await endedEditor()).getText()).toContain(
      "fix the login bug",
    );
    expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
  });

  it("brings the message back when the tile is gone before the wait's Cancel answers", async () => {
    const held = deferred<{ kind: "ok" }>();
    mocks.cancelSandboxWake.mockReturnValue(held.promise);
    const view = await queue();
    view.dropStrip();
    const tile = render(tileTree(view.client, NODE, true));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1),
    );

    tile.unmount();
    await act(async () => {
      held.resolve({ kind: "ok" });
      await held.promise;
    });

    await waitFor(() => expect(draftText()).toContain("fix the login bug"));
    expect(draftText()).toContain(TYPED);
  });

  it("keeps Cancel and Cancel the message in the strip outside it", async () => {
    clearOpeningSends();
    await queue();

    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Cancel the message" }),
    ).toBeTruthy();
  });
});

describe("Stop pressed in the tile, which is gone before the sandbox has stopped", () => {
  it("still brings the message back with its sandbox staged", async () => {
    const answer = deferred<{ kind: "settled"; state: "stopped" }>();
    mocks.verbAnswer = answer.promise;
    seed({ ...SEEDED, elapsedSeconds: 120 });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    const { tile } = open(null);
    await screen.findByTestId("sandbox-setup-line");
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "settings", code: "SBX-0520" },
      });
    });
    fireEvent.click(await screen.findByTestId("sandbox-setup-stop"));
    await waitFor(() => expect(mocks.stopSandbox).toHaveBeenCalledWith("stop"));

    tile.unmount();
    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "stopped",
        }),
      ],
      Date.now() + 60_000,
    );
    await act(async () => {
      answer.resolve({ kind: "settled", state: "stopped" });
      await answer.promise;
    });

    await waitFor(() => expect(draftText()).toContain("fix the login bug"));
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.returnedSandbox?.target,
    ).toMatchObject({ sandboxId: SANDBOX_ID });
    expect(draftText()).toContain(TYPED);
  });
});
