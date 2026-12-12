import { afterEach, describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";
import {
  botDeleteBlock,
  botDeletePlan,
} from "@/lib/task-bots/bot-delete-guard";
import type {
  EpicStreamClientFactory,
  OpenEpicState,
} from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const BOT = "guard-bot";
const OTHER_BOT = "guard-other-bot";
const THREAD = "guard-thread";
const WORKER = "guard-worker";
const DIRECT_WORKER = "guard-direct-worker";

const streamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const opened: OpenedStoreForTest[] = [];

afterEach(() => {
  for (const handle of opened) handle.dispose();
  opened.length = 0;
});

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { title: id, hostId: "guard-host", ...overrides });
}

const bot = (id: string, overrides: Partial<ChatProjection>) =>
  chat(id, { chatKind: "bot", ...overrides });

/** The bot's own thread and a worker under the thread. */
const ownThread = chat(THREAD, {
  chatKind: "thread",
  parentId: BOT,
  threadOf: BOT,
});
const workerUnderThread = chat(WORKER, { parentId: THREAD });

/** A task state holding `chats` and the tree they sit in (`notInTree` left out). */
function stateOf(
  chats: ReadonlyArray<ChatProjection>,
  notInTree: ReadonlyArray<string>,
): OpenEpicState {
  const handle = openStoreForTest({
    epicId: "guard-task",
    userId: null,
    factories: { streamClientFactory, laneSelection: null },
    writeCommand: null,
  });
  opened.push(handle);
  handle.store.setState({
    chats: {
      allIds: chats.map((entry) => entry.id),
      byId: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
    },
    tree: fixtureTreeSlice(
      chats
        .filter((entry) => !notInTree.includes(entry.id))
        .map((entry) => ({
          id: entry.id,
          parentId: entry.parentId,
          title: entry.title,
          type: "chat",
          createdAt: 0,
          updatedAt: 0,
        })),
    ),
  });
  return handle.store.getState();
}

describe("botDeletePlan", () => {
  it("lists the bot's own chats, each under it before it, the bot last, and counts threads and workers", () => {
    const plan = botDeletePlan(
      stateOf(
        [
          bot(BOT, {}),
          ownThread,
          workerUnderThread,
          chat(DIRECT_WORKER, { parentId: BOT }),
        ],
        [],
      ),
      BOT,
    );

    expect(plan).toEqual({
      ids: [WORKER, THREAD, DIRECT_WORKER, BOT],
      threads: 1,
      workers: 2,
      blocked: null,
    });
  });

  it.each([
    { where: "directly under the bot", parentId: BOT },
    { where: "under one of its workers", parentId: DIRECT_WORKER },
  ])("refuses a bot with another bot $where", ({ parentId }) => {
    const plan = botDeletePlan(
      stateOf(
        [
          bot(BOT, {}),
          chat(DIRECT_WORKER, { parentId: BOT }),
          bot(OTHER_BOT, { parentId }),
        ],
        [],
      ),
      BOT,
    );

    expect(plan.blocked).toBe("Another bot is under this one.");
  });

  it("refuses a thread under the bot that belongs to another bot", () => {
    const plan = botDeletePlan(
      stateOf(
        [
          bot(BOT, {}),
          bot(OTHER_BOT, {}),
          chat(THREAD, {
            chatKind: "thread",
            parentId: BOT,
            threadOf: OTHER_BOT,
          }),
        ],
        [],
      ),
      BOT,
    );

    expect(plan.blocked).toBe("A thread under it belongs to another bot.");
  });

  it("refuses a bot with a thread filed under another chat", () => {
    const plan = botDeletePlan(
      stateOf(
        [
          bot(BOT, {}),
          bot(OTHER_BOT, {}),
          chat(THREAD, {
            chatKind: "thread",
            parentId: OTHER_BOT,
            threadOf: BOT,
          }),
        ],
        [],
      ),
      BOT,
    );

    expect(plan.blocked).toBe("One of its threads is under another chat.");
  });

  it("names nothing while the bot has no row in the tree", () => {
    const plan = botDeletePlan(stateOf([bot(BOT, {})], [BOT]), BOT);

    expect(plan).toEqual({
      ids: [],
      threads: 0,
      workers: 0,
      blocked: "It is still loading.",
    });
  });
});

describe("botDeleteBlock", () => {
  const none: ReadonlySet<string> = new Set();

  it("lets a bot go when another active, settled bot stays", () => {
    const state = stateOf([bot(BOT, {}), bot(OTHER_BOT, {})], []);

    expect(botDeleteBlock(state, [BOT], none)).toBeNull();
  });

  it("blocks a bot with another bot anywhere under it, whatever else stays", () => {
    const state = stateOf(
      [
        bot(BOT, {}),
        chat(DIRECT_WORKER, { parentId: BOT }),
        bot(OTHER_BOT, { parentId: DIRECT_WORKER }),
        bot("guard-third-bot", {}),
      ],
      [],
    );

    expect(botDeleteBlock(state, [BOT], none)).toEqual({
      botId: BOT,
      reason: "nested-bot",
    });
  });

  it.each([
    {
      why: "an archived bot",
      other: bot(OTHER_BOT, { archivedAt: 1 }),
      deleting: none,
      ids: [BOT],
    },
    {
      why: "a bot whose own delete is running",
      other: bot(OTHER_BOT, {}),
      deleting: new Set([OTHER_BOT]),
      ids: [BOT],
    },
    {
      why: "a bot deleted in the same batch",
      other: bot(OTHER_BOT, {}),
      deleting: none,
      ids: [BOT, OTHER_BOT],
    },
  ])("does not count $why as a bot that stays", ({ other, deleting, ids }) => {
    const state = stateOf([bot(BOT, {}), other], []);

    expect(botDeleteBlock(state, ids, deleting)).toEqual({
      botId: BOT,
      reason: "last",
    });
  });

  it("does not count a provisional bot as one that stays", () => {
    const state = stateOf([bot(BOT, {}), bot(OTHER_BOT, {})], []);
    const provisional: OpenEpicState = {
      ...state,
      recordStandIns: {
        ...state.recordStandIns,
        provisionalChatSourceHosts: { [OTHER_BOT]: "guard-host" },
      },
    };

    expect(botDeleteBlock(provisional, [BOT], none)).toEqual({
      botId: BOT,
      reason: "last",
    });
  });
});
