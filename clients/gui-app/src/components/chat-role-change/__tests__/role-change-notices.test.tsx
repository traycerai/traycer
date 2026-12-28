import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Toaster, toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  releaseOpenEpicSession,
} from "@/lib/registries/epic-session-registry";
import {
  ASK_METHOD,
  readSupportedChanges,
  type SupportedChanges,
} from "@/lib/chat-role-change/supported-changes";
import { refuseWhileOff } from "@/lib/chat-role-change/change-chat-role";
import { holdRoleChangeWindow } from "@/lib/chat-role-change/role-change-windows";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { RoleChangeNotices } from "../role-change-notices";
import {
  asBot,
  asThreadUnder,
  changedAnswer,
  makeRoleChangeRig,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    globalThis.__roleChangeBinding?.hostClients.get(hostId) ?? null,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: (entry: { readonly hostId: string } | null) =>
    entry === null
      ? null
      : (globalThis.__roleChangeAvailability?.get(entry.hostId) ?? null),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => ({
    ...mockLocalHostEntry,
    hostId,
  }),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => globalThis.__roleChangeBinding?.binding ?? null,
}));
vi.mock("@/hooks/epic/use-epic-close-migration-lesson-mutation", () => ({
  useEpicCloseMigrationLessonMutation: () => ({
    mutate: (input: {
      readonly onSettled: ((saved: boolean) => void) | undefined;
    }) => {
      if (globalThis.__roleChangeNoticeSaveMode === "hold") {
        globalThis.__roleChangeNoticeSaveAnswer = input.onSettled ?? null;
        return;
      }
      input.onSettled?.(globalThis.__roleChangeNoticeSaveMode === "saved");
    },
  }),
}));

declare global {
  var __roleChangeNoticeSaveMode: "saved" | "failed" | "hold";
  var __roleChangeNoticeSaveAnswer: ((saved: boolean) => void) | null;
}

globalThis.__roleChangeNoticeSaveMode = "saved";
globalThis.__roleChangeNoticeSaveAnswer = null;

const parent = roleChangeChat("notice-parent", {
  createdAt: 2,
  chatKind: "bot",
});
const secondBot = roleChangeChat("notice-bot-three", {
  createdAt: 4,
  chatKind: "bot",
});
const workerChat = roleChangeChat("notice-worker-two", {
  chatKind: "agent",
  parentChatId: secondBot.chatId,
  parentKind: "chat",
});
const secondWorker = roleChangeChat("notice-worker-three", {
  createdAt: 5,
  chatKind: "agent",
  parentChatId: secondBot.chatId,
  parentKind: "chat",
});
const worker = roleChangeChat("notice-worker", {
  createdAt: 3,
  chatKind: "agent",
  parentChatId: parent.chatId,
  parentKind: "chat",
});
const workerTask = [workerChat, secondWorker, parent, secondBot] as const;
const above = roleChangeChat("notice-above", {
  createdAt: 6,
  chatKind: "thread",
  parentChatId: secondBot.chatId,
  parentKind: "chat",
  threadOf: secondBot.chatId,
});
const lower = roleChangeChat("notice-lower", {
  createdAt: 7,
  chatKind: "agent",
  parentChatId: above.chatId,
  parentKind: "chat",
});

function asBotList(
  chat: ChatRecordSummaryV116,
): ReadonlyArray<ChatRecordSummaryV116> {
  return [
    asBot(chat),
    chat.chatId === workerChat.chatId ? secondWorker : workerChat,
    parent,
    secondBot,
  ];
}

/** What the computer can change, as if it had said so already. */
function nameChanges(
  rig: RoleChangeRig,
  changes: SupportedChanges["changes"],
): void {
  const supported: SupportedChanges = {
    kind: "supported",
    changes,
    undo: false,
  };
  rig.host.setSupported(rig.epicId, supported);
  rig.queryClient.setQueryData(
    [
      ...queryKeys.hostMethod<HostRpcRegistry, typeof ASK_METHOD>(
        ROLE_CHANGE_HOST_ID,
        ASK_METHOD,
        { kind: "supported", epicId: rig.epicId },
      ),
      ROLE_CHANGE_VIEWER,
    ],
    supported,
  );
  expect(
    readSupportedChanges(
      rig.queryClient,
      ROLE_CHANGE_VIEWER,
      rig.epicId,
      ROLE_CHANGE_HOST_ID,
    ),
  ).toEqual(supported);
}

async function openNotices(chats: ReadonlyArray<ChatRecordSummaryV116>) {
  const rig = await makeRoleChangeRig(chats);
  nameChanges(rig, [{ from: "agent", to: "bot" }]);
  await rig.render();
  render(
    <EpicSessionContext.Provider value={null}>
      <EpicSessionHostClientContext.Provider value={null}>
        <Toaster />
        <RoleChangeNotices />
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>,
    { wrapper: rig.wrapper },
  );
  await waitFor(() => expect(rig.host.listeners).toBeGreaterThan(0));
  return rig;
}

function startAsBot(
  rig: RoleChangeRig,
  chat: ChatRecordSummaryV116,
): Promise<void> {
  return rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: [{ id: chat.chatId, kind: "agent" }],
    place: { kind: "bot" },
  });
}

function applyTaskList(
  rig: RoleChangeRig,
  chats: ReadonlyArray<ChatRecordSummaryV116>,
): void {
  const handle = getOpenEpicRegistry().peek(rig.epicId);
  if (handle === null) throw new Error("expected a live task session");
  act(() => handle.store.getState().applyChatRecords(chats, null));
}

async function startAndWaitForChange(
  rig: RoleChangeRig,
  chat: ChatRecordSummaryV116,
): Promise<{ readonly changing: Promise<void> }> {
  const expectedCount = changeRequestCount(rig, chat.chatId) + 1;
  rig.host.respondNext(previewChange(rig.epicId, [chat.chatId]));
  const changing = startAsBot(rig, chat);
  await waitFor(() =>
    expect(changeRequestCount(rig, chat.chatId)).toBe(expectedCount),
  );
  return { changing };
}

async function closeMigrationWindow(): Promise<void> {
  fireEvent.keyDown(
    screen.getByRole("dialog", { name: "What changed in this task" }),
    { key: "Escape" },
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "What changed in this task" }),
    ).toBeNull(),
  );
}

function noticeText(): string {
  const toast = document.querySelector<HTMLElement>("[data-sonner-toast]");
  if (toast === null) throw new Error("expected a role change notice");
  return toast.textContent;
}

function noticeIsDismissed(): boolean {
  const toast = document.querySelector("[data-sonner-toast]");
  return toast === null || toast.getAttribute("data-removed") === "true";
}

async function expectNotice(text: string): Promise<void> {
  await waitFor(() => expect(noticeText()).toContain(text));
}

function answerLessonSave(saved: boolean): void {
  const answer = globalThis.__roleChangeNoticeSaveAnswer;
  if (answer === null) throw new Error("expected a pending lesson save");
  globalThis.__roleChangeNoticeSaveAnswer = null;
  answer(saved);
}

function changeRequestCount(rig: RoleChangeRig, chatId: string): number {
  return rig.host.changeRequests.filter(
    (request) => request.kind === "change" && request.chatIds.includes(chatId),
  ).length;
}

afterEach(() => {
  document.body.style.pointerEvents = "";
  globalThis.__roleChangeNoticeSaveMode = "saved";
  globalThis.__roleChangeNoticeSaveAnswer = null;
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
  vi.useRealTimers();
});

describe("role change notices", () => {
  it("names the bot when a worker becomes a thread of it", async () => {
    const rig = await openNotices([worker, parent]);
    const supported: SupportedChanges = {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
      undo: false,
    };
    rig.host.setSupported(rig.epicId, supported);
    rig.queryClient.setQueryData(
      [
        ...queryKeys.hostMethod<HostRpcRegistry, typeof ASK_METHOD>(
          ROLE_CHANGE_HOST_ID,
          ASK_METHOD,
          { kind: "supported", epicId: rig.epicId },
        ),
        ROLE_CHANGE_VIEWER,
      ],
      supported,
    );
    rig.host.respondNext(previewChange(rig.epicId, [worker.chatId]));
    const changing = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: worker.chatId, kind: "agent" }],
      place: {
        kind: "thread",
        botChatId: parent.chatId,
        parentChatId: parent.chatId,
      },
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await closeMigrationWindow();
    rig.host.setListChats([
      roleChangeChat(worker.chatId, {
        ...worker,
        revision: worker.revision + 1,
        chatKind: "thread",
        threadOf: parent.chatId,
        parentChatId: parent.chatId,
        parentKind: "chat",
      }),
      parent,
    ]);
    rig.host.respondNext(
      changedAnswer([worker.chatId], { statuses: undefined }),
    );
    await changing;

    await expectNotice("notice-worker is a thread of notice-parent now");
  });

  it("shows when a worker becomes a bot", async () => {
    const rig = await openNotices([worker, parent]);
    rig.host.respondNext(previewChange(rig.epicId, [worker.chatId]));
    const changing = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: worker.chatId, kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await closeMigrationWindow();
    rig.host.setListChats([asBot(worker), parent]);
    rig.host.respondNext(
      changedAnswer([worker.chatId], { statuses: undefined }),
    );
    await changing;

    await expectNotice("notice-worker is a bot now");
  });

  it("offers Try again for a busy worker and sends the same change again", async () => {
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;

    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    rig.host.respondNext(previewChange(rig.epicId, [workerChat.chatId]));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    await waitFor(() =>
      expect(
        document
          .querySelector("[data-sonner-toast]")
          ?.getAttribute("data-removed"),
      ).toBe("true"),
    );
    expect(rig.host.changeRequests[1]).toMatchObject({
      kind: "change",
      chatIds: [workerChat.chatId],
      place: { kind: "bot" },
    });
  });

  it("offers Try again for a worker refused as a thread and sends the same place again", async () => {
    const rig = await openNotices(workerTask);
    nameChanges(rig, [
      { from: "agent", to: "bot" },
      { from: "agent", to: "thread" },
    ]);
    rig.host.respondNext(previewChange(rig.epicId, [workerChat.chatId]));
    const place = {
      kind: "thread" as const,
      botChatId: secondBot.chatId,
      parentChatId: secondBot.chatId,
    };
    const changing = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: workerChat.chatId, kind: "agent" }],
      place,
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();

    rig.host.respondNext(previewChange(rig.epicId, [workerChat.chatId]));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(rig.host.changeRequests[1]).toMatchObject({
      kind: "change",
      chatIds: [workerChat.chatId],
      place,
    });
  });

  it("does not offer Try again when a change is outside this conversation", async () => {
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "outside-conversation",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;

    await expectNotice("Couldn't change notice-worker-two.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("does not offer Try again when the computer no longer offers the change", async () => {
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [],
      undo: false,
    });
    rig.queryClient.setQueryData(
      [
        ...queryKeys.hostMethod<HostRpcRegistry, typeof ASK_METHOD>(
          ROLE_CHANGE_HOST_ID,
          ASK_METHOD,
          { kind: "supported", epicId: rig.epicId },
        ),
        ROLE_CHANGE_VIEWER,
      ],
      {
        kind: "supported",
        changes: [],
        undo: false,
      },
    );
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;

    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("shows an offline refusal after the lesson window closes", async () => {
    const rig = await openNotices(workerTask);
    await closeMigrationWindow();
    const chat = rig.chatRecord(workerChat.chatId);
    if (chat === undefined)
      throw new Error("expected the workerChat in the list");

    refuseWhileOff(rig.epicId, ROLE_CHANGE_HOST_ID, chat);

    await expectNotice(
      "Couldn't change notice-worker-two: Mock Mac is offline.",
    );
  });

  it("shows the result after Close while its change is on its way", async () => {
    globalThis.__roleChangeNoticeSaveMode = "failed";
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );

    rig.host.setListChats(asBotList(workerChat));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    await changing;
    await expectNotice("notice-worker-two is a bot now");
  });

  it("answers the lesson save before the change ends, then shows its notice", async () => {
    globalThis.__roleChangeNoticeSaveMode = "hold";
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(globalThis.__roleChangeNoticeSaveAnswer).not.toBeNull();
    answerLessonSave(true);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );

    rig.host.setListChats(asBotList(workerChat));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    await changing;
    await expectNotice("notice-worker-two is a bot now");
  });

  it("keeps the result in the open lesson and does not show it after the lesson closes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const noticesBefore = toast.getHistory().length;
    const { changing } = await startAndWaitForChange(rig, workerChat);
    rig.host.setListChats(asBotList(workerChat));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    await changing;
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(toast.getHistory()).toHaveLength(noticesBefore);
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(toast.getHistory()).toHaveLength(noticesBefore);
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });

  it("waits through not-known and then shows the change once the list agrees", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: ["not-known"] }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    rig.host.setListChats(asBotList(workerChat));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    await changing;
    await expectNotice("notice-worker-two is a bot now");
  });

  it("waits through not-known and then shows a later refusal", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: ["not-known"] }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
  });

  it("keeps the newest notice when a later change finishes", async () => {
    const rig = await openNotices(workerTask);
    const first = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");

    const second = await startAndWaitForChange(rig, secondWorker);
    rig.host.respondNext({
      results: [
        {
          chatId: secondWorker.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await second.changing;
    await expectNotice("Couldn't change notice-worker-three: it is busy.");
  });

  it("keeps the newer notice when the older change answers last", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const first = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: ["not-known"] }),
    );

    const second = await startAndWaitForChange(rig, secondWorker);
    rig.host.respondNext({
      results: [
        {
          chatId: secondWorker.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await second.changing;
    await expectNotice("Couldn't change notice-worker-three: it is busy.");

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() =>
      expect(changeRequestCount(rig, workerChat.chatId)).toBe(2),
    );
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;

    expect(noticeText()).toContain("notice-worker-three");
    expect(
      document.querySelectorAll(
        '[data-sonner-toast]:not([data-removed="true"])',
      ),
    ).toHaveLength(1);
  });

  it("clears a notice when the same chat is pressed again", async () => {
    const rig = await openNotices(workerTask);
    const first = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");

    rig.host.respondNext(previewChange(rig.epicId, [workerChat.chatId]));
    const second = startAsBot(rig, workerChat);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.setListChats(asBotList(workerChat));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    await second;

    await waitFor(() => expect(noticeIsDismissed()).toBe(true));
  });

  it("keeps a hidden or focused notice, then dismisses it after ten free seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(noticeIsDismissed()).toBe(false);

    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(noticeIsDismissed()).toBe(false);
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(noticeIsDismissed()).toBe(false);
    retry.blur();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(noticeIsDismissed()).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(noticeIsDismissed()).toBe(true);
  });

  it("gives a newer notice its own ten seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const first = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    await act(() => vi.advanceTimersByTimeAsync(8_000));

    const second = await startAndWaitForChange(rig, secondWorker);
    rig.host.respondNext({
      results: [
        {
          chatId: secondWorker.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await second.changing;
    await expectNotice("Couldn't change notice-worker-three: it is busy.");
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(noticeText()).toContain("notice-worker-three");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await waitFor(() => expect(noticeIsDismissed()).toBe(true));
  });

  it("does not count the time between two ticks of a hidden page", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    vi.setSystemTime(Date.now() + 60_000);
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(noticeIsDismissed()).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(noticeIsDismissed()).toBe(true);
  });

  it("does not show a pending result to a different person", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const noticesBefore = toast.getHistory().length;
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    const metadata = useAuthStore.getState().contextMetadata;
    if (metadata === null) throw new Error("expected the signed-in viewer");
    useAuthStore.setState({
      contextMetadata: { ...metadata, userId: "another-person" },
    });

    rig.host.setListChats(asBotList(workerChat));
    rig.host.respondNext(
      changedAnswer([workerChat.chatId], { statuses: undefined }),
    );
    await changing;
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(toast.getHistory()).toHaveLength(noticesBefore);
  });

  it("keeps a notice without Try again when its task is released", async () => {
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();

    act(() => {
      useEpicCanvasStore.getState().closeTabsForEpics([rig.epicId]);
      releaseOpenEpicSession(rig.epicId);
    });
    expect(getOpenEpicRegistry().peek(rig.epicId)).toBeNull();
    expect(noticeText()).toContain(
      "Couldn't change notice-worker-two: it is busy.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("removes Try again when another device makes the refused worker a bot", async () => {
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();

    applyTaskList(rig, [asBot(workerChat), secondWorker, parent, secondBot]);

    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(noticeText()).toContain(
      "Couldn't change notice-worker-two: it is busy.",
    );
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it.each([
    {
      what: "the worker became a thread",
      place: { kind: "bot" } as const,
      now: [asThreadUnder(lower, secondBot.chatId, above.chatId), above],
    },
    {
      what: "the thread above it became a bot",
      place: {
        kind: "thread",
        botChatId: secondBot.chatId,
        parentChatId: above.chatId,
      } as const,
      now: [lower, asBot(above)],
    },
  ])("offers no Try again when $what meanwhile", async ({ place, now }) => {
    const rig = await openNotices([lower, above, ...workerTask]);
    nameChanges(rig, [
      { from: "agent", to: "bot" },
      { from: "agent", to: "thread" },
      { from: "thread", to: "bot" },
    ]);
    rig.host.respondNext(previewChange(rig.epicId, [lower.chatId]));
    const changing = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: lower.chatId, kind: "agent" }],
      place,
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    await closeMigrationWindow();
    applyTaskList(rig, [...now, ...workerTask]);
    rig.host.respondNext({
      results: [
        {
          chatId: lower.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;

    await expectNotice("Couldn't change notice-lower: it is busy.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("removes Try again when the refused worker leaves the list", async () => {
    noteChatCreatedHere(workerChat.chatId);
    try {
      const rig = await openNotices(workerTask);
      const { changing } = await startAndWaitForChange(rig, workerChat);
      await closeMigrationWindow();
      rig.host.respondNext({
        results: [
          {
            chatId: workerChat.chatId,
            status: "refused",
            reason: "busy",
            connections: [],
          },
        ],
        stopped: null,
        undo: null,
      });
      await changing;
      await expectNotice("Couldn't change notice-worker-two: it is busy.");
      expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();

      applyTaskList(rig, [secondWorker, parent, secondBot]);

      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(noticeText()).toContain(
        "Couldn't change notice-worker-two: it is busy.",
      );
      expect(rig.host.changeRequests).toHaveLength(1);
    } finally {
      forgetChatCreatedHere(workerChat.chatId);
    }
  });

  it("removes Try again from a busy notice when a newer refusal replaces it", async () => {
    const rig = await openNotices(workerTask);
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-worker-two: it is busy.");
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();

    const releaseWindow = holdRoleChangeWindow(rig.epicId);
    try {
      const chat = rig.chatRecord(workerChat.chatId);
      if (chat === undefined)
        throw new Error("expected the workerChat in the task");
      act(() => refuseWhileOff(rig.epicId, ROLE_CHANGE_HOST_ID, chat));

      expect(noticeText()).toContain(
        "Couldn't change notice-worker-two: it is busy.",
      );
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    } finally {
      releaseWindow();
    }
  });

  it("does not show a result when the task closes before the change ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices(workerTask);
    const noticesBeforeClose = toast.getHistory().length;
    const { changing } = await startAndWaitForChange(rig, workerChat);
    await closeMigrationWindow();
    act(() => useEpicCanvasStore.getState().closeTabsForEpics([rig.epicId]));
    releaseOpenEpicSession(rig.epicId);
    expect(getOpenEpicRegistry().peek(rig.epicId)).toBeNull();
    rig.host.respondNext({
      results: [
        {
          chatId: workerChat.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(toast.getHistory()).toHaveLength(noticesBeforeClose);

    rig.dispose();
    const nextRig = await openNotices([
      secondWorker,
      secondBot,
      parent,
      workerChat,
    ]);
    const next = await startAndWaitForChange(nextRig, secondWorker);
    await closeMigrationWindow();
    nextRig.host.setListChats(asBotList(secondWorker));
    nextRig.host.respondNext(
      changedAnswer([secondWorker.chatId], { statuses: undefined }),
    );
    await next.changing;
    await expectNotice("notice-worker-three is a bot now");
    expect(toast.getHistory()).toHaveLength(noticesBeforeClose + 1);
  });

  it("keeps the whole refusal sentence with a long bot name", async () => {
    const longName = "A very long bot name ".repeat(8);
    const longNamedBot = roleChangeChat("notice-long", {
      title: longName,
      chatKind: "agent",
      parentChatId: secondBot.chatId,
      parentKind: "chat",
    });
    const rig = await openNotices([longNamedBot, parent, secondBot]);
    const { changing } = await startAndWaitForChange(rig, longNamedBot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: longNamedBot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice(`Couldn't change ${longName}: it is busy.`);
  });
});
