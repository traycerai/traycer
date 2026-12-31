import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { ConnectorPlacesResponse } from "@traycer/protocol/environment/connector-places";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { BotPlaces } from "@/components/epic-canvas/bot-places";
import { SLACK_SERVICE } from "@/components/epic-canvas/__tests__/chat-service-fixture";
import {
  BOT,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  answerPlaces,
  isPlacesRequest,
  NO_PLACES,
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import {
  setGivenPlaces,
  useListeningAgentsStore,
  useListensIn,
} from "@/stores/task-bots/listening-agents-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { givenPlace } from "@/stores/task-bots/__tests__/given-place-fixture";

/** The routes `BotPlaces` reads: the task's services, and a service's places. */
class PlacesServer implements BotConnectorSettingsClient {
  archived = false;
  unread = false;
  placeReads = 0;
  serviceReads = 0;
  service: ChatService = SLACK_SERVICE;
  /** Null: a server without the list. */
  places: ConnectorPlacesResponse | null = null;
  private readonly identity: BotConnectorSignIn = {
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
    if (isPlacesRequest(request)) {
      this.placeReads += 1;
      return Promise.resolve(
        answerPlaces({ ...NO_PLACES, places: this.places }, request),
      );
    }
    if (request.op !== "chat-services.task")
      return Promise.resolve({ kind: "not_found" });
    this.serviceReads += 1;
    return Promise.resolve({
      kind: "ok",
      answer: {
        op: request.op,
        bots: this.archived
          ? []
          : [
              {
                botOwnerKey: BOT.botOwnerKey,
                botChatId: BOT.botChatId,
                services: this.unread ? [] : [this.service],
                failed: this.unread ? ["slack"] : undefined,
              },
            ],
      },
    });
  }
}

let queryClient: QueryClient;
let server: PlacesServer;
let runnerHost: MockRunnerHost;

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = createAppQueryClient();
  server = new PlacesServer();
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
  __setAgentActivityStateForTests({}, "local", "connected");
  useListeningAgentsStore.setState({ given: new Map() });
  vi.useRealTimers();
});

/** The open task, and the mark the row of `chatId` wears. */
function openTask(chatId: string, handle: OpenEpicStoreHandle | null) {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={runnerHost}>
        <BotConnectorSettingsClientContext value={server}>
          <EpicSessionContext value={handle}>
            <BotPlaces epicId={BOT.taskId} />
            {props.children}
          </EpicSessionContext>
        </BotConnectorSettingsClientContext>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  return renderHook(() => useListensIn(chatId), { wrapper });
}

/** Lets the services answer, then the places they lead to. */
async function answered(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
}

function receivers(): ReadonlyArray<string> {
  return [...useListeningAgentsStore.getState().given.values()]
    .flat()
    .map((given) => given.receiverChatId);
}

async function turnOf(chatId: string, running: boolean): Promise<void> {
  const agents = running ? [chatId] : [];
  act(() => {
    __setAgentActivityStateForTests(
      { [BOT.taskId]: { working: agents, turn: agents } },
      "local",
      "connected",
    );
  });
  await answered();
}

const GIVEN = placesPage({
  places: [
    placeRow({
      place: "C-alerts",
      name: "#sentry-alerts",
      level: "everything",
      receiverChatId: "triage",
    }),
    placeRow({ place: "C-eng", name: "#eng" }),
  ],
  threads: [
    placeRow({
      place: "C-eng",
      thread: "thread-1",
      name: "Checkout is failing",
      inPlace: "#eng",
      receiverChatId: "checkout",
    }),
  ],
});

function givenBefore(): void {
  setGivenPlaces(BOT.taskId, BOT.botChatId, "slack", [
    givenPlace("triage", { name: "#eng", level: "mentions", posts: null }),
  ]);
}

describe("BotPlaces", () => {
  it("reads a locally listed bot's first service when its turn ended during the initial read", async () => {
    const { handle } = newEmptyEpicSessionForUser(
      BOT.taskId,
      "host-1",
      "user-1",
    );
    listChatRecords(handle, [
      {
        ...listedChatRecord({
          chatId: BOT.botChatId,
          title: "Monitor",
          parentChatId: null,
          ownerUserId: BOT.botOwnerKey,
          originHostId: "host-1",
          docResident: true,
        }),
        chatKind: "bot",
      },
    ]);
    const initial = Promise.withResolvers<BotConnectorSettingsResult>();
    vi.spyOn(server, "send").mockReturnValueOnce(initial.promise);
    server.places = GIVEN;
    try {
      const { result } = openTask("triage", handle);
      await answered();
      await turnOf(BOT.botChatId, true);
      await turnOf(BOT.botChatId, false);
      initial.resolve({
        kind: "ok",
        answer: { op: "chat-services.task", bots: [] },
      });
      await answered();
      expect(result.current).toBe("slack");
      expect(server.serviceReads).toBe(1);
    } finally {
      getOpenEpicRegistry().releaseMounted(BOT.taskId);
    }
  });

  it("keeps the places and threads given to a worker or a thread, not the bot's own", async () => {
    server.places = GIVEN;
    const { result } = openTask("checkout", null);
    await answered();

    expect(receivers()).toEqual(["triage", "checkout"]);
    expect(result.current).toBe("slack");
  });

  it("asks nothing of a service the bot is nowhere in, and takes out what it gave before", async () => {
    givenBefore();
    server.service = { ...SLACK_SERVICE, channels: 0, threads: 0 };
    server.places = GIVEN;
    openTask("triage", null);
    await answered();

    expect(server.placeReads).toBe(0);
    expect(receivers()).toEqual([]);
  });

  it("gives nothing where the server has no list", async () => {
    givenBefore();
    openTask("triage", null);
    await answered();

    expect(server.placeReads).toBe(1);
    expect(receivers()).toEqual([]);
  });

  it("drops a worker's mark when the task no longer lists its bot", async () => {
    server.places = GIVEN;
    const { result } = openTask("triage", null);
    await answered();
    expect(result.current).toBe("slack");

    setGivenPlaces("background", BOT.botChatId, "slack", [
      givenPlace("other-worker", {
        name: "#general",
        level: "mentions",
        posts: null,
      }),
    ]);
    server.archived = true;
    await act(() => queryClient.invalidateQueries());
    await answered();
    expect(result.current).toBeNull();
    expect(receivers()).toEqual(["other-worker"]);
  });

  it("reads the places again when the bot's turn ends, not when it begins", async () => {
    server.places = placesPage({});
    const { result } = openTask("triage", null);
    await answered();

    server.places = GIVEN;
    await turnOf(BOT.botChatId, true);
    expect(server.placeReads).toBe(1);

    await turnOf(BOT.botChatId, false);
    expect(server.placeReads).toBe(2);
    expect(result.current).toBe("slack");
  });

  it("reads the services again after a bot's turn, and the places of its first one", async () => {
    server.service = { ...SLACK_SERVICE, channels: 0, threads: 0 };
    server.places = GIVEN;
    const { result } = openTask("triage", null);
    await answered();
    await turnOf(BOT.botChatId, true);
    expect([server.serviceReads, server.placeReads]).toEqual([1, 0]);

    server.service = SLACK_SERVICE;
    await turnOf(BOT.botChatId, false);

    expect([server.serviceReads, server.placeReads]).toEqual([2, 1]);
    expect(result.current).toBe("slack");
  });

  it("still follows changes to given places while Slack status is unread", async () => {
    server.places = GIVEN;
    openTask("triage", null);
    await answered();
    server.unread = true;
    await act(() => queryClient.invalidateQueries());
    await answered();
    await turnOf(BOT.botChatId, true);
    const before = server.placeReads;
    await turnOf(BOT.botChatId, false);
    expect(server.placeReads).toBe(before + 1);
    expect(receivers()).toEqual(["triage", "checkout"]);

    server.unread = false;
    server.service = { ...SLACK_SERVICE, channels: 0, threads: 0 };
    await act(() => queryClient.invalidateQueries());
    await answered();
    expect(receivers()).toEqual([]);
  });

  it("reads nothing when a worker's turn ends", async () => {
    server.places = GIVEN;
    openTask("triage", null);
    await answered();

    await turnOf("triage", true);
    await turnOf("triage", false);

    expect([server.serviceReads, server.placeReads]).toEqual([1, 1]);
  });
});
