import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
  type BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { BotServiceNeeds } from "@/components/epic-canvas/bot-service-needs";
import { SLACK_SERVICE } from "@/components/epic-canvas/__tests__/chat-service-fixture";
import {
  BOT,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useEpicWaitingReasons } from "@/hooks/epic/use-epic-activity-status";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useBotServiceNeedsStore } from "@/stores/task-bots/bot-service-needs-store";
import { usePausedServicesStore } from "@/stores/task-bots/paused-services-store";

const TASKS = [BOT.taskId];

/** The server's chat-services route, behind the app's own HTTP client. */
class ServicesServer implements BotConnectorSettingsClient {
  unread = false;
  reads = 0;
  status = 200;
  service: ChatService = SLACK_SERVICE;
  identity: BotConnectorSignIn = {
    identity: "user-1",
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.identity;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    return botConnectorSettingsViaHttp(
      "https://server.traycer.test",
      "token",
      null,
      () => {
        this.reads += 1;
        return Promise.resolve({
          status: this.status,
          text: JSON.stringify({
            bots: [
              {
                botOwnerKey: BOT.botOwnerKey,
                botChatId: BOT.botChatId,
                services: this.unread ? [] : [this.service],
                failed: this.unread ? ["slack"] : undefined,
              },
            ],
          }),
        });
      },
      request,
    );
  }
}

let queryClient: QueryClient;
let server: ServicesServer;
let runnerHost: MockRunnerHost;

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = createAppQueryClient();
  server = new ServicesServer();
  runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  signOut();
  useBotServiceNeedsStore.setState({ byTask: new Map() });
  usePausedServicesStore.setState({ byTask: new Map() });
  vi.useRealTimers();
});

/** The open task, and what a list of tasks reads of it. */
function openTask() {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={runnerHost}>
        <BotConnectorSettingsClientContext value={server}>
          <BotServiceNeeds epicId={BOT.taskId} />
          {props.children}
        </BotConnectorSettingsClientContext>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  return renderHook(() => useEpicWaitingReasons(TASKS), { wrapper });
}

/** Moves the fake clock, with the reads it lets through. */
async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

async function answered(): Promise<void> {
  await advance(0);
}

function paused() {
  return usePausedServicesStore.getState().byTask.get(BOT.taskId);
}

const PAUSED: ChatService = {
  ...SLACK_SERVICE,
  pausedSince: "2026-12-25T15:14:00.000Z",
};

function needs() {
  return useBotServiceNeedsStore.getState().byTask.get(BOT.taskId);
}

describe("BotServiceNeeds", () => {
  it("files Jira permission needs under Atlassian, whose row the chat draws", async () => {
    server.service = {
      ...SLACK_SERVICE,
      provider: "jira",
      permissions: "refused",
    };
    openTask();
    await answered();

    expect(needs()?.map(({ provider }) => provider)).toEqual(["atlassian"]);
  });

  it.each<{
    readonly when: string;
    readonly answer: Pick<ChatService, "permissions" | "canEdit">;
  }>([
    {
      when: "the service refused its permissions",
      answer: { permissions: "refused", canEdit: undefined },
    },
    {
      when: "its permissions have to be asked for",
      answer: {
        permissions: "needs_request",
        canEdit: undefined,
      },
    },
  ])("has the task wait on a person when $when", async (row) => {
    server.service = { ...SLACK_SERVICE, ...row.answer };
    const { result } = openTask();
    await answered();

    expect(needs()).toEqual([
      {
        epicId: BOT.taskId,
        chatId: BOT.botChatId,
        provider: "slack",
        reason: "permissions",
      },
    ]);
    expect(result.current.get(BOT.taskId)).toBe("approval");
  });

  it.each([true, false])(
    "leaves a removed service alone when canEdit is %s",
    async (canEdit) => {
      server.service = { ...SLACK_SERVICE, removed: true, canEdit };
      const { result } = openTask();
      await answered();

      expect(needs()).toBeUndefined();
      expect(result.current.has(BOT.taskId)).toBe(false);
    },
  );

  it("keeps Discord permissions when that service also reports removal", async () => {
    server.service = {
      ...SLACK_SERVICE,
      provider: "discord",
      removed: true,
      permissions: "refused",
    };
    const { result } = openTask();
    await answered();

    expect(needs()?.map(({ reason }) => reason)).toEqual(["permissions"]);
    expect(result.current.get(BOT.taskId)).toBe("approval");
  });

  it.each<{
    readonly when: string;
    readonly status: number;
    readonly permissions: ChatService["permissions"];
    readonly canEdit: ChatService["canEdit"];
  }>([
    {
      when: "the new permissions are already asked for",
      status: 200,
      permissions: "requested",
      canEdit: undefined,
    },
    {
      when: "the service wants nothing",
      status: 200,
      permissions: null,
      canEdit: undefined,
    },
    // The body would name a need, were the status not read first.
    {
      when: "the server has no route",
      status: 404,
      permissions: "refused",
      canEdit: undefined,
    },
    {
      when: "this person may not ask for the permissions",
      status: 200,
      permissions: "needs_request",
      canEdit: false,
    },
  ])("leaves the task alone when $when", async (row) => {
    server.status = row.status;
    server.service = {
      ...SLACK_SERVICE,
      permissions: row.permissions,
      canEdit: row.canEdit,
    };
    const { result } = openTask();
    await answered();

    expect(server.reads).toBe(1);
    expect(needs()).toBeUndefined();
    expect(result.current.has(BOT.taskId)).toBe(false);
  });

  it("stops the task waiting once a later read finds nothing wanted", async () => {
    server.service = { ...SLACK_SERVICE, permissions: "refused" };
    const { result } = openTask();
    await answered();
    expect(result.current.get(BOT.taskId)).toBe("approval");

    server.service = SLACK_SERVICE;
    await act(() => queryClient.invalidateQueries());
    await answered();

    expect(result.current.has(BOT.taskId)).toBe(false);
  });

  it("names the service that holds a bot's messages back, and asks nothing of a person", async () => {
    server.service = PAUSED;
    const { result } = openTask();
    await answered();

    expect(server.reads).toBe(1);
    expect(paused()).toEqual(new Map([[BOT.botChatId, "Slack"]]));
    expect(needs()).toBeUndefined();
    expect(result.current.has(BOT.taskId)).toBe(false);
  });

  it("reads each minute while paused, and no more once it has ended", async () => {
    server.service = PAUSED;
    openTask();
    await answered();

    server.service = SLACK_SERVICE;
    await advance(59_000);
    expect(server.reads).toBe(1);
    await advance(1_000);
    expect(server.reads).toBe(2);
    // The app hears of an answer on the timer turn after it.
    await advance(1);
    expect(paused()).toBeUndefined();

    await advance(10 * 60_000);
    expect(server.reads).toBe(2);
  });

  it("keeps the need and polls the pause across partial replies until Slack answers", async () => {
    server.service = { ...PAUSED, permissions: "needs_request" };
    openTask();
    await answered();
    server.unread = true;
    for (const reads of [2, 3]) {
      await advance(60_001);
      expect(server.reads).toBe(reads);
      expect(paused()?.get(BOT.botChatId)).toBe("Slack");
      expect(needs()?.map((need) => need.reason)).toEqual(["permissions"]);
    }
    server.unread = false;
    server.service = SLACK_SERVICE;
    await advance(60_001);
    expect(paused()).toBeUndefined();
    expect(needs()).toBeUndefined();
    await advance(60_001);
    expect(server.reads).toBe(4);
  });

  it("does not read by itself while nothing is paused", async () => {
    openTask();
    await answered();

    await advance(60_000);

    expect(server.reads).toBe(1);
  });

  it.each([200, 403])(
    "keeps the last need until a reopened task answers with %i",
    async (status) => {
      server.service = { ...SLACK_SERVICE, permissions: "refused" };
      const first = openTask();
      await answered();
      first.unmount();
      queryClient.clear();
      server.status = status;
      server.service = SLACK_SERVICE;

      openTask();
      expect(needs()?.map((entry) => entry.reason)).toEqual(["permissions"]);
      await answered();
      expect(needs()).toBeUndefined();
    },
  );

  it("does not show the previous viewer's approval when the new viewer is denied access", async () => {
    server.service = { ...SLACK_SERVICE, permissions: "refused" };
    const first = openTask();
    await answered();
    expect(first.result.current.get(BOT.taskId)).toBe("approval");
    first.unmount();
    signOut();

    server.identity = { identity: "user-2", session: 2, credential: 2 };
    server.status = 403;
    signIn("user-2");
    const second = openTask();
    expect.soft(second.result.current.get(BOT.taskId)).toBeUndefined();
    await answered();
    expect(server.reads).toBe(2);
    expect(second.result.current.get(BOT.taskId)).toBeUndefined();
  });

  it("forgets the pause once the task leaves the screen", async () => {
    server.service = PAUSED;
    const view = openTask();
    await answered();
    expect(paused()).toBeDefined();

    view.unmount();

    expect(paused()).toBeUndefined();
  });
});

describe("BotServiceNeeds for a service that waits for its admins", () => {
  const WAITING = { for: "bot", turnedDown: false } as const;

  it.each<{
    readonly when: string;
    readonly service: Partial<ChatService>;
    readonly reasons: ReadonlyArray<string>;
  }>([
    {
      when: "marks a bot that was turned down",
      service: { waiting: { ...WAITING, turnedDown: true } },
      reasons: ["turned_down"],
    },
    {
      when: "marks a bot whose service was approved for the workspace",
      service: { approved: "workspace" },
      reasons: ["approved"],
    },
    {
      when: "marks a bot that was approved itself",
      service: { approved: "bot" },
      reasons: ["approved"],
    },
    {
      when: "leaves a bot that only waits unmarked",
      service: { waiting: WAITING },
      reasons: [],
    },
    {
      when: "leaves a bot unmarked once somebody went on",
      service: { approved: null },
      reasons: [],
    },
  ])("$when", async ({ service, reasons }) => {
    server.service = { ...SLACK_SERVICE, ...service };
    openTask();
    await answered();

    expect(server.reads).toBe(1);
    expect((needs() ?? []).map(({ reason }) => reason)).toEqual(reasons);
  });
});
