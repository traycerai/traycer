import { afterEach, describe, expect, it, vi } from "vitest";

const captureFailure = vi.hoisted(() => vi.fn());
vi.mock("@sentry/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/browser")>()),
  captureMessage: captureFailure,
}));
import type { PluginListenerHandle } from "@capacitor/core";
import type {
  StoredCredentials,
  SystemResumeEvent,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type {
  BindingAnswer,
  BindingEnvelope,
  PushTokenFetchResult,
  RegisterDevicePushTokenInput,
} from "@traycer-clients/shared/auth/push-token-fetcher";
import {
  MobilePushRegistration,
  type CapacitorPushPermissionState,
  type PushNotificationAction,
  type PushNotificationsPluginSlice,
  type PushRegistrationError,
  type PushRegistrationToken,
  type PushTokenSource,
  type SystemResumeSource,
} from "../src/push-registration";
import type {
  CredentialCommit,
  PushBindingPluginSlice,
  StampedRegister,
} from "../src/push-binding";

const AUTHN = "https://authn.example.test";
const ENVELOPE: BindingEnvelope = {
  stamp: "stamp-encoded",
  signature: "signature-encoded",
  publicKey: null,
};
const APPLIED: BindingAnswer = {
  outcome: "applied",
  closedReason: null,
  incarnation: 7,
  bindingRevision: 12,
  prefRevision: 4,
};
const OK_WITH_ANSWER: PushTokenFetchResult = { kind: "ok", answer: APPLIED };
const NO_RESUME: SystemResumeSource = {
  onSystemResumed: (_handler: (event: SystemResumeEvent) => void) => ({
    dispose: () => undefined,
  }),
};

class FakeSystemResume implements SystemResumeSource {
  private handler: ((event: SystemResumeEvent) => void) | null = null;

  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable {
    this.handler = handler;
    return { dispose: () => (this.handler = null) };
  }

  emit(): void {
    this.handler?.({ backgroundedForMs: null, screenLocked: false });
  }
}

function bearer(familyId: string): string {
  const payload = btoa(JSON.stringify({ familyId, exp: 4_102_444_800 }))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `header.${payload}.signature`;
}

function bearerExpiringAt(exp: number): string {
  const payload = btoa(JSON.stringify({ exp }))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `header.${payload}.signature`;
}

function credentials(token: string, userId: string): StoredCredentials {
  return {
    token,
    refreshToken: `refresh-${userId}`,
    savedAt: "2026-12-01T00:00:00.000Z",
    user: { id: userId, email: `${userId}@example.test`, name: userId },
  };
}

class FakeNotifications implements PushNotificationsPluginSlice {
  private readonly listeners = new Map<string, unknown>();
  registerCalls = 0;
  permission: CapacitorPushPermissionState = "granted";
  permissionChecks = 0;
  permissionGate: Promise<void> | null = null;
  permissionStarted: () => void = () => undefined;

  holdNextPermissionCheck(gate: Promise<void>, started: () => void): void {
    this.permissionGate = gate;
    this.permissionStarted = started;
  }

  async checkPermissions(): Promise<{
    readonly receive: CapacitorPushPermissionState;
  }> {
    this.permissionChecks += 1;
    const gate = this.permissionGate;
    if (gate !== null) {
      this.permissionGate = null;
      this.permissionStarted();
      await gate;
    }
    return { receive: this.permission };
  }

  async requestPermissions(): Promise<{
    readonly receive: CapacitorPushPermissionState;
  }> {
    return { receive: this.permission };
  }

  async register(): Promise<void> {
    this.registerCalls += 1;
  }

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
    eventName:
      | "registration"
      | "registrationError"
      | "pushNotificationActionPerformed",
    listener:
      | ((token: PushRegistrationToken) => void)
      | ((error: PushRegistrationError) => void)
      | ((action: PushNotificationAction) => void),
  ): Promise<PluginListenerHandle> {
    this.listeners.set(eventName, listener);
    return { remove: async () => undefined };
  }

  emitRegistration(value: string): void {
    this.emit("registration", { value });
  }

  private emit(eventName: string, event: unknown): void {
    const listener: unknown = this.listeners.get(eventName);
    if (typeof listener === "function") {
      Reflect.apply(listener, undefined, [event]);
    }
  }
}

class FakeBinding implements PushBindingPluginSlice {
  readonly events: string[];
  readonly bootCalls: Array<{
    readonly origin: string;
    readonly platform: "ios" | "android";
    readonly environment: "sandbox" | "production";
  }> = [];
  readonly transitions: Array<{
    readonly bootId: string;
    readonly commitSeq: number;
    readonly present: boolean;
    readonly userId: string | null;
    readonly familyId: string | null;
  }> = [];
  readonly providerTokens: string[] = [];
  readonly imports: Array<{
    readonly userId: string;
    readonly set: readonly string[];
  }> = [];
  readonly edits: Array<{
    readonly incarnation: number;
    readonly userId: string;
    readonly set: readonly string[];
  }> = [];
  readonly editAttempts: Array<{
    readonly incarnation: number;
    readonly userId: string;
    readonly set: readonly string[];
  }> = [];
  readonly mutedSetCalls: string[] = [];
  readonly stampCalls: Array<{
    readonly incarnation: number;
    readonly generation: number;
  }> = [];
  readonly acknowledgements: Array<{
    readonly requestId: string;
    readonly status: number;
    readonly answer: BindingAnswer | null;
  }> = [];
  readonly staged: Array<{
    readonly userId: string;
    readonly familyId: string;
    readonly bearer: string;
  }> = [];
  readonly stampQueue: Array<StampedRegister | null> = [];
  readonly ackQueue: Array<{
    readonly reopen: boolean;
    readonly incarnation: number | null;
  }> = [];
  readonly muted: { set: readonly string[] | null } = { set: null };
  readonly rejectedProviderTokens = new Set<string>();
  readonly unappliedCommitSeqs = new Set<number>();
  readonly providerTokenGates = new Map<
    string,
    Promise<{ readonly generation: number }>
  >();
  rejectBoot = false;
  bootGate: Promise<void> | null = null;
  bootStarted: () => void = () => undefined;
  rejectNextEdit = false;
  transitionFailuresRemaining = 0;
  nextIncarnation = 7;
  activeIncarnation: number | null = null;
  transitionGate: Promise<void> | null = null;
  transitionStarted: () => void = () => undefined;
  ackGate: Promise<void> | null = null;
  ackStarted: () => void = () => undefined;
  stampGate: Promise<void> | null = null;
  stampStarted: () => void = () => undefined;
  cacheValueWhenEdited: string | null = null;

  constructor(events: string[]) {
    this.events = events;
  }

  async boot(options: {
    readonly origin: string;
    readonly platform: "ios" | "android";
    readonly environment: "sandbox" | "production";
  }): Promise<{ readonly bootId: string }> {
    this.events.push("boot");
    this.bootCalls.push(options);
    if (this.bootGate !== null) {
      this.bootStarted();
      await this.bootGate;
    }
    if (this.rejectBoot) throw new Error("native binding unavailable");
    return { bootId: "boot-1" };
  }

  async stageCleanup(options: {
    readonly userId: string;
    readonly familyId: string;
    readonly bearer: string;
  }): Promise<void> {
    this.staged.push(options);
  }

  async transition(options: {
    readonly bootId: string;
    readonly commitSeq: number;
    readonly present: boolean;
    readonly userId: string | null;
    readonly familyId: string | null;
  }): Promise<{
    readonly applied: boolean;
    readonly incarnation: number | null;
  }> {
    this.events.push("transition");
    this.transitions.push(options);
    // Native's serial fence stops accepting edits for the old login as soon
    // as a transition starts, even while its durable write is still pending.
    this.activeIncarnation = null;
    if (this.transitionGate !== null) {
      this.transitionStarted();
      await this.transitionGate;
    }
    if (this.transitionFailuresRemaining > 0) {
      this.transitionFailuresRemaining -= 1;
      throw new Error("transition failed");
    }
    if (this.unappliedCommitSeqs.has(options.commitSeq)) {
      return { applied: false, incarnation: null };
    }
    const incarnation = options.present ? this.nextIncarnation++ : null;
    this.activeIncarnation = incarnation;
    return { applied: true, incarnation };
  }

  async providerToken(options: {
    readonly token: string;
  }): Promise<{ readonly generation: number }> {
    this.providerTokens.push(options.token);
    const gate = this.providerTokenGates.get(options.token);
    if (gate !== undefined) return gate;
    if (this.rejectedProviderTokens.has(options.token)) {
      throw new Error("provider handoff failed");
    }
    return { generation: this.providerTokens.length };
  }

  async mutedSet(options: {
    readonly userId: string;
  }): Promise<{ readonly set: readonly string[] | null }> {
    this.mutedSetCalls.push(options.userId);
    return this.muted;
  }

  async importMutedSet(options: {
    readonly userId: string;
    readonly set: readonly string[];
  }): Promise<void> {
    this.imports.push(options);
  }

  async edit(options: {
    readonly incarnation: number;
    readonly userId: string;
    readonly set: readonly string[];
  }): Promise<void> {
    this.cacheValueWhenEdited = window.localStorage.getItem(
      "traycer.push.mutedSeverities:user-a",
    );
    this.events.push("edit");
    this.editAttempts.push(options);
    if (this.activeIncarnation !== options.incarnation) {
      throw new Error("incarnation is no longer active");
    }
    if (this.rejectNextEdit) {
      this.rejectNextEdit = false;
      throw new Error("native edit failed");
    }
    this.edits.push(options);
    this.muted.set = options.set;
  }

  async stampRegister(options: {
    readonly incarnation: number;
    readonly generation: number;
  }): Promise<{ readonly request: StampedRegister | null }> {
    this.stampCalls.push(options);
    const gate = this.stampGate;
    if (gate !== null) {
      this.stampStarted();
      await gate;
    }
    return { request: this.stampQueue.shift() ?? null };
  }

  async ack(options: {
    readonly requestId: string;
    readonly status: number;
    readonly answer: BindingAnswer | null;
  }): Promise<{
    readonly reopen: boolean;
    readonly incarnation: number | null;
  }> {
    this.acknowledgements.push(options);
    const result = this.ackQueue.shift() ?? {
      reopen: false,
      incarnation: null,
    };
    const gate = this.ackGate;
    if (gate !== null) {
      this.ackStarted();
      await gate;
    }
    return result;
  }
}

class FakeTokenSource implements PushTokenSource {
  private readonly changeListeners = new Set<
    (change: TokenStoreChange) => void
  >();
  private readonly commitListeners = new Set<
    (commit: CredentialCommit) => void
  >();
  private revision = 0;
  private seq = 0;
  private beforeChange: ((current: StoredCredentials) => Promise<void>) | null =
    null;
  private announceGate: Promise<void> = Promise.resolve();
  private announceStarted: () => void = () => undefined;
  skipStartupCommit = false;
  readonly events: string[];
  current: StoredCredentials | null;

  constructor(current: StoredCredentials | null, events: string[]) {
    this.current = current;
    this.events = events;
  }

  async get(): Promise<StoredCredentials | null> {
    return this.current;
  }

  subscribe(listener: (change: TokenStoreChange) => void): Disposable {
    this.changeListeners.add(listener);
    return { dispose: () => this.changeListeners.delete(listener) };
  }

  subscribeCommits(listener: (commit: CredentialCommit) => void): Disposable {
    this.commitListeners.add(listener);
    return { dispose: () => this.commitListeners.delete(listener) };
  }

  holdAnnouncement(gate: Promise<void>, started: () => void): void {
    this.announceGate = gate;
    this.announceStarted = started;
  }

  async announceCurrent(): Promise<void> {
    this.events.push("announceCurrent");
    this.announceStarted();
    await this.announceGate;
    if (!this.skipStartupCommit) this.emitCommit(this.current);
  }

  setBeforeDestructiveChange(
    hook: ((current: StoredCredentials) => Promise<void>) | null,
  ): void {
    this.beforeChange = hook;
  }

  async signIn(value: StoredCredentials): Promise<void> {
    const current = this.current;
    if (current !== null && this.beforeChange !== null) {
      await this.beforeChange(current);
    }
    this.current = value;
    this.emitCommit(value);
    this.revision += 1;
    const change: TokenStoreChange = {
      present: true,
      userId: value.user.id,
      revision: this.revision,
    };
    for (const listener of this.changeListeners) listener(change);
  }

  notifyCurrent(): void {
    const current = this.current;
    if (current === null) return;
    this.revision += 1;
    const change: TokenStoreChange = {
      present: true,
      userId: current.user.id,
      revision: this.revision,
    };
    for (const listener of this.changeListeners) listener(change);
  }

  async signOut(): Promise<void> {
    const current = this.current;
    if (current !== null && this.beforeChange !== null) {
      await this.beforeChange(current);
    }
    this.current = null;
    this.emitCommit(null);
    this.revision += 1;
    const change: TokenStoreChange = {
      present: false,
      userId: null,
      revision: this.revision,
    };
    for (const listener of this.changeListeners) listener(change);
  }

  private emitCommit(value: StoredCredentials | null): void {
    this.seq += 1;
    const commit: CredentialCommit = { seq: this.seq, credentials: value };
    for (const listener of this.commitListeners) listener(commit);
  }
}

interface RegisterCall {
  readonly bearer: string;
  readonly body: RegisterDevicePushTokenInput;
}

interface RemoveCall {
  readonly bearer: string;
  readonly token: string;
  readonly binding: BindingEnvelope | null;
}

interface RemoveGate {
  readonly gate: Promise<PushTokenFetchResult>;
  readonly started: () => void;
}

interface Setup {
  readonly push: MobilePushRegistration;
  readonly binding: FakeBinding;
  readonly plugin: FakeNotifications;
  readonly source: FakeTokenSource;
  readonly events: string[];
  readonly registers: RegisterCall[];
  readonly removes: RemoveCall[];
  readonly networkLog: string[];
  readonly registerResults: PushTokenFetchResult[];
  readonly holdNextRemove: (
    gate: Promise<PushTokenFetchResult>,
    started: () => void,
  ) => void;
}

function setup(input: {
  readonly current: StoredCredentials | null;
  readonly binding: FakeBinding;
  readonly registerResult: PushTokenFetchResult;
  readonly removeResult: PushTokenFetchResult;
}): Setup {
  const events = input.binding.events;
  const plugin = new FakeNotifications();
  const source = new FakeTokenSource(input.current, events);
  const registers: RegisterCall[] = [];
  const removes: RemoveCall[] = [];
  const networkLog: string[] = [];
  const registerResults: PushTokenFetchResult[] = [];
  const removeGates: RemoveGate[] = [];
  const push = new MobilePushRegistration({
    plugin,
    authnBaseUrl: AUTHN,
    platform: "ios",
    environment: "sandbox",
    binding: input.binding,
    registerToken: async (_origin, bearerToken, body) => {
      networkLog.push(`register:start:${bearerToken}:${body.token}`);
      registers.push({ bearer: bearerToken, body });
      const result = registerResults.shift() ?? input.registerResult;
      networkLog.push(
        `register:end:${bearerToken}:${body.token}:${result.kind}`,
      );
      return result;
    },
    removeToken: async (_origin, bearerToken, token, binding) => {
      networkLog.push(`remove:start:${bearerToken}:${token}`);
      removes.push({ bearer: bearerToken, token, binding });
      const pending = removeGates.shift();
      try {
        if (pending !== undefined) {
          pending.started();
          const result = await pending.gate;
          networkLog.push(`remove:end:${bearerToken}:${token}:${result.kind}`);
          return result;
        }
        networkLog.push(
          `remove:end:${bearerToken}:${token}:${input.removeResult.kind}`,
        );
        return input.removeResult;
      } catch (error) {
        networkLog.push(`remove:reject:${bearerToken}:${token}`);
        throw error;
      }
    },
  });
  return {
    push,
    binding: input.binding,
    plugin,
    source,
    events,
    registers,
    removes,
    networkLog,
    registerResults,
    holdNextRemove: (gate, started) => removeGates.push({ gate, started }),
  };
}

async function startAndWait(input: Setup): Promise<void> {
  input.push.start(input.source, NO_RESUME);
  await vi.waitFor(() => expect(input.binding.transitions).toHaveLength(1));
  await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
}

async function startRegistered(
  input: Setup,
  providerToken: string,
): Promise<void> {
  await startAndWait(input);
  input.plugin.emitRegistration(providerToken);
  await vi.waitFor(() => expect(input.registers).toHaveLength(1));
  await vi.waitFor(() =>
    expect(input.push.registrationState()).toBe("registered"),
  );
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function holdRemove(input: Setup): {
  readonly started: Promise<void>;
  readonly resolve: (result: PushTokenFetchResult) => void;
  readonly reject: (reason: unknown) => void;
} {
  const response = deferred<PushTokenFetchResult>();
  const started = deferred<void>();
  input.holdNextRemove(response.promise, () => started.resolve(undefined));
  return {
    started: started.promise,
    resolve: response.resolve,
    reject: response.reject,
  };
}

function holdTransition(binding: FakeBinding): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  const transition = deferred<void>();
  const started = deferred<void>();
  binding.transitionGate = transition.promise;
  binding.transitionStarted = () => started.resolve(undefined);
  return {
    started: started.promise,
    release: () => {
      binding.transitionGate = null;
      transition.resolve(undefined);
    },
  };
}

function holdPermission(input: Setup): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  const permission = deferred<void>();
  const started = deferred<void>();
  input.plugin.holdNextPermissionCheck(permission.promise, () =>
    started.resolve(undefined),
  );
  return {
    started: started.promise,
    release: () => permission.resolve(undefined),
  };
}

function stampedRegister(input: {
  readonly requestId: string;
  readonly token: string;
  readonly set: readonly string[];
  readonly binding: BindingEnvelope;
}): StampedRegister {
  return {
    requestId: input.requestId,
    token: input.token,
    mutedSeverities: input.set,
    binding: input.binding,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("MobilePushRegistration native binding", () => {
  it("boots first and sends the startup commit to transition with its boot id and sequence", async () => {
    const events: string[] = [];
    const binding = new FakeBinding(events);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);

    expect(events.slice(0, 3)).toEqual([
      "boot",
      "announceCurrent",
      "transition",
    ]);
    expect(binding.bootCalls).toEqual([
      { origin: AUTHN, platform: "ios", environment: "sandbox" },
    ]);
    expect(binding.transitions).toEqual([
      {
        bootId: "boot-1",
        commitSeq: 1,
        present: true,
        userId: "user-a",
        familyId: "family-a",
      },
    ]);
  });

  it("does not send A's bearer after A-to-B commits while A's register is waiting", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "login-a-request",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "login-b-request",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: null,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));

    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const bearerA = bearer("family-a");
    const bearerB = bearer("family-b");

    await input.source.signIn(credentials(bearerA, "user-a"));
    await transitionStarted;
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(1));
    await input.source.signIn(credentials(bearerB, "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThanOrEqual(2),
    );

    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(input.registers.length).toBeGreaterThan(0));

    expect(
      input.registers.every(({ bearer: sentBearer }) => sentBearer !== bearerA),
    ).toBe(true);
    expect(input.registers.map(({ bearer: sentBearer }) => sentBearer)).toEqual(
      [bearerB],
    );
  });

  it("does not fall back to an unstamped register before the startup login commits", async () => {
    const binding = new FakeBinding([]);
    binding.unappliedCommitSeqs.add(1);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token"),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();

    expect(binding.transitions[0]).toMatchObject({
      present: true,
      userId: "user-a",
      familyId: "family-a",
    });
    expect(input.registers).toEqual([]);
    expect(binding.stampCalls).toEqual([]);
  });

  it("uses the released register body when a bearer has no family id", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials("opaque-bearer", "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    expect(binding.transitions[0]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    expect(input.registers[0].body).toEqual({
      token: "provider-token",
      platform: "ios",
      environment: "sandbox",
      mutedSeverities: [],
    });
    expect(binding.stampCalls).toEqual([]);
  });

  it("drops a released register when the provider address changes during startup settling", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.rejectBoot = true;
    const input = setup({
      current: credentials("opaque-bearer", "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    const announceControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("announcement gate was not ready");
      },
      started: () => undefined,
    };
    const announceGate = new Promise<void>((resolve) => {
      announceControl.release = resolve;
    });
    const announcementStarted = new Promise<void>((resolve) => {
      announceControl.started = resolve;
    });
    input.source.holdAnnouncement(announceGate, () =>
      announceControl.started(),
    );
    input.push.start(input.source, NO_RESUME);
    await announcementStarted;
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));

    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-one"),
    );
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );

    announceControl.release();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    expect(input.registers.map(({ body }) => body.token)).toEqual([
      "provider-token-two",
    ]);
    expect(binding.stampCalls).toEqual([]);
  });

  it("drops a released register when the bearer changes during native boot", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const bootControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("boot gate was not ready");
      },
      started: () => undefined,
    };
    const bootGate = new Promise<void>((resolve) => {
      bootControl.release = resolve;
    });
    const bootStarted = new Promise<void>((resolve) => {
      bootControl.started = resolve;
    });
    binding.bootGate = bootGate;
    binding.bootStarted = () => bootControl.started();
    const input = setup({
      current: credentials("opaque-bearer-one", "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    input.source.skipStartupCommit = true;
    input.push.start(input.source, NO_RESUME);
    await bootStarted;
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("pending"),
    );
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();

    await input.source.signIn(credentials("opaque-bearer-two", "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    bootControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    expect(input.registers.map(({ bearer: sentBearer }) => sentBearer)).toEqual(
      ["opaque-bearer-two"],
    );
    expect(input.registers[0].body.token).toBe("provider-token");
    expect(input.registers[0].body.binding).toBeUndefined();
  });

  it("sends the stamp's token, set and envelope, caches its set, and acknowledges the answer", async () => {
    window.localStorage.setItem(
      "traycer.push.mutedSeverities:user-a",
      JSON.stringify(["info"]),
    );
    const binding = new FakeBinding([]);
    binding.muted.set = ["info"];
    binding.stampQueue.push(
      stampedRegister({
        requestId: "request-1",
        token: "webview-provider-token",
        set: ["done"],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("webview-provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    expect(input.registers[0]).toEqual({
      bearer: bearer("family-a"),
      body: {
        token: "webview-provider-token",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: ["done"],
        binding: ENVELOPE,
      },
    });
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["done"]));
    expect(binding.acknowledgements).toEqual([
      { requestId: "request-1", status: 200, answer: APPLIED },
    ]);
  });

  it("does not remember a non-applied outcome as registered", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "first",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "second",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: {
        kind: "ok",
        answer: { ...APPLIED, outcome: "superseded" },
      },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(
      binding.acknowledgements.map(({ requestId, answer }) => ({
        requestId,
        answer,
      })),
    ).toEqual([
      { requestId: "first", answer: { ...APPLIED, outcome: "superseded" } },
      { requestId: "second", answer: { ...APPLIED, outcome: "superseded" } },
    ]);
  });

  it("re-registers under a reopened incarnation after an ack", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "closed-request",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "reopened-request",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    binding.ackQueue.push({ reopen: true, incarnation: 9 });
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: {
        kind: "ok",
        answer: { ...APPLIED, outcome: "closed", closedReason: "legacy" },
      },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.stampCalls).toHaveLength(2));

    expect(input.registers).toHaveLength(2);
    expect(binding.stampCalls.map(({ incarnation }) => incarnation)).toEqual([
      7, 9,
    ]);
  });

  it("keeps registration pending and reports no upload failure when stamping is refused", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    captureFailure.mockClear();
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.stampCalls).toHaveLength(1));

    expect(input.registers).toEqual([]);
    expect(input.push.registrationState()).toBe("pending");
    expect(captureFailure).not.toHaveBeenCalled();
  });

  it("does not send or acknowledge a stamp for a different provider token", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "wrong-address",
        token: "another-provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.stampCalls).toHaveLength(1));

    expect(input.registers).toEqual([]);
    expect(binding.acknowledgements).toEqual([]);
    expect(input.push.registrationState()).toBe("pending");
  });

  it("records an edit with the current incarnation natively before updating the cache", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(
      "traycer.push.mutedSeverities:user-a",
      JSON.stringify(["info"]),
    );
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    await input.push.setMutedSeverities("user-a", ["done"]);
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(binding.cacheValueWhenEdited).toBe(JSON.stringify(["info"]));
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["done"]));
    await vi.advanceTimersByTimeAsync(1_000);
  });

  it("posts a native edit synchronously in the tap task", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    await edit;
  });

  it("rejects a fallback edit when sign-out lands before the gated startup commit", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    input.push.start(input.source, NO_RESUME);
    await transitionStarted;

    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    await input.source.signOut();
    binding.transitionGate = null;
    transitionControl.release();

    await expect(edit).rejects.toThrow(
      "Sign in to choose what reaches this phone.",
    );
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["info"]),
    );
    expect(binding.edits).toEqual([]);
  });

  it("waits for the startup login commit before editing its new incarnation", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    const announceControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("announcement gate was not ready");
      },
      started: () => undefined,
    };
    const announceGate = new Promise<void>((resolve) => {
      announceControl.release = resolve;
    });
    const announcementStarted = new Promise<void>((resolve) => {
      announceControl.started = resolve;
    });
    input.source.holdAnnouncement(announceGate, () =>
      announceControl.started(),
    );
    input.push.start(input.source, NO_RESUME);
    await announcementStarted;

    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    expect(binding.editAttempts).toEqual([]);
    announceControl.release();
    await edit;

    expect(binding.transitions).toMatchObject([
      { present: true, userId: "user-a", familyId: "family-a" },
    ]);
    expect(binding.editAttempts).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(binding.edits).toEqual(binding.editAttempts);
  });

  it("keeps a native accepted edit when writing its cache fails and registers the native set", async () => {
    vi.useFakeTimers();
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify([]));
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "before-edit",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "after-edit",
        token: "provider-token",
        set: ["done"],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    const originalSetItem = Storage.prototype.setItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key === cacheKey) throw new Error("storage unavailable");
      originalSetItem(key, value);
    });
    await expect(
      input.push.setMutedSeverities("user-a", ["done"]),
    ).resolves.toBeUndefined();
    expect(window.localStorage.getItem(cacheKey)).toBe(JSON.stringify([]));

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].body.mutedSeverities).toEqual(["done"]);
    expect(binding.stampCalls).toHaveLength(2);
  });

  it("maps a native edit refusal for the current user to a retryable error", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    binding.rejectNextEdit = true;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    await expect(
      input.push.setMutedSeverities("user-a", ["done"]),
    ).rejects.toThrow("This phone couldn't save the setting. Try again.");

    expect(binding.editAttempts).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(binding.edits).toEqual([]);
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["info"]),
    );
  });

  it("does not cache an edit while the native credential commit is still failing", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    window.localStorage.setItem(
      "traycer.push.mutedSeverities:user-a",
      JSON.stringify(["info"]),
    );
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    await expect(
      input.push.setMutedSeverities("user-a", ["done"]),
    ).rejects.toThrow("This phone couldn't save the setting. Try again.");

    expect(binding.edits).toEqual([]);
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["info"]));
  });

  it("refuses a delayed edit for A after B becomes current", async () => {
    window.localStorage.setItem(
      "traycer.push.mutedSeverities:user-a",
      JSON.stringify(["info"]),
    );
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const switched = input.source.signIn(
      credentials(bearer("family-b"), "user-b"),
    );
    await transitionStarted;
    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    transitionControl.release();
    await switched;

    await expect(edit).rejects.toThrow(
      "Sign in to choose what reaches this phone.",
    );
    expect(binding.editAttempts).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(binding.edits).toEqual([]);
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["info"]));
  });

  it("waits for the deferred startup announcement before stamping a racing register", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "startup-request",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    const announceControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("announcement gate was not ready");
      },
      started: () => undefined,
    };
    const announceGate = new Promise<void>((resolve) => {
      announceControl.release = resolve;
    });
    const announcementStarted = new Promise<void>((resolve) => {
      announceControl.started = resolve;
    });
    input.source.holdAnnouncement(announceGate, () =>
      announceControl.started(),
    );
    input.push.start(input.source, NO_RESUME);
    await announcementStarted;
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await Promise.resolve();
    expect(binding.stampCalls).toEqual([]);
    expect(input.registers).toEqual([]);

    announceControl.release();
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(binding.transitions).toEqual([
      {
        bootId: "boot-1",
        commitSeq: 1,
        present: true,
        userId: "user-a",
        familyId: "family-a",
      },
    ]);
    expect(binding.stampCalls).toEqual([{ incarnation: 7, generation: 1 }]);
    expect(input.registers[0].body.binding).toEqual(ENVELOPE);
  });

  it("does not send a stamp after sign-out transition failure and retries the close", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "stamped-before-signout",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const stampControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("stamp gate was not ready");
      },
      started: () => undefined,
    };
    const stampGate = new Promise<void>((resolve) => {
      stampControl.release = resolve;
    });
    const stampStarted = new Promise<void>((resolve) => {
      stampControl.started = resolve;
    });
    binding.stampGate = stampGate;
    binding.stampStarted = () => stampControl.started();
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await stampStarted;

    binding.transitionFailuresRemaining = 1;
    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();

    binding.stampGate = null;
    stampControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));

    expect(binding.transitions[1].present).toBe(false);
    expect(binding.transitions[2].present).toBe(false);
    expect(input.registers).toEqual([]);
    expect(binding.acknowledgements).toEqual([]);
    expect(binding.stampCalls).toHaveLength(1);
  });

  it("drops an A stamp when B commits before the stamp resolves", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "login-a-stamp",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "login-b-stamp",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const stampControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("stamp gate was not ready");
      },
      started: () => undefined,
    };
    const stampGate = new Promise<void>((resolve) => {
      stampControl.release = resolve;
    });
    const stampStarted = new Promise<void>((resolve) => {
      stampControl.started = resolve;
    });
    binding.stampGate = stampGate;
    binding.stampStarted = () => stampControl.started();
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await stampStarted;

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    binding.stampGate = null;
    stampControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.registers).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(input.registers[0].bearer).toBe(bearer("family-b"));
    expect(input.registers[0].body.binding).toEqual(ENVELOPE);
    expect(
      input.registers.some(
        ({ bearer: sentBearer }) => sentBearer === bearer("family-a"),
      ),
    ).toBe(false);
  });

  it("drops a T1 stamp after the provider token moves and follows up with T2", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "provider-token-one-stamp",
        token: "provider-token-one",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "provider-token-two-stamp",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const stampControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("stamp gate was not ready");
      },
      started: () => undefined,
    };
    const stampGate = new Promise<void>((resolve) => {
      stampControl.release = resolve;
    });
    const stampStarted = new Promise<void>((resolve) => {
      stampControl.started = resolve;
    });
    binding.stampGate = stampGate;
    binding.stampStarted = () => stampControl.started();
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await stampStarted;

    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    binding.stampGate = null;
    stampControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.registers).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(input.registers[0].body.token).toBe("provider-token-two");
    expect(
      input.registers.some(({ body }) => body.token === "provider-token-one"),
    ).toBe(false);
  });

  it("keeps an edit made during stamping and follows up with the newer muted set", async () => {
    vi.useFakeTimers();
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    binding.muted.set = ["info"];
    binding.stampQueue.push(
      stampedRegister({
        requestId: "old-muted-set",
        token: "provider-token",
        set: ["info"],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "new-muted-set",
        token: "provider-token",
        set: ["done"],
        binding: ENVELOPE,
      }),
    );
    const stampControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("stamp gate was not ready");
      },
      started: () => undefined,
    };
    const stampGate = new Promise<void>((resolve) => {
      stampControl.release = resolve;
    });
    const stampStarted = new Promise<void>((resolve) => {
      stampControl.started = resolve;
    });
    binding.stampGate = stampGate;
    binding.stampStarted = () => stampControl.started();
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await stampStarted;

    await input.push.setMutedSeverities("user-a", ["done"]);
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["done"]),
    );

    binding.stampGate = null;
    stampControl.release();
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(input.registers[0].body.mutedSeverities).toEqual(["info"]);
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["done"]),
    );

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].body.mutedSeverities).toEqual(["done"]);
    expect(binding.stampCalls).toHaveLength(2);
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["done"]),
    );
  });

  it("registers a family-less login after its failed native close recovers", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "unaccepted-bound-address",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "network-error" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("failed"),
    );
    expect(binding.stampCalls).toHaveLength(1);

    binding.transitionFailuresRemaining = 1;
    const firstTransitionControl: {
      release: () => void;
      started: () => void;
    } = {
      release: () => {
        throw new Error("failed transition gate was not ready");
      },
      started: () => undefined,
    };
    const firstTransitionGate = new Promise<void>((resolve) => {
      firstTransitionControl.release = resolve;
    });
    const firstTransitionStarted = new Promise<void>((resolve) => {
      firstTransitionControl.started = resolve;
    });
    binding.transitionGate = firstTransitionGate;
    binding.transitionStarted = () => firstTransitionControl.started();

    const retryTransitionControl: {
      release: () => void;
      started: () => void;
    } = {
      release: () => {
        throw new Error("retry transition gate was not ready");
      },
      started: () => undefined,
    };
    const retryTransitionGate = new Promise<void>((resolve) => {
      retryTransitionControl.release = resolve;
    });
    const retryTransitionStarted = new Promise<void>((resolve) => {
      retryTransitionControl.started = resolve;
    });

    await input.source.signIn(credentials("opaque-bearer", "user-a"));
    await firstTransitionStarted;
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    binding.transitionGate = retryTransitionGate;
    binding.transitionStarted = () => retryTransitionControl.started();
    firstTransitionControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    expect(binding.transitions).toHaveLength(2);
    expect(binding.transitions[1]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    expect(input.registers).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(0);
    await retryTransitionStarted;
    expect(binding.transitions).toHaveLength(3);
    expect(input.registers).toHaveLength(1);

    binding.transitionGate = null;
    retryTransitionControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(binding.transitions[2]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    expect(input.registers[1].bearer).toBe("opaque-bearer");
    expect(input.registers[1].body).toEqual({
      token: "provider-token",
      platform: "ios",
      environment: "sandbox",
      mutedSeverities: [],
    });
    expect(binding.stampCalls).toHaveLength(1);
  });

  it("retries a failed transition before sending a stamped register", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    binding.stampQueue.push(
      stampedRegister({
        requestId: "retried-register",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();

    expect(binding.transitions).toHaveLength(1);
    expect(binding.stampCalls).toEqual([]);
    expect(input.registers).toEqual([]);

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(binding.transitions).toHaveLength(2);
    expect(binding.stampCalls).toEqual([{ incarnation: 7, generation: 1 }]);
    expect(input.registers[0].body.binding).toEqual(ENVELOPE);
  });

  it("stamps a direct same-user replacement with a new family despite an identical prior key", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "family-a-register",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "family-b-register",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await input.source.signIn(credentials(bearer("family-b"), "user-a"));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(
      input.registers.map(({ body }) => ({
        token: body.token,
        set: body.mutedSeverities,
      })),
    ).toEqual([
      { token: "provider-token", set: [] },
      { token: "provider-token", set: [] },
    ]);
    expect(binding.transitions.map(({ familyId }) => familyId)).toEqual([
      "family-a",
      "family-b",
    ]);
    expect(binding.stampCalls.map(({ incarnation }) => incarnation)).toEqual([
      7, 8,
    ]);
    expect(input.registers[1].body.binding).toEqual(ENVELOPE);
  });

  it("does not fetch after a rotated provider handoff fails and sign-out overtakes its retry", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "initial-provider",
        token: "provider-token-a",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-a");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const sentBeforeRotation = input.registers.length;

    binding.rejectedProviderTokens.add("provider-token-b");
    input.plugin.emitRegistration("provider-token-b");
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(binding.providerTokens).toHaveLength(3);
    expect(input.registers).toHaveLength(sentBeforeRotation);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.providerTokens).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(binding.providerTokens).toHaveLength(4);
    expect(input.registers).toHaveLength(sentBeforeRotation);

    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(input.registers).toHaveLength(sentBeforeRotation);
    expect(input.registers.every(({ body }) => "binding" in body)).toBe(true);
    expect(input.removes).toEqual([]);
  });

  it("drops T1 after its delayed handoff fails and stamps the following register with T2", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "token-two",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const firstHandoff: { reject: (reason: Error) => void } = {
      reject: () => {
        throw new Error("T1 handoff was not pending");
      },
    };
    const firstHandoffGate = new Promise<{ readonly generation: number }>(
      (_resolve, reject) => {
        firstHandoff.reject = reject;
      },
    );
    binding.providerTokenGates.set("provider-token-one", firstHandoffGate);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(1));
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.push.registrationState()).toBe("pending");
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(2));
    firstHandoff.reject(new Error("delayed T1 handoff failed"));
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    expect(binding.providerTokens).toEqual([
      "provider-token-one",
      "provider-token-two",
    ]);
    expect(input.registers).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(binding.stampCalls).toEqual([{ incarnation: 7, generation: 2 }]);
    expect(input.registers[0].body.token).toBe("provider-token-two");
    expect(input.registers[0].bearer).toBe(bearer("family-a"));
  });

  it("does not stamp generation 1 when T1 handoff resolves after T2 replaces it", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "token-two-resolved",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const firstHandoff: {
      resolve: (value: { readonly generation: number }) => void;
    } = {
      resolve: () => {
        throw new Error("T1 handoff was not pending");
      },
    };
    const firstHandoffGate = new Promise<{ readonly generation: number }>(
      (resolve) => {
        firstHandoff.resolve = resolve;
      },
    );
    binding.providerTokenGates.set("provider-token-one", firstHandoffGate);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(1));
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.push.registrationState()).toBe("pending");
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(2));
    firstHandoff.resolve({ generation: 1 });
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    expect(binding.providerTokens).toEqual([
      "provider-token-one",
      "provider-token-two",
    ]);
    expect(
      binding.stampCalls.map(({ generation }) => generation),
    ).not.toContain(1);
    expect(input.registers).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(binding.stampCalls).toEqual([{ incarnation: 7, generation: 2 }]);
    expect(input.registers[0].body.token).toBe("provider-token-two");
  });

  it("keeps a parked T1 register from replacing T2 after T2 handoff fails", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.rejectedProviderTokens.add("provider-token-two");
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    const announceControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("announcement gate was not ready");
      },
      started: () => undefined,
    };
    const announceGate = new Promise<void>((resolve) => {
      announceControl.release = resolve;
    });
    const announcementStarted = new Promise<void>((resolve) => {
      announceControl.started = resolve;
    });
    input.source.holdAnnouncement(announceGate, () =>
      announceControl.started(),
    );
    input.push.start(input.source, NO_RESUME);
    await announcementStarted;
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));

    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(1));
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.push.registrationState()).toBe("pending");
    expect(input.registers).toEqual([]);

    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(2));
    announceControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    expect(input.registers).toEqual([]);
    expect(binding.providerTokens).toEqual([
      "provider-token-one",
      "provider-token-two",
    ]);

    await vi.advanceTimersByTimeAsync(1_000);
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(binding.providerTokens).toEqual([
      "provider-token-one",
      "provider-token-two",
      "provider-token-two",
    ]);
    expect(input.registers).toEqual([]);
    expect(binding.stampCalls).toEqual([]);
  });

  it("does not send login A after its permission check resumes beyond B's commit", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "login-a",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "login-b",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    const permissionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("permission gate was not ready");
      },
      started: () => undefined,
    };
    const permissionGate = new Promise<void>((resolve) => {
      permissionControl.release = resolve;
    });
    const permissionStarted = new Promise<void>((resolve) => {
      permissionControl.started = resolve;
    });
    input.plugin.holdNextPermissionCheck(permissionGate, () =>
      permissionControl.started(),
    );
    input.source.notifyCurrent();
    await permissionStarted;

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    const sentBeforeStaleContinuation = input.registers.slice();

    permissionControl.release();
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();

    expect(input.registers).toEqual(sentBeforeStaleContinuation);
    expect(input.registers[1].bearer).toBe(bearer("family-b"));
    expect(input.registers[1].body.binding).toEqual(ENVELOPE);
  });

  it("does not send a bearer whose family differs from the committed native login", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    binding.stampQueue.push(
      stampedRegister({
        requestId: "family-a-request",
        token: "provider-token-a",
        set: [],
        binding: ENVELOPE,
      }),
    );
    input.plugin.emitRegistration("provider-token-a");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const sentBeforeRefresh = input.registers.slice();
    const stampsBeforeRefresh = binding.stampCalls.length;

    input.source.current = credentials(bearer("family-b"), "user-a");
    input.source.notifyCurrent();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    input.plugin.emitRegistration("provider-token-b");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-b"),
    );
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    expect(input.registers).toEqual(sentBeforeRefresh);
    expect(input.registers[0].bearer).toBe(bearer("family-a"));
    expect(input.registers[0].body.binding).toEqual(ENVELOPE);
    expect(binding.stampCalls).toHaveLength(stampsBeforeRefresh);
    expect(binding.stampCalls[0].incarnation).toBe(APPLIED.incarnation);
  });

  it("does not stamp a same-user bearer until its family is committed natively", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "family-a-committed",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "family-b-uncommitted",
        token: "provider-token-b",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    binding.unappliedCommitSeqs.add(2);
    await input.source.signIn(credentials(bearer("family-b"), "user-a"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    input.plugin.emitRegistration("provider-token-b");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-b"),
    );
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    expect(input.registers).toHaveLength(1);
    expect(input.registers[0].bearer).toBe(bearer("family-a"));
    expect(input.registers[0].body.binding).toEqual(ENVELOPE);
    expect(binding.stampCalls).toHaveLength(1);
  });

  it("drops a stamp when an ack reopen changes its incarnation in flight", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "first-request",
        token: "provider-token-one",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "stale-second-request",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "reopened-request",
        token: "provider-token-three",
        set: [],
        binding: ENVELOPE,
      }),
    );
    binding.ackQueue.push({ reopen: true, incarnation: 99 });
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    const ackControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("ack gate was not ready");
      },
      started: () => undefined,
    };
    const ackGate = new Promise<void>((resolve) => {
      ackControl.release = resolve;
    });
    const ackStarted = new Promise<void>((resolve) => {
      ackControl.started = resolve;
    });
    binding.ackGate = ackGate;
    binding.ackStarted = () => ackControl.started();

    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await ackStarted;

    const stampControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("stamp gate was not ready");
      },
      started: () => undefined,
    };
    const stampGate = new Promise<void>((resolve) => {
      stampControl.release = resolve;
    });
    const stampStarted = new Promise<void>((resolve) => {
      stampControl.started = resolve;
    });
    binding.stampGate = stampGate;
    binding.stampStarted = () => stampControl.started();
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    await stampStarted;

    binding.ackGate = null;
    ackControl.release();
    await vi.advanceTimersByTimeAsync(0);
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();

    binding.stampGate = null;
    stampControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);
    expect(
      input.registers.some(({ body }) => body.token === "provider-token-two"),
    ).toBe(false);
    expect(
      binding.acknowledgements.some(
        ({ requestId }) => requestId === "stale-second-request",
      ),
    ).toBe(false);

    input.plugin.emitRegistration("provider-token-three");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-three"),
    );
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].body.token).toBe("provider-token-three");
    expect(binding.stampCalls.map(({ incarnation }) => incarnation)).toEqual([
      7, 7, 99,
    ]);
  });

  it("ignores an ack reopen after another login advances the incarnation", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "before-switch",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "after-switch",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    binding.ackQueue.push({ reopen: true, incarnation: 99 });
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    const ackControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("ack gate was not ready");
      },
      started: () => undefined,
    };
    const ackGate = new Promise<void>((resolve) => {
      ackControl.release = resolve;
    });
    const ackStarted = new Promise<void>((resolve) => {
      ackControl.started = resolve;
    });
    binding.ackGate = ackGate;
    binding.ackStarted = () => ackControl.started();
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await ackStarted;

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    const stampsBeforeStaleAck = binding.stampCalls.length;
    binding.ackGate = null;
    ackControl.release();
    await vi.waitFor(() => expect(binding.acknowledgements).toHaveLength(2));

    expect(binding.stampCalls).toHaveLength(stampsBeforeStaleAck);
    await vi.advanceTimersByTimeAsync(0);
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(
      binding.stampCalls.map(({ incarnation }) => incarnation),
    ).not.toContain(99);

    binding.stampQueue.push(
      stampedRegister({
        requestId: "after-stale-ack",
        token: "provider-token-after-ack",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const registersBeforeNextProvider = input.registers.length;
    input.plugin.emitRegistration("provider-token-after-ack");
    await vi.waitFor(() =>
      expect(input.registers).toHaveLength(registersBeforeNextProvider + 1),
    );
    expect(binding.stampCalls[0].incarnation).toBe(7);
    expect(binding.stampCalls.at(-1)?.incarnation).toBe(8);
    expect(
      binding.stampCalls.map(({ incarnation }) => incarnation),
    ).not.toContain(99);
    expect(input.registers[0].bearer).toBe(bearer("family-a"));
    expect(
      input.registers
        .slice(1)
        .every(({ bearer: sentBearer }) => sentBearer === bearer("family-b")),
    ).toBe(true);
  });

  it("reads a released-path user's muted set from localStorage while native holds another account's set", async () => {
    window.localStorage.setItem(
      "traycer.push.mutedSeverities:user-b",
      JSON.stringify(["info"]),
    );
    const binding = new FakeBinding([]);
    binding.muted.set = ["done"];
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    await expect(input.push.getMutedSeverities("user-b")).resolves.toEqual([
      "info",
    ]);
    expect(binding.mutedSetCalls).not.toContain("user-b");
  });

  it("retries a stale stamp after a legacy reopen was deferred", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "legacy-closed-request",
        token: "provider-token-one",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "stale-incarnation-request",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "reopened-incarnation-request",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
    );
    binding.ackQueue.push({ reopen: true, incarnation: 8 });
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: {
        kind: "ok",
        answer: { ...APPLIED, outcome: "closed", closedReason: "legacy" },
      },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    const ackControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("ack gate was not ready");
      },
      started: () => undefined,
    };
    const ackGate = new Promise<void>((resolve) => {
      ackControl.release = resolve;
    });
    const ackStarted = new Promise<void>((resolve) => {
      ackControl.started = resolve;
    });
    binding.ackGate = ackGate;
    binding.ackStarted = () => ackControl.started();
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await ackStarted;

    const stampControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("stamp gate was not ready");
      },
      started: () => undefined,
    };
    const stampGate = new Promise<void>((resolve) => {
      stampControl.release = resolve;
    });
    const stampStarted = new Promise<void>((resolve) => {
      stampControl.started = resolve;
    });
    binding.stampGate = stampGate;
    binding.stampStarted = () => stampControl.started();
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    await stampStarted;

    binding.ackGate = null;
    ackControl.release();
    await vi.advanceTimersByTimeAsync(0);
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();

    binding.stampGate = null;
    stampControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);
    expect(
      input.registers.some(({ body }) => body.token === "provider-token-two"),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].body.token).toBe("provider-token-two");
    expect(binding.stampCalls.map(({ incarnation }) => incarnation)).toEqual([
      7, 7, 8,
    ]);
  });

  it("reads the released muted set after the bound login closes", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    const binding = new FakeBinding([]);
    binding.muted.set = ["done"];
    binding.stampQueue.push(
      stampedRegister({
        requestId: "bound-address",
        token: "provider-token-one",
        set: ["done"],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));

    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();

    const permissionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("permission gate was not ready");
      },
      started: () => undefined,
    };
    const permissionGate = new Promise<void>((resolve) => {
      permissionControl.release = resolve;
    });
    const permissionStarted = new Promise<void>((resolve) => {
      permissionControl.started = resolve;
    });
    input.plugin.holdNextPermissionCheck(permissionGate, () =>
      permissionControl.started(),
    );

    await input.source.signIn(credentials("opaque-bearer", "user-a"));
    await transitionStarted;
    await permissionStarted;
    permissionControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    input.plugin.emitRegistration("provider-token-new");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-new"),
    );
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("pending"),
    );
    expect(input.registers).toHaveLength(1);

    binding.transitionGate = null;
    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1].bearer).toBe("opaque-bearer");
    expect(input.registers[1].body.token).toBe("provider-token-new");
    expect(input.registers[1].body.mutedSeverities).toEqual(["info"]);
    expect(input.registers[1].body.binding).toBeUndefined();
  });

  it("registers the released bearer after closing a bound login with the same address", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.muted.set = ["done"];
    binding.stampQueue.push(
      stampedRegister({
        requestId: "bound-login-request",
        token: "provider-token",
        set: ["done"],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    await input.source.signIn(credentials("opaque-bearer", "user-a"));
    await transitionStarted;
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    binding.transitionGate = null;
    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1].bearer).toBe("opaque-bearer");
    expect(input.registers[1].body.token).toBe("provider-token");
    expect(input.registers[1].body.mutedSeverities).toEqual(["done"]);
    expect(input.registers[1].body.binding).toBeUndefined();
    expect(binding.stampCalls).toHaveLength(1);
  });

  it("does not send an unbound bearer after another login commits while binding settles", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    input.push.start(input.source, NO_RESUME);
    await transitionStarted;
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));

    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("pending"),
    );
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();

    binding.transitionGate = null;
    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.registers).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    expect(input.registers[0].bearer).toBe("opaque-bearer-b");
    expect(
      input.registers.some(
        ({ bearer: sentBearer }) => sentBearer === "opaque-bearer-a",
      ),
    ).toBe(false);
  });

  it("uses localStorage instead of stale native muted state after the login is released", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    binding.muted.set = ["done"];
    binding.stampQueue.push(
      stampedRegister({
        requestId: "bound-login",
        token: "provider-token-bound",
        set: ["done"],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);

    input.plugin.emitRegistration("provider-token-bound");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));

    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    await input.source.signIn(credentials("opaque-bearer", "user-a"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1].bearer).toBe("opaque-bearer");
    expect(input.registers[1].body.mutedSeverities).toEqual(["info"]);
    expect(input.registers[1].body.binding).toBeUndefined();
    expect(binding.stampCalls).toHaveLength(1);
  });

  it("does not register after a credential commit when permission is denied", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: null,
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    input.plugin.permission = "denied";
    await input.source.signIn(credentials(bearer("family-a"), "user-a"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(0),
    );
    await Promise.resolve();

    expect(input.registers).toEqual([]);
    expect(input.plugin.registerCalls).toBe(0);
  });

  it("does not call the web remove for a login bound in this process", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("webview-token");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(1));
    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));

    expect(binding.staged).toEqual([
      { userId: "user-a", familyId: "family-a", bearer: bearer("family-a") },
    ]);
    expect(input.removes).toEqual([]);
  });

  it("does not web-remove a bound sign-out while its transition fails, then retries the close", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(1));
    binding.transitionFailuresRemaining = 1;

    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    expect(binding.transitions[1].present).toBe(false);
    expect(input.removes).toEqual([]);

    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    expect(binding.transitions[2].present).toBe(false);
    expect(input.removes).toEqual([]);
  });

  it("retries a failed commit immediately on resume", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));

    resume.emit();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    expect(binding.transitions[1]).toMatchObject({
      commitSeq: 1,
      present: true,
      familyId: "family-a",
    });
  });

  it("a newer applied commit clears an older failure before its retry fires", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    expect(binding.transitions).toHaveLength(1);

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    expect(binding.transitions[1]).toMatchObject({
      commitSeq: 2,
      present: true,
      userId: "user-b",
      familyId: "family-b",
    });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(binding.transitions).toHaveLength(2);
  });

  it("uses the released remove for a bearer without a family id", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials("opaque-bearer", "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(1));
    await input.source.signOut();
    await vi.waitFor(() => expect(input.removes).toHaveLength(1));

    expect(input.removes).toEqual([
      { bearer: "opaque-bearer", token: "provider-token", binding: null },
    ]);
  });

  it("orders a released same-account register after its sign-out remove", async () => {
    const oldBearer = "opaque-bearer-old";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;

    const newBearer = "opaque-bearer-same-account";
    await input.source.signIn(credentials(newBearer, "user-a"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);
    expect(input.networkLog).toEqual([
      `register:start:${oldBearer}:provider-token`,
      `register:end:${oldBearer}:provider-token:ok`,
      `remove:start:${oldBearer}:provider-token`,
    ]);

    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.removes).toEqual([
      { bearer: oldBearer, token: "provider-token", binding: null },
    ]);
    expect(input.networkLog).toEqual([
      `register:start:${oldBearer}:provider-token`,
      `register:end:${oldBearer}:provider-token:ok`,
      `remove:start:${oldBearer}:provider-token`,
      `remove:end:${oldBearer}:provider-token:ok`,
      `register:start:${newBearer}:provider-token`,
      `register:end:${newBearer}:provider-token:ok`,
    ]);
  });

  it("orders another-account's released register after the old account's remove", async () => {
    const oldBearer = "opaque-bearer-old";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;

    const newBearer = "opaque-bearer-user-b";
    await input.source.signIn(credentials(newBearer, "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);
    expect(input.networkLog).toEqual([
      `register:start:${oldBearer}:provider-token`,
      `register:end:${oldBearer}:provider-token:ok`,
      `remove:start:${oldBearer}:provider-token`,
    ]);

    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].bearer).toBe(newBearer);
    expect(input.networkLog.slice(-3)).toEqual([
      `remove:end:${oldBearer}:provider-token:ok`,
      `register:start:${newBearer}:provider-token`,
      `register:end:${newBearer}:provider-token:ok`,
    ]);
  });

  it("keeps a same-account register behind both sign-out removes", async () => {
    const initial = credentials("opaque-bearer", "user-a");
    const binding = new FakeBinding([]);
    const input = setup({
      current: initial,
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    const firstRemove = holdRemove(input);
    await input.source.signOut();
    await firstRemove.started;

    // This register reaches its wait on remove 1 before sign-out 2 replaces
    // the pending promise with the combined remove chain.
    await input.source.signIn(initial);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    const secondRemove = holdRemove(input);
    await input.source.signOut();
    await secondRemove.started;
    secondRemove.resolve({ kind: "ok" });
    await input.source.signIn(initial);
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    firstRemove.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    const lastRegister = input.networkLog.lastIndexOf(
      `register:start:${initial.token}:provider-token`,
    );
    const secondRemoveEnd = input.networkLog.lastIndexOf(
      `remove:end:${initial.token}:provider-token:ok`,
    );
    expect(lastRegister).toBeGreaterThan(secondRemoveEnd);
    expect(input.removes).toHaveLength(2);
  });

  it("drops a bound handoff when sign-out starts before the stamp", async () => {
    const initial = credentials(bearer("family-a"), "user-a");
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "initial",
        token: "provider-token-one",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "after-close",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: initial,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");

    const handoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token-two", handoff.promise);
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    const close = holdTransition(binding);
    await input.source.signOut();
    await close.started;
    await input.source.signIn(initial);

    handoff.resolve({ generation: 2 });
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(binding.stampCalls).toHaveLength(1);
    expect(input.registers).toHaveLength(1);

    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(binding.stampCalls).toHaveLength(2);
    expect(input.registers[1].body.token).toBe("provider-token-two");
  });

  it("drops a bound request stamped while sign-out is pending", async () => {
    const initial = credentials(bearer("family-a"), "user-a");
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "initial",
        token: "provider-token-one",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "stale-during-close",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "after-close",
        token: "provider-token-two",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: initial,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");

    const stamp = deferred<void>();
    const stampStarted = deferred<void>();
    binding.stampGate = stamp.promise;
    binding.stampStarted = () => stampStarted.resolve(undefined);
    input.plugin.emitRegistration("provider-token-two");
    await stampStarted.promise;

    const close = holdTransition(binding);
    await input.source.signOut();
    await close.started;
    await input.source.signIn(initial);
    stamp.resolve(undefined);
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].bearer).toBe(initial.token);
    expect(binding.stampCalls).toHaveLength(3);
  });

  it("drops a released request when sign-out lands during binding settlement", async () => {
    const initial = credentials("opaque-bearer", "user-a");
    const binding = new FakeBinding([]);
    const input = setup({
      current: initial,
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");

    const settle = holdTransition(binding);
    const signingIn = input.source.signIn(initial);
    await settle.started;
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    await signingIn;
    const close = holdRemove(input);
    const signOut = input.source.signOut();
    await signOut;
    const signingBackIn = input.source.signIn(initial);
    settle.release();
    await signingBackIn;
    await close.started;
    for (let turn = 0; turn < 24; turn += 1) await Promise.resolve();

    expect(input.registers).toHaveLength(1);
    await vi.waitFor(() => expect(input.removes).toHaveLength(1));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(4));
    close.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].bearer).toBe(initial.token);
    expect(input.registers[1].body.token).toBe("provider-token-two");
    expect(input.registers[1].body.binding).toBeUndefined();
  });

  it("does not send during a failed sign-out commit and retries that commit", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "initial",
        token: "provider-token-one",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");

    const handoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token-two", handoff.promise);
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    const close = holdTransition(binding);
    binding.transitionFailuresRemaining = 1;
    await input.source.signOut();
    await close.started;

    // Restore the same saved snapshot without publishing a native commit. Its
    // register waits on the outstanding sign-out remove and then encounters
    // the failed close, so neither its released nor stamped path may run.
    const saved = credentials(bearer("family-a"), "user-a");
    input.source.current = saved;
    input.source.notifyCurrent();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();

    handoff.resolve({ generation: 2 });
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(binding.stampCalls).toHaveLength(1);
    expect(input.registers).toHaveLength(1);

    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    expect(binding.transitions[1].present).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    expect(binding.transitions[2]).toMatchObject({
      commitSeq: 2,
      present: false,
    });
    expect(binding.stampCalls).toHaveLength(1);
    expect(input.registers).toHaveLength(1);
  });

  it("still removes the old released row when the returning account's register fails", async () => {
    const oldBearer = "opaque-bearer-old";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    input.registerResults.push({ kind: "network-error" });
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;

    const newBearer = "opaque-bearer-same-account";
    await input.source.signIn(credentials(newBearer, "user-a"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.removes).toEqual([
      { bearer: oldBearer, token: "provider-token", binding: null },
    ]);
    expect(input.networkLog.slice(-3)).toEqual([
      `remove:end:${oldBearer}:provider-token:ok`,
      `register:start:${newBearer}:provider-token`,
      `register:end:${newBearer}:provider-token:network-error`,
    ]);
  });

  it("sends the released remove while the returning account cannot register", async () => {
    const oldBearer = "opaque-bearer-old";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;

    const permission = holdPermission(input);
    await input.source.signIn(
      credentials("opaque-bearer-same-account", "user-a"),
    );
    await permission.started;
    removal.resolve({ kind: "ok" });
    await vi.waitFor(() =>
      expect(input.networkLog).toContain(
        `remove:end:${oldBearer}:provider-token:ok`,
      ),
    );
    expect(input.registers).toHaveLength(1);

    input.plugin.permission = "denied";
    permission.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);
    expect(input.removes).toEqual([
      { bearer: oldBearer, token: "provider-token", binding: null },
    ]);
  });

  it.each([
    ["network-error", false],
    ["rejected", true],
  ])(
    "lets registration continue after a held remove finally %s",
    async (_label, reject) => {
      const oldBearer = "opaque-bearer-old";
      const binding = new FakeBinding([]);
      const input = setup({
        current: credentials(oldBearer, "user-a"),
        binding,
        registerResult: { kind: "ok" },
        removeResult: { kind: "ok" },
      });
      await startRegistered(input, "provider-token");
      const removal = holdRemove(input);
      await input.source.signOut();
      await removal.started;
      const newBearer = "opaque-bearer-new";
      await input.source.signIn(credentials(newBearer, "user-a"));
      await vi.waitFor(() =>
        expect(input.plugin.permissionChecks).toBeGreaterThan(1),
      );
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      expect(input.registers).toHaveLength(1);

      if (reject) removal.reject(new Error("network failed"));
      else removal.resolve({ kind: "network-error" });
      await vi.waitFor(() => expect(input.registers).toHaveLength(2));

      expect(input.registers[1].bearer).toBe(newBearer);
      expect(input.networkLog.slice(-2)).toEqual([
        `register:start:${newBearer}:provider-token`,
        `register:end:${newBearer}:provider-token:ok`,
      ]);
    },
  );

  it("keeps a same-credentials register behind a second remove after the first settles", async () => {
    const firstLogin = credentials("opaque-bearer-one", "user-a");
    const binding = new FakeBinding([]);
    const input = setup({
      current: firstLogin,
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");
    const firstRemove = holdRemove(input);
    await input.source.signOut();
    await firstRemove.started;
    await input.source.signIn(firstLogin);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    const secondRemove = holdRemove(input);
    await input.source.signOut();
    await secondRemove.started;
    await input.source.signIn(firstLogin);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(2),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    firstRemove.resolve({ kind: "ok" });
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);
    secondRemove.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].bearer).toBe(firstLogin.token);
    expect(input.networkLog.slice(-6)).toEqual([
      `remove:start:${firstLogin.token}:provider-token-one`,
      `remove:start:${firstLogin.token}:provider-token-one`,
      `remove:end:${firstLogin.token}:provider-token-one:ok`,
      `remove:end:${firstLogin.token}:provider-token-one:ok`,
      `register:start:${firstLogin.token}:provider-token-one`,
      `register:end:${firstLogin.token}:provider-token-one:ok`,
    ]);
  });

  it("sends a waiting register after the second remove though the returning login's own call is held", async () => {
    const login = credentials("opaque-bearer-one", "user-a");
    const binding = new FakeBinding([]);
    const input = setup({
      current: login,
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");
    const firstRemove = holdRemove(input);
    await input.source.signOut();
    await firstRemove.started;
    await input.source.signIn(login);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    // This login's register now waits for the first remove.
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    const secondRemove = holdRemove(input);
    await input.source.signOut();
    await secondRemove.started;
    const permission = holdPermission(input);
    await input.source.signIn(login);
    await permission.started;

    firstRemove.resolve({ kind: "ok" });
    for (let turn = 0; turn < 24; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);
    secondRemove.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    permission.release();
  });

  it("does not hand the provider address over again for a bearer that moved while the login settled", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.rejectedProviderTokens.add("provider-token");
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    const settle = holdTransition(binding);
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(binding.providerTokens).toEqual(["provider-token"]);
    // The same login's refreshed bearer, while that register waits.
    await input.source.signIn(
      credentials(`${bearer("family-a")}-refreshed`, "user-a"),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();

    settle.release();
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();

    expect(binding.providerTokens).toEqual(["provider-token"]);
    expect(input.registers).toEqual([]);
  });

  it("registers only the latest bearer and provider address after sign-out removal", async () => {
    const oldBearer = "opaque-bearer-old";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;
    const newBearer = "opaque-bearer-new";
    await input.source.signIn(credentials(newBearer, "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1]).toEqual({
      bearer: newBearer,
      body: {
        token: "provider-token-two",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
    expect(input.registers[1].bearer).not.toBe(oldBearer);
  });

  it("uses a refreshed bearer after sign-out removal without replaying the old bearer", async () => {
    const oldBearer = "opaque-bearer-old";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;
    const newBearer = "opaque-bearer-refreshed";
    await input.source.signIn(credentials(newBearer, "user-a"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1]).toEqual({
      bearer: newBearer,
      body: {
        token: "provider-token",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
    expect(input.registers.some(({ bearer: sent }) => sent === oldBearer)).toBe(
      true,
    );
    expect(input.networkLog.slice(-3)).toEqual([
      `remove:end:${oldBearer}:provider-token:ok`,
      `register:start:${newBearer}:provider-token`,
      `register:end:${newBearer}:provider-token:ok`,
    ]);
  });

  it("uses a new provider address after sign-out removal without replaying the old address", async () => {
    const initial = credentials("opaque-bearer", "user-a");
    const binding = new FakeBinding([]);
    const input = setup({
      current: initial,
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;
    await input.source.signIn(initial);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].bearer).toBe(initial.token);
    expect(input.registers[1].body.token).toBe("provider-token-two");
    expect(
      input.registers.some(({ body }) => body.token === "provider-token-one"),
    ).toBe(true);
    expect(input.networkLog.slice(-3)).toEqual([
      `remove:end:${initial.token}:provider-token-one:ok`,
      `register:start:${initial.token}:provider-token-two`,
      `register:end:${initial.token}:provider-token-two:ok`,
    ]);
  });

  it("waits for a bound sign-out transition before the next stamped register", async () => {
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "before-close",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "after-close",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    const close = holdTransition(binding);
    await input.source.signOut();
    await close.started;
    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(binding.stampCalls).toHaveLength(1);
    expect(input.registers).toHaveLength(1);

    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(binding.stampCalls).toHaveLength(2);
    expect(input.removes).toEqual([]);
    expect(input.registers[1].body.binding).toEqual(ENVELOPE);
  });

  it("uses the newest muted set for one registration after multiple triggers wait on removal", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials("opaque-bearer-old", "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token-one");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;
    await input.source.signIn(credentials("opaque-bearer-new", "user-a"));
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    await input.push.setMutedSeverities("user-a", ["done"]);
    await vi.advanceTimersByTimeAsync(1_000);
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    expect(input.registers).toHaveLength(1);

    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].body.token).toBe("provider-token-two");
    expect(input.registers[1].body.mutedSeverities).toEqual(["done"]);
    expect(input.networkLog.slice(-3)).toEqual([
      `remove:end:opaque-bearer-old:provider-token-one:ok`,
      `register:start:opaque-bearer-new:provider-token-two`,
      `register:end:opaque-bearer-new:provider-token-two:ok`,
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(input.registers).toHaveLength(2);
  });

  it("does not send a stamped registration again while native still records its answer", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "returning-bound-login",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials("opaque-bearer-first", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;
    await input.source.signIn(
      credentials(bearer("family-returning"), "user-a"),
    );
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.providerTokens).toHaveLength(2));

    const ackGate = deferred<void>();
    const ackStarted = deferred<void>();
    binding.ackGate = ackGate.promise;
    binding.ackStarted = () => ackStarted.resolve(undefined);

    removal.resolve({ kind: "ok" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    await ackStarted.promise;
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    expect(input.registers[1].bearer).toBe(bearer("family-returning"));

    const checksBeforeUnchangedTrigger = input.plugin.permissionChecks;
    input.source.notifyCurrent();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(
        checksBeforeUnchangedTrigger,
      ),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    expect(input.registers).toHaveLength(2);
    expect(binding.stampCalls).toHaveLength(1);

    binding.ackGate = null;
    ackGate.resolve(undefined);
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(input.registers).toHaveLength(2);
    expect(binding.stampCalls).toHaveLength(1);
    expect(input.push.registrationState()).toBe("registered");
  });

  it("holds a bearer that expires while sign-out removal is pending", async () => {
    vi.useFakeTimers();
    const startTime = Date.now();
    const initialBearer = bearerExpiringAt(Math.floor(startTime / 1_000) + 60);
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(initialBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startRegistered(input, "provider-token");
    const removal = holdRemove(input);
    await input.source.signOut();
    await removal.started;
    const expiringBearer = bearerExpiringAt(Math.floor(startTime / 1_000) + 2);
    await input.source.signIn(credentials(expiringBearer, "user-a"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    removal.resolve({ kind: "ok" });
    await vi.advanceTimersByTimeAsync(0);
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();

    expect(input.registers).toHaveLength(1);
    expect(input.networkLog.at(-1)).toBe(
      `remove:end:${initialBearer}:provider-token:ok`,
    );
    await vi.advanceTimersByTimeAsync(14_999);
    expect(input.registers).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1].bearer).toBe(expiringBearer);
    expect(input.registers[1].body.token).toBe("provider-token");
    expect(input.networkLog.slice(-2)).toEqual([
      `register:start:${expiringBearer}:provider-token`,
      `register:end:${expiringBearer}:provider-token:ok`,
    ]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(input.registers).toHaveLength(2);
  });

  it("sends a released sign-out remove for the old bearer when a different account signs in", async () => {
    const oldBearer = "opaque-bearer-old";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const signOut = input.source.signOut();
    await transitionStarted;
    await signOut;

    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(1),
    );
    binding.transitionGate = null;
    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(input.removes).toHaveLength(1));

    expect(input.removes).toEqual([
      { bearer: oldBearer, token: "provider-token", binding: null },
    ]);
  });

  it("sends a released sign-out remove when nobody signs in during the close", async () => {
    const oldBearer = "opaque-bearer";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const signOut = input.source.signOut();
    await transitionStarted;
    await signOut;

    binding.transitionGate = null;
    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.waitFor(() => expect(input.removes).toHaveLength(1));

    expect(input.removes).toEqual([
      { bearer: oldBearer, token: "provider-token", binding: null },
    ]);
  });

  it("keeps the released sign-out remove when a scheduled permission check overlaps sign-out", async () => {
    vi.useFakeTimers();
    const oldBearer = "opaque-bearer";
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(oldBearer, "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    const permissionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("permission gate was not ready");
      },
      started: () => undefined,
    };
    const permissionGate = new Promise<void>((resolve) => {
      permissionControl.release = resolve;
    });
    const permissionStarted = new Promise<void>((resolve) => {
      permissionControl.started = resolve;
    });
    input.plugin.holdNextPermissionCheck(permissionGate, () =>
      permissionControl.started(),
    );
    await input.push.setMutedSeverities("user-a", ["info"]);
    await vi.advanceTimersByTimeAsync(1_000);
    await permissionStarted;

    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const signOut = input.source.signOut();
    await transitionStarted;
    await signOut;

    permissionControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    binding.transitionGate = null;
    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    for (let turn = 0; turn < 32; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(input.removes).toEqual([
      { bearer: oldBearer, token: "provider-token", binding: null },
    ]);
    expect(input.registers).toHaveLength(1);
  });

  it("keeps a bound sign-out native-only while a scheduled permission check is pending", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.stampQueue.push(
      stampedRegister({
        requestId: "initial-bound-register",
        token: "provider-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "stale-post-signout-register",
        token: "provider-token",
        set: ["info"],
        binding: ENVELOPE,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: { kind: "ok" },
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    const permissionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("permission gate was not ready");
      },
      started: () => undefined,
    };
    const permissionGate = new Promise<void>((resolve) => {
      permissionControl.release = resolve;
    });
    const permissionStarted = new Promise<void>((resolve) => {
      permissionControl.started = resolve;
    });
    input.plugin.holdNextPermissionCheck(permissionGate, () =>
      permissionControl.started(),
    );
    await input.push.setMutedSeverities("user-a", ["info"]);
    await vi.advanceTimersByTimeAsync(1_000);
    await permissionStarted;

    const transitionControl: { release: () => void; started: () => void } = {
      release: () => {
        throw new Error("transition gate was not ready");
      },
      started: () => undefined,
    };
    const transitionGate = new Promise<void>((resolve) => {
      transitionControl.release = resolve;
    });
    const transitionStarted = new Promise<void>((resolve) => {
      transitionControl.started = resolve;
    });
    binding.transitionGate = transitionGate;
    binding.transitionStarted = () => transitionControl.started();
    const signOut = input.source.signOut();
    await transitionStarted;
    await signOut;

    permissionControl.release();
    for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
    binding.transitionGate = null;
    transitionControl.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    for (let turn = 0; turn < 32; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(input.registers).toHaveLength(1);
    expect(input.removes).toEqual([]);
    expect(binding.stampCalls).toEqual([{ incarnation: 7, generation: 1 }]);
  });

  it("stays on the released network path when native boot rejects", async () => {
    const binding = new FakeBinding([]);
    binding.rejectBoot = true;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: { kind: "ok" },
      removeResult: { kind: "ok" },
    });
    await input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await input.push.setMutedSeverities("user-a", ["done"]);
    await input.source.signOut();
    await vi.waitFor(() => expect(input.removes).toHaveLength(1));

    expect(input.registers[0].body).not.toHaveProperty("binding");
    expect(input.removes[0].binding).toBeNull();
    expect(binding.transitions).toEqual([]);
    expect(binding.stampCalls).toEqual([]);
    expect(binding.edits).toEqual([]);
    expect(binding.acknowledgements).toEqual([]);
  });
});
