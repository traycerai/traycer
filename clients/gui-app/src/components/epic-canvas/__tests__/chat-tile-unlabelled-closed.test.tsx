import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import {
  beginPendingChatCreation,
  clearPendingChatCreation,
} from "@/lib/chats/pending-chat-creations";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  holdChatRecordList,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";

// A chat with no stated kind takes no person's message until its own host says
// it is open, in the tile a person types into. The person's own new chat, a
// labelled chat and a team computer's chat stay open; a chat read-only is read
// closed to open only, never open to closed.

const NEUTRAL_NOTICE = "This bot is read-only until Traycer has checked it.";
const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
const OLDER_NOTICE =
  /^This bot is on .+, which runs an older Traycer\. Update Traycer there to use it from here\.$/;
const OWNER = "owner-1";
const NAMED_ELSEWHERE = [{ ownerUserId: OWNER, chatId: "another-chat" }];

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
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

function laneHostId(): string {
  const host = getEpicSessionHandleHostId(liveHandle());
  if (host === null) throw new Error("expected the session's host");
  return host;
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

/** The tile's chat, as a row of the task on `originHostId`. */
function publishRecord(input: {
  readonly chatKind: ChatKind | null;
  readonly originHostId: string;
  readonly ownerUserId?: string;
}): void {
  const record: ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> =
    {
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: input.ownerUserId ?? OWNER,
      originHostId: input.originHostId,
      title: CHAT_ARTIFACT.name,
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 2,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
      ...(input.chatKind === null ? {} : { chatKind: input.chatKind }),
    };
  act(() => {
    liveHandle().store.getState().applyChatRecords([record], null);
  });
}

function setResult(result: Partial<ChatMigrationResult> | null): void {
  act(() => {
    liveHandle().store.setState({
      chatMigration:
        result === null
          ? { generation: null, seq: null, result: null, lastFinished: null }
          : {
              generation: "generation-1",
              seq: 1,
              result: { ...DONE, ...result },
              lastFinished: null,
            },
    });
  });
}

/** A chat this window did not make: its host's answer decides. */
function notMadeHere(): void {
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
}

/**
 * Records, as the page changes, whether the message box is there and whether
 * the neutral notice has ever been drawn.
 */
function watchTile(): {
  readonly sendBoxStates: boolean[];
  readonly neutralEverShown: () => boolean;
  readonly stop: () => void;
} {
  const sendBoxStates: boolean[] = [];
  let neutral = false;
  const read = (): void => {
    const present = sendBox() !== null;
    if (sendBoxStates.at(-1) !== present) sendBoxStates.push(present);
    if (document.body.textContent.includes(NEUTRAL_NOTICE)) {
      neutral = true;
    }
  };
  read();
  const observer = new MutationObserver(read);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return {
    sendBoxStates,
    neutralEverShown: () => neutral,
    stop: () => {
      observer.disconnect();
    },
  };
}

describe("the person's own new chat", () => {
  it("stays open when its status binding is lost, and when the task's session is re-pointed to another computer", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishRecord({ chatKind: null, originHostId: laneHostId() });
    setResult({ kindlessAreUpdating: true });
    expect(sendBox()).not.toBeNull();

    // The binding is lost: the lane's slice is cleared.
    setResult(null);
    expect(sendBox()).not.toBeNull();

    // The session is re-pointed, and its rows are carried with no host yet.
    act(() => {
      handleHostIds.set(liveHandle(), "host-after-repoint");
    });
    publishRecord({ chatKind: null, originHostId: "host-elsewhere" });
    expect(sendBox()).not.toBeNull();
    expect(screen.queryByText(NEUTRAL_NOTICE)).toBeNull();
    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
  });
});

describe("a kind-less chat of the lane's host, while the lane has no result yet", () => {
  it("is neutral and takes no message, and offers Try again where its host serves it", async () => {
    renderChatTile();
    await waitForOpenConversation();
    notMadeHere();
    publishRecord({ chatKind: null, originHostId: laneHostId() });
    setResult(null);
    const retry = vi.fn();
    act(() => {
      recordNegotiatedHostMethods(laneHostId(), BRANCH_COMPUTER_METHODS);
      liveHandle().store.setState({ retryChatMigration: retry });
    });

    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(sendBox()).toBeNull();
    expect(screen.getByTestId("chat-migration-retry")).not.toBeNull();
  });
});

describe("a labelled chat of the lane's host", () => {
  it("restored on open never shows the neutral notice, with no result yet", async () => {
    // The chat's record is the case's to publish, with its kind.
    holdChatRecordList();
    renderChatTile();
    await waitFor(() => {
      expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
    });
    notMadeHere();
    const watched = watchTile();
    try {
      publishRecord({ chatKind: "bot", originHostId: laneHostId() });
      setResult(null);
      await waitForOpenConversation();

      expect(watched.neutralEverShown()).toBe(false);
      expect(sendBox()).not.toBeNull();
    } finally {
      watched.stop();
    }
  });
});

describe("a chat labelled by a run that has ended, whose record has not arrived", () => {
  it("is read as being updated, so its message box goes only from closed to open, never from open to closed", async () => {
    renderChatTile();
    await waitForOpenConversation();
    notMadeHere();
    publishRecord({ chatKind: null, originHostId: laneHostId() });
    setResult({ kindlessAreUpdating: true });
    expect(sendBox()).toBeNull();
    const watched = watchTile();
    try {
      // The run ends done, naming other chats: this one's label is not in yet.
      setResult({ kindlessAreUpdating: false, exemptChatIds: NAMED_ELSEWHERE });
      expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
      expect(sendBox()).toBeNull();

      // Its record arrives with its kind.
      publishRecord({ chatKind: "bot", originHostId: laneHostId() });
      // The observer reports each change a microtask after it.
      await act(async () => {
        await Promise.resolve();
      });

      expect(sendBox()).not.toBeNull();
      expect(watched.sendBoxStates).toEqual([false, true]);
      expect(watched.neutralEverShown()).toBe(false);
    } finally {
      watched.stop();
    }
  });
});

describe("the task's own computer runs an older Traycer, known from its handshake", () => {
  it("closes every chat there, a labelled one too, with the older notice and Update now", async () => {
    renderChatTile();
    await waitForOpenConversation();
    notMadeHere();
    publishRecord({ chatKind: "bot", originHostId: laneHostId() });
    expect(sendBox()).not.toBeNull();

    act(() => {
      recordNegotiatedHostMethods(laneHostId(), BASE_COMPUTER_METHODS);
    });

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(sendBox()).toBeNull();
  });

  it("closes the person's own new chat there too, as that computer cannot serve it", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishRecord({ chatKind: null, originHostId: laneHostId() });

    act(() => {
      recordNegotiatedHostMethods(laneHostId(), BASE_COMPUTER_METHODS);
    });

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(sendBox()).toBeNull();
  });

  it("is open again once that computer offers the migration's methods", async () => {
    renderChatTile();
    await waitForOpenConversation();
    notMadeHere();
    publishRecord({ chatKind: "bot", originHostId: laneHostId() });
    act(() => {
      recordNegotiatedHostMethods(laneHostId(), BASE_COMPUTER_METHODS);
    });
    expect(sendBox()).toBeNull();

    act(() => {
      recordNegotiatedHostMethods(laneHostId(), BRANCH_COMPUTER_METHODS);
    });

    expect(sendBox()).not.toBeNull();
  });
});

describe("a chat made in this window onto a computer that runs an older Traycer", () => {
  afterEach(() => {
    clearPendingChatCreation(EPIC_ID, CHAT_ARTIFACT.id);
  });

  it("shows the older notice with Update now and no message box, the task's own computer being a current one", async () => {
    renderChatTile();
    await waitForOpenConversation();
    act(() => {
      // The task's session is a current computer's; the chat is made onto
      // another, a base-line one, as a fork there is.
      handleHostIds.set(liveHandle(), "host-task");
      recordNegotiatedHostMethods("host-task", BRANCH_COMPUTER_METHODS);
      recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, BASE_COMPUTER_METHODS);
      beginPendingChatCreation(EPIC_ID, {
        chatId: CHAT_ARTIFACT.id,
        hostId: CHAT_ARTIFACT.hostId,
        parentChatId: null,
        title: "",
        ownerUserId: OWNER,
      });
    });

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(sendBox()).toBeNull();
  });

  it("leaves a chat made onto a current computer open", async () => {
    renderChatTile();
    await waitForOpenConversation();
    act(() => {
      handleHostIds.set(liveHandle(), "host-task");
      recordNegotiatedHostMethods("host-task", BRANCH_COMPUTER_METHODS);
      recordNegotiatedHostMethods(
        CHAT_ARTIFACT.hostId,
        BRANCH_COMPUTER_METHODS,
      );
      beginPendingChatCreation(EPIC_ID, {
        chatId: CHAT_ARTIFACT.id,
        hostId: CHAT_ARTIFACT.hostId,
        parentChatId: null,
        title: "",
        ownerUserId: OWNER,
      });
    });

    expect(sendBox()).not.toBeNull();
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
  });
});

describe("a chat that a team computer's host never sorts", () => {
  async function openKindless(ownerUserId: string): Promise<string> {
    renderChatTile();
    await waitForOpenConversation();
    notMadeHere();
    const chatHost = laneHostId();
    publishRecord({ chatKind: null, originHostId: chatHost, ownerUserId });
    return chatHost;
  }

  it.each([
    ["a person's", OWNER],
    ["an environment's", "env_team"],
  ])(
    "on the lane host, owned by %s, is closed until the lane says it never sorts chats, then open",
    async (_owner, ownerUserId) => {
      await openKindless(ownerUserId);
      expect(sendBox()).toBeNull();

      setResult({});
      expect(sendBox()).toBeNull();

      setResult({ sortsChats: false });

      expect(sendBox()).not.toBeNull();
      expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
      expect(screen.queryByText(NEUTRAL_NOTICE)).toBeNull();
    },
  );

  it.each([OWNER, "env_team"])(
    "on the lane host, owned by %s, stays closed with an update under way, and says it is being updated",
    async (ownerUserId) => {
      await openKindless(ownerUserId);

      setResult({ sortsChats: false, kindlessAreUpdating: true });

      expect(sendBox()).toBeNull();
      expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    },
  );

  it("owned by an environment on another computer than the task's own is open, whatever the lane says", async () => {
    await openKindless("env_team");
    act(() => {
      handleHostIds.set(liveHandle(), "host-after-repoint");
    });
    setResult({ kindlessAreUpdating: true });

    expect(sendBox()).not.toBeNull();
    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
    expect(screen.queryByText(NEUTRAL_NOTICE)).toBeNull();
  });
});
