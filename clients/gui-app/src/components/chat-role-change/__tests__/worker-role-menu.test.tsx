import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { Toaster, toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { ChangeChatRoleResponse } from "@traycer/protocol/host/epic/chat-role-change";
import {
  asThreadUnder,
  changedAnswer,
  findSentence,
  makeRoleChangeRig,
  previewChange,
  querySentence,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { RoleChangeHeading } from "@/components/chat-role-change/role-change-heading";
import { WorkerRoleMenu } from "@/components/chat-role-change/worker-role-menu";
import { RoleChangeNotices } from "@/components/chat-role-change/role-change-notices";
import {
  invalidateEpicChatRecords,
  useEpicSyncChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import {
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

const bot = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});
const thread = roleChangeChat("thread", {
  createdAt: 3,
  chatKind: "thread",
  parentChatId: "parent",
  parentKind: "chat",
  threadOf: "parent",
});

function workerUnder(
  chatId: string,
  parentChatId: string,
  createdAt: number,
  archived: boolean,
): ChatRecordSummaryV116 {
  return roleChangeChat(chatId, {
    createdAt,
    chatKind: "agent",
    parentChatId,
    parentKind: "chat",
    archived,
    archivedAt: archived ? createdAt : null,
  });
}

function setRole(rig: RoleChangeRig, role: "owner" | null): void {
  const handle = getOpenEpicRegistry().peek(rig.epicId);
  if (handle === null) throw new Error("the task is not open");
  act(() => {
    handle.store.setState({
      permissionRole: role,
      confirmedPermissionRole: role,
    });
  });
}

/** The task open with `chats` listed, and the menu of `chatId` mounted. */
async function mountMenu(
  chats: readonly ChatRecordSummaryV116[],
  chatId: string,
): Promise<RoleChangeRig> {
  const rig = await makeRoleChangeRig(chats);
  rig.host.setSupported(rig.epicId, {
    kind: "supported",
    changes: [
      { from: "agent", to: "thread" },
      { from: "agent", to: "bot" },
    ],
    undo: true,
  });
  renderHook(() => useEpicSyncChatRecords(rig.epicId), {
    wrapper: rig.wrapper,
  });
  await waitFor(() => expect(rig.chatRecord(chatId)).toBeDefined());
  setRole(rig, "owner");
  render(<WorkerRoleMenu chatId={chatId} />, { wrapper: rig.wrapper });
  return rig;
}

function mountNotices(rig: RoleChangeRig): void {
  render(
    <EpicSessionContext.Provider value={null}>
      <EpicSessionHostClientContext.Provider value={null}>
        <Toaster />
        <RoleChangeNotices />
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>,
    { wrapper: rig.wrapper },
  );
}

const trigger = (): HTMLElement | null =>
  screen.queryByRole("button", { name: "Worker actions for worker" });

async function openDialog(
  user: UserEvent,
  entry: "Make thread…" | "Make bot…",
): Promise<void> {
  await user.click(
    await screen.findByRole("button", { name: "Worker actions for worker" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: entry }));
  await screen.findByRole("dialog");
}

async function confirm(user: UserEvent, name: "Make thread" | "Make bot") {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await user.click(button);
}

const busy: ChangeChatRoleResponse = {
  results: [
    { chatId: "worker", status: "refused", reason: "busy", connections: [] },
  ],
  stopped: null,
  undo: null,
};
const busySentence = "Couldn't change worker: it is busy.";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a worker's role menu", () => {
  it("asks before it makes the worker a thread of its bot, and closes on the list's answer", async () => {
    const rig = await mountMenu(
      [
        bot,
        worker,
        workerUnder("below", "worker", 3, false),
        workerUnder("further", "below", 4, false),
        workerUnder("gone", "worker", 5, true),
      ],
      "worker",
    );
    const user = userEvent.setup();
    await openDialog(user, "Make thread…");

    expect(screen.getByRole("dialog").textContent).toContain(
      "This worker will become a thread under parent. Its 2 workers will stay with it.",
    );
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);

    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await confirm(user, "Make thread");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const place = {
      kind: "thread",
      botChatId: "parent",
      parentChatId: "parent",
    } as const;
    expect(rig.host.changeRequests[0]).toMatchObject({
      kind: "change",
      chatIds: ["worker"],
      place,
    });
    expect(screen.getByRole("dialog")).not.toBeNull();

    rig.host.setListChats([bot, asThreadUnder(worker, "parent", "parent")]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The task's heading says it only when the chat stands at that place.
    expect(
      useRoleChangeStore
        .getState()
        .headings.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId))?.done,
    ).toMatchObject({ chatId: "worker", place });
    render(<RoleChangeHeading epicId={rig.epicId} otherwise={null} />, {
      wrapper: rig.wrapper,
    });
    await findSentence("worker is a thread of parent now");
  });

  it("says so when the computer can make a bot of it but no thread", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: false,
    });
    await openDialog(userEvent.setup(), "Make thread…");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Studio Mac can’t make this change.",
    );
    expect(screen.getByRole("button", { name: "Make thread" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it.each([
    {
      how: "by the thread",
      chats: [workerUnder("worker", "thread", 4, false)],
    },
    {
      how: "by a worker of the thread",
      chats: [
        workerUnder("middle", "thread", 4, false),
        workerUnder("worker", "middle", 5, false),
      ],
    },
  ])("puts a worker started $how under that thread", async ({ chats }) => {
    const rig = await mountMenu([bot, thread, ...chats], "worker");
    const user = userEvent.setup();
    await openDialog(user, "Make thread…");

    expect(screen.getByRole("dialog").textContent).toContain(
      "This worker will become a thread under thread.",
    );
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await confirm(user, "Make thread");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const place = {
      kind: "thread",
      botChatId: "parent",
      parentChatId: "thread",
    } as const;
    expect(rig.host.changeRequests[0]).toMatchObject({ place });

    rig.host.setListChats([
      bot,
      thread,
      asThreadUnder(worker, "parent", "thread"),
    ]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      useRoleChangeStore
        .getState()
        .headings.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId))?.done,
    ).toMatchObject({ chatId: "worker", place });
  });

  it("makes the worker a bot", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    const user = userEvent.setup();
    await openDialog(user, "Make bot…");

    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await confirm(user, "Make bot");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(rig.host.changeRequests[0]).toMatchObject({
      chatIds: ["worker"],
      place: { kind: "bot" },
    });
  });

  it("says in the dialog why it was refused, and can be pressed again", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    mountNotices(rig);
    const error = vi.spyOn(toast, "error");
    const user = userEvent.setup();
    await openDialog(user, "Make thread…");

    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(busy);
    await confirm(user, "Make thread");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't change: it is busy",
    );
    expect(querySentence(busySentence)).toBeNull();
    expect(error).not.toHaveBeenCalled();

    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await confirm(user, "Make thread");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(querySentence(busySentence)).toBeNull();
  });

  it("says in the notice a refusal that comes after the dialog was closed", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    mountNotices(rig);
    const error = vi.spyOn(toast, "error");
    const user = userEvent.setup();
    await openDialog(user, "Make thread…");

    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await confirm(user, "Make thread");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(error).not.toHaveBeenCalled();

    rig.host.respondNext(busy);
    await findSentence(busySentence);
    expect(error).not.toHaveBeenCalled();
  });

  it("says a refusal in the notice when its worker bot is archived while the dialog is pressed", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    mountNotices(rig);
    const user = userEvent.setup();
    await openDialog(user, "Make thread…");

    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await confirm(user, "Make thread");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      { ...bot, archived: true, archivedAt: 50, revision: bot.revision + 1 },
      worker,
    ]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rig.host.respondNext(busy);
    await findSentence(busySentence);
  });

  it("offers no thread while the worker's bot is archived", async () => {
    await mountMenu(
      [{ ...bot, archived: true, archivedAt: 50 }, worker],
      "worker",
    );
    await userEvent.setup().click(
      await screen.findByRole("button", {
        name: "Worker actions for worker",
      }),
    );

    expect(
      (await screen.findAllByRole("menuitem")).map((item) =>
        item.textContent.trim(),
      ),
    ).toEqual(["Make bot…"]);
  });

  it("goes when the worker is another person's", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    await waitFor(() => expect(trigger()).not.toBeNull());
    const handle = getOpenEpicRegistry().peek(rig.epicId);
    if (handle === null) throw new Error("the task is not open");

    act(() => {
      handle.store.setState(({ chats }) => ({
        chats: {
          ...chats,
          byId: {
            ...chats.byId,
            worker: { ...chats.byId.worker, ownedByViewer: false },
          },
        },
      }));
    });

    await waitFor(() => expect(trigger()).toBeNull());
  });

  it("goes when the computer has not both methods any more", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    await waitFor(() => expect(trigger()).not.toBeNull());

    rig.serveOnly(["epic.changeChatRole"]);

    await waitFor(() => expect(trigger()).toBeNull());
  });

  it("goes when the person may not edit the task any more", async () => {
    const rig = await mountMenu([bot, worker], "worker");
    await waitFor(() => expect(trigger()).not.toBeNull());

    setRole(rig, null);

    await waitFor(() => expect(trigger()).toBeNull());
  });
});
