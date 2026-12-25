import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { cloudChat } from "../../../ui/task/__tests__/fixtures";
import { botLines, DEFAULT_VIEW, taskModel } from "../../../ui/task/lists";
import { openTask } from "../task";
import { fakeComputer, recordFeed, type FakeComputer } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);
// Vitest finds no named export on the app's stub, so this loads the icons.
vi.mock(
  "lucide-react",
  () =>
    import(
      "../../../../../gui-app/node_modules/lucide-react/dist/esm/lucide-react.mjs" as string
    ),
);

function bot(
  chatId: string,
  over: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
  return {
    chatId,
    title: chatId,
    ownerUserId: "me",
    originHostId: "here",
    origin: "own",
    parentChatId: "",
    parentKind: "none",
    chatKind: "bot",
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    archivedAt: null,
    pendingMove: false,
    isTitleEditedByUser: false,
    runSettingsSummary: "",
    visibility: "task",
    publicId: chatId,
    ownerEpoch: 1,
    revision: 1,
    docResident: false,
    head: null,
    evicted: false,
    ...over,
  };
}

/** A chat only Traycer cloud lists. */
function shared(
  chatId: string,
  ownerUserId: string,
  isOwnedByViewer: boolean,
): CloudChatSummaryV16 {
  return cloudChat(chatId, {
    identity: { taskId: "task", chatId, ownerUserId },
    isOwnedByViewer,
  });
}

const elsewhere = { origin: "foreign", originHostId: "elsewhere" } as const;
const settle = () => vi.advanceTimersByTimeAsync(50);

let home: FakeComputer;
let cloud: FakeComputer;
let records: ChatRecordSummaryV116[];
beforeEach(() => {
  vi.useFakeTimers();
  home = fakeComputer();
  cloud = fakeComputer();
  records = [bot("one", { originHostId: home.hostId })];
  home.answer("epic.listChatRecords", () => ({
    kind: "snapshot",
    listStamp: null,
    publicationRedirectRevision: null,
    chats: records,
  }));
  home.answer("epic.listCloudChats", () => ({ chats: [] }));
  home.answer("environment.list", () => ({ environments: [] }));
});
afterEach(() => {
  vi.useRealTimers();
});

/** Opens the task as the Bots list does, and reads that list's bots. */
function follow() {
  const task = openTask({ ...home.computer, pool: () => cloud.remote }, "task");
  onTestFinished(task.subscribe(() => undefined));
  return {
    status: () => task.get().status,
    bots: () =>
      botLines(
        taskModel({
          taskId: "task",
          live: task.get(),
          viewerId: "me",
          places: new Map(),
          now: 1,
        }),
        DEFAULT_VIEW,
      )
        .flatMap((line) => (line.type === "chat" ? [line.id] : []))
        .sort(),
  };
}

it("lists the bots of the person's other computers when they arrive", async () => {
  const { bots } = follow();
  await settle();
  expect(bots()).toEqual(["one"]);

  const pushed = bot("pushed", elsewhere);
  records = [...records, pushed];
  recordFeed(home).emit(
    {
      kind: "upsert",
      hasBinaryPayload: false,
      epicId: "task",
      chatId: pushed.chatId,
      revision: pushed.revision,
      listRevision: { epoch: "e", revision: 1 },
      record: pushed,
    },
    null,
  );
  await settle();
  expect(bots()).toEqual(["one", "pushed"]);

  // A computer that announces nothing is read again anyway.
  records = [...records, bot("quiet", elsewhere)];
  await vi.advanceTimersByTimeAsync(20_000);
  expect(bots()).toEqual(["one", "pushed", "quiet"]);
});

it("lists a bot the person made on a team's computer", async () => {
  records.push(bot("on-team", { ownerUserId: "env_team", origin: "own" }));
  const { bots } = follow();
  await settle();
  expect(bots()).toEqual(["on-team", "one"]);
});

it("lists teammates' bots and the ones a team owns", async () => {
  home.answer("epic.listCloudChats", () => ({
    chats: [shared("theirs", "teammate", false)],
  }));
  home.answer("environment.list", () => ({
    environments: [
      {
        environmentId: "env_team",
        ownerKind: "organization",
        ownerId: "team",
        roomId: "room",
        label: "Team",
        effectiveRole: "editor",
        kind: "team",
        hostCount: 1,
        providerHandle: null,
      },
    ],
  }));
  const { bots } = follow();
  await settle();
  const [lane] = cloud.open("environment.chats.subscribe");
  lane.emitStatus("open");
  lane.emit(
    {
      kind: "snapshot",
      hasBinaryPayload: false,
      generation: 1,
      chats: [shared("teams", "env_team", false)],
    },
    null,
  );
  await settle();
  expect(bots()).toEqual(["one", "teams", "theirs"]);
});

it("keeps the bots it has while a later read fails, and recovers", async () => {
  home.fail("epic.listChatRecords", "Lost.");
  const { bots, status } = follow();
  await vi.advanceTimersByTimeAsync(10_000);
  expect([status(), bots()]).toEqual(["failed", []]);

  home.answer("epic.listChatRecords", () => ({
    kind: "snapshot",
    listStamp: null,
    publicationRedirectRevision: null,
    chats: records,
  }));
  await vi.advanceTimersByTimeAsync(20_000);
  expect([status(), bots()]).toEqual(["ready", ["one"]]);

  home.fail("epic.listChatRecords", "Lost.");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(bots()).toEqual(["one"]);
});
