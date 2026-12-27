import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";
import {
  asBot,
  asWorkerOf,
  findSentence,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openWorkers,
  roleChangeChat,
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_VIEWER,
} from "./role-change-rig";
import {
  changedIds,
  openWorkersUnder,
  pickAndChoose,
  pickRows,
  previewIds,
  previewIdsOnOffice,
  previewSeveral,
  resultSeveral,
  rowIsPressed,
  stoppedPreview,
  waitForSpokenCount,
} from "./several-chats-support";

const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });

describe("several chat changes while other work is happening", () => {
  it("waits for both computers and stops every change when one says too many", async () => {
    const studioSource = roleChangeChat("studio-source", {
      chatKind: "bot",
      createdAt: 1,
    });
    const studioWorker = roleChangeChat("studio-worker", {
      chatKind: "agent",
      parentChatId: "studio-source",
      parentKind: "chat",
      createdAt: 2,
    });
    const officeSource = roleChangeChat("office-source", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("office-worker", {
      chatKind: "agent",
      parentChatId: "office-source",
      parentKind: "chat",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 4,
    });
    const rig = await makeRoleChangeRig([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.host.setListChats([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.office.setListChats([officeSource, officeWorker]);
    await rig.render();
    openWorkersUnder("studio-source");
    openWorkersUnder("office-source");
    await pickAndChoose(
      ["studio-worker", "office-worker"],
      "Bots of their own",
    );

    await waitFor(() => {
      expect(rig.host.asked).toHaveLength(1);
      expect(rig.office.asked).toHaveLength(1);
    });
    expect(previewIds(rig)).toEqual([["studio-worker"]]);
    expect(previewIdsOnOffice(rig)).toEqual([["office-worker"]]);
    rig.host.respondNext(previewSeveral(rig.epicId, ["studio-worker"], [], []));
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(rig.office.changeRequests).toHaveLength(0);
    rig.office.respondNext(
      stoppedPreview(rig.epicId, ["office-worker"], "too-many"),
    );

    await screen.findAllByText("Too many at once. Pick fewer.");
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(rig.office.changeRequests).toHaveLength(0);
    expect(rowIsPressed("studio-worker")).toBe(true);
    expect(rowIsPressed("office-worker")).toBe(true);
  });

  it("does not ask an offline computer and changes the available computer's chat", async () => {
    const studioSource = roleChangeChat("studio-source", {
      chatKind: "bot",
      createdAt: 1,
    });
    const studioWorker = roleChangeChat("studio-worker", {
      chatKind: "agent",
      parentChatId: "studio-source",
      parentKind: "chat",
      createdAt: 2,
    });
    const officeSource = roleChangeChat("office-source", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("office-worker", {
      chatKind: "agent",
      parentChatId: "office-source",
      parentKind: "chat",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 4,
    });
    const rig = await makeRoleChangeRig([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.office.setListChats([officeSource, officeWorker]);
    await rig.render();
    openWorkersUnder("studio-source");
    openWorkersUnder("office-source");
    rig.office.turnOff();
    await pickAndChoose(
      ["studio-worker", "office-worker"],
      "Bots of their own",
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(rig.office.asked).toEqual([]);
    rig.host.respondNext(previewSeveral(rig.epicId, ["studio-worker"], [], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(rig.office.changeRequests).toEqual([]);
    rig.host.setListChats([
      studioSource,
      asBot(studioWorker),
      officeSource,
      officeWorker,
    ]);
    rig.host.respondNext(resultSeveral(["studio-worker"], []));
    await findSentence("studio-worker is a bot now");
    await screen.findByText("Couldn't change: Office PC is offline");
    expect(changedIds(rig)).toEqual([["studio-worker"]]);
    expect(rowIsPressed("office-worker")).toBe(true);
    expect(rowIsPressed("studio-worker")).toBe(false);
  });

  it("keeps chats picked during a change, including one already there", async () => {
    const target = roleChangeChat("X", { chatKind: "bot", createdAt: 1 });
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 2 });
    const moving = roleChangeChat("moving", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 3,
    });
    const already = roleChangeChat("already", {
      chatKind: "agent",
      parentChatId: "X",
      parentKind: "chat",
      createdAt: 4,
    });
    const other = roleChangeChat("other", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 5,
    });
    const rig = await openRoleChangeWindow([
      target,
      source,
      moving,
      already,
      other,
    ]);
    openWorkersUnder("source");
    await pickAndChoose(["moving"], "X");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewSeveral(rig.epicId, ["moving"], [], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    pickRows(["already", "other"], true);
    rig.host.setListChats([
      target,
      source,
      asWorkerOf(moving, "X"),
      already,
      other,
    ]);
    rig.host.respondNext(resultSeveral(["moving"], []));
    await waitFor(() => {
      expect(rig.chatRecord("moving")?.parentId).toBe("X");
      expect(screen.queryByText("Changing")).toBeNull();
    });
    expect(previewIds(rig)).toEqual([["moving"]]);
    expect(changedIds(rig)).toEqual([["moving"]]);
    expect(
      screen.getAllByRole("status").map((status) => status.textContent),
    ).toContain("2 selected");
    expect(rowIsPressed("already")).toBe(true);
    expect(rowIsPressed("other")).toBe(true);
  });

  it("ignores a second press while the first press on those chats is going", async () => {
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
    const rig = await openRoleChangeWindow([parent, first, second]);
    await openWorkers(2);
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second"], [], []),
    );
    await pickAndChoose(["first", "second"], "Bots of their own");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.failNext("arrived");
    const firstChangeRequests = changedIds(rig);
    const firstPreviews = previewIds(rig);

    await rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "first", kind: "agent" }],
      place: { kind: "bot" },
    });
    expect(previewIds(rig)).toEqual(firstPreviews);
    expect(changedIds(rig)).toEqual(firstChangeRequests);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.setListChats([parent, asBot(first), asBot(second)]);
    rig.host.respondNext(resultSeveral(["first", "second"], []));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitForSpokenCount("2 chats changed", 1);
    vi.useRealTimers();
  });

  it("counts known changes while an unknown chat waits, then counts it", async () => {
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
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openRoleChangeWindow([parent, first, second, third]);
    await openWorkers(3);
    await pickAndChoose(["first", "second", "third"], "Bots of their own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, asBot(first), asBot(second), third]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.respondNext({
      stopped: null,
      results: [
        { chatId: "first", status: "changed" },
        { chatId: "second", status: "changed" },
        { chatId: "third", status: "not-known" },
      ],
      undo: null,
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitForSpokenCount("2 chats changed", 1);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await screen.findByText("This chat is being changed");
    expect(
      screen.queryByRole("button", { name: "Change to… third" }),
    ).toBeNull();
    rig.host.setListChats([parent, asBot(first), asBot(second), asBot(third)]);
    rig.host.respondNext(resultSeveral(["first", "second", "third"], []));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitForSpokenCount("3 chats changed", 1);
    vi.useRealTimers();
  });

  it("rechecks all changed-since-asked chats and retries only the two still workers", async () => {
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
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openRoleChangeWindow([parent, first, second, third]);
    await openWorkers(3);
    await pickAndChoose(["first", "second", "third"], "Bots of their own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, first, second]);
    rig.host.respondNext({
      stopped: null,
      results: [
        {
          chatId: "first",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
        {
          chatId: "second",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
        {
          chatId: "third",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
      ],
      undo: null,
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    expect(previewIds(rig)).toEqual([
      ["first", "second", "third"],
      ["first", "second"],
    ]);
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(changedIds(rig)).toEqual([
      ["first", "second", "third"],
      ["first", "second"],
    ]);
    rig.host.setListChats([parent, asBot(first), asBot(second), third]);
    rig.host.respondNext(resultSeveral(["first", "second"], []));
    await waitForSpokenCount("2 chats changed", 1);
    await screen.findByText("Couldn't change: it was changed somewhere else");
  });

  it("settles one changed-since-asked refusal beside two changed chats", async () => {
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 1 });
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 2,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 3,
    });
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 4,
    });
    const other = roleChangeChat("other", { chatKind: "bot", createdAt: 5 });
    const rig = await openRoleChangeWindow([
      source,
      first,
      second,
      third,
      other,
    ]);
    openWorkersUnder("source");
    await pickAndChoose(["first", "second", "third"], "Bots of their own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      source,
      other,
      asWorkerOf(first, "other"),
      asBot(second),
      asBot(third),
    ]);
    rig.host.respondNext({
      stopped: null,
      results: [
        {
          chatId: "first",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
        { chatId: "second", status: "changed" },
        { chatId: "third", status: "changed" },
      ],
      undo: null,
    });
    await waitForSpokenCount("2 chats changed", 1);
    openWorkersUnder("other");
    await screen.findByText("Couldn't change: it was changed somewhere else");
    expect(rowIsPressed("first")).toBe(true);
    expect(previewIds(rig)).toEqual([["first", "second", "third"]]);
    expect(changedIds(rig)).toEqual([["first", "second", "third"]]);
  });

  it("does not show a busy refusal beside an unknown result until the request settles", async () => {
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
    const third = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openRoleChangeWindow([parent, first, second, third]);
    await openWorkers(3);
    await pickAndChoose(["first", "second", "third"], "Bots of their own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const firstRequest = rig.host.changeRequests[0];
    rig.host.setListChats([parent, first, second, asBot(third)]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rig.host.respondNext({
      stopped: null,
      results: [
        { chatId: "first", status: "refused", reason: "busy", connections: [] },
        { chatId: "second", status: "not-known" },
        { chatId: "third", status: "changed" },
      ],
      undo: null,
    });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await waitFor(() =>
      expect(screen.getAllByText("This chat is being changed")).toHaveLength(2),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests).toEqual([firstRequest, firstRequest]);
    expect(screen.queryByText("Couldn't change: it is busy")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again: first" }),
    ).toBeNull();

    rig.host.setListChats([parent, asBot(first), second, asBot(third)]);
    rig.host.respondNext({
      stopped: null,
      results: [
        { chatId: "first", status: "changed" },
        { chatId: "second", status: "not-known" },
        { chatId: "third", status: "changed" },
      ],
      undo: null,
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitForSpokenCount("2 chats changed", 1);
    expect(screen.queryByText("Couldn't change: it is busy")).toBeNull();

    rig.host.respondNext({
      stopped: null,
      results: [
        { chatId: "first", status: "changed" },
        {
          chatId: "second",
          status: "refused",
          reason: "busy",
          connections: [],
        },
        { chatId: "third", status: "changed" },
      ],
      undo: null,
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await screen.findByText("Couldn't change: it is busy");
    screen.getByRole("button", { name: "Try again: second" });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(3));
    expect(rig.host.changeRequests).toEqual([
      firstRequest,
      firstRequest,
      firstRequest,
    ]);
    vi.useRealTimers();
  });

  it("shows another computer's busy reason while the first computer is unknown", async () => {
    const studioSource = roleChangeChat("studio-source", {
      chatKind: "bot",
      createdAt: 1,
    });
    const studioWorker = roleChangeChat("studio-worker", {
      chatKind: "agent",
      parentChatId: "studio-source",
      parentKind: "chat",
      createdAt: 2,
    });
    const officeSource = roleChangeChat("office-source", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("office-worker", {
      chatKind: "agent",
      parentChatId: "office-source",
      parentKind: "chat",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 4,
    });
    const rig = await makeRoleChangeRig([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.office.setListChats([officeSource, officeWorker]);
    await rig.render();
    openWorkersUnder("studio-source");
    openWorkersUnder("office-source");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await pickAndChoose(
      ["studio-worker", "office-worker"],
      "Bots of their own",
    );
    await waitFor(() => {
      expect(rig.host.asked).toHaveLength(1);
      expect(rig.office.asked).toHaveLength(1);
    });
    rig.host.respondNext(previewSeveral(rig.epicId, ["studio-worker"], [], []));
    rig.office.respondNext(
      previewSeveral(rig.epicId, ["office-worker"], [], []),
    );
    await waitFor(() => {
      expect(rig.host.changeRequests).toHaveLength(1);
      expect(rig.office.changeRequests).toHaveLength(1);
    });
    rig.host.respondNext({
      stopped: null,
      results: [{ chatId: "studio-worker", status: "not-known" }],
      undo: null,
    });
    rig.office.respondNext(
      resultSeveral(
        ["office-worker"],
        [{ chatId: "office-worker", reason: "busy" }],
      ),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await screen.findByText("Couldn't change: it is busy");
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() =>
      expect(screen.getAllByText("This chat is being changed")).toHaveLength(1),
    );
    screen.getByRole("button", { name: "Try again: office-worker" });
    expect(rig.office.changeRequests).toHaveLength(1);
    await waitFor(() =>
      expect(rig.host.changeRequests.length).toBeGreaterThan(1),
    );
    expect(rig.host.changeRequests.slice(-1)[0]).toEqual(
      rig.host.changeRequests[0],
    );
    vi.useRealTimers();
  });

  it("retries the second computer's unchanged request after its connection returns", async () => {
    const studioSource = roleChangeChat("studio-source", {
      chatKind: "bot",
      createdAt: 1,
    });
    const studioWorker = roleChangeChat("studio-worker", {
      chatKind: "agent",
      parentChatId: "studio-source",
      parentKind: "chat",
      createdAt: 2,
    });
    const officeSource = roleChangeChat("office-source", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("office-worker", {
      chatKind: "agent",
      parentChatId: "office-source",
      parentKind: "chat",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 4,
    });
    const rig = await makeRoleChangeRig([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.host.setListChats([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.office.setListChats([officeSource, officeWorker]);
    await rig.render();
    openWorkersUnder("studio-source");
    openWorkersUnder("office-source");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await pickAndChoose(
      ["studio-worker", "office-worker"],
      "Bots of their own",
    );
    await waitFor(() => {
      expect(rig.host.asked).toHaveLength(1);
      expect(rig.office.asked).toHaveLength(1);
    });
    rig.host.respondNext(previewSeveral(rig.epicId, ["studio-worker"], [], []));
    rig.office.respondNext(
      previewSeveral(rig.epicId, ["office-worker"], [], []),
    );
    await waitFor(() => {
      expect(rig.host.changeRequests).toHaveLength(1);
      expect(rig.office.changeRequests).toHaveLength(1);
    });
    rig.office.failNext("arrived");
    const request = rig.office.changeRequests[0];
    rig.host.setListChats([
      studioSource,
      asBot(studioWorker),
      officeSource,
      asBot(officeWorker),
    ]);
    rig.host.respondNext(resultSeveral(["studio-worker"], []));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await findSentence("studio-worker is a bot now");
    screen.getByRole("button", { name: "Continue" }).click();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    rig.reconnect(ROLE_CHANGE_OFFICE_HOST_ID);
    rig.office.setListChats([officeSource, asBot(officeWorker)]);
    rig.office.respondNext(resultSeveral(["office-worker"], []));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.office.changeRequests).toHaveLength(2));
    expect(rig.office.changeRequests[1]).toEqual(request);
    expect(rig.host.changeRequests).toHaveLength(1);
    const changes = useRoleChangeStore.getState().changes;
    expect(
      changes.has(
        roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "studio-worker"),
      ),
    ).toBe(false);
    expect(
      changes.has(
        roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId, "office-worker"),
      ),
    ).toBe(false);
    const heading = useRoleChangeStore
      .getState()
      .headings.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId));
    expect(heading?.done).toMatchObject({
      chatId: "studio-worker",
      others: ["office-worker"],
    });
    vi.useRealTimers();
  });

  it("grows the heading from the first computer's sentence after the other request is answered", async () => {
    const studioSource = roleChangeChat("studio-source", {
      chatKind: "bot",
      createdAt: 1,
    });
    const studioWorker = roleChangeChat("studio-worker", {
      chatKind: "agent",
      parentChatId: "studio-source",
      parentKind: "chat",
      createdAt: 2,
    });
    const officeSource = roleChangeChat("office-source", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("office-worker", {
      chatKind: "agent",
      parentChatId: "office-source",
      parentKind: "chat",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 4,
    });
    const rig = await makeRoleChangeRig([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.host.setListChats([
      studioSource,
      studioWorker,
      officeSource,
      officeWorker,
    ]);
    rig.office.setListChats([officeSource, officeWorker]);
    await rig.render();
    openWorkersUnder("studio-source");
    openWorkersUnder("office-source");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await pickAndChoose(
      ["studio-worker", "office-worker"],
      "Bots of their own",
    );
    await waitFor(() => {
      expect(rig.host.asked).toHaveLength(1);
      expect(rig.office.asked).toHaveLength(1);
    });
    rig.host.respondNext(previewSeveral(rig.epicId, ["studio-worker"], [], []));
    rig.office.respondNext(
      previewSeveral(rig.epicId, ["office-worker"], [], []),
    );
    await waitFor(() => {
      expect(rig.host.changeRequests).toHaveLength(1);
      expect(rig.office.changeRequests).toHaveLength(1);
    });
    const request = rig.office.changeRequests[0];
    rig.office.failNext("arrived");
    rig.host.setListChats([
      studioSource,
      asBot(studioWorker),
      officeSource,
      asBot(officeWorker),
    ]);
    rig.host.respondNext(resultSeveral(["studio-worker"], []));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await findSentence("studio-worker is a bot now");

    rig.office.setListChats([officeSource, asBot(officeWorker)]);
    rig.office.respondNext(resultSeveral(["office-worker"], []));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.office.changeRequests).toHaveLength(2));
    expect(rig.office.changeRequests[1]).toEqual(request);
    await waitForSpokenCount("2 chats changed", 1);
    vi.useRealTimers();
  });

  it("stops when a computer takes one chat and changes one after the selection is narrowed", async () => {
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
    const rig = await openRoleChangeWindow([parent, first, second]);
    await openWorkers(2);
    await pickAndChoose(["first", "second"], "Bots of their own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    const preview = previewSeveral(rig.epicId, ["first", "second"], [], []);
    if (preview.kind !== "change") throw new Error("expected a change preview");
    rig.host.respondNext({ ...preview, maxChats: 1 });
    await screen.findAllByText("Too many at once. Pick fewer.");
    expect(rig.host.changeRequests).toEqual([]);
    expect(rowIsPressed("first")).toBe(true);
    expect(rowIsPressed("second")).toBe(true);

    fireEvent.keyDown(
      screen.getByRole("dialog", { name: "What changed in this task" }),
      { key: "Escape" },
    );
    await waitFor(() => expect(rowIsPressed("first")).toBe(false));
    await pickAndChoose(["first"], "A bot of its own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(previewSeveral(rig.epicId, ["first"], [], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, asBot(first), second]);
    rig.host.respondNext(resultSeveral(["first"], []));
    await findSentence("first is a bot now");
  });

  it("does not preview a 201-chat selection made with Shift", async () => {
    const workers = Array.from({ length: 201 }, (_, index) =>
      roleChangeChat(`worker-${String(index)}`, {
        chatKind: "agent",
        parentChatId: "parent",
        parentKind: "chat",
        createdAt: index + 2,
      }),
    );
    const rig = await openRoleChangeWindow([parent, ...workers]);
    await openWorkers(201);
    pickRows(["worker-0"], false);
    const lastRow = screen
      .getAllByRole("button", { name: "worker-200" })
      .slice(-1)[0];
    fireEvent.click(lastRow, { shiftKey: true });
    await waitFor(() =>
      expect(
        screen.getAllByRole("status").map((status) => status.textContent),
      ).toContain("201 selected"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Change to…" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Bots of their own" }),
    );
    await screen.findAllByText("Too many at once. Pick fewer.");
    expect(rig.host.asked).toEqual([]);
    expect(rig.host.changeRequests).toEqual([]);
  });

  it("sends no retry after the person signs out during a multi-chat press", async () => {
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
    const rig = await openRoleChangeWindow([parent, first, second]);
    await openWorkers(2);
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second"], [], []),
    );
    rig.host.failNext("arrived");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await pickAndChoose(["first", "second"], "Bots of their own");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const request = rig.host.changeRequests[0];
    useAuthStore.setState({
      ...useAuthStore.getInitialState(),
      status: "signed-out",
      signedOutCause: "retired",
      contextMetadata: null,
    });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(rig.host.changeRequests).toEqual([request]);
    expect(rig.host.asked).toHaveLength(1);
    vi.useRealTimers();
  });
});
