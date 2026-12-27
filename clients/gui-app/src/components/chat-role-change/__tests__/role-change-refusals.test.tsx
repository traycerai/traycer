import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  chooseFor,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openWorkers,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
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
  readonly wholeStop: boolean;
}

const previewRefusals: readonly PreviewRefusalCase[] = [
  {
    label: "busy",
    reason: "busy",
    connections: [],
    words: "Couldn't change: it is busy",
    tryAgain: true,
    wholeStop: false,
  },
  {
    label: "not updated",
    reason: "not-updated",
    connections: [],
    words: "Couldn't change: it is not updated yet",
    tryAgain: true,
    wholeStop: false,
  },
  {
    label: "update running",
    reason: "update-running",
    connections: [],
    words: "Couldn't change: it is not updated yet",
    tryAgain: true,
    wholeStop: false,
  },
  {
    label: "connections unchecked",
    reason: "connections-not-checked",
    connections: [],
    words: "Couldn't change: its connections could not be checked",
    tryAgain: true,
    wholeStop: false,
  },
  {
    label: "outside conversation",
    reason: "outside-conversation",
    connections: [{ provider: "discord", kind: "conversation" }],
    words: "Couldn't change: it has conversations from Discord",
    tryAgain: false,
    wholeStop: false,
  },
  {
    label: "archived bot",
    reason: "bot-archived",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
    wholeStop: true,
  },
  {
    label: "deleted bot",
    reason: "bot-deleted",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
    wholeStop: true,
  },
  {
    label: "not a bot",
    reason: "not-a-bot",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
    wholeStop: true,
  },
  {
    label: "bot on another computer",
    reason: "bot-on-another-computer",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
    wholeStop: true,
  },
  {
    label: "under itself",
    reason: "under-itself",
    connections: [],
    words: "Couldn't change: that bot cannot take it",
    tryAgain: false,
    wholeStop: true,
  },
  {
    label: "changed since asked",
    reason: "changed-since-asked",
    connections: [],
    words: "Couldn't change: it was changed somewhere else",
    tryAgain: true,
    wholeStop: false,
  },
  {
    label: "wrong clock",
    reason: "clock-wrong",
    connections: [],
    words: "Couldn't change: the clock on Studio Mac is wrong",
    tryAgain: true,
    wholeStop: false,
  },
  {
    label: "unknown reason",
    reason: "new-host-reason",
    connections: [],
    words: "Couldn't change",
    tryAgain: true,
    wholeStop: false,
  },
];

function refusedPreview(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly reason: string;
  readonly connections: PreviewRefusalCase["connections"];
  readonly wholeStop: boolean;
}): PreviewChatRoleChangeResponse {
  const { epicId, chatId, reason, connections, wholeStop } = input;
  return {
    kind: "change",
    epicId,
    mark: wholeStop ? null : "role-change-mark",
    maxChats: 200,
    stopped: wholeStop ? { reason, connections } : null,
    chats: [{ chatId, status: "refused", reason, connections }],
  };
}

function refusedChange(
  reason: string,
  connections: PreviewRefusalCase["connections"],
  wholeStop: boolean,
): ChangeChatRoleResponse {
  return {
    results: [{ chatId: "worker", status: "refused", reason, connections }],
    stopped: wholeStop ? { reason, connections } : null,
    undo: null,
  };
}

describe("role change refusals", () => {
  async function openRigWithWorkerTarget() {
    const target = roleChangeChat("target", {
      createdAt: 3,
      chatKind: "bot",
    });
    const rig = await makeRoleChangeRig([parent, worker, target]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [
        { from: "agent", to: "agent" },
        { from: "agent", to: "bot" },
      ],
      undo: true,
    });
    await rig.render();
    return rig;
  }

  it.each(previewRefusals)(
    "$label in the preview shows its words and retry rule",
    async ({ reason, connections, words, tryAgain, wholeStop }) => {
      const rig = await openRigWithWorkerTarget();
      rig.host.respondNext(
        refusedPreview({
          epicId: rig.epicId,
          chatId: "worker",
          reason,
          connections,
          wholeStop,
        }),
      );
      await openWorkers(1);
      await chooseFor("worker", "target");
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
      const target = roleChangeChat("target", {
        createdAt: 3,
        chatKind: "bot",
      });
      const rig = await openRoleChangeWindow([parent, worker, target]);
      rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
      rig.host.respondNext(
        refusedChange(reason, [], reason === "bot-archived"),
      );
      await openWorkers(1);
      await chooseFor("worker", "target");
      expect(await screen.findByText(words, { exact: true })).not.toBeNull();
      expect(
        screen.getByRole("button", {
          name: tryAgain ? "Try again: worker" : "Change to… worker",
        }),
      ).not.toBeNull();
      expect(rig.host.changeRequests).toHaveLength(1);
    },
  );

  it("shows a whole-stop busy answer when the computer has no result rows", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext({
      results: [],
      stopped: { reason: "busy", connections: [] },
      undo: null,
    });

    expect(
      await screen.findByText("Couldn't change: it is busy", { exact: true }),
    ).not.toBeNull();
  });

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
      refusedPreview({
        epicId: rig.epicId,
        chatId: "worker",
        reason: "on-another-computer",
        connections: [],
        wholeStop: true,
      }),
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

  it("keeps an on-another-computer refusal pending until the list confirms it", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    const listReads = rig.host.listRequests;
    rig.host.holdNextList();
    rig.host.respondNext(
      refusedPreview({
        epicId: rig.epicId,
        chatId: "worker",
        reason: "on-another-computer",
        connections: [],
        wholeStop: true,
      }),
    );
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReads),
    );

    act(() => getOpenEpicRegistry().peek(rig.epicId)?.store.setState({}));
    expect(screen.queryByText(/Couldn't change/)).toBeNull();
    expect(screen.queryByText("Changing")).not.toBeNull();

    act(() =>
      rig.host.releaseList([
        parent,
        { ...worker, originHostId: ROLE_CHANGE_OFFICE_HOST_ID },
      ]),
    );
    expect(
      await screen.findByText("Couldn't change: it is on another computer now"),
    ).not.toBeNull();
  });

  it("names a worker's changed computer without describing its threads", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    const listReads = rig.host.listRequests;
    rig.host.respondNext(
      refusedPreview({
        epicId: rig.epicId,
        chatId: "worker",
        reason: "on-another-computer",
        connections: [],
        wholeStop: true,
      }),
    );
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReads),
    );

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
      refusedPreview({
        epicId: rig.epicId,
        chatId: "parent",
        reason: "on-another-computer",
        connections: [],
        wholeStop: true,
      }),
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
    const supportReads = rig.host.previewRequests.length;
    rig.turnComputerOn();
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(rig.host.previewRequests.length).toBeGreaterThan(supportReads),
    );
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
    rig.host.respondNext(refusedChange("changed-since-asked", [], false));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(refusedChange("changed-since-asked", [], false));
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
    rig.host.respondNext(refusedChange("busy", [], false));
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    await screen.findByText("Couldn't change: it is busy");
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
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
    rig.host.respondNext(refusedChange("busy", [], false));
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

  it("keeps Change to… when a new connection drops the refused choice", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(
      refusedPreview({
        epicId: rig.epicId,
        chatId: "worker",
        reason: "busy",
        connections: [],
        wholeStop: false,
      }),
    );
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    expect(
      await screen.findByText("Couldn't change: it is busy"),
    ).not.toBeNull();

    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "agent" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    expect(
      await screen.findByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change to… worker" }));
    expect(
      screen.getByRole("dialog", { name: "Change worker to" }),
    ).not.toBeNull();
  });

  it("keeps Change to… alongside Try again while the refused choice is offered", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(
      refusedPreview({
        epicId: rig.epicId,
        chatId: "worker",
        reason: "busy",
        connections: [],
        wholeStop: false,
      }),
    );
    await openWorkers(1);
    await chooseFor("worker", "A bot of its own");
    expect(
      await screen.findByText("Couldn't change: it is busy"),
    ).not.toBeNull();

    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change to… worker" }));
    expect(
      screen.getByRole("dialog", { name: "Change worker to" }),
    ).not.toBeNull();
  });
});
