import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, onTestFinished } from "vitest";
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
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { canTryAgain } from "@/lib/chat-role-change/refusal-words";
import { readSupportedChanges } from "@/lib/chat-role-change/supported-changes";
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
    label: "outside conversation",
    reason: "outside-conversation",
    connections: [{ provider: "discord", kind: "conversation" }],
    words: "Couldn't change: it has conversations from Discord",
    tryAgain: false,
    wholeStop: false,
  },
  {
    label: "changed since asked",
    reason: "changed-since-asked",
    connections: [],
    words: "Couldn't change: it was changed somewhere else",
    tryAgain: false,
    wholeStop: false,
  },
  {
    label: "thread stays in bot",
    reason: "thread-stays-in-bot",
    connections: [],
    words: "Couldn't change",
    tryAgain: false,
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

/** The change is sent from somewhere else in the app. */
async function pressThreadPlace(
  reason: string,
  wholeStop: boolean,
): Promise<RoleChangeRig> {
  const rig = await makeRoleChangeRig([parent, worker]);
  rig.host.setSupported(rig.epicId, {
    kind: "supported",
    changes: [
      { from: "agent", to: "bot" },
      { from: "agent", to: "thread" },
    ],
    undo: false,
  });
  await rig.render();
  await openWorkers(1);
  await screen.findByRole("button", { name: "Change to… worker" });
  rig.host.respondNext(
    refusedPreview({
      epicId: rig.epicId,
      chatId: "worker",
      reason,
      connections: [],
      wholeStop,
    }),
  );
  await rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: [{ id: "worker", kind: "agent" }],
    place: { kind: "thread", botChatId: "parent", parentChatId: "parent" },
  });
  return rig;
}

describe("role change refusals", () => {
  it("offers only Make thread when a computer names that change", async () => {
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
      undo: false,
    });
    await rig.render();
    await openWorkers(1);
    await waitFor(() =>
      expect(
        readSupportedChanges(
          rig.queryClient,
          ROLE_CHANGE_VIEWER,
          rig.epicId,
          ROLE_CHANGE_HOST_ID,
        ),
      ).not.toBeNull(),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Make thread…"]);
  });

  it.each(previewRefusals)(
    "$label in the preview shows its words and retry rule",
    async ({ reason, connections, words, tryAgain, wholeStop }) => {
      const rig = await openRoleChangeWindow([parent, worker]);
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
      await chooseFor("worker", "Make bot…");
      expect(await screen.findByText(words, { exact: true })).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Change to… worker" }),
      ).not.toBeNull();
      expect(
        screen.queryAllByRole("button", { name: "Try again: worker" }),
      ).toHaveLength(tryAgain ? 1 : 0);
      expect(rig.host.changeRequests).toHaveLength(0);
    },
  );

  it.each([
    "bot-archived",
    "bot-deleted",
    "not-a-bot",
    "bot-on-another-computer",
    "under-itself",
  ])(
    "says of a bot refused as %s that it cannot take the chat",
    async (reason) => {
      const rig = await pressThreadPlace(reason, true);
      expect(
        await screen.findByText("Couldn't change: that bot cannot take it"),
      ).not.toBeNull();
      expect(
        canTryAgain({ hostId: ROLE_CHANGE_HOST_ID, reason, connections: [] }),
      ).toBe(false);
      expect(rig.host.changeRequests).toHaveLength(0);
    },
  );

  it("offers the list and no Try again after a refused place it does not offer", async () => {
    const rig = await pressThreadPlace("busy", false);
    expect(
      await screen.findByText("Couldn't change: it is busy"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
    const supported = rig.host.previewRequests.filter(
      ({ kind }) => kind === "supported",
    ).length;
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: false,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(
        rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(supported + 1),
    );
    expect(
      screen.getByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
  });

  it.each([
    { reason: "busy", words: "Couldn't change: it is busy", tryAgain: true },
    {
      reason: "on-another-computer",
      words: "Couldn't change: it is on another computer now",
      tryAgain: false,
    },
  ])(
    "a $reason refusal from the change shows $words",
    async ({ reason, words, tryAgain }) => {
      const rig = await openRoleChangeWindow([parent, worker]);
      rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
      rig.host.respondNext(refusedChange(reason, [], !tryAgain));
      await openWorkers(1);
      await chooseFor("worker", "Make bot…");
      expect(await screen.findByText(words, { exact: true })).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Change to… worker" }),
      ).not.toBeNull();
      expect(
        screen.queryAllByRole("button", { name: "Try again: worker" }),
      ).toHaveLength(tryAgain ? 1 : 0);
      expect(rig.host.changeRequests).toHaveLength(1);
    },
  );

  it("shows a whole-stop busy answer when the computer has no result rows", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    await chooseFor("worker", "Make bot…");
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
    await chooseFor("worker", "Make bot…");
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
    await chooseFor("worker", "Make bot…");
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

  it("names the worker's computer after a whole-stop refusal", async () => {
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
    await chooseFor("worker", "Make bot…");
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReads),
    );

    expect(
      await screen.findByText("Couldn't change: it is on another computer now"),
    ).not.toBeNull();
  });

  it.each(["offline", "connectable"] as const)(
    "refuses locally while the computer is unavailable, then opens the list after it returns (%s)",
    async (status) => {
      const rig = await openRoleChangeWindow([parent, worker]);
      const directory = await import("@/hooks/host/use-host-directory-entry");
      const read = vi.spyOn(directory, "useHostDirectoryEntry");
      onTestFinished(() => {
        read.mockRestore();
      });
      read.mockReturnValue(
        listedComputerEntry(ROLE_CHANGE_HOST_ID, "Studio Mac", status),
      );
      rig.turnComputerOff();
      await openWorkers(1);
      fireEvent.click(
        screen.getByRole("button", { name: "Change to… worker" }),
      );
      await waitFor(() =>
        expect(
          screen.getAllByRole("status").map(({ textContent }) => textContent),
        ).toContain(
          status === "offline"
            ? "Couldn't change: Studio Mac is offline"
            : `Couldn't change: Can't reach "Studio Mac" right now.`,
        ),
      );
      expect(rig.host.asked).toHaveLength(0);
      expect(rig.host.changeRequests).toHaveLength(0);
      expect(
        screen.getByRole("button", { name: "Try again: worker" }),
      ).not.toBeNull();
      const supportReads = rig.host.previewRequests.length;
      read.mockRestore();
      rig.turnComputerOn();
      rig.reconnect(ROLE_CHANGE_HOST_ID);
      await waitFor(() =>
        expect(rig.host.previewRequests.length).toBeGreaterThan(supportReads),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Try again: worker" }),
      );
      expect(
        await screen.findByRole("option", { name: "Make bot…" }),
      ).not.toBeNull();
      expect(rig.host.changeRequests).toHaveLength(0);
    },
  );

  it("keeps changed-since-asked through a list catch-up until the chat changes again", async () => {
    const otherBot = roleChangeChat("other-bot", {
      createdAt: 4,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([parent, otherBot, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(refusedChange("changed-since-asked", [], false));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(refusedChange("changed-since-asked", [], false));
    await openWorkers(1);
    await chooseFor("worker", "Make bot…");
    expect(
      await screen.findByText("Couldn't change: it was changed somewhere else"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();

    const movedElsewhere = asWorkerOf(worker, "other-bot");
    const readsBeforeCatchUp = rig.host.listRequests;
    rig.host.setListChats([parent, otherBot, movedElsewhere]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(readsBeforeCatchUp),
    );
    await openWorkers(1);
    expect(
      screen.getByText("Couldn't change: it was changed somewhere else"),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();

    const readsBeforeSecondChange = rig.host.listRequests;
    const movedBack = asWorkerOf(movedElsewhere, "parent");
    rig.host.setListChats([parent, otherBot, movedBack]);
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
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(refusedChange("busy", [], false));
    await openWorkers(1);
    await chooseFor("worker", "Make bot…");
    await screen.findByText("Couldn't change: it is busy");
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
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
    const otherBot = roleChangeChat("other-bot", {
      createdAt: 3,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([parent, worker, otherBot]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(refusedChange("busy", [], false));
    await openWorkers(1);
    await chooseFor("worker", "Make bot…");
    await screen.findByText("Couldn't change: it is busy");
    rig.host.setListChats([parent, otherBot, asWorkerOf(worker, "other-bot")]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't change: it is busy")).toBeNull(),
    );
    await openWorkers(1);
    expect(
      screen.getByRole("button", { name: "Change to… worker" }),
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
    await chooseFor("worker", "Make bot…");
    expect(
      await screen.findByText("Couldn't change: it is busy"),
    ).not.toBeNull();

    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change to… worker" }));
    expect(
      screen.getByRole("dialog", { name: "Change to… worker" }),
    ).not.toBeNull();
  });
});
