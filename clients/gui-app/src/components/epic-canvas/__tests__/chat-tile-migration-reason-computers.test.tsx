import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  editRow,
  editPausedRowInBotChat,
  emitChatSnapshot,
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
import {
  UNCHECKED_NOTICE,
  AGENT_NOTICE,
  emitHostVerdict,
  waitForOpenConversation,
} from "./chat-tile-migration-reason-harness";
import { drawQueueAsRows } from "./queue-rows-test-support";

// Host access-verdict transitions on the chat's stream: team/unchecked -> agent,
// and an older host stream (< 1.63) refusing writes + teardown commits until it
// reconnects on 1.63 with an `allowed` verdict.

beforeEach(drawQueueAsRows);

beforeEach(() => {
  resetNegotiatedManifests();
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(() => {
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
});

describe("host verdict transitions on a chat", () => {
  it("keeps a committed agent read-only when unchecked-team precedes the agent verdict", async () => {
    renderChatTile();
    await waitForOpenConversation();

    emitHostVerdict(
      {
        kind: "historical",
        historical: { state: "unchecked", reason: "team" },
      },
      { kind: "refused", code: "unchecked-team" },
    );
    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    emitHostVerdict({ kind: "agent" }, { kind: "refused", code: "agent" });
    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });
});

describe("a chat on another computer that runs an older Traycer", () => {
  const OLDER_NOTICE =
    /^This bot is on .+, which runs an older Traycer\. Update Traycer there to use it from here\.$/;

  function connectAsOlderHost(): void {
    hostState.accessPublicationSupported = false;
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, ["epic.listChatRecords"]);
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
  }

  function reconnectWithAllowedVerdict(): void {
    hostState.accessPublicationSupported = true;
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, [
      "epic.listChatRecords",
      "epic.retryChatMigration",
    ]);
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
    emitHostVerdict({ kind: "bot" }, { kind: "allowed" });
  }

  it("shows its notice with Update now in place of the message box, and opens again once reconnected on 1.63", async () => {
    renderChatTile();
    await waitForOpenConversation();

    connectAsOlderHost();

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    reconnectWithAllowedVerdict();

    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });

  it("sends nothing through a send handler taken before that computer was known to be older", async () => {
    renderChatTile();
    await waitForOpenConversation();
    const sendBefore = submitCapture.onSubmitMessage;

    connectAsOlderHost();

    expect(await saveEdit(sendBefore)).toBe(false);
    expect(chatHarness.sent).toEqual([]);
  });

  it("saves nothing from a dialog armed on a parked message in a bot's chat before that computer was known to be older, and says why", async () => {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    connectAsOlderHost();
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(
      toastTitles()
        .slice(toastsBefore)
        .some((title) => OLDER_NOTICE.test(title)),
    ).toBe(true);
  });

  it("saves nothing from a dialog armed before that computer was known to be older, and says why", async () => {
    hostState.turnRunning = true;
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    connectAsOlderHost();
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(
      toastTitles()
        .slice(toastsBefore)
        .some((title) => OLDER_NOTICE.test(title)),
    ).toBe(true);
  });
});
