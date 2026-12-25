import "../../task/__tests__/storage";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type {
  ChatNotificationPayload,
  NotificationPayload,
} from "@/lib/notifications/payload";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { useSandboxesPageStore } from "@/stores/sandboxes/sandboxes-page-store";
import { useWorktreeCleanupViewStore } from "@/stores/settings/worktree-cleanup-view-store";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { beforeEach, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../client";
import type { HostsSnapshot } from "../../../live/directory/hosts";
import { openArtifact } from "../../resources/artifacts/open";
import type { Navigator } from "../../shell/navigator";
import { openMoveRequest } from "../../task/move/MoveRequest";
import { openBrowser } from "../../tools/browser/open";
import { openMessageReview } from "../../review/MessageReview";
import { canOpen, isStranded, openNotice, type NoticeOrigin } from "../open";

vi.mock("../../resources/artifacts/open", () => ({ openArtifact: vi.fn() }));
const viewed = vi.hoisted(() => ({ set: vi.fn() }));
vi.mock("../../settings/machine/fleet", () => ({
  fleetOf: () => ({ viewed }),
}));
vi.mock("../../task/move/MoveRequest", () => ({ openMoveRequest: vi.fn() }));
vi.mock("../../review/MessageReview", () => ({ openMessageReview: vi.fn() }));
vi.mock("../../tools/browser/open", () => ({ openBrowser: vi.fn() }));
vi.mock("../../tools/terminal/TerminalScreen", () => ({
  openTerminal: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function navigator() {
  return {
    home: vi.fn(),
    openHomePage: vi.fn(),
    newTask: vi.fn(),
    newFactory: vi.fn(),
    openTask: vi.fn(),
    openChat: vi.fn(),
    openChatId: vi.fn(),
    openPanel: vi.fn(),
    openPanelScreen: vi.fn(),
    newChat: vi.fn(),
    editChat: vi.fn(),
    closeTask: vi.fn(),
    openDrawer: vi.fn(),
    openHistory: vi.fn(),
    openNotifications: vi.fn(),
    openSearch: vi.fn(),
    openSettings: vi.fn(),
    switchComputer: vi.fn(),
    signOut: vi.fn(),
    push: vi.fn(),
    pushRoot: vi.fn(),
    present: vi.fn(),
    back: vi.fn(),
    dismissAll: vi.fn(),
  } satisfies Navigator;
}

const computer: ComputerClient = {
  account: null,
  pool: () => null,
  copies: () => null,
  name: "Computer",
  remote: {
    session: { sendUnary: vi.fn() },
    streamClient: new FakeStreamClient(true),
    hostId: "serving",
    userId: "user",
    signal: new AbortController().signal,
    unaryVersion: () => null,
    connection: {
      get: () => ({ state: "connected", since: 0, refusal: null }),
      subscribe: () => () => undefined,
      retry: () => undefined,
    },
  },
  tasks: () => Promise.resolve([]),
  chats: () => Promise.resolve([]),
  open: () => {
    throw new Error("No chat is opened here.");
  },
  dispose: () => undefined,
};

const origin: NoticeOrigin = {
  computer,
  originHostId: "origin",
  taskOf: (id) => ({ id, title: "Task" }),
};

it("lands a chat on the most exact row the notice names", () => {
  const go = navigator();
  let payload: ChatNotificationPayload = {
    kind: "chat",
    epicId: "task",
    chatId: "chat",
    requestBlockId: "request-block",
    requestId: "request",
    personReply: { blockId: "reply" },
    scrollToEnd: true,
    eventId: "event",
    messageId: "message",
  };
  const jump = () => {
    openNotice(go, payload, origin);
    return go.openChatId.mock.lastCall?.[2];
  };
  expect(jump()).toEqual({
    jump: { kind: "block", blockId: "request-block" },
  });
  payload = { ...payload, requestBlockId: undefined };
  expect(jump()).toEqual({ jump: { kind: "request", requestId: "request" } });
  payload = { ...payload, requestId: undefined };
  expect(jump()).toEqual({ jump: { kind: "block", blockId: "reply" } });
  payload = { ...payload, personReply: {} };
  expect(jump()).toEqual({ jump: { kind: "end" } });
  payload = { ...payload, scrollToEnd: undefined };
  expect(jump()).toEqual({ jump: { kind: "event", eventId: "event" } });
  payload = { ...payload, eventId: undefined };
  expect(jump()).toEqual({ jump: { kind: "message", messageId: "message" } });
  payload = { ...payload, messageId: undefined };
  expect(jump()).toEqual({ jump: { kind: "end" } });
  payload = { ...payload, personReply: undefined };
  expect(jump()).toBeNull();
});

it("opens an artifact's task first, then the artifact at its thread", () => {
  const go = navigator();
  openNotice(
    go,
    { kind: "artifact", epicId: "task", artifactId: "a", threadId: "thread" },
    origin,
  );
  expect(openArtifact).toHaveBeenCalledWith(
    go,
    { id: "task", title: "Task" },
    { artifactId: "a", threadId: "thread" },
  );
  expect(go.openTask).toHaveBeenCalledBefore(vi.mocked(openArtifact));
});

const browser: NotificationPayload = {
  kind: "browserSession",
  epicId: "task",
  sessionId: "session",
  tabId: "tab",
  requestingChatId: undefined,
};

it("opens a browser tab on the computer it happened on", () => {
  const go = navigator();
  openNotice(go, browser, origin);
  expect(openBrowser).toHaveBeenCalledWith(go, "Browser", {
    computer,
    taskId: "task",
    hostId: "origin",
    sessionId: "session",
    tabId: "tab",
  });
  expect(go.openPanelScreen).not.toHaveBeenCalled();
});

it("opens the Browsers panel when the computer is not known", () => {
  const go = navigator();
  openNotice(go, browser, { ...origin, originHostId: null });
  expect(openBrowser).not.toHaveBeenCalled();
  expect(go.openPanelScreen).toHaveBeenCalledWith(
    { id: "task", title: "Task" },
    "browsers",
  );
});

const moveRequest: NotificationPayload = {
  kind: "taskMoveRequest",
  epicId: "task",
  moveId: "move",
};

it("opens a move request's task first, then the request", () => {
  const go = navigator();
  openNotice(go, moveRequest, origin);
  expect(openMoveRequest).toHaveBeenCalledWith(go, computer, "task", "move");
  expect(go.openTask).toHaveBeenCalledBefore(vi.mocked(openMoveRequest));
});

it("opens only the task of a move request without a connected computer", () => {
  const go = navigator();
  openNotice(go, moveRequest, { ...origin, computer: null });
  expect(go.openTask).toHaveBeenCalledWith({ id: "task", title: "Task" });
  expect(openMoveRequest).not.toHaveBeenCalled();
});

it("asks Sandboxes for the setup before opening it", () => {
  const go = navigator();
  go.openSettings.mockImplementationOnce(() => {
    expect(useSandboxesPageStore.getState().requestedConfiguration).toEqual({
      kind: "setup",
      environmentId: "env",
      anchor: "row",
    });
  });
  openNotice(
    go,
    { kind: "sandboxSetup", environmentId: "env", anchor: "row" },
    origin,
  );
  expect(go.openSettings).toHaveBeenCalledWith("sandboxes");
});

it.each([
  ["on a connected computer", computer, [["origin"]]],
  ["without a computer", null, []],
])("opens a cleanup run %s", (_, connected, hosts) => {
  useWorktreeCleanupViewStore.setState({
    view: "settings",
    focusedRunId: null,
  });
  const go = navigator();
  go.openSettings.mockImplementationOnce(() => {
    expect(useWorktreeCleanupViewStore.getState()).toMatchObject({
      view: "cleanupHistory",
      focusedRunId: "run",
    });
    expect(viewed.set.mock.calls).toEqual(hosts);
  });
  openNotice(
    go,
    {
      kind: "hostSurface",
      surface: "worktreeSettings",
      view: "cleanupHistory",
      focus: { resourceId: "run" },
      hostId: "origin",
    },
    { ...origin, computer: connected },
  );
  expect(go.openSettings).toHaveBeenCalledWith("worktrees");
});

it("opens the message queue of the notice's environment", () => {
  const go = navigator();
  openNotice(go, { kind: "a2aReviewQueue", environmentId: "env" }, origin);
  expect(openMessageReview).toHaveBeenCalledWith(go, "env");
});

it("cannot open a chat kept in a bot's own container", () => {
  const chat = (epicId: string): NotificationPayload => ({
    kind: "chat",
    epicId,
    chatId: "chat",
  });
  expect(canOpen(chat(`bot_${"0".repeat(26)}`))).toBe(false);
  expect(canOpen(chat("task"))).toBe(true);
});

const row: MergedNotificationRow = {
  feedId: "row",
  source: "host",
  sourceId: "row",
  createdAt: 1,
  readAt: null,
  title: "Approval",
  body: "",
  payload: {
    kind: "approval",
    epicId: "task",
    chatId: "chat",
    approvalId: "approval",
    sessionId: undefined,
    artifactId: undefined,
  },
  hostKind: null,
  appLocalKind: null,
  severity: "needs_action",
  outcome: null,
  resolvedAt: null,
  sourceRef: null,
  originHostId: "origin",
  category: "task",
};

const listed: HostsSnapshot = {
  hosts: [],
  status: "ready",
  sandboxes: "read",
  servingHostId: "serving",
  viewerId: "user",
};

it("strands a prompt whose computer is gone, once the list is read", () => {
  expect(isStranded(row, listed)).toBe(true);
  expect(isStranded(row, { ...listed, status: "loading" })).toBe(false);
  expect(isStranded(row, { ...listed, status: "failed" })).toBe(false);
  expect(isStranded(row, { ...listed, servingHostId: "origin" })).toBe(false);
});

it("strands a prompt whose computer is offline, and no other notice", () => {
  const offline: HostsSnapshot = {
    ...listed,
    hosts: [
      hostScopeOptionFixture({
        hostId: "origin",
        entry: {
          hostId: "origin",
          label: "Origin",
          kind: "local",
          websocketUrl: null,
          version: null,
          transportDialability: "not-dialable",
        },
      }),
    ],
  };
  expect(isStranded(row, offline)).toBe(true);
  expect(isStranded({ ...row, payload: null }, offline)).toBe(false);
});
