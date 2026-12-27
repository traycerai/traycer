import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useThreadBot } from "../use-thread-bot";

const OWNER = "owner-1";
const BOT_ID = "bot-chat";
const THREAD = { taskId: "task-1", botOwnerKey: OWNER, botChatId: "thread" };

interface ListedChat {
  readonly ownerUserId: string;
  readonly chatId: string;
  readonly threadOf: string | undefined;
  readonly ownerHostId: string;
}

const task = vi.hoisted(() => ({
  records: [] as ChatProjection[],
  listed: [] as ListedChat[],
}));

vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useMaybeEpicStore: (selector: (epic: unknown) => unknown) =>
    selector({
      chats: {
        byId: Object.fromEntries(task.records.map((chat) => [chat.id, chat])),
      },
    }),
}));
vi.mock(
  "@/lib/bots-in-tasks/unlabelled-cloud-chat",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/bots-in-tasks/unlabelled-cloud-chat")
    >()),
    useListedCloudChat: (read: {
      readonly ownerUserId: string | null;
      readonly chatId: string;
    }) =>
      task.listed.find(
        (chat) =>
          chat.ownerUserId === read.ownerUserId && chat.chatId === read.chatId,
      ) ?? null,
  }),
);

const recorded = (id: string, changes: Partial<ChatProjection>) =>
  chatProjection(id, { userId: OWNER, hostId: "host-thread", ...changes });
const listed = (chatId: string, threadOf: string | undefined): ListedChat => ({
  ownerUserId: OWNER,
  chatId,
  threadOf,
  ownerHostId: `listed-${chatId}`,
});

const threadBot = (openOwnerId: string | undefined) =>
  renderHook(() => useThreadBot(THREAD, openOwnerId)).result.current;
const BOT = { ...THREAD, botChatId: BOT_ID };

beforeEach(() => {
  task.records = [];
  task.listed = [];
});

describe("useThreadBot", () => {
  it("reads the bot and its own computer from the task's records", () => {
    task.records = [
      recorded("thread", { threadOf: BOT_ID }),
      recorded(BOT_ID, { hostId: "host-bot" }),
    ];

    expect(threadBot(OWNER)).toEqual({ key: BOT, hostId: "host-bot" });
  });

  it("is null for a chat that is no thread", () => {
    task.records = [recorded("thread", {})];

    expect(threadBot(OWNER)).toBeNull();
  });

  it("reads a teammate's thread, which has no record, from the cloud's list", () => {
    task.listed = [listed("thread", BOT_ID), listed(BOT_ID, undefined)];

    expect(threadBot(OWNER)).toEqual({ key: BOT, hostId: `listed-${BOT_ID}` });
  });

  it("leaves out records of the same ids that another person owns", () => {
    task.records = [
      recorded("thread", { userId: "owner-2", threadOf: "their-bot" }),
      recorded(BOT_ID, { userId: "owner-2", hostId: "their-host" }),
    ];
    task.listed = [listed("thread", BOT_ID)];

    expect(threadBot(OWNER)).toEqual({ key: BOT, hostId: null });
  });

  it("names no bot from the person's own thread when another owner's chat with its id is open", () => {
    task.records = [
      recorded("thread", { threadOf: BOT_ID }),
      recorded(BOT_ID, { hostId: "host-bot" }),
    ];

    expect(threadBot("owner-2")).toBeNull();
    expect(threadBot(undefined)).toEqual({ key: BOT, hostId: "host-bot" });
  });
});
