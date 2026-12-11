import "./chat-tile-queue-edit-stubs";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  editRow,
  editPausedRowInBotChat,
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
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  UPDATING_NOTICE,
  UNKNOWN_NOTICE,
  AGENT_NOTICE,
  waitForOpenConversation,
  liveHandle,
  publishKindlessRecord,
  publishRecord,
  publishRecordOn,
  setResult,
} from "./chat-tile-migration-reason-harness";

// Which computer a chat lives on: the task's own team computer, another
// host's chat of the same id, and a chat on another computer that runs an older
// Traycer.

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(cleanUpQueueEditTileTest);

describe("a chat with no stated kind on the task's own team computer", () => {
  it("stays closed while its host holds an update's state, and opens once that clears", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishKindlessRecord();

    setResult({ sortsChats: false, kindlessAreUpdating: true });
    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    setResult({ sortsChats: false });
    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });

  it("keeps a stated agent read-only throughout", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishRecord("agent");

    setResult({ sortsChats: false, kindlessAreUpdating: true });
    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    setResult({ sortsChats: false });
    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });
});

describe("a chat of the same id on another host", () => {
  it("that states an agent leaves this host's chat open", async () => {
    renderChatTile();
    await waitForOpenConversation();

    publishRecordOn("agent", "host-b");

    expect(screen.queryByText(AGENT_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });
});

describe("a chat on another computer that runs an older Traycer", () => {
  const OLDER_NOTICE =
    /^This bot is on .+, which runs an older Traycer\. Update Traycer there to use it from here\.$/;

  afterEach(resetNegotiatedManifests);

  /** The task's session is another host's; the chat's host showed `methods`. */
  function chatHostShows(methods: readonly string[]): void {
    act(() => {
      // A chat this window did not make: its host's answer decides.
      forgetChatCreatedHere(CHAT_ARTIFACT.id);
      handleHostIds.set(liveHandle(), "host-task");
      recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, methods);
    });
  }

  it("shows its notice with Update now in place of the message box; once that computer updates it is not ready, with no Try again, until that computer states its kind", async () => {
    renderChatTile();
    await waitForOpenConversation();

    chatHostShows(BASE_COMPUTER_METHODS);

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    // The task's own host offers Try again; it asks that host, not this one.
    act(() => {
      recordNegotiatedHostMethods("host-task", BRANCH_COMPUTER_METHODS);
    });
    chatHostShows(BRANCH_COMPUTER_METHODS);

    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.getByText(UNKNOWN_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    publishRecordOn("bot", CHAT_ARTIFACT.hostId);

    expect(screen.queryByText(UNKNOWN_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });

  it("sends nothing through a send handler taken before that computer was known to be older", async () => {
    renderChatTile();
    await waitForOpenConversation();
    const sendBefore = submitCapture.onSubmitMessage;

    chatHostShows(BASE_COMPUTER_METHODS);

    expect(await saveEdit(sendBefore)).toBe(false);
    expect(chatHarness.sent).toEqual([]);
  });

  it("saves nothing from a dialog armed on a parked message in a bot's chat before that computer was known to be older, and says why", async () => {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    chatHostShows(BASE_COMPUTER_METHODS);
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

    chatHostShows(BASE_COMPUTER_METHODS);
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
