/**
 * The bridge between the app's reads and every standalone name: the real
 * bridge, the real queries and the real consumers, with only the host's
 * transport, authn's answers, the host's negotiated methods and the
 * serving-host choice faked. The environment list is the app's own read from
 * authn on the person's sign-in; the bots are the host's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { NotificationShowOutcome } from "@traycer-clients/shared/platform/runner-host";
import type {
  BotOnboardingReadResponse,
  BotOnboardingSetup,
} from "@traycer/protocol/host/bot/onboarding-schemas";
import type { BotListResponse } from "@traycer/protocol/host/bot/schemas";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostNotificationsCloudFeedRowV17 } from "@traycer/protocol/host/notifications/contracts";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import { BotChannelTitle } from "@/components/bots/bot-channel-level2";
import { MockWsStreamClient } from "@/components/epic-canvas/pr/__tests__/pr-stream-test-fixtures";
import { __resetBotListChangedSessionsForTesting } from "@/hooks/bots/use-bot-list-changed-subscription";
import type { BotThreadsViewState } from "@/components/bots/bot-channel-sidebar";
import { TeamSetupChannel } from "@/components/bots/team-setup-channel";
import { StandaloneBotsBridge } from "@/components/layout/bridges/standalone-bots-bridge";
import { Toaster } from "@/components/ui/sonner";
import {
  EMPTY_DIRECTORY_STATE,
  PERSONAL_MAIN_BOT_ID,
  TEAM_MAIN_BOT_ID,
  tracyRecord,
} from "@/lib/home-bots/__tests__/standalone-bots-fixtures";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import {
  displayCloudSnapshotArrivals,
  resetNotificationFeedDisplayReceiptsForTests,
} from "@/lib/notifications/notification-display";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStandaloneBotsStore } from "@/stores/bots/standalone-bots-store";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";

const host = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  support: true as boolean | null,
  reachability: "reachable",
  leaseStatus: null as string | null,
  /** The notification-serving host's stream. */
  stream: null as MockWsStreamClient<StreamFrameEnvelope> | null,
  /** The active host's stream, a different host's. */
  activeStream: null as MockWsStreamClient<StreamFrameEnvelope> | null,
  setupBotId: "",
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark" }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => host.client,
}));
vi.mock("@/components/bots/bot-channel-sidebar", () => ({
  BotChannelSidebar: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-defaults")
  >()),
  useSandboxDefaults: () => new Map(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-1",
}));
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHost: () => ({
    hostId: "host-1",
    client: host.client,
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => host.support,
  useHostMethodSchemaVersion: () =>
    host.support === true ? { major: 1, minor: 1 } : null,
}));
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useStreamHostId: () => (host.activeStream === null ? null : "host-active"),
  useWsStreamClient: () => host.activeStream,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  const entries = ["host-1", "host-active"].map((hostId) => ({
    ...mockLocalHostEntry,
    hostId,
  }));
  return {
    useHostDirectoryEntry: (hostId: string | null) =>
      entries.find((entry) => entry.hostId === hostId) ?? null,
  };
});
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: (target: { hostId: string } | null) => {
    if (target?.hostId === "host-1") {
      return host.stream;
    }
    return target?.hostId === "host-active" ? host.activeStream : null;
  },
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: host.reachability }),
}));
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLease: () =>
    host.leaseStatus === null ? null : { status: host.leaseStatus },
}));

type EnvironmentRow = EnvironmentListResponseV11["environments"][number];

const SETUP_BOT_ID = "bot_01ARZ3NDEKTSV4RRFFQ69G5FAX";
const THREADS_CLOSED: BotThreadsViewState = {
  shown: false,
  onShow: () => undefined,
  onLeave: () => undefined,
};

function personal(): EnvironmentRow {
  return {
    environmentId: "env-me",
    ownerKind: "user",
    ownerId: "viewer-1",
    roomId: "room-me",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 0,
    providerHandle: null,
  };
}

function team(label: string): EnvironmentRow {
  return {
    ...personal(),
    environmentId: "env-team",
    ownerKind: "organization",
    ownerId: "org-1",
    roomId: "room-team",
    label,
    kind: "team",
  };
}

const PERSONAL_BOTS: BotListResponse = {
  bots: [tracyRecord(PERSONAL_MAIN_BOT_ID, "env-me")],
  mainBotIds: { "env-me": PERSONAL_MAIN_BOT_ID },
};

const BOTH_BOTS: BotListResponse = {
  bots: [
    tracyRecord(PERSONAL_MAIN_BOT_ID, "env-me"),
    tracyRecord(TEAM_MAIN_BOT_ID, "env-team"),
  ],
  mainBotIds: {
    "env-me": PERSONAL_MAIN_BOT_ID,
    "env-team": TEAM_MAIN_BOT_ID,
  },
};

function onboardingWith(setup: BotOnboardingSetup): BotOnboardingReadResponse {
  return {
    github: {
      state: "ok",
      installingAdmin: null,
      repositories: [],
      callerCanConnect: true,
    },
    unlocked: false,
    choice: null,
    catalog: [],
    setup,
  };
}

const NEEDS_HOST: BotOnboardingSetup = {
  botId: SETUP_BOT_ID,
  title: "Tracy",
  state: "needs_host",
  arrival: null,
};

/** The answers; a test swaps one to change what the next read sees. */
interface HostAnswers {
  environments: () =>
    | EnvironmentListResponseV11
    | Promise<EnvironmentListResponseV11>;
  bots: () => BotListResponse | Promise<BotListResponse>;
}

function mountHost(answers: HostAnswers): (children: ReactNode) => ReactNode {
  const harness = mountTeamPage(personalPoolSource(), {
    "environment.list": () => answers.environments(),
  });
  harness.queryClient.setDefaultOptions({
    queries: {
      queryKeyHashFn: hashAppQueryKey,
      retry: false,
      gcTime: Infinity,
    },
  });
  let requestCounter = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestCounter += 1;
        return `req-${String(requestCounter)}`;
      },
      handlers: {
        "bot.list": () => answers.bots(),
        "bot.onboarding.read": () =>
          onboardingWith({ ...NEEDS_HOST, botId: host.setupBotId }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  host.client = spine.createRequester(mockLocalHostEntry);
  return (children) => (
    <harness.Wrapper>
      <ResolvedThemeContext.Provider
        value={{ resolvedTheme: "dark", themePreset: "neutral" }}
      >
        <StandaloneBotsBridge />
        {children}
      </ResolvedThemeContext.Provider>
    </harness.Wrapper>
  );
}

/** A closed phone picker: the one consumer mounted besides the bridge. */
function pickerOn(botId: string): ReactNode {
  return (
    <BotChannelTitle
      level2="menu"
      title="Tracy"
      activeBotId={botId}
      hostId="host-1"
      threadsView={null}
    />
  );
}

function titleText(): string {
  return screen.getByTestId("bot-tab-title").textContent;
}

function verdictArrival(botId: string): HostNotificationsCloudFeedRowV17 {
  return {
    entryId: "verdict-1",
    originHostId: "host-1",
    coalesceKey: "verdict-1",
    entry: {
      id: "verdict-1",
      updatedAt: 1_000,
      readAt: null,
      kind: "host.operation.finished",
      sourceRef: null,
      severity: "done",
      outcome: "completed",
      epicId: botId,
      chatId: "thread-1",
      payload: {
        kind: "bot_thread_verdict",
        operation: "bot.thread.verdict",
        title: "Tracy answered",
        message: "The release is out",
        botId,
        threadId: "thread-1",
        replyMessageId: "message-1",
      },
    },
    presentation: { epicTitle: "Tracy", chatTitle: null },
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
} {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function nativeTarget() {
  return {
    showNotification: vi.fn((_request: { readonly title: string }) =>
      Promise.resolve<NotificationShowOutcome>("presented"),
    ),
    playChime: vi.fn(),
    onToastClick: vi.fn(),
    notifies: () => true,
  };
}

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

beforeEach(() => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  resetNotificationFeedDisplayReceiptsForTests();
  host.support = true;
  host.reachability = "reachable";
  host.leaseStatus = null;
  host.stream = null;
  host.activeStream = null;
  host.setupBotId = SETUP_BOT_ID;
  signIn("user-a");
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  vi.restoreAllMocks();
  toast.dismiss();
  __resetBotListChangedSessionsForTesting();
  useStandaloneBotsStore.setState(EMPTY_DIRECTORY_STATE);
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("<StandaloneBotsBridge /> on window focus", () => {
  it("shows a team's new name with only the bridge and a closed picker mounted", async () => {
    let label = "traycerai";
    const app = mountHost({
      environments: () => ({ environments: [personal(), team(label)] }),
      bots: () => BOTH_BOTS,
    });
    render(app(pickerOn(TEAM_MAIN_BOT_ID)));
    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });

    label = "renamed";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(titleText()).toBe("Tracy · renamed");
    });
  });

  it("drops a team the person left", async () => {
    let environments = [personal(), team("traycerai")];
    const app = mountHost({
      environments: () => ({ environments }),
      bots: () => BOTH_BOTS,
    });
    render(app(pickerOn(TEAM_MAIN_BOT_ID)));
    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });

    environments = [personal()];
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(titleText()).toBe("Tracy");
    });
  });
});

describe("<StandaloneBotsBridge /> and a change to the bots elsewhere", () => {
  const CHANGED: StreamFrameEnvelope = {
    kind: "changed",
    hasBinaryPayload: false,
  };

  class SupportedStream extends MockWsStreamClient<StreamFrameEnvelope> {
    override getMethodSupport(): "supported" {
      return "supported";
    }

    override subscribeMethodSupport(): () => void {
      return () => undefined;
    }
  }

  class UnsupportedStream extends MockWsStreamClient<StreamFrameEnvelope> {
    override getMethodSupport(): "unsupported" {
      return "unsupported";
    }

    override subscribeMethodSupport(): () => void {
      return () => undefined;
    }
  }

  /** The only bots surface mounted: the bridge and a closed picker. */
  function mountOnlyBridge(
    answers: { bots: BotListResponse },
    pickerBotId: string,
  ): {
    readonly ringBell: () => void;
  } {
    const stream = new SupportedStream();
    host.stream = stream;
    const app = mountHost({
      environments: () => ({
        environments: [personal(), team("traycerai")],
      }),
      bots: () => answers.bots,
    });
    render(app(pickerOn(pickerBotId)));
    return {
      ringBell: () => {
        const session = stream.getSession("bot.listChanged", {});
        if (session === undefined) {
          throw new Error("bot.listChanged not subscribed");
        }
        act(() => {
          session.emitFrame(CHANGED);
        });
      },
    };
  }

  it("places a team's bot once its main bot is created elsewhere", async () => {
    const answers: { bots: BotListResponse } = {
      bots: {
        bots: [
          tracyRecord(PERSONAL_MAIN_BOT_ID, "env-me"),
          tracyRecord(TEAM_MAIN_BOT_ID, "env-team"),
        ],
        mainBotIds: { "env-me": PERSONAL_MAIN_BOT_ID },
      },
    };
    const { ringBell } = mountOnlyBridge(answers, TEAM_MAIN_BOT_ID);
    await waitFor(() => {
      expect(useStandaloneBotsStore.getState().settled).toBe(true);
    });
    expect(useStandaloneBotsStore.getState().botsListed).toBe(true);
    expect(titleText()).toBe("Tracy");

    answers.bots = BOTH_BOTS;
    ringBell();

    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });
  });

  it("hears the change on the serving host when the active host is another that does not answer the method", async () => {
    const activeStream = new UnsupportedStream();
    host.activeStream = activeStream;
    const answers: { bots: BotListResponse } = {
      bots: {
        bots: [
          tracyRecord(PERSONAL_MAIN_BOT_ID, "env-me"),
          tracyRecord(TEAM_MAIN_BOT_ID, "env-team"),
        ],
        mainBotIds: { "env-me": PERSONAL_MAIN_BOT_ID },
      },
    };
    const { ringBell } = mountOnlyBridge(answers, TEAM_MAIN_BOT_ID);
    await waitFor(() => {
      expect(useStandaloneBotsStore.getState().settled).toBe(true);
    });
    expect(titleText()).toBe("Tracy");

    answers.bots = BOTH_BOTS;
    ringBell();

    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });
    expect(activeStream.getSession("bot.listChanged", {})).toBeUndefined();
  });

  it("publishes a setup that changes while the lists do not", async () => {
    const NEXT_SETUP_BOT_ID = "bot_01ARZ3NDEKTSV4RRFFQ69G5FAY";
    const answers = { bots: PERSONAL_BOTS };
    const { ringBell } = mountOnlyBridge(answers, NEXT_SETUP_BOT_ID);
    await waitFor(() => {
      expect(useStandaloneBotsStore.getState().directory.setups).toHaveLength(
        1,
      );
    });
    const model = useStandaloneBotsStore.getState().directory.model;
    expect(titleText()).toBe("Tracy");

    host.setupBotId = NEXT_SETUP_BOT_ID;
    ringBell();

    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });
    expect(useStandaloneBotsStore.getState().directory.model).toBe(model);
  });

  it("drops the place once the other main bot is archived elsewhere", async () => {
    const answers = { bots: BOTH_BOTS };
    const { ringBell } = mountOnlyBridge(answers, TEAM_MAIN_BOT_ID);
    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });

    answers.bots = {
      bots: [tracyRecord(TEAM_MAIN_BOT_ID, "env-team")],
      mainBotIds: { "env-team": TEAM_MAIN_BOT_ID },
    };
    ringBell();

    await waitFor(() => {
      expect(titleText()).toBe("Tracy");
    });
  });
});

describe("<StandaloneBotsBridge /> and a main bot still to be set up", () => {
  function setupChannel(environmentLabel: string): ReactNode {
    return (
      <TeamSetupChannel
        setup={{
          environmentId: "env-team",
          teamName: environmentLabel,
          botId: SETUP_BOT_ID,
          title: "Tracy",
        }}
        client={host.client}
        hostId={mockLocalHostEntry.hostId}
        level2="menu"
        threadsView={THREADS_CLOSED}
      />
    );
  }

  it("places the setup channel's closed picker when a personal Tracy is also visible", async () => {
    const app = mountHost({
      environments: () => ({
        environments: [personal(), team("traycerai")],
      }),
      bots: () => PERSONAL_BOTS,
    });
    render(app(setupChannel("traycerai")));

    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });
  });

  it("publishes a setup's real change and no equal one", async () => {
    let label = "traycerai";
    const app = mountHost({
      environments: () => ({ environments: [personal(), team(label)] }),
      bots: () => PERSONAL_BOTS,
    });
    const { rerender } = render(app(pickerOn(SETUP_BOT_ID)));
    await waitFor(() => {
      expect(titleText()).toBe("Tracy · traycerai");
    });
    const published = useStandaloneBotsStore.getState().directory;

    rerender(app(pickerOn(SETUP_BOT_ID)));
    expect(useStandaloneBotsStore.getState().directory).toBe(published);

    label = "renamed";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(titleText()).toBe("Tracy · renamed");
    });
  });

  it("keeps the setup channel's picker to the name when it is the only main bot", async () => {
    const app = mountHost({
      environments: () => ({ environments: [team("traycerai")] }),
      bots: () => ({ bots: [], mainBotIds: {} }),
    });
    render(app(setupChannel("traycerai")));

    await waitFor(() => {
      expect(useStandaloneBotsStore.getState().settled).toBe(true);
    });
    expect(useStandaloneBotsStore.getState().directory.setups).toHaveLength(1);
    expect(titleText()).toBe("Tracy");
  });
});

describe("a bot's notification before the directory has answered", () => {
  it("names the native notification and the toast once the lists answer", async () => {
    const lists = deferred<BotListResponse>();
    const app = mountHost({
      environments: () => ({
        environments: [personal(), team("traycerai")],
      }),
      bots: () => lists.promise,
    });
    render(app(<Toaster />));
    const target = nativeTarget();

    const delivery = displayCloudSnapshotArrivals(
      [verdictArrival(TEAM_MAIN_BOT_ID)],
      target,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(target.showNotification).not.toHaveBeenCalled();

    lists.resolve(BOTH_BOTS);
    await act(async () => {
      await delivery;
    });

    expect(target.showNotification.mock.calls[0]?.[0].title).toBe(
      "Tracy · traycerai",
    );
    expect(await screen.findByText("Tracy · traycerai")).toBeTruthy();
  });

  it("falls back to the plain name when a list read fails", async () => {
    const lists = deferred<BotListResponse>();
    const app = mountHost({
      environments: () => ({
        environments: [personal(), team("traycerai")],
      }),
      bots: () => lists.promise,
    });
    render(app(<Toaster />));
    const target = nativeTarget();

    const delivery = displayCloudSnapshotArrivals(
      [verdictArrival(TEAM_MAIN_BOT_ID)],
      target,
    );
    lists.reject(new Error("bot.list failed"));
    await act(async () => {
      await delivery;
    });

    expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
    expect(useStandaloneBotsStore.getState().botsListed).toBe(false);
  });

  it("shows the old account nothing once it has left, whatever the lists do after", async () => {
    const lists = deferred<BotListResponse>();
    const app = mountHost({
      environments: () => ({
        environments: [personal(), team("traycerai")],
      }),
      bots: () => lists.promise,
    });
    render(app(<Toaster />));
    const target = nativeTarget();

    const delivery = displayCloudSnapshotArrivals(
      [verdictArrival(TEAM_MAIN_BOT_ID)],
      target,
    );
    act(() => {
      signIn("user-b");
    });
    // Ends with the account's departure: nothing keeps waiting on the lists.
    await act(async () => {
      await delivery;
    });

    lists.resolve(BOTH_BOTS);
    await waitFor(() => {
      expect(useStandaloneBotsStore.getState().settled).toBe(true);
    });
    expect(target.showNotification).not.toHaveBeenCalled();
    expect(screen.queryByText("Tracy")).toBeNull();
    expect(screen.queryByText("Tracy · traycerai")).toBeNull();
  });
});

describe("a bot's notification while the serving host has no handshake", () => {
  function appWithNoAnswers(): ReactNode {
    return mountHost({
      environments: () => ({ environments: [] }),
      bots: () => ({ bots: [], mainBotIds: {} }),
    })(<Toaster />);
  }

  it("shows the plain name when the host is unreachable", async () => {
    host.support = null;
    host.reachability = "unreachable";
    render(appWithNoAnswers());
    const target = nativeTarget();

    await act(async () => {
      await displayCloudSnapshotArrivals(
        [verdictArrival(TEAM_MAIN_BOT_ID)],
        target,
      );
    });

    expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
    expect(await screen.findByText("Tracy")).toBeTruthy();
  });

  it("shows the plain name when the host's lease says it is dead", async () => {
    host.support = null;
    host.leaseStatus = "dead";
    render(appWithNoAnswers());
    const target = nativeTarget();

    await act(async () => {
      await displayCloudSnapshotArrivals(
        [verdictArrival(TEAM_MAIN_BOT_ID)],
        target,
      );
    });

    expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
  });

  it("keeps waiting while the handshake is still under way, and goes on when it fails", async () => {
    host.support = null;
    host.reachability = "checking";
    const { rerender } = render(appWithNoAnswers());
    const target = nativeTarget();

    const delivery = displayCloudSnapshotArrivals(
      [verdictArrival(TEAM_MAIN_BOT_ID)],
      target,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(target.showNotification).not.toHaveBeenCalled();

    host.reachability = "unreachable";
    rerender(appWithNoAnswers());
    await act(async () => {
      await delivery;
    });

    expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
  });

  describe.each([
    ["ready", "ready"],
    ["connecting", "connecting"],
  ])("with a reachable host and a %s lease", (_name, leaseStatus) => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows the plain name once the host-load budget runs out", async () => {
      host.support = null;
      host.reachability = "reachable";
      host.leaseStatus = leaseStatus;
      render(appWithNoAnswers());
      const target = nativeTarget();

      const delivery = displayCloudSnapshotArrivals(
        [verdictArrival(TEAM_MAIN_BOT_ID)],
        target,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(TILE_CONTENT_BUDGET_MS - 1_000);
      });
      expect(target.showNotification).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      await act(async () => {
        await delivery;
      });

      expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
      expect(await screen.findByText("Tracy")).toBeTruthy();
    });
  });
});

describe("a bot's notification while a known host cannot take a read", () => {
  /** Support known and the host id kept, with no requester to send a read. */
  function mountWithoutClient(): {
    readonly tree: () => ReactNode;
    readonly recover: () => void;
  } {
    const app = mountHost({
      environments: () => ({
        environments: [personal(), team("traycerai")],
      }),
      bots: () => BOTH_BOTS,
    });
    const client = host.client;
    host.client = null;
    return {
      tree: () =>
        app(
          <>
            <Toaster />
            {pickerOn(TEAM_MAIN_BOT_ID)}
          </>,
        ),
      recover: () => {
        host.client = client;
      },
    };
  }

  function laterArrival(): HostNotificationsCloudFeedRowV17 {
    return {
      ...verdictArrival(TEAM_MAIN_BOT_ID),
      entryId: "verdict-2",
      coalesceKey: "verdict-2",
    };
  }

  describe("within the host-load budget", () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows the plain name when the budget runs out, and names what arrives after the reads resume", async () => {
      const { tree, recover } = mountWithoutClient();
      const { rerender } = render(tree());
      const target = nativeTarget();

      const delivery = displayCloudSnapshotArrivals(
        [verdictArrival(TEAM_MAIN_BOT_ID)],
        target,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(TILE_CONTENT_BUDGET_MS - 1_000);
      });
      expect(target.showNotification).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      await act(async () => {
        await delivery;
      });
      expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
      // The closed picker's title and the toast.
      await waitFor(() => {
        expect(screen.getAllByText("Tracy")).toHaveLength(2);
      });

      recover();
      rerender(tree());
      await waitFor(() => {
        expect(titleText()).toBe("Tracy · traycerai");
      });

      await act(async () => {
        await displayCloudSnapshotArrivals([laterArrival()], target);
      });
      expect(target.showNotification.mock.calls[1]?.[0].title).toBe(
        "Tracy · traycerai",
      );
    });
  });

  it("does not wait out the budget for a host known to be unreachable", async () => {
    host.reachability = "unreachable";
    const { tree } = mountWithoutClient();
    render(tree());
    const target = nativeTarget();

    await act(async () => {
      await displayCloudSnapshotArrivals(
        [verdictArrival(TEAM_MAIN_BOT_ID)],
        target,
      );
    });

    expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
  });

  it("does not wait out the budget for a host whose lease is dead", async () => {
    host.leaseStatus = "dead";
    const { tree } = mountWithoutClient();
    render(tree());
    const target = nativeTarget();

    await act(async () => {
      await displayCloudSnapshotArrivals(
        [verdictArrival(TEAM_MAIN_BOT_ID)],
        target,
      );
    });

    expect(target.showNotification.mock.calls[0]?.[0].title).toBe("Tracy");
  });
});
