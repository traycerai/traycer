/**
 * Push registration lifecycle properties.
 *
 * The plugin and the authn HTTP calls are faked at the package boundary; the
 * token source is a hand-rolled in-memory stand-in for `ITokenStore`'s
 * `get`/`subscribe` slice. The claims under test: registration follows the
 * login session (start-signed-in, sign-in, rotation, sign-out), permission
 * denial is respected without nagging, no failure ever escapes, and a tapped
 * push becomes the GUI's activation envelope - buffered across cold start.
 */
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Event } from "@sentry/browser";
import {
  close,
  createTransport,
  flush,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  init,
} from "@sentry/browser";
import type { PluginListenerHandle } from "@capacitor/core";
import type {
  PushRegistrationState,
  StoredCredentials,
  SystemResumeEvent,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type {
  DevicePushEnvironment,
  DevicePushPlatform,
  PushTokenFetchResult,
} from "@traycer-clients/shared/auth/push-token-fetcher";
import { isPlainRecord } from "@traycer/protocol/utils/text/sentry-scrub";
import { nativePushTokenCalls } from "../src/push-registration-sender";
import {
  MobilePushRegistration,
  activationPayloadFromPushData,
  pushRegistrationTarget,
  toPushPermissionState,
  type CapacitorPushPermissionState,
  type PushNotificationAction,
  type PushNotificationsPluginSlice,
  type PushRegistrationError,
  type PushRegistrationToken,
  type PushTokenSource,
  type StagePushRegistrationFn,
  type StagedPushRegistration,
  type SystemResumeSource,
} from "../src/push-registration";

const AUTHN_URL = "http://localhost:32350";

function credentials(userId: string, token: string): StoredCredentials {
  return {
    token,
    refreshToken: `refresh-${token}`,
    savedAt: "2026-08-05T00:00:00.000Z",
    user: { id: userId, email: "dev@traycer.ai", name: "Dev" },
  };
}

class FakeTokenSource implements PushTokenSource {
  private stored: StoredCredentials | null = null;
  private revision = 0;
  private readonly listeners = new Set<(change: TokenStoreChange) => void>();

  async get(): Promise<StoredCredentials | null> {
    return this.stored;
  }

  subscribe(listener: (change: TokenStoreChange) => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  async setSignedIn(value: StoredCredentials): Promise<void> {
    this.stored = value;
    await this.notify();
  }

  async setSignedOut(): Promise<void> {
    this.stored = null;
    await this.notify();
  }

  /** Publishes the sign-in without waiting for anything the listeners start. */
  emitSignedIn(value: StoredCredentials): void {
    this.stored = value;
    this.emitChange();
  }

  private async notify(): Promise<void> {
    this.emitChange();
    // Let the controller's fire-and-forget reactions settle.
    await drain();
  }

  private emitChange(): void {
    this.revision += 1;
    const change: TokenStoreChange = {
      present: this.stored !== null,
      userId: this.stored?.user.id ?? null,
      revision: this.revision,
    };
    for (const listener of this.listeners) {
      listener(change);
    }
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function drain(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

/** A hand-driven stand-in for the shell's foreground-resume edge. */
class FakeSystemResume implements SystemResumeSource {
  private readonly handlers = new Set<(event: SystemResumeEvent) => void>();
  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  emitResume(): void {
    for (const handler of this.handlers) {
      handler({ backgroundedForMs: null, screenLocked: false });
    }
  }

  async resume(): Promise<void> {
    this.emitResume();
    await drain();
  }
}

/** For tests where the resume edge is not what is under test. */
const NO_RESUME: SystemResumeSource = {
  onSystemResumed: () => ({ dispose: () => {} }),
};

interface PermissionResult {
  readonly receive: CapacitorPushPermissionState;
}

type PushPluginEvent =
  | PushRegistrationToken
  | PushRegistrationError
  | PushNotificationAction;

/**
 * A class rather than an object literal: `addListener`'s single broad-param
 * implementation satisfies the slice's overloads only under method-position
 * bivariance, which strictFunctionTypes reserves for method declarations.
 */
class FakePlugin implements PushNotificationsPluginSlice {
  private registration: ((token: PushRegistrationToken) => void) | null = null;
  private registrationError: ((error: PushRegistrationError) => void) | null =
    null;
  private action: ((action: PushNotificationAction) => void) | null = null;
  /**
   * Reject `addListener` for this event. That is a failed attach, which is
   * distinct from the provider's `registrationError` event.
   */
  rejectListener: "registration" | "registrationError" | null = null;

  readonly requestPermissions: Mock<() => Promise<PermissionResult>>;
  /**
   * Set to make `register()` reject. That is the Android shape when Firebase
   * never initialized (no `google-services.json`): the plugin call itself
   * throws instead of reporting through the `registrationError` event.
   */
  registerError: Error | null = null;
  // The real OS answers `register()` through the `registration` event; the
  // tests emit that event explicitly via `emitRegistration`.
  readonly register: Mock<() => Promise<void>> = vi.fn(async () => {
    if (this.registerError !== null) throw this.registerError;
  });

  /**
   * Mutable on purpose: the late-grant tests flip this from "denied" to
   * "granted" between start and resume, standing in for the person toggling
   * Traycer on in the OS Settings app.
   */
  permission: CapacitorPushPermissionState;

  constructor(
    permission: CapacitorPushPermissionState,
    afterRequest: CapacitorPushPermissionState,
  ) {
    this.permission = permission;
    this.requestPermissions = vi.fn(async () => ({ receive: afterRequest }));
  }

  readonly checkPermissions: Mock<() => Promise<PermissionResult>> = vi.fn(
    async () => ({ receive: this.permission }),
  );

  addListener(
    eventName: "registration",
    listener: (token: PushRegistrationToken) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "registrationError",
    listener: (error: PushRegistrationError) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "pushNotificationActionPerformed",
    listener: (action: PushNotificationAction) => void,
  ): Promise<PluginListenerHandle>;
  async addListener(
    eventName: string,
    listener:
      | ((token: PushRegistrationToken) => void)
      | ((error: PushRegistrationError) => void)
      | ((action: PushNotificationAction) => void),
  ): Promise<PluginListenerHandle> {
    if (this.rejectListener === eventName) {
      throw new Error("listener-attach-secret");
    }
    if (eventName === "registration") {
      this.registration = listener as (token: PushRegistrationToken) => void;
    } else if (eventName === "registrationError") {
      this.registrationError = listener as (
        error: PushRegistrationError,
      ) => void;
    } else if (eventName === "pushNotificationActionPerformed") {
      this.action = listener as (action: PushNotificationAction) => void;
    }
    return { remove: async () => {} };
  }

  emitRegistration(token: string): void {
    this.registration?.({ value: token });
  }

  emitRegistrationError(error: string): void {
    this.registrationError?.({ error });
  }

  emitAction(data: unknown): void {
    this.action?.({ actionId: "tap", notification: { data } });
  }
}

function fakePlugin(input: {
  readonly permission: CapacitorPushPermissionState;
  readonly afterRequest: CapacitorPushPermissionState;
}): FakePlugin {
  return new FakePlugin(input.permission, input.afterRequest);
}

/** What a dependency call leaves behind: the promise production awaited. */
interface DependencyCall<T> {
  readonly response: Promise<T>;
}

/**
 * Receipts for calls into a faked dependency. `record` runs inside the
 * synchronous call and returns the SAME response promise, so by the time `at`
 * hands a test the call, production has already attached its await to that
 * response. `at` resolves the call object, never the response, so no promise
 * is assimilated on the way.
 */
class DependencyCalls<T> {
  private readonly calls: Array<DependencyCall<T>> = [];
  private readonly waiting = new Map<
    number,
    Array<(call: DependencyCall<T>) => void>
  >();

  get count(): number {
    return this.calls.length;
  }

  record(response: Promise<T>): Promise<T> {
    const call: DependencyCall<T> = { response };
    const index = this.calls.push(call) - 1;
    for (const announce of this.waiting.get(index) ?? []) {
      announce(call);
    }
    this.waiting.delete(index);
    return response;
  }

  at(index: number): Promise<DependencyCall<T>> {
    if (index < this.calls.length) return Promise.resolve(this.calls[index]);
    return new Promise((resolve) => {
      this.waiting.set(index, [...(this.waiting.get(index) ?? []), resolve]);
    });
  }
}

/** Waits for the call at `index`, then for the exact response it returned. */
async function completed<T>(
  calls: DependencyCalls<T>,
  index: number,
): Promise<void> {
  const call = await calls.at(index);
  await call.response;
}

function observeTokenReads(
  source: FakeTokenSource,
): DependencyCalls<StoredCredentials | null> {
  const reads = new DependencyCalls<StoredCredentials | null>();
  const original = source.get.bind(source);
  vi.spyOn(source, "get").mockImplementation(() => reads.record(original()));
  return reads;
}

function observePluginCalls(plugin: FakePlugin): {
  readonly permissionChecks: DependencyCalls<PermissionResult>;
  readonly pluginRegisters: DependencyCalls<void>;
} {
  const permissionChecks = new DependencyCalls<PermissionResult>();
  const pluginRegisters = new DependencyCalls<void>();
  const checkPermissions = plugin.checkPermissions.getMockImplementation();
  const register = plugin.register.getMockImplementation();
  if (checkPermissions === undefined || register === undefined) {
    throw new Error("the fake plugin has no implementation to observe");
  }
  plugin.checkPermissions.mockImplementation(() =>
    permissionChecks.record(checkPermissions()),
  );
  plugin.register.mockImplementation(() => pluginRegisters.record(register()));
  return { permissionChecks, pluginRegisters };
}

interface FetchCalls {
  registered: Array<{
    bearer: string;
    token: string;
    platform: string;
    environment: string;
    mutedSeverities: readonly string[];
  }>;
  removed: Array<{ bearer: string; token: string }>;
}

/** The iOS-sandbox default; `controllerFor` when the pair is what is tested. */
function controller(input: {
  readonly plugin: FakePlugin;
  readonly registerResult: PushTokenFetchResult;
  readonly removeResult: PushTokenFetchResult;
}): { push: MobilePushRegistration; calls: FetchCalls } {
  return controllerFor({ ...input, platform: "ios", environment: "sandbox" });
}

function controllerFor(input: {
  readonly plugin: FakePlugin;
  readonly registerResult: PushTokenFetchResult;
  readonly removeResult: PushTokenFetchResult;
  readonly platform: DevicePushPlatform;
  readonly environment: DevicePushEnvironment;
}): { push: MobilePushRegistration; calls: FetchCalls } {
  const calls: FetchCalls = { registered: [], removed: [] };
  const push = new MobilePushRegistration({
    plugin: input.plugin,
    authnBaseUrl: AUTHN_URL,
    platform: input.platform,
    environment: input.environment,
    registerToken: async (authnBaseUrl, bearer, body) => {
      expect(authnBaseUrl).toBe(AUTHN_URL);
      calls.registered.push({ bearer, ...body });
      return input.registerResult;
    },
    removeToken: async (authnBaseUrl, bearer, token) => {
      expect(authnBaseUrl).toBe(AUTHN_URL);
      calls.removed.push({ bearer, token });
      return input.removeResult;
    },
  });
  return { push, calls };
}

const OK: PushTokenFetchResult = { kind: "ok" };

function accessTokenExpiringAt(expSeconds: number): string {
  const segment = (value: unknown): string =>
    btoa(JSON.stringify(value))
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
  return `${segment({ alg: "none" })}.${segment({ exp: expSeconds })}.signature`;
}

const EXPIRED_BEARER = accessTokenExpiringAt(
  Math.floor(Date.now() / 1000) - 3_600,
);
const FRESH_BEARER = accessTokenExpiringAt(
  Math.floor(Date.now() / 1000) + 3_600,
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("MobilePushRegistration", () => {
  it("registers the provider token for a user already signed in at start", async () => {
    const plugin = fakePlugin({
      permission: "prompt",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();
    plugin.emitRegistration("apns-token-1");
    await drain();

    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    expect(plugin.register).toHaveBeenCalledTimes(1);
    expect(calls.registered).toEqual([
      {
        bearer: "bearer-1",
        token: "apns-token-1",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    ]);
  });

  it("registers on sign-in after start, and once per (user, token) despite rotations", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();

    push.start(source, NO_RESUME);
    await drain();
    expect(calls.registered).toEqual([]);

    await source.setSignedIn(credentials("user-1", "bearer-1"));
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(1);

    // A bearer refresh writes the store again; the identical (user, device
    // token) pair must not re-register.
    await source.setSignedIn(credentials("user-1", "bearer-2"));
    expect(calls.registered).toHaveLength(1);

    // A genuine provider-token rotation must.
    plugin.emitRegistration("apns-token-2");
    await drain();
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1].token).toBe("apns-token-2");
    expect(calls.registered[1].bearer).toBe("bearer-2");
  });

  it("respects a denied permission: no register(), no HTTP, no nagging", async () => {
    const plugin = fakePlugin({ permission: "denied", afterRequest: "denied" });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();

    // Already-denied never re-prompts: `requestPermissions` is only reached
    // from the "prompt" states.
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);
  });

  it("registers once on resume after the permission was granted in OS Settings", async () => {
    const plugin = fakePlugin({ permission: "denied", afterRequest: "denied" });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    const resume = new FakeSystemResume();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, resume);
    await drain();
    expect(plugin.register).not.toHaveBeenCalled();

    // Still refused: each resume reads the OS answer and stops. No prompt,
    // no APNs, no HTTP, and none of those resumes spend the later refresh.
    await resume.resume();
    await resume.resume();
    await resume.resume();
    expect(plugin.checkPermissions).toHaveBeenCalledTimes(4);
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);

    // The person flips Traycer on in the OS Settings app and swipes back.
    plugin.permission = "granted";
    await resume.resume();
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
    expect(plugin.register).toHaveBeenCalledTimes(1);
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toEqual([
      {
        bearer: "bearer-1",
        token: "apns-token-1",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    ]);
  });

  it("restores a missing server row on the first resume, then waits fifteen minutes", async () => {
    vi.useFakeTimers();
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const registry = new Map<string, { bearer: string; token: string }>();
    const calls: FetchCalls = { registered: [], removed: [] };
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: async (authnBaseUrl, bearer, body) => {
        expect(authnBaseUrl).toBe(AUTHN_URL);
        calls.registered.push({ bearer, ...body });
        registry.set(body.token, { bearer, token: body.token });
        return OK;
      },
      removeToken: async () => OK,
    });
    const source = new FakeTokenSource();
    const resume = new FakeSystemResume();
    const tokenReads = observeTokenReads(source);
    const { permissionChecks, pluginRegisters } = observePluginCalls(plugin);
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    const startupRegister = pluginRegisters.count;
    push.start(source, resume);
    await completed(pluginRegisters, startupRegister);
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(1);
    expect(registry.get("apns-token-1")?.bearer).toBe("bearer-1");

    // The server dropped the row. A bearer refresh leaves the key unchanged,
    // so only the resume refresh upserts the credential we hold now.
    registry.delete("apns-token-1");
    await source.setSignedIn(credentials("user-1", "bearer-2"));
    expect(calls.registered).toHaveLength(1);
    expect(registry.has("apns-token-1")).toBe(false);

    const refreshRegister = pluginRegisters.count;
    resume.emitResume();
    await completed(pluginRegisters, refreshRegister);
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1].bearer).toBe("bearer-2");
    expect(calls.registered[1].token).toBe("apns-token-1");
    expect(registry.get("apns-token-1")).toEqual({
      bearer: "bearer-2",
      token: "apns-token-1",
    });
    expect(plugin.requestPermissions).not.toHaveBeenCalled();

    const registersAfterRefresh = pluginRegisters.count;
    const readsAfterRefresh = tokenReads.count;
    const checksAfterRefresh = permissionChecks.count;
    resume.emitResume();
    await completed(tokenReads, readsAfterRefresh);
    await completed(permissionChecks, checksAfterRefresh);
    expect(pluginRegisters.count).toBe(registersAfterRefresh);
    expect(calls.registered).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
    const readsBeforeBoundary = tokenReads.count;
    const checksBeforeBoundary = permissionChecks.count;
    resume.emitResume();
    await completed(tokenReads, readsBeforeBoundary);
    await completed(permissionChecks, checksBeforeBoundary);
    expect(pluginRegisters.count).toBe(registersAfterRefresh);

    await vi.advanceTimersByTimeAsync(1);
    const dueRegister = pluginRegisters.count;
    resume.emitResume();
    await completed(pluginRegisters, dueRegister);
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(3);
    expect(calls.registered[2].bearer).toBe("bearer-2");
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it("a resume while signed out never reaches the OS permission read", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    const resume = new FakeSystemResume();

    push.start(source, resume);
    await drain();
    await resume.resume();
    await resume.resume();

    expect(plugin.checkPermissions).not.toHaveBeenCalled();
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);

    // Those resumes did not spend the refresh window: the first granted
    // resume after sign-in still asks the provider.
    await source.setSignedIn(credentials("user-1", "bearer-1"));
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(1);
    expect(plugin.register).toHaveBeenCalledTimes(1);

    await resume.resume();
    expect(plugin.register).toHaveBeenCalledTimes(2);
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1].bearer).toBe("bearer-1");
  });

  it("unregisters with the retained bearer on sign-out and re-registers on the next sign-in", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));
    push.start(source, NO_RESUME);
    await drain();
    plugin.emitRegistration("apns-token-1");
    await drain();

    await source.setSignedOut();
    expect(calls.removed).toEqual([
      { bearer: "bearer-1", token: "apns-token-1" },
    ]);

    // The per-(user, token) guard was cleared: the same device token
    // registers again for the next account.
    await source.setSignedIn(credentials("user-2", "bearer-3"));
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1]).toEqual({
      bearer: "bearer-3",
      token: "apns-token-1",
      platform: "ios",
      environment: "sandbox",
      mutedSeverities: [],
    });
  });

  it("keeps a failed registration failed and retries on the next store change", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: { kind: "network-error" },
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));
    push.start(source, NO_RESUME);
    await drain();
    plugin.emitRegistration("apns-token-1");
    await drain();

    expect(calls.registered).toHaveLength(1);
    expect(push.registrationState()).toBe("failed");

    // Not marked registered, so the next change retries rather than skipping.
    await source.setSignedIn(credentials("user-1", "bearer-2"));
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1].bearer).toBe("bearer-2");
    // The fixture keeps returning a network error, so the retry stays failed.
    expect(push.registrationState()).toBe("failed");
  });

  /**
   * Signed in with `stored`, granted, and started: startup has asked the
   * provider and `register()` has settled, so the only thing left to arrive is
   * the provider's token event. authn answers every upload with `answer`.
   */
  async function startedWith(
    stored: string,
    answer: (bearer: string) => PushTokenFetchResult,
    resume: SystemResumeSource,
  ): Promise<{
    push: MobilePushRegistration;
    plugin: FakePlugin;
    source: FakeTokenSource;
    sent: string[];
    registrations: DependencyCalls<PushTokenFetchResult>;
    permissionChecks: DependencyCalls<PermissionResult>;
  }> {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const sent: string[] = [];
    const registrations = new DependencyCalls<PushTokenFetchResult>();
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: (_authnBaseUrl, bearer) => {
        sent.push(bearer);
        return registrations.record(Promise.resolve(answer(bearer)));
      },
      removeToken: async () => OK,
    });
    const source = new FakeTokenSource();
    const { permissionChecks, pluginRegisters } = observePluginCalls(plugin);
    source.emitSignedIn(credentials("user-1", stored));
    const startup = pluginRegisters.count;
    push.start(source, resume);
    await completed(pluginRegisters, startup);
    return { push, plugin, source, sent, registrations, permissionChecks };
  }

  it("holds an expired stored bearer back until the refreshed one arrives", async () => {
    // authn answers 401 to an access token past its `exp`.
    const { push, plugin, source, sent, registrations } = await startedWith(
      EXPIRED_BEARER,
      (bearer) =>
        bearer === EXPIRED_BEARER ? { kind: "unauthorized" } : { kind: "ok" },
      NO_RESUME,
    );

    // Startup runs before the auth service refreshes the stored pair. The
    // token event reaches the hold synchronously, so nothing can be in flight.
    plugin.emitRegistration("apns-token-1");
    expect(sent).toEqual([]);
    expect(push.registrationState()).toBe("pending");

    // The refresh writes the store; that change registers with the new bearer.
    source.emitSignedIn(credentials("user-1", FRESH_BEARER));
    await completed(registrations, 0);
    expect(sent).toEqual([FRESH_BEARER]);
    expect(push.registrationState()).toBe("registered");
  });

  it("sends a bearer that only the device clock calls expired once the grace passes", async () => {
    vi.useFakeTimers();
    // authn judges the token on its own clock and accepts it; the phone's
    // clock is hours ahead, so the same token reads as expired here.
    const { push, plugin, sent, registrations } = await startedWith(
      EXPIRED_BEARER,
      () => OK,
      NO_RESUME,
    );
    plugin.emitRegistration("apns-token-1");
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(15_000);
    await completed(registrations, 0);

    expect(sent).toEqual([EXPIRED_BEARER]);
    expect(push.registrationState()).toBe("registered");
  });

  it("keeps the grace to its end when a muted-set change re-arms the send", async () => {
    vi.useFakeTimers();
    const { push, plugin, sent, registrations, permissionChecks } =
      await startedWith(EXPIRED_BEARER, () => OK, NO_RESUME);
    plugin.emitRegistration("apns-token-1");
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(3_000);
    await push.setMutedSeverities("user-1", ["info"]);
    const scheduledCheck = permissionChecks.count;
    await vi.advanceTimersByTimeAsync(1_000);
    await completed(permissionChecks, scheduledCheck);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(11_000);
    await completed(registrations, 0);
    expect(sent).toEqual([EXPIRED_BEARER]);
  });

  it("still shows a failure when authn refuses a bearer that has not expired", async () => {
    const { push, plugin, sent, registrations } = await startedWith(
      FRESH_BEARER,
      () => ({ kind: "unauthorized" }),
      NO_RESUME,
    );
    plugin.emitRegistration("apns-token-1");
    await completed(registrations, 0);

    expect(sent).toEqual([FRESH_BEARER]);
    expect(push.registrationState()).toBe("failed");
  });

  it("a register still in flight at sign-out cannot resurrect the dedupe guard", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const calls: FetchCalls = { registered: [], removed: [] };
    // Held in a property so TS's flow analysis (which cannot see the promise
    // executor run) does not narrow it back to null at the release site.
    const releaseRegister: { fn: (() => void) | null } = { fn: null };
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: (authnBaseUrl, bearer, body) =>
        new Promise((resolve) => {
          calls.registered.push({ bearer, ...body });
          releaseRegister.fn = () => resolve(OK);
        }),
      removeToken: async (authnBaseUrl, bearer, token) => {
        calls.removed.push({ bearer, token });
        return OK;
      },
    });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));
    push.start(source, NO_RESUME);
    await drain();
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(1);

    // Sign out while the register HTTP call is still on the wire, then let
    // it resolve ok. The late success must not mark the pair as registered -
    // the sign-out's remove just deleted (or will delete) that row.
    await source.setSignedOut();
    expect(push.registrationState()).toBe("pending");
    releaseRegister.fn?.();
    await drain();
    expect(push.registrationState()).not.toBe("registered");

    await source.setSignedIn(credentials("user-1", "bearer-2"));
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1].bearer).toBe("bearer-2");
    expect(push.registrationState()).toBe("pending");
    releaseRegister.fn?.();
    await drain();
    expect(push.registrationState()).toBe("registered");
  });

  it("buffers a cold-start tap and replays it to the first click subscriber", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    push.start(new FakeTokenSource(), NO_RESUME);
    await drain();

    // The tap that launched the app lands before the GUI mounts.
    plugin.emitAction({
      entryId: "entry-1",
      epicId: "epic-1",
      chatId: "chat-1",
    });

    const received: unknown[] = [];
    push.onClick((payload) => received.push(payload));

    expect(received).toEqual([
      {
        kind: "notificationActivation",
        version: 1,
        route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
        feed: { source: "cloud", id: "entry-1" },
        originHostId: null,
      },
    ]);

    // Warm taps flow straight through.
    plugin.emitAction({ entryId: "entry-2", epicId: "epic-2", chatId: null });
    expect(received).toHaveLength(2);
  });
});

/**
 * The `IRunnerHost.pushPermission` half: what the Settings row reads and what
 * its Enable button does. The fixtures start from `denied` so the sign-in path
 * settles without prompting - `ensureRegistered` only prompts on a `prompt`
 * state - which leaves the request under test as the only prompt in the test.
 */
describe("MobilePushRegistration permission surface", () => {
  it("maps Capacitor's four states onto the shared three", () => {
    expect(toPushPermissionState("granted")).toBe("granted");
    expect(toPushPermissionState("denied")).toBe("denied");
    expect(toPushPermissionState("prompt")).toBe("prompt");
    // Android's "denied once, one more ask allowed" is a prompt from the GUI's
    // side: the row keeps offering Enable, and the OS decides what happens.
    expect(toPushPermissionState("prompt-with-rationale")).toBe("prompt");
  });

  it("reads the permission without ever prompting", async () => {
    const plugin = fakePlugin({
      permission: "prompt-with-rationale",
      afterRequest: "granted",
    });
    const { push } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });

    await expect(push.permissionState()).resolves.toBe("prompt");
    expect(plugin.checkPermissions).toHaveBeenCalledTimes(1);
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it("registers when the person grants from the Settings row, and Enable asks again", async () => {
    const plugin = fakePlugin({
      permission: "denied",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();
    expect(plugin.register).not.toHaveBeenCalled();

    await expect(push.requestPermission()).resolves.toBe("granted");
    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    expect(plugin.register).toHaveBeenCalledTimes(1);
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toEqual([
      {
        bearer: "bearer-1",
        token: "apns-token-1",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    ]);

    // Enable forces a provider refresh. A second grant asks APNs again and
    // upserts once that callback arrives, even though the key matches.
    await expect(push.requestPermission()).resolves.toBe("granted");
    expect(plugin.register).toHaveBeenCalledTimes(2);
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1].token).toBe("apns-token-1");
    expect(push.registrationState()).toBe("registered");
  });

  it("registers nothing when the person refuses the prompt", async () => {
    const plugin = fakePlugin({ permission: "prompt", afterRequest: "denied" });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();
    const requestsAfterStart = plugin.requestPermissions.mock.calls.length;

    await expect(push.requestPermission()).resolves.toBe("denied");
    expect(plugin.requestPermissions).toHaveBeenCalledTimes(
      requestsAfterStart + 1,
    );
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);
  });

  it("a grant before start() registers nothing - there is no login to bind to yet", async () => {
    const plugin = fakePlugin({
      permission: "denied",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });

    // `start()` is what hands this object the token source; bootstrap always
    // calls it before the GUI can mount, so this is the unreachable-by-design
    // gate - pinned so it stays a silent stop rather than becoming a throw.
    await expect(push.requestPermission()).resolves.toBe("granted");
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);
  });

  it("grants while signed out cost nothing but the OS answer", async () => {
    const plugin = fakePlugin({
      permission: "denied",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();

    push.start(source, NO_RESUME);
    await drain();

    // Nothing to bind a token to yet; the sign-in path registers later.
    await expect(push.requestPermission()).resolves.toBe("granted");
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);
  });
});

/**
 * The per-phone muted set: stored per account, sent with the registration,
 * and sent again (once, after the person stops flipping switches) when it
 * changes. The register result is switchable so a failed send can be retried.
 */
describe("MobilePushRegistration native sender wiring", () => {
  it("sends the first registration, stages a later mute, and removes on sign-out", async () => {
    const events: string[] = [];
    const senderPlugin = {
      send: vi.fn(async (request: { url: string }) => {
        events.push("send:" + request.url);
        return {
          status: request.url.endsWith("/remove") ? 500 : 200,
        };
      }),
      stage: vi.fn(async ({ request }: { request: { url: string } | null }) => {
        events.push(request === null ? "stage:null" : "stage:request");
        if (request === null) throw new Error("native stage clear failed");
      }),
    };
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const nativeCalls = nativePushTokenCalls(senderPlugin);
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      ...nativeCalls,
    });
    const source = new FakeTokenSource();
    const { pluginRegisters } = observePluginCalls(plugin);
    source.emitSignedIn(credentials("user-1", "bearer-1"));
    const startup = pluginRegisters.count;
    push.start(source, NO_RESUME);
    expect(senderPlugin.stage).toHaveBeenNthCalledWith(1, { request: null });
    await completed(pluginRegisters, startup);

    // A new token has no held row, so it is sent only by the normal authn path.
    expect(senderPlugin.send).not.toHaveBeenCalled();
    expect(senderPlugin.stage).not.toHaveBeenCalledWith({
      request: expect.objectContaining({ bearer: "bearer-1" }),
    });
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(senderPlugin.send).toHaveBeenCalledTimes(1);
    expect(senderPlugin.send.mock.calls[0][0]).toEqual({
      url: AUTHN_URL + "/api/v3/user/push-tokens",
      bearer: "bearer-1",
      body: '{"token":"apns-token-1","platform":"ios","environment":"sandbox","mutedSeverities":[]}',
    });

    await push.setMutedSeverities("user-1", ["done"]);
    expect(senderPlugin.stage).toHaveBeenLastCalledWith({
      request: {
        url: AUTHN_URL + "/api/v3/user/push-tokens",
        bearer: "bearer-1",
        body: '{"token":"apns-token-1","platform":"ios","environment":"sandbox","mutedSeverities":["done"]}',
      },
    });

    const beforeRemove = events.length;
    await expect(source.setSignedOut()).resolves.toBeUndefined();
    expect(events.slice(beforeRemove)).toEqual([
      "stage:null",
      "stage:null",
      "send:" + AUTHN_URL + "/api/v3/user/push-tokens/remove",
    ]);
    expect(senderPlugin.send).toHaveBeenCalledTimes(2);
    expect(senderPlugin.send.mock.calls[1][0]).toEqual({
      url: AUTHN_URL + "/api/v3/user/push-tokens/remove",
      bearer: "bearer-1",
      body: '{"token":"apns-token-1"}',
    });
    expect(senderPlugin.stage).toHaveBeenLastCalledWith({ request: null });
    expect(warning).toHaveBeenCalled();
  });

  it.each([
    { answer: { status: 400 }, expected: "rejected" },
    { answer: new Error("offline"), expected: "network-error" },
  ])(
    "swallows remove failure to $expected at sign-out",
    async ({ answer, expected }) => {
      const senderPlugin = {
        send: vi.fn(async () => {
          if (answer instanceof Error) throw answer;
          return answer;
        }),
        stage: vi.fn(async () => {}),
      };
      const calls = nativePushTokenCalls(senderPlugin);
      await expect(
        calls.removeToken(AUTHN_URL, "bearer-1", "token-1"),
      ).resolves.toMatchObject({ kind: expected });
    },
  );
});

describe("MobilePushRegistration muted severities", () => {
  const MUTED_KEY_USER_1 = "traycer.push.mutedSeverities:user-1";
  const MUTED_KEY_USER_2 = "traycer.push.mutedSeverities:user-2";

  function mutedPhone(input: {
    readonly plugin: FakePlugin;
    readonly result: { current: PushTokenFetchResult };
    readonly stageRegistration?: StagePushRegistrationFn;
  }): {
    push: MobilePushRegistration;
    calls: FetchCalls;
    registrations: DependencyCalls<PushTokenFetchResult>;
    stages: Array<{
      authnBaseUrl: string;
      staged: StagedPushRegistration | null;
    }>;
  } {
    const calls: FetchCalls = { registered: [], removed: [] };
    const registrations = new DependencyCalls<PushTokenFetchResult>();
    const stages: Array<{
      authnBaseUrl: string;
      staged: StagedPushRegistration | null;
    }> = [];
    const stageRegistration: StagePushRegistrationFn =
      input.stageRegistration ??
      (async (authnBaseUrl, staged) => {
        stages.push({ authnBaseUrl, staged });
      });
    const push = new MobilePushRegistration({
      plugin: input.plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: (_authnBaseUrl, bearer, body) => {
        calls.registered.push({ bearer, ...body });
        return registrations.record(Promise.resolve(input.result.current));
      },
      removeToken: async (_baseUrl, bearer, token) => {
        calls.removed.push({ bearer, token });
        return OK;
      },
      stageRegistration,
    });
    return { push, calls, registrations, stages };
  }

  /** Signed in as user-1, granted, and the first (empty-set) registration sent. */
  async function registeredPhone(
    resume: SystemResumeSource,
    stageRegistration: StagePushRegistrationFn | undefined,
  ): Promise<{
    push: MobilePushRegistration;
    calls: FetchCalls;
    plugin: FakePlugin;
    source: FakeTokenSource;
    result: { current: PushTokenFetchResult };
    registrations: DependencyCalls<PushTokenFetchResult>;
    tokenReads: DependencyCalls<StoredCredentials | null>;
    permissionChecks: DependencyCalls<PermissionResult>;
    pluginRegisters: DependencyCalls<void>;
    stages: Array<{
      authnBaseUrl: string;
      staged: StagedPushRegistration | null;
    }>;
  }> {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const result: { current: PushTokenFetchResult } = { current: OK };
    const { push, calls, registrations, stages } = mutedPhone({
      plugin,
      result,
      stageRegistration,
    });
    const source = new FakeTokenSource();
    const tokenReads = observeTokenReads(source);
    const { permissionChecks, pluginRegisters } = observePluginCalls(plugin);
    source.emitSignedIn(credentials("user-1", "bearer-1"));

    // No device token yet: startup asks the provider and returns when
    // register() settles. The token event is what uploads.
    const startupRegister = pluginRegisters.count;
    push.start(source, resume);
    await completed(pluginRegisters, startupRegister);

    const firstRequest = registrations.count;
    plugin.emitRegistration("apns-token-1");
    await completed(registrations, firstRequest);
    expect(calls.registered).toHaveLength(1);
    return {
      push,
      calls,
      plugin,
      source,
      result,
      registrations,
      tokenReads,
      permissionChecks,
      pluginRegisters,
      stages,
    };
  }

  it("stages a held-row mute immediately and clears it after the send is accepted", async () => {
    vi.useFakeTimers();
    const { push, calls, registrations, stages } = await registeredPhone(
      NO_RESUME,
      undefined,
    );

    await push.setMutedSeverities("user-1", ["done"]);
    expect(stages.at(-1)).toEqual({
      authnBaseUrl: AUTHN_URL,
      staged: {
        bearer: "bearer-1",
        input: {
          token: "apns-token-1",
          platform: "ios",
          environment: "sandbox",
          mutedSeverities: ["done"],
        },
      },
    });
    expect(calls.registered).toHaveLength(1);

    const request = registrations.count;
    await vi.advanceTimersByTimeAsync(1_000);
    await completed(registrations, request);
    expect(calls.registered).toHaveLength(2);
    expect(stages.at(-1)).toEqual({ authnBaseUrl: AUTHN_URL, staged: null });
  });

  it("sends a revert to the accepted set after a different set was staged", async () => {
    vi.useFakeTimers();
    const { push, calls, stages, registrations } = await registeredPhone(
      NO_RESUME,
      undefined,
    );

    await push.setMutedSeverities("user-1", ["done"]);
    expect(stages.at(-1)?.staged?.input.mutedSeverities).toEqual(["done"]);
    await push.setMutedSeverities("user-1", []);
    expect(stages.at(-1)?.staged?.input.mutedSeverities).toEqual([]);
    expect(push.registrationState()).toBe("pending");

    await vi.advanceTimersByTimeAsync(999);
    expect(calls.registered).toHaveLength(1);
    const request = registrations.count;
    await vi.advanceTimersByTimeAsync(1);
    await completed(registrations, request);

    expect(calls.registered[1].mutedSeverities).toEqual([]);
    expect(stages.at(-1)?.staged).toBeNull();
    expect(push.registrationState()).toBe("registered");
  });

  it("does not stage a mute before any registration is accepted", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const stages: Array<{
      authnBaseUrl: string;
      staged: StagedPushRegistration | null;
    }> = [];
    const registrations = new DependencyCalls<PushTokenFetchResult>();
    let release!: (result: PushTokenFetchResult) => void;
    const response = new Promise<PushTokenFetchResult>((resolve) => {
      release = resolve;
    });
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: () => registrations.record(response),
      removeToken: async () => OK,
      stageRegistration: async (authnBaseUrl, staged) => {
        stages.push({ authnBaseUrl, staged });
      },
    });
    const source = new FakeTokenSource();
    const { pluginRegisters } = observePluginCalls(plugin);
    source.emitSignedIn(credentials("user-1", "bearer-1"));
    const startup = pluginRegisters.count;
    push.start(source, NO_RESUME);
    await completed(pluginRegisters, startup);
    plugin.emitRegistration("apns-token-1");
    await registrations.at(0);

    await push.setMutedSeverities("user-1", ["done"]);
    expect(stages.every(({ staged }) => staged === null)).toBe(true);

    release(OK);
    await completed(registrations, 0);
    expect(stages.at(-1)?.staged).toMatchObject({
      bearer: "bearer-1",
      input: { mutedSeverities: ["done"] },
    });
  });

  it("stages null on sign-out", async () => {
    const { push, source, stages } = await registeredPhone(
      NO_RESUME,
      undefined,
    );
    await push.setMutedSeverities("user-1", ["info"]);
    expect(stages.at(-1)?.staged).not.toBeNull();

    await source.setSignedOut();
    expect(stages.at(-1)).toEqual({ authnBaseUrl: AUTHN_URL, staged: null });
  });

  it("never stages account A's row for denied account B after sign-out", async () => {
    const { push, source, plugin, stages } = await registeredPhone(
      NO_RESUME,
      undefined,
    );
    await push.setMutedSeverities("user-1", ["done"]);
    await source.setSignedOut();
    plugin.permission = "denied";
    await source.setSignedIn(credentials("user-2", "bearer-2"));

    expect(stages.at(-1)).toEqual({ authnBaseUrl: AUTHN_URL, staged: null });
    expect(stages.filter(({ staged }) => staged !== null)).toEqual([
      {
        authnBaseUrl: AUTHN_URL,
        staged: {
          bearer: "bearer-1",
          input: {
            token: "apns-token-1",
            platform: "ios",
            environment: "sandbox",
            mutedSeverities: ["done"],
          },
        },
      },
    ]);
  });

  it("restages a held-row request when its bearer rotates", async () => {
    const { source, push, stages } = await registeredPhone(
      NO_RESUME,
      undefined,
    );
    await push.setMutedSeverities("user-1", ["failure"]);
    await source.setSignedIn(credentials("user-1", "bearer-2"));

    expect(stages).toContainEqual({
      authnBaseUrl: AUTHN_URL,
      staged: {
        bearer: "bearer-2",
        input: {
          token: "apns-token-1",
          platform: "ios",
          environment: "sandbox",
          mutedSeverities: ["failure"],
        },
      },
    });
  });

  it("does not restore bearer A after a deferred permission read sees bearer B", async () => {
    vi.useFakeTimers();
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const stages: Array<{
      authnBaseUrl: string;
      staged: StagedPushRegistration | null;
    }> = [];
    const registrations = new DependencyCalls<PushTokenFetchResult>();
    const sent: Array<{ bearer: string; muted: readonly string[] }> = [];
    const bearerBResponse = deferred<PushTokenFetchResult>();
    let sendCount = 0;
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: (_baseUrl, bearer, input) => {
        sent.push({ bearer, muted: input.mutedSeverities });
        const response =
          sendCount++ === 0 ? Promise.resolve(OK) : bearerBResponse.promise;
        return registrations.record(response);
      },
      removeToken: async () => OK,
      stageRegistration: async (authnBaseUrl, staged) => {
        stages.push({ authnBaseUrl, staged });
      },
    });
    const source = new FakeTokenSource();
    const tokenReads = observeTokenReads(source);
    const { permissionChecks, pluginRegisters } = observePluginCalls(plugin);
    source.emitSignedIn(credentials("user-1", "bearer-A"));
    const startup = pluginRegisters.count;
    push.start(source, NO_RESUME);
    await completed(pluginRegisters, startup);
    plugin.emitRegistration("apns-token-1");
    await completed(registrations, 0);

    await push.setMutedSeverities("user-1", ["done"]);
    const readIndex = tokenReads.count;
    const permissionIndex = permissionChecks.count;
    let resolvePermission!: (value: PermissionResult) => void;
    const deferredPermission = new Promise<PermissionResult>((resolve) => {
      resolvePermission = resolve;
    });
    vi.mocked(source.get).mockImplementationOnce(() =>
      tokenReads.record(Promise.resolve(credentials("user-1", "bearer-A"))),
    );
    plugin.checkPermissions.mockImplementationOnce(() =>
      permissionChecks.record(deferredPermission),
    );

    await vi.advanceTimersByTimeAsync(1_000);
    await tokenReads.at(readIndex);
    await permissionChecks.at(permissionIndex);

    const stagesBeforeRefresh = stages.length;
    await source.setSignedIn(credentials("user-1", "bearer-B"));
    await registrations.at(1);
    expect(stages.at(-1)?.staged).toMatchObject({
      bearer: "bearer-B",
      input: { mutedSeverities: ["done"] },
    });

    resolvePermission({ receive: "granted" });
    await completed(permissionChecks, permissionIndex);
    await drain();

    expect(sent.slice(1)).toEqual([{ bearer: "bearer-B", muted: ["done"] }]);
    expect(
      stages
        .slice(stagesBeforeRefresh)
        .some(({ staged }) => staged?.bearer === "bearer-A"),
    ).toBe(false);
    expect(stages.at(-1)?.staged?.bearer).toBe("bearer-B");

    bearerBResponse.resolve(OK);
    await completed(registrations, 1);
  });

  it("keeps a failed muted-set send staged", async () => {
    vi.useFakeTimers();
    const { push, calls, stages, registrations, result } =
      await registeredPhone(NO_RESUME, undefined);
    result.current = { kind: "network-error" };
    await push.setMutedSeverities("user-1", ["info"]);
    const staged = stages.at(-1);

    const request = registrations.count;
    await vi.advanceTimersByTimeAsync(1_000);
    await completed(registrations, request);
    expect(calls.registered).toHaveLength(2);
    expect(stages.at(-1)).toEqual(staged);
  });

  it("restages the same request after native rejects the stage call", async () => {
    const stages: Array<StagedPushRegistration | null> = [];
    let rejectNext = false;
    const stageRegistration: StagePushRegistrationFn = async (
      _baseUrl,
      staged,
    ) => {
      stages.push(staged);
      if (rejectNext) {
        rejectNext = false;
        throw new Error("native stage unavailable");
      }
    };
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { push } = await registeredPhone(NO_RESUME, stageRegistration);

    rejectNext = true;
    await push.setMutedSeverities("user-1", ["info"]);
    await drain();
    const beforeRetry = stages.length;
    await push.setMutedSeverities("user-1", ["info"]);

    expect(stages).toHaveLength(beforeRetry + 1);
    expect(stages.at(-1)).toMatchObject({
      bearer: "bearer-1",
      input: { mutedSeverities: ["info"] },
    });
    warning.mockRestore();
  });

  it("stores and stages a mute without waiting for a later tokenStore.get", async () => {
    const { push, source, stages } = await registeredPhone(
      NO_RESUME,
      undefined,
    );
    const read = new Promise<StoredCredentials | null>(() => {});
    vi.mocked(source.get).mockImplementation(() => read);
    const readsBefore = vi.mocked(source.get).mock.calls.length;

    await push.setMutedSeverities("user-1", ["failure"]);

    expect(vi.mocked(source.get)).toHaveBeenCalledTimes(readsBefore);
    expect(window.localStorage.getItem(MUTED_KEY_USER_1)).toBe('["failure"]');
    expect(stages.at(-1)?.staged?.input.mutedSeverities).toEqual(["failure"]);
  });

  it("does not register or restage A when sign-out wins a deferred permission read", async () => {
    vi.useFakeTimers();
    const {
      push,
      source,
      plugin,
      calls,
      stages,
      permissionChecks,
      registrations,
    } = await registeredPhone(NO_RESUME, undefined);
    await push.setMutedSeverities("user-1", ["done"]);

    const checkIndex = permissionChecks.count;
    let resolveCheck!: (value: PermissionResult) => void;
    const checkResponse = new Promise<PermissionResult>((resolve) => {
      resolveCheck = resolve;
    });
    plugin.checkPermissions.mockImplementationOnce(() =>
      permissionChecks.record(checkResponse),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await permissionChecks.at(checkIndex);

    await source.setSignedOut();
    const sendsAtSignOut = calls.registered.length;
    expect(calls.removed).toEqual([
      { bearer: "bearer-1", token: "apns-token-1" },
    ]);
    expect(stages.at(-1)?.staged).toBeNull();

    resolveCheck({ receive: "granted" });
    await completed(permissionChecks, checkIndex);
    await drain();

    expect(registrations.count).toBe(sendsAtSignOut);
    expect(calls.registered).toHaveLength(sendsAtSignOut);
    expect(calls.removed).toEqual([
      { bearer: "bearer-1", token: "apns-token-1" },
    ]);
    expect(stages.at(-1)?.staged).toBeNull();
  });

  it("does not restage an identical consecutive answer", async () => {
    const { push, stages } = await registeredPhone(NO_RESUME, undefined);
    await push.setMutedSeverities("user-1", ["done"]);
    const callsAfterFirstSet = stages.length;
    await push.setMutedSeverities("user-1", ["done"]);
    expect(stages).toHaveLength(callsAfterFirstSet);
  });

  it("keeps the set per account across a reload, and reads [] for a new account", async () => {
    vi.useFakeTimers();
    const { push, calls, source, plugin, registrations, pluginRegisters } =
      await registeredPhone(NO_RESUME, undefined);
    await expect(push.getMutedSeverities("user-1")).resolves.toEqual([]);

    await push.setMutedSeverities("user-1", ["done"]);

    // A reload: a fresh registration object over the same storage and login.
    // It holds no device token, so startup asks the provider and returns
    // once register() settles. The token event is what would upload.
    const reloaded = mutedPhone({ plugin, result: { current: OK } });
    const reloadRegister = pluginRegisters.count;
    reloaded.push.start(source, NO_RESUME);
    await completed(pluginRegisters, reloadRegister);
    await expect(reloaded.push.getMutedSeverities("user-1")).resolves.toEqual([
      "done",
    ]);

    // That startup callback is still pending, so the sign-in does not ask
    // the provider again. The phone that already holds the token uploads
    // the new account without asking.
    const registersBefore = pluginRegisters.count;
    const accountRequest = registrations.count;
    source.emitSignedIn(credentials("user-2", "bearer-9"));
    await completed(registrations, accountRequest);
    expect(pluginRegisters.count).toBe(registersBefore);
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1]).toMatchObject({
      bearer: "bearer-9",
      token: "apns-token-1",
    });
    await expect(reloaded.push.getMutedSeverities("user-2")).resolves.toEqual(
      [],
    );
  });

  it("reads and writes the named account while the native session is another account", async () => {
    vi.useFakeTimers();
    const { push, source, registrations } = await registeredPhone(
      NO_RESUME,
      undefined,
    );
    window.localStorage.setItem(MUTED_KEY_USER_1, '["failure"]');
    window.localStorage.setItem(MUTED_KEY_USER_2, '["info"]');

    const accountSwitchRequest = registrations.count;
    source.emitSignedIn(credentials("user-2", "bearer-9"));
    await completed(registrations, accountSwitchRequest);

    await expect(push.getMutedSeverities("user-1")).resolves.toEqual([
      "failure",
    ]);
    await push.setMutedSeverities("user-1", ["done"]);

    expect(window.localStorage.getItem(MUTED_KEY_USER_1)).toBe('["done"]');
    expect(window.localStorage.getItem(MUTED_KEY_USER_2)).toBe('["info"]');
  });

  it("reads [] for a malformed stored value and drops unknown entries", async () => {
    vi.useFakeTimers();
    const { push } = await registeredPhone(NO_RESUME, undefined);

    window.localStorage.setItem(MUTED_KEY_USER_1, "not json");
    await expect(push.getMutedSeverities("user-1")).resolves.toEqual([]);
    window.localStorage.setItem(MUTED_KEY_USER_1, '{"done":true}');
    await expect(push.getMutedSeverities("user-1")).resolves.toEqual([]);
    window.localStorage.setItem(MUTED_KEY_USER_1, '["info","bogus","info"]');
    await expect(push.getMutedSeverities("user-1")).resolves.toEqual(["info"]);
  });

  it("sends one registration with the last set after a second of quiet", async () => {
    vi.useFakeTimers();
    const { push, calls, plugin, registrations } = await registeredPhone(
      NO_RESUME,
      undefined,
    );

    await push.setMutedSeverities("user-1", ["done"]);
    await vi.advanceTimersByTimeAsync(600);
    await push.setMutedSeverities("user-1", ["done", "info"]);
    await vi.advanceTimersByTimeAsync(600);
    await push.setMutedSeverities("user-1", ["info"]);

    await vi.advanceTimersByTimeAsync(999);
    expect(calls.registered).toHaveLength(1);

    const scheduledRequest = registrations.count;
    await vi.advanceTimersByTimeAsync(1);
    await completed(registrations, scheduledRequest);
    expect(calls.registered).toHaveLength(2);
    expect(calls.registered[1].mutedSeverities).toEqual(["info"]);
    expect(plugin.register).toHaveBeenCalledTimes(1);
  });

  it("keeps foreground switch changes on the one second timer", async () => {
    vi.useFakeTimers();
    const { push, calls, registrations } = await registeredPhone(
      NO_RESUME,
      undefined,
    );

    await push.setMutedSeverities("user-1", ["done"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls.registered).toHaveLength(1);
    const request = registrations.count;
    await vi.advanceTimersByTimeAsync(1);
    await completed(registrations, request);
    expect(calls.registered[1].mutedSeverities).toEqual(["done"]);
  });

  it("retries a failed send on the next resume, once", async () => {
    vi.useFakeTimers();
    const resume = new FakeSystemResume();
    const {
      push,
      calls,
      plugin,
      result,
      registrations,
      tokenReads,
      permissionChecks,
      pluginRegisters,
    } = await registeredPhone(resume, undefined);

    result.current = { kind: "network-error" };
    await push.setMutedSeverities("user-1", ["done"]);
    const failedRequest = registrations.count;
    await vi.advanceTimersByTimeAsync(1000);
    await completed(registrations, failedRequest);
    expect(calls.registered).toHaveLength(2);
    expect(push.registrationState()).toBe("failed");

    result.current = OK;
    const retryRegister = pluginRegisters.count;
    const retryRequest = registrations.count;
    resume.emitResume();
    await completed(pluginRegisters, retryRegister);
    plugin.emitRegistration("apns-token-1");
    await completed(registrations, retryRequest);
    expect(calls.registered).toHaveLength(3);
    expect(calls.registered[2].mutedSeverities).toEqual(["done"]);
    expect(push.registrationState()).toBe("registered");

    // Inside the window a resume re-reads the login and the permission, and
    // does not ask the provider or upload again.
    const readsBefore = tokenReads.count;
    const checksBefore = permissionChecks.count;
    const registersBefore = pluginRegisters.count;
    const sendsBefore = registrations.count;
    resume.emitResume();
    await completed(tokenReads, readsBefore);
    await completed(permissionChecks, checksBefore);
    expect(pluginRegisters.count).toBe(registersBefore);
    expect(registrations.count).toBe(sendsBefore);
    expect(calls.registered).toHaveLength(3);
  });

  it("sends nothing while permission is denied, then carries the set once granted", async () => {
    vi.useFakeTimers();
    const plugin = fakePlugin({
      permission: "denied",
      afterRequest: "granted",
    });
    const { push, calls, registrations } = mutedPhone({
      plugin,
      result: { current: OK },
    });
    const source = new FakeTokenSource();
    const { permissionChecks } = observePluginCalls(plugin);
    source.emitSignedIn(credentials("user-1", "bearer-1"));
    // Denied: startup returns right after the permission read.
    const startupCheck = permissionChecks.count;
    push.start(source, NO_RESUME);
    await completed(permissionChecks, startupCheck);

    await push.setMutedSeverities("user-1", ["failure"]);
    const scheduledCheck = permissionChecks.count;
    await vi.advanceTimersByTimeAsync(1000);
    await completed(permissionChecks, scheduledCheck);
    expect(calls.registered).toEqual([]);

    await push.requestPermission();
    const firstRequest = registrations.count;
    plugin.emitRegistration("apns-token-1");
    await completed(registrations, firstRequest);

    expect(calls.registered).toHaveLength(1);
    expect(calls.registered[0].mutedSeverities).toEqual(["failure"]);
  });

  it("a bearer rotation or the same token again re-sends nothing; a set change sends once", async () => {
    vi.useFakeTimers();
    const {
      push,
      calls,
      source,
      registrations,
      permissionChecks,
      pluginRegisters,
    } = await registeredPhone(NO_RESUME, undefined);
    await push.setMutedSeverities("user-1", ["done"]);
    const firstSend = registrations.count;
    await vi.advanceTimersByTimeAsync(1000);
    await completed(registrations, firstSend);
    expect(calls.registered).toHaveLength(2);

    // A bearer refresh re-reads the login and the permission. The device
    // token is already in hand and the registration key ignores the bearer,
    // so this does not ask the provider or upload.
    const rotationCheck = permissionChecks.count;
    const rotationRegister = pluginRegisters.count;
    source.emitSignedIn(credentials("user-1", "bearer-2"));
    await completed(permissionChecks, rotationCheck);
    expect(pluginRegisters.count).toBe(rotationRegister);
    expect(calls.registered).toHaveLength(2);

    await push.setMutedSeverities("user-1", ["done", "info"]);
    const secondSend = registrations.count;
    await vi.advanceTimersByTimeAsync(1000);
    await completed(registrations, secondSend);
    expect(calls.registered).toHaveLength(3);
    expect(calls.registered[2].mutedSeverities).toEqual(["done", "info"]);
    expect(calls.registered[2].bearer).toBe("bearer-2");
  });

  it("rejects a set chosen while signed out and stores nothing", async () => {
    vi.useFakeTimers();
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = mutedPhone({ plugin, result: { current: OK } });
    const source = new FakeTokenSource();
    const tokenReads = observeTokenReads(source);
    // Signed out: startup returns as soon as the login read comes back null.
    const startupRead = tokenReads.count;
    push.start(source, NO_RESUME);
    await completed(tokenReads, startupRead);

    await expect(push.setMutedSeverities("user-1", ["done"])).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000);

    expect(window.localStorage.length).toBe(0);
    expect(calls.registered).toEqual([]);
  });
});

/**
 * One registration request on the wire at a time. The register boundary is
 * held open - each call waits for a hand-delivered result - so a switch
 * flipped while a send is out is exercised against the real object.
 */
describe("MobilePushRegistration with a registration in flight", () => {
  async function heldPhone(): Promise<{
    push: MobilePushRegistration;
    plugin: FakePlugin;
    resume: FakeSystemResume;
    sent: Array<readonly string[]>;
    requests: DependencyCalls<PushTokenFetchResult>;
    tokenReads: DependencyCalls<StoredCredentials | null>;
    permissionChecks: DependencyCalls<PermissionResult>;
    pluginRegisters: DependencyCalls<void>;
    settle: (index: number, result: PushTokenFetchResult) => Promise<void>;
  }> {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { permissionChecks, pluginRegisters } = observePluginCalls(plugin);
    const sent: Array<readonly string[]> = [];
    const requests = new DependencyCalls<PushTokenFetchResult>();
    const held: Array<{
      readonly response: Promise<PushTokenFetchResult>;
      readonly release: (result: PushTokenFetchResult) => void;
    }> = [];
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: (_authnBaseUrl, _bearer, body) => {
        sent.push(body.mutedSeverities);
        let release: (result: PushTokenFetchResult) => void = () => undefined;
        const response = new Promise<PushTokenFetchResult>((resolve) => {
          release = resolve;
        });
        held.push({ response, release });
        return requests.record(response);
      },
      removeToken: async () => OK,
    });
    // A held response is released only once its request has been observed,
    // which is after production attached its await to that same promise.
    const settle = async (
      index: number,
      result: PushTokenFetchResult,
    ): Promise<void> => {
      await requests.at(index);
      held[index].release(result);
      await held[index].response;
    };
    const source = new FakeTokenSource();
    const tokenReads = observeTokenReads(source);
    const resume = new FakeSystemResume();
    source.emitSignedIn(credentials("user-1", "bearer-1"));
    const startupRegister = pluginRegisters.count;
    push.start(source, resume);
    await completed(pluginRegisters, startupRegister);
    plugin.emitRegistration("apns-token-1");
    await requests.at(0);
    await settle(0, OK);
    expect(sent).toEqual([[]]);
    return {
      push,
      plugin,
      resume,
      sent,
      requests,
      tokenReads,
      permissionChecks,
      pluginRegisters,
      settle,
    };
  }

  async function establishQuickResumeWindow(input: {
    plugin: FakePlugin;
    resume: FakeSystemResume;
    requests: DependencyCalls<PushTokenFetchResult>;
    settle: (index: number, result: PushTokenFetchResult) => Promise<void>;
  }): Promise<void> {
    const registerCount = input.plugin.register.mock.calls.length;
    input.resume.emitResume();
    await drain();
    expect(input.plugin.register).toHaveBeenCalledTimes(registerCount + 1);
    input.plugin.emitRegistration("apns-token-1");
    await input.requests.at(1);
    await input.settle(1, OK);
  }

  it("retries an in-flight failed request once after a quick resume", async () => {
    vi.useFakeTimers();
    const { push, plugin, resume, sent, requests, settle } = await heldPhone();
    await establishQuickResumeWindow({ plugin, resume, requests, settle });

    await push.setMutedSeverities("user-1", ["failure"]);
    await vi.advanceTimersByTimeAsync(1_000);
    await requests.at(2);
    resume.emitResume();
    await drain();

    await settle(2, { kind: "network-error" });
    expect(push.registrationState()).toBe("failed");
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await requests.at(3);
    expect(sent[3]).toEqual(["failure"]);

    await settle(3, { kind: "network-error" });
    await drain();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests.count).toBe(4);
  });

  it("clears a quick-resume retry request when the in-flight send is accepted", async () => {
    vi.useFakeTimers();
    const { push, plugin, resume, sent, requests, settle } = await heldPhone();
    await establishQuickResumeWindow({ plugin, resume, requests, settle });

    await push.setMutedSeverities("user-1", ["failure"]);
    await vi.advanceTimersByTimeAsync(1_000);
    await requests.at(2);
    resume.emitResume();
    await drain();

    await settle(2, OK);
    await drain();
    await resume.resume();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([[], [], ["failure"]]);
    expect(requests.count).toBe(3);
    expect(push.registrationState()).toBe("registered");
  });

  it("holds a reverted set back while a send is out, then sends it once that send is accepted", async () => {
    vi.useFakeTimers();
    const {
      push,
      plugin,
      resume,
      sent,
      requests,
      permissionChecks,
      pluginRegisters,
      settle,
    } = await heldPhone();

    await push.setMutedSeverities("user-1", ["done"]);
    await vi.advanceTimersByTimeAsync(1000);
    await requests.at(1);
    expect(sent).toEqual([[], ["done"]]);

    // While that send is out the timer's attempt reads the permission and
    // stops at the in-flight guard.
    await push.setMutedSeverities("user-1", []);
    const inFlightCheck = permissionChecks.count;
    await vi.advanceTimersByTimeAsync(1000);
    await completed(permissionChecks, inFlightCheck);
    expect(sent).toHaveLength(2);

    await settle(1, OK);
    await vi.advanceTimersByTimeAsync(1000);
    await requests.at(2);
    expect(sent).toEqual([[], ["done"], []]);
    await settle(2, OK);

    await expect(push.getMutedSeverities("user-1")).resolves.toEqual(sent[2]);
    // The first resume refreshes the provider and upserts the current set.
    const refreshRegister = pluginRegisters.count;
    const refreshRequest = requests.count;
    resume.emitResume();
    await completed(pluginRegisters, refreshRegister);
    plugin.emitRegistration("apns-token-1");
    await requests.at(refreshRequest);
    expect(sent[refreshRequest]).toEqual([]);
  });

  it("sends the reverted set once a lost response settles, without waiting for a resume", async () => {
    vi.useFakeTimers();
    const { push, sent, requests, permissionChecks, settle } =
      await heldPhone();

    await push.setMutedSeverities("user-1", ["done"]);
    await vi.advanceTimersByTimeAsync(1000);
    await requests.at(1);
    await push.setMutedSeverities("user-1", []);
    const inFlightCheck = permissionChecks.count;
    await vi.advanceTimersByTimeAsync(1000);
    await completed(permissionChecks, inFlightCheck);
    expect(sent).toHaveLength(2);

    await settle(1, { kind: "network-error" });
    expect(push.registrationState()).toBe("failed");
    const repair = requests.count;
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await requests.at(repair);
    expect(sent[repair]).toEqual([]);
    expect(push.registrationState()).toBe("pending");
    await settle(repair, OK);
    expect(push.registrationState()).toBe("registered");
    await expect(push.getMutedSeverities("user-1")).resolves.toEqual(
      sent[repair],
    );
  });
});

/**
 * The controller is platform-agnostic by construction, so these cover the
 * things that are genuinely Android-shaped rather than re-running the iOS
 * suite: the `(platform, environment)` pair authn receives, the two distinct
 * permission shapes API 33 draws a line between, and the way a build with no
 * Firebase config fails - `register()` rejecting outright, which is a
 * different path from the `registrationError` event iOS uses.
 */
describe("MobilePushRegistration on Android", () => {
  function androidController(input: { readonly plugin: FakePlugin }): {
    push: MobilePushRegistration;
    calls: FetchCalls;
  } {
    return controllerFor({
      plugin: input.plugin,
      registerResult: OK,
      removeResult: OK,
      platform: "android",
      environment: "production",
    });
  }

  it("registers the FCM token as android/production", async () => {
    // API 33+: POST_NOTIFICATIONS is still unanswered, so the plugin reports
    // "prompt" and the runtime dialog is what grants it.
    const plugin = fakePlugin({
      permission: "prompt",
      afterRequest: "granted",
    });
    const { push, calls } = androidController({ plugin });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();
    plugin.emitRegistration("fcm-token-1");
    await drain();

    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    expect(calls.registered).toEqual([
      {
        bearer: "bearer-1",
        token: "fcm-token-1",
        platform: "android",
        // Never "sandbox": authn rejects that pairing outright.
        environment: "production",
        mutedSeverities: [],
      },
    ]);
  });

  it("skips the runtime prompt below API 33, where the plugin reports granted", async () => {
    // Pre-Tiramisu the plugin short-circuits `checkPermissions` to "granted",
    // so the controller must go straight to register() without a dialog.
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = androidController({ plugin });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();
    plugin.emitRegistration("fcm-token-1");
    await drain();

    expect(plugin.requestPermissions).not.toHaveBeenCalled();
    expect(plugin.register).toHaveBeenCalledTimes(1);
    expect(calls.registered).toHaveLength(1);
  });

  it("stops at a denied POST_NOTIFICATIONS without touching Firebase", async () => {
    const plugin = fakePlugin({ permission: "prompt", afterRequest: "denied" });
    const { push, calls } = androidController({ plugin });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();

    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);
  });

  it("survives a build with no google-services.json: register() rejects, nothing else breaks", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    // What FirebaseMessaging.getInstance() raises when the google-services
    // plugin was never applied, surfaced as a rejected plugin call.
    plugin.registerError = new Error("Default FirebaseApp is not initialized");
    const { push, calls } = androidController({ plugin });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();

    expect(plugin.register).toHaveBeenCalledTimes(1);
    expect(calls.registered).toEqual([]);
    expect(push.registrationState()).toBe("failed");

    // And a later signed-in app that DOES have the config still registers -
    // the failure left no latch behind.
    plugin.registerError = null;
    await source.setSignedIn(credentials("user-1", "bearer-2"));
    expect(plugin.register).toHaveBeenCalledTimes(2);
    plugin.emitRegistration("fcm-token-1");
    await drain();
    expect(calls.registered).toEqual([
      {
        bearer: "bearer-2",
        token: "fcm-token-1",
        platform: "android",
        environment: "production",
        mutedSeverities: [],
      },
    ]);
    expect(push.registrationState()).toBe("registered");
  });

  it("re-registers when FCM rotates the token", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = androidController({ plugin });
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));

    push.start(source, NO_RESUME);
    await drain();
    plugin.emitRegistration("fcm-token-1");
    await drain();
    plugin.emitRegistration("fcm-token-2");
    await drain();

    expect(calls.registered.map((call) => call.token)).toEqual([
      "fcm-token-1",
      "fcm-token-2",
    ]);
  });
});

describe("MobilePushRegistration failure and refresh", () => {
  async function registeredAddress(): Promise<{
    push: MobilePushRegistration;
    plugin: FakePlugin;
    source: FakeTokenSource;
    resume: FakeSystemResume;
    calls: FetchCalls;
    tokenReads: DependencyCalls<StoredCredentials | null>;
    permissionChecks: DependencyCalls<PermissionResult>;
    pluginRegisters: DependencyCalls<void>;
  }> {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    const source = new FakeTokenSource();
    const resume = new FakeSystemResume();
    const tokenReads = observeTokenReads(source);
    const { permissionChecks, pluginRegisters } = observePluginCalls(plugin);
    await source.setSignedIn(credentials("user-1", "bearer-1"));
    const startup = pluginRegisters.count;
    push.start(source, resume);
    await completed(pluginRegisters, startup);
    plugin.emitRegistration("apns-token-1");
    await drain();
    expect(calls.registered).toHaveLength(1);
    expect(calls.removed).toEqual([]);
    expect(push.registrationState()).toBe("registered");
    return {
      push,
      plugin,
      source,
      resume,
      calls,
      tokenReads,
      permissionChecks,
      pluginRegisters,
    };
  }

  /** A granted resume that asks the provider and waits for its callback. */
  async function beginRefresh(phone: {
    readonly resume: FakeSystemResume;
    readonly plugin: FakePlugin;
    readonly pluginRegisters: DependencyCalls<void>;
  }): Promise<void> {
    const next = phone.pluginRegisters.count;
    phone.resume.emitResume();
    await completed(phone.pluginRegisters, next);
    expect(phone.plugin.requestPermissions).not.toHaveBeenCalled();
  }

  async function holdingPhone(): Promise<{
    push: MobilePushRegistration;
    plugin: FakePlugin;
    sent: string[];
    requests: DependencyCalls<PushTokenFetchResult>;
    pluginRegisters: DependencyCalls<void>;
    settle: (index: number, result: PushTokenFetchResult) => Promise<void>;
  }> {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    const { pluginRegisters } = observePluginCalls(plugin);
    const sent: string[] = [];
    const requests = new DependencyCalls<PushTokenFetchResult>();
    const held: Array<{
      readonly response: Promise<PushTokenFetchResult>;
      readonly release: (result: PushTokenFetchResult) => void;
    }> = [];
    const push = new MobilePushRegistration({
      plugin,
      authnBaseUrl: AUTHN_URL,
      platform: "ios",
      environment: "sandbox",
      registerToken: (_authnBaseUrl, _bearer, body) => {
        sent.push(body.token);
        let release: (result: PushTokenFetchResult) => void = () => undefined;
        const response = new Promise<PushTokenFetchResult>((resolve) => {
          release = resolve;
        });
        held.push({ response, release });
        return requests.record(response);
      },
      removeToken: async () => OK,
    });
    const settle = async (
      index: number,
      result: PushTokenFetchResult,
    ): Promise<void> => {
      await requests.at(index);
      held[index].release(result);
      await held[index].response;
    };
    const source = new FakeTokenSource();
    await source.setSignedIn(credentials("user-1", "bearer-1"));
    const startup = pluginRegisters.count;
    push.start(source, NO_RESUME);
    await completed(pluginRegisters, startup);
    return { push, plugin, sent, requests, pluginRegisters, settle };
  }

  function parseJson(text: string): unknown {
    const value: unknown = JSON.parse(text);
    return value;
  }

  function recordFromPayload(payload: unknown): Record<string, unknown> | null {
    if (typeof payload === "string") {
      try {
        return recordFromPayload(parseJson(payload));
      } catch {
        return null;
      }
    }
    if (payload instanceof Uint8Array) {
      return recordFromPayload(new TextDecoder().decode(payload));
    }
    return isPlainRecord(payload) ? payload : null;
  }

  function readTag(
    event: Record<string, unknown>,
    name: string,
  ): string | null {
    const tags = event["tags"];
    if (!isPlainRecord(tags) || !(name in tags)) return null;
    const value = tags[name];
    return typeof value === "string" ? value : null;
  }

  /**
   * The mobile package depends on `@sentry/browser`, which does not export
   * the envelope decoder. This reads the same length-prefixed items the
   * transport sends.
   */
  function envelopeItems(
    body: string | Uint8Array,
  ): Array<[Record<string, unknown>, string]> {
    const bytes =
      typeof body === "string" ? new TextEncoder().encode(body) : body.slice();
    let offset = 0;
    const readLine = (): string => {
      const start = offset;
      while (offset < bytes.length && bytes[offset] !== 10) {
        offset += 1;
      }
      const line = new TextDecoder().decode(bytes.slice(start, offset));
      if (bytes[offset] === 10) {
        offset += 1;
      }
      return line;
    };
    readLine();
    const items: Array<[Record<string, unknown>, string]> = [];
    while (offset < bytes.length) {
      const headerLine = readLine();
      if (headerLine.length === 0) {
        continue;
      }
      const header: unknown = parseJson(headerLine);
      if (!isPlainRecord(header)) {
        break;
      }
      const length = header["length"];
      let payload: string;
      if (typeof length === "number") {
        const end = offset + length;
        payload = new TextDecoder().decode(bytes.slice(offset, end));
        offset = end;
        if (bytes[offset] === 10) {
          offset += 1;
        }
      } else {
        payload = readLine();
      }
      items.push([header, payload]);
    }
    return items;
  }

  function failureEvents(
    bodies: ReadonlyArray<string | Uint8Array>,
  ): Record<string, unknown>[] {
    const events: Record<string, unknown>[] = [];
    for (const body of bodies) {
      for (const item of envelopeItems(body)) {
        const record = recordFromPayload(item[1]);
        if (record?.["message"] === "Mobile push registration failed") {
          events.push(record);
        }
      }
    }
    return events;
  }

  it("removes the last native address when sign-out arrives during a refresh", async () => {
    const phone = await registeredAddress();
    await beginRefresh(phone);
    expect(phone.push.registrationState()).toBe("pending");
    expect(phone.calls.registered).toHaveLength(1);

    await phone.source.setSignedOut();
    expect(phone.calls.removed).toEqual([
      { bearer: "bearer-1", token: "apns-token-1" },
    ]);
    phone.plugin.emitRegistration("apns-token-2");
    await drain();
    expect(phone.calls.registered).toHaveLength(1);
    expect(phone.calls.removed).toEqual([
      { bearer: "bearer-1", token: "apns-token-1" },
    ]);
    expect(phone.push.registrationState()).not.toBe("registered");
    expect(phone.plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it("removes the last native address after a provider failure during a refresh", async () => {
    const phone = await registeredAddress();
    await beginRefresh(phone);
    phone.plugin.emitRegistrationError("native-provider-secret");
    await drain();
    expect(phone.push.registrationState()).toBe("failed");
    expect(phone.calls.registered).toHaveLength(1);

    await phone.source.setSignedOut();
    expect(phone.calls.removed).toEqual([
      { bearer: "bearer-1", token: "apns-token-1" },
    ]);
    expect(phone.push.registrationState()).toBe("pending");
    expect(phone.plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it("removes the last native address after the provider callback times out", async () => {
    vi.useFakeTimers();
    const phone = await registeredAddress();
    await beginRefresh(phone);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(phone.push.registrationState()).toBe("pending");
    expect(phone.calls.registered).toHaveLength(1);
    expect(phone.calls.removed).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(phone.push.registrationState()).toBe("failed");
    await phone.source.setSignedOut();
    expect(phone.calls.removed).toEqual([
      { bearer: "bearer-1", token: "apns-token-1" },
    ]);
    expect(phone.plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it("lets Retry bypass the resume window and dedupes while the callback is pending", async () => {
    const phone = await registeredAddress();
    const refresh = phone.pluginRegisters.count;
    phone.resume.emitResume();
    await completed(phone.pluginRegisters, refresh);
    phone.plugin.emitRegistration("apns-token-1");
    await drain();
    expect(phone.calls.registered).toHaveLength(2);
    expect(phone.push.registrationState()).toBe("registered");

    const reads = phone.tokenReads.count;
    const checks = phone.permissionChecks.count;
    const registers = phone.pluginRegisters.count;
    phone.resume.emitResume();
    await completed(phone.tokenReads, reads);
    await completed(phone.permissionChecks, checks);
    expect(phone.pluginRegisters.count).toBe(registers);
    expect(phone.calls.registered).toHaveLength(2);

    await phone.push.retryRegistration();
    expect(phone.pluginRegisters.count).toBe(registers + 1);
    await phone.push.retryRegistration();
    expect(phone.pluginRegisters.count).toBe(registers + 1);

    phone.plugin.emitRegistration("apns-token-1");
    await drain();
    expect(phone.calls.registered).toHaveLength(3);
    expect(phone.calls.registered[2]).toEqual({
      bearer: "bearer-1",
      token: "apns-token-1",
      platform: "ios",
      environment: "sandbox",
      mutedSeverities: [],
    });
    expect(phone.push.registrationState()).toBe("registered");
    expect(phone.plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it("tells subscribers when a failure and a retry change registration", async () => {
    const phone = await registeredAddress();
    const seen: PushRegistrationState[] = [];
    const subscription = phone.push.onRegistrationChange(() => {
      seen.push(phone.push.registrationState());
    });
    phone.plugin.emitRegistrationError("plugin-raw-secret");
    expect(phone.push.registrationState()).toBe("failed");
    expect(seen).toEqual(["failed"]);

    await phone.push.retryRegistration();
    expect(seen).toEqual(["failed", "pending"]);
    expect(phone.push.registrationState()).toBe("pending");
    subscription.dispose();

    phone.plugin.emitRegistrationError("plugin-raw-secret-again");
    expect(phone.push.registrationState()).toBe("failed");
    expect(seen).toEqual(["failed", "pending"]);
  });

  it("a listener that fails to attach is a failed registration", async () => {
    const plugin = fakePlugin({
      permission: "granted",
      afterRequest: "granted",
    });
    plugin.rejectListener = "registration";
    const { push, calls } = controller({
      plugin,
      registerResult: OK,
      removeResult: OK,
    });
    push.start(new FakeTokenSource(), NO_RESUME);
    await drain();

    expect(push.registrationState()).toBe("failed");
    expect(plugin.register).not.toHaveBeenCalled();
    expect(calls.registered).toEqual([]);
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
  });

  it("keeps a native failure when an in-flight upload later succeeds", async () => {
    const phone = await holdingPhone();
    phone.plugin.emitRegistration("apns-token-1");
    await phone.requests.at(0);
    phone.plugin.emitRegistrationError("native-provider-secret");
    expect(phone.push.registrationState()).toBe("failed");

    await phone.settle(0, OK);
    expect(phone.push.registrationState()).toBe("failed");
    expect(phone.sent).toEqual(["apns-token-1"]);
  });

  it("uploads a token that arrived during a failed send", async () => {
    vi.useFakeTimers();
    const phone = await holdingPhone();
    phone.plugin.emitRegistration("apns-token-1");
    await phone.requests.at(0);
    phone.plugin.emitRegistration("apns-token-2");
    await phone.settle(0, { kind: "network-error" });
    expect(phone.push.registrationState()).toBe("failed");
    expect(phone.sent).toEqual(["apns-token-1"]);

    await vi.advanceTimersByTimeAsync(999);
    expect(phone.sent).toEqual(["apns-token-1"]);
    await vi.advanceTimersByTimeAsync(1);
    await phone.requests.at(1);
    expect(phone.sent).toEqual(["apns-token-1", "apns-token-2"]);
    expect(phone.push.registrationState()).toBe("pending");
    await phone.settle(1, OK);
    expect(phone.push.registrationState()).toBe("registered");
  });

  it("sends a sanitized registration failure and drops raw plugin and network text", async () => {
    const bodies: Array<string | Uint8Array> = [];
    init({
      dsn: "https://public@o0.ingest.sentry.io/0",
      defaultIntegrations: false,
      integrations: [],
      transport: (options) =>
        createTransport(
          options,
          (request: { readonly body: string | Uint8Array }) => {
            bodies.push(request.body);
            return Promise.resolve({
              statusCode: 200,
              headers: {
                "x-sentry-rate-limits": null,
                "retry-after": null,
              },
            });
          },
        ),
    });
    try {
      getGlobalScope().setUser({
        id: "user-secret-id",
        email: "secret-user@example.com",
      });
      getIsolationScope().setContext("account", {
        token: "isolation-context-secret",
      });
      getCurrentScope().setExtra("plugin", "current-scope-extra-secret");
      getCurrentScope().addBreadcrumb({ message: "breadcrumb-secret" });
      getGlobalScope().addEventProcessor((event: Event) => {
        event.user = { email: "processor-secret@example.com" };
        event.request = { url: "https://secret.example/raw-plugin-token" };
        event.breadcrumbs = [{ message: "processor-breadcrumb-secret" }];
        event.contexts = { secret: { value: "context-secret" } };
        event.extra = { raw: "network-body-secret" };
        return event;
      });

      const plugin = fakePlugin({
        permission: "granted",
        afterRequest: "granted",
      });
      const push = new MobilePushRegistration({
        plugin,
        authnBaseUrl: AUTHN_URL,
        platform: "ios",
        environment: "sandbox",
        registerToken: async () => {
          throw new Error("upload-threw-bearer-SECRET");
        },
        removeToken: async () => OK,
      });
      const source = new FakeTokenSource();
      await source.setSignedIn(credentials("user-1", "bearer-1"));
      push.start(source, NO_RESUME);
      await drain();
      plugin.emitRegistrationError("plugin-says-SECRET-apns");
      await drain();
      plugin.emitRegistration("apns-token-1");
      await drain();
      expect(push.registrationState()).toBe("failed");
      await flush(2_000);

      const events = failureEvents(bodies);
      expect(
        events.map((event) => readTag(event, "push.failure")).sort(),
      ).toEqual(["provider-error", "upload-error"]);
      for (const event of events) {
        expect(event["message"]).toBe("Mobile push registration failed");
        expect(event["level"]).toBe("error");
        expect(event).not.toHaveProperty("user");
        expect(event).not.toHaveProperty("breadcrumbs");
        expect(event).not.toHaveProperty("extra");
        expect(event).not.toHaveProperty("request");
        // The SDK attaches its own trace after the allowlist. The seeded
        // context must not survive that.
        const contexts = event["contexts"];
        if (isPlainRecord(contexts)) {
          expect(contexts).not.toHaveProperty("secret");
        }
        const text = JSON.stringify(event);
        expect(text).not.toContain("secret");
        expect(text).not.toContain("SECRET");
      }
    } finally {
      await close();
    }
  });
});

describe("pushRegistrationTarget", () => {
  it("pins Android to production and tracks the build flavor on iOS", () => {
    expect(pushRegistrationTarget("android", true)).toEqual({
      platform: "android",
      environment: "production",
    });
    expect(pushRegistrationTarget("android", false)).toEqual({
      platform: "android",
      environment: "production",
    });
    expect(pushRegistrationTarget("ios", true)).toEqual({
      platform: "ios",
      environment: "sandbox",
    });
    expect(pushRegistrationTarget("ios", false)).toEqual({
      platform: "ios",
      environment: "production",
    });
  });

  it("has no target off-device, so the web entry builds no controller", () => {
    expect(pushRegistrationTarget("web", true)).toBeNull();
    expect(pushRegistrationTarget("", false)).toBeNull();
  });
});

describe("activationPayloadFromPushData", () => {
  it("maps chat and epic routes by id presence", () => {
    expect(
      activationPayloadFromPushData({
        entryId: "e",
        epicId: "ep",
        chatId: "ch",
      }),
    ).toEqual({
      kind: "notificationActivation",
      version: 1,
      route: { kind: "chat", epicId: "ep", chatId: "ch" },
      feed: { source: "cloud", id: "e" },
      originHostId: null,
    });
    expect(
      activationPayloadFromPushData({
        entryId: "e",
        epicId: "ep",
        chatId: null,
      }),
    ).toEqual({
      kind: "notificationActivation",
      version: 1,
      route: { kind: "epic", epicId: "ep" },
      feed: { source: "cloud", id: "e" },
      originHostId: null,
    });
  });

  it("carries the bot, thread and row on a chat route when the push names a bot, and leaves a chat route without one unchanged", () => {
    expect(
      activationPayloadFromPushData({
        entryId: "e",
        epicId: "ep",
        chatId: "ch",
        botId: "bot-1",
        threadId: "th-1",
        messageId: "m-1",
      }),
    ).toEqual({
      kind: "notificationActivation",
      version: 1,
      route: {
        kind: "chat",
        epicId: "ep",
        chatId: "ch",
        botId: "bot-1",
        threadId: "th-1",
        messageId: "m-1",
      },
      feed: { source: "cloud", id: "e" },
      originHostId: null,
    });
    // A row of the channel itself has no thread.
    expect(
      activationPayloadFromPushData({
        entryId: "e",
        epicId: "ep",
        chatId: "ch",
        botId: "bot-1",
      }),
    ).toMatchObject({
      route: {
        kind: "chat",
        botId: "bot-1",
        threadId: null,
        messageId: null,
      },
    });
    // Bot fields without a bot are not carried.
    expect(
      activationPayloadFromPushData({
        entryId: "e",
        epicId: "ep",
        chatId: "ch",
        threadId: "th-1",
        messageId: "m-1",
      }),
    ).toMatchObject({ route: { kind: "chat", epicId: "ep", chatId: "ch" } });
    expect(
      activationPayloadFromPushData({
        entryId: "e",
        epicId: "ep",
        chatId: "ch",
        threadId: "th-1",
      }),
    ).toHaveProperty("route", { kind: "chat", epicId: "ep", chatId: "ch" });
  });

  it("degrades unroutable or junk data to {} — the bridge opens the center", () => {
    // No epic to route to.
    expect(
      activationPayloadFromPushData({
        entryId: "e",
        epicId: null,
        chatId: null,
      }),
    ).toEqual({});
    // No feed identity to acknowledge.
    expect(
      activationPayloadFromPushData({ epicId: "ep", chatId: null }),
    ).toEqual({});
    expect(activationPayloadFromPushData(undefined)).toEqual({});
    expect(activationPayloadFromPushData("junk")).toEqual({});
  });
});
