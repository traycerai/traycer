/**
 * A live call's words, held to the call's sign-in session through the REAL
 * path: the real `CallController`, `useBotCallSendMutation`,
 * `useHostMutation` and `AuthService` (over a `MockRunnerHost`). The only
 * boundary double is the HostClient the host binding hands out, which records
 * every `bot.conversation.send` it is asked to dispatch.
 * A count of those is what the requester was asked to dispatch (admitted), not
 * what reached a wire.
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
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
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
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { AuthService, type ExternalSession } from "@/lib/auth/auth-service";
import { appLogger } from "@/lib/logger";
import { callFailureLine } from "@/lib/voice/call";
import { OUTPUT_HANGOVER_WITHOUT_LEVEL_MS } from "@/lib/voice/scheduler";
import type { VoiceEngineEvents } from "@/lib/voice/engine";
import { botMutationKeys, voiceMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTracySurfaceStore } from "@/stores/bots/tracy-surface-store";
import {
  ownsLastCall,
  useVoiceSessionStore,
  type CallTarget,
} from "@/stores/voice/voice-session-store";
import { CallController } from "../call-controller";
import { VoiceOutcomeLine } from "../voice-ended-line";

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
    // Attempts made while the session is not verified, and whether the bound
    // on them was hit (the test then retires the session to end a retry loop).
    suspendedAttempts: { count: 0, guardTripped: false },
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

const SUSPENDED_ATTEMPT_BOUND = 2;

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
// Mutation-cache observations the teardown registered. Each removes itself
// once it resolves; one left by a teardown that did not finish is removed
// before the next test starts.
const teardownObservations = new Set<() => void>();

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
  for (const unsubscribe of teardownObservations) unsubscribe();
  teardownObservations.clear();
  vi.useFakeTimers();
  fake.engines.length = 0;
  fake.dispatched.length = 0;
  fake.hold.current = null;
  fake.held.count = 0;
  fake.suspendedAttempts.count = 0;
  fake.suspendedAttempts.guardTripped = false;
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
        if (useAuthStore.getState().status !== "signed-in") {
          fake.suspendedAttempts.count += 1;
          // A pump that retries while suspended would spin without yielding:
          // past the bound the test retires the session itself, so the next
          // refusal is final and the real controller ends the call.
          if (
            fake.suspendedAttempts.count > SUSPENDED_ATTEMPT_BOUND &&
            !fake.suspendedAttempts.guardTripped
          ) {
            fake.suspendedAttempts.guardTripped = true;
            startSignOutThatFails();
          }
        }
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

/**
 * Resolves once a mutation under `key` that was not in the cache when this was
 * called has settled, answered or refused. Called before the action that
 * starts the mutation, so it observes that action's mutation and never an
 * earlier one.
 */
function nextMutationSettled(key: readonly unknown[]): Promise<void> {
  const cache = queryClient.getMutationCache();
  const before = new Set(cache.getAll());
  const settled = (): boolean =>
    cache
      .findAll({ mutationKey: key, exact: true })
      .some(
        (mutation) =>
          !before.has(mutation) &&
          (mutation.state.status === "success" ||
            mutation.state.status === "error"),
      );
  return new Promise<void>((resolve) => {
    const unsubscribe = cache.subscribe(() => {
      if (!settled()) return;
      unsubscribe();
      teardownObservations.delete(unsubscribe);
      resolve();
    });
    teardownObservations.add(unsubscribe);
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
  // The unmount ends a call still live: the shell's live flag goes off, then
  // the vendor's close and the end route. Both mutations settle, answered or
  // refused (a suspended sign-in refuses the end before the host), before
  // auth is disposed and the doubles are restored.
  const unmountSettled =
    useVoiceSessionStore.getState().phase === "live"
      ? Promise.all([
          nextMutationSettled(voiceMutationKeys.shellLive()),
          nextMutationSettled(voiceMutationKeys.end()),
        ])
      : null;
  cleanup();
  if (unmountSettled !== null) {
    await act(async () => {
      await unmountSettled;
      await mutationsSettled();
    });
  }
  service.dispose();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
  // A `vi.stubGlobal("fetch", ...)` recorded the fixture as its original, so
  // it is undone before the fixture itself.
  vi.unstubAllGlobals();
  restoreFetch();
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
  const storage = new Promise<never>((_resolve, no) => {
    reject = no;
  });
  const fail = (): void => reject(new Error("the credentials file is locked"));
  heldGates.push({ promise: storage, resolve: fail });
  vi.spyOn(host.tokenStore, "deleteIfAccount").mockImplementation(
    () => storage,
  );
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

/**
 * Runs `retire`, then reads the call's end at once, inside the same act and
 * before any await: the standing notification ends the call in the
 * notification itself.
 */
function expectEndedAtOnce(retire: () => void, reason: string): void {
  act(() => {
    retire();
    const state = useVoiceSessionStore.getState();
    expect(state.phase).toBe("idle");
    expect(state.endReason).toBe(reason);
  });
}

/** The outcome line, mounted as the composer draws it. */
function renderOutcomeLine(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VoiceOutcomeLine surface="composer" />
    </QueryClientProvider>,
  );
}

/** The text of every outcome line now drawn. */
function drawnLines(): ReadonlyArray<string> {
  return screen
    .queryAllByTestId("voice-outcome-line")
    .map((node) => node.textContent);
}

const SESSION_CHANGED_COPY =
  "The call's sign-in session changed. Start a new call to continue.";
const ACCOUNT_COPY = "Call ended when you switched accounts.";

/** Every end the controller writes to the voice store, with its reason. */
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

function ended(): string | null {
  return useVoiceSessionStore.getState().endReason;
}

describe("a live call's words and its sign-in session", () => {
  it("admits a normal live utterance for sending", async () => {
    await dial();

    await say("Hold the build");

    expect(fake.dispatched).toEqual(["Hold the build"]);
    expect(useVoiceSessionStore.getState().phase).toBe("live");
  });

  it("keeps a failed send's line and still admits the next words for sending", async () => {
    await dial();
    fake.failSends.current = true;
    await say("First thing");
    expect(await spokenLines()).toContain(FAILURE_LINE);
    fake.failSends.current = false;

    await say("Second thing");

    expect(fake.dispatched).toEqual(["First thing", "Second thing"]);
    expect(useVoiceSessionStore.getState().phase).toBe("live");
  });

  it("admits the open span as final words for sending, and keeps admitting words after a renewal", async () => {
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

  it("holds words said while the session is suspended and admits them for sending, in order, once it is live", async () => {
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

  it("admits nothing for sending and ends as session-changed when a suspended session is retired", async () => {
    await dial();
    suspend();
    await say("Hold the build");
    expect(fake.dispatched).toEqual([]);

    expectEndedAtOnce(() => startSignOutThatFails(), "session-changed");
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

    const signOuts: Array<{ readonly fail: () => void }> = [];
    expectEndedAtOnce(() => {
      signOuts.push(startSignOutThatFails());
    }, "session-changed");
    await settle();
    expect(ended()).toBe("session-changed");
    signOuts.forEach((signOut) => signOut.fail());
    await Promise.allSettled(pendingSignOuts);

    expect(fake.dispatched).toEqual([]);
  });

  it("ends a suspended call as session-changed with no later event when the auth service is disposed", async () => {
    await dial();
    suspend();
    await say("Hold the build");

    expectEndedAtOnce(() => service.dispose(), "session-changed");
    await settle();

    expect(fake.dispatched).toEqual([]);
    expect(ended()).toBe("session-changed");
  });

  it("admits nothing for sending and shows no failure line when the session retires while a send is held before it reaches the requester", async () => {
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

  it("admits a held word for sending once, in order, when the session suspends and then is live again, without a retry loop", async () => {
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
    expect(fake.suspendedAttempts.count).toBeLessThanOrEqual(1);
    expect(fake.suspendedAttempts.guardTripped).toBe(false);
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

const SEND_FAILED_WARNING = "[voice] call send failed";

function sendFailedWarnings(warn: { mock: { calls: unknown[][] } }): number {
  return warn.mock.calls.filter(([message]) => message === SEND_FAILED_WARNING)
    .length;
}

/** The real demotion: the server rejects the access token and the refresh. */
async function demoteSameUser(): Promise<void> {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response(null, { status: 401 })),
  );
  const outcome = await service.revalidateCurrentContext();
  expect(outcome?.kind).toBe("rejected");
  expect(useAuthStore.getState().status).toBe("unverified");
}

describe("a call whose sign-in is retired with nothing waiting to be sent", () => {
  it("ends as session-changed when a sign-out starts and its delete fails, with no later event, and draws the line", async () => {
    await dial();
    renderOutcomeLine();
    const ends = recordEnds();
    const signOut = { current: null as { readonly fail: () => void } | null };

    expectEndedAtOnce(() => {
      signOut.current = startSignOutThatFails();
    }, "session-changed");
    await settle();

    expect(ended()).toBe("session-changed");
    expect(fake.dispatched).toEqual([]);
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
    expect(drawnLines()).toEqual([SESSION_CHANGED_COPY]);

    // The delete now actually fails: the person stays signed in, and the call
    // stays ended, once, with its line unchanged and nothing admitted for
    // sending.
    signOut.current?.fail();
    await Promise.allSettled(pendingSignOuts);
    await settle();

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(ends()).toEqual(["session-changed"]);
    expect(useVoiceSessionStore.getState().phase).toBe("idle");
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
    expect(drawnLines()).toEqual([SESSION_CHANGED_COPY]);
    expect(fake.dispatched).toEqual([]);
  });

  it("ends as session-changed and draws the line when the auth service is disposed, with nothing waiting", async () => {
    await dial();
    renderOutcomeLine();

    expectEndedAtOnce(() => service.dispose(), "session-changed");
    await settle();

    expect(ended()).toBe("session-changed");
    expect(fake.dispatched).toEqual([]);
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
    expect(drawnLines()).toEqual([SESSION_CHANGED_COPY]);
  });

  it("ends once as session-changed when the same user signs out and in again, and draws no line for the new sign-in", async () => {
    await dial();
    renderOutcomeLine();
    const ends = recordEnds();

    await signOutAndBackIn("user-1-again");

    expect(ends()).toEqual(["session-changed"]);
    expect(fake.dispatched).toEqual([]);
    expect(useVoiceSessionStore.getState().phase).toBe("idle");
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(false);
    expect(drawnLines()).toEqual([]);
  });

  it("ends as account when another account takes the window", async () => {
    await dial();

    act(() =>
      service.applyExternalSession(
        externalSessionForUser("user-2", "user-2-token"),
      ),
    );
    await settle();

    expect(ended()).toBe("account");
    expect(fake.dispatched).toEqual([]);
  });
});

describe("a call that is still dialling when its sign-in is retired", () => {
  it.each([
    {
      how: "a sign-out starts and its delete fails",
      retire: () => startSignOutThatFails(),
    },
    { how: "the auth service is disposed", retire: () => service.dispose() },
  ])(
    "refuses the dial as session-changed at once when $how, admitting nothing for sending and requesting no further mint",
    async ({ retire }) => {
      const answer = deferred<VoiceSessionMintFetchResult>();
      // Released by the teardown too, so a failed assertion below does not
      // leave the held mint pending.
      heldGates.push({
        promise: Promise.resolve(),
        resolve: () => answer.resolve(okMint("vs-late")),
      });
      const mintOnHost = vi.spyOn(host, "mintVoiceSession");
      mintOnHost.mockImplementationOnce(() => answer.promise);
      act(() => driverOf().start(CHANNEL_CALL));
      await settle();
      expect(mintOnHost).toHaveBeenCalledTimes(1);
      expect(useVoiceSessionStore.getState().phase).toBe("connecting");

      act(() => {
        retire();
        const state = useVoiceSessionStore.getState();
        expect(state.phase).toBe("idle");
        expect(state.refusal).toBe("session-changed");
      });
      answer.resolve(okMint("vs-late"));
      await settle();

      expect(useVoiceSessionStore.getState().refusal).toBe("session-changed");
      expect(useVoiceSessionStore.getState().phase).toBe("idle");
      expect(fake.dispatched).toEqual([]);
      expect(mintOnHost).toHaveBeenCalledTimes(1);
    },
  );
});

describe("a switch of account with a call live", () => {
  it.each([
    { label: "an empty outbox", words: [] as ReadonlyArray<string> },
    {
      label: "words queued while the session was suspended",
      words: ["First thing", "Second thing"],
    },
  ])(
    "ends the call as account once, draws the account line once for the incoming account, and admits nothing for sending, with $label",
    async ({ words }) => {
      await dial();
      renderOutcomeLine();
      const ends = recordEnds();
      if (words.length > 0) {
        suspend();
        for (const word of words) await say(word);
        expect(fake.dispatched).toEqual([]);
      }

      act(() =>
        service.applyExternalSession(
          externalSessionForUser("user-2", "user-2-token"),
        ),
      );
      await mutationsSettled();
      await settle();

      expect(ends()).toEqual(["account"]);
      expect(useVoiceSessionStore.getState().phase).toBe("idle");
      expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
      expect(drawnLines()).toEqual([ACCOUNT_COPY]);
      expect(fake.dispatched).toEqual([]);
      expect(fake.held.count).toBe(0);
    },
  );
});

describe("the sign-in an account end is made under", () => {
  it("claims the line for the sign-in the end captured, never a later one that is retired while the end is written", async () => {
    await dial();
    let retired = false;
    const unsubscribe = useVoiceSessionStore.subscribe((state, previous) => {
      if (
        retired ||
        state.endReason !== "account" ||
        previous.endReason !== null
      ) {
        return;
      }
      retired = true;
      useVoiceSessionStore.getState().retireSignIn();
    });

    act(() =>
      service.applyExternalSession(
        externalSessionForUser("user-2", "user-2-token"),
      ),
    );
    await settle();
    unsubscribe();

    expect(retired).toBe(true);
    expect(useVoiceSessionStore.getState().phase).toBe("idle");
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(false);
  });
});

describe("a refused send's warning", () => {
  it("is not logged for a suspended refusal, and is logged once for a real failure", async () => {
    const warn = vi.spyOn(appLogger, "warn");
    await dial();
    const gate = holdCallSends();
    await say("First thing");
    suspend();
    gate.resolve();
    await mutationsSettled();
    await settle();
    expect(sendFailedWarnings(warn)).toBe(0);
    resume();
    await settle();
    expect(fake.dispatched).toEqual(["First thing"]);
    expect(sendFailedWarnings(warn)).toBe(0);

    fake.failSends.current = true;
    await say("Second thing");

    expect(sendFailedWarnings(warn)).toBe(1);
  });

  it("is not logged for a retired refusal", async () => {
    const warn = vi.spyOn(appLogger, "warn");
    await dial();
    const gate = holdCallSends();
    await say("Hold the build");
    startSignOutThatFails();
    gate.resolve();
    await mutationsSettled();
    await settle();

    expect(ended()).toBe("session-changed");
    expect(sendFailedWarnings(warn)).toBe(0);
  });
});

describe("a real same-user demotion through the live pump", () => {
  it("holds the words said while demoted, and admits them for sending once, in order, after the real recovery", async () => {
    await dial();
    await demoteSameUser();

    await say("First thing");
    await say("Second thing");
    expect(fake.dispatched).toEqual([]);
    expect(ended()).toBeNull();

    act(() =>
      service.applyExternalSession(
        externalSessionForUser("user-1", "user-1-rotated"),
      ),
    );
    await settle();

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(fake.dispatched).toEqual(["First thing", "Second thing"]);
    expect(fake.suspendedAttempts.guardTripped).toBe(false);
    expect(ended()).toBeNull();
  });
});

describe("a call's mint and end while its sign-in is suspended", () => {
  it("ask the host for nothing under the bearer", async () => {
    const authority = service.captureVoiceCallAuthority();
    if (authority === null) throw new Error("no authority to capture");
    const mintOnHost = vi.spyOn(host, "mintVoiceSession");
    const endOnHost = vi.spyOn(host, "endVoiceSession");
    mintOnHost.mockClear();
    endOnHost.mockClear();
    suspend();

    const minted = await service.mintVoiceSession(
      { offerSdp: "offer", input: "", voice: null, voicePolicy: null },
      authority,
    );
    const ended = await service.endVoiceSession("vs1", authority);

    expect(minted).toEqual({ kind: "principal-changed" });
    expect(ended).toEqual({ kind: "principal-changed" });
    expect(mintOnHost).not.toHaveBeenCalled();
    expect(endOnHost).not.toHaveBeenCalled();
  });
});

/**
 * The shell's own mounting decision, as `RootComponent` takes it: the real
 * admission hook, with the call controller under it only while the shell is
 * admitted (`RootComponent` renders the app shell, which holds the controller,
 * only while `admission.admitted`).
 */
function AdmittedShell(): ReactNode {
  const admission = useShellLocalPlaneAdmission();
  return admission.admitted ? <CallController /> : null;
}

describe("a call under the real shell admission", () => {
  it("is ended by the shell's unmount when another window starts a sign-in, with its held words dropped and no renewal", async () => {
    cleanup();
    render(
      <QueryClientProvider client={queryClient}>
        <AdmittedShell />
      </QueryClientProvider>,
    );
    const mintOnHost = vi.spyOn(host, "mintVoiceSession");
    await dial();
    expect(useVoiceSessionStore.getState().phase).toBe("live");
    suspend();
    await say("First thing");
    await say("Second thing");
    expect(fake.dispatched).toEqual([]);
    const mintsBefore = mintOnHost.mock.calls.length;

    act(() => service.applyExternalSession({ status: "signing-in" }));
    await mutationsSettled();
    await settle();

    expect(useAuthStore.getState().status).toBe("signing-in");
    const state = useVoiceSessionStore.getState();
    expect(state.phase).toBe("idle");
    // The shell's unmount ends the call as the person's own end: no reason.
    expect(state.endReason).toBeNull();
    expect(engine().close).toHaveBeenCalled();
    expect(fake.dispatched).toEqual([]);
    expect(mintOnHost.mock.calls.length).toBe(mintsBefore);

    act(() =>
      service.applyExternalSession(
        externalSessionForUser("user-1", "user-1-rotated"),
      ),
    );
    await mutationsSettled();
    await settle();

    expect(fake.dispatched).toEqual([]);
    expect(mintOnHost.mock.calls.length).toBe(mintsBefore);
  });
});
