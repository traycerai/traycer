import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  chooseFor,
  findSentence,
  openRoleChangeWindow,
  openWorkers,
  previewChange,
  querySentence,
  roleChangeChat,
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_VIEWER,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";
import type { ChangeChatRoleRequest } from "@traycer/protocol/host/epic/chat-role-change";

const OWN = "A bot of its own";
const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
const worker = roleChangeChat("worker", {
  createdAt: 2,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});
const second = roleChangeChat("second", {
  createdAt: 3,
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
});

const notKnown = changedAnswer(["worker"], {
  statuses: ["not-known"],
  undo: null,
});

function undoButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Undo" });
}

function changeRequest(
  request: ChangeChatRoleRequest,
): Extract<ChangeChatRoleRequest, { kind: "change" }> {
  if (request.kind !== "change") throw new Error("expected a change request");
  return request;
}

describe("the role change sender", () => {
  it("asks once, sends once, and moves the row only with the list", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(rig.host.asked[0]).toEqual({
      kind: "change",
      epicId: rig.epicId,
      chatIds: ["worker"],
      place: { kind: "bot" },
    });
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const requestId = changeRequest(rig.host.changeRequests[0]).requestId;
    expect(rig.host.changeRequests[0]).toEqual({
      kind: "change",
      epicId: rig.epicId,
      requestId,
      chatIds: ["worker"],
      place: { kind: "bot" },
      mark: "role-change-mark",
    });
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    const listReads = rig.host.listRequests;
    rig.host.holdNextList();
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReads),
    );
    expect(querySentence("worker is a bot now")).toBeNull();
    act(() => rig.host.releaseList([parent, asBot(worker)]));
    await findSentence("worker is a bot now");
    expect(undoButton()).not.toBeNull();
    expect(rig.host.asked).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("deduplicates a repeated chat id before either computer receives the request", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: null }),
    );
    rig.host.setListChats([parent, asBot(worker)]);
    await rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [
        { id: "worker", kind: "agent" },
        { id: "worker", kind: "agent" },
      ],
      place: { kind: "bot" },
    });
    expect(rig.host.asked[0].chatIds).toEqual(["worker"]);
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(rig.office.requests).toHaveLength(0);
  });

  it("refuses more than two hundred chats before asking either computer", async () => {
    const many = Array.from({ length: 201 }, (_, index) =>
      roleChangeChat(`chat-${String(index)}`, {
        createdAt: index + 1,
        chatKind: "bot",
      }),
    );
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await screen.findByRole("button", { name: "Change to… worker" });
    const change = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: many.map(({ chatId }) => ({ id: chatId, kind: "bot" })),
      place: { kind: "agent", botChatId: "chat-0" },
    });
    await waitFor(() =>
      expect(useRoleChangeStore.getState().onTheirWay).toHaveLength(0),
    );
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.office.asked).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);
    await change;
  });

  it("repeats the very same request while the end is not known, and never says it failed", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    for (const answer of [notKnown, notKnown, notKnown])
      rig.host.respondNext(answer);
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(screen.queryByText("Changing")).not.toBeNull();
    for (const sent of [2, 3]) {
      if (sent === 3) {
        rig.host.setListChats([parent, asBot(worker)]);
        act(() =>
          invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID),
        );
      }
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      await waitFor(() => expect(rig.host.changeRequests).toHaveLength(sent));
      expect(screen.queryByText(/Couldn't change/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Change to… worker" }),
      ).toBeNull();
    }
    expect(screen.queryByText("This chat is being changed")).not.toBeNull();
    // The row has moved out of the folded workers, and nothing says so yet.
    expect(screen.queryByRole("button", { name: "1 worker" })).toBeNull();
    expect(querySentence("worker is a bot now")).toBeNull();
    expect(undoButton()).toBeNull();

    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(undoButton()).not.toBeNull();
    const [first] = rig.host.changeRequests;
    expect(rig.host.changeRequests).toEqual([first, first, first, first]);
    expect(rig.host.mostChangesAtOnce).toBe(1);
  });

  it("shows the end of one chat while another has none, and Undo when all have", async () => {
    const rig = await openRoleChangeWindow([parent, worker, second]);
    rig.host.respondNext(
      previewChange(rig.epicId, ["worker", "second"], undefined),
    );
    rig.host.respondNext(
      changedAnswer(["worker", "second"], {
        statuses: ["changed", "not-known"],
        undo: null,
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.setListChats([parent, asBot(worker), second]);
    const change = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [
        { id: "worker", kind: "agent" },
        { id: "second", kind: "agent" },
      ],
      place: { kind: "bot" },
    });
    await findSentence("worker is a bot now");
    expect(undoButton()).toBeNull();

    rig.host.setListChats([parent, asBot(worker), asBot(second)]);
    rig.host.respondNext(
      changedAnswer(["worker", "second"], {
        statuses: undefined,
        undo: undefined,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(() => change);
    expect(undoButton()).not.toBeNull();
    expect(rig.host.changeRequests[1]).toEqual(rig.host.changeRequests[0]);
  });

  it("does not send a moved chat through Studio Mac after its list places it on Office PC", async () => {
    const officeParent = {
      ...parent,
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
    };
    const officeBot = {
      ...asBot(worker),
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
    };
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.setListChats([officeParent, officeBot]);
    rig.office.setListChats([officeParent, officeBot]);
    const previousReads = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(previousReads),
    );
    await waitFor(() =>
      expect(
        rig.office.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(1),
    );
    rig.office.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.office.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: null }),
    );
    await screen.findByRole("button", { name: "Change to… worker" });
    await chooseFor("worker", "parent");
    await waitFor(() => expect(rig.office.asked).toHaveLength(1));
    expect(rig.host.asked).toHaveLength(0);
    await waitFor(() => expect(rig.office.changeRequests).toHaveLength(1));
    expect(rig.office.changeRequests).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(rig.office.asked[0].chatIds).toEqual(["worker"]);
  });

  it("sends the very same request again when no answer came", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(screen.queryByText(/Couldn't change/)).toBeNull();
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(rig.host.changeRequests).toHaveLength(2);
    expect(rig.host.changeRequests[1]).toEqual(rig.host.changeRequests[0]);
  });

  it("says it could not change a chat whose request never went out", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("not-sent");
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await screen.findByText("Couldn't change");
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("keeps one press when the same place is chosen twice quickly", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    const change = {
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" as const }],
      place: { kind: "bot" as const },
    };
    rig.host.setListChats([parent, asBot(worker)]);
    await Promise.all([rig.startChange(change), rig.startChange(change)]);
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(rig.host.asked).toHaveLength(1);
  });

  it("lets a separate multi-chat request finish while one chat is still pending", async () => {
    const third = roleChangeChat("third", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, worker, second, third]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    rig.host.respondNext(
      previewChange(rig.epicId, ["second", "third"], undefined),
    );
    rig.host.respondNext(
      changedAnswer(["second", "third"], {
        statuses: undefined,
        undo: undefined,
      }),
    );
    await openWorkers(3);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, worker, asBot(second), asBot(third)]);
    await rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [
        { id: "second", kind: "agent" },
        { id: "third", kind: "agent" },
      ],
      place: { kind: "bot" },
    });
    expect(rig.host.changeRequests).toHaveLength(2);
    expect(rig.host.mostChangesAtOnce).toBe(1);
    expect(rig.host.changeRequests[1]).toEqual({
      kind: "change",
      epicId: rig.epicId,
      requestId: changeRequest(rig.host.changeRequests[1]).requestId,
      chatIds: ["second", "third"],
      place: { kind: "bot" },
      mark: "role-change-mark",
    });
  });

  it("does not let a chat choose another place while its first press is pending", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).toBeNull();
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(rig.host.asked).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    rig.host.setListChats([parent, asWorkerOf(worker, "parent")]);
    await chooseFor("worker", "parent");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(3));
  });

  it("shows a refusal after not-known, and Try again starts a new request", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(notKnown);
    rig.host.respondNext({
      results: [
        {
          chatId: "worker",
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await screen.findByText("Couldn't change: it is busy");
    const first = changeRequest(rig.host.changeRequests[0]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    screen.getByRole("button", { name: "Try again: worker" }).click();
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(3));
    expect(changeRequest(rig.host.changeRequests[2]).requestId).not.toBe(
      first.requestId,
    );
    expect(rig.host.asked).toHaveLength(2);
  });

  it("retries the same unanswered request after its computer goes offline", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const request = changeRequest(rig.host.changeRequests[0]);
    rig.turnComputerOff();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    const statusText = screen
      .getAllByRole("status")
      .map(({ textContent }) => textContent);
    expect(statusText).toContain(
      "This chat is being changed. Studio Mac is offline",
    );
    expect(rig.host.changeRequests).toHaveLength(1);
    rig.turnComputerOn();
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(rig.host.changeRequests[1]).toEqual(request);
  });

  it("keeps the newer chat's heading and Undo when an older request ends later", async () => {
    const third = roleChangeChat("third", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, worker, second, third]);
    rig.host.respondNext(
      previewChange(rig.epicId, ["worker", "second"], undefined),
    );
    rig.host.respondNext(
      changedAnswer(["worker", "second"], {
        statuses: ["not-known", "changed"],
        undo: null,
      }),
    );
    rig.host.respondNext(previewChange(rig.epicId, ["third"], undefined));
    rig.host.respondNext(
      changedAnswer(["third"], {
        statuses: undefined,
        undo: { undoId: "newer-undo", until: Date.now() + 60_000 },
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.setListChats([parent, worker, asBot(second), third]);
    const earlier = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [
        { id: "worker", kind: "agent" },
        { id: "second", kind: "agent" },
      ],
      place: { kind: "bot" },
    });
    await findSentence("second is a bot now");
    const later = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "third", kind: "agent" }],
      place: { kind: "bot" },
    });
    rig.host.setListChats([parent, worker, asBot(second), asBot(third)]);
    await findSentence("third is a bot now");
    expect(undoButton()).not.toBeNull();
    rig.host.setListChats([parent, asBot(worker), asBot(second), asBot(third)]);
    rig.host.respondNext(
      changedAnswer(["worker", "second"], {
        statuses: undefined,
        undo: undefined,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(async () => {
      await Promise.all([earlier, later]);
    });
    expect(querySentence("third is a bot now")).not.toBeNull();
    expect(undoButton()).not.toBeNull();
  });

  it("keeps an unanswered request after Continue and reconnect", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const request = rig.host.changeRequests[0];
    screen.getByRole("button", { name: "Continue" }).click();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests[1]).toEqual(request);
  });

  it("waits while the computer is older, then retries the same request", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const request = rig.host.changeRequests[0];
    rig.serveOnly([]);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(screen.getByText("This chat is being changed")).not.toBeNull();
    rig.serveOnly(["epic.previewChatRoleChange", "epic.changeChatRole"]);
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(rig.host.changeRequests[1]).toEqual(request);
  });

  it("does not send when a reconnect stops naming this change", async () => {
    const target = roleChangeChat("target", { createdAt: 3, chatKind: "bot" });
    const rig = await openRoleChangeWindow([parent, worker, target]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(
        rig.host.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(2),
    );
    await rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "parent", kind: "bot" }],
      place: { kind: "agent", botChatId: "target" },
    });
    await screen.findByText("Couldn't change");
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "change"),
    ).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
  });

  it("does not send when the change method is missing on the current connection", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.serveOnly(["epic.previewChatRoleChange"]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await screen.findByText("Couldn't change");
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
  });

  it("rejects an answer that names another chat", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["second"], { statuses: undefined, undo: undefined }),
    );
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await screen.findByText("This chat is being changed");
    expect(screen.queryByText("Couldn't change")).toBeNull();
    expect(rig.host.changeRequests[1]).toEqual(rig.host.changeRequests[0]);
  });

  it("shows Couldn't change when the preview names another chat", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["second"], undefined));
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await screen.findByText("Couldn't change");
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
  });

  it("sends none of the chats when the computer takes fewer in one change", async () => {
    const rig = await openRoleChangeWindow([parent, worker, second]);
    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: "role-change-mark",
      maxChats: 1,
      stopped: null,
      chats: [
        {
          chatId: "worker",
          status: "can-change",
          workers: 0,
          threadsToBots: 0,
          archivedThreadsToBots: 0,
          threadsMovedUp: 0,
        },
        {
          chatId: "second",
          status: "can-change",
          workers: 0,
          threadsToBots: 0,
          archivedThreadsToBots: 0,
          threadsMovedUp: 0,
        },
      ],
    });
    await rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [
        { id: "worker", kind: "agent" },
        { id: "second", kind: "agent" },
      ],
      place: { kind: "bot" },
    });
    await openWorkers(2);
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(rig.host.asked[0].chatIds).toEqual(["worker", "second"]);
    expect(screen.getAllByText(/Couldn't change/)).toHaveLength(2);
  });

  it("uses the stopped reason for chats marked not-tried", async () => {
    const rig = await openRoleChangeWindow([parent, worker, second]);
    rig.host.respondNext(
      previewChange(rig.epicId, ["worker", "second"], undefined),
    );
    rig.host.respondNext({
      results: [
        {
          chatId: "worker",
          status: "refused",
          reason: "busy",
          connections: [],
        },
        { chatId: "second", status: "not-tried" },
      ],
      stopped: { reason: "update-running", connections: [] },
      undo: null,
    });
    const change = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [
        { id: "worker", kind: "agent" },
        { id: "second", kind: "agent" },
      ],
      place: { kind: "bot" },
    });
    await openWorkers(2);
    await act(() => change);
    expect(screen.getByText(/Couldn't change: it is busy/)).not.toBeNull();
    expect(
      screen.getByText(/Couldn't change: it is not updated yet/),
    ).not.toBeNull();
  });

  it("keeps the sentence without Undo when the answer has no undo and no unknown chats", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: null }),
    );
    rig.host.setListChats([parent, asBot(worker)]);
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await findSentence("worker is a bot now");
    expect(undoButton()).toBeNull();
  });

  it("does not send another request after the person signs out", async () => {
    const rig = await openRoleChangeWindow([parent, worker, second]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.failNext("arrived");
    await openWorkers(2);
    await screen.findByRole("button", { name: "Change to… worker" });
    await screen.findByRole("button", { name: "Change to… second" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["second"], undefined));
    rig.host.respondNext(
      changedAnswer(["second"], { statuses: undefined, undo: undefined }),
    );
    rig.host.holdNextList();
    const readsBeforeHeldList = rig.host.listRequests;
    await chooseFor("second", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(readsBeforeHeldList),
    );
    const timers = vi.getTimerCount();
    useAuthStore.setState({
      ...useAuthStore.getInitialState(),
      status: "signed-out",
      signedOutCause: "retired",
      contextMetadata: null,
    });
    expect(vi.getTimerCount()).toBe(timers - 2);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(rig.host.changeRequests).toHaveLength(2);
    expect(screen.queryByText(/Couldn't change/)).toBeNull();
    expect(screen.queryByText("This chat is being changed")).toBeNull();
  });

  it("lets the row go without a heading when another computer already put it elsewhere", async () => {
    const destination = roleChangeChat("destination", {
      createdAt: 4,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([parent, worker, destination]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      parent,
      asWorkerOf(worker, "destination"),
      destination,
    ]);
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Change to… worker" }),
      ).toBeNull(),
    );
    expect(querySentence("worker is a bot now")).toBeNull();
    expect(undoButton()).toBeNull();
    const heading = useRoleChangeStore
      .getState()
      .headings.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId));
    expect(heading?.done ?? null).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "worker" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("releases a late row after sixty seconds without inventing a heading", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const previousReads = rig.host.listRequests;
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(previousReads),
    );
    await act(() => vi.advanceTimersByTimeAsync(59_000));
    expect(screen.queryByText("This chat is being changed")).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(7_000));
    expect(screen.queryByText("This chat is being changed")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(querySentence("worker is a bot now")).toBeNull();
    expect(undoButton()).toBeNull();
  });

  it("keeps a row waiting past thirty seconds until the list shows its requested place", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: undefined, undo: undefined }),
    );
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.queryByText("This chat is being changed")).not.toBeNull();
    expect(querySentence("worker is a bot now")).toBeNull();
    const readsBeforeMove = rig.host.listRequests;
    rig.host.setListChats([parent, asBot(worker)]);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(rig.host.listRequests).toBeGreaterThan(readsBeforeMove);
    await findSentence("worker is a bot now");
    expect(undoButton()).not.toBeNull();
  });
});
