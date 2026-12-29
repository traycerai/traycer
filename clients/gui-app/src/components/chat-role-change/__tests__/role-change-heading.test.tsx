import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  findSentence,
  makeRoleChangeRig,
  openRoleChangeWindow,
  previewChange,
  querySentence,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { ChatChangeRowEnd } from "@/components/chat-role-change/chat-change-row-end";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  roleChangeKey,
  subscribeDoneChange,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";

function startWorkerChange(rig: RoleChangeRig, chatId: string): Promise<void> {
  return rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: [{ id: chatId, kind: "agent" }],
    place: { kind: "bot" },
  });
}

function doneHeading(rig: RoleChangeRig) {
  return (
    useRoleChangeStore
      .getState()
      .headings.get(roleChangeKey(ROLE_CHANGE_VIEWER, rig.epicId))?.done ?? null
  );
}

describe("the role-change heading", () => {
  it("keeps the newer sentence when the older change ends later", async () => {
    const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
    const officeParent = roleChangeChat("office-parent", {
      createdAt: 3,
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      revision: 1,
    });
    const older = roleChangeChat("older", {
      createdAt: 5,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const newer = roleChangeChat("newer", {
      createdAt: 6,
      chatKind: "agent",
      parentChatId: "office-parent",
      parentKind: "chat",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      revision: 1,
    });
    const current = [parent, officeParent, older, newer];
    const rig = await openRoleChangeWindow(current);
    rig.host.setListChats(current);
    rig.office.setListChats(current);
    act(() => {
      invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID);
      invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_OFFICE_HOST_ID);
    });
    await waitFor(() =>
      expect(rig.chatRecord("newer")?.hostId).toBe(ROLE_CHANGE_OFFICE_HOST_ID),
    );

    const olderStarted = startWorkerChange(rig, "older");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["older"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    const newerStarted = rig.officeStartChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_OFFICE_HOST_ID,
      chats: [{ id: "newer", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.office.asked).toHaveLength(1));
    rig.office.respondNext(previewChange(rig.epicId, ["newer"]));
    await waitFor(() => expect(rig.office.changeRequests).toHaveLength(1));

    const newerMoved = asBot(newer);
    const afterNewer = [parent, officeParent, older, newerMoved];
    rig.host.setListChats(afterNewer);
    rig.office.setListChats(afterNewer);
    rig.office.respondNext(changedAnswer(["newer"], { statuses: undefined }));
    await newerStarted;
    await findSentence("newer is a bot now");

    const afterOlder = [parent, officeParent, asBot(older), newerMoved];
    rig.host.setListChats(afterOlder);
    rig.office.setListChats(afterOlder);
    rig.host.respondNext(changedAnswer(["older"], { statuses: undefined }));
    await olderStarted;
    await findSentence("newer is a bot now");
    expect(querySentence("older is a bot now")).toBeNull();
  });

  it("says nothing of a change that ends after Continue outside the lesson", async () => {
    const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
    const worker = roleChangeChat("worker", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, worker]);
    const started = startWorkerChange(rig, "worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await started;

    expect(doneHeading(rig)).toMatchObject({ chatId: "worker" });
    expect(querySentence("worker is a bot now")).toBeNull();
  });

  it("does not notify listeners when the changed chat is somewhere else", async () => {
    const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
    const other = roleChangeChat("other", { createdAt: 2, chatKind: "bot" });
    const worker = roleChangeChat("worker", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, other, worker]);
    let calls = 0;
    const unsubscribe = subscribeDoneChange(rig.epicId, () => {
      calls += 1;
    });
    const started = startWorkerChange(rig, "worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, other, asWorkerOf(worker, "other")]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: ["changed"] }));
    await started;
    unsubscribe();

    expect(rig.chatRecord("worker")?.parentId).toBe("other");
    expect(calls).toBe(0);
  });

  it("compares the second request with the chat's standing then", async () => {
    const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
    const other = roleChangeChat("other", { createdAt: 2, chatKind: "bot" });
    const worker = roleChangeChat("worker", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, other, worker]);
    render(<ChatChangeRowEnd chatId="worker" phone={null} onSay={null} />, {
      wrapper: rig.wrapper,
    });
    const started = startWorkerChange(rig, "worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    const previousListReads = rig.host.listRequests;
    rig.host.setListChats([parent, other, asWorkerOf(worker, "other")]);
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
    const listReadsAfterRefusal = rig.host.listRequests;
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(previousListReads),
    );
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReadsAfterRefusal),
    );
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.parentId).toBe("other"),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.setListChats([parent, other, asWorkerOf(worker, "other")]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: ["changed"] }));

    expect(await screen.findByText("Changing")).not.toBeNull();
    expect(querySentence("worker is a bot now")).toBeNull();

    rig.host.setListChats([parent, other, asBot(asWorkerOf(worker, "other"))]);
    const listReadsBeforeBot = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReadsBeforeBot),
    );
    await waitFor(() => expect(rig.chatRecord("worker")?.chatKind).toBe("bot"));
    await findSentence("worker is a bot now");
    await started;
  });

  it("names the bot of a chat that became a thread", async () => {
    const target = roleChangeChat("target", {
      createdAt: 1,
      chatKind: "bot",
      title: "A destination bot with a long name",
    });
    const worker = roleChangeChat("worker", {
      createdAt: 2,
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
    });
    const rig = await makeRoleChangeRig([target, worker]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
      undo: false,
    });
    await rig.render();
    const started = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "thread", botChatId: "target", parentChatId: "target" },
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      target,
      roleChangeChat("worker", {
        createdAt: 2,
        chatKind: "thread",
        parentChatId: "target",
        parentKind: "chat",
        threadOf: "target",
        revision: worker.revision + 1,
      }),
    ]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await started;
    const sentence = await screen.findByText(
      (_content, element) =>
        element?.tagName === "P" &&
        element.textContent.startsWith("worker is a thread of"),
    );
    expect(sentence.textContent).toContain(
      "A destination bot with a long name",
    );
    expect(
      rig.host.changeRequests.map((request) =>
        request.kind === "change" ? request.place : null,
      ),
    ).toEqual([
      {
        kind: "thread",
        botChatId: "target",
        parentChatId: "target",
      },
    ]);
  });
});
