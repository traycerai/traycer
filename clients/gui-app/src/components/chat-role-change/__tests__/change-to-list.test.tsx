import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  asBot,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openWorkers,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
  type RoleChangeRig,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

const own = "A bot of its own";
const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});

const assistant = vi.hoisted(() => ({ task: false }));
afterEach(() => {
  assistant.task = false;
});
vi.mock("@/hooks/epic/use-is-assistant-task", () => ({
  useIsAssistantTask: () => assistant.task,
}));

function rowsNow(name: RegExp): readonly HTMLElement[] {
  return screen
    .getAllByRole("group", { name: "Now" })
    .flatMap((now) => within(now).queryAllByRole("button", { name }));
}

function giveToTeammate(rig: RoleChangeRig, chatId: string): void {
  const { result } = renderHook(() => useOpenEpicHandle(), {
    wrapper: rig.wrapper,
  });
  act(() =>
    result.current.store.setState(({ chats }) => ({
      chats: {
        ...chats,
        byId: {
          ...chats.byId,
          [chatId]: { ...chats.byId[chatId], ownedByViewer: false },
        },
      },
    })),
  );
}

describe("Change to…", () => {
  it("shows a worker its own bot and its computer's live bots", async () => {
    const rig = await openRoleChangeWindow([
      parent,
      roleChangeChat("other", { createdAt: 3, chatKind: "bot" }),
      roleChangeChat("archived", {
        createdAt: 4,
        chatKind: "bot",
        archived: true,
        archivedAt: 50,
      }),
      roleChangeChat("thread", {
        createdAt: 5,
        chatKind: "thread",
        parentChatId: "parent",
        parentKind: "chat",
        threadOf: "parent",
      }),
      roleChangeChat("teammate", {
        createdAt: 6,
        chatKind: "bot",
        ownerUserId: "teammate",
        origin: "foreign",
      }),
      worker,
    ]);
    giveToTeammate(rig, "teammate");
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(screen.getByRole("option", { name: own })).not.toBeNull();
    expect(
      screen
        .getByRole("option", { name: "parent" })
        .getAttribute("data-checked"),
    ).toBe("true");
    expect(screen.getByRole("option", { name: "other" })).not.toBeNull();
    expect(screen.queryByRole("option", { name: "worker" })).toBeNull();
    expect(screen.queryByRole("option", { name: "archived" })).toBeNull();
    expect(screen.queryByRole("option", { name: "thread" })).toBeNull();
    expect(screen.queryByRole("option", { name: "teammate" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "parent" }));
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("does not offer a top-level chat without a role as a destination", async () => {
    const unknown = roleChangeChat("unknown", { createdAt: 3 });
    const other = roleChangeChat("other", {
      createdAt: 4,
      chatKind: "bot",
    });
    await openRoleChangeWindow([parent, unknown, other, worker]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );

    expect(screen.getByRole("option", { name: "other" })).not.toBeNull();
    expect(screen.queryByRole("option", { name: "unknown" })).toBeNull();
  });

  it("checks the bot at the top for a worker under a worker", async () => {
    const middle = roleChangeChat("middle", {
      createdAt: 2,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const deeper = roleChangeChat("deeper", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "middle",
      parentKind: "chat",
    });
    await openRoleChangeWindow([parent, middle, deeper]);
    await openWorkers(2);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… deeper" }),
    );
    expect(
      screen
        .getByRole("option", { name: "parent" })
        .getAttribute("data-checked"),
    ).toBe("true");
  });

  it("disables a bot on another computer and names its computer", async () => {
    const officeBot = roleChangeChat("office-bot", {
      createdAt: 3,
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
    });
    await openRoleChangeWindow([parent, officeBot, worker]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen
        .getByRole("option", { name: /^office-bot/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen.getByRole("option", { name: /^office-bot/ }).textContent,
    ).toContain("Office PC");
  });

  it.each([
    { count: 8, search: false },
    { count: 9, search: true },
  ])("uses search only with $count bots", async ({ count, search }) => {
    const bots = Array.from({ length: count - 1 }, (_, index) =>
      roleChangeChat(`bot-${String(index + 1)}`, {
        createdAt: index + 3,
        chatKind: "bot",
      }),
    );
    await openRoleChangeWindow([
      parent,
      ...bots,
      roleChangeChat("worker", {
        createdAt: count + 3,
        chatKind: "agent",
        parentChatId: "parent",
        parentKind: "chat",
      }),
    ]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    if (search) {
      const input = screen.getByRole("combobox", { name: "Find a bot" });
      fireEvent.change(input, { target: { value: "bot-8" } });
      expect(screen.getByRole("option", { name: "bot-8" })).not.toBeNull();
      expect(screen.queryByRole("option", { name: "bot-1" })).toBeNull();
    } else {
      expect(screen.queryByRole("combobox", { name: "Find a bot" })).toBeNull();
    }
  });

  it("clears search when archiving a bot removes the search box", async () => {
    const bots = Array.from({ length: 8 }, (_, index) =>
      roleChangeChat(`bot-${String(index + 1)}`, {
        createdAt: index + 3,
        chatKind: "bot",
      }),
    );
    const listedWorker = {
      ...worker,
      createdAt: 20,
    };
    const rig = await openRoleChangeWindow([parent, ...bots, listedWorker]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    const search = screen.getByRole("combobox", { name: "Find a bot" });
    fireEvent.change(search, { target: { value: "bot-8" } });
    expect(screen.getByRole("option", { name: "bot-8" })).not.toBeNull();
    expect(screen.queryByRole("option", { name: "bot-1" })).toBeNull();

    rig.host.setListChats([
      parent,
      ...bots.slice(0, 7),
      { ...bots[7], archived: true, archivedAt: 60, revision: 2 },
      listedWorker,
    ]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: "Find a bot" })).toBeNull(),
    );
    for (const bot of [parent, ...bots.slice(0, 7)])
      expect(screen.getByRole("option", { name: bot.chatId })).not.toBeNull();
    expect(screen.queryByRole("option", { name: "bot-8" })).toBeNull();
  });

  it("offers only the change this computer named", async () => {
    const thread = roleChangeChat("thread", {
      createdAt: 3,
      chatKind: "thread",
      parentChatId: "parent",
      parentKind: "chat",
      threadOf: "parent",
    });
    const rig = await makeRoleChangeRig([parent, worker, thread]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: true,
    });
    await rig.render();
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(screen.getByRole("option", { name: own })).not.toBeNull();
    expect(screen.queryByRole("option", { name: "parent" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Change to… parent" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Change to… thread" }),
    ).toBeNull();
  });

  it.each([
    {
      label: "a top-level chat without a stated role",
      chat: roleChangeChat("chat", {}),
    },
    {
      label: "a thread",
      chat: roleChangeChat("chat", {
        chatKind: "thread",
        threadOf: "parent",
        parentChatId: "parent",
        parentKind: "chat",
      }),
    },
    {
      label: "a bot",
      chat: roleChangeChat("chat", { createdAt: 3, chatKind: "bot" }),
    },
    {
      label: "an archived chat",
      chat: roleChangeChat("chat", {
        chatKind: "agent",
        archived: true,
        archivedAt: 50,
      }),
    },
  ])("offers no button for $label", async ({ label, chat }) => {
    const under = { ...worker, parentChatId: "chat" };
    await openRoleChangeWindow([parent, chat, under]);
    if (label === "a bot") {
      await openWorkers(1);
      expect(
        await screen.findByRole("button", { name: "Change to… worker" }),
      ).not.toBeNull();
    }
    expect(rowsNow(/^chat/)).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Change to… chat" }),
    ).toBeNull();
  });

  it("offers no button for a teammate's chat", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await screen.findByRole("button", { name: "Change to… worker" });
    giveToTeammate(rig, "worker");
    expect(rowsNow(/^worker/)).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
  });

  it("offers a worker, but no bot, a button on a computer that is off and was never asked", async () => {
    const onOffice = { originHostId: ROLE_CHANGE_OFFICE_HOST_ID };
    const rig = await makeRoleChangeRig([
      parent,
      { ...worker, ...onOffice },
      roleChangeChat("bot", { createdAt: 3, chatKind: "bot", ...onOffice }),
    ]);
    rig.office.turnOff();
    await rig.render();
    await openWorkers(1);
    expect(
      await screen.findByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Change to… bot" })).toBeNull();
    expect(rig.office.previewRequests).toHaveLength(0);
  });

  it("offers no button to a viewer", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    await rig.render();
    const { result } = renderHook(() => useOpenEpicHandle(), {
      wrapper: rig.wrapper,
    });
    act(() =>
      result.current.store.setState({
        permissionRole: null,
        confirmedPermissionRole: null,
      }),
    );
    await openWorkers(1);
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
  });

  it.each([
    {
      label: "only the asking method",
      methods: ["epic.previewChatRoleChange"] as const,
    },
    { label: "neither method", methods: [] as const },
  ])("offers no button with $label", async ({ methods }) => {
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.serveOnly(methods);
    await rig.render();
    await openWorkers(1);
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
  });

  it("offers no button in the assistant task", async () => {
    assistant.task = true;
    await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
  });

  it("hides the button while the chat list is not whole and restores it when whole", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    const { result } = renderHook(() => useOpenEpicHandle(), {
      wrapper: rig.wrapper,
    });
    act(() => result.current.store.setState({ chatRecordListFailed: true }));
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
    act(() => result.current.store.setState({ chatRecordListFailed: false }));
    expect(
      await screen.findByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
  });

  it.each([
    { label: "changes", next: [parent, asBot(worker)] },
    { label: "goes away", next: [parent] },
  ])("closes the open list when its chat $label", async ({ next }) => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Change worker to" }),
    ).not.toBeNull();
    rig.host.setListChats(next);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Change worker to" }),
      ).toBeNull(),
    );
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("closes the open list when its computer goes off without sending", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Change worker to" }),
    ).not.toBeNull();
    rig.turnComputerOff();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Change worker to" }),
      ).toBeNull(),
    );
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("closes the open list after a new connection", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Change worker to" }),
    ).not.toBeNull();
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Change worker to" }),
      ).toBeNull(),
    );
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("keeps the open list when an offered bot is archived", async () => {
    const other = roleChangeChat("other", { createdAt: 3, chatKind: "bot" });
    const rig = await openRoleChangeWindow([parent, worker, other]);
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(screen.getByRole("option", { name: "other" })).not.toBeNull();
    rig.host.setListChats([
      parent,
      worker,
      { ...other, archived: true, archivedAt: 60, revision: 2 },
    ]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: "other" })).toBeNull(),
    );
    expect(
      screen.getByRole("dialog", { name: "Change worker to" }),
    ).not.toBeNull();
  });
});
