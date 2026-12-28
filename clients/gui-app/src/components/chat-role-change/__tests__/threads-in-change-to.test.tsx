import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type {
  ChangeChatRoleResponse,
  ChatRolePlace,
} from "@traycer/protocol/host/epic/chat-role-change";
import {
  asBot,
  asThreadUnder,
  changedAnswer,
  findSentence,
  openRoleChangeWindow,
  openTaskChatsWindow,
  openWorkers,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  type RoleChangeRig,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import type { ForeseenChange } from "@/lib/chat-role-change/role-change-store";
import type { SupportedChanges } from "@/lib/chat-role-change/supported-changes";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

const ALL: SupportedChanges["changes"] = [
  { from: "agent", to: "thread" },
  { from: "agent", to: "bot" },
  { from: "thread", to: "bot" },
];

const bot = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const thread = threadUnder("thread", "parent");
const worker = workerOf("worker", "parent");
const lowerWorker = workerOf("worker", "thread");
const slackThread = {
  ...thread,
  external: {
    provider: "slack",
    conversationId: "conversation",
    title: "Help",
    url: null,
  },
};

function threadUnder(id: string, parentChatId: string): ChatRecordSummaryV116 {
  return roleChangeChat(id, {
    createdAt: 2,
    chatKind: "thread",
    parentChatId,
    parentKind: "chat",
    threadOf: "parent",
  });
}

function workerOf(id: string, parentChatId: string): ChatRecordSummaryV116 {
  return roleChangeChat(id, {
    createdAt: 3,
    chatKind: "agent",
    parentChatId,
    parentKind: "chat",
  });
}

async function setSupported(
  rig: RoleChangeRig,
  changes: SupportedChanges["changes"],
): Promise<void> {
  const timesAsked = (): number =>
    rig.host.previewRequests.filter(({ kind }) => kind === "supported").length;
  const before = timesAsked();
  rig.host.setSupported(rig.epicId, {
    kind: "supported",
    changes,
    undo: false,
  });
  rig.reconnect(ROLE_CHANGE_HOST_ID);
  await waitFor(() => expect(timesAsked()).toBe(before + 1));
}

async function openList(chat: string): Promise<readonly (string | null)[]> {
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: `Change to… ${chat}` }));
  return screen.getAllByRole("option").map((entry) => entry.textContent);
}

async function choose(chat: string, to: "thread" | "bot") {
  await openList(chat);
  await userEvent
    .setup()
    .click(screen.getByRole("option", { name: `Make ${to}…` }));
  return screen.findByRole("dialog", { name: `Make “${chat}” a ${to}?` });
}

async function make(question: HTMLElement, to: "thread" | "bot") {
  await userEvent
    .setup()
    .click(within(question).getByRole("button", { name: `Make ${to}` }));
}

/** The computer is asked about the change and gets it, both with `place`. */
async function expectSent(
  rig: RoleChangeRig,
  chatId: string,
  place: ChatRolePlace,
): Promise<void> {
  await waitFor(() => expect(rig.host.asked).toHaveLength(1));
  expect(rig.host.asked[0]).toMatchObject({ chatIds: [chatId], place });
  rig.host.respondNext(previewChange(rig.epicId, [chatId]));
  await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
  expect(rig.host.changeRequests[0]).toMatchObject({
    chatIds: [chatId],
    place,
  });
}

function refused(
  chatId: string,
  reason: string,
  connections: readonly { provider: string; kind: "conversation" }[],
): ChangeChatRoleResponse {
  return {
    results: [
      { chatId, status: "refused", reason, connections: [...connections] },
    ],
    stopped: null,
    undo: null,
  };
}

function refusedPreview(
  chatId: string,
  reason: string,
): ForeseenChange["chats"] {
  return [{ chatId, status: "refused", reason, connections: [] }];
}

/** Another device changes what the chats are, and the list shows it. */
async function changeElsewhere(
  rig: RoleChangeRig,
  chats: readonly ChatRecordSummaryV116[],
): Promise<void> {
  rig.host.setListChats(chats);
  act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
  await waitFor(() =>
    expect(chats.map(({ chatId }) => rig.chatRecord(chatId)?.chatKind)).toEqual(
      chats.map(({ chatKind }) => chatKind),
    ),
  );
}

describe.each([
  ["What changed in this task", openRoleChangeWindow],
  ["Bots, threads and workers", openTaskChatsWindow],
] as const)("threads in %s", (_window, open) => {
  it("makes a worker a thread of its bot, once it was asked", async () => {
    const rig = await open([bot, worker]);
    await setSupported(rig, ALL);
    await openWorkers(1);
    const question = await choose("worker", "thread");
    within(question).getByText(/will become a thread under parent\./);
    expect(rig.host.asked).toHaveLength(0);

    await make(question, "thread");
    await expectSent(rig, "worker", {
      kind: "thread",
      botChatId: "parent",
      parentChatId: "parent",
    });
    rig.host.setListChats([bot, asThreadUnder(worker, "parent", "parent")]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await findSentence("worker is a thread of parent now");
    // It can go up once more from its new place.
    expect(await openList("worker")).toEqual(["Make bot…"]);
  });

  it("makes a thread a bot, once it was asked", async () => {
    const nested = threadUnder("nested", "thread");
    const rig = await open([bot, thread, nested]);
    await setSupported(rig, ALL);
    const question = await choose("thread", "bot");
    within(question).getByText(/Its nested threads will stay with it\./);
    expect(rig.host.asked).toHaveLength(0);

    await make(question, "bot");
    await expectSent(rig, "thread", { kind: "bot" });
    rig.host.setListChats([
      bot,
      asBot(thread),
      asThreadUnder(nested, "thread", "thread"),
    ]);
    rig.host.respondNext(changedAnswer(["thread"], { statuses: undefined }));
    await findSentence("thread is a bot now");
  });

  it("offers only what the computer names, thread before bot and no field", async () => {
    const rig = await open([bot, thread, worker]);
    await setSupported(rig, ALL);
    await openWorkers(1);
    expect(await openList("worker")).toEqual(["Make thread…", "Make bot…"]);
    expect(screen.queryByRole("combobox")).toBeNull();
    await userEvent.setup().keyboard("{Escape}");
    expect(await openList("thread")).toEqual(["Make bot…"]);

    await setSupported(rig, [{ from: "agent", to: "thread" }]);
    expect(await openList("worker")).toEqual(["Make thread…"]);
    expect(
      screen.queryByRole("button", { name: "Change to… thread" }),
    ).toBeNull();
  });
});

it.each([
  {
    where: "a thread",
    chats: [bot, thread, lowerWorker],
    under: "thread",
  },
  {
    where: "a worker of a worker of a thread",
    chats: [
      bot,
      thread,
      workerOf("middle", "thread"),
      workerOf("lower", "middle"),
      workerOf("worker", "lower"),
    ],
    under: "thread",
  },
  {
    where: "a thread from Slack",
    chats: [bot, slackThread, workerOf("worker", "thread")],
    under: "parent",
  },
])(
  "sends the place of the worker's own menu for a worker under $where",
  async ({ chats, under }) => {
    const rig = await openTaskChatsWindow(chats);
    await setSupported(rig, ALL);
    await openWorkers(chats.filter((chat) => chat.chatKind === "agent").length);
    const task = getOpenEpicRegistry().peek(rig.epicId);
    if (task === null) throw new Error("the task is not open");
    const place: ChatRolePlace = {
      kind: "thread",
      botChatId: "parent",
      parentChatId: under,
    };
    expect(workerThreadPlace(task.store.getState(), "worker")).toEqual(place);

    const question = await choose("worker", "thread");
    within(question).getByText(new RegExp(`a thread under ${under}\\.`));
    await make(question, "thread");
    await expectSent(rig, "worker", place);
  },
);

it("keeps the place that was asked about when the thread there is archived meanwhile", async () => {
  const rig = await openTaskChatsWindow([bot, thread, lowerWorker]);
  await setSupported(rig, ALL);
  await openWorkers(1);
  const question = await choose("worker", "thread");
  rig.host.setListChats([
    bot,
    { ...thread, archived: true, archivedAt: 7, revision: 2 },
    lowerWorker,
  ]);
  act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
  await waitFor(() => expect(rig.chatRecord("thread")?.archivedAt).toBe(7));

  await make(question, "thread");
  await expectSent(rig, "worker", {
    kind: "thread",
    botChatId: "parent",
    parentChatId: "thread",
  });
  rig.host.respondNext(refused("worker", "not-a-bot", []));
  await screen.findByText("Couldn't change: that bot cannot take it");
  // The next question has the place of now.
  within(await choose("worker", "thread")).getByText(/a thread under parent\./);
});

it.each([
  { what: "a thread", chatId: "thread", place: { kind: "bot" } },
  {
    what: "a worker under it",
    chatId: "worker",
    place: { kind: "thread", botChatId: "parent", parentChatId: "thread" },
  },
] as const)(
  "repeats the refused change of $what on Try again without asking again",
  async ({ chatId, place }) => {
    const rig = await openTaskChatsWindow([bot, thread, lowerWorker]);
    await setSupported(rig, ALL);
    await openWorkers(1);
    await make(await choose(chatId, place.kind), place.kind);
    await expectSent(rig, chatId, place);
    rig.host.respondNext(refused(chatId, "busy", []));
    await userEvent
      .setup()
      .click(
        await screen.findByRole("button", { name: `Try again: ${chatId}` }),
      );
    rig.host.respondNext(previewChange(rig.epicId, [chatId]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests[1]).toMatchObject({
      chatIds: [chatId],
      place,
    });
  },
);

it.each([
  {
    answer: "it could be changed",
    chats: previewChange("", ["worker"]).chats,
    words: "Couldn't change: it was changed somewhere else",
  },
  {
    answer: "it is busy",
    chats: refusedPreview("worker", "busy"),
    words: "Couldn't change: it is busy",
  },
])(
  "asks the thread's question once a worker became one, when the computer says $answer",
  async ({ chats, words }) => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await setSupported(rig, ALL);
    await openWorkers(1);
    await make(await choose("worker", "bot"), "bot");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    await changeElsewhere(rig, [
      bot,
      asThreadUnder(worker, "parent", "parent"),
    ]);
    rig.host.respondNext({ ...previewChange(rig.epicId, []), chats });
    await screen.findByText(words);
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();

    within(await choose("worker", "bot")).getByText(
      /Its nested threads will stay with it\./,
    );
    expect(rig.host.asked).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(0);
  },
);

it("offers no Try again once the thread above the worker is a bot, and asks for that bot then", async () => {
  const rig = await openTaskChatsWindow([bot, thread, lowerWorker]);
  await setSupported(rig, ALL);
  await openWorkers(1);
  await make(await choose("worker", "thread"), "thread");
  await waitFor(() => expect(rig.host.asked).toHaveLength(1));
  rig.host.failNext("not-sent");
  await screen.findByRole("button", { name: "Try again: worker" });
  await changeElsewhere(rig, [bot, asBot(thread), lowerWorker]);
  await openWorkers(1);
  screen.getByText("Couldn't change");
  expect(
    screen.queryByRole("button", { name: "Try again: worker" }),
  ).toBeNull();

  await make(await choose("worker", "thread"), "thread");
  await waitFor(() =>
    expect(rig.host.asked.map(({ place }) => place)).toEqual([
      { kind: "thread", botChatId: "parent", parentChatId: "thread" },
      { kind: "thread", botChatId: "thread", parentChatId: "thread" },
    ]),
  );
});

it.each([
  {
    which: "is a conversation from Slack",
    chats: [bot, slackThread],
  },
  {
    which: "has conversations from Slack",
    chats: [
      bot,
      thread,
      {
        ...slackThread,
        chatId: "lower",
        title: "lower",
        parentChatId: "thread",
      },
    ],
  },
])("says of a thread that it $which", async ({ which, chats }) => {
  const rig = await openTaskChatsWindow(chats);
  await setSupported(rig, ALL);
  await make(await choose("thread", "bot"), "bot");
  await expectSent(rig, "thread", { kind: "bot" });
  rig.host.respondNext(
    refused("thread", "outside-conversation", [
      { provider: "slack", kind: "conversation" },
    ]),
  );
  await screen.findByText(`Couldn't change: it ${which}`);
  expect(
    screen.queryByRole("button", { name: "Try again: thread" }),
  ).toBeNull();
});
