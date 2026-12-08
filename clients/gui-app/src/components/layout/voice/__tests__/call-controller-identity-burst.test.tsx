import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import { type StoreApi } from "zustand";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { botConversationSendV13 } from "@traycer/protocol/host/bot/contracts";
import type {
  BotConversationSendRequest,
  BotConversationSendResponse,
} from "@traycer/protocol/host/bot/conversation-schemas";
import type {
  BotActivity,
  BotOpenResponse,
  BotRecord,
} from "@traycer/protocol/host/bot/schemas";
import type { VoiceEngineEvents } from "@/lib/voice/engine";
import type { ReplyRow } from "@/lib/voice/focused-replies";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTracySurfaceStore } from "@/stores/bots/tracy-surface-store";
import {
  ownsLastCall,
  useVoiceSessionStore,
  type CallTarget,
} from "@/stores/voice/voice-session-store";
import { CallController } from "../call-controller";
import { VoiceOutcomeLine } from "../voice-ended-line";

interface ChatState {
  readonly snapshotLoaded: boolean;
  readonly messages: ReadonlyArray<ReplyRow>;
}

interface FakeRemote {
  getAudioTracks(): ReadonlyArray<{ enabled: boolean }>;
}

interface ConnectInput {
  readonly exchangeSdp: (offer: string) => Promise<string>;
  readonly onRemoteAudio: (remote: FakeRemote) => void;
  readonly events: VoiceEngineEvents;
}

interface FakeEngine {
  events: VoiceEngineEvents | null;
  onRemoteAudio: ((remote: FakeRemote) => void) | null;
  readonly connect: Mock<(input: ConnectInput) => Promise<void>>;
  readonly appendCommentary: Mock<
    (text: string, delegationId: string | null) => void
  >;
  readonly close: Mock<() => Promise<void>>;
}

const BOT_ID = "bot-1";
const HOST_ID = "host-a";
const CHANNEL_ID = "chan-1";
const BOT_TITLE = "CI bot";

const BOT: BotRecord = {
  botId: BOT_ID,
  environmentId: "env-1",
  createdByUserId: "user-1",
  title: BOT_TITLE,
  harness: "claude",
  model: "opus",
  effort: null,
  profile: null,
  trunkChatId: "trunk-bot-1",
  boundHostId: HOST_ID,
  hostEpoch: 0,
  createdAt: 1_000,
  archivedAt: null,
  directive: null,
  replyMode: "direct",
  appConversationChatId: CHANNEL_ID,
};

const BOT_LIST = { data: { bots: [BOT] } };
const ENVIRONMENT_LIST = {
  data: { environments: [{ environmentId: "env-1", label: "Personal" }] },
};
const CONVERSATION_LIST = {
  data: {
    conversations: [
      {
        conversationId: CHANNEL_ID,
        botId: BOT_ID,
        title: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  },
};

const fake = vi.hoisted(() => {
  const order: string[] = [];
  const sendHosts: string[] = [];
  // A track is an event target, as the real one is: the controller listens
  // for the OS taking the microphone away.
  const track = Object.assign(new EventTarget(), {
    kind: "audio",
    enabled: true,
    stop: vi.fn<() => void>(),
  });
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
  // The bot's activity as `useBotActivity` reads it: `null` until a test says.
  let activityValue: BotActivity | null = null;
  const activityListeners = new Set<() => void>();
  const activity = {
    get: (): BotActivity | null => activityValue,
    subscribe: (listener: () => void): (() => void) => {
      activityListeners.add(listener);
      return () => activityListeners.delete(listener);
    },
    set: (value: BotActivity | null): void => {
      activityValue = value;
      for (const listener of activityListeners) listener();
    },
  };
  const remote = { getAudioTracks: () => [{ enabled: true }] };
  // The sound-level detector the voice's track is watched by, once it is up.
  const level: {
    onHealthy: ((healthy: boolean) => void) | null;
    onSpeaking: ((speaking: boolean) => void) | null;
  } = { onHealthy: null, onSpeaking: null };
  const engines: FakeEngine[] = [];
  // The `bot.conversation.send` line the host negotiated; `null` is unknown.
  const sendVersion: { current: SchemaVersion | null } = { current: null };
  const handles = new Map<string, { store: StoreApi<ChatState> }>();
  return {
    order,
    sendHosts,
    track,
    stream,
    remote,
    level,
    activity,
    engines,
    handles,
    sendVersion,
    requestMicrophoneAccess: vi.fn<() => Promise<string>>(),
    getUserMedia: vi.fn<() => Promise<typeof stream>>(),
    // The one authority a call captures; opaque to the controller.
    authority: { opaque: "authority" },
    mint: vi.fn<
      (
        request: {
          offerSdp: string;
          input: string;
          voice: string | null;
          voicePolicy: "fallback" | "exact" | null;
        },
        authority: object,
      ) => Promise<unknown>
    >(),
    endVoiceSession:
      vi.fn<(id: string, authority: object) => Promise<unknown>>(),
    sendMock:
      vi.fn<
        (
          request: BotConversationSendRequest,
        ) => Promise<BotConversationSendResponse>
      >(),
    openMock: vi.fn<(request: { botId: string }) => Promise<BotOpenResponse>>(),
    markRead: vi.fn<(input: { epicId: string; chatId: string }) => void>(),
  };
});

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ stub: "tab-host-client" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({
    requestMicrophoneAccess: fake.requestMicrophoneAccess,
    onSystemSuspended: () => ({ dispose: () => undefined }),
    setVoiceSessionLive: () => Promise.resolve(),
    setVoiceSessionIndicator: () => Promise.resolve(),
    onVoiceTrayAction: () => ({ dispose: () => undefined }),
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({
    captureVoiceCallAuthority: () => fake.authority,
    // Each call reads the voices it may ask for as it starts; this
    // connection offers no choice, so calls name no voice.
    getVoiceAvailabilityForCall: () =>
      Promise.resolve({
        kind: "ok" as const,
        available: true,
        voiceSelection: null,
      }),
    isVoiceCallAuthorityLive: () => true,
    // The call's sign-in stands: what these cases name is the voice store's
    // own sign-in and the controller's switch handling, not the auth service's
    // standing.
    voiceCallStanding: () => "live" as const,
    onVoiceCallStandingChange: () => ({ dispose: () => undefined }),
    mintVoiceSession: fake.mint,
    endVoiceSession: fake.endVoiceSession,
  }),
  useHostClient: () => null,
}));
vi.mock("@/hooks/bots/use-bot-mutations", () => ({
  isCallSendSuspended: () => false,
  useBotConversationSendMutation: () => ({ mutateAsync: fake.sendMock }),
  // A call's send names its host; the host each went to is kept in order.
  useBotCallSendMutation: () => ({
    mutateAsync: (variables: {
      readonly hostId: string;
      readonly request: BotConversationSendRequest;
    }) => {
      fake.sendHosts.push(variables.hostId);
      return fake.sendMock(variables.request);
    },
  }),
  useBotOpenMutation: () => ({ mutateAsync: fake.openMock }),
}));
// The real activity hook runs over this stream: a host answers only the
// subscription made on it.
vi.mock("@/hooks/bots/use-bot-subscription", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useBotSubscriptionForHost: (args: {
      readonly hostId: string;
      readonly enabled: boolean;
    }) => {
      const activity = useSyncExternalStore(
        fake.activity.subscribe,
        fake.activity.get,
      );
      return {
        snapshot: args.enabled && args.hostId === HOST_ID ? { activity } : null,
        error: null,
        deleted: false,
      };
    },
  };
});
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useChatSessionHandleForContainer: (_botId: string, chatId: string) =>
    fake.handles.get(chatId) ?? null,
}));
vi.mock("@/hooks/bots/use-bot-conversation-list-query", () => ({
  useBotConversationListQuery: () => CONVERSATION_LIST,
}));
vi.mock("@/hooks/bots/use-bot-list-query", () => ({
  useBotListQuery: () => BOT_LIST,
}));
vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ENVIRONMENT_LIST,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => HOST_ID,
  useDerivedEffectiveHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostMethodSupport: () => true,
  readHostMethodSchemaVersion: () => fake.sendVersion.current,
}));
vi.mock("@/hooks/voice/use-voice-availability-query", () => ({
  useVoiceAvailabilityQuery: () => ({
    data: { available: true, voiceSelection: null },
  }),
}));
vi.mock(
  "@/hooks/notifications/use-notification-mark-entity-read-mutation",
  () => ({ useNotificationMarkEntityRead: () => ({ mutate: fake.markRead }) }),
);
vi.mock("@/lib/voice/audio-level", () => ({
  watchAudioLevel: (
    _stream: FakeRemote,
    onSpeaking: (speaking: boolean) => void,
    onHealthy: (healthy: boolean) => void,
  ) => {
    fake.level.onHealthy = onHealthy;
    fake.level.onSpeaking = onSpeaking;
    return { stop: () => undefined };
  },
}));
vi.mock("@/lib/voice/gpt-live-engine", () => ({
  createBrowserGptLiveEngine: () => {
    const engine: FakeEngine = {
      events: null,
      onRemoteAudio: null,
      connect: vi.fn<(input: ConnectInput) => Promise<void>>(async (input) => {
        engine.events = input.events;
        engine.onRemoteAudio = input.onRemoteAudio;
        await input.exchangeSdp("offer");
      }),
      appendCommentary:
        vi.fn<(text: string, delegationId: string | null) => void>(),
      close: vi.fn<() => Promise<void>>(() => {
        fake.order.push("engine.close");
        return Promise.resolve();
      }),
    };
    fake.engines.push(engine);
    return engine;
  },
}));

const WRITTEN: BotConversationSendResponse = {
  messageId: "m1",
  requestId: "r1",
  delivery: "written",
  threadId: "t1",
};
const SERVE_HERE: BotOpenResponse = {
  bot: BOT,
  outcome: { kind: "serve-here", claimed: null },
};

const CHANNEL_CALL: CallTarget = { botId: BOT_ID, threadId: null };

function engine(): FakeEngine {
  const found = fake.engines.at(-1);
  if (found === undefined) throw new Error("no engine was created");
  return found;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Lets the promise chains the controller awaits settle, under fake timers. */
async function settle(): Promise<void> {
  await advance(0);
}

function driverOf() {
  const driver = useVoiceSessionStore.getState().driver;
  if (driver === null) throw new Error("the controller mounted no driver");
  return driver;
}

async function dial(target: CallTarget): Promise<void> {
  act(() => driverOf().start(target));
  await settle();
}

async function dialLive(target: CallTarget): Promise<void> {
  await dial(target);
  expect(useVoiceSessionStore.getState().phase).toBe("live");
}

beforeEach(() => {
  vi.useFakeTimers();
  fake.order.length = 0;
  fake.sendHosts.length = 0;
  fake.engines.length = 0;
  fake.handles.clear();
  fake.activity.set(null);
  fake.sendVersion.current = botConversationSendV13.schemaVersion;
  fake.level.onHealthy = null;
  fake.level.onSpeaking = null;
  fake.track.enabled = true;
  fake.track.stop.mockReset();
  fake.track.stop.mockImplementation(() => {
    fake.order.push("mic.stop");
  });
  fake.requestMicrophoneAccess.mockReset();
  fake.requestMicrophoneAccess.mockImplementation(() =>
    Promise.resolve("granted"),
  );
  fake.getUserMedia.mockReset();
  fake.getUserMedia.mockImplementation(() => Promise.resolve(fake.stream));
  fake.mint.mockReset();
  fake.mint.mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      session: {
        voiceSessionId: "vs1",
        answerSdp: "answer",
        expiresAt: Date.now() + 7_200_000,
        acknowledgementLines: ["Okay.", "One moment.", "Got it."],
      },
    }),
  );
  fake.endVoiceSession.mockReset();
  fake.endVoiceSession.mockImplementation(() => {
    fake.order.push("end-route");
    return Promise.resolve({ kind: "ok", closedAt: 1 });
  });
  fake.sendMock.mockReset();
  fake.sendMock.mockImplementation(() => Promise.resolve(WRITTEN));
  fake.openMock.mockReset();
  fake.openMock.mockImplementation(() => Promise.resolve(SERVE_HERE));
  fake.markRead.mockReset();
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  useTracySurfaceStore.setState(useTracySurfaceStore.getInitialState(), true);
  vi.stubGlobal(
    "Audio",
    class {
      autoplay = false;
      srcObject: unknown = null;
      play = () => Promise.resolve();
      pause = () => undefined;
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: fake.getUserMedia },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CallController />
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function signIn(userId: string): void {
  act(() =>
    useAuthStore.setState({
      status: "signed-in",
      signedOutCause: null,
      profile: { userId, userName: userId, email: `${userId}@example.com` },
      contextMetadata: { userId, username: userId },
    }),
  );
}

/** Records every end the controller writes to the voice store, with its reason. */
function recordEnds(): () => ReadonlyArray<string | null> {
  const original = useVoiceSessionStore.getState().sessionEnded;
  const reasons: Array<string | null> = [];
  useVoiceSessionStore.setState({
    sessionEnded: (reason) => {
      reasons.push(reason);
      original(reason);
    },
  });
  return () => reasons;
}

/** An auth write with no act of its own, for steps that share one act. */
function setAuth(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    signedOutCause: null,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

describe("two identity changes landing in one commit, with a call live", () => {
  afterEach(() => {
    cleanup();
    act(() => useAuthStore.setState(useAuthStore.getInitialState(), true));
  });

  it.each([
    {
      label: "signed in, signed out and signed in again as the same person",
      burst: () => {
        setAuth("user-alice");
        useAuthStore.getState().setSignedOut();
        setAuth("user-alice");
      },
      endsAs: "session-changed",
    },
    {
      label: "signed in as one person, another, and the first again",
      burst: () => {
        setAuth("user-alice");
        setAuth("user-bob");
        setAuth("user-alice");
      },
      endsAs: "account",
    },
  ])(
    "ends the call inside the auth write itself, and shows nobody a line, when $label",
    async ({ burst, endsAs }) => {
      signIn("user-alice");
      await dialLive(CHANNEL_CALL);
      expect(fake.track.enabled).toBe(true);
      render(
        <QueryClientProvider client={new QueryClient()}>
          <VoiceOutcomeLine surface="composer" />
        </QueryClientProvider>,
      );
      const ends = recordEnds();

      act(() => {
        burst();
        // Still inside the act callback, right after the auth writes: React has
        // flushed no render or effect and no microtask has run. What is
        // asserted here happened synchronously inside the auth-store writes.
        expect(fake.track.stop).toHaveBeenCalledTimes(1);
        expect(engine().close).toHaveBeenCalledTimes(1);
        expect(useVoiceSessionStore.getState().phase).toBe("idle");
        expect(ends()).toEqual([endsAs]);
      });

      await settle();

      expect(fake.track.stop).toHaveBeenCalledTimes(1);
      expect(engine().close).toHaveBeenCalledTimes(1);
      expect(ends()).toEqual([endsAs]);
      expect(screen.queryByTestId("voice-outcome")).toBeNull();
    },
  );

  it("leaves a call started under the new account live, when it starts in the same commit as the switch that ended the old one", async () => {
    signIn("user-alice");
    await dialLive(CHANNEL_CALL);

    act(() => {
      setAuth("user-bob");
      driverOf().start(CHANNEL_CALL);
    });
    await settle();

    const state = useVoiceSessionStore.getState();
    expect(fake.engines).toHaveLength(2);
    expect(state.phase).toBe("live");
    expect(ownsLastCall(state)).toBe(true);
    // Only the first call's microphone was stopped.
    expect(fake.track.stop).toHaveBeenCalledTimes(1);
    expect(engine().close).not.toHaveBeenCalled();
  });
});

describe("how many times a call that lost its sign-in is torn down", () => {
  afterEach(() => {
    cleanup();
    act(() => useAuthStore.setState(useAuthStore.getInitialState(), true));
  });

  function teardowns(): Record<string, number> {
    return {
      micStops: fake.track.stop.mock.calls.length,
      engineCloses: engine().close.mock.calls.length,
      endRoutes: fake.endVoiceSession.mock.calls.length,
    };
  }

  /** How many times the call's end was written to the voice store. */
  function countEnds(): () => number {
    const original = useVoiceSessionStore.getState().sessionEnded;
    let ends = 0;
    useVoiceSessionStore.setState({
      sessionEnded: (reason) => {
        ends += 1;
        original(reason);
      },
    });
    return () => ends;
  }

  it("tears a live call down exactly once on a switch of account, inside the auth write that moves the sign-in", async () => {
    signIn("user-alice");
    await dialLive(CHANNEL_CALL);
    const ends = countEnds();

    signIn("user-bob");
    await settle();

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      endReason: "account",
    });
    expect(ends()).toBe(1);
    expect(teardowns()).toEqual({ micStops: 1, engineCloses: 1, endRoutes: 1 });
    expect(fake.endVoiceSession.mock.calls).toEqual([["vs1", fake.authority]]);
  });

  it("does not end the call again for a write its own teardown makes to the voice store", async () => {
    signIn("user-alice");
    await dialLive(CHANNEL_CALL);
    // Whatever the teardown writes while the call is still shown as live.
    fake.track.stop.mockImplementation(() => {
      useVoiceSessionStore.getState().setMuted(true);
    });
    const ends = countEnds();

    signIn("user-bob");
    await settle();

    expect(ends()).toBe(1);
    expect(teardowns()).toEqual({ micStops: 1, engineCloses: 1, endRoutes: 1 });
  });

  it("does not tear a call down again when the sign-in moves after the person ended it", async () => {
    signIn("user-alice");
    await dialLive(CHANNEL_CALL);
    act(() => driverOf().end());
    await settle();
    const before = teardowns();
    expect(before).toEqual({ micStops: 1, engineCloses: 1, endRoutes: 1 });

    act(() => useAuthStore.getState().setSignedOut());
    await settle();

    expect(teardowns()).toEqual(before);
  });

  it("writes only the voice store while it tears the call down", async () => {
    signIn("user-alice");
    await dialLive(CHANNEL_CALL);
    let authWrites = 0;
    onTestFinished(
      useAuthStore.subscribe(() => {
        authWrites += 1;
      }),
    );

    signIn("user-bob");
    await settle();

    expect(useVoiceSessionStore.getState().phase).toBe("idle");
    // The test's own switch is the one write.
    expect(authWrites).toBe(1);
  });

  it("claims nothing when the sign-in moves again while the end is being written", async () => {
    signIn("user-alice");
    await dialLive(CHANNEL_CALL);
    let retired = false;
    onTestFinished(
      useVoiceSessionStore.subscribe((state, previous) => {
        if (
          retired ||
          state.endReason !== "account" ||
          previous.endReason !== null
        ) {
          return;
        }
        retired = true;
        useVoiceSessionStore.getState().retireSignIn();
      }),
    );

    signIn("user-bob");
    await settle();

    expect(retired).toBe(true);
    const state = useVoiceSessionStore.getState();
    expect(state.phase).toBe("idle");
    expect(ownsLastCall(state)).toBe(false);
  });
});
