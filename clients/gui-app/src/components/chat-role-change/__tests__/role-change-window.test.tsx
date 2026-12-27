import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangeChatRoleResponse } from "@traycer/protocol/host/epic/chat-role-change";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  chooseFor,
  findSentence,
  openRoleChangeWindow,
  openWorkers,
  previewChange,
  querySentence,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  type RoleChangeRig,
} from "./role-change-rig";

const own = "A bot of its own";
const bot = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});

async function changeWorkerToBot(
  undo: ChangeChatRoleResponse["undo"] | undefined,
): Promise<{
  readonly rig: RoleChangeRig;
  readonly beforeCopy: string | null;
}> {
  const rig = await openRoleChangeWindow([bot, worker]);
  const beforeCopy = screen.getByRole("group", { name: "Before" }).textContent;
  await openWorkers(1);
  await chooseFor("worker", own);
  await waitFor(() => expect(rig.host.asked).toHaveLength(1));
  rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
  await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
  rig.host.setListChats([bot, asBot(worker)]);
  rig.host.respondNext(
    changedAnswer(["worker"], { statuses: undefined, undo }),
  );
  await findSentence("worker is a bot now");
  return { rig, beforeCopy };
}

describe("the role change in the migration window", () => {
  it("keeps Before unchanged, lights the moved chat, and undoes it from the heading", async () => {
    const { rig, beforeCopy } = await changeWorkerToBot(undefined);
    expect(screen.getByRole("button", { name: "Undo" })).not.toBeNull();
    expect(screen.getByRole("group", { name: "Before" }).textContent).toBe(
      beforeCopy,
    );
    expect(
      within(screen.getByRole("group", { name: "Now" }))
        .getByRole("button", { name: "worker" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(rig.host.changeRequests[0]).toMatchObject({
      kind: "change",
      place: { kind: "bot" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests[1]).toMatchObject({
      kind: "undo",
      undoId: "role-change-undo",
    });
    rig.host.setListChats([bot, asWorkerOf(asBot(worker), "parent")]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: null }),
    );
    await waitFor(() =>
      expect(querySentence("worker is a bot now")).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "1 worker" })).not.toBeNull();
    expect(screen.getByRole("group", { name: "Before" }).textContent).toBe(
      beforeCopy,
    );
    expect(rig.host.asked).toHaveLength(1);
  });

  it("moves a worker under another bot and shows the new parent in the sentence", async () => {
    const source = roleChangeChat("source", { createdAt: 1, chatKind: "bot" });
    const destination = roleChangeChat("destination", {
      createdAt: 2,
      chatKind: "bot",
    });
    const worker = roleChangeChat("worker", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([source, destination, worker]);
    await openWorkers(1);
    await chooseFor("worker", "destination");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      source,
      destination,
      asWorkerOf(worker, "destination"),
    ]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await findSentence("worker works for destination now");
    // On both sides, so its new bot is open.
    expect(
      screen
        .getAllByRole("button", { name: "worker" })
        .map((row) => row.getAttribute("aria-pressed")),
    ).toEqual(["true", "true"]);
    expect(rig.host.changeRequests[0]).toMatchObject({
      kind: "change",
      place: { kind: "agent", botChatId: "destination" },
    });
  });

  it("moves a bot under another bot and shows the new parent", async () => {
    const source = roleChangeChat("source", { createdAt: 1, chatKind: "bot" });
    const destination = roleChangeChat("destination", {
      createdAt: 2,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([source, destination]);
    await chooseFor("source", "destination");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["source"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([destination, asWorkerOf(source, "destination")]);
    rig.host.respondNext(
      changedAnswer(["source"], { statuses: undefined, undo: undefined }),
    );
    await findSentence("source works for destination now");
    expect(rig.host.changeRequests[0]).toMatchObject({
      kind: "change",
      place: { kind: "agent", botChatId: "destination" },
    });
  });

  it("draws a thread under a worker and keeps that worker's workers visible", async () => {
    const thread = roleChangeChat("thread", {
      createdAt: 3,
      chatKind: "thread",
      parentChatId: "worker",
      parentKind: "chat",
      threadOf: "worker",
    });
    const nestedWorker = roleChangeChat("nested-worker", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "worker",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([bot, worker, thread, nestedWorker]);
    await openWorkers(2);
    const now = within(screen.getByRole("group", { name: "Now" }));
    expect(now.getByRole("button", { name: "worker" })).not.toBeNull();
    expect(now.getByRole("button", { name: "nested-worker" })).not.toBeNull();
    expect(now.getAllByRole("button", { name: "thread" })).toHaveLength(1);
    expect(
      within(screen.getByRole("group", { name: "Before" })).getAllByRole(
        "button",
        { name: "thread" },
      ),
    ).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("does not show Undo when its time has passed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await changeWorkerToBot({
      undoId: "expired",
      until: Date.now() + 1_000,
    });
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("lets a newer completed change replace the heading", async () => {
    const first = roleChangeChat("first", { createdAt: 1, chatKind: "bot" });
    const second = roleChangeChat("second", { createdAt: 2, chatKind: "bot" });
    const target = roleChangeChat("target", { createdAt: 3, chatKind: "bot" });
    const rig = await openRoleChangeWindow([first, second, target]);
    const firstChange = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "first", kind: "bot" }],
      place: { kind: "agent", botChatId: "target" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["first"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([asWorkerOf(first, "target"), second, target]);
    rig.host.respondNext(
      changedAnswer(["first"], { statuses: undefined, undo: undefined }),
    );
    await firstChange;
    await findSentence("first works for target now");

    const secondChange = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "second", kind: "bot" }],
      place: { kind: "agent", botChatId: "target" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(previewChange(rig.epicId, ["second"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.setListChats([
      asWorkerOf(first, "target"),
      asWorkerOf(second, "target"),
      target,
    ]);
    rig.host.respondNext(
      changedAnswer(["second"], { statuses: undefined, undo: undefined }),
    );
    await secondChange;
    await findSentence("second works for target now");
    expect(querySentence("first works for target now")).toBeNull();
  });

  it("does not expose Undo until a refreshed computer reports support", async () => {
    const { rig } = await changeWorkerToBot(undefined);
    expect(screen.getByRole("button", { name: "Undo" })).not.toBeNull();
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [
        { from: "agent", to: "bot" },
        { from: "agent", to: "agent" },
        { from: "bot", to: "agent" },
      ],
      undo: false,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(),
    );
  });

  it("holds Undo closed after reconnect until support answers", async () => {
    const { rig } = await changeWorkerToBot(undefined);
    const release = rig.host.holdSupported();
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(
        rig.host.previewRequests.some(({ kind }) => kind === "supported"),
      ).toBe(true),
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    act(() => release());
    expect(await screen.findByRole("button", { name: "Undo" })).not.toBeNull();
  });

  it("retries the same Undo request when its first answer is not known", async () => {
    const { rig } = await changeWorkerToBot(undefined);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: ["not-known"], undo: null }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(querySentence("worker is a bot now")).not.toBeNull();
    expect(screen.queryByText(/Couldn't undo/)).toBeNull();
    rig.host.setListChats([bot, asWorkerOf(asBot(worker), "parent")]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: null }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(3));
    await waitFor(() =>
      expect(querySentence("worker is a bot now")).toBeNull(),
    );
    expect(rig.host.changeRequests[2]).toEqual(rig.host.changeRequests[1]);
  });

  it("retries the same Undo request when no answer came", async () => {
    const { rig } = await changeWorkerToBot(undefined);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.failNext("arrived");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(screen.queryByText(/Couldn't undo/)).toBeNull();
    rig.host.setListChats([bot, asWorkerOf(asBot(worker), "parent")]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: null }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(3));
    expect(rig.host.changeRequests[2]).toEqual(rig.host.changeRequests[1]);
    await waitFor(() =>
      expect(querySentence("worker is a bot now")).toBeNull(),
    );
  });

  it.each([
    { reason: "busy", words: "Couldn't undo: it is busy.", canTry: true },
    {
      reason: "clock-wrong",
      words: "Couldn't undo: the clock on Studio Mac is wrong.",
      canTry: true,
    },
    {
      reason: "changed-since-asked",
      words: "Couldn't undo: it was changed again.",
      canTry: false,
    },
    {
      reason: "undo-over",
      words: "Couldn't undo: it is too late.",
      canTry: false,
    },
    { reason: "host-added-reason", words: "Couldn't undo.", canTry: true },
  ])("shows the $reason Undo refusal", async ({ reason, words, canTry }) => {
    const { rig } = await changeWorkerToBot(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    if (reason === "undo-over")
      rig.host.respondNext({
        results: [],
        stopped: { reason, connections: [] },
        undo: null,
      });
    else
      rig.host.respondNext({
        results: [
          { chatId: "worker", status: "refused", reason, connections: [] },
        ],
        stopped: null,
        undo: null,
      });
    await waitFor(() =>
      expect(
        screen.getByRole("dialog", { name: "What changed in this task" })
          .textContent,
      ).toContain(words),
    );
    const tryAgain = screen.queryByRole("button", { name: "Try again" });
    expect(tryAgain !== null).toBe(canTry);
  });

  it("continues out of the window while a change is waiting for its answer", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    const start = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    rig.host.setListChats([bot, asBot(worker)]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await start;
    expect(rig.host.changeRequests).toHaveLength(1);
  });
});
