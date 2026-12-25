import { afterEach, describe, expect, it } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { lastUsedBotHostId } from "@/lib/bots-in-tasks/last-used-bot-host";
import { SYSTEM_ACTOR_ID } from "@/lib/identity/person-identity";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const VIEWER = "viewer-1";
const TEAMMATE = "teammate-1";
const TEAM_ENVIRONMENT = "team-environment";
const MINE = "computer-mine";
const OTHER = "computer-other";
const TEAM_COMPUTER = "computer-team";

const opened: OpenedStoreForTest[] = [];

afterEach(() => {
  for (const handle of opened.splice(0)) handle.dispose();
});

function bot(
  id: string,
  hostId: string | null,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    chatKind: "bot",
    userId: VIEWER,
    hostId,
    ...overrides,
  });
}

/** The host of the person's last bot among `chats`, with the starters and stand-ins the task's store holds. */
function lastUsed(
  chats: ReadonlyArray<ChatProjection>,
  more: {
    readonly starters: Readonly<Record<string, string>>;
    readonly pendingChatIds: readonly string[];
  },
): string | null {
  const handle = openStoreForTest({
    epicId: "task-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  opened.push(handle);
  handle.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    chatRecordStarters: more.starters,
    recordStandIns: {
      pendingChatIds: more.pendingChatIds,
      provisionalChatSourceHosts: {},
    },
  });
  return lastUsedBotHostId(handle.store.getState(), VIEWER);
}

const NONE = { starters: {}, pendingChatIds: [] } as const;

describe("lastUsedBotHostId", () => {
  it("is the host of the newest of the person's bots, ties by id", () => {
    expect(
      lastUsed(
        [
          bot("old", MINE, { createdAt: 1 }),
          bot("new", OTHER, { createdAt: 5 }),
          bot("a-tied", MINE, { createdAt: 5 }),
        ],
        NONE,
      ),
    ).toBe(OTHER);
    expect(
      lastUsed(
        [
          bot("a-tied", MINE, { createdAt: 5 }),
          bot("z-tied", OTHER, { createdAt: 5 }),
        ],
        NONE,
      ),
    ).toBe(OTHER);
  });

  it("is null with no bot of the person's", () => {
    expect(lastUsed([], NONE)).toBeNull();
  });

  it("counts an archived bot", () => {
    expect(
      lastUsed(
        [
          bot("live", MINE, { createdAt: 1 }),
          bot("archived", OTHER, { createdAt: 2, archivedAt: 3 }),
        ],
        NONE,
      ),
    ).toBe(OTHER);
  });

  it("follows a bot to the computer its row names after a move", () => {
    expect(
      lastUsed(
        [
          bot("moved", OTHER, { createdAt: 1 }),
          bot("other", MINE, { createdAt: 0 }),
        ],
        NONE,
      ),
    ).toBe(OTHER);
  });

  it("passes over a thread, an agent's child, and a bot still being moved", () => {
    expect(
      lastUsed(
        [
          bot("bot", MINE, { createdAt: 1 }),
          bot("thread", OTHER, {
            createdAt: 9,
            chatKind: "thread",
            threadOf: "bot",
          }),
          bot("child", OTHER, {
            createdAt: 8,
            chatKind: "agent",
            parentId: "bot",
          }),
          bot("moving", OTHER, { createdAt: 7, pendingMove: true }),
        ],
        NONE,
      ),
    ).toBe(MINE);
  });

  it("reads a row with no kind by its parent, as the Bots list does", () => {
    expect(
      lastUsed(
        [
          bot("top", MINE, { createdAt: 1 }),
          bot("kindless-top", OTHER, { createdAt: 2, chatKind: undefined }),
          bot("kindless-child", TEAM_COMPUTER, {
            createdAt: 3,
            chatKind: undefined,
            parentId: "top",
          }),
        ],
        NONE,
      ),
    ).toBe(OTHER);
  });

  it("passes over a bot on Traycer cloud or on no host", () => {
    expect(
      lastUsed(
        [
          bot("here", MINE, { createdAt: 1 }),
          bot("pool", POOL_HOST_ID, { createdAt: 2 }),
          bot("nowhere", null, { createdAt: 3 }),
        ],
        NONE,
      ),
    ).toBe(MINE);
  });

  it("takes a bot this window is still creating ahead of every listed one, whatever the clocks say", () => {
    expect(
      lastUsed(
        [
          bot("listed", MINE, { createdAt: 9_000 }),
          bot("creating", OTHER, { createdAt: 1 }),
        ],
        { starters: {}, pendingChatIds: ["creating"] },
      ),
    ).toBe(OTHER);
  });

  describe("on a team's computer, where the team owns the bot", () => {
    const owned = { userId: TEAM_ENVIRONMENT, ownedByViewer: false } as const;
    const starter = (
      chatId: string,
      userId: string,
    ): Record<string, string> => ({
      [chatRecordKey(TEAM_ENVIRONMENT, TEAM_COMPUTER, chatId)]: userId,
    });

    it("counts a bot its record says the person started, not a teammate's", () => {
      expect(
        lastUsed(
          [
            bot("mine", TEAM_COMPUTER, { ...owned, createdAt: 1 }),
            bot("theirs", TEAM_COMPUTER, { ...owned, createdAt: 2 }),
          ],
          {
            starters: {
              ...starter("mine", VIEWER),
              ...starter("theirs", TEAMMATE),
            },
            pendingChatIds: [],
          },
        ),
      ).toBe(TEAM_COMPUTER);
      expect(
        lastUsed(
          [
            bot("mine", MINE, { createdAt: 1 }),
            bot("theirs", TEAM_COMPUTER, { ...owned, createdAt: 2 }),
          ],
          { starters: starter("theirs", TEAMMATE), pendingChatIds: [] },
        ),
      ).toBe(MINE);
    });

    it("passes over a bot the system started", () => {
      expect(
        lastUsed(
          [
            bot("mine", MINE, { createdAt: 1 }),
            bot("system", OTHER, { createdAt: 2 }),
          ],
          {
            starters: {
              [chatRecordKey(VIEWER, OTHER, "system")]: SYSTEM_ACTOR_ID,
            },
            pendingChatIds: [],
          },
        ),
      ).toBe(MINE);
    });

    it("counts a bot with no starter only when the person owns it", () => {
      expect(
        lastUsed(
          [
            bot("mine", MINE, { createdAt: 1 }),
            bot("team-owned", TEAM_COMPUTER, { ...owned, createdAt: 2 }),
          ],
          NONE,
        ),
      ).toBe(MINE);
      expect(lastUsed([bot("own", OTHER, { createdAt: 2 })], NONE)).toBe(OTHER);
    });
  });
});
