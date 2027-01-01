import { recordWholeChatListFixture } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { listCloudChatsResponseV17Schema } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import type { ComputerChatsResponse } from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  defaultTask,
  disconnectNameObservers,
  handOverToLesson,
  HOST_ID,
  observeAddedName,
  openTask,
  recordFor,
  replaceWithExpectedSession,
  type CloudListResponse,
  type ListResponse,
  type OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { parsed } from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import {
  beginCloudChatDeletion,
  settleCloudChatDeletion,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { handleHostIds } from "@/lib/registries/epic-session-registry";

const EPOCH = "computer-wait-epoch";
const NEXT_EPOCH = "computer-wait-next-epoch";
const TASK_ID = "computer-wait-task";
const EMPTY_WAIT_OPTIONS = {
  queryRetry: false,
  server: undefined,
  computer: undefined,
  answer: undefined,
  serverAnswer: undefined,
} as const;
const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
  useRouter: () => null,
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

function ownChat(input: {
  readonly chatId: string;
  readonly createdAt: number;
  readonly parentChatId: string | null;
  readonly title: string;
  readonly archived: boolean;
}): CloudChatSummaryV17 {
  return {
    ...cloudRowOwnedBy({
      taskId: TASK_ID,
      chatId: input.chatId,
      ownerUserId: "lesson-viewer",
      isOwnedByViewer: true,
      ownerHostId: "lesson-host",
    }),
    createdAt: input.createdAt,
    parentChatId: input.parentChatId,
    title: input.title,
    isArchived: input.archived,
    publicId: null,
  };
}

function computerChat(input: {
  readonly chatId: string;
  readonly createdAt: number;
  readonly parentChatId: string | null;
  readonly role: ChatDuringMigration["role"];
  readonly archived: boolean;
  readonly title: string;
}): ChatDuringMigration {
  return {
    chatId: input.chatId,
    createdAt: input.createdAt,
    parentChatId: input.parentChatId,
    role: input.role,
    canChoose: false,
    archived: input.archived,
    title: input.title,
  };
}

function parsedCloud(chats: readonly CloudChatSummaryV17[]) {
  return listCloudChatsResponseV17Schema.parse({ chats: [...chats] });
}

function computerAnswer(
  chats: readonly ChatDuringMigration[],
): Extract<ComputerChatsResponse, { readonly kind: "chats" }> {
  return {
    kind: "chats",
    epicId: TASK_ID,
    ownerUserId: "lesson-viewer",
    chats: [...chats],
  };
}

function boardChats(): ChatDuringMigration[] {
  return [
    computerChat({
      chatId: "stripe",
      createdAt: 0,
      parentChatId: null,
      role: { kind: "bot" },
      archived: false,
      title: "Plan the Stripe move",
    }),
    computerChat({
      chatId: "webhook-handler",
      createdAt: 1,
      parentChatId: "stripe",
      role: { kind: "agent" },
      archived: false,
      title: "Webhook handler",
    }),
    computerChat({
      chatId: "webhook-tests",
      createdAt: 2,
      parentChatId: "webhook-handler",
      role: { kind: "agent" },
      archived: false,
      title: "Webhook tests",
    }),
    computerChat({
      chatId: "cart-totals",
      createdAt: 3,
      parentChatId: "stripe",
      role: { kind: "agent" },
      archived: false,
      title: "Cart totals service",
    }),
    computerChat({
      chatId: "idempotency",
      createdAt: 4,
      parentChatId: "stripe",
      role: { kind: "bot" },
      archived: false,
      title: "BTW - what is an idempotency key",
    }),
    computerChat({
      chatId: "checkout",
      createdAt: 5,
      parentChatId: null,
      role: { kind: "bot" },
      archived: false,
      title: "Checkout page redesign",
    }),
    computerChat({
      chatId: "payment-review",
      createdAt: 6,
      parentChatId: "checkout",
      role: { kind: "agent" },
      archived: false,
      title: "Review the payment form",
    }),
    computerChat({
      chatId: "load-test",
      createdAt: 7,
      parentChatId: null,
      role: { kind: "bot" },
      archived: false,
      title: "Load test",
    }),
    computerChat({
      chatId: "refund",
      createdAt: 8,
      parentChatId: null,
      role: { kind: "bot" },
      archived: false,
      title: "Refund edge cases",
    }),
  ];
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error("deferred answer was not initialized");
  };
  let reject: (reason: unknown) => void = () => {
    throw new Error("deferred rejection was not initialized");
  };
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function rpcError(
  method: string,
  code: "RPC_ERROR" | "FORBIDDEN",
): HostRpcError {
  return new HostRpcError({
    code,
    message: "test request failed",
    requestId: "computer-wait-failed",
    method,
    fatalDetails: null,
  });
}

function sideRows(side: "Before" | "After"): HTMLElement[] {
  return screen
    .queryAllByRole("group", { name: side })
    .flatMap((group) => within(group).getAllByRole("button"));
}

function sideNames(side: "Before" | "After"): string[] {
  return sideRows(side).map(
    (row) =>
      row.querySelector('[data-slot="tooltip-trigger"]')?.textContent ??
      row.textContent,
  );
}

function greyShapeBars(): NodeListOf<HTMLSpanElement> {
  return screen
    .getByRole("dialog")
    .querySelectorAll<HTMLSpanElement>('[aria-hidden] span[style*="rem"]');
}

async function openWait(options: {
  readonly queryRetry: boolean | number;
  readonly server: readonly CloudChatSummaryV17[] | undefined;
  readonly computer: readonly ChatDuringMigration[] | undefined;
  readonly answer: (() => Promise<ComputerChatsResponse>) | undefined;
  readonly serverAnswer: (() => Promise<CloudListResponse>) | undefined;
}): Promise<OpenedTask> {
  recordWholeChatListFixture(
    HOST_ID,
    [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
    17,
  );
  const task = await openTask({
    ...defaultTask(),
    epicId: TASK_ID,
    firstFrameIsMigration: true,
    queryRetry: options.queryRetry,
    cloudListAnswer:
      options.serverAnswer ??
      (() => Promise.resolve(parsedCloud(options.server ?? []))),
    computerChatsAnswer:
      options.answer ??
      (() => Promise.resolve(computerAnswer(options.computer ?? []))),
  });
  await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  await waitFor(() =>
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
  );
  return task;
}

const NO_CHATS_LINE = "No chats to show for this task.";

/** The migration fails with the connection up, and the person's Retry starts it. */
async function failAndRetry(task: OpenedTask): Promise<void> {
  await task.sendFrame(
    parsed({
      kind: "migrationFailed",
      authorityEpoch: NEXT_EPOCH,
      epicId: task.epicId,
      reason: "SOURCE",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(task.retries()).toHaveLength(1));
  await act(async () => {
    task.retries()[0].accept();
    await task.rig.handle.flush();
  });
  await task.sendFrame(
    parsed({
      kind: "migrationStarted",
      authorityEpoch: NEXT_EPOCH,
      epicId: task.epicId,
    }),
  );
}

async function waitForRows(count: number): Promise<void> {
  await waitFor(() => expect(sideRows("Before")).toHaveLength(count));
}

async function waitForCounts(chats: string, roles: string): Promise<void> {
  await waitFor(() => {
    expect(screen.getByText(chats)).toBeTruthy();
    expect(screen.getByText(roles)).toBeTruthy();
  });
}

beforeEach(() => {
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
  disconnectNameObservers();
  resetNegotiatedManifests();
  useWhatsNewStore.getState().close();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useCloudChatDeletions.setState(useCloudChatDeletions.getInitialState(), true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("migration wait computer chats", () => {
  it("asks once when expected arrives after a wordless first frame in the same epoch", async () => {
    recordWholeChatListFixture(
      HOST_ID,
      [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
      17,
    );
    const task = await openTask({
      ...defaultTask(),
      epicId: TASK_ID,
      firstFrameIsMigration: true,
      computerChatsAnswer: () => Promise.resolve(computerAnswer([])),
      cloudListAnswer: () => Promise.resolve(parsedCloud([])),
    });
    await task.saySnapshot(undefined, EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() => expect(task.computerChatsCalls()).toBe(1));
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
    await task.saySnapshot({ state: "expected" }, EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitForRows(0);
    await screen.findByText(NO_CHATS_LINE);
    expect(task.computerChatsCalls()).toBe(1);
  });

  it("shows the board with an uncertain chat grey and hides every number", async () => {
    const chats = boardChats();
    const rows = chats
      .slice(0, 5)
      .map(({ chatId, createdAt, parentChatId, title }) =>
        ownChat({ chatId, createdAt, parentChatId, title, archived: false }),
      );
    const uncertain = chats.map((chat) =>
      chat.chatId === "idempotency" ? { ...chat, role: null } : chat,
    );
    await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: rows,
      computer: uncertain,
    });
    await waitForRows(9);
    expect(sideNames("Before")).toEqual(chats.map(({ title }) => title));
    expect(sideNames("After")).toEqual([
      "Plan the Stripe move",
      "3 workers",
      "BTW - what is an idempotency key",
      "Checkout page redesign",
      "1 worker",
      "Load test",
      "Refund edge cases",
    ]);
    const unsure = sideRows("After").find((row) =>
      row.textContent.includes("BTW - what is an idempotency key"),
    );
    expect(unsure?.querySelector('[aria-hidden="true"]')?.className).toContain(
      "bg-foreground/15",
    );
    expect(screen.getByRole("button", { name: "3 workers" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 worker" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Before" }).textContent).toBe(
      "Before",
    );
    expect(screen.getByRole("heading", { name: "After" }).textContent).toBe(
      "After",
    );
    expect(screen.queryByText("9 chats")).toBeNull();
    expect(screen.queryByText("5 bots, 4 workers")).toBeNull();
  });

  it("shows totals when the same nine chats all have certain roles", async () => {
    const chats = boardChats();
    const rows = chats
      .slice(0, 5)
      .map(({ chatId, createdAt, parentChatId, title }) =>
        ownChat({ chatId, createdAt, parentChatId, title, archived: false }),
      );
    await openWait({ ...EMPTY_WAIT_OPTIONS, server: rows, computer: chats });
    await waitForRows(9);
    await waitForCounts("9 chats", "5 bots, 4 workers");
    expect(sideNames("Before")).toEqual(chats.map(({ title }) => title));
  });

  it("shows the server list before the held computer answer, then merges both", async () => {
    const pending = deferred<ComputerChatsResponse>();
    const server = [
      ownChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        title: "Server chat",
        archived: false,
      }),
    ];
    const computer = [
      computerChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Server chat",
      }),
      computerChat({
        chatId: "local",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local chat",
      }),
    ];
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server,
      computer: [],
      answer: () => pending.promise,
    });
    await waitForRows(1);
    expect(sideRows("Before").map((row) => row.textContent)).toEqual([
      "Server chat",
    ]);
    expect(sideRows("After").map((row) => row.textContent)).toEqual([
      "Server chat",
    ]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(task.computerChatsCalls()).toBe(1);
    await act(async () => {
      pending.resolve(computerAnswer(computer));
      await pending.promise;
    });
    await waitForRows(2);
    expect(sideNames("Before")).toEqual(["Server chat", "Local chat"]);
    expect(sideNames("After")).toEqual(["Server chat", "Local chat"]);
    await waitForCounts("2 chats", "2 bots");
    expect(task.computerChatsCalls()).toBe(1);
    expect(task.cloudListCalls()).toBe(1);
  });

  it("shows the computer list before the held server answer, then merges both", async () => {
    const pending = deferred<CloudListResponse>();
    const server = [
      ownChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        title: "Server chat",
        archived: false,
      }),
    ];
    const computer = [
      computerChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Server chat",
      }),
      computerChat({
        chatId: "local",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local chat",
      }),
    ];
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer,
      serverAnswer: () => pending.promise,
    });
    await waitForRows(2);
    expect(sideNames("Before")).toEqual(["Server chat", "Local chat"]);
    expect(sideNames("After")).toEqual(["Server chat", "Local chat"]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("2 chats")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    expect(screen.queryByText("2 bots")).toBeNull();
    expect(task.computerChatsCalls()).toBe(1);
    await act(async () => {
      pending.resolve(parsedCloud(server));
      await pending.promise;
    });
    await waitForRows(2);
    expect(sideNames("Before")).toEqual(["Server chat", "Local chat"]);
    expect(sideNames("After")).toEqual(["Server chat", "Local chat"]);
    await waitForCounts("2 chats", "2 bots");
    expect(task.computerChatsCalls()).toBe(1);
    expect(task.cloudListCalls()).toBe(1);
  });

  it("keeps roles but hides numbers while an older server list is being reread", async () => {
    recordWholeChatListFixture(
      HOST_ID,
      [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
      17,
    );
    const task = await openTask({
      ...defaultTask(),
      epicId: TASK_ID,
      cloudListAnswer: () =>
        Promise.resolve(
          parsedCloud([
            ownChat({
              chatId: "old-server",
              createdAt: 0,
              parentChatId: null,
              title: "Old server chat",
              archived: false,
            }),
          ]),
        ),
      computerChatsAnswer: () =>
        Promise.resolve(
          computerAnswer([
            computerChat({
              chatId: "local-bot",
              createdAt: 1,
              parentChatId: null,
              role: { kind: "bot" },
              archived: false,
              title: "Local bot",
            }),
          ]),
        ),
    });
    await task.saySnapshot(undefined, EPOCH, null);
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    await waitFor(() =>
      expect(task.queryClient.getQueryState(queryKey)?.status).toBe("success"),
    );

    const held = deferred<CloudListResponse>();
    task.setCloudListAnswer(() => held.promise);
    await replaceWithExpectedSession(task, NEXT_EPOCH);
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();

    await act(async () => {
      held.resolve(parsedCloud([]));
      await held.promise;
    });
    await waitForCounts("1 chat", "1 bot");
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    expect(task.cloudListCalls()).toBe(2);
  });

  it.each(["same clock", "clock moved back before Retry"] as const)(
    "counts only a server read that was asked for after Retry (%s)",
    async (clockDirection) => {
      const localBot = computerChat({
        chatId: "local-bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      });
      const serverBot = computerChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Server chat",
      });
      const server = [
        ownChat({
          chatId: "server",
          createdAt: 0,
          parentChatId: null,
          title: "Server chat",
          archived: false,
        }),
        ownChat({
          chatId: "gone",
          createdAt: 2,
          parentChatId: null,
          title: "Gone chat",
          archived: false,
        }),
      ];
      const pending = deferred<ComputerChatsResponse>();
      if (clockDirection === "same clock")
        vi.useFakeTimers({ toFake: ["Date"] });
      const task = await openWait({
        ...EMPTY_WAIT_OPTIONS,
        server,
        computer: [serverBot, localBot],
      });
      await waitForRows(3);
      expect(task.cloudListCalls()).toBe(1);
      expect(task.computerChatsCalls()).toBe(1);
      const queryKey = cloudChatListQueryKey({
        hostId: HOST_ID,
        viewerUserId: "lesson-viewer",
        taskId: TASK_ID,
      });
      if (clockDirection === "clock moved back before Retry")
        vi.useFakeTimers({ toFake: ["Date"] });
      const held = deferred<CloudListResponse>();
      const callsBeforeHeldRead = task.cloudListCalls();
      task.setCloudListAnswer(() => held.promise);
      const heldRead = task.queryClient.invalidateQueries({ queryKey });
      await waitFor(() =>
        expect(task.cloudListCalls()).toBe(callsBeforeHeldRead + 1),
      );
      if (clockDirection === "clock moved back before Retry")
        vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1_000));
      await task.sendFrame(
        parsed({
          kind: "migrationFailed",
          authorityEpoch: NEXT_EPOCH,
          epicId: task.epicId,
          reason: "SOURCE",
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(
          task.rig.handle.store.getState().migration.retryIsUnanswered,
        ).toBe(true),
      );
      await waitFor(() => expect(task.retries()).toHaveLength(1));
      await act(async () => {
        task.retries()[0].accept();
        await task.rig.handle.flush();
      });
      task.setComputerChatsAnswer(() => pending.promise);
      await task.sendFrame(
        parsed({
          kind: "migrationStarted",
          authorityEpoch: NEXT_EPOCH,
          epicId: task.epicId,
        }),
      );
      await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
      await act(async () => {
        pending.resolve(computerAnswer([serverBot, localBot]));
        await pending.promise;
      });
      await waitForRows(3);

      const current = deferred<CloudListResponse>();
      task.setCloudListAnswer(() => current.promise);
      expect(task.cloudListCalls()).toBe(callsBeforeHeldRead + 1);
      if (clockDirection === "clock moved back before Retry")
        vi.setSystemTime(new Date(Date.now() - 60 * 60 * 1_000));
      await act(async () => {
        held.resolve(parsedCloud(server.slice(0, 1)));
        await heldRead;
      });
      await waitForRows(2);
      await waitFor(() =>
        expect(task.cloudListCalls()).toBe(callsBeforeHeldRead + 2),
      );
      expect(screen.queryByText("2 chats")).toBeNull();
      expect(screen.queryByText("2 bots")).toBeNull();
      await act(async () => {
        current.resolve(parsedCloud(server.slice(0, 1)));
        await current.promise;
      });
      await waitForCounts("2 chats", "2 bots");
      expect(sideNames("Before")).toEqual(["Server chat", "Local bot"]);
      expect(sideNames("After")).toEqual(["Server chat", "Local bot"]);
      expect(task.cloudListCalls()).toBe(callsBeforeHeldRead + 2);
    },
  );

  it("keeps only the server names when the computer answers none", async () => {
    const server = [
      ownChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        title: "Server chat",
        archived: false,
      }),
    ];
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server,
      computer: [],
      answer: () => Promise.resolve({ kind: "none", reason: "not available" }),
    });
    await waitForRows(1);
    expect(sideRows("Before").map((row) => row.textContent)).toEqual([
      "Server chat",
    ]);
    expect(sideRows("After").map((row) => row.textContent)).toEqual([
      "Server chat",
    ]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText(NO_CHATS_LINE)).toBeNull();
    expect(task.computerChatsCalls()).toBe(1);
  });

  it("shows the empty line when the server is empty and the computer has no file", async () => {
    const pending = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: undefined,
      answer: () => pending.promise,
    });
    await waitFor(() => {
      expect(task.computerChatsCalls()).toBe(1);
      expect(task.cloudListCalls()).toBe(1);
    });
    await act(async () => {
      pending.resolve({ kind: "none", reason: "no-file" });
      await pending.promise;
    });
    await waitFor(() => expect(task.queryClient.isFetching()).toBe(0));
    task.renderAgain({});
    await screen.findByText(NO_CHATS_LINE);
    expect(greyShapeBars()).toHaveLength(0);
  });

  it("keeps grey shapes when the server list fails and the computer has no file", async () => {
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      serverAnswer: () =>
        Promise.reject(rpcError("epic.listCloudChats", "FORBIDDEN")),
      answer: () => Promise.resolve({ kind: "none", reason: "no-file" }),
    });
    await waitFor(() => expect(task.cloudListCalls()).toBe(1));
    await waitFor(() => expect(task.queryClient.isFetching()).toBe(0));
    task.renderAgain({});
    expect(greyShapeBars().length).toBeGreaterThan(0);
    expect(screen.queryByText(NO_CHATS_LINE)).toBeNull();
  });

  it("says nothing of archived chats when the computer has no file", async () => {
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [
        ownChat({
          chatId: "archived",
          createdAt: 0,
          parentChatId: null,
          title: "Archived chat",
          archived: true,
        }),
      ],
      answer: () => Promise.resolve({ kind: "none", reason: "no-file" }),
    });
    await waitFor(() => expect(task.computerChatsCalls()).toBe(1));
    await waitFor(() => expect(task.queryClient.isFetching()).toBe(0));
    task.renderAgain({});
    expect(greyShapeBars().length).toBeGreaterThan(0);
    expect(screen.queryByText("1 archived")).toBeNull();
    expect(screen.queryByText(NO_CHATS_LINE)).toBeNull();
  });

  it("shows the empty-task line after both lists answer with no chats", async () => {
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
    });
    await screen.findByText(NO_CHATS_LINE);
    expect(
      screen.queryByText("You can change chats when this finishes"),
    ).toBeNull();
    expect(screen.queryByText("0 chats")).toBeNull();
    expect(task.computerChatsCalls()).toBe(1);
    expect(task.cloudListCalls()).toBe(1);
  });

  it("keeps grey shapes and no empty-task line until the server list answers", async () => {
    const pending = deferred<CloudListResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      computer: [],
      serverAnswer: () => pending.promise,
    });
    expect(greyShapeBars().length).toBeGreaterThan(0);
    expect(screen.queryByText(NO_CHATS_LINE)).toBeNull();
    await act(async () => {
      pending.resolve(parsedCloud([]));
      await pending.promise;
    });
    await screen.findByText(NO_CHATS_LINE);
    expect(task.cloudListCalls()).toBe(1);
  });

  it("counts a complete computer-only list", async () => {
    const computer = [
      computerChat({
        chatId: "local",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local chat",
      }),
    ];
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer,
    });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Local chat"]);
    expect(sideNames("After")).toEqual(["Local chat"]);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(1);
  });

  it("keeps the progress window when both lists fail", async () => {
    const serverPending = deferred<CloudListResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
      answer: () =>
        Promise.reject(rpcError("epic.listChatsDuringMigration", "FORBIDDEN")),
      serverAnswer: () => serverPending.promise,
    });
    await waitForRows(0);
    expect(task.computerChatsCalls()).toBe(1);
    expect(task.cloudListCalls()).toBeGreaterThan(0);
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(sideRows("After")).toHaveLength(0);
    await act(async () => {
      serverPending.reject(rpcError("epic.listCloudChats", "FORBIDDEN"));
      await serverPending.promise.catch(() => undefined);
    });
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    expect(sideRows("Before")).toHaveLength(0);
    expect(sideRows("After")).toHaveLength(0);
  });

  it("does not count a server chat as a role-confirmed computer chat", async () => {
    const computerRows = [
      computerChat({
        chatId: "mine",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Mine",
      }),
    ];
    await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [
        ownChat({
          chatId: "teammate",
          createdAt: 0,
          parentChatId: null,
          title: "Other computer chat",
          archived: false,
        }),
      ],
      computer: computerRows,
    });
    await waitForRows(2);
    expect(screen.getAllByText("Other computer chat")).toHaveLength(2);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("2 chats")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    expect(screen.queryByText("2 bots")).toBeNull();
  });

  it.each(["server first", "computer first"] as const)(
    "uses the computer archive state and counts one archived chat (%s)",
    async (order) => {
      const computerRows = [
        computerChat({
          chatId: "archived",
          createdAt: 1,
          parentChatId: null,
          archived: true,
          role: { kind: "bot" },
          title: "Archived chat",
        }),
        computerChat({
          chatId: "active",
          createdAt: 2,
          parentChatId: null,
          archived: false,
          role: { kind: "bot" },
          title: "Active chat",
        }),
      ];
      const server = [
        ownChat({
          chatId: "archived",
          createdAt: 1,
          parentChatId: null,
          title: "Old server name",
          archived: false,
        }),
        ownChat({
          chatId: "active",
          createdAt: 2,
          parentChatId: null,
          title: "Active chat",
          archived: false,
        }),
      ];
      const computerPending = deferred<ComputerChatsResponse>();
      const serverPending = deferred<CloudListResponse>();
      const task =
        order === "server first"
          ? await openWait({
              ...EMPTY_WAIT_OPTIONS,
              server,
              computer: [],
              answer: () => computerPending.promise,
            })
          : await openWait({
              ...EMPTY_WAIT_OPTIONS,
              server: [],
              computer: computerRows,
              serverAnswer: () => serverPending.promise,
            });
      await waitForRows(order === "server first" ? 2 : 1);
      expect(screen.queryByText("1 archived")).toBeNull();
      expect(screen.queryByText("1 chat")).toBeNull();
      if (order === "server first") {
        await act(async () => {
          computerPending.resolve(computerAnswer(computerRows));
          await computerPending.promise;
        });
      } else {
        await act(async () => {
          serverPending.resolve(parsedCloud(server));
          await serverPending.promise;
        });
      }
      await waitForRows(1);
      expect(screen.getAllByText("1 archived")).toHaveLength(2);
      expect(screen.getAllByText("1 chat")).toHaveLength(1);
      expect(sideNames("Before")).toEqual(["Active chat"]);
      expect(sideNames("After")).toEqual(["Active chat"]);
      expect(task.computerChatsCalls()).toBe(1);
      expect(task.cloudListCalls()).toBeGreaterThan(0);
    },
  );

  it("shows the archived row and no grey shapes when the only chat is archived", async () => {
    const serverChat = ownChat({
      chatId: "archived",
      createdAt: 1,
      parentChatId: null,
      title: "Archived chat",
      archived: true,
    });
    const pending = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [serverChat],
      computer: [],
      answer: () => pending.promise,
    });
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    await waitFor(() =>
      expect(
        task.queryClient.getQueryData<CloudListResponse>(queryKey)?.chats,
      ).toHaveLength(1),
    );
    expect(screen.queryByText("1 archived")).toBeNull();
    expect(greyShapeBars().length).toBeGreaterThan(0);

    await act(async () => {
      pending.resolve(
        computerAnswer([
          computerChat({
            chatId: "archived",
            createdAt: 1,
            parentChatId: null,
            title: "Archived chat",
            archived: true,
            role: { kind: "bot" },
          }),
        ]),
      );
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getAllByText("1 archived")).toHaveLength(2),
    );
    expect(screen.getByText("0 chats")).toBeTruthy();
    expect(greyShapeBars()).toHaveLength(0);
    for (const side of ["Before", "After"] as const) {
      expect(
        screen
          .queryAllByRole("group", { name: side })
          .flatMap((group) => within(group).queryAllByRole("button")),
      ).toHaveLength(0);
    }
  });

  it("keeps names without roles until a same-connection retry answers none", async () => {
    const first = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const pending = deferred<ComputerChatsResponse>();
    const server = [
      ownChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        title: "Server chat",
        archived: false,
      }),
    ];
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server,
      computer: first,
    });
    await waitForRows(2);
    expect(task.computerChatsCalls()).toBe(1);
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(task.rig.handle.store.getState().migration.retryIsUnanswered).toBe(
        true,
      ),
    );
    expect(task.computerChatsCalls()).toBe(1);
    expect(sideNames("Before")).toEqual(["Server chat", "Local bot"]);
    expect(sideNames("After")).toEqual(["Server chat", "Local bot"]);
    expect(screen.queryByText("1 bot")).toBeNull();
    await waitFor(() => expect(task.retries()).toHaveLength(1));
    await act(async () => {
      task.retries()[0].accept();
      await task.rig.handle.flush();
    });
    task.setComputerChatsAnswer(() => pending.promise);
    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
      }),
    );
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    expect(sideNames("Before")).toEqual(["Server chat", "Local bot"]);
    expect(sideNames("After")).toEqual(["Server chat", "Local bot"]);
    expect(screen.queryByText("2 chats")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    await act(async () => {
      pending.resolve({ kind: "none", reason: "not available" });
      await pending.promise;
    });
    await waitFor(() => expect(sideNames("Before")).toEqual(["Server chat"]));
    expect(sideNames("Before")).toEqual(["Server chat"]);
    expect(sideNames("After")).toEqual(["Server chat"]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(task.computerChatsCalls()).toBe(2);
  });

  it("restores the computer's roles but waits for a server read after Retry for totals", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    const serverRetry = deferred<CloudListResponse>();
    task.setCloudListAnswer(() => serverRetry.promise);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(task.retries()).toHaveLength(1));
    await act(async () => {
      task.retries()[0].accept();
      await task.rig.handle.flush();
    });
    const retryAnswer = deferred<ComputerChatsResponse>();
    task.setComputerChatsAnswer(() => retryAnswer.promise);
    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
      }),
    );
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    await act(async () => {
      retryAnswer.resolve(computerAnswer(chats));
      await retryAnswer.promise;
    });
    await waitFor(() => expect(sideRows("After")).toHaveLength(1));
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    expect(screen.getAllByTestId("bot-mascot-bot")).toHaveLength(2);
    await act(async () => {
      serverRetry.resolve(parsedCloud([]));
      await serverRetry.promise;
    });
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(2);
    expect(task.cloudListCalls()).toBe(2);
  });

  it("returns to the failure window with its names and roles when Retry is refused", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    const window = task.windowNode();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(task.retries()).toHaveLength(1));
    await act(async () => {
      task.retries()[0].refuse();
      await task.rig.handle.flush();
    });
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).toBeTruthy();
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    await waitFor(() =>
      expect(screen.getAllByTestId("bot-mascot-bot")).toHaveLength(2),
    );
    expect(task.computerChatsCalls()).toBe(2);
  });

  it("uses a new-connection retry answer and ignores the first attempt when it arrives later", async () => {
    const first = deferred<ComputerChatsResponse>();
    const second = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
      answer: () => first.promise,
    });
    expect(task.computerChatsCalls()).toBe(1);
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    const serverRetry = deferred<CloudListResponse>();
    task.setCloudListAnswer(() => serverRetry.promise);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(task.retries()).toHaveLength(1));
    await act(async () => {
      task.retries()[0].accept();
      await task.rig.handle.flush();
    });
    task.setComputerChatsAnswer(() => second.promise);
    await replaceWithExpectedSession(task, NEXT_EPOCH);
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));
    await act(async () => {
      second.resolve(
        computerAnswer([
          computerChat({
            chatId: "new",
            createdAt: 2,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Current retry chat",
          }),
        ]),
      );
      await second.promise;
    });
    await waitForRows(1);
    expect(screen.queryByText("1 chat")).toBeNull();
    await act(async () => {
      serverRetry.resolve(parsedCloud([]));
      await serverRetry.promise;
    });
    await waitForCounts("1 chat", "1 bot");
    expect(sideNames("Before")).toEqual(["Current retry chat"]);
    expect(sideNames("After")).toEqual(["Current retry chat"]);
    const observed = observeAddedName("Old attempt chat");
    observed.start();
    await act(async () => {
      first.resolve(
        computerAnswer([
          computerChat({
            chatId: "old",
            createdAt: 1,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Old attempt chat",
          }),
        ]),
      );
      await first.promise;
    });
    expect(observed.stop()).toBe(false);
    expect(sideNames("Before")).toEqual(["Current retry chat"]);
    expect(sideNames("After")).toEqual(["Current retry chat"]);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(2);
    expect(task.cloudListCalls()).toBe(2);
  });

  it.each([
    ["an empty list", computerAnswer([])],
    ["none", { kind: "none", reason: "no-file" }],
  ] as const)(
    "shows the empty line again after Retry when the computer answers %s",
    async (_name, computer: ComputerChatsResponse) => {
      const task = await openWait({
        ...EMPTY_WAIT_OPTIONS,
        server: [],
        answer: () => Promise.resolve(computer),
      });
      await screen.findByText(NO_CHATS_LINE);
      const server = deferred<CloudListResponse>();
      const again = deferred<ComputerChatsResponse>();
      task.setCloudListAnswer(() => server.promise);
      task.setComputerChatsAnswer(() => again.promise);
      await failAndRetry(task);
      await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
      expect(screen.queryByText(NO_CHATS_LINE)).toBeNull();
      expect(greyShapeBars().length).toBeGreaterThan(0);

      await act(async () => {
        again.resolve(computer);
        await again.promise;
      });
      expect(screen.queryByText(NO_CHATS_LINE)).toBeNull();
      await act(async () => {
        server.resolve(parsedCloud([]));
        await server.promise;
      });
      await screen.findByText(NO_CHATS_LINE);
      expect(greyShapeBars()).toHaveLength(0);
      expect(task.computerChatsCalls()).toBe(2);
      expect(task.cloudListCalls()).toBe(2);
    },
  );

  it("asks the server once after Retry when that read fails", async () => {
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      answer: () => Promise.resolve({ kind: "none", reason: "no-file" }),
    });
    await screen.findByText(NO_CHATS_LINE);
    task.setCloudListAnswer(() =>
      Promise.reject(rpcError("epic.listCloudChats", "FORBIDDEN")),
    );
    await failAndRetry(task);
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));
    await waitFor(() => expect(task.queryClient.isFetching()).toBe(0));
    task.renderAgain({});
    expect(screen.queryByText(NO_CHATS_LINE)).toBeNull();
    expect(greyShapeBars().length).toBeGreaterThan(0);
    expect(task.queryClient.isFetching()).toBe(0);
    expect(task.cloudListCalls()).toBe(2);
  });

  it("waits for an unknown method manifest before asking the computer", async () => {
    resetNegotiatedManifests();
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const task = await openTask({
      ...defaultTask(),
      epicId: TASK_ID,
      cloudListAnswer: () => Promise.resolve(parsedCloud([])),
      computerChatsAnswer: () => Promise.resolve(computerAnswer(chats)),
    });
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() =>
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
    );
    expect(task.computerChatsCalls()).toBe(0);
    expect(sideRows("Before")).toHaveLength(0);

    act(() =>
      recordWholeChatListFixture(
        HOST_ID,
        [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
        17,
      ),
    );
    await waitFor(() => expect(task.computerChatsCalls()).toBe(1));
    await waitForRows(1);
    await waitForCounts("1 chat", "1 bot");
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    expect(task.computerChatsCalls()).toBe(1);
  });

  it("asks the computer only when its method was negotiated", async () => {
    resetNegotiatedManifests();
    recordWholeChatListFixture(HOST_ID, BASE_COMPUTER_METHODS, 17);
    const task = await openTask({
      ...defaultTask(),
      epicId: TASK_ID,
      firstFrameIsMigration: true,
      cloudListAnswer: () => Promise.resolve(parsedCloud([])),
    });
    await task.saySnapshot(undefined, EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() =>
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
    );
    expect(task.computerChatsCalls()).toBe(0);
    const callsWithoutMethod = task.cloudListCalls();
    task.leave();

    const withMethod = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
    });
    expect(withMethod.computerChatsCalls()).toBe(1);
    expect(withMethod.cloudListCalls()).toBe(callsWithoutMethod);
  });

  it("holds names without roles until the plain reconnect answer arrives", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const second = deferred<ComputerChatsResponse>();
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(1);
    await task.drop();
    task.setComputerChatsAnswer(() => second.promise);
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    await task.reconnect({ state: "expected" }, NEXT_EPOCH);
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    expect(
      sideRows("After")[0]?.querySelector('[aria-hidden="true"]')?.className,
    ).toContain("bg-foreground/15");
    await act(async () => {
      second.resolve(computerAnswer(chats));
      await second.promise;
    });
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(2);
  });

  it("ignores a new computer name returned after the status stream drops", async () => {
    const held = deferred<ComputerChatsResponse>();
    const current = deferred<ComputerChatsResponse>();
    const server = [
      ownChat({
        chatId: "prior",
        createdAt: 1,
        parentChatId: null,
        title: "Prior chat",
        archived: false,
      }),
    ];
    const prior = computerChat({
      chatId: "prior",
      createdAt: 1,
      parentChatId: null,
      role: { kind: "bot" },
      archived: false,
      title: "Prior chat",
    });
    const late = computerChat({
      chatId: "late",
      createdAt: 2,
      parentChatId: null,
      role: { kind: "agent" },
      archived: false,
      title: "Late chat",
    });
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server,
      computer: [],
      answer: () => held.promise,
    });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Prior chat"]);
    expect(task.computerChatsCalls()).toBe(1);
    const dropped = task.drop();
    held.resolve(computerAnswer([prior, late]));
    await dropped;
    await held.promise;
    expect(task.rig.handle.store.getState().hasCurrentStatusSnapshot).toBe(
      false,
    );
    expect(sideNames("Before")).toEqual(["Prior chat"]);
    expect(sideNames("After")).toEqual(["Prior chat"]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();

    task.setComputerChatsAnswer(() => current.promise);
    await task.reconnectFrame(
      parsed({
        kind: "permissionChanged",
        authorityEpoch: NEXT_EPOCH,
        securityEpoch: 2,
        permissionRole: "editor",
      }),
    );
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    await act(async () => {
      current.resolve(computerAnswer([prior, late]));
      await current.promise;
    });
    await waitForRows(2);
    expect(sideNames("Before")).toEqual(["Prior chat", "Late chat"]);
    await waitForCounts("2 chats", "1 bot, 1 worker");
  });

  it("keeps the auto-opened worker fold closed after the person closes it", async () => {
    const server = [
      ownChat({
        chatId: "bot",
        createdAt: 0,
        parentChatId: null,
        title: "Bot",
        archived: false,
      }),
      ownChat({
        chatId: "worker",
        createdAt: 1,
        parentChatId: null,
        title: "Lit worker",
        archived: false,
      }),
    ];
    const answer = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server,
      computer: [],
      answer: () => answer.promise,
    });
    await waitForRows(2);
    const beforeWorker = sideRows("Before").find((row) =>
      row.textContent.includes("Lit worker"),
    );
    if (beforeWorker === undefined)
      throw new Error("the worker row was not rendered");
    fireEvent.click(beforeWorker);
    await act(async () => {
      answer.resolve(
        computerAnswer([
          computerChat({
            chatId: "bot",
            createdAt: 0,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Bot",
          }),
          computerChat({
            chatId: "worker",
            createdAt: 1,
            parentChatId: "bot",
            role: { kind: "agent" },
            archived: false,
            title: "Lit worker",
          }),
        ]),
      );
      await answer.promise;
    });
    await waitForRows(2);
    const after = screen.getAllByRole("group", { name: "After" })[0];
    const fold = within(after).getByRole("button", { name: "1 worker" });
    await waitFor(() =>
      expect(fold.getAttribute("aria-expanded")).toBe("true"),
    );
    expect(
      within(after).getByRole("button", { name: "Lit worker" }),
    ).toBeTruthy();
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    await task.sendFrame(
      parsed({
        kind: "migrationProgress",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        phase: "upload",
        chunksDone: 2,
        chunksTotal: 3,
      }),
    );
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    task.leave();
    task.comeBack();
    await waitForRows(2);
    expect(task.computerChatsCalls()).toBe(1);
    const returnedFold = within(
      screen.getAllByRole("group", { name: "After" })[0],
    ).getByRole("button", { name: "1 worker" });
    expect(returnedFold.getAttribute("aria-expanded")).toBe("false");
    const returnedWorker = sideRows("Before").find((row) =>
      row.textContent.includes("Lit worker"),
    );
    expect(returnedWorker?.getAttribute("aria-pressed")).toBe("true");
    expect(returnedWorker?.parentElement?.getAttribute("data-lit")).toBe(
      "true",
    );
  });

  it("does not retry a transient computer failure until a new connection", async () => {
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      queryRetry: 2,
      server: [],
      computer: [],
      answer: () =>
        Promise.reject(rpcError("epic.listChatsDuringMigration", "RPC_ERROR")),
    });
    await waitFor(() => expect(task.computerChatsCalls()).toBe(1));
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(task.computerChatsCalls()).toBe(1);
    vi.useRealTimers();
    task.leave();
    task.comeBack();
    await waitFor(() => expect(screen.getByRole("progressbar")).toBeTruthy());
    expect(task.computerChatsCalls()).toBe(1);
    await task.drop();
    await task.reconnect({ state: "expected" }, NEXT_EPOCH);
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
  });

  it("drops computer names when the returned computer lacks the list method", async () => {
    const server = [
      ownChat({
        chatId: "server",
        createdAt: 0,
        parentChatId: null,
        title: "Server chat",
        archived: false,
      }),
    ];
    const local = computerChat({
      chatId: "local",
      createdAt: 1,
      parentChatId: null,
      role: { kind: "bot" },
      archived: false,
      title: "Local chat",
    });
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server,
      computer: [
        computerChat({
          chatId: "server",
          createdAt: 0,
          parentChatId: null,
          role: { kind: "bot" },
          archived: false,
          title: "Server chat",
        }),
        local,
      ],
    });
    await waitForRows(2);
    resetNegotiatedManifests();
    recordWholeChatListFixture(HOST_ID, BASE_COMPUTER_METHODS, 17);
    await task.drop();
    await task.reconnectFrame(
      parsed({
        kind: "permissionChanged",
        authorityEpoch: NEXT_EPOCH,
        securityEpoch: 2,
        permissionRole: "editor",
      }),
    );
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Server chat"]);
    expect(sideNames("After")).toEqual(["Server chat"]);
    expect(task.computerChatsCalls()).toBe(1);
  });

  it("waits for the new connection's status snapshot before asking the computer", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(1);

    await task.drop();
    await task.reconnectFrame(
      parsed({
        kind: "permissionChanged",
        authorityEpoch: NEXT_EPOCH,
        securityEpoch: 2,
        permissionRole: "editor",
      }),
    );
    expect(task.computerChatsCalls()).toBe(1);
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(screen.queryByText("1 bot")).toBeNull();

    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    expect(sideNames("Before")).toEqual(["Local bot"]);
  });

  it("asks again for a new session with the same connection, tries and failures", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    recordWholeChatListFixture(
      HOST_ID,
      [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
      17,
    );
    const task = await openTask({
      ...defaultTask(),
      epicId: TASK_ID,
      firstFrameIsMigration: true,
      cloudListAnswer: () => Promise.resolve(parsedCloud([])),
      computerChatsAnswer: () => Promise.resolve(computerAnswer(chats)),
    });
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() =>
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
    );
    await waitForRows(1);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(1);
    const before = task.rig.handle.store.getState();

    task.leave();
    task.comeBack();
    const replacement = await replaceWithExpectedSession(task, NEXT_EPOCH);
    const after = replacement.store.getState();
    expect(after.statusCycle).toBe(before.statusCycle);
    expect(after.ingestFenceIdentity).not.toBe(before.ingestFenceIdentity);

    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(2);
  });

  it("removes computer-only names when cloud authorization is lost", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);

    act(() => useAuthStore.setState({ status: "unverified" }));

    await waitForRows(0);
    expect(sideNames("Before")).toEqual([]);
    expect(sideNames("After")).toEqual([]);
    expect(screen.queryByText("Local bot")).toBeNull();
  });

  it("takes both lists away on access refusal and ignores the computer's next none answer", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [
        ownChat({
          chatId: "server-chat",
          createdAt: 0,
          parentChatId: null,
          title: "Server chat",
          archived: false,
        }),
      ],
      computer: chats,
    });
    await waitForRows(2);
    expect(task.computerChatsCalls()).toBe(1);
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    const failedServerRead = deferred<CloudListResponse>();
    task.setComputerChatsAnswer(() =>
      Promise.resolve({ kind: "none", reason: "access refused" }),
    );
    task.setCloudListAnswer(() => failedServerRead.promise);
    const observed = observeAddedName("Local bot");
    observed.start();
    const invalidation = task.queryClient.invalidateQueries({ queryKey });
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));
    expect(task.computerChatsCalls()).toBe(1);
    await act(async () => {
      failedServerRead.reject(rpcError("epic.listCloudChats", "FORBIDDEN"));
      await failedServerRead.promise.catch(() => undefined);
    });
    await invalidation;
    await waitForRows(0);
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    expect(observed.stop()).toBe(false);
    expect(sideNames("Before")).toEqual([]);
    expect(sideNames("After")).toEqual([]);
    expect(screen.queryByText("Local bot")).toBeNull();
  });

  it("re-asks the computer after the server list fails and restores its names without numbers", async () => {
    const first = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const next = deferred<ComputerChatsResponse>();
    const failedServerRead = deferred<CloudListResponse>();
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: first });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(1);
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    task.setComputerChatsAnswer(() => next.promise);
    task.setCloudListAnswer(() => failedServerRead.promise);
    const invalidation = task.queryClient.invalidateQueries({ queryKey });
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));
    expect(task.computerChatsCalls()).toBe(1);
    await act(async () => {
      failedServerRead.reject(rpcError("epic.listCloudChats", "RPC_ERROR"));
      await failedServerRead.promise.catch(() => undefined);
    });
    await invalidation;
    await waitForRows(0);
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    expect(sideNames("Before")).toEqual([]);
    expect(sideNames("After")).toEqual([]);
    await act(async () => {
      next.resolve(computerAnswer(first));
      await next.promise;
    });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    expect(task.computerChatsCalls()).toBe(2);
    expect(task.cloudListCalls()).toBe(2);
  });

  it("removes the former person's local names when the signed-in person changes", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Former person's bot",
      }),
    ];
    await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    const observed = observeAddedName("Former person's bot");
    observed.start();
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer-2", username: "viewer-2" },
      });
    });
    await waitForRows(0);
    expect(observed.stop()).toBe(false);
    expect(sideNames("Before")).toEqual([]);
    expect(sideNames("After")).toEqual([]);
  });

  it("does not draw the former person's held computer answer after sign-in changes", async () => {
    const pending = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
      answer: () => pending.promise,
    });
    expect(task.computerChatsCalls()).toBe(1);
    const observed = observeAddedName("Late former person's chat");
    observed.start();
    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: "viewer-2", username: "viewer-2" },
      }),
    );
    await waitForRows(0);
    await act(async () => {
      pending.resolve(
        computerAnswer([
          computerChat({
            chatId: "old-owner",
            createdAt: 1,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Late former person's chat",
          }),
        ]),
      );
      await pending.promise;
    });
    expect(observed.stop()).toBe(false);
    expect(sideNames("Before")).toEqual([]);
    expect(sideNames("After")).toEqual([]);
    expect(task.computerChatsCalls()).toBe(2);
  });

  it.each(["another task", "another person"] as const)(
    "ignores a held computer answer naming %s",
    async (mismatch) => {
      const pending = deferred<ComputerChatsResponse>();
      const task = await openWait({
        ...EMPTY_WAIT_OPTIONS,
        server: [],
        computer: [],
        answer: () => pending.promise,
      });
      const observed = observeAddedName("Mismatched answer chat");
      observed.start();
      const answer = computerAnswer([
        computerChat({
          chatId: "mismatched",
          createdAt: 1,
          parentChatId: null,
          role: { kind: "bot" },
          archived: false,
          title: "Mismatched answer chat",
        }),
      ]);
      await act(async () => {
        pending.resolve(
          mismatch === "another task"
            ? { ...answer, epicId: "other-task" }
            : { ...answer, ownerUserId: "other-person" },
        );
        await pending.promise;
      });
      await waitForRows(0);
      expect(observed.stop()).toBe(false);
      expect(sideNames("Before")).toEqual([]);
      expect(sideNames("After")).toEqual([]);
      expect(task.computerChatsCalls()).toBe(1);
    },
  );

  it("removes drawn names from the former computer when the selected computer changes", async () => {
    const old = [
      computerChat({
        chatId: "old",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Former computer chat",
      }),
    ];
    const next = deferred<ComputerChatsResponse>();
    const otherHostId = "selected-computer-with-drawn-answer";
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: old });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Former computer chat"]);
    recordWholeChatListFixture(
      otherHostId,
      [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
      17,
    );
    task.setComputerChatsAnswer(() => next.promise);
    await act(() => handleHostIds.set(task.rig.handle, otherHostId));
    await task.reconnect({ state: "expected" }, NEXT_EPOCH);
    await waitForRows(0);
    expect(sideNames("Before")).toEqual([]);
    expect(sideNames("After")).toEqual([]);
    const observed = observeAddedName("Former computer chat");
    observed.start();
    await act(async () => {
      next.resolve(
        computerAnswer([
          computerChat({
            chatId: "new",
            createdAt: 2,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "New computer chat",
          }),
        ]),
      );
      await next.promise;
    });
    expect(observed.stop()).toBe(false);
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["New computer chat"]);
    expect(sideNames("After")).toEqual(["New computer chat"]);
  });

  it("uses the selected computer answer and drops the former computer's late answer", async () => {
    const first = deferred<ComputerChatsResponse>();
    const second = deferred<ComputerChatsResponse>();
    const otherHostId = "selected-computer";
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
      answer: () => first.promise,
    });
    expect(task.computerChatsCalls()).toBe(1);
    recordWholeChatListFixture(
      otherHostId,
      [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
      17,
    );
    task.setComputerChatsAnswer(() => second.promise);
    await act(() => handleHostIds.set(task.rig.handle, otherHostId));
    await task.reconnect({ state: "expected" }, NEXT_EPOCH);
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    const observed = observeAddedName("Former computer chat");
    observed.start();
    await act(async () => {
      first.resolve(
        computerAnswer([
          computerChat({
            chatId: "old-computer",
            createdAt: 1,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Former computer chat",
          }),
        ]),
      );
      await first.promise;
    });
    expect(observed.stop()).toBe(false);
    await act(async () => {
      second.resolve(
        computerAnswer([
          computerChat({
            chatId: "selected",
            createdAt: 2,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Selected computer chat",
          }),
        ]),
      );
      await second.promise;
    });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Selected computer chat"]);
    expect(sideNames("After")).toEqual(["Selected computer chat"]);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(2);
  });

  it("drops a held answer from a previous opening after the task opens again", async () => {
    const first = deferred<ComputerChatsResponse>();
    const second = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
      answer: () => first.promise,
    });
    expect(task.computerChatsCalls()).toBe(1);
    task.setComputerChatsAnswer(() => second.promise);
    task.leave();
    task.comeBack();
    await waitFor(() => expect(task.computerChatsCalls()).toBe(2));
    await replaceWithExpectedSession(task, NEXT_EPOCH);
    await waitFor(() => expect(task.computerChatsCalls()).toBe(3));
    const observed = observeAddedName("Old opening chat");
    observed.start();
    await act(async () => {
      first.resolve(
        computerAnswer([
          computerChat({
            chatId: "old",
            createdAt: 1,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Old opening chat",
          }),
        ]),
      );
      await first.promise;
    });
    await waitForRows(0);
    expect(observed.stop()).toBe(false);
    await act(async () => {
      second.resolve(
        computerAnswer([
          computerChat({
            chatId: "new",
            createdAt: 1,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "New opening chat",
          }),
        ]),
      );
      await second.promise;
    });
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["New opening chat"]);
    expect(sideNames("After")).toEqual(["New opening chat"]);
  });

  it("clears already drawn names when the task opens again under the same id", async () => {
    const old = [
      computerChat({
        chatId: "old",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Old task chat",
      }),
    ];
    const next = deferred<ComputerChatsResponse>();
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: old });
    await waitForRows(1);
    await task.changeAccess(null, 1, "computer-wait-task-gone");
    await waitFor(() => expect(task.windowNode()).toBeNull());
    task.setComputerChatsAnswer(() => next.promise);
    const observed = observeAddedName("Old task chat");
    observed.start();
    await replaceWithExpectedSession(task, NEXT_EPOCH);
    await waitForRows(0);
    expect(sideNames("Before")).toEqual([]);
    expect(sideNames("After")).toEqual([]);
    await act(async () => {
      next.resolve(
        computerAnswer([
          computerChat({
            chatId: "new",
            createdAt: 2,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "New task chat",
          }),
        ]),
      );
      await next.promise;
    });
    expect(observed.stop()).toBe(false);
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["New task chat"]);
    expect(sideNames("After")).toEqual(["New task chat"]);
  });

  it("keeps deleted local chats out until deletion is cancelled", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Deleted on computer",
      }),
    ];
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    let token = "";
    act(() => {
      token = beginCloudChatDeletion({
        taskId: task.epicId,
        ownerUserId: "lesson-viewer",
        ownerHostId: HOST_ID,
        chatId: "bot",
      });
    });
    await waitForRows(0);
    act(() => settleCloudChatDeletion(token, false));
    await waitForRows(1);
    expect(sideNames("Before")).toEqual(["Deleted on computer"]);
    expect(sideNames("After")).toEqual(["Deleted on computer"]);
  });

  it("keeps the certain computer roles while the lesson waits for the task chat list", async () => {
    const bot = computerChat({
      chatId: "bot",
      createdAt: 1,
      parentChatId: null,
      role: { kind: "bot" },
      archived: false,
      title: "Local bot",
    });
    const pendingList = deferred<ListResponse>();
    recordWholeChatListFixture(
      HOST_ID,
      [...BASE_COMPUTER_METHODS, "epic.listChatsDuringMigration"],
      17,
    );
    const task = await openTask({
      ...defaultTask(),
      epicId: TASK_ID,
      listAnswer: () => pendingList.promise,
      cloudListAnswer: () => Promise.resolve(parsedCloud([])),
      computerChatsAnswer: () => Promise.resolve(computerAnswer([bot])),
    });
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() =>
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
    );
    await waitForRows(1);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(1);

    const waitWindow = task.windowNode();
    act(() =>
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      }),
    );
    await task.say(
      { state: "due", migratedAt: 87, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    expect(task.rig.handle.store.getState().migration.status).toBe("idle");
    expect(task.rig.handle.store.getState().hasCurrentStatusSnapshot).toBe(
      true,
    );
    await waitFor(() => expect(task.listCalls()).toBe(1));
    expect(task.windowNode()).toBe(waitWindow);
    expect(screen.queryByRole("heading", { name: "Now" })).toBeNull();
    expect(sideNames("Before")).toEqual(["Local bot"]);
    expect(sideNames("After")).toEqual(["Local bot"]);
    await waitForCounts("1 chat", "1 bot");
    expect(task.computerChatsCalls()).toBe(1);
    expect(task.listCalls()).toBe(1);
  });

  it("ignores an answer after the lesson has taken over", async () => {
    const pending = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
      answer: () => pending.promise,
    });
    await handOverToLesson(task, [], "computer-wait-due");
    const observed = observeAddedName("Too late computer answer");
    observed.start();
    await act(async () => {
      pending.resolve(
        computerAnswer([
          computerChat({
            chatId: "late",
            createdAt: 1,
            parentChatId: null,
            role: { kind: "bot" },
            archived: false,
            title: "Too late computer answer",
          }),
        ]),
      );
      await pending.promise;
    });
    expect(observed.stop()).toBe(false);
  });

  it("keeps progress, failure, Retry and the lesson working while the computer never answers", async () => {
    const pending = deferred<ComputerChatsResponse>();
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server: [],
      computer: [],
      answer: () => pending.promise,
    });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(task.computerChatsCalls()).toBe(1);
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(task.retries()).toHaveLength(1));
    await act(async () => {
      task.retries()[0].accept();
      await task.rig.handle.flush();
    });
    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
      }),
    );
    expect(screen.getByRole("progressbar")).toBeTruthy();
    await handOverToLesson(task, [], "computer-wait-due-without-answer");
    expect(screen.getByRole("heading", { name: "Now" })).toBeTruthy();
    expect(task.computerChatsCalls()).toBe(2);
  });

  it("uses lesson role wording for a certain computer chat with no lesson role and keeps it lit", async () => {
    const computer = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
      computerChat({
        chatId: "worker",
        createdAt: 2,
        parentChatId: "bot",
        role: { kind: "agent" },
        archived: false,
        title: "Local worker",
      }),
    ];
    const server = computer.map(
      ({ chatId, createdAt, parentChatId, title, archived }) =>
        ownChat({ chatId, createdAt, parentChatId, title, archived }),
    );
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, server, computer });
    await waitForRows(2);
    const beforeGroups = screen.getAllByRole("group", { name: "Before" });
    const before = beforeGroups.at(0);
    if (before === undefined)
      throw new Error("the Before group was not rendered");
    const selected = within(before).getByRole("button", {
      name: "Local worker",
    });
    fireEvent.click(selected);
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    const records = server.map((row) =>
      recordFor({ ...row, isArchived: false }),
    );
    await handOverToLesson(task, records, "computer-wait-role-unknown-now");
    const nowGroups = screen.getAllByRole("group", { name: "Now" });
    const now = nowGroups.at(0);
    if (now === undefined) throw new Error("the Now group was not rendered");
    const selectedNow = within(now).getByRole("button", {
      name: /Local worker/,
    });
    expect(selectedNow.getAttribute("aria-pressed")).toBe("true");
    expect(selectedNow.textContent).toContain("Not updated yet");
    expect(selectedNow.parentElement?.getAttribute("data-lit")).toBe("true");
  });

  it("keeps the failed wait browsable, lit on both sides, and without drag controls", async () => {
    const chats = boardChats();
    const server = chats
      .slice(0, 5)
      .map(({ chatId, createdAt, parentChatId, title }) =>
        ownChat({ chatId, createdAt, parentChatId, title, archived: false }),
      );
    const task = await openWait({
      ...EMPTY_WAIT_OPTIONS,
      server,
      computer: chats,
    });
    await waitForRows(9);
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).toBeTruthy();
    const before = screen.getAllByRole("group", { name: "Before" })[0];
    const after = screen.getAllByRole("group", { name: "After" })[0];
    const beforeWorker = within(before).getByRole("button", {
      name: "Webhook tests",
    });
    fireEvent.click(beforeWorker);
    expect(
      within(after)
        .getByRole("button", { name: "3 workers" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    const afterWorker = within(after).getByRole("button", {
      name: "Webhook tests",
    });
    expect(beforeWorker.getAttribute("aria-pressed")).toBe("true");
    expect(afterWorker.getAttribute("aria-pressed")).toBe("true");
    expect(beforeWorker.parentElement?.getAttribute("data-lit")).toBe("true");
    expect(afterWorker.parentElement?.getAttribute("data-lit")).toBe("true");
    expect(beforeWorker.getAttribute("data-old-row")).toBe("webhook-tests");
    expect(before.querySelectorAll('[draggable="true"]')).toHaveLength(0);
    expect(after.querySelectorAll('[draggable="true"]')).toHaveLength(0);
    expect(task.computerChatsCalls()).toBe(1);
    expect(task.cloudListCalls()).toBe(1);
  });

  it("does not poll the computer during a long wait", async () => {
    const chats = [
      computerChat({
        chatId: "bot",
        createdAt: 1,
        parentChatId: null,
        role: { kind: "bot" },
        archived: false,
        title: "Local bot",
      }),
    ];
    const task = await openWait({ ...EMPTY_WAIT_OPTIONS, computer: chats });
    await waitForRows(1);
    const computerCalls = task.computerChatsCalls();
    const cloudCalls = task.cloudListCalls();
    task.leave();
    vi.useFakeTimers();
    task.comeBack();
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1_000);
    });
    expect(task.computerChatsCalls()).toBe(computerCalls);
    expect(task.cloudListCalls()).toBe(cloudCalls);
    expect(computerCalls).toBe(1);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});
