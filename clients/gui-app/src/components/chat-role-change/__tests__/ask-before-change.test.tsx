import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { Toaster } from "sonner";
import { describe, expect, it } from "vitest";
import type { ChangeChatRoleResponse } from "@traycer/protocol/host/epic/chat-role-change";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  findSentence,
  openRoleChangeWindow,
  openTaskChatsWindow,
  openWorkers,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
} from "./role-change-rig";
import type { RoleChangeRig } from "./role-change-rig";
import { RoleChangeNotices } from "@/components/chat-role-change/role-change-notices";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { computerIsOff } from "@/lib/chat-role-change/supported-changes";

const bot = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});
const subworker = roleChangeChat("subworker", {
  createdAt: 3,
  chatKind: "agent",
  parentChatId: "worker",
  parentKind: "chat",
});

const QUESTION = { name: "Make “worker” a bot?" };
const CHANGE_TO = { name: "Change to… worker" };

const windows = [
  ["What changed in this task", openRoleChangeWindow],
  ["Bots, threads and workers", openTaskChatsWindow],
] as const;

async function chooseBot(): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", CHANGE_TO));
  await user.click(await screen.findByRole("option", { name: "Make bot…" }));
  return screen.findByRole("dialog", QUESTION);
}

async function pressIn(dialog: HTMLElement, name: string): Promise<void> {
  await userEvent.setup().click(within(dialog).getByRole("button", { name }));
}

async function pressOutside(): Promise<void> {
  const overlays = document.querySelectorAll('[data-slot="dialog-overlay"]');
  await userEvent.setup().click(overlays[overlays.length - 1]);
}

async function questionGoes(): Promise<void> {
  await waitFor(() =>
    expect(screen.queryByRole("dialog", QUESTION)).toBeNull(),
  );
}

function expectNothingSent(rig: RoleChangeRig): void {
  expect(rig.host.asked).toHaveLength(0);
  expect(rig.host.changeRequests).toHaveLength(0);
}

const BUSY: ChangeChatRoleResponse = {
  results: [
    { chatId: "worker", status: "refused", reason: "busy", connections: [] },
  ],
  stopped: null,
  undo: null,
};

describe.each(windows)("asking before a change in %s", (windowName, open) => {
  it("waits for Make bot before asking the computer and changing the row", async () => {
    const rig = await open([bot, worker, subworker]);
    await openWorkers(2);
    const dialog = await chooseBot();
    within(dialog).getByText(/Its 1 worker will stay with it\./);
    within(dialog).getByText(/You can’t turn it back into a worker\./);
    expectNothingSent(rig);

    await pressIn(dialog, "Make bot");
    expect(screen.queryByRole("dialog", QUESTION)).toBeNull();
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(rig.host.asked[0]).toMatchObject({
      chatIds: ["worker"],
      place: { kind: "bot" },
    });
    // The end of the row.
    expect(document.activeElement).toBe(
      screen.getByText("Changing").closest("div"),
    );
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    rig.host.setListChats([bot, asBot(worker), subworker]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await findSentence("worker is a bot now");
  });

  it.each([
    ["Cancel", (dialog: HTMLElement) => pressIn(dialog, "Cancel")],
    ["Close", (dialog: HTMLElement) => pressIn(dialog, "Close")],
    ["Escape", () => userEvent.setup().keyboard("{Escape}")],
    ["a press outside", pressOutside],
  ])(
    "closes only the question on %s and gives the focus back",
    async (_way, press) => {
      const rig = await open([bot, worker]);
      await openWorkers(1);
      await press(await chooseBot());
      await questionGoes();
      screen.getByRole("dialog", { name: windowName });
      expect(document.activeElement).toBe(
        screen.getByRole("button", CHANGE_TO),
      );
      expectNothingSent(rig);
    },
  );

  it("keeps one refusal in the row and lets Try again send without asking again", async () => {
    const rig = await open([bot, worker]);
    await openWorkers(1);
    render(
      <>
        <Toaster />
        <RoleChangeNotices />
      </>,
      { wrapper: rig.wrapper },
    );
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(BUSY);
    await pressIn(await chooseBot(), "Make bot");
    expect(await screen.findAllByText(/Couldn't change:/)).toHaveLength(1);
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    expect(screen.queryByRole("dialog", QUESTION)).toBeNull();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again: worker" }));
    expect(screen.queryByRole("dialog", QUESTION)).toBeNull();
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
  });

  it.each([
    [
      "is pressed twice",
      (user: UserEvent, make: HTMLElement) => user.dblClick(make),
    ],
    [
      "has the focus and Enter is held",
      (user: UserEvent, make: HTMLElement) => {
        make.focus();
        return user.keyboard("{Enter>5/}");
      },
    ],
  ])("sends only one change when Make bot %s", async (_way, press) => {
    const rig = await open([bot, worker]);
    await openWorkers(1);
    const dialog = await chooseBot();
    await press(
      userEvent.setup(),
      within(dialog).getByRole("button", { name: "Make bot" }),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(rig.host.asked).toHaveLength(1);
    expect(screen.queryByRole("option")).toBeNull();
  });

  it.each([
    ["goes off", false],
    ["goes off and comes back", true],
  ])(
    "gives the focus back on Cancel when the computer %s meanwhile",
    async (_state, cameBack) => {
      const rig = await open([bot, worker]);
      await openWorkers(1);
      const dialog = await chooseBot();
      rig.turnComputerOff();
      await waitFor(() =>
        expect(computerIsOff(ROLE_CHANGE_HOST_ID)).toBe(true),
      );
      screen.getByRole("dialog", QUESTION);
      if (cameBack) {
        rig.turnComputerOn();
        await waitFor(() =>
          expect(computerIsOff(ROLE_CHANGE_HOST_ID)).toBe(false),
        );
      }
      await pressIn(dialog, "Cancel");
      expect(document.activeElement).toBe(
        screen.getByRole("button", CHANGE_TO),
      );
      await userEvent.setup().keyboard("{Enter}");
      if (cameBack) {
        await screen.findByRole("option", { name: "Make bot…" });
      } else {
        await screen.findByText("Couldn't change: Studio Mac is offline");
        expect(screen.queryByRole("option")).toBeNull();
      }
      expectNothingSent(rig);
    },
  );
});

it("asks the computer again after changed-since-asked without asking the person again", async () => {
  const rig = await openRoleChangeWindow([bot, worker]);
  await openWorkers(1);
  await pressIn(await chooseBot(), "Make bot");
  await waitFor(() => expect(rig.host.asked).toHaveLength(1));
  rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
  await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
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
  await waitFor(() => expect(rig.host.asked).toHaveLength(2));
  expect(screen.queryByRole("dialog", QUESTION)).toBeNull();
  rig.host.respondNext({
    ...previewChange(rig.epicId, ["worker"]),
    mark: "second-mark",
  });
  await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
  expect(rig.host.changeRequests[1]).toMatchObject({ mark: "second-mark" });
});

const lead = roleChangeChat("lead", {
  createdAt: 4,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});
const otherBot = roleChangeChat("other-bot", { createdAt: 5, chatKind: "bot" });
const ofLead = { ...worker, parentChatId: "lead" };

it.each([
  ["becomes a bot elsewhere", [bot, lead, asBot(ofLead)]],
  [
    "moves under another bot",
    [bot, lead, otherBot, asWorkerOf(ofLead, "other-bot")],
  ],
  ["moves up in its bot's list", [bot, lead, asWorkerOf(ofLead, "parent")]],
  ["goes away", [bot, lead]],
  [
    "is archived",
    [
      bot,
      lead,
      {
        ...ofLead,
        archived: true,
        archivedAt: 6,
        revision: ofLead.revision + 1,
      },
    ],
  ],
])("closes the question when the worker %s", async (_what, chats) => {
  const rig = await openRoleChangeWindow([bot, lead, ofLead]);
  await openWorkers(2);
  await chooseBot();
  rig.host.setListChats(chats);
  act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
  await questionGoes();
  expectNothingSent(rig);
});

it("closes the question when another change of the worker starts", async () => {
  const rig = await openRoleChangeWindow([bot, worker]);
  await openWorkers(1);
  await chooseBot();
  void rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: [{ id: "worker", kind: "agent" }],
    place: { kind: "bot" },
  });
  await questionGoes();
  await waitFor(() => expect(rig.host.asked).toHaveLength(1));
});

it.each([
  ["connects anew", "bot"],
  ["does not make the change any more", "thread"],
] as const)(
  "closes the question for good when its computer %s",
  async (_what, to) => {
    const rig = await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    await chooseBot();
    const connectWith = (place: "bot" | "thread"): void => {
      rig.host.setSupported(rig.epicId, {
        kind: "supported",
        changes: [{ from: "agent", to: place }],
        undo: false,
      });
      rig.reconnect(ROLE_CHANGE_HOST_ID);
    };
    connectWith(to);
    await questionGoes();
    connectWith("bot");
    await screen.findByRole("button", CHANGE_TO);
    expect(screen.queryByRole("dialog", QUESTION)).toBeNull();
    expectNothingSent(rig);
  },
);

it("closes the question for good when its task starts to migrate", async () => {
  const rig = await openTaskChatsWindow([bot, worker]);
  await openWorkers(1);
  await chooseBot();
  const handle = getOpenEpicRegistry().peek(rig.epicId);
  if (handle === null) throw new Error("the task is not open");
  const { migration } = handle.store.getState();
  act(() =>
    handle.store.setState({
      migration: {
        status: "running",
        phase: "prepare",
        chunksDone: 0,
        chunksTotal: 1,
      },
    }),
  );
  await questionGoes();
  act(() => handle.store.setState({ migration }));
  await screen.findByRole("button", CHANGE_TO);
  expect(screen.queryByRole("dialog", QUESTION)).toBeNull();
  expectNothingSent(rig);
});

it("keeps the question when its computer goes off, and says so on Make bot", async () => {
  const rig = await openRoleChangeWindow([bot, worker]);
  await openWorkers(1);
  const dialog = await chooseBot();
  // Nobody knows any more what a computer makes that went off with a new connection.
  rig.turnComputerOff();
  rig.reconnect(ROLE_CHANGE_HOST_ID);
  await waitFor(() => expect(computerIsOff(ROLE_CHANGE_HOST_ID)).toBe(true));
  await pressIn(dialog, "Make bot");
  await screen.findByText("Couldn't change: Studio Mac is offline");
  expect(screen.queryByRole("dialog", QUESTION)).toBeNull();
  expectNothingSent(rig);
});
