import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";

const own = "A bot of its own";
const bot = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});

async function changeWorkerToBot(): Promise<{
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
  rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
  await findSentence("worker is a bot now");
  return { rig, beforeCopy };
}

describe("the role change in the migration window", () => {
  it("opens a new lesson visit without the previous change heading", async () => {
    const { rig } = await changeWorkerToBot();
    expect(querySentence("worker is a bot now")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    await rig.sayNextLesson();

    const dialog = await screen.findByRole("dialog", {
      name: "What changed in this task",
    });
    await within(within(dialog).getByRole("group", { name: "Now" })).findByRole(
      "button",
      { name: "worker" },
    );
    expect(querySentence("worker is a bot now")).toBeNull();
  });

  it("clears a done heading when its bot row moves to Office PC", async () => {
    const { rig } = await changeWorkerToBot();
    const officeWorker = {
      ...asBot(worker),
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
    };
    rig.host.setListChats([bot, officeWorker]);
    const studioReads = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(studioReads),
    );
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.hostId).toBe(ROLE_CHANGE_OFFICE_HOST_ID),
    );
    await within(screen.getByRole("group", { name: "Now" })).findByRole(
      "button",
      {
        name: "worker",
      },
    );
    expect(querySentence("worker is a bot now")).toBeNull();
  });

  it("does not set a heading when the changed chat is listed as a bot on Office PC", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    const press = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const officeWorker = {
      ...asBot(worker),
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
    };
    rig.host.setListChats([bot, officeWorker]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.hostId).toBe(ROLE_CHANGE_OFFICE_HOST_ID),
    );
    rig.host.respondNext(changedAnswer(["worker"], { statuses: ["changed"] }));
    await press;
    expect(
      useRoleChangeStore
        .getState()
        .headings.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId))?.done ??
        null,
    ).toBeNull();
    expect(querySentence("worker is a bot now")).toBeNull();
  });

  it("removes a completed heading after a later move and does not restore it", async () => {
    const otherParent = roleChangeChat("other-parent", {
      createdAt: 3,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([bot, worker, otherParent]);
    await openWorkers(1);
    await chooseFor("worker", own);
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([bot, asBot(worker), otherParent]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await findSentence("worker is a bot now");

    rig.host.setListChats([
      bot,
      otherParent,
      asWorkerOf(asBot(worker), "other-parent"),
    ]);
    let reads = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() => expect(rig.host.listRequests).toBeGreaterThan(reads));
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.parentId).toBe("other-parent"),
    );
    await waitFor(() =>
      expect(querySentence("worker is a bot now")).toBeNull(),
    );

    rig.host.setListChats([
      bot,
      otherParent,
      asBot(asWorkerOf(asBot(worker), "other-parent")),
    ]);
    reads = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() => expect(rig.host.listRequests).toBeGreaterThan(reads));
    await waitFor(() => expect(rig.chatRecord("worker")?.chatKind).toBe("bot"));
    expect(querySentence("worker is a bot now")).toBeNull();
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
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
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
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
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
    const now = within(screen.getByRole("group", { name: "Now" }));
    fireEvent.click(await now.findByRole("button", { name: /2 workers/ }));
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

  it("shows the active child of an archived thread as a live bot after its bot becomes a worker", async () => {
    const source = roleChangeChat("source", { createdAt: 1, chatKind: "bot" });
    const destination = roleChangeChat("destination", {
      createdAt: 2,
      chatKind: "bot",
    });
    const archivedThread = roleChangeChat("archived-thread", {
      createdAt: 3,
      chatKind: "thread",
      parentChatId: "source",
      parentKind: "chat",
      threadOf: "source",
      archived: true,
      archivedAt: 10,
    });
    const activeChild = roleChangeChat("active-child", {
      createdAt: 4,
      chatKind: "thread",
      parentChatId: "archived-thread",
      parentKind: "chat",
      threadOf: "source",
    });
    const rig = await openRoleChangeWindow([
      source,
      destination,
      archivedThread,
      activeChild,
    ]);
    await waitFor(() =>
      expect(rig.chatRecord("active-child")?.threadOf).toBe("source"),
    );
    expect(rig.chatRecord("active-child")?.originThreadId).toBe(
      "archived-thread",
    );
    const migration = within(screen.getByTestId("epic-migration-modal"));
    const before = migration.getAllByRole("group", { name: "Before" })[0];
    const beforeCopy = before.textContent;
    const moving = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "source", kind: "bot" }],
      place: { kind: "agent", botChatId: "destination" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 0,
        threadsToBots: 1,
        archivedThreadsToBots: 1,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      asWorkerOf(source, "destination"),
      destination,
      asBot(archivedThread),
      asBot(activeChild),
    ]);
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
    await act(() => moving);
    const beforeAfter = migration.getAllByRole("group", { name: "Before" })[0];
    expect(beforeAfter.textContent).toBe(beforeCopy);
    const now = migration.getAllByRole("group", { name: "Now" })[0];
    expect(rig.chatRecord("archived-thread")?.chatKind).toBe("bot");
    expect(rig.chatRecord("active-child")?.chatKind).toBe("bot");
    expect(rig.chatRecord("active-child")?.threadOf).toBeUndefined();
    expect(
      within(now).getByRole("button", { name: "active-child" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Change to… active-child" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    await rig.sayNextLesson();
    const reopened = await screen.findByRole("dialog", {
      name: "What changed in this task",
    });
    const reopenedBefore = within(reopened).getAllByRole("group", {
      name: "Before",
    })[0];
    expect(reopenedBefore.textContent).toBe(beforeCopy);
  });

  it("shows the existing destination from the refreshed list without sending a change", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: "role-change-mark",
      maxChats: 200,
      stopped: null,
      chats: [{ chatId: "worker", status: "already-there" }],
    });
    await openWorkers(1);
    await chooseFor("worker", own);
    rig.host.setListChats([bot, asBot(worker)]);
    const previousReads = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(previousReads),
    );
    await findSentence("worker is a bot now");
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("asks about a connection when the same request reports it after reconnect", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", own);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const request = rig.host.changeRequests[0];
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    rig.host.respondNext({
      results: [
        {
          chatId: "worker",
          status: "refused",
          reason: "connected",
          connections: [{ provider: "github", kind: "channel" }],
        },
      ],
      stopped: null,
      undo: null,
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    const connectedQuestion = await screen.findByRole("dialog", {
      name: "“worker” is connected to GitHub.",
    });
    expect(connectedQuestion.textContent).toContain(
      "Only a bot can be connected to GitHub.",
    );
    expect(rig.host.changeRequests[1]).toEqual(request);
  });

  it("stops a repeated request after a changed-since-asked result", async () => {
    const otherParent = roleChangeChat("other-parent", {
      createdAt: 3,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([bot, worker, otherParent]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", own);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const firstRequest = rig.host.changeRequests[0];
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests[1]).toEqual(firstRequest);
    rig.host.setListChats([
      bot,
      otherParent,
      asWorkerOf(worker, "other-parent"),
    ]);
    rig.host.respondNext({
      results: [
        {
          chatId: "worker",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await screen.findByText("Couldn't change: it was changed somewhere else");
    await openWorkers(1);
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(rig.host.changeRequests).toHaveLength(2);
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "change"),
    ).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Try again: worker" }));
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(3));
    expect(rig.host.changeRequests[2].requestId).not.toBe(
      firstRequest.requestId,
    );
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
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await start;
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(querySentence("worker is a bot now")).toBeNull();
  });
});
