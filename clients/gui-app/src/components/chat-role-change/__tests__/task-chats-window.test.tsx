import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  TaskChatsMenuItem,
  TaskChatsWindow,
} from "@/components/chat-role-change/task-chats-window";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { noticeLift } from "@/components/ui/notice-clearance";
import {
  asBot,
  chooseFor,
  findSentence,
  openRoleChangeWindow,
  openWorkers,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { rememberBotOrders } from "@/stores/task-bots/bot-order-memory-store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useRoleChangeStore } from "@/lib/chat-role-change/role-change-store";
import {
  changedIds,
  openTaskChats as prepareTaskChats,
  pickRows,
  previewSeveral,
  rowIsPressed,
  resultSeveral,
  supportAnswer,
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

const supported = supportAnswer([
  { from: "agent", to: "bot" },
  { from: "agent", to: "agent" },
]);

afterEach(() => {
  if (rememberedOrder !== null) {
    rememberBotOrders(ROLE_CHANGE_VIEWER, [rememberedOrder], []);
    rememberedOrder = null;
  }
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

let rememberedOrder: {
  readonly taskId: string;
  readonly entries: string[];
} | null = null;

interface OpenedTaskChats {
  readonly rig: RoleChangeRig;
  readonly onClose: () => void;
}

async function renderTaskWindow(
  rig: RoleChangeRig,
  tabId: string,
): Promise<OpenedTaskChats> {
  let unmount = (): void => undefined;
  const onClose = vi.fn(() => unmount());
  const view = render(
    <TaskChatsWindow epicId={rig.epicId} tabId={tabId} onClose={onClose} />,
    { wrapper: rig.wrapper },
  );
  unmount = view.unmount;
  await screen.findByRole("dialog", { name: "Bots, threads and workers" });
  return { rig, onClose };
}

async function openTaskChats(
  chats: readonly ChatRecordSummaryV116[],
): Promise<OpenedTaskChats> {
  return prepareTaskChats(chats, renderTaskWindow);
}

function chatTile(chat: ChatRecordSummaryV116): EpicCanvasTileRef {
  return {
    ...makeOpenableNodeRef({
      id: chat.chatId,
      instanceId: `role-change-window:${chat.chatId}`,
      type: "chat",
      name: chat.title,
      hostId: chat.originHostId,
    }),
    ownerUserId: chat.ownerUserId,
  };
}

function renderMenu(rig: RoleChangeRig, onSelect: () => void): void {
  render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <TaskChatsMenuItem epicId={rig.epicId} onSelect={onSelect} />
      </DropdownMenuContent>
    </DropdownMenu>,
    { wrapper: rig.wrapper },
  );
}

describe("the bots, threads and workers task window", () => {
  it.each([
    {
      label: "only a thread has a role",
      chats: [
        roleChangeChat("thread", {
          chatKind: "thread",
          parentKind: "none",
          createdAt: 1,
        }),
      ],
    },
    {
      label: "only a teammate has a bot",
      chats: [
        roleChangeChat("teammate", {
          chatKind: "bot",
          ownerUserId: "teammate",
          createdAt: 1,
        }),
      ],
    },
    {
      label: "only an archived chat has a bot",
      chats: [
        roleChangeChat("archived", {
          chatKind: "bot",
          archived: true,
          archivedAt: 1,
          createdAt: 1,
        }),
      ],
    },
  ])("does not offer the window when $label", async ({ chats }) => {
    const rig = await openRoleChangeWindow(chats);
    rig.host.setSupported(rig.epicId, supported);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    renderMenu(rig, vi.fn());
    expect(
      screen.queryByRole("menuitem", { name: "Bots, threads and workers" }),
    ).toBeNull();

    const ownBot = roleChangeChat("own bot", {
      chatKind: "bot",
      createdAt: 20,
    });
    const ownWorker = roleChangeChat("own worker", {
      chatKind: "agent",
      parentChatId: "own bot",
      parentKind: "chat",
      createdAt: 21,
    });
    rig.host.setListChats([...chats, ownBot, ownWorker]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    await screen.findByRole("menuitem", { name: "Bots, threads and workers" });
  });

  it("offers the entry after one computer answers while another is still checking", async () => {
    const local = roleChangeChat("local", { chatKind: "bot", createdAt: 1 });
    const localWorker = roleChangeChat("local worker", {
      chatKind: "agent",
      parentChatId: "local",
      parentKind: "chat",
      createdAt: 2,
    });
    const remote = roleChangeChat("remote", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const rig = await openRoleChangeWindow([local, localWorker, remote]);
    rig.host.setListChats([local, localWorker, remote]);
    rig.office.setListChats([remote]);
    rig.host.setSupported(rig.epicId, supported);
    const releaseOffice = rig.office.holdSupported();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    renderMenu(rig, vi.fn());
    await screen.findByRole("menuitem", { name: "Bots, threads and workers" });
    expect(
      rig.office.previewRequests.some(({ kind }) => kind === "supported"),
    ).toBe(true);
    releaseOffice();
  });

  it("offers the entry for an owned chat on another computer before opening it", async () => {
    const remote = roleChangeChat("remote", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 1,
    });
    const remoteWorker = roleChangeChat("remote worker", {
      chatKind: "agent",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      parentChatId: "remote",
      parentKind: "chat",
      createdAt: 2,
    });
    const rig = await openRoleChangeWindow([remote, remoteWorker]);
    rig.office.setSupported(rig.epicId, supported);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    renderMenu(rig, vi.fn());
    await screen.findByRole("menuitem", { name: "Bots, threads and workers" });
  });

  it("clears the first window's completed heading when the menu entry opens", async () => {
    const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("worker", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 2,
    });
    const remaining = roleChangeChat("remaining worker", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 3,
    });
    const rig = await openRoleChangeWindow([parent, worker, remaining]);
    await openWorkers(2);
    await chooseFor("worker", "A bot of its own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewSeveral(rig.epicId, ["worker"], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, asBot(worker), remaining]);
    rig.host.respondNext(resultSeveral(["worker"], []));
    await findSentence("worker is a bot now");

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    expect(
      [...useRoleChangeStore.getState().headings.values()].some(
        (word) => word.done?.chatId === "worker",
      ),
    ).toBe(true);
    renderMenu(rig, () => {
      const tabId = useEpicCanvasStore
        .getState()
        .openEpicTabInBackground(rig.epicId, undefined);
      void renderTaskWindow(rig, tabId);
    });
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Bots, threads and workers",
      }),
    );
    await screen.findByRole("dialog", { name: "Bots, threads and workers" });
    expect(
      [...useRoleChangeStore.getState().headings.values()].some(
        (word) => word.done?.chatId === "worker",
      ),
    ).toBe(false);
    expect(screen.queryByText("worker is a bot now")).toBeNull();
  });

  it("opens the bots with their workers folded and searches a folded worker", async () => {
    const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("Worker needle", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 2,
    });
    const target = roleChangeChat("target", { chatKind: "bot", createdAt: 3 });
    await openTaskChats([parent, worker, target]);
    expect(screen.queryByRole("button", { name: "Worker needle" })).toBeNull();

    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "WORKER NEEDLE" } });
    await screen.findByRole("button", { name: "Worker needle" });
    screen.getByRole("button", { name: "parent" });
    fireEvent.change(search, { target: { value: "no match" } });
    await screen.findByText("No chat with that name.");
    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Worker needle" }),
      ).toBeNull(),
    );
  });

  it("opens the front worker's bot, follows the person's bot order, and counts archived chats once", async () => {
    const front = roleChangeChat("front", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("worker", {
      chatKind: "agent",
      parentChatId: "front",
      parentKind: "chat",
      createdAt: 2,
    });
    const next = roleChangeChat("next", { chatKind: "bot", createdAt: 3 });
    const nextWorker = roleChangeChat("next worker", {
      chatKind: "agent",
      parentChatId: "next",
      parentKind: "chat",
      createdAt: 4,
    });
    const archived = roleChangeChat("archived", {
      chatKind: "bot",
      archived: true,
      archivedAt: 5,
      createdAt: 5,
    });
    const chats = [front, worker, next, nextWorker, archived];
    await prepareTaskChats(chats, async (rig, tabId) => {
      const entries = ["me:next", "me:front"];
      rememberedOrder = { taskId: rig.epicId, entries };
      rememberBotOrders(ROLE_CHANGE_VIEWER, undefined, [rememberedOrder]);
      act(() => {
        useEpicCanvasStore
          .getState()
          .openBotsPaneTileInTab(tabId, chatTile(worker));
      });
      return renderTaskWindow(rig, tabId);
    });
    expect(rowIsPressed("worker")).toBe(true);
    expect(
      screen
        .getAllByRole("button", { name: "1 worker" })
        .map((row) => row.getAttribute("aria-expanded")),
    ).toEqual(["false", "true"]);
    expect(screen.getAllByText("1 archived")).toHaveLength(1);
    const nextRow = screen.getByRole("button", { name: "next" });
    const frontRow = screen.getByRole("button", { name: "front" });
    expect(
      nextRow.compareDocumentPosition(frontRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    screen.getByText("2 bots, 2 workers");
  });

  it("changes a picked worker after search hides it", async () => {
    const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("hidden worker", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 2,
    });
    const otherWorker = roleChangeChat("other worker", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 3,
    });
    const { rig } = await openTaskChats([parent, worker, otherWorker]);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "hidden worker" } });
    const row = await screen.findByRole("button", { name: "hidden worker" });
    fireEvent.click(row);
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "other worker" }), {
      ctrlKey: true,
    });
    fireEvent.change(search, { target: { value: "no result" } });
    await screen.findByText("No chat with that name.");
    await screen.findAllByText("2 selected");
    fireEvent.click(screen.getByRole("button", { name: "Change to…" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Bots of their own" }),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["hidden worker", "other worker"], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, asBot(worker), asBot(otherWorker)]);
    rig.host.respondNext(resultSeveral(["hidden worker", "other worker"], []));
    await screen.findAllByText("2 chats changed");
    expect(changedIds(rig)).toEqual([["hidden worker", "other worker"]]);
  });

  it("closes the window with Done while its change continues", async () => {
    const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("worker", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 2,
    });
    const otherWorker = roleChangeChat("other worker", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 3,
    });
    const { rig, onClose } = await openTaskChats([parent, worker, otherWorker]);
    fireEvent.click(screen.getByRole("button", { name: /workers?/i }));
    pickRows(["worker", "other worker"], false);
    fireEvent.click(screen.getByRole("button", { name: "Change to…" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Bots of their own" }),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["worker", "other worker"], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    rig.host.setListChats([parent, asBot(worker), asBot(otherWorker)]);
    rig.host.respondNext(resultSeveral(["worker", "other worker"], []));
    await waitFor(() =>
      expect(rig.chatRecord("other worker")?.chatKind).toBe("bot"),
    );
  });

  it("lifts a bottom notice above Done and clears the lift when the window closes", async () => {
    vi.stubGlobal("innerWidth", 1200);
    vi.stubGlobal("innerHeight", 800);
    try {
      const parent = roleChangeChat("parent", {
        chatKind: "bot",
        createdAt: 1,
      });
      const worker = roleChangeChat("worker", {
        chatKind: "agent",
        parentChatId: "parent",
        parentKind: "chat",
        createdAt: 2,
      });
      const { onClose } = await openTaskChats([parent, worker]);
      const done = screen.getByRole("button", { name: "Done" });
      const footer = done.parentElement;
      if (footer === null) throw new Error("Done has no footer");
      vi.spyOn(footer, "getBoundingClientRect").mockReturnValue(
        new DOMRect(820, 700, 180, 60),
      );

      expect(noticeLift("bottom-right")).toBe(108);
      fireEvent.click(done);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(noticeLift("bottom-right")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses Escape to dismiss the change list, clear the selection, then close", async () => {
    const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 3,
    });
    const { rig } = await openTaskChats([parent, first, second]);
    fireEvent.click(screen.getByRole("button", { name: /workers?/i }));
    pickRows(["first", "second"], false);
    fireEvent.click(screen.getByRole("button", { name: "Change to…" }));
    await screen.findByRole("option", { name: "Bots of their own" });
    const user = userEvent.setup();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("option", { name: "Bots of their own" }),
    ).toBeNull();
    await screen.findAllByText("2 selected");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("2 selected", { exact: true })).toBeNull(),
    );
    expect(
      screen.getByRole("dialog", { name: "Bots, threads and workers" }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull(),
    );
    expect(rig.host.asked).toHaveLength(0);
  });
});
