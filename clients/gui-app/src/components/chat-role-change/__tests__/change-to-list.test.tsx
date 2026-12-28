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
  asWorkerOf,
  changedAnswer,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openWorkers,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
  type RoleChangeRig,
} from "./role-change-rig";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const own = "Make bot…";
const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});
const lead = roleChangeChat("lead", {
  createdAt: 3,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});
const ofLead = { ...worker, parentChatId: "lead" };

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

function putInStore(
  rig: RoleChangeRig,
  chatId: string,
  changes: Partial<ChatProjection>,
): void {
  const { result } = renderHook(() => useOpenEpicHandle(), {
    wrapper: rig.wrapper,
  });
  act(() =>
    result.current.store.setState(({ chats }) => ({
      chats: {
        ...chats,
        byId: {
          ...chats.byId,
          [chatId]: { ...chats.byId[chatId], ...changes },
        },
      },
    })),
  );
}

describe("Change to…", () => {
  it("offers thread before bot and ignores role pairs the app does not offer", async () => {
    const bot = roleChangeChat("bot", { createdAt: 3, chatKind: "bot" });
    const thread = roleChangeChat("thread", {
      createdAt: 4,
      chatKind: "thread",
      threadOf: "parent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await makeRoleChangeRig([parent, worker, bot, thread]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [
        { from: "agent", to: "bot" },
        { from: "agent", to: "agent" },
        { from: "agent", to: "thread" },
        { from: "bot", to: "bot" },
        { from: "bot", to: "agent" },
        { from: "bot", to: "thread" },
        { from: "thread", to: "bot" },
        { from: "thread", to: "agent" },
        { from: "thread", to: "thread" },
      ],
      undo: true,
    });
    await rig.render();
    await openWorkers(1);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Make thread…", own]);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Change to… bot" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Change to… thread" }),
    ).not.toBeNull();

    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    fireEvent.click(screen.getByRole("option", { name: own }));
    fireEvent.click(await screen.findByRole("button", { name: "Make bot" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(rig.host.asked).toHaveLength(1);
    expect(rig.host.asked[0].place).toEqual({ kind: "bot" });
    expect(
      rig.host.changeRequests.map((request) =>
        request.kind === "change" ? request.place : null,
      ),
    ).toEqual([{ kind: "bot" }]);
    rig.host.setListChats([parent, asBot(worker), bot, thread]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await waitFor(() => expect(rig.chatRecord("worker")?.chatKind).toBe("bot"));
  });

  it("offers no button when the computer names only changes this app does not offer", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [
        { from: "agent", to: "agent" },
        { from: "bot", to: "agent" },
      ],
      undo: true,
    });
    await rig.render();
    await openWorkers(1);
    await waitFor(() =>
      expect(rig.host.previewRequests.map(({ kind }) => kind)).toEqual([
        "supported",
      ]),
    );
    expect(rowsNow(/^worker/)).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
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

  it.each([
    ["is a teammate's", { ownedByViewer: false }],
    ["is marked as a thread of a bot", { threadOf: "parent" }],
  ])("shows a worker that %s without a button", async (_what, changes) => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await screen.findByRole("button", { name: "Change to… worker" });
    putInStore(rig, "worker", changes);
    expect(rowsNow(/^worker/)).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
  });

  it("offers a worker no thread while its bot is on another computer", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [
        { from: "agent", to: "thread" },
        { from: "agent", to: "bot" },
      ],
      undo: false,
    });
    await rig.render();
    await openWorkers(1);
    putInStore(rig, "parent", { hostId: ROLE_CHANGE_OFFICE_HOST_ID });
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([own]);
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

  it("offers no button on a computer that is off and never said what it has", async () => {
    const rig = await makeRoleChangeRig([
      parent,
      { ...worker, originHostId: ROLE_CHANGE_OFFICE_HOST_ID },
    ]);
    resetNegotiatedManifests();
    rig.serveOnly(["epic.previewChatRoleChange", "epic.changeChatRole"]);
    rig.office.turnOff();
    await rig.render();
    await openWorkers(1);
    await waitFor(() => expect(rowsNow(/^worker$/)).toHaveLength(1));
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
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
    { label: "changes", next: [parent, lead, asBot(ofLead)] },
    {
      label: "moves up in its bot's list",
      next: [parent, lead, asWorkerOf(ofLead, "parent")],
    },
    { label: "goes away", next: [parent, lead] },
  ])("closes the open list when its chat $label", async ({ next }) => {
    const rig = await openRoleChangeWindow([parent, lead, ofLead]);
    await openWorkers(2);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Change to… worker" }),
    ).not.toBeNull();
    rig.host.setListChats(next);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Change to… worker" }),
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
      screen.getByRole("dialog", { name: "Change to… worker" }),
    ).not.toBeNull();
    rig.turnComputerOff();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Change to… worker" }),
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
      screen.getByRole("dialog", { name: "Change to… worker" }),
    ).not.toBeNull();
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Change to… worker" }),
      ).toBeNull(),
    );
    expect(rig.host.changeRequests).toHaveLength(0);
  });
});
