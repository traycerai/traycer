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
  getOpenEpicRegistry,
  releaseOpenEpicSession,
} from "@/lib/registries/epic-session-registry";
import {
  ASK_METHOD,
  readSupportedChanges,
  type SupportedChanges,
} from "@/lib/chat-role-change/supported-changes";
import { RoleChangeNotices } from "../role-change-notices";
import {
  asBot,
  asWorkerOf,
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

const bot = roleChangeChat("notice-bot", { chatKind: "bot" });
const parent = roleChangeChat("notice-parent", {
  createdAt: 2,
  chatKind: "bot",
});
const worker = roleChangeChat("notice-worker", {
  createdAt: 3,
  chatKind: "agent",
  parentChatId: parent.chatId,
  parentKind: "chat",
});
const secondBot = roleChangeChat("notice-bot-two", {
  createdAt: 4,
  chatKind: "bot",
});

async function openNotices(chats: ReadonlyArray<ChatRecordSummaryV116>) {
  const rig = await makeRoleChangeRig(chats);
  const supported: SupportedChanges = {
    kind: "supported",
    changes: [
      { from: "bot", to: "agent" },
      { from: "agent", to: "bot" },
    ],
    undo: false,
  };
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
  rig.host.setSupported(rig.epicId, supported);
  await rig.render();
  render(
    <>
      <Toaster />
      <RoleChangeNotices />
    </>,
    { wrapper: rig.wrapper },
  );
  await waitFor(() => expect(rig.host.listeners).toBeGreaterThan(0));
  return rig;
}

function startAsWorker(
  rig: RoleChangeRig,
  chat: ChatRecordSummaryV116,
): Promise<void> {
  return rig.startChange({
    epicId: rig.epicId,
    hostId: ROLE_CHANGE_HOST_ID,
    chats: [{ id: chat.chatId, kind: "bot" }],
    place: { kind: "agent", botChatId: parent.chatId },
  });
}

async function startAndWaitForChange(
  rig: RoleChangeRig,
  chat: ChatRecordSummaryV116,
): Promise<{ readonly changing: Promise<void> }> {
  const expectedCount = changeRequestCount(rig, chat.chatId) + 1;
  rig.host.respondNext(previewChange(rig.epicId, [chat.chatId], undefined));
  const changing = startAsWorker(rig, chat);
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
  it("shows when a bot starts working for another bot", async () => {
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await changing;

    await expectNotice("notice-bot works for notice-parent now");
  });

  it("shows when a worker becomes a bot", async () => {
    const rig = await openNotices([worker, parent]);
    rig.host.respondNext(previewChange(rig.epicId, [worker.chatId], undefined));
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

  it("offers Try again for a busy bot and sends the same change again", async () => {
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;

    await expectNotice("Couldn't change notice-bot: it is busy.");
    rig.host.respondNext(previewChange(rig.epicId, [bot.chatId], undefined));
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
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
      chatIds: [bot.chatId],
      place: { kind: "agent", botChatId: parent.chatId },
    });
  });

  it("does not offer Try again when a change is outside this conversation", async () => {
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "outside-conversation",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;

    await expectNotice("Couldn't change notice-bot.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("does not offer Try again when the computer no longer offers the change", async () => {
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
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
        changes: [{ from: "agent", to: "bot" }],
        undo: false,
      },
    );
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;

    await expectNotice("Couldn't change notice-bot: it is busy.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("shows the result after Close while its change is on its way", async () => {
    globalThis.__roleChangeNoticeSaveMode = "failed";
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );

    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await changing;
    await expectNotice("notice-bot works for notice-parent now");
  });

  it("answers the lesson save before the change ends, then shows its notice", async () => {
    globalThis.__roleChangeNoticeSaveMode = "hold";
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(globalThis.__roleChangeNoticeSaveAnswer).not.toBeNull();
    answerLessonSave(true);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );

    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await changing;
    await expectNotice("notice-bot works for notice-parent now");
  });

  it("keeps a pending question once as the lesson closes, then sends its answer", async () => {
    globalThis.__roleChangeNoticeSaveMode = "hold";
    const rig = await openNotices([bot, parent]);
    const changing = startAsWorker(rig, bot);
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(globalThis.__roleChangeNoticeSaveAnswer).not.toBeNull();

    rig.host.respondNext(
      previewChange(rig.epicId, [bot.chatId], {
        workers: 1,
        threadsToBots: 0,
        archivedThreadsToBots: 0,
      }),
    );
    await screen.findByRole("heading", {
      name: `Make “${bot.title}” a worker?`,
      hidden: true,
    });
    expect(
      screen.getAllByRole("button", { name: "Make worker", hidden: true }),
    ).toHaveLength(1);

    answerLessonSave(true);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    expect(
      screen.getAllByRole("button", { name: "Make worker", hidden: true }),
    ).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Make worker", hidden: true }),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await changing;
    await expectNotice("notice-bot works for notice-parent now");
  });

  it("keeps the result in the open lesson and does not show it after the lesson closes", async () => {
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await changing;
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });

  it("waits through not-known and then shows the change once the list agrees", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext(
      changedAnswer([bot.chatId], { statuses: ["not-known"] }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await changing;
    await expectNotice("notice-bot works for notice-parent now");
  });

  it("waits through not-known and then shows a later refusal", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext(
      changedAnswer([bot.chatId], { statuses: ["not-known"] }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-bot: it is busy.");
  });

  it("keeps the newest notice when a later change finishes", async () => {
    const rig = await openNotices([bot, secondBot, parent]);
    const first = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;
    await expectNotice("Couldn't change notice-bot: it is busy.");

    const second = await startAndWaitForChange(rig, secondBot);
    rig.host.respondNext({
      results: [
        {
          chatId: secondBot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await second.changing;
    await expectNotice("Couldn't change notice-bot-two: it is busy.");
  });

  it("keeps the newer notice when the older change answers last", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices([bot, secondBot, parent]);
    const first = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext(
      changedAnswer([bot.chatId], { statuses: ["not-known"] }),
    );

    const second = await startAndWaitForChange(rig, secondBot);
    rig.host.respondNext({
      results: [
        {
          chatId: secondBot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await second.changing;
    await expectNotice("Couldn't change notice-bot-two: it is busy.");

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(changeRequestCount(rig, bot.chatId)).toBe(2));
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;

    expect(noticeText()).toContain("notice-bot-two");
    expect(
      document.querySelectorAll(
        '[data-sonner-toast]:not([data-removed="true"])',
      ),
    ).toHaveLength(1);
  });

  it("clears a notice when the same chat is pressed again", async () => {
    const rig = await openNotices([bot, parent]);
    const first = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;
    await expectNotice("Couldn't change notice-bot: it is busy.");

    rig.host.respondNext(previewChange(rig.epicId, [bot.chatId], undefined));
    const second = startAsWorker(rig, bot);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await second;

    await waitFor(() => expect(noticeIsDismissed()).toBe(true));
  });

  it("keeps a hidden or focused notice, then dismisses it after ten free seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-bot: it is busy.");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(noticeText()).toContain("it is busy");

    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(noticeText()).toContain("it is busy");
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(noticeText()).toContain("it is busy");
    retry.blur();
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    await waitFor(() => expect(noticeIsDismissed()).toBe(true));
  });

  it("gives a newer notice its own ten seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openNotices([bot, secondBot, parent]);
    const first = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await first.changing;
    await expectNotice("Couldn't change notice-bot: it is busy.");
    await act(() => vi.advanceTimersByTimeAsync(8_000));

    const second = await startAndWaitForChange(rig, secondBot);
    rig.host.respondNext({
      results: [
        {
          chatId: secondBot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await second.changing;
    await expectNotice("Couldn't change notice-bot-two: it is busy.");
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(noticeText()).toContain("notice-bot-two");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await waitFor(() => expect(noticeIsDismissed()).toBe(true));
  });

  it("does not show a pending result to a different person", async () => {
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    const metadata = useAuthStore.getState().contextMetadata;
    if (metadata === null) throw new Error("expected the signed-in viewer");
    useAuthStore.setState({
      contextMetadata: { ...metadata, userId: "another-person" },
    });

    const beforeNotices = toast.getHistory().length;
    rig.host.setListChats([asWorkerOf(bot, parent.chatId), parent]);
    rig.host.respondNext(changedAnswer([bot.chatId], { statuses: undefined }));
    await changing;
    expect(toast.getHistory()).toHaveLength(beforeNotices);
  });

  it("keeps a notice when its task closes", async () => {
    const rig = await openNotices([bot, parent]);
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    await expectNotice("Couldn't change notice-bot: it is busy.");

    act(() => useEpicCanvasStore.getState().closeTabsForEpics([rig.epicId]));
    expect(noticeText()).toContain("Couldn't change notice-bot: it is busy.");
  });

  it("does not show a result when the task closes before the change ends", async () => {
    const rig = await openNotices([bot, parent]);
    const noticesBeforeClose = toast.getHistory().length;
    const { changing } = await startAndWaitForChange(rig, bot);
    await closeMigrationWindow();
    act(() => useEpicCanvasStore.getState().closeTabsForEpics([rig.epicId]));
    releaseOpenEpicSession(rig.epicId);
    expect(getOpenEpicRegistry().peek(rig.epicId)).toBeNull();
    rig.host.respondNext({
      results: [
        {
          chatId: bot.chatId,
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      stopped: null,
      undo: null,
    });
    await changing;
    expect(toast.getHistory()).toHaveLength(noticesBeforeClose);

    rig.dispose();
    const nextRig = await openNotices([secondBot, parent]);
    const next = await startAndWaitForChange(nextRig, secondBot);
    await closeMigrationWindow();
    nextRig.host.setListChats([asWorkerOf(secondBot, parent.chatId), parent]);
    nextRig.host.respondNext(
      changedAnswer([secondBot.chatId], { statuses: undefined }),
    );
    await next.changing;
    await expectNotice("notice-bot-two works for notice-parent now");
    expect(toast.getHistory()).toHaveLength(noticesBeforeClose + 1);
  });

  it("keeps the whole refusal sentence with a long bot name", async () => {
    const longName = "A very long bot name ".repeat(8);
    const longNamedBot = roleChangeChat("notice-long", {
      title: longName,
      chatKind: "bot",
    });
    const rig = await openNotices([longNamedBot, parent]);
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
