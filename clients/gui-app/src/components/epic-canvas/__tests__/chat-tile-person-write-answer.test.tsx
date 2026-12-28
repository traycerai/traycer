import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type {
  ChatAccessVerdict,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV116,
  ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import { taskPanelChatList } from "@/components/task-bots/chat-rows";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  editRow,
  editPausedRowInBotChat,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  LOCAL_PICK,
  pickInEdit,
  queueEditFrames,
  renderChatTile,
  resetQueueEditTileTest,
  saveEdit,
  SHELL_UNDER_A,
  toastTitles,
} from "./chat-tile-queue-edit-harness";

// Host access verdicts on `chat.subscribe@1.63` drive the tile's composer and
// report/retry actions, while task-level set-aside still keeps the live tile
// unmounted.

const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
const AGENT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";
const OWNER = "owner-1";

type ListedChat = ChatRecordSummaryV17 &
  Pick<ChatRecordSummaryStreamV112, "publicId" | "ownerEpoch"> &
  Partial<
    Pick<
      ChatRecordSummaryV116,
      "chatKind" | "threadOf" | "anchorMessageId" | "anchorAt" | "parentKind"
    >
  >;

function listedChat(overrides: Partial<ListedChat>): ListedChat {
  return {
    ...chatListRow(CHAT_ARTIFACT.id, "Chat 1", 1),
    ownerUserId: OWNER,
    originHostId: CHAT_ARTIFACT.hostId,
    publicId: null,
    ...overrides,
  };
}

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

beforeEach(() => {
  resetNegotiatedManifests();
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
});
afterEach(() => {
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
});

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

function sendBox(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Send" });
}

async function waitForOpenConversation(): Promise<void> {
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByRole("button", { name: "Send" });
}

function setResult(result: Partial<ChatMigrationResult>): void {
  act(() => {
    liveHandle().store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

function hostSays(
  chatRole: ChatRoleFact,
  accessVerdict: ChatAccessVerdict,
): void {
  act(() => {
    chatHarness.callbacks().onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatRole,
      accessVerdict,
      publication: { kind: "published" },
    });
  });
}

async function openChatWithVerdict(): Promise<void> {
  renderChatTile();
  await waitForOpenConversation();
}

describe("host access verdicts on a live tile", () => {
  it.each(["record-first", "access-first"] as const)(
    "keeps the task panel and message box on their own frame in %s order",
    async (order) => {
      await openChatWithVerdict();
      const handle = liveHandle();
      handle.store
        .getState()
        .applyChatRecords(
          [listedChat({ chatKind: "bot", parentKind: "none" })],
          null,
        );
      expect(taskPanelChatList(handle.store.getState(), CHAT_ARTIFACT.id)).toBe(
        "bots",
      );

      const applyRoleRow = (): void => {
        act(() => {
          handle.store.getState().applyChatRecords(
            [
              listedChat({
                revision: 2,
                chatKind: "agent",
                parentChatId: "bot-a",
                parentKind: "chat",
              }),
            ],
            null,
          );
        });
      };
      const applyAccess = (): void =>
        hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });

      if (order === "record-first") {
        applyRoleRow();
        expect(
          taskPanelChatList(handle.store.getState(), CHAT_ARTIFACT.id),
        ).toBe("agents");
        expect(sendBox()).not.toBeNull();
        applyAccess();
        expect(sendBox()).toBeNull();
      } else {
        applyAccess();
        expect(sendBox()).toBeNull();
        expect(
          taskPanelChatList(handle.store.getState(), CHAT_ARTIFACT.id),
        ).toBe("bots");
        applyRoleRow();
        expect(
          taskPanelChatList(handle.store.getState(), CHAT_ARTIFACT.id),
        ).toBe("agents");
      }
    },
  );

  it("opens on bot/allowed and closes when the host says updating", async () => {
    await openChatWithVerdict();
    expect(sendBox()).not.toBeNull();

    hostSays(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );

    expect(sendBox()).toBeNull();
    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();

    hostSays({ kind: "bot" }, { kind: "allowed" });

    expect(sendBox()).not.toBeNull();
    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
  });

  it("offers Try again for a kindless child and waits for the host to allow writing", async () => {
    const retry = vi.fn();
    await openChatWithVerdict();
    const { store } = liveHandle();
    act(() => {
      recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, [
        "epic.retryChatMigration",
      ]);
      store.setState({ retryChatMigration: retry });
      store.getState().applyChatRecords(
        [
          listedChat({
            chatId: "parent",
            chatKind: "bot",
            parentKind: "none",
          }),
          listedChat({ parentChatId: "parent", parentKind: "chat" }),
        ],
        null,
      );
    });
    hostSays(
      {
        kind: "historical",
        historical: { state: "unchecked", reason: "no-evidence" },
      },
      { kind: "refused", code: "unchecked-no-evidence" },
    );
    expect(taskPanelChatList(store.getState(), CHAT_ARTIFACT.id)).toBe(
      "agents",
    );
    expect(sendBox()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(sendBox()).toBeNull();
    hostSays({ kind: "bot" }, { kind: "allowed" });
    expect(sendBox()).not.toBeNull();
  });

  it.each(["chat close", "deleted record"] as const)(
    "retires Try again on a definitive %s after an unchecked answer",
    async (signal) => {
      await openChatWithVerdict();
      const { store } = liveHandle();
      act(() => {
        recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, [
          "epic.retryChatMigration",
        ]);
        store.getState().applyChatRecords([listedChat({})], null);
      });
      hostSays(
        {
          kind: "historical",
          historical: { state: "unchecked", reason: "no-evidence" },
        },
        { kind: "refused", code: "unchecked-no-evidence" },
      );
      expect(screen.getByTestId("chat-migration-retry")).not.toBeNull();
      act(() => {
        if (signal === "chat close") {
          chatHarness.callbacks().onConnectionStatus(
            "closed",
            {
              kind: "fatalError",
              signInVerdict: null,
              details: {
                code: "CHAT_NOT_VISIBLE",
                reason: "Chat is not visible",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            },
            null,
            null,
          );
        } else {
          store.getState().applyChatRecordDeltas([
            {
              kind: "remove",
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              ownerUserId: OWNER,
              originHostId: CHAT_ARTIFACT.hostId,
              ownerEpoch: 0,
              reason: "deleted",
            },
          ]);
        }
      });
      expect(screen.queryByTestId("chat-migration-retry")).toBeNull();
      expect(sendBox()).toBeNull();
      if (signal === "chat close") {
        expect(
          screen.getByRole("button", { name: "Report issue" }),
        ).not.toBeNull();
        act(() =>
          chatHarness.callbacks().onConnectionStatus("open", null, null, null),
        );
        expect(screen.queryByTestId("chat-migration-retry")).toBeNull();
        act(() => emitChatSnapshot(chatHarness.callbacks(), "owner", []));
        hostSays(
          {
            kind: "historical",
            historical: { state: "unchecked", reason: "unreachable" },
          },
          { kind: "refused", code: "unchecked-unreachable" },
        );
        expect(screen.getByTestId("chat-migration-retry")).not.toBeNull();
      }
    },
  );

  it("keeps Report issue without Try again when the host lacks the retry method", async () => {
    const retry = vi.fn();
    await openChatWithVerdict();
    act(() => {
      liveHandle().store.setState({ retryChatMigration: retry });
    });

    hostSays(
      {
        kind: "historical",
        historical: { state: "unchecked", reason: "no-evidence" },
      },
      { kind: "refused", code: "unchecked-no-evidence" },
    );

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.queryByTestId("chat-migration-retry")).toBeNull();
    expect(sendBox()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject({
      title: "Couldn't finish checking this bot",
      message: UNCHECKED_NOTICE,
    });
    expect(retry).not.toHaveBeenCalled();
  });

  it("shows the agent notice and no Send when the host answers agent", async () => {
    await openChatWithVerdict();

    hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });

    await waitFor(() => {
      expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    });
    expect(sendBox()).toBeNull();
  });

  it("derives allowed, updating, and agent verdicts on a 1.52-1.62 stream from personWrite without showing older-host", async () => {
    hostState.accessPublicationSupported = false;
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, [
      "epic.listChatRecords",
      "epic.retryChatMigration",
    ]);
    renderChatTile();
    await waitFor(() => {
      expect(
        document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
      ).toBeNull();
    });
    await screen.findByText("Host chat content");

    const callbacks = chatHarness.callbacks();
    act(() => {
      emitChatSnapshot(
        {
          ...callbacks,
          onSnapshot: (frame) => {
            callbacks.onSnapshot({
              ...frame,
              snapshot: {
                ...frame.snapshot,
                chatKind: "bot",
                personWriteRefusal: null,
              },
            });
          },
        },
        "owner",
        [],
      );
    });
    expect(sendBox()).not.toBeNull();

    act(() => {
      callbacks.onPersonWriteChanged({
        kind: "personWriteChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatKind: null,
        personWriteRefusal: {
          code: "CHAT_BEING_UPDATED",
          reason: UPDATING_NOTICE,
        },
      });
    });
    expect(sendBox()).toBeNull();
    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();

    act(() => {
      callbacks.onPersonWriteChanged({
        kind: "personWriteChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatKind: "agent",
        personWriteRefusal: {
          code: "AGENT_CHAT_READ_ONLY",
          reason: AGENT_NOTICE,
        },
      });
    });
    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    expect(sendBox()).toBeNull();
  });
});

describe("a chat the task's host set aside", () => {
  it("stays set aside when its host says it takes a person's write", async () => {
    await openChatWithVerdict();
    setResult({
      setAsideChatIds: [{ ownerUserId: OWNER, chatId: CHAT_ARTIFACT.id }],
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`chat-tile-set-aside-${CHAT_ARTIFACT.id}`),
      ).not.toBeNull();
    });

    hostSays({ kind: "bot" }, { kind: "allowed" });

    expect(
      screen.getByTestId(`chat-tile-set-aside-${CHAT_ARTIFACT.id}`),
    ).not.toBeNull();
    expect(sendBox()).toBeNull();
  });
});

describe("a write armed before the host's answer changed", () => {
  async function armedSave(): Promise<void> {
    hostState.turnRunning = true;
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    hostSays({ kind: "bot" }, { kind: "allowed" });
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");
  }

  async function armedSaveOfParkedMessage(): Promise<void> {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    hostSays({ kind: "bot" }, { kind: "allowed" });
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");
  }

  it("a send handler taken before updating arrived sends nothing, and nothing is saved from the dialog; the being-updated sentence is said", async () => {
    await armedSave();
    const toastsBefore = toastTitles().length;

    hostSays(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });

  it("the same when the host says the chat is an agent's: the agent sentence", async () => {
    await armedSave();
    const toastsBefore = toastTitles().length;

    hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(toastTitles().slice(toastsBefore)).toContain(AGENT_NOTICE);
  });

  it("in a bot's chat, a parked message's save armed before updating arrived sends nothing from the dialog; the being-updated sentence is said", async () => {
    await armedSaveOfParkedMessage();
    const toastsBefore = toastTitles().length;

    hostSays(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });

  it("in a bot's chat, the same when the host says the chat is an agent's: the agent sentence", async () => {
    await armedSaveOfParkedMessage();
    const toastsBefore = toastTitles().length;

    hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(toastTitles().slice(toastsBefore)).toContain(AGENT_NOTICE);
  });

  it("a plain send handler taken while the box was open sends no frame once the host has said the chat is being updated", async () => {
    await openChatWithVerdict();
    hostSays({ kind: "bot" }, { kind: "allowed" });
    expect(sendBox()).not.toBeNull();
    const sendBefore = submitCapture.onSubmitMessage;

    hostSays(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );

    expect(await saveEdit(sendBefore)).toBe(false);
    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([]);
  });
});
