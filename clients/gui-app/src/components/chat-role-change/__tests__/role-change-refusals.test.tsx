import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  chooseFor,
  openRoleChangeWindow,
  openWorkers,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import type {
  ChangeChatRoleResponse,
  PreviewChatRoleChangeResponse,
} from "@traycer/protocol/host/epic/chat-role-change";

const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});

interface PreviewRefusalCase {
  readonly label: string;
  readonly reason: string;
  readonly connections: {
    provider: string;
    kind: "channel" | "trigger" | "conversation";
  }[];
  readonly words: string;
  readonly tryAgain: boolean;
}

const previewRefusals: readonly PreviewRefusalCase[] = [
  {
    label: "busy",
    reason: "busy",
    connections: [],
    words: "Couldn't change: it is busy",
    tryAgain: true,
  },
  {
    label: "not updated",
    reason: "not-updated",
    connections: [],
    words: "Couldn't change: it is not updated yet",
    tryAgain: true,
  },
  {
    label: "update running",
    reason: "update-running",
    connections: [],
    words: "Couldn't change: it is not updated yet",
    tryAgain: true,
  },
  {
    label: "connections unchecked",
    reason: "connections-not-checked",
    connections: [],
    words: "Couldn't change: its connections could not be checked",
    tryAgain: true,
  },
  {
    label: "outside conversation",
    reason: "outside-conversation",
    connections: [{ provider: "discord", kind: "conversation" }],
    words: "Couldn't change: it has conversations from Discord",
    tryAgain: false,
  },
  {
    label: "archived bot",
    reason: "bot-archived",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
  },
  {
    label: "deleted bot",
    reason: "bot-deleted",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
  },
  {
    label: "not a bot",
    reason: "not-a-bot",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
  },
  {
    label: "bot on another computer",
    reason: "bot-on-another-computer",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
  },
  {
    label: "under itself",
    reason: "under-itself",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
  },
  {
    label: "changed since asked",
    reason: "changed-since-asked",
    connections: [],
    words: "Couldn't change: it was changed somewhere else",
    tryAgain: true,
  },
  {
    label: "wrong clock",
    reason: "clock-wrong",
    connections: [],
    words: "Couldn't change: the clock on Studio Mac is wrong",
    tryAgain: true,
  },
  {
    label: "unknown reason",
    reason: "new-host-reason",
    connections: [],
    words: "Couldn't change",
    tryAgain: true,
  },
];

function refusedPreview(
  epicId: string,
  chatId: string,
  reason: string,
  connections: PreviewRefusalCase["connections"],
): PreviewChatRoleChangeResponse {
  return {
    kind: "change",
    epicId,
    mark: "role-change-mark",
    maxChats: 200,
    stopped: null,
    chats: [{ chatId, status: "refused", reason, connections }],
  };
}

function refusedChange(
  reason: string,
  connections: PreviewRefusalCase["connections"],
): ChangeChatRoleResponse {
  return {
    results: [{ chatId: "worker", status: "refused", reason, connections }],
    stopped: null,
    undo: null,
  };
}

describe("role change refusals", () => {
  it.each(previewRefusals)(
    "$label in the preview shows its words and retry rule",
    async ({ reason, connections, words, tryAgain }) => {
      const rig = await openRoleChangeWindow([parent, worker]);
      rig.host.respondNext(
        refusedPreview(rig.epicId, "worker", reason, connections),
      );
      await openWorkers(1);
      await chooseFor("worker", "A bot of its own");
      expect(await screen.findByText(words, { exact: true })).not.toBeNull();
      expect(
        screen.getByRole("button", {
          name: tryAgain ? "Try again: worker" : "Change to… worker",
        }),
      ).not.toBeNull();
      expect(rig.host.changeRequests).toHaveLength(0);
    },
  );

  it.each([
    { reason: "busy", words: "Couldn't change: it is busy", tryAgain: true },
    {
      reason: "bot-archived",
      words: "Couldn't change: that bot cannot take it",
      tryAgain: false,
    },
  ])(
    "a $reason refusal from the change shows $words",
    async ({ reason, words, tryAgain }) => {
      const rig = await openRoleChangeWindow([parent, worker]);
      rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
      rig.host.respondNext(refusedChange(reason, []));
      await openWorkers(1);
      await chooseFor("worker", "A bot of its own");
      expect(await screen.findByText(words, { exact: true })).not.toBeNull();
      expect(
        screen.getByRole("button", {
          name: tryAgain ? "Try again: worker" : "Change to… worker",
        }),
      ).not.toBeNull();
      expect(rig.host.changeRequests).toHaveLength(1);
    },
  );

  it("names the other computer when the changed list puts the worker there", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    const listReads = rig.host.listRequests;
    rig.host.setListChats([
      parent,
      { ...worker, originHostId: "office-pc", revision: worker.revision + 1 },
    ]);
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      refusedPreview(rig.epicId, "worker", "on-another-computer", []),
    );
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReads),
    );
    const statuses = await screen.findAllByRole("status");
    expect(statuses.map(({ textContent }) => textContent)).toContain(
      "Couldn't change: it is on another computer now",
    );
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
  });

  it("names a worker that is on another computer even before the list catches up", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(
      refusedPreview(rig.epicId, "worker", "on-another-computer", []),
    );
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    expect(
      await screen.findByText("Couldn't change: it is on another computer now"),
    ).not.toBeNull();
    expect(
      screen.queryByText(
        "Couldn't change: one of its threads is on another computer",
      ),
    ).toBeNull();
  });

  it("names the other computer when one of a bot's threads is there", async () => {
    const target = roleChangeChat("target", { createdAt: 0, chatKind: "bot" });
    const thread = roleChangeChat("thread", {
      createdAt: 3,
      chatKind: "thread",
      parentChatId: "parent",
      parentKind: "chat",
      threadOf: "parent",
      originHostId: "office-pc",
    });
    const rig = await openRoleChangeWindow([parent, target, thread]);
    rig.host.respondNext(
      refusedPreview(rig.epicId, "parent", "on-another-computer", []),
    );
    await chooseFor("parent", "target");
    expect(
      await screen.findByText(
        "Couldn't change: one of its threads is on another computer",
      ),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: parent" }),
    ).toBeNull();
  });

  it("refuses locally while the computer is off, then opens the list after it returns", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.turnComputerOff();
    await openWorkers(1);
    fireEvent.click(screen.getByRole("button", { name: "Change to… worker" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("status").map(({ textContent }) => textContent),
      ).toContain("Couldn't change: Studio Mac is offline"),
    );
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
    rig.turnComputerOn();
    fireEvent.click(screen.getByRole("button", { name: "Try again: worker" }));
    expect(
      await screen.findByRole("option", { name: "A bot of its own" }),
    ).not.toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("keeps changed-since-asked through a list catch-up until the chat changes again", async () => {
    const target = roleChangeChat("target", { createdAt: 3, chatKind: "bot" });
    const otherBot = roleChangeChat("other-bot", {
      createdAt: 4,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([parent, target, otherBot, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(refusedChange("changed-since-asked", []));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(refusedChange("changed-since-asked", []));
    await openWorkers(1);
    await chooseFor("worker", "target");
    expect(
      await screen.findByText("Couldn't change: it was changed somewhere else"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();

    const readsBeforeCatchUp = rig.host.listRequests;
    rig.host.setListChats([
      parent,
      target,
      otherBot,
      asWorkerOf(worker, "other-bot"),
    ]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(readsBeforeCatchUp),
    );
    await openWorkers(1);
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();

    const readsBeforeSecondChange = rig.host.listRequests;
    rig.host.setListChats([
      parent,
      target,
      otherBot,
      { ...asBot(worker), revision: worker.revision + 2 },
    ]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(readsBeforeSecondChange),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Couldn't change: it was changed somewhere else"),
      ).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
  });

  it("asks again and keeps the same place when Try again is pressed", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(refusedChange("busy", []));
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    await screen.findByText("Couldn't change: it is busy");
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again: worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.asked).toHaveLength(2);
    expect(rig.host.asked.map(({ place }) => place)).toEqual([
      { kind: "bot" },
      { kind: "bot" },
    ]);
    expect(rig.host.changeRequests[1].kind).toBe("change");
  });

  it("clears a refusal when the list shows the chat in a new place", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(refusedChange("busy", []));
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    await screen.findByText("Couldn't change: it is busy");
    rig.host.setListChats([parent, asBot(worker)]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't change: it is busy")).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
  });
});
