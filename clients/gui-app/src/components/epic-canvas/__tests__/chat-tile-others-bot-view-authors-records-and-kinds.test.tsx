/**
 * What else decides how the chat tile draws another owner's chat: who wrote
 * each message of a bot's conversation, a record the task has or loses, a bot's
 * old history, and a chat that is no other person's bot.
 */
import {
  cleanUpOthersBotViewTest,
  COLLEAGUE,
  askedForWorkersOf,
  drawn,
  listed,
  MESSAGE,
  NO_KIND,
  openChatOf,
  resetOthersBotViewTest,
  serveTaskFrom,
  TEAM,
  teamList,
  THIS_CHAT,
  transcriptList,
  VIEWER,
} from "./chat-tile-others-bot-view-fixture";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  CloudChatSummaryV16,
  ListCloudChatsResponseV16,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { publishChat } from "./chat-tile-old-history-harness";
import {
  CHAT_ARTIFACT,
  chatHarness,
  EPIC_ID,
  hostState,
  renderChatTileForOwner,
} from "./chat-tile-queue-edit-harness";

beforeEach(resetOthersBotViewTest);

afterEach(cleanUpOthersBotViewTest);

describe("who wrote each message of a bot's conversation", () => {
  it.each([
    ["shows a teammate's face in a team's chat", TEAM, true, 1],
    ["shows it where only the chat's session names the team", TEAM, false, 1],
    ["shows no face in a colleague's own chat", COLLEAGUE, true, 0],
    // As in a fork, which keeps the senders of the messages it copied.
    [
      "shows no face in the viewer's own chat with a colleague's message",
      VIEWER,
      true,
      0,
    ],
  ])("%s", async (_what, owner, tagged, faces) => {
    hostState.firstSenderUserId = COLLEAGUE;
    openChatOf(owner, {
      tagged,
      list: () => Promise.resolve(listed(owner, {})),
    });
    await settleLegendList();
    // The task keeps a record of the viewer's own chats only.
    if (owner === VIEWER) {
      publishChat(
        { ownerUserId: VIEWER, oldHistory: { version: 1, state: "new" } },
        1,
      );
    }
    await settleLegendList();

    expect(drawn()).toBe("conversation");
    const list = transcriptList();
    expect(list.querySelectorAll('[data-testid="person-avatar"]')).toHaveLength(
      faces,
    );
    expect(
      list.querySelectorAll('[data-courier-author="person"]'),
    ).toHaveLength(faces);
  });
});

describe("a team's bot the task has a record of", () => {
  it("is drawn with its first snapshot, though the list has not answered", async () => {
    hostState.firstSnapshotAfterMs = 1_000;
    openChatOf(TEAM, { tagged: true, list: () => new Promise(() => {}) });
    await advanceLegendListTime(500);
    publishChat(
      { ownerUserId: TEAM, oldHistory: { version: 1, state: "new" } },
      1,
    );
    await advanceLegendListTime(400);
    expect(drawn()).toBe("loading");

    await advanceLegendListTime(200);
    await settleLegendList();
    expect(drawn()).toBe("conversation");
  });
});

describe("a chat the viewer starts on a team's computer, once its record goes", () => {
  /**
   * Opens a tab that names `tabOwner` on a chat the viewer starts, under the
   * bot `parentChatId` or as one of its own. The record is held until the
   * team's own list names the chat, and the list with its kind is `answer`'s.
   */
  async function openStarted(
    tabOwner: string | undefined,
    parentChatId: string | null,
  ) {
    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    hostState.sessionOwnerUserId = TEAM;
    chatHarness.install("owner", []);
    serveTaskFrom("task-computer", () => answer.promise);
    renderChatTileForOwner(tabOwner);
    await settleLegendList();
    act(() => {
      beginPendingChatCreation(EPIC_ID, {
        chatId: CHAT_ARTIFACT.id,
        hostId: CHAT_ARTIFACT.hostId,
        parentChatId,
        title: CHAT_ARTIFACT.name,
        ownerUserId: VIEWER,
      });
    });
    await settleLegendList();
    return answer;
  }

  async function endHeldRecord(): Promise<void> {
    const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (task === null) throw new Error("the task is not open");
    const { getState } = task.store;
    expect(getState().chats.allIds).toEqual([CHAT_ARTIFACT.id]);
    teamList.chats = listed(TEAM, NO_KIND).chats;
    act(() => {
      getState().expirePendingChatCreationForCloudRow({
        chatId: CHAT_ARTIFACT.id,
        ownerHostId: CHAT_ARTIFACT.hostId,
      });
    });
    expect(getState().chats.allIds).toEqual([]);
    await settleLegendList();
  }

  it.each<readonly [string, string | undefined]>([
    ["the team", TEAM],
    ["the viewer", VIEWER],
    ["nobody", undefined],
  ])(
    "keeps the conversation of a bot in a tab that names %s",
    async (_whom, tabOwner) => {
      const answer = await openStarted(tabOwner, null);
      expect(drawn()).toBe("conversation");
      const list = transcriptList();

      await endHeldRecord();
      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("conversation");

      answer.resolve(listed(TEAM, { isOwnedByViewer: true }));
      await settleLegendList();
      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("conversation");
    },
  );

  it.each<readonly [string, string | undefined]>([
    ["the team", TEAM],
    ["nobody", undefined],
  ])(
    "keeps the transcript of a bot's agent, with no loading screen, in a tab that names %s",
    async (_whom, tabOwner) => {
      await openStarted(tabOwner, "chat-parent-bot");
      expect(drawn()).toBe("transcript");
      const list = transcriptList();

      await endHeldRecord();
      expect(drawn()).toBe("transcript");
      expect(transcriptList()).toBe(list);
    },
  );
});

describe("an old bot's chat the task has no record of", () => {
  it("draws its messages from before as an old conversation, whole until one is sent", async () => {
    openChatOf(COLLEAGUE, {
      tagged: true,
      list: () =>
        Promise.resolve(
          listed(COLLEAGUE, { oldHistory: { version: 1, state: "unfolded" } }),
        ),
    });
    await settleLegendList();

    // As the viewer's own old bot: its conversation is these rows, so there is
    // no other view to offer, and nothing about its history is in question.
    expect(drawn()).toBe("transcript");
    expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
    expect(askedForWorkersOf()).toEqual(THIS_CHAT);
  });

  it("folds its messages from before one sent since", async () => {
    hostState.begunQueuedMessageIds = ["message-since"];
    openChatOf(COLLEAGUE, {
      tagged: true,
      list: () =>
        Promise.resolve(
          listed(COLLEAGUE, {
            oldHistory: {
              version: 1,
              state: "folded",
              messageId: "message-since",
              at: 2,
            },
          }),
        ),
    });
    await settleLegendList();

    expect(screen.getByTestId("old-history-fold").textContent).toContain(
      "Earlier conversation",
    );
    expect(screen.queryByText(MESSAGE)).toBeNull();
    expect(screen.getByText("edited queue item")).toBeTruthy();
  });
});

describe("a chat that is no other person's bot", () => {
  it.each<readonly [string, Partial<CloudChatSummaryV16>]>([
    ["a colleague's worker", { chatKind: "agent" }],
    ["a colleague's chat that states no kind", NO_KIND],
  ])("keeps the full transcript of %s", async (_whose, fields) => {
    openChatOf(COLLEAGUE, {
      tagged: true,
      list: () => Promise.resolve(listed(COLLEAGUE, fields)),
    });
    await settleLegendList();

    expect(drawn()).toBe("transcript");
    expect(askedForWorkersOf()).toEqual([]);
  });

  it("neither holds nor changes the viewer's own chat before its record comes, whatever its row says", async () => {
    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    openChatOf(VIEWER, { tagged: true, list: () => answer.promise });
    await settleLegendList();
    expect(drawn()).toBe("transcript");

    answer.resolve(listed(VIEWER, {}));
    await settleLegendList();
    expect(drawn()).toBe("transcript");
    expect(askedForWorkersOf()).toEqual([]);
  });
});
