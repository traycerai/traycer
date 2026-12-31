/**
 * An "Open in Traycer" link as the shell delivers it, on the notification-press
 * channel, through the real bridge and the real activation hook. Only the
 * router and the computer that answers the cloud reads are stood in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ChatLink,
  TaskLink,
} from "@traycer-clients/shared/platform/chat-link";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { GetChatTitleResponse } from "@traycer/protocol/host/epic/cloud-chat";
import { NotificationFocusBridge } from "@/components/layout/bridges/notification-focus-bridge";
import { takeChatLinkRequest } from "@/lib/chat-link-requests";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
  standControllerOnAPage,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNotificationEventsStore } from "@/stores/notifications/notification-events-store";
import { useNotificationOpeningStore } from "@/stores/notifications/notification-opening-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

interface Navigation {
  readonly replace: boolean;
  readonly params: { readonly epicId: string } | undefined;
  readonly search:
    | {
        readonly focusArtifactId: string | undefined;
        readonly focusedAt: number | undefined;
      }
    | undefined;
}

const seams = vi.hoisted(() => ({
  navigate: vi.fn<(options: Navigation) => void>(),
  binding: null as { readonly hostClient: unknown } | null,
}));

vi.mock("@tanstack/react-router", async (importActual) => ({
  ...(await importActual<typeof import("@tanstack/react-router")>()),
  useNavigate: () => seams.navigate,
}));
vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useHostBinding: () => seams.binding,
}));
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => null,
  useNotificationResolveHost: () => ({ hostId: null, client: null }),
}));

const EPIC_ID = "550e8400-e29b-41d4-a716-446655440000";
const BOT_CHAT_ID = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const CHAT_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OTHER_CHAT_ID = "9b2e1c34-5f6a-4b7c-8d9e-0a1b2c3d4e5f";
const REFUSAL = "This chat was deleted, or you don't have access to it.";
/** How long a link waits for the cloud before it opens the chat anyway. */
const WAIT_MS = 5_000;

const FOUND: GetChatTitleResponse = { chat: { title: "Fix the build" } };
const REFUSED: GetChatTitleResponse = { chat: null };

type TitleAnswer = GetChatTitleResponse | Promise<GetChatTitleResponse>;

const askTitle = vi.fn<(chatId: string) => TitleAnswer>();
const askTaskHosts = vi.fn<(taskId: string) => { readonly hosts: [] }>();
let messenger: MockHostMessenger<HostRpcRegistry>;

const TASK_LINK: TaskLink = { kind: "taskLink", epicId: EPIC_ID };

function chatLink(chatId: string): ChatLink {
  return {
    kind: "chatLink",
    epicId: EPIC_ID,
    botChatId: BOT_CHAT_ID,
    chatId,
  };
}

/** A press as the shell reports it; the payload crosses as plain data. */
function press(payload: unknown): void {
  act(() => {
    useNotificationEventsStore
      .getState()
      .recordClick(JSON.parse(JSON.stringify(payload)));
  });
}

async function elapse(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

function signIn(userId: string): void {
  act(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId, userName: "Viewer", email: "viewer@example.com" },
        { userId, username: "Viewer" },
        [],
      );
  });
}

/** The tasks opened and the chat each was focused on. */
function opened(): readonly string[] {
  return seams.navigate.mock.calls
    .filter(([options]) => !options.replace)
    .map(
      ([options]) =>
        `${options.params?.epicId} on ${options.search?.focusArtifactId}`,
    );
}

function requests(): readonly unknown[] {
  return messenger.calls.map((call) => [call.method, call.params]);
}

function titleRequest(chatId: string): unknown {
  return ["epic.getChatTitle", { taskId: EPIC_ID, chatId }];
}

const OPENED_CHAT = `${EPIC_ID} on ${CHAT_ID}`;

/** Whether the task, opened on `chatId`, knows a link asked for it. */
function openedAsLink(chatId: string): boolean {
  const focusedAt = seams.navigate.mock.calls
    .map(([options]) => options.search)
    .find((search) => search?.focusArtifactId === chatId)?.focusedAt;
  return takeChatLinkRequest({ epicId: EPIC_ID, chatId, focusedAt });
}

describe("opening the chat of a link", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetTabNavigationControllerForTesting();
    publishModalApi();
    standControllerOnAPage();
    signIn("viewer-1");
    useOnboardingStore.setState({ completedAt: 1 });
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
      canvasByTabId: {},
    });
    useNotificationEventsStore.getState().clear();
    useNotificationOpeningStore.setState({ feedId: null });
    useNotificationsPopoverStore.getState().setOpen(false);
    seams.navigate.mockReset();
    askTitle.mockReset();
    askTitle.mockReturnValue(FOUND);
    askTaskHosts.mockReset();
    askTaskHosts.mockReturnValue({ hosts: [] });
    const queryClient = new QueryClient();
    let requestSeq = 0;
    messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `chat-link-${++requestSeq}`,
      handlers: {
        "epic.getChatTitle": (params) => askTitle(params.chatId),
        "epic.listTaskHosts": (params) => askTaskHosts(params.taskId),
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      messenger,
      findHostById: () => mockLocalHostEntry,
    });
    client.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    seams.binding = { hostClient: client };
    const { hostId } = mockLocalHostEntry;
    mountTestSelectionAuthority({
      hosts: [{ hostId, kind: "local", teamOwned: false, route: "direct" }],
      localHostId: hostId,
      readyComputers: [hostId],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <NotificationFocusBridge />
      </QueryClientProvider>,
    );
  });

  afterEach(() => {
    cleanup();
    clearModalApi();
    useNotificationEventsStore.getState().clear();
    useAuthStore.getState().setSignedOut();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ["a chat of the bot", CHAT_ID, [BOT_CHAT_ID, CHAT_ID]],
    ["the bot's own chat", BOT_CHAT_ID, [BOT_CHAT_ID]],
  ])(
    "opens %s in its task after only reading what the link names",
    async (_label, chatId, read) => {
      press(chatLink(chatId));
      await elapse(WAIT_MS);

      expect(opened()).toEqual([`${EPIC_ID} on ${chatId}`]);
      expect(openedAsLink(chatId)).toBe(true);
      expect(requests()).toEqual(read.map(titleRequest));
    },
  );

  it("freshly checks and opens a task link", async () => {
    press(TASK_LINK);
    await elapse(0);
    press(TASK_LINK);
    await elapse(0);

    expect(askTaskHosts.mock.calls).toEqual([[EPIC_ID], [EPIC_ID]]);
    expect(opened()).toEqual([
      `${EPIC_ID} on undefined`,
      `${EPIC_ID} on undefined`,
    ]);
  });

  it("keeps ordinary task routing when the access check cannot connect", async () => {
    askTaskHosts.mockImplementation(() => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "Unavailable",
        requestId: "task-link",
        method: "epic.listTaskHosts",
        fatalDetails: null,
      });
    });

    press(TASK_LINK);
    await elapse(0);

    expect(opened()).toEqual([`${EPIC_ID} on undefined`]);
  });

  it("shows the invitation refusal only for a bare FORBIDDEN answer", async () => {
    const told = vi.spyOn(toast, "info");
    askTaskHosts.mockImplementation(() => {
      throw new HostRpcError({
        code: "FORBIDDEN",
        message: "Forbidden",
        requestId: "task-link",
        method: "epic.listTaskHosts",
        fatalDetails: null,
      });
    });

    press(TASK_LINK);
    await elapse(0);

    expect(told.mock.calls.map(([message]) => message)).toEqual([
      "This task isn’t available",
    ]);
    expect(opened()).toEqual([]);
  });

  it.each([
    ["the bot", [BOT_CHAT_ID]],
    ["the chat", [CHAT_ID]],
    ["both", [BOT_CHAT_ID, CHAT_ID]],
  ])(
    "says there is no access, and opens nothing, when the cloud refuses %s",
    async (_label, refused) => {
      const told = vi.spyOn(toast, "info");
      askTitle.mockImplementation((chatId) =>
        refused.includes(chatId) ? REFUSED : FOUND,
      );

      press(chatLink(CHAT_ID));
      await elapse(WAIT_MS);

      expect(told.mock.calls.map(([message]) => message)).toEqual([REFUSAL]);
      expect(opened()).toEqual([]);
    },
  );

  it.each([
    ["signed out", "viewer-1"],
    ["signed out, after it was pressed under another account", "viewer-2"],
  ])("holds a link while %s and opens it after sign-in", async (_label, by) => {
    // The tour keeps a link pressed under another account waiting until that
    // account is gone.
    if (by !== "viewer-1") {
      signIn(by);
      act(() => {
        useOnboardingStore.setState({ completedAt: null });
      });
      press(chatLink(CHAT_ID));
      act(() => {
        useAuthStore.getState().setSignedOut();
      });
    } else {
      act(() => {
        useAuthStore.getState().setSignedOut();
      });
      press(chatLink(CHAT_ID));
    }
    await elapse(WAIT_MS * 2);
    expect(requests()).toEqual([]);
    expect(opened()).toEqual([]);

    act(() => {
      useOnboardingStore.setState({ completedAt: 1 });
    });
    signIn("viewer-1");
    await elapse(WAIT_MS);

    expect(opened()).toEqual([OPENED_CHAT]);
  });

  it("holds a link until the first-run tour is finished", async () => {
    act(() => {
      useOnboardingStore.setState({ completedAt: null });
    });

    press(chatLink(CHAT_ID));
    await elapse(WAIT_MS * 2);
    expect(requests()).toEqual([]);
    expect(opened()).toEqual([]);

    act(() => {
      useOnboardingStore.getState().complete();
    });
    await elapse(WAIT_MS);

    expect(opened()).toEqual([OPENED_CHAT]);
  });

  it("holds a task link until the first-run tour is finished", async () => {
    act(() => {
      useOnboardingStore.setState({ completedAt: null });
    });

    press(TASK_LINK);
    await elapse(WAIT_MS * 2);
    expect(askTaskHosts).not.toHaveBeenCalled();
    expect(opened()).toEqual([]);

    act(() => {
      useOnboardingStore.getState().complete();
    });
    await elapse(0);

    expect(askTaskHosts.mock.calls).toEqual([[EPIC_ID]]);
    expect(opened()).toEqual([`${EPIC_ID} on undefined`]);
  });

  it("opens the chat once the cloud has said nothing for five seconds", async () => {
    askTitle.mockReturnValue(new Promise(() => undefined));

    press(chatLink(CHAT_ID));
    await elapse(WAIT_MS - 1);
    expect(opened()).toEqual([]);

    await elapse(1);
    expect(opened()).toEqual([OPENED_CHAT]);
  });

  it("opens the chat when the read fails", async () => {
    askTitle.mockImplementation(() => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "Unknown method",
        requestId: "chat-link",
        method: "epic.getChatTitle",
        fatalDetails: null,
      });
    });

    press(chatLink(CHAT_ID));
    await elapse(WAIT_MS - 1);

    expect(opened()).toEqual([OPENED_CHAT]);
  });

  it.each([
    [
      "a second link",
      chatLink(OTHER_CHAT_ID),
      `${EPIC_ID} on ${OTHER_CHAT_ID}`,
    ],
    ["a task link", TASK_LINK, `${EPIC_ID} on undefined`],
    [
      "a notification",
      { kind: "chat", epicId: "epic-other", chatId: "chat-other" },
      "epic-other on chat-other",
    ],
  ])(
    "opens nothing for a link when %s is pressed before its answer",
    async (_label, next, nextOpened) => {
      const answer = Promise.withResolvers<GetChatTitleResponse>();
      askTitle.mockImplementation((chatId) =>
        chatId === CHAT_ID ? answer.promise : FOUND,
      );
      press(chatLink(CHAT_ID));
      await elapse(1);

      press(next);
      await elapse(1);
      answer.resolve(FOUND);
      await elapse(WAIT_MS);

      expect(opened()).toEqual([nextOpened]);
    },
  );

  it("treats a payload that only looks like a link as any unknown press", async () => {
    press({ ...chatLink(CHAT_ID), chatId: "chat-1" });
    await elapse(WAIT_MS);

    expect(useNotificationsPopoverStore.getState().open).toBe(true);
    expect(requests()).toEqual([]);
    expect(opened()).toEqual([]);
  });
});
