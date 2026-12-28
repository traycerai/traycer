import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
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
import { connectionTo } from "@/lib/chat-role-change/supported-changes";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";
import type { ChangeChatRoleRequest } from "@traycer/protocol/host/epic/chat-role-change";

const OWN = "Make bot…";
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
});

function changeRequest(
  request: ChangeChatRoleRequest,
): Extract<ChangeChatRoleRequest, { kind: "change" }> {
  if (request.kind !== "change") throw new Error("expected a change request");
  return request;
}

describe("the role change sender", () => {
  it("shows a definite first-send refusal without retrying", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.failNext("refused");
    await screen.findByText("Couldn't change");
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
    expect(rig.host.changeRequests).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("keeps the same request after an unknown answer and a definite refusal", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const first = rig.host.changeRequests[0];
    rig.host.failNext("arrived");
    rig.host.failNext("refused");
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests[1]).toEqual(first);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(3));
    expect(rig.host.changeRequests[2]).toEqual(first);
    expect(screen.getByText("This chat is being changed")).not.toBeNull();
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(rig.host.changeRequests).toHaveLength(3);
    expect(rig.host.asked).toHaveLength(1);
  });

  it("refuses a multi-chat press while leaving an earlier chat in flight", async () => {
    const third = roleChangeChat("third", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, worker, second, third]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(3);
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const requestCount = rig.host.requests.length;
    await rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [
        { id: "worker", kind: "agent" },
        { id: "second", kind: "agent" },
        { id: "third", kind: "agent" },
      ],
      place: { kind: "bot" },
    });
    expect(
      useRoleChangeStore
        .getState()
        .changes.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "worker"))
        ?.kind,
    ).toBe("on-its-way");
    await screen.findAllByText(/only one chat can be changed at a time/);
    expect(
      screen.queryByRole("button", { name: "Try again: second" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: third" }),
    ).toBeNull();
    expect(rig.host.requests).toHaveLength(requestCount);
    expect(rig.office.requests).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("asks once more and sends the new mark after changed-since-asked", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    const started = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext({
      ...previewChange(rig.epicId, ["worker"]),
      mark: "first-mark",
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const firstRequest = changeRequest(rig.host.changeRequests[0]);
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
    rig.host.respondNext({
      ...previewChange(rig.epicId, ["worker"]),
      mark: "second-mark",
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    const secondRequest = changeRequest(rig.host.changeRequests[1]);
    expect(secondRequest.mark).toBe("second-mark");
    expect(secondRequest.requestId).not.toBe(firstRequest.requestId);
    expect(rig.host.asked).toHaveLength(2);
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await started;
    await findSentence("worker is a bot now");
  });

  it("leaves only a new choice after a second changed-since-asked refusal", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    const started = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const changedElsewhere = {
      results: [
        {
          chatId: "worker",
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
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.respondNext(changedElsewhere);
    await started;
    expect(
      await screen.findByText("Couldn't change: it was changed somewhere else"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
    expect(rig.host.asked).toHaveLength(2);
  });

  it("retries after five seconds while the not-known list read is still open", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const first = changeRequest(rig.host.changeRequests[0]);
    const readsBeforeAnswer = rig.host.listRequests;
    rig.host.holdNextList();
    rig.host.respondNext(notKnown);
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(readsBeforeAnswer),
    );

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(changeRequest(rig.host.changeRequests[1])).toEqual(first);

    const moved = asBot(worker);
    rig.host.setListChats([parent, moved]);
    rig.host.releaseList([parent, moved]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await findSentence("worker is a bot now");
  });

  it("lets the row go at once when the list already shows the change, also while a list read hangs", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    const started = chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    rig.host.setListChats([parent, asBot(worker)]);
    const listReadsBeforeAnswer = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReadsBeforeAnswer),
    );
    await waitFor(() => expect(rig.chatRecord("worker")?.chatKind).toBe("bot"));
    expect(
      useRoleChangeStore
        .getState()
        .changes.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "worker"))
        ?.kind,
    ).toBe("on-its-way");
    const readsAfterChangeAppeared = rig.host.listRequests;
    rig.host.holdNextList();
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));

    await act(() => vi.advanceTimersByTimeAsync(100));
    await started;
    expect(useRoleChangeStore.getState().changes.size).toBe(0);
    await findSentence("worker is a bot now");
    expect(rig.host.listRequests).toBeGreaterThan(readsAfterChangeAppeared);
  });

  it("asks again on the held connection after Continue when the chat is still a worker", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    const started = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    const connection = connectionTo(ROLE_CHANGE_HOST_ID);
    expect(connection).not.toBeNull();
    rig.host.respondNext({
      ...previewChange(rig.epicId, ["worker"]),
      mark: "first-mark",
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const first = changeRequest(rig.host.changeRequests[0]);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const readsBeforeRefusal = rig.host.listRequests;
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
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(readsBeforeRefusal),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    expect(rig.chatRecord("worker")?.chatKind).toBe("agent");
    expect(rig.chatRecord("worker")?.hostId).toBe(ROLE_CHANGE_HOST_ID);
    expect(connectionTo(ROLE_CHANGE_HOST_ID)).toBe(connection);
    rig.host.respondNext({
      ...previewChange(rig.epicId, ["worker"]),
      mark: "second-mark",
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    const secondRequest = changeRequest(rig.host.changeRequests[1]);
    expect(secondRequest.mark).toBe("second-mark");
    expect(secondRequest.requestId).not.toBe(first.requestId);
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await started;
  });

  it("does not preview a chat already on another computer", async () => {
    const officeWorker = {
      ...worker,
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      revision: worker.revision + 1,
    };
    const rig = await openRoleChangeWindow([parent, officeWorker]);
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.hostId).toBe(ROLE_CHANGE_OFFICE_HOST_ID),
    );
    const refusalReason = (): string | null => {
      const change = useRoleChangeStore
        .getState()
        .changes.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "worker"));
      return change?.kind === "refused" ? change.refusal.reason : null;
    };
    const start = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await start;
    await waitFor(() => expect(refusalReason()).toBe("on-another-computer"));
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.office.asked).toHaveLength(0);
  });

  it("does not send after the held first preview finds the chat on Office PC", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    const officeWorker = {
      ...asWorkerOf(worker, "office-parent"),
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
    };
    rig.host.setListChats([parent, officeWorker]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.hostId).toBe(ROLE_CHANGE_OFFICE_HOST_ID),
    );
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await screen.findByText("Couldn't change: it is on another computer now");
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(rig.office.changeRequests).toHaveLength(0);
  });

  it("stops after a stale mark and a list read finds the chat on Office PC", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      parent,
      {
        ...asWorkerOf(worker, "parent"),
        originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      },
    ]);
    const previousReads = rig.host.listRequests;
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
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(previousReads),
    );
    await screen.findByText("Couldn't change: it is on another computer now");
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "change"),
    ).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(rig.office.changeRequests).toHaveLength(0);
  });

  it("stops after the by-id read finds that the chat no longer has a role", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      parent,
      roleChangeChat("worker", { createdAt: 2, revision: 2 }),
    ]);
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
    await screen.findByText("Couldn't change: it was changed somewhere else");
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "change"),
    ).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("leaves only a new choice when the by-id read fails", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.failNextList();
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
    await screen.findByText("Couldn't change: it was changed somewhere else");
    expect(
      screen.getByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
    expect(
      rig.host.previewRequests.filter(({ kind }) => kind === "change"),
    ).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(rig.host.changeRequests).toHaveLength(1);
  });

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
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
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
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReads),
    );
    expect(querySentence("worker is a bot now")).toBeNull();
    act(() => rig.host.releaseList([parent, asBot(worker)]));
    await findSentence("worker is a bot now");
    expect(rig.host.asked).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("repeats the very same request while the end is not known, and never says it failed", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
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

    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    const [first] = rig.host.changeRequests;
    expect(rig.host.changeRequests).toEqual([first, first, first, first]);
    expect(rig.host.mostChangesAtOnce).toBe(1);
  });

  it("does not send a moved chat through Studio Mac after its list places it on Office PC", async () => {
    const officeParent = {
      ...parent,
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      revision: parent.revision + 1,
    };
    const officeWorker = {
      ...asWorkerOf(worker, "office-parent"),
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
    };
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await screen.findByRole("button", { name: "Change to… worker" });
    rig.host.setListChats([officeParent, officeWorker]);
    rig.office.setListChats([officeParent, officeWorker]);
    const previousReads = rig.host.listRequests;
    act(() => {
      invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
      invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_OFFICE_HOST_ID);
    });
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(previousReads),
    );
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.hostId).toBe(ROLE_CHANGE_OFFICE_HOST_ID),
    );
    await screen.findByRole("button", { name: "Change to… worker" });
    await waitFor(() =>
      expect(
        rig.office.previewRequests.filter(({ kind }) => kind === "supported"),
      ).toHaveLength(1),
    );
    rig.office.respondNext(previewChange(rig.epicId, ["worker"]));
    await screen.findByRole("button", { name: "Change to… worker" });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.office.asked).toHaveLength(1));
    expect(rig.host.asked).toHaveLength(0);
    await waitFor(() => expect(rig.office.changeRequests).toHaveLength(1));
    expect(changeRequest(rig.office.changeRequests[0]).place).toEqual({
      kind: "bot",
    });
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(rig.office.asked[0].chatIds).toEqual(["worker"]);
  });

  it("sends the very same request again when no answer came", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(screen.queryByText(/Couldn't change/)).toBeNull();
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(rig.host.changeRequests).toHaveLength(2);
    expect(rig.host.changeRequests[1]).toEqual(rig.host.changeRequests[0]);
  });

  it("says it could not change a chat whose request never went out", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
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
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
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

  it("retries the same unanswered request after its computer goes offline", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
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
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(rig.host.changeRequests[1]).toEqual(request);
  });

  it("keeps an unanswered request after Continue and reconnect", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.failNext("arrived");
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const request = rig.host.changeRequests[0];
    screen.getByRole("button", { name: "Continue" }).click();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests[1]).toEqual(request);
  });

  it("waits while the computer is older, then retries the same request", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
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
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("worker is a bot now");
    expect(rig.host.changeRequests[1]).toEqual(request);
  });

  it("does not send when a reconnect stops naming this change", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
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
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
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
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await screen.findByText("Couldn't change");
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Try again: worker" }),
    ).toBeNull();
  });

  it("rejects an answer that names another chat", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(changedAnswer(["second"], { statuses: undefined }));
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
    rig.host.respondNext(previewChange(rig.epicId, ["second"]));
    await openWorkers(1);
    await chooseFor("worker", OWN);
    await screen.findByText("Couldn't change");
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: "Try again: worker" }),
    ).not.toBeNull();
  });

  it("sign-out clears the retry pause timer after the window closes", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const readsBeforePress = rig.host.listRequests + rig.office.listRequests;
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: ["not-known"] }),
    );
    await waitFor(() =>
      expect(rig.host.listRequests + rig.office.listRequests).toBeGreaterThan(
        readsBeforePress,
      ),
    );
    cleanup();
    act(() => rig.queryClient.clear());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(vi.getTimerCount()).toBe(1);
    useAuthStore.setState({
      ...useAuthStore.getInitialState(),
      status: "signed-out",
      signedOutCause: "retired",
      contextMetadata: null,
    });
    expect(vi.getTimerCount()).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(
      useRoleChangeStore
        .getState()
        .changes.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "worker"))
        ?.kind,
    ).not.toBe("on-its-way");
  });

  it("sign-out aborts a held list read after a not-known answer", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    await openWorkers(1);
    await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const readsBeforeAnswer = rig.host.listRequests;
    rig.host.holdNextList();
    rig.host.respondNext(
      changedAnswer(["worker"], { statuses: ["not-known"] }),
    );
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(readsBeforeAnswer),
    );
    const timersBeforeSignOut = vi.getTimerCount();
    act(() =>
      useAuthStore.setState({
        ...useAuthStore.getInitialState(),
        status: "signed-out",
        signedOutCause: "retired",
        contextMetadata: null,
      }),
    );
    expect(vi.getTimerCount()).toBe(timersBeforeSignOut);
    cleanup();
    act(() => rig.queryClient.clear());
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(
      useRoleChangeStore
        .getState()
        .changes.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "worker"))
        ?.kind,
    ).not.toBe("on-its-way");
  });

  it("lets the row go without a heading when another computer already put it elsewhere", async () => {
    const destination = roleChangeChat("destination", {
      createdAt: 4,
      chatKind: "bot",
    });
    const rig = await openRoleChangeWindow([parent, worker, destination]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      parent,
      asWorkerOf(worker, "destination"),
      destination,
    ]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await waitFor(() =>
      expect(useRoleChangeStore.getState().changes.size).toBe(0),
    );
    expect(rig.chatRecord("worker")?.parentId).toBe("destination");
    expect(querySentence("worker is a bot now")).toBeNull();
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

  it("releases a late row after sixty seconds, also during a list read, without inventing a heading", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chooseFor("worker", OWN);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const previousReads = rig.host.listRequests;
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(previousReads),
    );
    await act(() => vi.advanceTimersByTimeAsync(54_000));
    rig.host.holdNextList();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.queryByText("This chat is being changed")).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.queryByText("This chat is being changed")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Change to… worker" }),
    ).not.toBeNull();
    expect(querySentence("worker is a bot now")).toBeNull();
  });

  it("keeps a row waiting past thirty seconds until the list shows its requested place", async () => {
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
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
  });
});
