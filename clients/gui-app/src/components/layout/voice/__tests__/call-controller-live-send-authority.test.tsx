/**
 * A live call's words, held to the call's sign-in session through the REAL
 * path: the real `CallController`, `useBotCallSendMutation`,
 * `useHostMutation` and `AuthService` (over a `MockRunnerHost`). The only
 * boundary double is the HostClient the host binding hands out, which records
 * every `bot.conversation.send` it is asked to dispatch.
 *
 * The harness is the one in `call-controller-final-words-dispatch.test.tsx`,
 * copied here: its `vi.mock` list is hoisted per file and cannot be imported.
 * A mutation-cache `onMutate` holds a send before its `mutationFn` and counts
 * every attempt, refused ones included.
 */
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { VoiceSessionMintFetchResult } from "@traycer-clients/shared/host-client/voice-sessions";
import { botConversationSendV13 } from "@traycer/protocol/host/bot/contracts";
import type {
  BotOpenResponse,
  BotRecord,
} from "@traycer/protocol/host/bot/schemas";
import {
  AuthService,
  type ExternalSession,
  type VoiceCallAuthority,
} from "@/lib/auth/auth-service";
import { callFailureLine } from "@/lib/voice/call";
import { OUTPUT_HANGOVER_WITHOUT_LEVEL_MS } from "@/lib/voice/scheduler";
import type { VoiceEngineEvents } from "@/lib/voice/engine";
import { botMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTracySurfaceStore } from "@/stores/bots/tracy-surface-store";
import {
  useVoiceSessionStore,
  type CallTarget,
} from "@/stores/voice/voice-session-store";
import { CallController } from "../call-controller";

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
const BOT_ID = "bot-1";
const HOST_ID = "host-a";
const CHANNEL_ID = "chan-1";
const CHANNEL_CALL: CallTarget = { botId: BOT_ID, threadId: null };

const BOT: BotRecord = {
  botId: BOT_ID,
  environmentId: "env-1",
  createdByUserId: "user-1",
  title: "CI bot",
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

interface ConnectInput {
  readonly exchangeSdp: (offer: string) => Promise<string>;
  readonly events: VoiceEngineEvents;
}

interface FakeEngine {
  events: VoiceEngineEvents | null;
  readonly appendCommentary: Mock<(text: string, id: string | null) => void>;
  readonly connect: Mock<(input: ConnectInput) => Promise<void>>;
  readonly close: Mock<() => Promise<void>>;
}

const fake = vi.hoisted(() => {
  const track = Object.assign(new EventTarget(), {
    kind: "audio",
    enabled: true,
    stop: vi.fn<() => void>(),
  });
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
  return {
    track,
    stream,
    engines: [] as FakeEngine[],
    // Set per test: the real service the controller's `useAuthService` reads.
    auth: { current: null as AuthService | null },
    shellLive: vi.fn<(live: boolean) => Promise<void>>(),
    // The text of every `bot.conversation.send` the HostClient double was
    // asked to dispatch, in order.
    dispatched: [] as string[],
    // Held before a call send's `mutationFn` when set.
    hold: { current: null as Promise<void> | null },
    // Whether the HostClient double rejects a send it is asked to dispatch.
    failSends: { current: false },
    // How many sends reached the cache-level `onMutate`.
    held: { count: 0 },
  };
});

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ stub: "tab-host-client" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({
    requestMicrophoneAccess: () => Promise.resolve("granted"),
    onSystemSuspended: () => ({ dispose: () => undefined }),
    setVoiceSessionLive: fake.shellLive,
    setVoiceSessionIndicator: () => Promise.resolve(),
    onVoiceTrayAction: () => ({ dispose: () => undefined }),
  }),
}));

function dispatchSend(
  method: string,
  params: { text: string },
): Promise<typeof SEND_RESPONSE> {
  if (method !== "bot.conversation.send") return Promise.resolve(SEND_RESPONSE);
  fake.dispatched.push(params.text);
  return fake.failSends.current
    ? Promise.reject(new Error("the host refused the send"))
    : Promise.resolve(SEND_RESPONSE);
}

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => fake.auth.current,
  useHostClient: () => null,
  // The one HostClient double: the binding's requester for any named host.
  useHostBinding: () => ({
    auth: fake.auth.current,
    hostClient: {
      createRequesterForHostId: () => ({
        getRequestContextUserId: () =>
          useAuthStore.getState().contextMetadata?.userId ?? null,
        request: dispatchSend,
        requestWithSignal: dispatchSend,
        requestWithOptions: dispatchSend,
        requestWithSignalRequiringHostMethodVersion: dispatchSend,
      }),
    },
  }),
}));
// Everything but the open: the sends under test are the real mutations.
vi.mock("@/hooks/bots/use-bot-mutations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/bots/use-bot-mutations")>()),
  useBotOpenMutation: () => ({
    mutateAsync: () =>
      Promise.resolve({
        bot: BOT,
        outcome: { kind: "serve-here", claimed: null },
      } satisfies BotOpenResponse),
  }),
}));

vi.mock("@/hooks/bots/use-bot-subscription", () => ({
  useBotSubscriptionForHost: (args: {
    readonly hostId: string;
    readonly enabled: boolean;
  }) => ({
    snapshot:
      args.enabled && args.hostId === HOST_ID ? { activity: null } : null,
    error: null,
    deleted: false,
  }),
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useChatSessionHandleForContainer: () => null,
}));
vi.mock("@/hooks/bots/use-bot-conversation-list-query", () => ({
  useBotConversationListQuery: () => ({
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
  }),
}));
vi.mock("@/hooks/bots/use-bot-list-query", () => ({
  useBotListQuery: () => ({ data: { bots: [BOT] } }),
}));
vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: [{ environmentId: "env-1", label: "Personal" }] },
  }),
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostMethodSupport: () => true,
  readHostMethodSchemaVersion: () => botConversationSendV13.schemaVersion,
}));
vi.mock("@/hooks/voice/use-voice-availability-query", () => ({
  useVoiceAvailabilityQuery: () => ({
    data: { available: true, voiceSelection: null },
  }),
}));
vi.mock(
  "@/hooks/notifications/use-notification-mark-entity-read-mutation",
  () => ({ useNotificationMarkEntityRead: () => ({ mutate: vi.fn() }) }),
);
vi.mock("@/lib/voice/audio-level", () => ({
  watchAudioLevel: () => ({ stop: () => undefined }),
}));
vi.mock("@/lib/voice/gpt-live-engine", () => ({
  createBrowserGptLiveEngine: () => {
    const engine: FakeEngine = {
      events: null,
      appendCommentary: vi.fn<(text: string, id: string | null) => void>(),
      connect: vi.fn<(input: ConnectInput) => Promise<void>>(async (input) => {
        engine.events = input.events;
        await input.exchangeSdp("offer");
      }),
      close: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    };
    fake.engines.push(engine);
    return engine;
  },
}));

function profileResponse(userId: string): Response {
  return new Response(
    JSON.stringify({
      user: {
        id: userId,
        name: `${userId} display`,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: `sub-${userId}`,
        userID: userId,
        orgID: null,
        teamID: null,
        customerId: `cus-${userId}`,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "x-traycer-user-record-version": "2.0",
      },
    },
  );
}

/** The user each bearer belongs to, for the identity route. */
const USER_OF_TOKEN: Record<string, string> = {
  "user-1-token": "user-1",
  "user-1-again": "user-1",
  "user-1-rotated": "user-1",
  "user-2-token": "user-2",
};

function installFetch(): () => void {
  const original: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (
      input: unknown,
      init: { headers: Record<string, string> } | undefined,
    ) => {
      const bearer = (init?.headers.Authorization ?? "").replace("Bearer ", "");
      const userId: string | undefined = Object.entries(USER_OF_TOKEN).find(
        ([token]) => token === bearer,
      )?.[1];
      if (String(input) === VALIDATION_URL && userId !== undefined) {
        return Promise.resolve(profileResponse(userId));
      }
      return Promise.resolve(new Response(null, { status: 500 }));
    },
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: original,
    });
  };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function okMint(id: string): VoiceSessionMintFetchResult {
  return {
    kind: "ok",
    session: {
      voiceSessionId: id,
      answerSdp: "answer",
      expiresAt: Date.now() + 7_200_000,
      acknowledgementLines: ["Okay.", "One moment.", "Got it."],
      voiceSelection: { kind: "absent" },
    },
  };
}

const SEND_RESPONSE = {
  messageId: "m1",
  requestId: "r1",
  delivery: "written",
  threadId: "t1",
};

let host: MockRunnerHost;
let service: AuthService;
let restoreFetch: () => void = () => undefined;
let queryClient: QueryClient;
// Everything a test holds open, released and drained in `afterEach` whether or
// not the test finished: the mutation and storage gates, and the sign-outs
// waiting on storage.
let heldGates: Deferred<void>[] = [];
let pendingSignOuts: Promise<boolean>[] = [];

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

async function settle(): Promise<void> {
  await advance(0);
}

function driverOf() {
  const driver = useVoiceSessionStore.getState().driver;
  if (driver === null) throw new Error("the controller mounted no driver");
  return driver;
}

async function dial(): Promise<void> {
  act(() => driverOf().start(CHANNEL_CALL));
  await settle();
}

async function endCall(): Promise<void> {
  act(() => driverOf().end());
  await settle();
}

/** The sign-in a window starts from: one stored session on `token`. */
async function signInAs(
  userId: string,
  token: string,
  refreshToken: string,
): Promise<void> {
  await host.tokenStore.signIn(
    { token, refreshToken },
    { id: userId, email: `${userId}@example.com`, name: `${userId} display` },
  );
  await service.start();
}

function speak(text: string): void {
  act(() => {
    engine().events?.onInputTranscriptDelta(text);
  });
}

/** A call send waits here, before its `mutationFn`, while `fake.hold` is set. */
function holdCallSends(): Deferred<void> {
  const gate = deferred<void>();
  heldGates.push(gate);
  fake.hold.current = gate.promise;
  return gate;
}

beforeEach(async () => {
  vi.useFakeTimers();
  fake.engines.length = 0;
  fake.dispatched.length = 0;
  fake.hold.current = null;
  fake.held.count = 0;
  fake.failSends.current = false;
  heldGates = [];
  pendingSignOuts = [];
  fake.shellLive.mockReset();
  fake.shellLive.mockImplementation(() => Promise.resolve());
  fake.track.enabled = true;
  fake.track.stop.mockReset();
  useAuthStore.getState().setSignedOut();
  restoreFetch = installFetch();
  host = new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  service = new AuthService({ runnerHost: host });
  fake.auth.current = service;
  vi.spyOn(host, "mintVoiceSession").mockImplementation(() =>
    Promise.resolve(okMint("vs1")),
  );
  vi.spyOn(host, "getVoiceAvailability").mockImplementation(() =>
    Promise.resolve({ kind: "ok", available: true, voiceSelection: null }),
  );
  vi.spyOn(host, "endVoiceSession").mockImplementation(() =>
    Promise.resolve({ kind: "ok", closedAt: 1 }),
  );
  await signInAs("user-1", "user-1-token", "user-1-refresh");
  expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-1");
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
    value: { getUserMedia: () => Promise.resolve(fake.stream) },
  });
  // The cache-level `onMutate` is awaited before the mutation's own `onMutate`
  // and its `mutationFn` (query-core `Mutation.execute`).
  queryClient = new QueryClient({
    mutationCache: new MutationCache({
      onMutate: (_variables, mutation) => {
        if (
          JSON.stringify(mutation.options.mutationKey) !==
          JSON.stringify(botMutationKeys.conversationSend())
        ) {
          return undefined;
        }
        fake.held.count += 1;
        return fake.hold.current;
      },
    }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <CallController />
    </QueryClientProvider>,
  );
});

/** Resolves once no mutation is pending: terminal settlement, not a delay. */
function mutationsSettled(): Promise<void> {
  const cache = queryClient.getMutationCache();
  return new Promise<void>((resolve) => {
    const unsubscribe = cache.subscribe(() => {
      if (queryClient.isMutating() === 0) {
        unsubscribe();
        resolve();
      }
    });
    if (queryClient.isMutating() === 0) {
      unsubscribe();
      resolve();
    }
  });
}

afterEach(async () => {
  // Before any disposal: release every hold, then wait for what they held.
  fake.hold.current = null;
  await act(async () => {
    for (const gate of heldGates) gate.resolve();
    await Promise.allSettled(pendingSignOuts);
    await mutationsSettled();
  });
  expect(queryClient.isMutating()).toBe(0);
  cleanup();
  service.dispose();
  useAuthStore.getState().setSignedOut();
  restoreFetch();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The person says `text`, and the voice's acknowledgement closes it: one send. */
async function say(text: string): Promise<void> {
  speak(text);
  act(() => {
    engine().events?.onOutputTranscriptDelta("Okay.");
  });
  await settle();
}

/**
 * The lines the controller has asked the voice to say, once the fake clock is
 * past the longest hold the scheduler puts on a line.
 */
async function spokenLines(): Promise<ReadonlyArray<string>> {
  await advance(OUTPUT_HANGOVER_WITHOUT_LEVEL_MS);
  return engine().appendCommentary.mock.calls.map(([text]) => text);
}

const FAILURE_LINE = callFailureLine("CI bot");

/** The session holds no verified verdict: still this session, not sendable. */
function suspend(): void {
  act(() => useAuthStore.setState({ status: "unverified" }));
}

function resume(): void {
  act(() => useAuthStore.setState({ status: "signed-in" }));
}

/**
 * A sign-out has started (the identity generation is new) and its delete is
 * held; `fail()` makes the delete fail, so the session stays signed in.
 */
function startSignOutThatFails(): { readonly fail: () => void } {
  let reject: (error: Error) => void = () => undefined;
  const storage = new Promise<void>((_resolve, no) => {
    reject = no;
  });
  const fail = (): void => reject(new Error("the credentials file is locked"));
  heldGates.push({ promise: storage, resolve: fail });
  vi.spyOn(host.tokenStore, "delete").mockImplementation(() => storage);
  pendingSignOuts.push(service.signOut());
  return { fail };
}

async function signOutAndBackIn(token: string): Promise<void> {
  await act(async () => {
    await service.signOut();
  });
  await act(async () => {
    await signInAs("user-1", token, `${token}-refresh`);
  });
  await settle();
}

function externalSessionForUser(
  userId: string,
  token: string,
): ExternalSession {
  const now = new Date("2026-07-30T10:00:00.000Z");
  return {
    status: "signed-in",
    token,
    profile: {
      userId,
      userName: `${userId} display`,
      email: `${userId}@example.com`,
      avatarUrl: null,
    },
    user: {
      user: {
        id: userId,
        name: `${userId} display`,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: now,
        updatedAt: now,
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: `sub-${userId}`,
        userID: userId,
        orgID: null,
        teamID: null,
        customerId: `cus-${userId}`,
        createdAt: now,
        updatedAt: now,
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
      environments: { personal: null, teams: [] },
      actingAs: null,
    },
  };
}

function ended(): string | null {
  return useVoiceSessionStore.getState().endReason;
}

describe("a live call's words and its sign-in session", () => {
  it("sends a normal live utterance", async () => {
    await dial();

    await say("Hold the build");

    expect(fake.dispatched).toEqual(["Hold the build"]);
    expect(useVoiceSessionStore.getState().phase).toBe("live");
  });

  it("keeps a failed send's line and still sends the next words", async () => {
    await dial();
    fake.failSends.current = true;
    await say("First thing");
    expect(await spokenLines()).toContain(FAILURE_LINE);
    fake.failSends.current = false;

    await say("Second thing");

    expect(fake.dispatched).toEqual(["First thing", "Second thing"]);
    expect(useVoiceSessionStore.getState().phase).toBe("live");
  });

  it("sends the open span as final words and keeps sending after a renewal", async () => {
    await dial();
    act(() => {
      engine().events?.onClosed("connection");
    });
    await settle();
    expect(useVoiceSessionStore.getState().phase).toBe("live");
    await say("After the renewal");
    speak("Last words");

    await endCall();

    expect(fake.dispatched).toEqual(["After the renewal", "Last words"]);
  });

  it("holds words said while the session is suspended and sends them in order once it is live", async () => {
    await dial();
    suspend();
    await say("First thing");
    await say("Second thing");
    expect(fake.dispatched).toEqual([]);
    expect(fake.held.count).toBe(0);

    resume();
    await settle();

    expect(fake.dispatched).toEqual(["First thing", "Second thing"]);
    expect(await spokenLines()).not.toContain(FAILURE_LINE);
    expect(ended()).toBeNull();
  });

  it("sends nothing and ends as session-changed when a suspended session is retired", async () => {
    await dial();
    suspend();
    await say("Hold the build");
    expect(fake.dispatched).toEqual([]);

    startSignOutThatFails();
    await settle();

    expect(fake.dispatched).toEqual([]);
    expect(ended()).toBe("session-changed");
  });

  it("ends as session-changed when a sign-out starts and its delete fails", async () => {
    await dial();
    const signOut = startSignOutThatFails();
    signOut.fail();
    await Promise.allSettled(pendingSignOuts);
    expect(useAuthStore.getState().status).toBe("signed-in");

    await say("Hold the build");

    expect(fake.dispatched).toEqual([]);
    expect(ended()).toBe("session-changed");
  });

  it("ends a suspended call as session-changed with no later event when a sign-out starts and its delete fails", async () => {
    await dial();
    suspend();
    await say("Hold the build");

    const signOut = startSignOutThatFails();
    await settle();
    expect(ended()).toBe("session-changed");
    signOut.fail();
    await Promise.allSettled(pendingSignOuts);

    expect(fake.dispatched).toEqual([]);
  });

  it("ends a suspended call as session-changed with no later event when the auth service is disposed", async () => {
    await dial();
    suspend();
    await say("Hold the build");

    service.dispose();
    await settle();

    expect(fake.dispatched).toEqual([]);
    expect(ended()).toBe("session-changed");
  });

  it("sends nothing and shows no failure line when the session retires while a send is held before its dispatch", async () => {
    await dial();
    const gate = holdCallSends();
    await say("Hold the build");
    expect(fake.held.count).toBe(1);

    startSignOutThatFails();
    gate.resolve();
    await mutationsSettled();
    await settle();

    expect(fake.dispatched).toEqual([]);
    expect(await spokenLines()).not.toContain(FAILURE_LINE);
    expect(ended()).toBe("session-changed");
  });

  it("sends a held word once, in order, when the session suspends and then is live again, without a retry loop", async () => {
    await dial();
    const gate = holdCallSends();
    await say("First thing");
    await say("Second thing");
    expect(fake.held.count).toBe(1);

    suspend();
    gate.resolve();
    await mutationsSettled();
    await settle();
    expect(fake.dispatched).toEqual([]);
    expect(fake.held.count).toBe(1);
    expect(await spokenLines()).not.toContain(FAILURE_LINE);

    resume();
    await settle();

    expect(fake.dispatched).toEqual(["First thing", "Second thing"]);
    expect(fake.held.count).toBe(3);
    expect(await spokenLines()).not.toContain(FAILURE_LINE);
    expect(ended()).toBeNull();
  });

  it("leaves a later call alone when an earlier call's held send is refused", async () => {
    await dial();
    const gate = holdCallSends();
    await say("Call A's words");
    expect(fake.held.count).toBe(1);
    await endCall();
    await signOutAndBackIn("user-1-again");
    await dial();
    expect(useVoiceSessionStore.getState().phase).toBe("live");
    const attemptsBefore = fake.held.count;

    gate.resolve();
    await mutationsSettled();
    await settle();

    expect(fake.dispatched).toEqual([]);
    expect(fake.held.count).toBe(attemptsBefore);
    expect(useVoiceSessionStore.getState().phase).toBe("live");
    expect(ended()).toBeNull();
    expect(await spokenLines()).not.toContain(FAILURE_LINE);
  });
});

describe("voiceCallStanding against isVoiceCallAuthorityLive", () => {
  const scenarios: ReadonlyArray<{
    readonly name: string;
    readonly authority: () => Promise<VoiceCallAuthority>;
  }> = [
    { name: "a fresh session", authority: () => Promise.resolve(capture()) },
    {
      name: "a session that is unverified",
      authority: () => {
        const a = capture();
        suspend();
        return Promise.resolve(a);
      },
    },
    {
      name: "after a sign-out has started",
      authority: () => {
        const a = capture();
        startSignOutThatFails();
        return Promise.resolve(a);
      },
    },
    {
      name: "after a sign-out has finished",
      authority: async () => {
        const a = capture();
        await act(async () => {
          await service.signOut();
        });
        return a;
      },
    },
    {
      name: "after the credentials were replaced",
      authority: async () => {
        const a = capture();
        await signOutAndBackIn("user-1-again");
        return a;
      },
    },
    {
      name: "after the account was switched",
      authority: async () => {
        const a = capture();
        act(() =>
          service.applyExternalSession(
            externalSessionForUser("user-2", "user-2-token"),
          ),
        );
        await settle();
        return a;
      },
    },
    {
      name: "after the same user's bearer rotated",
      authority: async () => {
        const a = capture();
        act(() =>
          service.applyExternalSession(
            externalSessionForUser("user-1", "user-1-rotated"),
          ),
        );
        await settle();
        return a;
      },
    },
    {
      name: "after the service was disposed",
      authority: () => {
        const a = capture();
        service.dispose();
        return Promise.resolve(a);
      },
    },
  ];

  function capture() {
    const authority = service.captureVoiceCallAuthority();
    if (authority === null) throw new Error("no authority to capture");
    return authority;
  }

  it.each(scenarios)("agrees for $name", async ({ authority }) => {
    const handle = await authority();

    expect(service.voiceCallStanding(handle) === "live").toBe(
      service.isVoiceCallAuthorityLive(handle),
    );
  });
});
