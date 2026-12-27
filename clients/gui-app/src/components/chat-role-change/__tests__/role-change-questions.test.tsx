import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  closeBotSettings,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { beforeEach, describe, expect, it } from "vitest";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  findSentence,
  openRoleChangeWindow,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { RoleChangeQuestions } from "@/components/chat-role-change/role-change-questions";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";

beforeEach(() => {
  useBotSettingsDialogStore.setState(
    useBotSettingsDialogStore.getInitialState(),
    true,
  );
});

function changeBot(
  rig: RoleChangeRig,
  chatIds: readonly string[],
  place: { readonly kind: "agent"; readonly botChatId: string },
): Promise<void> {
  return rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: chatIds.map((id) => ({ id, kind: "bot" })),
    place,
  });
}

interface ConnectedCase {
  readonly label: string;
  readonly connections: {
    provider: string;
    kind: "channel" | "trigger" | "conversation";
  }[];
  readonly title: string;
  readonly description: string;
  readonly button: string;
  readonly tab: string;
  readonly botOwnerKey: string | undefined;
  readonly ownerUserId: string;
}

function setChatOwner(
  rig: RoleChangeRig,
  chatId: string,
  userId: string | null,
): void {
  const store = getOpenEpicRegistry().peek(rig.epicId)?.store;
  if (store === undefined) throw new Error("task store is not open");
  act(() =>
    store.setState(({ chats }) => {
      const chat = chats.byId[chatId];
      return {
        chats: {
          ...chats,
          byId: { ...chats.byId, [chatId]: { ...chat, userId } },
        },
      };
    }),
  );
}

describe("questions before a role change", () => {
  it("uses every count in the preview and sends only after Make worker", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const parent = roleChangeChat("parent", { createdAt: 2, chatKind: "bot" });
    const worker = roleChangeChat("worker", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const thread = roleChangeChat("thread", {
      createdAt: 4,
      chatKind: "thread",
      parentChatId: "parent",
      parentKind: "chat",
      threadOf: "parent",
    });
    const archivedThread = roleChangeChat("archived-thread", {
      createdAt: 5,
      chatKind: "thread",
      parentChatId: "parent",
      parentKind: "chat",
      threadOf: "parent",
      archived: true,
      archivedAt: 20,
    });
    const rig = await openRoleChangeWindow([
      target,
      parent,
      worker,
      thread,
      archivedThread,
    ]);
    const started = changeBot(rig, ["parent"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["parent"], {
        workers: 3,
        threadsToBots: 2,
        archivedThreadsToBots: 4,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "Make “parent” a worker?" }),
    ).not.toBeNull();
    expect(
      screen.getByText(
        "You will write to target instead. Its 3 workers come with it. Its 2 threads become bots of their own. Its 4 archived threads become archived bots.",
      ),
    ).not.toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      target,
      asWorkerOf(parent, "target"),
      asWorkerOf(worker, "target"),
      asBot(thread),
      asBot(archivedThread),
    ]);
    rig.host.respondNext(changedAnswer(["parent"], { statuses: undefined }));
    await started;
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Make “parent” a worker?" }),
      ).toBeNull(),
    );
  });

  it.each([
    {
      label: "one worker and one thread",
      counts: { workers: 1, threadsToBots: 1, archivedThreadsToBots: 0 },
      sentence:
        "You will write to target instead. Its 1 worker comes with it. Its 1 thread becomes a bot of its own.",
    },
    {
      label: "several workers and threads",
      counts: { workers: 2, threadsToBots: 2, archivedThreadsToBots: 0 },
      sentence:
        "You will write to target instead. Its 2 workers come with it. Its 2 threads become bots of their own.",
    },
    {
      label: "archived threads only",
      counts: { workers: 0, threadsToBots: 0, archivedThreadsToBots: 2 },
      sentence:
        "You will write to target instead. Its 2 archived threads become archived bots.",
    },
  ])("shows the exact sentence for $label", async ({ counts, sentence }) => {
    const rig = await openRoleChangeWindow([
      roleChangeChat("target", { createdAt: 1, chatKind: "bot" }),
      roleChangeChat("source", { createdAt: 2, chatKind: "bot" }),
    ]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["source"], counts));
    expect(await screen.findByText(sentence)).not.toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await started;
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it.each(["Cancel", "Escape"] as const)(
    "dismisses the question with %s without sending",
    async (dismissal) => {
      const rig = await openRoleChangeWindow([
        roleChangeChat("target", { createdAt: 1, chatKind: "bot" }),
        roleChangeChat("source", { createdAt: 2, chatKind: "bot" }),
        roleChangeChat("child", {
          createdAt: 3,
          chatKind: "agent",
          parentChatId: "source",
          parentKind: "chat",
        }),
      ]);
      const started = changeBot(rig, ["source"], {
        kind: "agent",
        botChatId: "target",
      });
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      rig.host.respondNext(
        previewChange(rig.epicId, ["source"], {
          workers: 1,
          threadsToBots: 0,
          archivedThreadsToBots: 0,
        }),
      );
      await screen.findByRole("button", { name: "Make worker" });
      if (dismissal === "Cancel")
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      else await userEvent.setup().keyboard("{Escape}");
      await started;
      expect(rig.host.changeRequests).toHaveLength(0);
      expect(screen.queryByText("Changing")).toBeNull();
      expect(
        screen.getByRole("heading", { name: "What changed in this task" }),
      ).not.toBeNull();
    },
  );

  it("does not ask when nothing needs to go along", async () => {
    const rig = await openRoleChangeWindow([
      roleChangeChat("target", { createdAt: 1, chatKind: "bot" }),
      roleChangeChat("source", { createdAt: 2, chatKind: "bot" }),
    ]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 0,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      roleChangeChat("target", { createdAt: 1, chatKind: "bot" }),
      asWorkerOf(
        roleChangeChat("source", { createdAt: 2, chatKind: "bot" }),
        "target",
      ),
    ]);
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
    await started;
    expect(
      screen.queryByRole("heading", { name: "Make “source” a worker?" }),
    ).toBeNull();
  });

  it("does not ask when a worker with workers becomes a bot", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", {
      createdAt: 2,
      chatKind: "agent",
      parentChatId: "target",
      parentKind: "chat",
    });
    const child = roleChangeChat("child", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([target, source, child]);
    const started = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "source", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Make worker" })).toBeNull();
    rig.host.setListChats([target, asBot(source), asWorkerOf(child, "source")]);
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
    await started;
    expect(rig.host.asked).toHaveLength(1);
  });

  it("asks again when the new preview says more will change and sends its new mark", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const thread = roleChangeChat("thread", {
      createdAt: 3,
      chatKind: "thread",
      parentChatId: "source",
      parentKind: "chat",
      threadOf: "source",
    });
    const archivedThread = roleChangeChat("archived-thread", {
      createdAt: 4,
      chatKind: "thread",
      parentChatId: "source",
      parentKind: "chat",
      threadOf: "source",
      archived: true,
      archivedAt: 20,
    });
    const rig = await openRoleChangeWindow([
      target,
      source,
      thread,
      archivedThread,
    ]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext({
      ...previewChange(rig.epicId, ["source"], {
        workers: 0,
        threadsToBots: 1,
        archivedThreadsToBots: 0,
      }),
      mark: "first-mark",
    });
    await screen.findByRole("button", { name: "Make worker" });
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext({
      results: [
        {
          chatId: "source",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext({
      ...previewChange(rig.epicId, ["source"], {
        workers: 0,
        threadsToBots: 2,
        archivedThreadsToBots: 1,
      }),
      mark: "second-mark",
    });
    await screen.findByRole("heading", { name: "Make “source” a worker?" });
    expect(
      screen.getByRole("dialog", { name: "Make “source” a worker?" })
        .textContent,
    ).toContain("Its 2 threads become bots of their own.");
    expect(
      screen.getByRole("dialog", { name: "Make “source” a worker?" })
        .textContent,
    ).toContain("Its 1 archived thread becomes an archived bot.");
    expect(rig.host.changeRequests).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests).toMatchObject([
      { kind: "change", mark: "first-mark" },
      { kind: "change", mark: "second-mark" },
    ]);
    const [firstRequest, secondRequest] = rig.host.changeRequests;
    if (firstRequest.kind !== "change" || secondRequest.kind !== "change")
      throw new Error("both requests must change roles");
    expect(secondRequest.requestId).not.toBe(firstRequest.requestId);
    rig.host.setListChats([
      target,
      asWorkerOf(source, "target"),
      asBot(thread),
      asBot(archivedThread),
    ]);
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
    await started;
  });

  it("retries changed-since-asked without asking again when the preview brings nothing new", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext({
      results: [
        {
          chatId: "source",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Make worker" })).toBeNull();
    expect(rig.host.asked).toHaveLength(2);
    rig.host.setListChats([target, asWorkerOf(source, "target")]);
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
    await started;
  });

  it("shows Try again after a second changed-since-asked refusal", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const changedElsewhere = {
      results: [
        {
          chatId: "source",
          status: "refused" as const,
          reason: "changed-since-asked",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    };
    rig.host.respondNext(changedElsewhere);
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.respondNext(changedElsewhere);
    await waitFor(() =>
      expect(
        screen.getByRole("dialog", { name: "What changed in this task" })
          .textContent,
      ).toContain("Couldn't change: it was changed somewhere else"),
    );
    expect(
      screen.getByRole("button", { name: "Try again: source" }),
    ).not.toBeNull();
    await started;
  });

  it.each<ConnectedCase>([
    {
      label: "one GitHub channel",
      connections: [{ provider: "github", kind: "channel" }],
      title: "“source” is connected to GitHub.",
      description:
        "Only a bot can be connected to GitHub. Remove it from GitHub first. Then you can change it.",
      button: "Open Channels",
      tab: "channels",
      botOwnerKey: undefined,
      ownerUserId: ROLE_CHANGE_VIEWER,
    },
    {
      label: "Slack and GitHub channels",
      connections: [
        { provider: "slack", kind: "channel" },
        { provider: "github", kind: "channel" },
      ],
      title: "“source” is connected to Slack and GitHub.",
      description:
        "Only a bot can be connected to Slack and GitHub. Remove it from Slack and GitHub first. Then you can change it.",
      button: "Open Channels",
      tab: "channels",
      botOwnerKey: undefined,
      ownerUserId: ROLE_CHANGE_VIEWER,
    },
    {
      label: "a trigger",
      connections: [{ provider: "github", kind: "trigger" }],
      title: "“source” has a trigger.",
      description:
        "Only a bot can have a trigger. Remove it first. Then you can change it.",
      button: "Open Triggers",
      tab: "triggers",
      botOwnerKey: ROLE_CHANGE_VIEWER,
      ownerUserId: ROLE_CHANGE_VIEWER,
    },
    {
      label: "a channel and a trigger",
      connections: [
        { provider: "github", kind: "channel" },
        { provider: "slack", kind: "trigger" },
      ],
      title: "“source” is connected to GitHub.",
      description:
        "Only a bot can be connected to GitHub. Remove it from GitHub first. Then you can change it.",
      button: "Open Channels",
      tab: "channels",
      botOwnerKey: undefined,
      ownerUserId: ROLE_CHANGE_VIEWER,
    },
    {
      label: "a trigger owned by the team",
      connections: [{ provider: "github", kind: "trigger" }],
      title: "“source” has a trigger.",
      description:
        "Only a bot can have a trigger. Remove it first. Then you can change it.",
      button: "Open Triggers",
      tab: "triggers",
      botOwnerKey: "team-owner",
      ownerUserId: "team-owner",
    },
  ])("shows the connected bot action for $label", async (row) => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", {
      createdAt: 2,
      chatKind: "bot",
      ownerUserId: row.ownerUserId,
    });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: null,
      maxChats: 200,
      stopped: { reason: "connected", connections: row.connections },
      chats: [
        {
          chatId: "source",
          status: "refused",
          reason: "connected",
          connections: row.connections,
        },
      ],
    });
    await screen.findByRole("heading", { name: row.title });
    expect(
      screen.getByRole("dialog", { name: row.title }).textContent,
    ).toContain(row.description);
    fireEvent.click(screen.getByRole("button", { name: row.button }));
    const { target: opened } = useBotSettingsDialogStore.getState();
    expect(opened).toMatchObject({
      taskId: rig.epicId,
      botChatId: "source",
      initialTab: row.tab,
    });
    expect(opened?.botOwnerKey).toBe(row.botOwnerKey);
    await started;
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it.each([
    {
      kind: "channel" as const,
      button: "Open Channels",
      tab: "channels" as const,
    },
    {
      kind: "trigger" as const,
      button: "Open Triggers",
      tab: "triggers" as const,
    },
  ])(
    "leaves the question and other settings alone while $kind settings are held",
    async ({ kind, button, tab }) => {
      const target = roleChangeChat("target", {
        createdAt: 1,
        chatKind: "bot",
      });
      const source = roleChangeChat("source", {
        createdAt: 2,
        chatKind: "bot",
      });
      const rig = await openRoleChangeWindow([target, source]);
      const started = changeBot(rig, ["source"], {
        kind: "agent",
        botChatId: "target",
      });
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      const connections = [{ provider: "github", kind }];
      rig.host.respondNext({
        kind: "change",
        epicId: rig.epicId,
        mark: null,
        maxChats: 200,
        stopped: { reason: "connected", connections },
        chats: [
          {
            chatId: "source",
            status: "refused",
            reason: "connected",
            connections,
          },
        ],
      });
      const questionTitle =
        kind === "channel"
          ? "“source” is connected to GitHub."
          : "“source” has a trigger.";
      await screen.findByRole("heading", { name: questionTitle });
      act(() => openBotSettings("other-task", "other-chat", null, null));
      const otherTarget = useBotSettingsDialogStore.getState().target;
      expect(
        screen.getByRole("button", { name: button }).hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByRole("heading", { name: questionTitle }),
      ).not.toBeNull();
      expect(useBotSettingsDialogStore.getState().target).toBe(otherTarget);

      act(() => closeBotSettings());
      expect(
        screen.getByRole("button", { name: button }).hasAttribute("disabled"),
      ).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: rig.epicId,
        botChatId: "source",
        initialTab: tab,
      });
      await started;
    },
  );

  it("opens Channels for a pending Telegram setup, then lets the worker change", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    const connections = [{ provider: "telegram", kind: "channel" as const }];
    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: null,
      maxChats: 200,
      stopped: { reason: "connected", connections },
      chats: [
        {
          chatId: "source",
          status: "refused",
          reason: "connected",
          connections,
        },
      ],
    });
    await screen.findByRole("heading", {
      name: "“source” is connected to Telegram.",
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Channels" }));
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: rig.epicId,
      botChatId: "source",
      initialTab: "channels",
    });
    await started;

    act(() => closeBotSettings());
    rig.host.respondNext(previewChange(rig.epicId, ["source"], undefined));
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
    rig.host.setListChats([target, asWorkerOf(source, "target")]);
    fireEvent.click(screen.getByRole("button", { name: "Change to… source" }));
    fireEvent.click(screen.getByRole("option", { name: "target" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(await findSentence("source works for target now")).not.toBeNull();
  });

  it("cancels a pending Telegram question and leaves the row free", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    const connections = [{ provider: "telegram", kind: "channel" as const }];
    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: null,
      maxChats: 200,
      stopped: { reason: "connected", connections },
      chats: [
        {
          chatId: "source",
          status: "refused",
          reason: "connected",
          connections,
        },
      ],
    });
    await screen.findByRole("heading", {
      name: "“source” is connected to Telegram.",
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await started;
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
    await screen.findByRole("button", { name: "Change to… source" });
  });

  it("handles a connected refusal in the change answer", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["source"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext({
      results: [
        {
          chatId: "source",
          status: "refused",
          reason: "connected",
          connections: [{ provider: "github", kind: "channel" }],
        },
      ],
      stopped: {
        reason: "connected",
        connections: [{ provider: "github", kind: "channel" }],
      },
      undo: null,
    });
    expect(
      await screen.findByRole("heading", {
        name: "“source” is connected to GitHub.",
      }),
    ).not.toBeNull();
    expect(rig.host.changeRequests).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await started;
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it.each(["preview", "change"] as const)(
    "drops a connected refusal from the old connection during the %s list read",
    async (phase) => {
      const target = roleChangeChat("target", {
        createdAt: 1,
        chatKind: "bot",
      });
      const source = roleChangeChat("source", {
        createdAt: 2,
        chatKind: "bot",
      });
      const rig = await openRoleChangeWindow([target, source]);
      const started = changeBot(rig, ["source"], {
        kind: "agent",
        botChatId: "target",
      });
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      if (phase === "change") {
        rig.host.respondNext(previewChange(rig.epicId, ["source"], undefined));
        await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
      }
      const beforeList = rig.host.listRequests;
      rig.host.holdNextList();
      const connections = [{ provider: "github", kind: "channel" as const }];
      if (phase === "preview") {
        rig.host.respondNext({
          kind: "change",
          epicId: rig.epicId,
          mark: null,
          maxChats: 200,
          stopped: { reason: "connected", connections },
          chats: [
            {
              chatId: "source",
              status: "refused",
              reason: "connected",
              connections,
            },
          ],
        });
      } else {
        rig.host.respondNext({
          results: [
            {
              chatId: "source",
              status: "refused",
              reason: "connected",
              connections,
            },
          ],
          stopped: { reason: "connected", connections },
          undo: null,
        });
      }
      await waitFor(() =>
        expect(rig.host.listRequests).toBeGreaterThan(beforeList),
      );
      rig.reconnect(ROLE_CHANGE_HOST_ID);
      rig.host.releaseList([target, source]);
      expect(await screen.findByText(/^Couldn't change/)).not.toBeNull();
      expect(
        screen.queryByRole("heading", {
          name: "“source” is connected to GitHub.",
        }),
      ).toBeNull();
      await started;
      expect(rig.host.changeRequests).toHaveLength(phase === "change" ? 1 : 0);
    },
  );

  it("disables Open Triggers until the list names the bot owner", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    setChatOwner(rig, "source", null);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    const connections = [{ provider: "github", kind: "trigger" as const }];
    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: null,
      maxChats: 200,
      stopped: { reason: "connected", connections },
      chats: [
        {
          chatId: "source",
          status: "refused",
          reason: "connected",
          connections,
        },
      ],
    });
    await screen.findByRole("heading", { name: "“source” has a trigger." });
    expect(
      screen
        .getByRole("button", { name: "Open Triggers" })
        .hasAttribute("disabled"),
    ).toBe(true);
    rig.host.setListChats([
      target,
      roleChangeChat("source", {
        createdAt: 2,
        chatKind: "bot",
        ownerUserId: "team-owner",
        revision: source.revision + 1,
      }),
    ]);
    invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(rig.chatRecord("source")?.userId).toBe("team-owner"),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Open Triggers" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Triggers" }));
    expect(useBotSettingsDialogStore.getState().target?.botOwnerKey).toBe(
      "team-owner",
    );
    await started;
  });

  it("keeps a question answerable while one of two holders remains", async () => {
    const rig = await openRoleChangeWindow([
      roleChangeChat("target", { createdAt: 1, chatKind: "bot" }),
      roleChangeChat("source", { createdAt: 2, chatKind: "bot" }),
      roleChangeChat("worker", {
        createdAt: 3,
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
      }),
    ]);
    const extra = render(<RoleChangeQuestions epicId={rig.epicId} />, {
      wrapper: rig.wrapper,
    });
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });
    extra.unmount();
    expect(screen.getByRole("button", { name: "Make worker" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      roleChangeChat("target", { createdAt: 1, chatKind: "bot" }),
      asWorkerOf(
        roleChangeChat("source", { createdAt: 2, chatKind: "bot" }),
        "target",
      ),
      asWorkerOf(
        roleChangeChat("worker", {
          createdAt: 3,
          chatKind: "agent",
          parentChatId: "source",
          parentKind: "chat",
        }),
        "target",
      ),
    ]);
    rig.host.respondNext(changedAnswer(["source"], { statuses: undefined }));
    await started;
  });

  it("answers an open question with no when its last holder goes", async () => {
    const rig = await openRoleChangeWindow([
      roleChangeChat("target", { createdAt: 1, chatKind: "bot" }),
      roleChangeChat("source", { createdAt: 2, chatKind: "bot" }),
      roleChangeChat("worker", {
        createdAt: 3,
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
      }),
    ]);
    const extra = render(<RoleChangeQuestions epicId={rig.epicId} />, {
      wrapper: rig.wrapper,
    });
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });
    fireEvent.click(screen.getByText("Continue"));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    extra.unmount();
    await started;
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      useRoleChangeStore
        .getState()
        .questions.some(({ epicId }) => epicId === rig.epicId),
    ).toBe(false);
    expect(
      useRoleChangeStore
        .getState()
        .changes.has(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "source")),
    ).toBe(false);
  });

  it("closes an open question when a new connection drops its supported change", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [],
      undo: false,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Make worker" })).toBeNull(),
    );
    await started;
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("closes an open question when the computer loses a required method", async () => {
    const target = roleChangeChat("target", { createdAt: 1, chatKind: "bot" });
    const source = roleChangeChat("source", { createdAt: 2, chatKind: "bot" });
    const rig = await openRoleChangeWindow([target, source]);
    const started = changeBot(rig, ["source"], {
      kind: "agent",
      botChatId: "target",
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["source"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });
    rig.serveOnly(["epic.previewChatRoleChange"]);
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Make worker" })).toBeNull(),
    );
    await started;
    expect(rig.host.changeRequests).toHaveLength(0);
  });
});
