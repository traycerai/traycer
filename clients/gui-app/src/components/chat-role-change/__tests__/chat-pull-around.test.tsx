import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";
import {
  beginPull,
  bot,
  confirmBot,
  dispatchPointer,
  downMouse,
  expectNoChangeAsked,
  expectPullGone,
  listNow,
  moveMouse,
  overStrip,
  pullLabel,
  pullOverStrip,
  pullableRow,
  row,
  runFrame,
  secondWorker,
  setNarrow,
  up,
  worker,
} from "./chat-pull-rig";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  closeLessonWindow,
  findSentence,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openTaskChatsWindow,
  openWorkers,
  previewChange,
  renderTaskWindow,
  roleChangeChat,
  taskTab,
  ROLE_CHANGE_HOST_ID,
} from "./role-change-rig";

const thread = roleChangeChat("thread", {
  chatKind: "thread",
  parentChatId: "bot",
  parentKind: "chat",
  threadOf: "bot",
  createdAt: 4,
});

function updateRunningAnswer(epicId: string): PreviewChatRoleChangeResponse {
  return {
    kind: "change",
    epicId,
    mark: "role-change-mark",
    maxChats: 200,
    stopped: null,
    chats: [
      {
        chatId: "worker",
        status: "refused",
        reason: "update-running",
        connections: [],
      },
    ],
  };
}

describe("a pull while the window, the task or the computer changes", () => {
  it("does not pull the worker's row under Before", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    const before = screen.getByRole("group", { name: "Before" });
    const button = within(before).getByRole("button", { name: "worker" });
    expect(button.querySelector("[data-pull]")).toBeNull();
    downMouse(button);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expectNoChangeAsked(rig);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker")).toBeTruthy();
  });

  it("ends when the chat disappears", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    listNow(rig, [bot]);
    await waitFor(() => expect(screen.queryByText("worker")).toBeNull());
    const listRequests = rig.host.listRequests;
    listNow(rig, [bot, worker]);
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listRequests),
    );
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    runFrame();
    runFrame();
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("ends the pull when the task window starts migrating", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    await closeLessonWindow();
    await renderTaskWindow(rig, taskTab(rig));
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    await rig.startTaskMigration();
    await screen.findByText("Migrating your task");
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("puts a refused worker back and says the computer is updating", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(pullableRow("worker")).toBeTruthy();
    beginPull(pullableRow("worker"));
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    expect(row("worker").querySelector("[data-pull]")).toBeNull();
    rig.host.respondNext(updateRunningAnswer(rig.epicId));
    await screen.findByText("Couldn't change: it is not updated yet");
    expect(rig.host.changeRequests).toHaveLength(0);
    await screen.findByText("Drag a worker to change it");
    expect(pullableRow("worker")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 worker" })).toBeTruthy();
    expect(row("worker")).toBeTruthy();
  });

  it("does not pull from Try again after an update-running refusal", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    rig.host.respondNext(updateRunningAnswer(rig.epicId));
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker")).toBeTruthy();
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    const retry = await screen.findByRole("button", {
      name: "Try again: worker",
    });
    downMouse(retry);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("shows the offline reason without sending when a worker is dropped", async () => {
    const rig = await makeRoleChangeRig([bot, worker]);
    rig.turnComputerOff();
    await rig.renderWithoutSupported();
    await closeLessonWindow();
    await renderTaskWindow(rig, taskTab(rig));
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "worker" })).toBeNull();
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker")).toBeTruthy();
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    await screen.findByText("Couldn't change: Studio Mac is offline");
    expectNoChangeAsked(rig);
  });

  it("ends when another change of the pulled chat starts", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    const started = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.failNext("refused");
    await started;
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    runFrame();
    runFrame();
    expectPullGone("worker");
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("ends when a reconnect takes away the bot place", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    runFrame();
    runFrame();
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("keeps the hint when the first worker is awaiting a preview", async () => {
    const rig = await openTaskChatsWindow([bot, worker, secondWorker]);
    await openWorkers(2);
    pullOverStrip(pullableRow("worker"));
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(row("worker").querySelector("[data-pull]")).toBeNull();
    expect(row("second worker").querySelector("[data-pull]")).toBeTruthy();
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("offers no grip for thread only, then pulls the same worker after bot support reconnects", async () => {
    const rig = await makeRoleChangeRig([bot, worker]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
      undo: true,
    });
    await rig.render();
    await closeLessonWindow();
    await renderTaskWindow(rig, taskTab(rig));
    await openWorkers(1);
    expect(row("worker").querySelector("[data-pull]")).toBeNull();
    expectNoChangeAsked(rig);

    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    const button = await waitFor(() => pullableRow("worker"));
    beginPull(button);
    expect(pullLabel("worker")).toBeTruthy();
  });

  it("does not let a thread pull even when bot change is offered", async () => {
    const rig = await openTaskChatsWindow([bot, worker, thread]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [
        { from: "agent", to: "bot" },
        { from: "thread", to: "bot" },
      ],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await openWorkers(1);
    await screen.findByRole("button", { name: "Change to… thread" });
    const threadRow = row("thread");
    expect(threadRow.querySelector("[data-pull]")).toBeNull();
    expect(pullableRow("worker")).toBeTruthy();

    downMouse(threadRow);
    moveMouse();
    expectPullGone("thread");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("replaces and restores the lesson heading line around an Esc-cancelled pull", async () => {
    await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker").textContent).toBe("worker");
    const user = userEvent.setup();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "What changed in this task" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "Change to… worker" }),
    ).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
  });

  it("keeps the completed change in the heading when the next pull is cancelled", async () => {
    const rig = await openRoleChangeWindow([bot, worker, secondWorker]);
    await openWorkers(2);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    beginPull(pullableRow("worker"));
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    listNow(rig, [bot, asBot(worker), secondWorker]);
    await findSentence("worker is a bot now");

    beginPull(pullableRow("second worker"));
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(await findSentence("worker is a bot now")).toBeTruthy();
  });

  it("does not pull in phone layout", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    setNarrow(true);
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    const button = row("worker");
    expect(button.querySelector("[data-pull]")).toBeNull();
    downMouse(button);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expect(screen.queryByText("Drag a worker to change it")).toBeNull();
    expectNoChangeAsked(rig);
  });

  it("ends when the lesson gets as narrow as a phone during a pull", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    setNarrow(true);
    setNarrow(false);
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("shows the change of a dropped worker under Now when the lesson narrows from Before", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    setNarrow(true);
    const before = screen.getByRole("tab", { name: /^Before/ });
    fireEvent.mouseDown(before);
    expect(before.getAttribute("aria-selected")).toBe("true");
    setNarrow(false);
    pullOverStrip(pullableRow("worker"));
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    setNarrow(true);
    const now = screen.getByRole("tab", { name: /^Now/ });
    expect(now.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Changing")).toBeTruthy();
  });

  it("hides the hint for a coarse pointer while leaving the worker pullable", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === "(pointer: coarse)",
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    fireEvent(window, new Event("resize"));
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    expect(row("worker").querySelector("[data-pull]")).toBeTruthy();
    expectNoChangeAsked(rig);
  });

  it("shows no hint or grip when the computer offers no role change", async () => {
    const rig = await makeRoleChangeRig([bot, worker]);
    await rig.render();
    await closeLessonWindow();
    await renderTaskWindow(rig, taskTab(rig));
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    rig.serveOnly([]);
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(row("worker").querySelector("[data-pull]")).toBeNull(),
    );
    expect(screen.queryByText("Drag a worker to change it")).toBeNull();
  });

  it("ends when permission becomes unavailable during a pull", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    rig.setPermissionRole(null);
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    rig.setPermissionRole("owner");
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("pulls without selecting or scrolling the Before row, and only pales its own worker", async () => {
    const child = roleChangeChat("child", {
      chatKind: "agent",
      parentChatId: "worker",
      parentKind: "chat",
      createdAt: 3,
    });
    await openRoleChangeWindow([bot, worker, child]);
    await openWorkers(2);
    const now = screen.getAllByRole("group", { name: "Now" })[0];
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    beginPull(pullableRow("worker"));
    const before = screen.getByRole("group", { name: "Before" });
    expect(
      within(before)
        .getAllByRole("button")
        .every((button) => button.getAttribute("aria-pressed") === "false"),
    ).toBe(true);
    expect(scrollIntoView).not.toHaveBeenCalled();
    const workerNow = within(now).getByRole("button", { name: "worker" });
    const childNow = within(now).getByRole("button", { name: "child" });
    expect(workerNow.parentElement?.classList.contains("bg-info/14")).toBe(
      true,
    );
    expect(childNow.parentElement?.classList.contains("opacity-40")).toBe(true);
    expect(childNow.parentElement?.classList.contains("bg-info/14")).toBe(
      false,
    );
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(workerNow.parentElement?.classList.contains("bg-info/14")).toBe(
      false,
    );
  });

  it("keeps pulling a child when its worker becomes a bot above it", async () => {
    const child = roleChangeChat("child", {
      chatKind: "agent",
      parentChatId: "worker",
      parentKind: "chat",
      createdAt: 3,
    });
    const rig = await openTaskChatsWindow([bot, worker, child]);
    await openWorkers(2);
    beginPull(pullableRow("child"));
    const listRequests = rig.host.listRequests;
    listNow(rig, [bot, asBot(worker), asWorkerOf(child, "worker")]);
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listRequests),
    );
    await waitFor(() => expect(rig.chatRecord("worker")?.chatKind).toBe("bot"));
    await openWorkers(1);
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("button", { name: "child" })
          .some(
            (candidate) =>
              candidate.querySelector("span[hidden]")?.textContent ===
              "a worker for worker",
          ),
      ).toBe(true),
    );
    expect(pullLabel("child").textContent).toBe("child");
    overStrip();
    up(120, 30);
    await confirmBot("child");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(rig.host.asked[0]).toMatchObject({
      kind: "change",
      chatIds: ["child"],
    });
  });
});
