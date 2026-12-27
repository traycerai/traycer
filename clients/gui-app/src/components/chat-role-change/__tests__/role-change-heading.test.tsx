import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  asWorkerOf,
  changedAnswer,
  findSentence,
  openRoleChangeWindow,
  previewChange,
  querySentence,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { ChatChangeRowEnd } from "@/components/chat-role-change/chat-change-row-end";
import type { ChatPicking } from "@/components/chat-role-change/use-chat-picking";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  roleChangeKey,
  subscribeDoneChange,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";

function startWorkerChange(
  rig: RoleChangeRig,
  chatId: string,
  botChatId: string,
): Promise<void> {
  return rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: [{ id: chatId, kind: "agent" }],
    place: { kind: "agent", botChatId },
  });
}

function startBotChange(
  rig: RoleChangeRig,
  chatId: string,
  botChatId: string,
): Promise<void> {
  return rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: [{ id: chatId, kind: "bot" }],
    place: { kind: "agent", botChatId },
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
    const target = roleChangeChat("target", { createdAt: 2, chatKind: "bot" });
    const older = roleChangeChat("older", { createdAt: 3, chatKind: "bot" });
    const olderChild = roleChangeChat("older-child", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "older",
      parentKind: "chat",
    });
    const newer = roleChangeChat("newer", { createdAt: 5, chatKind: "bot" });
    const rig = await openRoleChangeWindow([
      parent,
      target,
      older,
      olderChild,
      newer,
    ]);
    const olderStarted = startBotChange(rig, "older", "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewChange(rig.epicId, ["older"], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("button", { name: "Make worker" });

    const newerStarted = startBotChange(rig, "newer", "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(previewChange(rig.epicId, ["newer"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([
      parent,
      target,
      asWorkerOf(newer, "target"),
      older,
      olderChild,
    ]);
    rig.host.respondNext(changedAnswer(["newer"], { statuses: undefined }));
    await newerStarted;
    await findSentence("newer works for target now");

    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.setListChats([
      parent,
      target,
      asWorkerOf(older, "target"),
      asWorkerOf(olderChild, "target"),
      asWorkerOf(newer, "target"),
    ]);
    rig.host.respondNext(changedAnswer(["older"], { statuses: undefined }));
    await olderStarted;
    await findSentence("newer works for target now");
    expect(querySentence("older works for target now")).toBeNull();
  });

  it("says nothing of a change that ends after Continue outside the lesson", async () => {
    const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
    const target = roleChangeChat("target", { createdAt: 2, chatKind: "bot" });
    const worker = roleChangeChat("worker", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, target, worker]);
    const started = startWorkerChange(rig, "worker", "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    rig.host.setListChats([parent, target, asWorkerOf(worker, "target")]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await started;

    expect(doneHeading(rig)).toMatchObject({ chatId: "worker" });
    expect(querySentence("worker works for target now")).toBeNull();
  });

  it("does not notify listeners when the changed chat is somewhere else", async () => {
    const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
    const other = roleChangeChat("other", { createdAt: 2, chatKind: "bot" });
    const target = roleChangeChat("target", { createdAt: 3, chatKind: "bot" });
    const worker = roleChangeChat("worker", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, other, target, worker]);
    let calls = 0;
    const unsubscribe = subscribeDoneChange(rig.epicId, () => {
      calls += 1;
    });
    const started = startWorkerChange(rig, "worker", "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, other, target, asWorkerOf(worker, "other")]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: ["changed"] }));
    await started;
    unsubscribe();

    expect(rig.chatRecord("worker")?.parentId).toBe("other");
    expect(calls).toBe(0);
  });

  it("compares the second request with the chat's standing then", async () => {
    const parent = roleChangeChat("parent", { createdAt: 1, chatKind: "bot" });
    const other = roleChangeChat("other", { createdAt: 2, chatKind: "bot" });
    const target = roleChangeChat("target", { createdAt: 3, chatKind: "bot" });
    const worker = roleChangeChat("worker", {
      createdAt: 4,
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([parent, other, target, worker]);
    const picking: ChatPicking = {
      offered: new Map(),
      pickable: new Set(),
      picked: [],
      areLatest: false,
      change: () => undefined,
      pickNoOthers: () => undefined,
    };
    render(<ChatChangeRowEnd chatId="worker" picking={picking} />, {
      wrapper: rig.wrapper,
    });
    const started = startWorkerChange(rig, "worker", "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    const previousListReads = rig.host.listRequests;
    rig.host.setListChats([parent, other, target, asWorkerOf(worker, "other")]);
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
    rig.host.respondNext(previewChange(rig.epicId, ["worker"], undefined));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.setListChats([parent, other, target, asWorkerOf(worker, "other")]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: ["changed"] }));

    expect(await screen.findByText("Changing")).not.toBeNull();
    expect(querySentence("worker works for target now")).toBeNull();

    rig.host.setListChats([
      parent,
      other,
      target,
      asWorkerOf(asWorkerOf(worker, "other"), "target"),
    ]);
    const listReadsBeforeTarget = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listReadsBeforeTarget),
    );
    await waitFor(() =>
      expect(rig.chatRecord("worker")?.parentId).toBe("target"),
    );
    await findSentence("worker works for target now");
    await started;
  });
});
