import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { TaskChatsWindow } from "@/components/chat-role-change/task-chats-window";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  asBot,
  asWorkerOf,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openWorkers,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
  type RoleChangeRig,
} from "./role-change-rig";
import {
  changedIds,
  openTaskChats as prepareTaskChats,
  pickRows,
  previewSeveral,
  rowIsPressed,
  resultSeveral,
  supportAnswer,
  type SupportAnswer,
} from "./several-chats-support";

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: (entry: { readonly hostId: string } | null) =>
    entry === null
      ? null
      : (globalThis.__roleChangeAvailability?.get(entry.hostId) ?? null),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    globalThis.__roleChangeBinding?.hostClients.get(hostId) ?? null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => globalThis.__roleChangeBinding?.binding ?? null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => ({
    ...mockLocalHostEntry,
    hostId,
    label: hostId === ROLE_CHANGE_OFFICE_HOST_ID ? "Office PC" : "Studio Mac",
  }),
}));

const bot = roleChangeChat("bot", { chatKind: "bot", createdAt: 1 });

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

async function openTaskChats(
  chats: readonly ChatRecordSummaryV116[],
): Promise<RoleChangeRig> {
  return prepareTaskChats(chats, async (rig, tabId) => {
    render(
      <TaskChatsWindow epicId={rig.epicId} tabId={tabId} onClose={vi.fn()} />,
      { wrapper: rig.wrapper },
    );
    await screen.findByRole("dialog", { name: "Bots, threads and workers" });
    return rig;
  });
}

async function openTaskChatsWithSupport(
  chats: readonly ChatRecordSummaryV116[],
  hostAnswer: SupportAnswer,
  officeAnswer: SupportAnswer,
): Promise<RoleChangeRig> {
  const rig = await makeRoleChangeRig(chats);
  rig.host.setSupported(rig.epicId, hostAnswer);
  rig.office.setSupported(rig.epicId, officeAnswer);
  await rig.render();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "What changed in this task" }),
    ).toBeNull(),
  );
  const tabId = useEpicCanvasStore
    .getState()
    .openEpicTabInBackground(rig.epicId, undefined);
  render(
    <TaskChatsWindow epicId={rig.epicId} tabId={tabId} onClose={vi.fn()} />,
    { wrapper: rig.wrapper },
  );
  await screen.findByRole("dialog", { name: "Bots, threads and workers" });
  return rig;
}

function nowRow(name: string): HTMLElement {
  return screen.getAllByRole("button", { name }).slice(-1)[0];
}

async function openTaskWorkers(index: number): Promise<void> {
  const toggles = screen.getAllByRole("button", {
    name: /^\d+ workers?$/,
  });
  const toggle = toggles[index];
  await userEvent.setup().click(toggle);
  await waitFor(() =>
    expect(toggle.getAttribute("aria-expanded")).toBe("true"),
  );
}

function expectPickedCount(count: number): void {
  expect(
    screen
      .getAllByRole("status")
      .some((status) => status.textContent === `${String(count)} selected`),
  ).toBe(true);
}

describe("picking chats in the two windows", () => {
  it("uses Ctrl, Cmd, Shift, and Space in the task window", async () => {
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 3,
    });
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 4,
    });
    const fourth = roleChangeChat("fourth", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 5,
    });
    const other = roleChangeChat("other worker", {
      chatKind: "agent",
      parentChatId: "other bot",
      parentKind: "chat",
      createdAt: 7,
    });
    const otherSecond = roleChangeChat("other second worker", {
      chatKind: "agent",
      parentChatId: "other bot",
      parentKind: "chat",
      createdAt: 8,
    });
    const otherBot = roleChangeChat("other bot", {
      chatKind: "bot",
      createdAt: 6,
    });
    await openTaskChats([
      bot,
      first,
      second,
      third,
      fourth,
      otherBot,
      other,
      otherSecond,
    ]);
    await openTaskWorkers(0);
    pickRows(["first", "second"], false);
    await screen.findAllByText("2 selected");
    fireEvent.click(nowRow("third"), { metaKey: true });
    await screen.findAllByText("3 selected");
    fireEvent.click(nowRow("fourth"), { shiftKey: true });
    expect(rowIsPressed("third")).toBe(true);
    expect(rowIsPressed("fourth")).toBe(true);
    expect(rowIsPressed("first")).toBe(false);
    expect(rowIsPressed("second")).toBe(false);

    await openTaskWorkers(1);
    const user = userEvent.setup();
    const otherWorkerRow = nowRow("other worker");
    fireEvent.click(otherWorkerRow, { shiftKey: true });
    expect(rowIsPressed("other worker")).toBe(true);
    expect(rowIsPressed("fourth")).toBe(false);
    otherWorkerRow.focus();
    await user.keyboard("{Control>}[Space]{/Control}");
    expect(rowIsPressed("other worker")).toBe(false);
    await user.click(otherWorkerRow);
    await user.keyboard("{Meta>}[Space]{/Meta}");
    expect(rowIsPressed("other worker")).toBe(false);
    await user.click(otherWorkerRow);
    const otherSecondRow = nowRow("other second worker");
    otherSecondRow.focus();
    await user.keyboard("{Shift>}[Space>]");
    fireEvent.click(otherSecondRow, { shiftKey: true });
    await user.keyboard("[/Space]{/Shift}");
    expect(rowIsPressed("other worker")).toBe(true);
    expect(rowIsPressed("other second worker")).toBe(true);
  });

  it("keeps Before the same when a multi-pick changes in the first window", async () => {
    const target = roleChangeChat("target", { chatKind: "bot", createdAt: 1 });
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "target",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "target",
      parentKind: "chat",
      createdAt: 3,
    });
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "target",
      parentKind: "chat",
      createdAt: 4,
    });
    const fourth = roleChangeChat("fourth", {
      chatKind: "agent",
      parentChatId: "target",
      parentKind: "chat",
      createdAt: 5,
    });
    const rig = await openRoleChangeWindow([
      target,
      first,
      second,
      third,
      fourth,
    ]);
    await openWorkers(4);
    fireEvent.click(nowRow("first"));
    fireEvent.click(nowRow("second"), { ctrlKey: true });
    fireEvent.click(nowRow("third"), { metaKey: true });
    fireEvent.click(nowRow("fourth"), { shiftKey: true });
    await screen.findAllByText("2 selected");
    expect(rowIsPressed("third")).toBe(true);
    expect(rowIsPressed("fourth")).toBe(true);
    nowRow("fourth").focus();
    await userEvent.setup().keyboard(" ");
    expect(rowIsPressed("fourth")).toBe(true);
    expect(rowIsPressed("third")).toBe(false);
    pickRows(["first", "second"], false);
    fireEvent.click(screen.getByRole("button", { name: "Change to…" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Bots of their own" }),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([target, asBot(first), asBot(second), third, fourth]);
    rig.host.respondNext(resultSeveral(["first", "second"], []));
    await screen.findAllByText("2 chats changed");
    const before = screen.getAllByRole("group", { name: "Before" });
    expect(before).toHaveLength(1);
    const beforeRows = within(before[0]).getAllByRole("button");
    expect(beforeRows.map((row) => row.textContent)).toEqual([
      "target",
      "first",
      "second",
      "third",
      "fourth",
    ]);
    expect(changedIds(rig)).toEqual([["first", "second"]]);
  });

  it("does not add an unavailable or in-flight chat, then drops deleted picks", async () => {
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 3,
    });
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 4,
    });
    const busy = roleChangeChat("busy", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 5,
    });
    const thread = roleChangeChat("thread", {
      chatKind: "thread",
      parentChatId: "bot",
      parentKind: "chat",
      threadOf: "bot",
      createdAt: 6,
    });
    const rig = await openTaskChats([bot, first, second, third, busy, thread]);
    const pendingBusy = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "busy", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewSeveral(rig.epicId, ["busy"], [], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await openTaskWorkers(0);
    pickRows(["first", "second", "third"], false);
    fireEvent.click(nowRow("thread"), { ctrlKey: true });
    fireEvent.click(nowRow("busy"), { ctrlKey: true });
    expectPickedCount(3);

    rig.host.setListChats([bot, second, third, busy, thread]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    await screen.findAllByText("2 selected");
    rig.host.setListChats([bot, third, busy, thread]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    await waitFor(() => expect(rowIsPressed("third")).toBe(true));
    expect(screen.queryByText("2 selected")).toBeNull();
    rig.host.setListChats([bot, third, asBot(busy), thread]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    rig.host.respondNext(resultSeveral(["busy"], []));
    await pendingBusy;
  });

  it("uses the picked row's list for all picked chats and another row's list alone", async () => {
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 3,
    });
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 4,
    });
    await openTaskChats([bot, first, second, third]);
    await openTaskWorkers(0);
    pickRows(["first", "second"], false);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Change to… 2 chats" })
        .slice(-1)[0],
    );
    await screen.findByText("Change 2 chats to");
    await userEvent.setup().keyboard("{Escape}");
    fireEvent.click(screen.getByRole("button", { name: "Change to… third" }));
    expect(rowIsPressed("third")).toBe(true);
    expect(rowIsPressed("first")).toBe(false);
    expect(rowIsPressed("second")).toBe(false);
  });

  it("shows common places, omits unsupported kinds, and names disabled computers", async () => {
    const studioBot = roleChangeChat("Studio bot", {
      chatKind: "bot",
      createdAt: 1,
    });
    const studioWorker = roleChangeChat("Studio worker", {
      chatKind: "agent",
      parentChatId: "Studio bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const officeBot = roleChangeChat("Office bot", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("Office worker", {
      chatKind: "agent",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      parentChatId: "Office bot",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openTaskChats([
      studioBot,
      studioWorker,
      officeBot,
      officeWorker,
    ]);
    rig.host.setListChats([studioBot, studioWorker, officeBot, officeWorker]);
    rig.office.setListChats([officeBot, officeWorker]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_OFFICE_HOST_ID);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a chat" }), {
      target: { value: "worker" },
    });
    await screen.findByRole("button", { name: "Office worker" });
    pickRows(["Studio worker", "Office worker"], false);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Change to… 2 chats" })
        .slice(-1)[0],
    );
    await screen.findByRole("option", { name: "Bots of their own" });
    const bots = screen
      .getAllByRole("option")
      .filter((option) =>
        ["Studio bot", "Office bot"].some((name) =>
          option.textContent.includes(name),
        ),
      );
    expect(bots).toHaveLength(2);
    for (const option of bots) {
      expect(option.getAttribute("aria-disabled")).toBe("true");
      expect(option.textContent).toMatch(/Studio Mac|Office PC/);
    }
  });

  it("checks a place only when every picked worker is there", async () => {
    const source = roleChangeChat("source bot", {
      chatKind: "bot",
      createdAt: 1,
    });
    const first = roleChangeChat("first worker", {
      chatKind: "agent",
      parentChatId: "source bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second worker", {
      chatKind: "agent",
      parentChatId: "source bot",
      parentKind: "chat",
      createdAt: 3,
    });
    const other = roleChangeChat("other bot", {
      chatKind: "bot",
      createdAt: 4,
    });
    const rig = await openTaskChats([source, first, second, other]);
    await openTaskWorkers(0);
    pickRows(["first worker", "second worker"], false);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Change to… 2 chats" })
        .slice(-1)[0],
    );
    expect(
      screen
        .getByRole("option", { name: "source bot" })
        .getAttribute("data-checked"),
    ).toBe("true");
    await userEvent.setup().keyboard("{Escape}");

    rig.host.setListChats([
      source,
      asWorkerOf(first, "other bot"),
      second,
      other,
    ]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "1 worker" })).toHaveLength(
        2,
      ),
    );
    await openTaskWorkers(1);
    await screen.findByRole("button", { name: "first worker" });
    expect(rowIsPressed("first worker")).toBe(true);
    expect(rowIsPressed("second worker")).toBe(true);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Change to… 2 chats" })
        .slice(-1)[0],
    );
    expect(
      screen
        .getByRole("option", { name: "source bot" })
        .getAttribute("data-checked"),
    ).toBe("false");
    expect(
      screen
        .getByRole("option", { name: "other bot" })
        .getAttribute("data-checked"),
    ).toBe("false");
  });

  it("leaves out a kind its computer does not offer for two workers", async () => {
    const source = roleChangeChat("source bot", {
      chatKind: "bot",
      createdAt: 1,
    });
    const first = roleChangeChat("first worker", {
      chatKind: "agent",
      parentChatId: "source bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second worker", {
      chatKind: "agent",
      parentChatId: "source bot",
      parentKind: "chat",
      createdAt: 3,
    });
    const other = roleChangeChat("other bot", {
      chatKind: "bot",
      createdAt: 4,
    });
    const supported = supportAnswer([
      { from: "agent", to: "agent" },
      { from: "bot", to: "agent" },
    ]);
    await openTaskChatsWithSupport(
      [source, first, second, other],
      supported,
      supported,
    );
    await openTaskWorkers(0);
    pickRows(["first worker", "second worker"], false);
    expectPickedCount(2);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Change to… 2 chats" })
        .slice(-1)[0],
    );
    await screen.findByText("Change 2 chats to");
    expect(
      screen.queryByRole("option", { name: "Bots of their own" }),
    ).toBeNull();
    screen.getByRole("option", { name: "other bot" });
  });

  it("leaves out the picked bot", async () => {
    const source = roleChangeChat("source bot", {
      chatKind: "bot",
      createdAt: 1,
    });
    const worker = roleChangeChat("worker", {
      chatKind: "agent",
      parentChatId: "source bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const other = roleChangeChat("other bot", {
      chatKind: "bot",
      createdAt: 3,
    });
    const supported = supportAnswer([
      { from: "agent", to: "agent" },
      { from: "bot", to: "agent" },
    ]);
    await openTaskChatsWithSupport(
      [source, worker, other],
      supported,
      supported,
    );
    await openTaskWorkers(0);
    fireEvent.click(nowRow("source bot"));
    fireEvent.click(nowRow("worker"), { ctrlKey: true });
    expectPickedCount(2);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Change to… 2 chats" })
        .slice(-1)[0],
    );
    await screen.findByText("Change 2 chats to");
    screen.getByRole("option", { name: "other bot" });
    expect(screen.queryByRole("option", { name: "source bot" })).toBeNull();
  });

  it("says when the selected chats have no place in common", async () => {
    const studioBot = roleChangeChat("Studio bot", {
      chatKind: "bot",
      createdAt: 1,
    });
    const studioWorker = roleChangeChat("Studio worker", {
      chatKind: "agent",
      parentChatId: "Studio bot",
      parentKind: "chat",
      createdAt: 2,
    });
    const officeBot = roleChangeChat("Office bot", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("Office worker", {
      chatKind: "agent",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      parentChatId: "Office bot",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openTaskChatsWithSupport(
      [studioBot, studioWorker, officeBot, officeWorker],
      supportAnswer([{ from: "agent", to: "bot" }]),
      supportAnswer([{ from: "agent", to: "agent" }]),
    );
    rig.host.setListChats([studioBot, studioWorker, officeBot, officeWorker]);
    rig.office.setListChats([officeBot, officeWorker]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_OFFICE_HOST_ID);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a chat" }), {
      target: { value: "worker" },
    });
    await screen.findByRole("button", { name: "Office worker" });
    pickRows(["Studio worker", "Office worker"], false);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Change to… 2 chats" })
        .slice(-1)[0],
    );
    await screen.findByText("These chats cannot be changed together.");
    expect(
      screen.queryByRole("option", { name: "Bots of their own" }),
    ).toBeNull();
  });
});
