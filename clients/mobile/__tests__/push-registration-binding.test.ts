import { afterEach, describe, expect, it, vi } from "vitest";

const captureFailure = vi.hoisted(() => vi.fn());
vi.mock("@sentry/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/browser")>()),
  captureMessage: captureFailure,
}));
import { getCurrentScope } from "@sentry/browser";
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
  NativeRegisterResult,
  PushBindingPluginSlice,
} from "../src/push-binding";

const AUTHN = "https://authn.example.test";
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

function familyBearerExpiringAt(familyId: string, exp: number): string {
  const payload = btoa(JSON.stringify({ familyId, exp }))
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
  permissionChecksCompleted = 0;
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
    this.permissionChecksCompleted += 1;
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
  readonly providerTokenCompletions: string[] = [];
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
  readonly nativeRegisters: Array<{
    readonly incarnation: number;
    readonly generation: number;
    readonly bearer: string;
    readonly probe?: true;
  }> = [];
  /** Makes the next native register reject, as the plugin does with a coded error. */
  rejectNextRegisterWith: Error | null = null;
  readonly nativeRegisterCompletions: NativeRegisterResult[] = [];
  readonly nativeRegisterQueue: Array<
    NativeRegisterResult | Promise<NativeRegisterResult>
  > = [];
  defaultNativeResult: PushTokenFetchResult = OK_WITH_ANSWER;
  readonly staged: Array<{
    readonly userId: string;
    readonly familyId: string;
    readonly bearer: string;
  }> = [];
  mode: "native" | "legacy-dev" = "native";
  bootId = "boot-1";
  malformedBootMode: "unknown" | "missing" | null = null;
  readonly muted: { set: readonly string[] | null } = { set: null };
  readonly rejectedProviderTokens = new Set<string>();
  readonly unappliedCommitSeqs = new Set<number>();
  readonly providerTokenGates = new Map<
    string,
    Promise<{ readonly generation: number }>
  >();
  private providerGeneration = 0;
  private currentProviderToken: string | null = null;
  private providerTokenCallSequence = 0;
  private lastSuccessfulProviderTokenCall = 0;
  rejectBoot = false;
  bootGate: Promise<void> | null = null;
  bootStarted: () => void = () => undefined;
  rejectNextEdit = false;
  transitionFailuresRemaining = 0;
  nextIncarnation = 7;
  activeIncarnation: number | null = null;
  transitionGate: Promise<void> | null = null;
  transitionStarted: () => void = () => undefined;
  editGate: Promise<void> | null = null;
  editGateUserId: string | null = null;
  editStarted: () => void = () => undefined;
  registerGate: Promise<void> | null = null;
  registerStarted: () => void = () => undefined;
  /** Worst case: native asks for a registration while every register is in flight. */
  wakeDuringRegister = false;
  cacheValueWhenEdited: string | null = null;
  private registrationRequiredListener: (() => void) | null = null;

  constructor(events: string[]) {
    this.events = events;
  }

  async boot(options: {
    readonly origin: string;
    readonly platform: "ios" | "android";
    readonly environment: "sandbox" | "production";
  }): Promise<{
    readonly bootId: string;
    readonly mode: "native" | "legacy-dev";
  }> {
    this.events.push("boot");
    this.bootCalls.push(options);
    if (this.bootGate !== null) {
      this.bootStarted();
      await this.bootGate;
    }
    if (this.rejectBoot) throw new Error("native binding unavailable");
    const result = { bootId: this.bootId, mode: this.mode };
    if (this.malformedBootMode === "unknown") {
      Reflect.set(result, "mode", "unknown");
    } else if (this.malformedBootMode === "missing") {
      Reflect.deleteProperty(result, "mode");
    }
    return result;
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
    const callSequence = ++this.providerTokenCallSequence;
    const gate = this.providerTokenGates.get(options.token);
    let result: { readonly generation: number };
    if (gate !== undefined) {
      result = await gate;
      if (callSequence > this.lastSuccessfulProviderTokenCall) {
        this.lastSuccessfulProviderTokenCall = callSequence;
        if (this.currentProviderToken === options.token) {
          result = { generation: this.providerGeneration };
        } else {
          this.currentProviderToken = options.token;
          this.providerGeneration = result.generation;
        }
      } else if (this.currentProviderToken === options.token) {
        result = { generation: this.providerGeneration };
      }
    } else {
      if (this.rejectedProviderTokens.has(options.token)) {
        throw new Error("provider handoff failed");
      }
      if (callSequence > this.lastSuccessfulProviderTokenCall) {
        this.lastSuccessfulProviderTokenCall = callSequence;
        if (this.currentProviderToken !== options.token) {
          this.currentProviderToken = options.token;
          this.providerGeneration += 1;
        }
      }
      result = { generation: this.providerGeneration };
    }
    this.providerTokenCompletions.push(options.token);
    return result;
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
    this.muted.set = options.set;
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
    const gate = this.editGate;
    if (
      gate !== null &&
      (this.editGateUserId === null || this.editGateUserId === options.userId)
    ) {
      this.editStarted();
      await gate;
    }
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

  async register(options: {
    readonly incarnation: number;
    readonly generation: number;
    readonly bearer: string;
    readonly probe?: true;
  }): Promise<NativeRegisterResult> {
    this.nativeRegisters.push(options);
    const rejection = this.rejectNextRegisterWith;
    this.rejectNextRegisterWith = null;
    if (this.wakeDuringRegister) this.emitRegistrationRequired();
    if (this.registerGate !== null) {
      this.registerStarted();
      await this.registerGate;
    }
    if (rejection !== null) throw rejection;
    const queued = this.nativeRegisterQueue.shift();
    if (queued !== undefined) {
      const result = await queued;
      this.nativeRegisterCompletions.push(result);
      return result;
    }
    const token = this.providerTokens.at(-1);
    if (token === undefined) {
      const missing: NativeRegisterResult = {
        request: null,
        result: null,
        confirmed: false,
        reopen: false,
        incarnation: null,
      };
      this.nativeRegisterCompletions.push(missing);
      return missing;
    }
    const answer =
      this.defaultNativeResult.kind === "ok"
        ? this.defaultNativeResult.answer
        : undefined;
    const answerOutcome = answer?.outcome ?? "applied";
    const nativeResult: NativeRegisterResult = {
      request: { token, mutedSeverities: this.muted.set ?? [] },
      result: this.defaultNativeResult,
      confirmed:
        this.defaultNativeResult.kind === "ok" &&
        (answerOutcome === "applied" || answerOutcome === "replay"),
      reopen: false,
      incarnation: options.incarnation,
    };
    this.nativeRegisterCompletions.push(nativeResult);
    return nativeResult;
  }

  async addListener(
    eventName: "registrationRequired",
    listener: () => void,
  ): Promise<{ remove(): Promise<void> }> {
    if (eventName === "registrationRequired") {
      this.registrationRequiredListener = listener;
    }
    return {
      remove: async () => {
        this.registrationRequiredListener = null;
      },
    };
  }

  emitRegistrationRequired(): void {
    this.registrationRequiredListener?.();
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
  private nextGet: {
    readonly gate: Promise<void>;
    readonly started: () => void;
  } | null = null;
  skipStartupCommit = false;
  getCalls = 0;
  readonly events: string[];
  current: StoredCredentials | null;

  constructor(current: StoredCredentials | null, events: string[]) {
    this.current = current;
    this.events = events;
  }

  async get(): Promise<StoredCredentials | null> {
    this.getCalls += 1;
    const snapshot = this.current;
    const pending = this.nextGet;
    this.nextGet = null;
    if (pending !== null) {
      pending.started();
      await pending.gate;
    }
    return snapshot;
  }

  holdNextGet(gate: Promise<void>, started: () => void): void {
    this.nextGet = { gate, started };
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
  input.binding.defaultNativeResult = input.registerResult;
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
  await vi.waitFor(() => expect(input.binding.nativeRegisters).toHaveLength(1));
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

function holdRegister(binding: FakeBinding): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  const register = deferred<void>();
  const started = deferred<void>();
  binding.registerGate = register.promise;
  binding.registerStarted = () => started.resolve(undefined);
  return {
    started: started.promise,
    release: () => {
      binding.registerGate = null;
      register.resolve(undefined);
    },
  };
}

function retryEpisode(input: Setup): unknown {
  return Reflect.get(input.push, "nativeRetry");
}

function holdEdit(
  binding: FakeBinding,
  userId: string,
): { readonly started: Promise<void>; readonly release: () => void } {
  const edit = deferred<void>();
  const started = deferred<void>();
  binding.editGate = edit.promise;
  binding.editGateUserId = userId;
  binding.editStarted = () => started.resolve(undefined);
  return {
    started: started.promise,
    release: () => {
      binding.editGate = null;
      edit.resolve(undefined);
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

function nativeRegisterResult(input: {
  readonly token: string;
  readonly mutedSeverities: readonly string[];
  readonly result?: PushTokenFetchResult;
  readonly confirmed?: boolean;
  readonly reopen?: boolean;
  readonly incarnation?: number | null;
}): NativeRegisterResult {
  return {
    request: { token: input.token, mutedSeverities: input.mutedSeverities },
    result: input.result ?? OK_WITH_ANSWER,
    confirmed: input.confirmed ?? true,
    reopen: input.reopen ?? false,
    incarnation: input.incarnation === undefined ? 7 : input.incarnation,
  };
}

function unconfirmedNativeRegister(token: string): NativeRegisterResult {
  return {
    ...nativeRegisterResult({ token, mutedSeverities: [] }),
    confirmed: false,
  };
}

/** Records the `push.failure` tag of each sanitized failure report. */
function recordPushFailures(): () => Promise<unknown[]> {
  const pending: Array<PromiseLike<unknown> | unknown> = [];
  captureFailure.mockImplementation(() => {
    for (const processor of getCurrentScope().getScopeData().eventProcessors) {
      pending.push(processor({}, {}));
    }
    return "";
  });
  return async () => {
    const events = await Promise.all(pending);
    return events.map((event) => {
      const tags: unknown =
        typeof event === "object" && event !== null
          ? Reflect.get(event, "tags")
          : undefined;
      return typeof tags === "object" && tags !== null
        ? Reflect.get(tags, "push.failure")
        : undefined;
    });
  };
}

const NULL_NATIVE_REQUEST: NativeRegisterResult = {
  request: null,
  result: null,
  confirmed: false,
  reopen: false,
  incarnation: null,
};

/**
 * Walks the native register retries: the n-th waits 30 s * 2^n, and eight are
 * armed at most. `read` counts the attempts; each retry adds `perAttempt`.
 */
async function expectBoundedBackoff(
  read: () => number,
  perAttempt: number,
): Promise<void> {
  const initial = read();
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const delayMs = 30_000 * 2 ** attempt;
    const before = initial + attempt * perAttempt;
    await vi.advanceTimersByTimeAsync(delayMs - 1);
    expect(read()).toBe(before);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(read()).toBe(before + perAttempt);
  }
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
  expect(read()).toBe(initial + 8 * perAttempt);
}

async function holdFinalProviderHandoff(
  input: Setup,
  token: string,
): Promise<Deferred<{ readonly generation: number }>> {
  const { binding } = input;
  const calls = () =>
    binding.providerTokens.filter((value) => value === token).length;
  binding.rejectedProviderTokens.add(token);
  input.plugin.emitRegistration(token);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toBe(2);
  for (let attempt = 0; attempt < 7; attempt += 1) {
    await vi.advanceTimersByTimeAsync(30_000 * 2 ** attempt);
    expect(calls()).toBe(3 + attempt);
  }

  const last = deferred<{ readonly generation: number }>();
  binding.providerTokenGates.set(token, last.promise);
  await vi.advanceTimersByTimeAsync(30_000 * 2 ** 7);
  expect(calls()).toBe(10);
  expect(input.push.registrationState()).toBe("pending");
  binding.providerTokenGates.delete(token);
  binding.rejectedProviderTokens.delete(token);
  return last;
}

afterEach(() => {
  captureFailure.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("MobilePushRegistration native registration consumer", () => {
  it("boots before reconciling the startup commit", async () => {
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

  it("registers through native and keeps the signed registration off the JS transport", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startRegistered(input, "provider-token");

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
    expect(input.push.registrationState()).toBe("registered");
  });

  it("keeps an unconfirmed registration pending and retries the same native identity", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const confirmed = nativeRegisterResult({
      token: "provider-token",
      mutedSeverities: [],
    });
    binding.nativeRegisterQueue.push(
      { ...confirmed, confirmed: false },
      confirmed,
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    expect(input.push.registrationState()).toBe("failed");

    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(binding.nativeRegisters[1]).toEqual(binding.nativeRegisters[0]);
    expect(input.registers).toEqual([]);
    expect(input.push.registrationState()).toBe("registered");
  });

  it.each([
    ["an explicit null", null],
    ["an active native incarnation", 9],
  ] as const)(
    "preserves %s on an ordinary unconfirmed response without treating it as a reopen",
    async (_label, incarnation) => {
      vi.useFakeTimers();
      const binding = new FakeBinding([]);
      binding.nativeRegisterQueue.push(
        nativeRegisterResult({
          token: "provider-token",
          mutedSeverities: [],
          confirmed: false,
          incarnation,
        }),
        nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
      );
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });

      await startAndWait(input);
      input.plugin.emitRegistration("provider-token");
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() =>
        expect(binding.nativeRegisterCompletions).toHaveLength(1),
      );

      expect(binding.nativeRegisterCompletions[0]).toMatchObject({
        request: { token: "provider-token", mutedSeverities: [] },
        confirmed: false,
        reopen: false,
        incarnation,
      });
      expect(binding.nativeRegisters).toHaveLength(1);
      expect(input.push.registrationState()).toBe("failed");

      const firstRequest = binding.nativeRegisters[0];
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
      expect(binding.nativeRegisters[1]).toEqual(firstRequest);
      expect(binding.nativeRegisterCompletions[1].confirmed).toBe(true);
    },
  );

  it("retries a transient native register invocation failure on its bounded schedule", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const transientResult = deferred<NativeRegisterResult>();
    binding.nativeRegisterQueue.push(
      transientResult.promise,
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    transientResult.reject(new Error("transient native store failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.push.registrationState()).toBe("failed");
    expect(captureFailure).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("stops native invocation failures after the shared bounded retry budget", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    const attempts = Array.from({ length: 9 }, () =>
      deferred<NativeRegisterResult>(),
    );
    binding.nativeRegisterQueue.push(...attempts.map(({ promise }) => promise));
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    for (let attempt = 0; attempt < attempts.length; attempt += 1) {
      await vi.waitFor(() =>
        expect(binding.nativeRegisters).toHaveLength(attempt + 1),
      );
      attempts[attempt].reject(new Error("native store unavailable"));
      await vi.advanceTimersByTimeAsync(0);
      if (attempt < attempts.length - 1) {
        await vi.advanceTimersByTimeAsync(30_000 * 2 ** attempt);
      }
    }
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(9);
    expect(input.push.registrationState()).toBe("failed");
    expect(await failures()).toHaveLength(1);
    expect(input.registers).toEqual([]);
  });

  it("retries the current identity after a registrationRequired wake when native remains unconfirmed", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const confirmed = nativeRegisterResult({
      token: "provider-token",
      mutedSeverities: [],
    });
    binding.nativeRegisterQueue.push(
      confirmed,
      { ...confirmed, confirmed: false },
      confirmed,
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startRegistered(input, "provider-token");
    binding.emitRegistrationRequired();
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    expect(input.push.registrationState()).toBe("failed");

    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(3));

    expect(binding.nativeRegisters[1]).toEqual(binding.nativeRegisters[0]);
    expect(binding.nativeRegisters[2]).toEqual(binding.nativeRegisters[0]);
    expect(input.registers).toEqual([]);
    expect(input.push.registrationState()).toBe("registered");
  });

  it("reopens only when the native response explicitly requests it for a null request", async () => {
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      {
        request: null,
        result: null,
        confirmed: false,
        reopen: true,
        incarnation: 9,
      },
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        incarnation: 9,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(
      binding.nativeRegisters.map(({ incarnation }) => incarnation),
    ).toEqual([7, 9]);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("retains work after a missing native request and retries on the next provider callback", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      {
        request: null,
        result: null,
        confirmed: false,
        reopen: false,
        incarnation: null,
      },
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    captureFailure.mockClear();
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(1),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(input.push.registrationState()).toBe("pending");
    expect(captureFailure).not.toHaveBeenCalled();
    expect(input.registers).toEqual([]);

    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("does not send through either transport when native has not applied the startup login", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.unappliedCommitSeqs.add(1);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).not.toBe("idle"),
    );
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toEqual(["provider-token"]),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("stamps a same-user family replacement under its new native incarnation", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    vi.useFakeTimers();
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);

    await input.source.signIn(credentials(bearer("family-b"), "user-a"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.waitFor(() => expect(binding.mutedSetCalls).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(0);
    await registerStarted.promise;
    input.plugin.emitRegistration("provider-token");
    expect(binding.nativeRegisters).toHaveLength(2);

    binding.registerGate = null;
    registerGate.resolve(undefined);
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters[0]).toEqual({
      incarnation: 7,
      generation: 1,
      bearer: bearer("family-a"),
    });
    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
      {
        incarnation: 8,
        generation: 1,
        bearer: bearer("family-b"),
        probe: true,
      },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("does not duplicate a confirmed native register for an unchanged credential notification", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    vi.useFakeTimers();

    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);
    input.plugin.emitRegistration("provider-token");
    await registerStarted.promise;

    input.source.notifyCurrent();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    await vi.advanceTimersByTimeAsync(0);

    binding.registerGate = null;
    registerGate.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("does not stamp a same-user bearer whose family transition was not applied", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    binding.unappliedCommitSeqs.add(2);

    await input.source.signIn(credentials(bearer("family-b"), "user-a"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toHaveLength(2),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("ignores an old login's reopen result after another account advances the incarnation", async () => {
    const binding = new FakeBinding([]);
    const oldResult = deferred<NativeRegisterResult>();
    binding.nativeRegisterQueue.push(
      oldResult.promise,
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    vi.useFakeTimers();

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.waitFor(() => expect(binding.mutedSetCalls).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(0);
    oldResult.resolve({
      request: null,
      result: null,
      confirmed: false,
      reopen: true,
      incarnation: 9,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(
      binding.nativeRegisters.map(({ incarnation }) => incarnation),
    ).toEqual([7, 8]);
    expect(binding.nativeRegisters[1].bearer).toBe(bearer("family-b"));
    expect(input.registers).toEqual([]);
  });

  it("uses the latest same-family bearer when a provider refresh is held on credential settlement", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    const inFlightBearer = bearer("family-a").replace(
      "signature",
      "signature-first-refresh",
    );
    input.source.current = credentials(inFlightBearer, "user-a");
    const credentialRead = deferred<void>();
    const credentialReadStarted = deferred<void>();
    input.source.holdNextGet(credentialRead.promise, () =>
      credentialReadStarted.resolve(undefined),
    );
    const retry = input.push.retryRegistration();
    await credentialReadStarted.promise;

    const refreshedBearer = bearer("family-a").replace(
      "signature",
      "signature-latest-refresh",
    );
    input.source.current = credentials(refreshedBearer, "user-a");
    credentialRead.resolve(undefined);
    await retry;
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(binding.nativeRegisters[1].bearer).toBe(refreshedBearer);
    expect(binding.nativeRegisters[1].probe).toBeUndefined();
    expect(input.registers).toEqual([]);
  });

  const probeTriggers = [
    [
      "the Settings retry",
      async (input: Setup) => {
        await input.push.retryRegistration();
        input.plugin.emitRegistration("provider-token");
      },
    ],
    [
      "a changed credential",
      async (input: Setup) => {
        await input.source.signIn(
          credentials(
            bearer("family-a").replace("signature", "signature-changed"),
            "user-a",
          ),
        );
      },
    ],
  ] as const;

  it.each(probeTriggers)(
    "asks native to probe once, only for %s, and never again on the automatic retry",
    async (_label, trigger) => {
      vi.useFakeTimers();
      const binding = new FakeBinding([]);
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startRegistered(input, "provider-token");
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );

      await trigger(input);
      await vi.waitFor(() =>
        expect(binding.nativeRegisterCompletions).toHaveLength(2),
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() =>
        expect(binding.nativeRegisterCompletions).toHaveLength(3),
      );

      expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
        undefined,
        true,
        undefined,
      ]);
    },
  );

  it.each(probeTriggers)(
    "does not pass the probe of %s on to a later registration when its provider generation fails",
    async (_label, trigger) => {
      vi.useFakeTimers();
      const binding = new FakeBinding([]);
      binding.rejectedProviderTokens.add("provider-token");
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      input.plugin.emitRegistration("provider-token");
      await vi.advanceTimersByTimeAsync(0);

      await trigger(input);
      await vi.advanceTimersByTimeAsync(30_000 * 2 ** 9);
      expect(binding.nativeRegisters).toEqual([]);
      binding.rejectedProviderTokens.clear();
      input.plugin.emitRegistration("provider-token");
      await vi.waitFor(() =>
        expect(binding.nativeRegisterCompletions).toHaveLength(1),
      );

      expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
        undefined,
      ]);
    },
  );

  it("drops a Settings probe whose provider callback only arrives after the provider timeout", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);

    await input.push.retryRegistration();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(input.push.registrationState()).toBe("failed");
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(1),
    );

    expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
      undefined,
    ]);
  });

  it("does not let an automatic retry inherit the probe of a changed credential whose provider generation failed", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.rejectedProviderTokens.add("provider-token");
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    await input.source.signIn(
      credentials(
        bearer("family-a").replace("signature", "signature-changed"),
        "user-a",
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toEqual([]);

    binding.rejectedProviderTokens.clear();
    await vi.advanceTimersByTimeAsync(30_000 * 2 ** 9);

    expect(binding.nativeRegisters.length).toBeGreaterThan(0);
    expect(
      binding.nativeRegisters.every(({ probe }) => probe === undefined),
    ).toBe(true);
  });

  it.each([
    ["alone", false],
    ["merged with a same-account preference edit before its timer fires", true],
  ])(
    "sends exactly one credential probe after an ordinary dispatch for the same bearer is paused, %s",
    async (_label, withEdit) => {
      vi.useFakeTimers();
      const binding = new FakeBinding([]);
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startRegistered(input, "provider-token");
      const permission = holdPermission(input);
      await input.source.signIn(
        credentials(
          bearer("family-a").replace("signature", "signature-changed"),
          "user-a",
        ),
      );
      await permission.started;
      binding.rejectNextRegisterWith = Object.assign(new Error("paused"), {
        code: "PUSH_ITEM_READ_PAUSED",
      });
      const onWire = holdRegister(binding);
      input.plugin.emitRegistration("provider-token");
      await onWire.started;

      const paused = deferred<void>();
      const subscription = input.push.onRegistrationChange(() => {
        if (input.push.registrationState() === "failed")
          paused.resolve(undefined);
      });
      permission.release();
      onWire.release();
      await paused.promise;
      subscription.dispose();
      if (withEdit) await input.push.setMutedSeverities("user-a", ["done"]);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() =>
        expect(binding.nativeRegisterCompletions).toHaveLength(2),
      );

      expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
        undefined,
        undefined,
        true,
      ]);
    },
  );

  it("keeps a Settings retry held for account A from asking the provider or probing again once account B has probed", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    const providerRequests = input.plugin.registerCalls;
    const permission = holdPermission(input);
    const retry = input.push.retryRegistration();
    await permission.started;
    await input.source.signOut();
    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(2),
    );

    permission.release();
    await retry;
    await vi.advanceTimersByTimeAsync(30_000 * 2 ** 9);

    expect(input.plugin.registerCalls).toBe(providerRequests);
    expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
      undefined,
      true,
    ]);
  });

  it("gives a queued credential probe one attempt at 1000 ms after a nonterminal ordinary failure, then retries without it", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    const permission = holdPermission(input);
    await input.source.signIn(
      credentials(
        bearer("family-a").replace("signature", "signature-changed"),
        "user-a",
      ),
    );
    await permission.started;
    binding.rejectNextRegisterWith = new Error("synthetic ordinary failure");
    const onWire = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await onWire.started;
    // The probe's own attempt fails too, so the automatic retry that follows is the one under test.
    binding.rejectNextRegisterWith = new Error("synthetic probe failure");
    permission.release();
    onWire.release();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(binding.nativeRegisters).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
      undefined,
      undefined,
      true,
      undefined,
    ]);
  });

  it("keeps a Settings probe through the expired-bearer grace and sends the automatic retry without it", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
    );
    const expired = familyBearerExpiringAt(
      "family-a",
      Math.floor(Date.now() / 1000) - 60,
    );
    const input = setup({
      current: credentials(expired, "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    await input.push.retryRegistration();
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(1),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(2),
    );

    expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
      true,
      undefined,
    ]);
  });

  it("does not revive a queued credential probe that a provider refresh invalidated when an edit merges into its timer", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(1),
    );
    const permission = holdPermission(input);
    await input.source.signIn(
      credentials(
        bearer("family-a").replace("signature", "signature-changed"),
        "user-a",
      ),
    );
    await permission.started;
    binding.rejectNextRegisterWith = Object.assign(new Error("paused"), {
      code: "PUSH_ITEM_READ_PAUSED",
    });
    const onWire = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await onWire.started;
    const paused = deferred<void>();
    const subscription = input.push.onRegistrationChange(() => {
      if (input.push.registrationState() === "failed")
        paused.resolve(undefined);
    });
    permission.release();
    onWire.release();
    await paused.promise;
    subscription.dispose();

    resume.emit();
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(2));
    await input.push.setMutedSeverities("user-a", ["done"]);
    input.plugin.emitRegistration("provider-token-refreshed");
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(3),
    );

    expect(binding.nativeRegisters.map(({ probe }) => probe)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("ends the retry episode, failed, when native reports the item reads are paused", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    binding.rejectNextRegisterWith = Object.assign(new Error("paused"), {
      code: "PUSH_ITEM_READ_PAUSED",
    });

    await input.push.retryRegistration();
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(input.push.registrationState()).toBe("failed");
    await vi.advanceTimersByTimeAsync(30_000 * 2 ** 9);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(binding.nativeRegisters[1].probe).toBe(true);
    expect(input.push.registrationState()).toBe("failed");
  });

  it("uses a refreshed same-family bearer after the same-address handoff settles", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const handoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token", handoff.promise);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toEqual(["provider-token"]),
    );

    const refreshedBearer = bearer("family-a").replace(
      "signature",
      "signature-refreshed-during-handoff",
    );
    input.source.current = credentials(refreshedBearer, "user-a");
    input.source.notifyCurrent();
    await vi.waitFor(() => expect(input.plugin.permissionChecks).toBe(2));
    handoff.resolve({ generation: 1 });
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: refreshedBearer, probe: true },
    ]);
    expect(binding.providerTokens).toEqual(["provider-token"]);
    expect(input.registers).toEqual([]);
  });

  it("leaves a mismatched native token summary pending and retries the current provider token", async () => {
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "obsolete-provider-token",
        mutedSeverities: [],
      }),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(1),
    );
    expect(input.push.registrationState()).toBe("pending");

    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(
      binding.nativeRegisterCompletions.map(({ request }) => request?.token),
    ).toEqual(["obsolete-provider-token", "provider-token"]);
    expect(input.registers).toEqual([]);
  });

  it("does not send a refreshed bearer whose family is not the committed native family", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");

    input.source.current = credentials(bearer("family-b"), "user-a");
    input.source.notifyCurrent();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toHaveLength(2),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("reads a released user's preferences from that user's cache while native holds another account", async () => {
    window.localStorage.setItem(
      "traycer.push.mutedSeverities:user-b",
      JSON.stringify(["info"]),
    );
    const binding = new FakeBinding([]);
    binding.muted.set = ["done"];
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);

    await expect(input.push.getMutedSeverities("user-b")).resolves.toEqual([
      "info",
    ]);

    expect(binding.mutedSetCalls).toEqual(["user-a"]);
  });

  it("keeps a family-less replacement off both register transports while the old close retries", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    binding.transitionFailuresRemaining = 1;
    await input.source.signIn(
      credentials("opaque-bearer-without-family", "user-b"),
    );
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    vi.useFakeTimers();
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toHaveLength(2),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.registers).toEqual([]);

    expect(binding.transitions[1]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    expect(binding.transitions[2]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.registers).toEqual([]);
  });

  it("does not let a delayed native result for account A mark account B registered", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const firstResult = deferred<NativeRegisterResult>();
    const secondResult = deferred<NativeRegisterResult>();
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.nativeRegisterQueue.push(firstResult.promise, secondResult.promise);
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await registerStarted.promise;
    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));

    binding.registerGate = null;
    registerGate.resolve(undefined);
    firstResult.resolve(
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    expect(input.push.registrationState()).not.toBe("registered");
    secondResult.resolve(
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(
      binding.nativeRegisters.map(({ bearer: sentBearer }) => sentBearer),
    ).toEqual([bearer("family-a"), bearer("family-b")]);
    expect(binding.nativeRegisters[1].incarnation).toBe(8);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("does not carry account A past a permission check that resumes after B commits", async () => {
    const binding = new FakeBinding([]);
    const permissionGate = deferred<void>();
    const permissionStarted = deferred<void>();
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    vi.useFakeTimers();
    input.plugin.holdNextPermissionCheck(permissionGate.promise, () =>
      permissionStarted.resolve(undefined),
    );
    input.source.notifyCurrent();
    await permissionStarted.promise;

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    permissionGate.resolve(undefined);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(3),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
      {
        incarnation: 8,
        generation: 1,
        bearer: bearer("family-b"),
        probe: true,
      },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("drops a stale native invocation failure and registers the latest handed-off address", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    const firstResult = deferred<NativeRegisterResult>();
    const secondResult = deferred<NativeRegisterResult>();
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.nativeRegisterQueue.push(firstResult.promise, secondResult.promise);
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await registerStarted.promise;
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toEqual([
        "provider-token-one",
        "provider-token-two",
      ]),
    );

    binding.registerGate = null;
    registerGate.resolve(undefined);
    firstResult.reject(new Error("old native request failed"));
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    expect(input.push.registrationState()).not.toBe("registered");
    secondResult.resolve(
      nativeRegisterResult({
        token: "provider-token-two",
        mutedSeverities: [],
      }),
    );
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1, 2],
    );
    expect(input.push.registrationState()).toBe("registered");
    expect(await failures()).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("ignores an earlier refusal after the same login closes and reopens", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const oldResult = deferred<NativeRegisterResult>();
    binding.nativeRegisterQueue.push(
      oldResult.promise,
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const sameLogin = credentials(bearer("family-a"), "user-a");
    const input = setup({
      current: sameLogin,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const oldRegister = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await oldRegister.started;

    const close = holdTransition(binding);
    const signOut = input.source.signOut();
    await close.started;
    await signOut;
    await input.source.signIn(sameLogin);
    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));

    oldRegister.release();
    oldResult.resolve(NULL_NATIVE_REQUEST);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: sameLogin.token },
      { incarnation: 8, generation: 1, bearer: sameLogin.token, probe: true },
    ]);
    expect(binding.nativeRegisterCompletions[0]).toEqual(NULL_NATIVE_REQUEST);
    expect(binding.providerTokens).toEqual(["provider-token"]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(binding.nativeRegisters).toHaveLength(2);
    expect(binding.providerTokens).toEqual(["provider-token"]);
    expect(input.registers).toEqual([]);
  });

  it("drops a held provider handoff when bound sign-out starts before native register", async () => {
    const binding = new FakeBinding([]);
    const handoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token-one", handoff.promise);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-one"),
    );

    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    handoff.resolve({ generation: 1 });
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toEqual(["provider-token-one"]),
    );

    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
    expect(input.removes).toEqual([]);
  });

  it("drops a held provider handoff across sign-out even when the same bearer returns", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const handoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token", handoff.promise);
    const sameLogin = credentials(bearer("family-a"), "user-a");
    const input = setup({
      current: sameLogin,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toEqual(["provider-token"]),
    );

    const close = holdTransition(binding);
    const signOut = input.source.signOut();
    await close.started;
    await signOut;
    await input.source.signIn(sameLogin);
    handoff.resolve({ generation: 1 });
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toContain("provider-token"),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);

    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.nativeRegisters[0]).toMatchObject({
      incarnation: 8,
      generation: 1,
      bearer: sameLogin.token,
    });
    expect(input.registers).toEqual([]);
  });

  it("uses T2 after T1 provider handoff resolves late", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const firstHandoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token-one", firstHandoff.promise);
    binding.providerTokenGates.set(
      "provider-token-two",
      Promise.resolve({ generation: 2 }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-one"),
    );
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toContain("provider-token-two"),
    );
    firstHandoff.resolve({ generation: 1 });
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toEqual([
        "provider-token-two",
        "provider-token-one",
      ]),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.nativeRegisters[0].generation).toBe(2);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("does not apply account A's held native edit after account B commits", async () => {
    window.localStorage.setItem(
      "traycer.push.mutedSeverities:user-a",
      JSON.stringify(["info"]),
    );
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const pendingEdit = holdEdit(binding, "user-a");
    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    await pendingEdit.started;

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await input.push.setMutedSeverities("user-b", ["info"]);
    pendingEdit.release();

    await expect(edit).rejects.toThrow(
      "Sign in to choose what reaches this phone.",
    );
    expect(binding.editAttempts).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
      { incarnation: 8, userId: "user-b", set: ["info"] },
    ]);
    expect(binding.edits).toEqual([
      { incarnation: 8, userId: "user-b", set: ["info"] },
    ]);
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["info"]));
  });

  it("applies a startup preference edit only after the native login transition", async () => {
    const binding = new FakeBinding([]);
    const transition = holdTransition(binding);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await transition.started;
    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    expect(binding.editAttempts).toEqual([]);

    transition.release();
    await edit;

    expect(binding.editAttempts).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(binding.edits).toEqual(binding.editAttempts);
  });

  it("does not cache a preference while its native login transition has failed", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));

    await expect(
      input.push.setMutedSeverities("user-a", ["done"]),
    ).rejects.toThrow("This phone couldn't save the setting. Try again.");

    expect(binding.editAttempts).toEqual([]);
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["info"]),
    );
  });

  it("rejects a startup edit when sign-out commits before the startup login", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    const transition = holdTransition(binding);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await transition.started;
    const read = deferred<void>();
    const readStarted = deferred<void>();
    input.source.holdNextGet(read.promise, () =>
      readStarted.resolve(undefined),
    );
    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    await readStarted.promise;

    await input.source.signOut();
    read.resolve(undefined);
    transition.release();

    await expect(edit).rejects.toThrow(
      "Sign in to choose what reaches this phone.",
    );
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    expect(binding.edits).toEqual([]);
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["info"]),
    );
  });

  it("keeps a bound sign-out native-only when a resumed permission check settles later", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    const permissionGate = deferred<void>();
    const permissionStarted = deferred<void>();
    input.plugin.holdNextPermissionCheck(permissionGate.promise, () =>
      permissionStarted.resolve(undefined),
    );
    resume.emit();
    await permissionStarted.promise;
    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    permissionGate.resolve(undefined);

    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    expect(input.removes).toEqual([]);
    expect(input.registers).toEqual([]);
    expect(binding.nativeRegisters).toHaveLength(1);
  });

  it("does not resume a granted credential notification after bound sign-out", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");

    const permission = holdPermission(input);
    input.source.notifyCurrent();
    await permission.started;
    const close = holdTransition(binding);
    const signOut = input.source.signOut();
    await close.started;
    await signOut;

    permission.release();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
    expect(input.removes).toEqual([]);
  });

  it("closes a bound account natively on sign-out and never sends its register through JS", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");

    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));

    expect(binding.staged).toEqual([
      {
        userId: "user-a",
        familyId: "family-a",
        bearer: bearer("family-a"),
      },
    ]);
    expect(binding.transitions[1]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    expect(input.removes).toEqual([]);
    expect(input.registers).toEqual([]);
    expect(binding.nativeRegisters).toHaveLength(1);
  });

  it("holds the next bound register until the sign-out transition has settled", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token-one");
    const close = holdTransition(binding);
    await input.source.signOut();
    await close.started;
    binding.transitionGate = null;

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    input.plugin.emitRegistration("provider-token-two");
    expect(binding.nativeRegisters).toHaveLength(1);

    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(binding.nativeRegisters[1]).toMatchObject({
      bearer: bearer("family-b"),
      incarnation: 8,
    });
    expect(input.registers).toEqual([]);
  });

  it("holds a same-bearer re-registration behind the pending native sign-out", async () => {
    const binding = new FakeBinding([]);
    const sameLogin = credentials(bearer("family-a"), "user-a");
    const input = setup({
      current: sameLogin,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");

    const close = holdTransition(binding);
    const signOut = input.source.signOut();
    await close.started;
    await signOut;
    await input.source.signIn(sameLogin);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toHaveLength(2),
    );
    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: sameLogin.token },
    ]);
    expect(input.registers).toEqual([]);

    close.release();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: sameLogin.token },
      { incarnation: 8, generation: 1, bearer: sameLogin.token, probe: true },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("drops a held native register result while bound sign-out is committing", async () => {
    const binding = new FakeBinding([]);
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await registerStarted.promise;

    const close = holdTransition(binding);
    const signOut = input.source.signOut();
    await close.started;
    expect(binding.transitions[1]).toMatchObject({ present: false });

    binding.registerGate = null;
    registerGate.resolve(undefined);
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(1),
    );
    expect(input.push.registrationState()).not.toBe("registered");
    close.release();
    await signOut;

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await input.push.setMutedSeverities("user-b", ["info"]);
    expect(binding.transitions[2]).toMatchObject({
      present: true,
      userId: "user-b",
    });
    expect(input.removes).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("writes preference edits natively before scheduling an updated native register", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");

    const cacheKey = "traycer.push.mutedSeverities:user-a";
    const cacheBeforeEdit = window.localStorage.getItem(cacheKey);
    expect(cacheBeforeEdit).toBe(JSON.stringify([]));
    const edit = input.push.setMutedSeverities("user-a", ["done"]);
    expect(binding.editAttempts).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(binding.cacheValueWhenEdited).toBe(cacheBeforeEdit);
    await edit;
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(binding.nativeRegisters[1]).toEqual(binding.nativeRegisters[0]);
    expect(binding.muted.set).toEqual(["done"]);
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["done"]));
    expect(input.registers).toEqual([]);
  });

  it("keeps a newer preference edit when an older native register result arrives", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const oldResult = deferred<NativeRegisterResult>();
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    binding.nativeRegisterQueue.push(oldResult.promise);
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);

    input.plugin.emitRegistration("provider-token");
    await registerStarted.promise;
    await input.push.setMutedSeverities("user-a", ["done"]);
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);

    binding.registerGate = null;
    registerGate.resolve(undefined);
    oldResult.resolve(
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(2),
    );

    const followupGate = deferred<void>();
    const followupStarted = deferred<void>();
    binding.registerGate = followupGate.promise;
    binding.registerStarted = () => followupStarted.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await followupStarted.promise;
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["done"]));
    expect(binding.nativeRegisterCompletions).toHaveLength(2);

    binding.registerGate = null;
    followupGate.resolve(undefined);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(3));

    expect(
      binding.nativeRegisterCompletions[1].request?.mutedSeverities,
    ).toEqual([]);
    expect(
      binding.nativeRegisterCompletions[2].request?.mutedSeverities,
    ).toEqual(["done"]);
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["done"]));
    expect(binding.muted.set).toEqual(["done"]);
    expect(input.registers).toEqual([]);
  });

  it("does not resend an unchanged native identity when another trigger arrives in flight", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await registerStarted.promise;
    input.plugin.emitRegistration("provider-token");
    expect(binding.nativeRegisters).toHaveLength(1);

    binding.registerGate = null;
    registerGate.resolve(undefined);
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.registers).toEqual([]);
  });

  it("retries an unconfirmed native register after the same token callback arrives in flight", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    const confirmed = nativeRegisterResult({
      token: "provider-token",
      mutedSeverities: [],
    });
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);
    binding.nativeRegisterQueue.push(
      { ...confirmed, confirmed: false },
      confirmed,
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await registerStarted.promise;
    input.plugin.emitRegistration("provider-token");
    expect(binding.nativeRegisters).toHaveLength(1);

    binding.registerGate = null;
    registerGate.resolve(undefined);
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(1),
    );
    expect(binding.nativeRegisterCompletions[0].confirmed).toBe(false);
    expect(input.push.registrationState()).toBe("failed");

    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));

    expect(binding.nativeRegisters[1]).toMatchObject({
      incarnation: binding.nativeRegisters[0].incarnation,
      bearer: binding.nativeRegisters[0].bearer,
    });
    expect(
      binding.nativeRegisterCompletions.map(
        (completion) => completion.request?.token,
      ),
    ).toEqual(["provider-token", "provider-token"]);
    expect(binding.nativeRegisterCompletions[1].confirmed).toBe(true);
    expect(input.registers).toEqual([]);
    expect(input.push.registrationState()).toBe("registered");
  });

  it("keeps an accepted native preference edit when the local cache write fails", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    const cachedBeforeEdit = window.localStorage.getItem(cacheKey);
    const originalSetItem = window.Storage.prototype.setItem;
    let cacheWriteRejected = false;
    vi.spyOn(window.Storage.prototype, "setItem").mockImplementation(
      function (this: Storage, key, value) {
        if (key === cacheKey) {
          cacheWriteRejected = true;
          throw new Error("cache write failed");
        }
        originalSetItem.call(this, key, value);
      },
    );

    await expect(
      input.push.setMutedSeverities("user-a", ["done"]),
    ).resolves.toBeUndefined();

    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(cacheWriteRejected).toBe(true);
    expect(window.localStorage.getItem(cacheKey)).toBe(cachedBeforeEdit);

    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    expect(
      binding.nativeRegisterCompletions[0].request?.mutedSeverities,
    ).toEqual(["done"]);
    expect(input.registers).toEqual([]);
  });

  it("drops the old provider address after legacy boot settlement", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const bootGate = deferred<void>();
    const bootStarted = deferred<void>();
    binding.bootGate = bootGate.promise;
    binding.bootStarted = () => bootStarted.resolve(undefined);
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await bootStarted.promise;
    input.plugin.emitRegistration("provider-token-one");
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toEqual([]);

    binding.bootGate = null;
    vi.useFakeTimers();
    bootGate.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(input.registers[0]).toEqual({
      bearer: "opaque-bearer-a",
      body: {
        token: "provider-token-two",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toHaveLength(1);
  });

  it("drops the old bearer after legacy boot settlement with the same provider address", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const bootGate = deferred<void>();
    const bootStarted = deferred<void>();
    binding.bootGate = bootGate.promise;
    binding.bootStarted = () => bootStarted.resolve(undefined);
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await bootStarted.promise;
    input.plugin.emitRegistration("provider-token");
    input.source.current = credentials("opaque-bearer-b", "user-a");
    input.source.notifyCurrent();
    await vi.waitFor(() => expect(input.plugin.permissionChecks).toBe(2));
    expect(input.registers).toEqual([]);

    binding.bootGate = null;
    vi.useFakeTimers();
    bootGate.resolve(undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(input.registers[0]).toEqual({
      bearer: "opaque-bearer-b",
      body: {
        token: "provider-token",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toHaveLength(1);
  });

  it("uses the released JS transport only when native boot selects legacy-dev", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    expect(binding.bootCalls).toEqual([
      { origin: AUTHN, platform: "ios", environment: "sandbox" },
    ]);
    expect(binding.transitions).toEqual([]);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers[0].body).toEqual({
      token: "provider-token",
      platform: "ios",
      environment: "sandbox",
      mutedSeverities: [],
    });
  });

  it("fails closed in native mode when boot fails", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.rejectBoot = true;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("pending"),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await input.source.signOut();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.transitions).toEqual([]);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
    expect(input.removes).toEqual([]);
  });

  it("reports an HTTP 400 rejection once and does not spend the retry budget", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "rejected" },
        confirmed: false,
      }),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.push.registrationState()).toBe("failed");
    expect(await failures()).toEqual(["rejected"]);
    expect(input.registers).toEqual([]);
  });

  it.each([
    ["an empty boot id", "empty-boot-id"],
    ["an unknown mode", "unknown-mode"],
    ["a missing mode", "missing-mode"],
  ])("fails closed when boot returns %s", async (_label, invalidResult) => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    if (invalidResult === "empty-boot-id") {
      binding.bootId = "";
    } else if (invalidResult === "unknown-mode") {
      binding.malformedBootMode = "unknown";
    } else {
      binding.malformedBootMode = "missing";
    }
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("pending"),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await input.source.signOut();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.transitions).toEqual([]);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
    expect(input.removes).toEqual([]);
  });

  it("fails closed in native mode when the bearer has no family claim", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials("opaque-bearer-without-family", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toEqual(["provider-token"]),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(input.push.registrationState()).toBe("pending");
    expect(binding.transitions[0]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("holds registration until the startup credential announcement is applied", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const announcement = deferred<void>();
    const announcementStarted = deferred<void>();
    input.source.holdAnnouncement(announcement.promise, () =>
      announcementStarted.resolve(undefined),
    );

    input.push.start(input.source, NO_RESUME);
    await announcementStarted.promise;
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toEqual(["provider-token"]),
    );

    expect(binding.transitions).toEqual([]);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);

    announcement.resolve(undefined);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
  });

  it("retries a failed credential transition on resume before native registration", async () => {
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    input.plugin.emitRegistration("provider-token");

    expect(binding.nativeRegisters).toEqual([]);
    resume.emit();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.transitions.map(({ commitSeq }) => commitSeq)).toEqual([
      1, 1,
    ]);
    expect(input.registers).toEqual([]);
  });

  it("lets a newer applied credential commit supersede an older transition failure", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    resume.emit();
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.transitions.map(({ commitSeq }) => commitSeq)).toEqual([
      1, 2,
    ]);
    expect(binding.transitions[1]).toMatchObject({
      present: true,
      userId: "user-b",
      familyId: "family-b",
    });
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    expect(binding.nativeRegisters[0].bearer).toBe(bearer("family-b"));
    expect(input.registers).toEqual([]);
  });

  it("does not register until a failed provider handoff is retried successfully", async () => {
    const binding = new FakeBinding([]);
    binding.rejectedProviderTokens.add("provider-token-one");
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });

    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() =>
      expect(binding.providerTokens.length).toBeGreaterThan(0),
    );
    expect(binding.nativeRegisters).toEqual([]);
    expect(
      binding.providerTokens.every((token) => token === "provider-token-one"),
    ).toBe(true);

    binding.rejectedProviderTokens.delete("provider-token-one");
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.providerTokens).toEqual([
      "provider-token-one",
      "provider-token-one",
      "provider-token-two",
    ]);
    expect(binding.nativeRegisters[0].generation).toBe(1);
    expect(input.registers).toEqual([]);
  });

  it("does not retry a failed rotated provider handoff after sign-out overtakes it", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const rotatedHandoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set(
      "provider-token-two",
      rotatedHandoff.promise,
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token-one");
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );

    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    rotatedHandoff.reject(new Error("provider handoff failed"));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(binding.providerTokens).toEqual([
      "provider-token-one",
      "provider-token-two",
    ]);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.registers).toEqual([]);
  });

  it("uses T2 after a delayed T1 provider handoff rejects", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const firstHandoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token-one", firstHandoff.promise);
    binding.providerTokenGates.set(
      "provider-token-two",
      Promise.resolve({ generation: 2 }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-one"),
    );
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toContain("provider-token-two"),
    );
    firstHandoff.reject(new Error("obsolete handoff rejected"));
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.nativeRegisters[0].generation).toBe(2);
    expect(binding.nativeRegisterCompletions[0].request?.token).toBe(
      "provider-token-two",
    );
    expect(input.registers).toEqual([]);
  });

  it("retries only T2 when a parked T1 handoff settles after T2 initially fails", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const firstHandoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token-one", firstHandoff.promise);
    binding.rejectedProviderTokens.add("provider-token-two");
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-one"),
    );
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token-two"),
    );
    firstHandoff.resolve({ generation: 1 });
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toContain("provider-token-one"),
    );
    expect(binding.nativeRegisters).toEqual([]);

    binding.rejectedProviderTokens.delete("provider-token-two");
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.nativeRegisters[0].generation).toBe(2);
    expect(binding.providerTokens).toEqual([
      "provider-token-one",
      "provider-token-two",
      "provider-token-two",
    ]);
    expect(input.registers).toEqual([]);
  });

  it("does not register a committed account while notification permission is denied", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.plugin.permission = "denied";

    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecks).toBeGreaterThan(0),
    );

    expect(input.plugin.registerCalls).toBe(0);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("uses the released remove with the captured bearer after a family-less native login closes", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials("opaque-bearer", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("pending"),
    );
    expect(binding.nativeRegisters).toEqual([]);

    await input.source.signOut();
    await vi.waitFor(() => expect(input.removes).toHaveLength(1));

    expect(input.removes[0]).toEqual({
      bearer: "opaque-bearer",
      token: "provider-token",
      binding: null,
    });
    expect(input.registers).toEqual([]);
  });

  it("does not send a held handoff after sign-out close fails and retries that close", async () => {
    const binding = new FakeBinding([]);
    const handoff = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token", handoff.promise);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toContain("provider-token"),
    );

    binding.transitionFailuresRemaining = 1;
    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    handoff.resolve({ generation: 1 });
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toContain("provider-token"),
    );
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);

    resume.emit();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));

    expect(
      binding.transitions.slice(1).map(({ commitSeq }) => commitSeq),
    ).toEqual([2, 2]);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("keeps a bound sign-out native-only while its close transition retries", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(1));
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    binding.transitionFailuresRemaining = 1;
    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    expect(input.removes).toEqual([]);

    resume.emit();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(3));

    expect(binding.transitions[2]).toMatchObject({
      present: false,
      userId: null,
      familyId: null,
    });
    expect(input.removes).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("completes the previous cleanup before a returning register that fails", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const initial = credentials("opaque-bearer-a", "user-a");
    const input = setup({
      current: initial,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    input.registerResults.push({ kind: "network-error" });
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);

    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toEqual({
      bearer: "opaque-bearer-b",
      body: {
        token: "provider-token-two",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
    expect(input.networkLog.slice(-3)).toEqual([
      "remove:end:opaque-bearer-a:provider-token-one:ok",
      "register:start:opaque-bearer-b:provider-token-two",
      "register:end:opaque-bearer-b:provider-token-two:network-error",
    ]);
    expect(binding.nativeRegisters).toEqual([]);
  });

  it("registers the refreshed same-account bearer after its sign-out cleanup", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-old", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(credentials("opaque-bearer-refreshed", "user-a"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    expect(input.registers).toHaveLength(1);

    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toEqual({
      bearer: "opaque-bearer-refreshed",
      body: {
        token: "provider-token",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
    expect(input.networkLog.slice(-3)).toEqual([
      "remove:end:opaque-bearer-old:provider-token:ok",
      "register:start:opaque-bearer-refreshed:provider-token",
      "register:end:opaque-bearer-refreshed:provider-token:ok",
    ]);
  });

  it("releases a legacy-dev register after cleanup returns a network error", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);

    remove.resolve({ kind: "network-error" });
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toMatchObject({
      bearer: "opaque-bearer-b",
      body: { token: "provider-token-two" },
    });
    expect(input.networkLog).toContain(
      "remove:end:opaque-bearer-a:provider-token-one:network-error",
    );
  });

  it("finishes released sign-out cleanup while the returning login is denied permission", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    input.plugin.permission = "denied";
    const permission = holdPermission(input);
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    await permission.started;
    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() =>
      expect(input.networkLog).toContain(
        "remove:end:opaque-bearer-a:provider-token-one:ok",
      ),
    );
    expect(input.registers).toHaveLength(1);

    permission.release();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );

    expect(input.registers).toHaveLength(1);
  });

  it("releases a legacy-dev register after the held cleanup rejects", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);

    remove.reject(new Error("temporary remove failure"));
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toMatchObject({
      bearer: "opaque-bearer-b",
      body: { token: "provider-token-two" },
    });
    expect(input.networkLog).toContain(
      "remove:reject:opaque-bearer-a:provider-token-one",
    );
  });

  it("starts an expired return bearer grace only after the held sign-out remove settles", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(credentials(bearerExpiringAt(1), "user-b"));
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);

    remove.resolve(OK_WITH_ANSWER);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(input.registers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toEqual({
      bearer: bearerExpiringAt(1),
      body: {
        token: "provider-token-two",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
  });

  it("keeps a released cleanup when a pending permission check overlaps sign-out", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const permissionGate = deferred<void>();
    const permissionStarted = deferred<void>();
    input.plugin.holdNextPermissionCheck(permissionGate.promise, () =>
      permissionStarted.resolve(undefined),
    );
    input.source.notifyCurrent();
    await permissionStarted.promise;
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    permissionGate.resolve(undefined);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() =>
      expect(input.networkLog).toContain(
        "remove:end:opaque-bearer-a:provider-token-one:ok",
      ),
    );

    expect(input.registers).toHaveLength(1);
    expect(input.removes).toHaveLength(1);
  });

  it("keeps a same-credential register behind both overlapping cleanup requests", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const sameLogin = credentials("opaque-bearer", "user-a");
    const input = setup({
      current: sameLogin,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    const firstRemove = holdRemove(input);
    await input.source.signOut();
    await firstRemove.started;
    await input.source.signIn(sameLogin);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );

    const secondRemove = holdRemove(input);
    await input.source.signOut();
    await secondRemove.started;
    const permission = holdPermission(input);
    await input.source.signIn(sameLogin);
    await permission.started;
    expect(input.registers).toHaveLength(1);

    secondRemove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() =>
      expect(
        input.networkLog.filter(
          (entry) => entry === "remove:end:opaque-bearer:provider-token:ok",
        ),
      ).toHaveLength(1),
    );
    expect(input.registers).toHaveLength(1);

    firstRemove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toEqual({
      bearer: "opaque-bearer",
      body: {
        token: "provider-token",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });

    permission.release();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(3),
    );
    expect(input.registers).toHaveLength(2);
  });

  it("uses the newest preference after a released register waits behind sign-out cleanup", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    vi.useFakeTimers();
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    await input.push.setMutedSeverities("user-b", ["done"]);
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(input.registers).toHaveLength(1);

    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(input.registers).toHaveLength(2);
    expect(input.registers[1]).toEqual({
      bearer: "opaque-bearer-b",
      body: {
        token: "provider-token-two",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: ["done"],
      },
    });
  });

  it("waits for every overlapping legacy-dev sign-out remove before registering", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));

    const firstRemove = holdRemove(input);
    await input.source.signOut();
    await firstRemove.started;
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    const secondRemove = holdRemove(input);
    await input.source.signOut();
    await secondRemove.started;
    await input.source.signIn(credentials("opaque-bearer-c", "user-c"));
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);

    firstRemove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() =>
      expect(input.networkLog).toContain(
        "remove:end:opaque-bearer-a:provider-token-one:ok",
      ),
    );
    expect(input.networkLog).not.toContain(
      "remove:end:opaque-bearer-b:provider-token-one:ok",
    );

    secondRemove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toEqual({
      bearer: "opaque-bearer-c",
      body: {
        token: "provider-token-two",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
    expect(input.networkLog.slice(-6)).toEqual([
      "remove:start:opaque-bearer-a:provider-token-one",
      "remove:start:opaque-bearer-b:provider-token-one",
      "remove:end:opaque-bearer-a:provider-token-one:ok",
      "remove:end:opaque-bearer-b:provider-token-one:ok",
      "register:start:opaque-bearer-c:provider-token-two",
      "register:end:opaque-bearer-c:provider-token-two:ok",
    ]);
    expect(binding.nativeRegisters).toEqual([]);
  });

  it("sends only account B's tuple when account A's register is parked on credential settlement", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const settlement = holdTransition(binding);

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await settlement.started;
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toEqual(["provider-token"]),
    );
    expect(binding.nativeRegisters).toEqual([]);

    settlement.release();
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toEqual([
      {
        incarnation: 8,
        generation: 1,
        bearer: bearer("family-b"),
        probe: true,
      },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("uses a same-family refresh that arrives while the same-address handoff keeps failing", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.rejectedProviderTokens.add("provider-token");
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toEqual([
        "provider-token",
        "provider-token",
      ]),
    );
    expect(binding.nativeRegisters).toEqual([]);

    binding.rejectedProviderTokens.delete("provider-token");
    const refreshedBearer = bearer("family-a").replace(
      "signature",
      "signature-refreshed-after-failed-handoff",
    );
    input.source.current = credentials(refreshedBearer, "user-a");
    input.source.notifyCurrent();
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: refreshedBearer, probe: true },
    ]);
    expect(binding.providerTokens).toEqual([
      "provider-token",
      "provider-token",
      "provider-token",
    ]);
    expect(input.registers).toEqual([]);
  });

  it("sends the returning login behind an earlier cleanup waiter while a later permission check is held", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(credentials("opaque-bearer-b", "user-b"));
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    const permission = holdPermission(input);
    input.source.notifyCurrent();
    await permission.started;
    expect(input.registers).toHaveLength(1);

    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));
    expect(input.registers[1]).toEqual({
      bearer: "opaque-bearer-b",
      body: {
        token: "provider-token",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });

    permission.release();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(3),
    );
    expect(input.registers).toHaveLength(2);
  });

  it("starts the expired-bearer grace when a live return bearer expires while the sign-out remove is held", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const input = setup({
      current: credentials("opaque-bearer-a", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    const returning = bearerExpiringAt(Math.floor(Date.now() / 1000) + 60);
    await input.source.signIn(credentials(returning, "user-b"));
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(61_000);
    expect(input.registers).toHaveLength(1);
    remove.resolve(OK_WITH_ANSWER);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(input.registers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1]).toEqual({
      bearer: returning,
      body: {
        token: "provider-token-two",
        platform: "ios",
        environment: "sandbox",
        mutedSeverities: [],
      },
    });
  });

  it("retries a failed credential transition on resume before its 30 s backoff and without a provider callback", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const resume = new FakeSystemResume();
    input.push.start(input.source, resume);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.transitions).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.transitions).toHaveLength(1);

    resume.emit();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));

    expect(binding.transitions.map(({ commitSeq }) => commitSeq)).toEqual([
      1, 1,
    ]);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));
    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("retries a failed credential transition after its 30 s backoff without resume or a provider callback", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.transitions).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.transitions).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(1));

    expect(binding.transitions.map(({ commitSeq }) => commitSeq)).toEqual([
      1, 1,
    ]);
    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
  });

  it("does not send a scheduled preference registration whose held permission check outlives sign-out", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    await input.push.setMutedSeverities("user-a", ["done"]);
    const permission = holdPermission(input);
    await vi.advanceTimersByTimeAsync(1_000);
    await permission.started;

    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    permission.release();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
    ]);
    expect(input.registers).toEqual([]);
    expect(input.removes).toEqual([]);
  });

  it("registers the same returning login after a failed cleanup-ordered register with the same account and address", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const sameLogin = credentials("opaque-bearer-a", "user-a");
    const input = setup({
      current: sameLogin,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    input.registerResults.push({ kind: "network-error" });
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(sameLogin);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    expect(input.registers).toHaveLength(1);

    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1].bearer).toBe("opaque-bearer-a");
    expect(input.registers[1].body.token).toBe("provider-token-one");
    expect(input.networkLog.slice(-3)).toEqual([
      "remove:end:opaque-bearer-a:provider-token-one:ok",
      "register:start:opaque-bearer-a:provider-token-one",
      "register:end:opaque-bearer-a:provider-token-one:network-error",
    ]);
  });

  it("registers a rotated provider address for the identical returning login only after the held cleanup", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const sameLogin = credentials("opaque-bearer-a", "user-a");
    const input = setup({
      current: sameLogin,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
    input.plugin.emitRegistration("provider-token-one");
    await vi.waitFor(() => expect(input.registers).toHaveLength(1));
    const remove = holdRemove(input);

    await input.source.signOut();
    await remove.started;
    await input.source.signIn(sameLogin);
    input.plugin.emitRegistration("provider-token-two");
    expect(input.registers).toHaveLength(1);

    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.registers).toHaveLength(2));

    expect(input.registers[1].bearer).toBe("opaque-bearer-a");
    expect(input.registers[1].body.token).toBe("provider-token-two");
    expect(input.networkLog.slice(-3)).toEqual([
      "remove:end:opaque-bearer-a:provider-token-one:ok",
      "register:start:opaque-bearer-a:provider-token-two",
      "register:end:opaque-bearer-a:provider-token-two:ok",
    ]);
  });

  it("holds the family-less cleanup remove until the native close transition completes", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials("opaque-bearer", "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions).toEqual(["provider-token"]),
    );

    const close = holdTransition(binding);
    await input.source.signOut();
    await close.started;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(input.removes).toEqual([]);

    close.release();
    await vi.waitFor(() => expect(input.removes).toHaveLength(1));

    expect(input.removes[0]).toEqual({
      bearer: "opaque-bearer",
      token: "provider-token",
      binding: null,
    });
    expect(input.registers).toEqual([]);
  });

  it("keeps a local preference choice when native boot failed", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.rejectBoot = true;
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    input.push.start(input.source, NO_RESUME);
    await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));

    await input.push.setMutedSeverities("user-a", ["done"]);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBe(JSON.stringify(["done"]));
    expect(binding.editAttempts).toEqual([]);
    expect(binding.nativeRegisters).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("keeps the prior nonempty preference when the native store refuses an edit", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    await vi.waitFor(() => expect(binding.imports).toHaveLength(1));
    binding.rejectNextEdit = true;

    await expect(
      input.push.setMutedSeverities("user-a", ["done"]),
    ).rejects.toThrow("This phone couldn't save the setting. Try again.");

    expect(binding.editAttempts).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(binding.edits).toEqual([]);
    expect(binding.muted.set).toEqual(["info"]);
    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["info"]),
    );
  });

  it("cancels a pending provider handoff retry when sign-out arrives before it fires", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token-one");
    binding.rejectedProviderTokens.add("provider-token-two");
    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokens).toEqual([
        "provider-token-one",
        "provider-token-two",
        "provider-token-two",
      ]),
    );
    binding.rejectedProviderTokens.delete("provider-token-two");

    await input.source.signOut();
    await vi.waitFor(() => expect(binding.transitions).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(binding.providerTokens).toHaveLength(3);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.registers).toEqual([]);
    expect(input.removes).toEqual([]);
  });

  it("replaces the cached preference with the set native returned for the register", async () => {
    const cacheKey = "traycer.push.mutedSeverities:user-a";
    window.localStorage.setItem(cacheKey, JSON.stringify(["info"]));
    const binding = new FakeBinding([]);
    binding.muted.set = ["done"];
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: ["info", "done"],
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    await vi.waitFor(() =>
      expect(window.localStorage.getItem(cacheKey)).toBe(
        JSON.stringify(["done"]),
      ),
    );

    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(window.localStorage.getItem(cacheKey)).toBe(
      JSON.stringify(["done", "info"]),
    );
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.registers).toEqual([]);
  });

  it("retries a mismatched native token summary after the 30 s handoff retry", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "obsolete-provider-token",
        mutedSeverities: [],
      }),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisterCompletions).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(
      binding.nativeRegisterCompletions.map(({ request }) => request?.token),
    ).toEqual(["obsolete-provider-token", "provider-token"]);
    expect(input.registers).toEqual([]);
  });

  it("spends eight native register retries on the 30 s doubling schedule, then reports once and stops", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    for (let attempt = 0; attempt < 9; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(captureFailure).not.toHaveBeenCalled();

    await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);

    expect(binding.nativeRegisters).toHaveLength(9);
    expect(input.push.registrationState()).toBe("failed");
    expect(await failures()).toEqual(["rejected"]);
    expect(input.registers).toEqual([]);
  });

  it.each([["network-error", { kind: "network-error" }]] satisfies Array<
    [string, PushTokenFetchResult]
  >)(
    "reports a spent budget of %s answers once, as that kind",
    async (kind, result) => {
      vi.useFakeTimers();
      const failures = recordPushFailures();
      const binding = new FakeBinding([]);
      for (let attempt = 0; attempt < 9; attempt += 1) {
        binding.nativeRegisterQueue.push(
          nativeRegisterResult({
            token: "provider-token",
            mutedSeverities: [],
            result,
            confirmed: false,
          }),
        );
      }
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      input.plugin.emitRegistration("provider-token");
      await vi.advanceTimersByTimeAsync(0);
      expect(captureFailure).not.toHaveBeenCalled();

      await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);

      expect(binding.nativeRegisters).toHaveLength(9);
      expect(await failures()).toEqual([kind]);
    },
  );

  it.each([
    ["unauthorized", { kind: "unauthorized" }, "unauthorized"],
    [
      "a closed outcome",
      { kind: "ok", answer: { ...APPLIED, outcome: "closed" } },
      "rejected",
    ],
    [
      "a forbidden outcome",
      { kind: "ok", answer: { ...APPLIED, outcome: "forbidden" } },
      "rejected",
    ],
  ] satisfies Array<[string, PushTokenFetchResult, string]>)(
    "reports a first %s answer once and does not retry it",
    async (_label, result, kind) => {
      vi.useFakeTimers();
      const failures = recordPushFailures();
      const binding = new FakeBinding([]);
      binding.nativeRegisterQueue.push(
        nativeRegisterResult({
          token: "provider-token",
          mutedSeverities: [],
          result,
          confirmed: false,
        }),
      );
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      input.plugin.emitRegistration("provider-token");
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

      expect(binding.nativeRegisters).toHaveLength(1);
      expect(input.push.registrationState()).toBe("failed");
      expect(await failures()).toEqual([kind]);
      expect(input.registers).toEqual([]);
    },
  );

  it("spends the same bounded budget without a report when native stamps nothing for the address", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    for (let attempt = 0; attempt < 9; attempt += 1) {
      binding.nativeRegisterQueue.push(NULL_NATIVE_REQUEST);
    }
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);

    await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);

    expect(binding.nativeRegisters).toHaveLength(9);
    expect(input.push.registrationState()).toBe("pending");
    expect(captureFailure).not.toHaveBeenCalled();
    expect(input.registers).toEqual([]);
  });

  it.each([
    ["a fresh provider address", "provider-token-two", false],
    ["the existing Settings retry", "provider-token", true],
  ] as const)(
    "reports an exhausted provider handoff once and recovers through %s",
    async (_scenario, token, settingsRetry) => {
      vi.useFakeTimers();
      const failures = recordPushFailures();
      const binding = new FakeBinding([]);
      binding.rejectedProviderTokens.add("provider-token");
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      input.plugin.emitRegistration("provider-token");
      await vi.advanceTimersByTimeAsync(0);
      expect(binding.providerTokens).toHaveLength(2);
      expect(input.push.registrationState()).toBe("pending");
      expect(await failures()).toEqual([]);

      await expectBoundedBackoff(() => binding.providerTokens.length, 1);
      expect(binding.nativeRegisters).toEqual([]);
      expect(input.push.registrationState()).toBe("failed");
      expect(await failures()).toEqual(["registration-error"]);

      binding.rejectedProviderTokens.clear();
      if (settingsRetry) {
        const requestsBefore = input.plugin.registerCalls;
        await input.push.retryRegistration();
        expect(input.plugin.registerCalls).toBe(requestsBefore + 1);
      }
      input.plugin.emitRegistration(token);
      await vi.advanceTimersByTimeAsync(0);
      expect(input.push.registrationState()).toBe("registered");
      expect(
        binding.nativeRegisters.map(({ generation }) => generation),
      ).toEqual([1]);
      expect(await failures()).toEqual(["registration-error"]);
      expect(input.registers).toEqual([]);
    },
  );

  it("lets a strict Settings edit supersede a rejected final provider handoff without a stale report", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const finalHandoff = await holdFinalProviderHandoff(
      input,
      "provider-token",
    );
    await input.push.setMutedSeverities("user-a", ["done"]);
    finalHandoff.reject(new Error("final provider handoff failed"));
    await vi.advanceTimersByTimeAsync(0);

    expect(await failures()).toEqual([]);
    expect(input.push.registrationState()).toBe("pending");
    await vi.advanceTimersByTimeAsync(999);
    expect(binding.nativeRegisters).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(input.push.registrationState()).toBe("registered");

    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1],
    );
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(await failures()).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it.each([
    ["confirmation", "registered", []],
    ["HTTP 400", "failed", ["rejected"]],
    ["handoff rejection", "failed", ["registration-error"]],
  ] as const)(
    "lets a strict edit awaiting permission decide the result after the last provider retry (%s)",
    async (outcome, state, reports) => {
      vi.useFakeTimers();
      const failures = recordPushFailures();
      const binding = new FakeBinding([]);
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      const finalHandoff = await holdFinalProviderHandoff(
        input,
        "provider-token",
      );

      // The edit still owes a send even though its key matches again.
      await input.push.setMutedSeverities("user-a", ["done"]);
      await input.push.setMutedSeverities("user-a", []);
      const permission = holdPermission(input);
      await vi.advanceTimersByTimeAsync(1_000);
      await permission.started;
      finalHandoff.reject(new Error("final provider handoff failed"));
      await vi.advanceTimersByTimeAsync(0);
      expect(input.push.registrationState()).toBe("pending");
      expect(await failures()).toEqual([]);
      expect(binding.nativeRegisters).toEqual([]);

      if (outcome === "handoff rejection") {
        binding.rejectedProviderTokens.add("provider-token");
      } else if (outcome === "HTTP 400") {
        binding.nativeRegisterQueue.push(
          nativeRegisterResult({
            token: "provider-token",
            mutedSeverities: [],
            result: { kind: "rejected" },
            confirmed: false,
          }),
        );
      }

      const decided = deferred<void>();
      const listener = input.push.onRegistrationChange(() => {
        if (input.push.registrationState() !== "pending")
          decided.resolve(undefined);
      });
      permission.release();
      await decided.promise;
      listener.dispose();
      expect(input.push.registrationState()).toBe(state);
      expect(await failures()).toEqual(reports);
      expect(binding.edits).toEqual([
        { incarnation: 7, userId: "user-a", set: ["done"] },
        { incarnation: 7, userId: "user-a", set: [] },
      ]);

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
      expect(binding.providerTokens).toHaveLength(11);
      expect(binding.nativeRegisters).toHaveLength(
        outcome === "handoff rejection" ? 0 : 1,
      );
      expect(await failures()).toEqual(reports);
      expect(input.registers).toEqual([]);
    },
  );

  it("keeps a rejected final provider handoff silent when sign-out supersedes it", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token-one");
    const finalHandoff = await holdFinalProviderHandoff(
      input,
      "provider-token-two",
    );
    await input.source.signOut();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.transitions).toHaveLength(2);
    finalHandoff.reject(new Error("stale final provider handoff failed"));
    await vi.advanceTimersByTimeAsync(0);

    expect(
      binding.providerTokens.filter((token) => token === "provider-token-two"),
    ).toHaveLength(10);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(await failures()).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it.each([
    [
      "a different provider address",
      "provider-token-two",
      async (input: Setup) => {
        input.plugin.emitRegistration("provider-token-two");
      },
    ],
    [
      "a Settings retry that asks the provider again",
      "provider-token",
      async (input: Setup) => {
        await input.push.retryRegistration();
        input.plugin.emitRegistration("provider-token");
      },
    ],
  ])(
    "starts a new native retry episode, reported again, for %s after the old one is spent",
    async (_label, token, trigger) => {
      vi.useFakeTimers();
      const failures = recordPushFailures();
      const binding = new FakeBinding([]);
      for (let attempt = 0; attempt < 9; attempt += 1) {
        binding.nativeRegisterQueue.push(
          unconfirmedNativeRegister("provider-token"),
        );
      }
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      input.plugin.emitRegistration("provider-token");
      await vi.advanceTimersByTimeAsync(0);
      await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);
      expect(binding.nativeRegisters).toHaveLength(9);
      for (let attempt = 0; attempt < 9; attempt += 1) {
        binding.nativeRegisterQueue.push(unconfirmedNativeRegister(token));
      }

      await trigger(input);
      await vi.advanceTimersByTimeAsync(0);
      expect(binding.nativeRegisters).toHaveLength(10);
      await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);

      expect(binding.nativeRegisters).toHaveLength(18);
      expect(await failures()).toEqual(["rejected", "rejected"]);
      expect(input.registers).toEqual([]);
    },
  );

  it.each([
    [
      "an unchanged provider callback",
      async (input: Setup) => {
        input.plugin.emitRegistration("provider-token");
      },
    ],
    [
      "an unchanged credential notification",
      async (input: Setup) => {
        input.source.notifyCurrent();
      },
    ],
    [
      "a refreshed same-family bearer",
      async (input: Setup) => {
        input.source.current = credentials(
          bearer("family-a").replace("signature", "signature-refreshed"),
          "user-a",
        );
        input.source.notifyCurrent();
      },
    ],
    [
      "a preference edit",
      async (input: Setup) => {
        await input.push.setMutedSeverities("user-a", ["done"]);
      },
    ],
  ])(
    "sends once for %s after the native retry budget is spent but renews no retries or report",
    async (_label, trigger) => {
      vi.useFakeTimers();
      const failures = recordPushFailures();
      const binding = new FakeBinding([]);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        binding.nativeRegisterQueue.push(
          unconfirmedNativeRegister("provider-token"),
        );
      }
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      input.plugin.emitRegistration("provider-token");
      await vi.advanceTimersByTimeAsync(0);
      await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);
      expect(binding.nativeRegisters).toHaveLength(9);

      await trigger(input);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(binding.nativeRegisters).toHaveLength(10);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

      expect(binding.nativeRegisters).toHaveLength(10);
      expect(await failures()).toEqual(["rejected"]);
      expect(input.registers).toEqual([]);
    },
  );

  it("restores the full native retry budget after a confirmed write", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(4);
    expect(input.push.registrationState()).toBe("registered");
    for (let attempt = 0; attempt < 9; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }

    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(5);
    await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);

    expect(binding.nativeRegisters).toHaveLength(13);
    expect(input.registers).toEqual([]);
  });

  it("gives a new incarnation its own native retry budget", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    for (let attempt = 0; attempt < 9; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);
    for (let attempt = 0; attempt < 9; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }

    await input.source.signIn(credentials(bearer("family-b"), "user-b"));
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(10);
    expect(binding.nativeRegisters[9]).toEqual({
      incarnation: 8,
      generation: 1,
      bearer: bearer("family-b"),
      probe: true,
    });
    await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);

    expect(binding.nativeRegisters).toHaveLength(18);
    expect(input.registers).toEqual([]);
  });

  it("keeps only native numbers in the retry counter and clears it on sign-out", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);

    const counter: unknown = Reflect.get(input.push, "nativeRetry");
    expect(counter).toEqual({
      incarnation: 7,
      generation: 1,
      attempts: 1,
      terminal: false,
      reported: false,
    });
    expect(JSON.stringify(counter)).not.toContain(bearer("family-a"));
    expect(JSON.stringify(counter)).not.toContain("provider-token");

    await input.source.signOut();
    expect(Reflect.get(input.push, "nativeRetry")).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(binding.nativeRegisters).toHaveLength(1);
  });

  it("keeps native registrationRequired wakes during unconfirmed retries inside the bounded budget", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.wakeDuringRegister = true;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    for (let flush = 0; flush < 60; flush += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(binding.nativeRegisters.length).toBeLessThanOrEqual(9);

    binding.wakeDuringRegister = false;
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    const settled = binding.nativeRegisters.length;
    expect(settled).toBeLessThanOrEqual(9);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(settled);
    expect(input.registers).toEqual([]);
  });

  it("sends nothing after a final answer when native wakes while that register is in flight, until the credential changes", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "unauthorized" },
        confirmed: false,
      }),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const register = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await register.started;
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);

    register.release();
    await vi.waitFor(() =>
      expect(retryEpisode(input)).toMatchObject({ terminal: true }),
    );
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    expect(binding.nativeRegisters).toHaveLength(1);

    const refreshedBearer = bearer("family-a").replace(
      "signature",
      "signature-refreshed-after-final",
    );
    input.source.current = credentials(refreshedBearer, "user-a");
    input.source.notifyCurrent();
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );

    expect(binding.nativeRegisters[1].bearer).toBe(refreshedBearer);
    expect(input.registers).toEqual([]);
  });

  it("sends nothing after a final answer when an idle wake's permission check is still held as another register settles", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
      nativeRegisterResult({
        token: "provider-token-two",
        mutedSeverities: [],
        result: { kind: "unauthorized" },
        confirmed: false,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    const permission = holdPermission(input);
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);
    await permission.started;
    const register = holdRegister(binding);
    input.plugin.emitRegistration("provider-token-two");
    await register.started;

    register.release();
    await vi.waitFor(() =>
      expect(retryEpisode(input)).toMatchObject({ terminal: true }),
    );
    permission.release();
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.registers).toEqual([]);
  });

  it("sends no tenth register when native wakes while the ninth, spent answer is in flight", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    for (let attempt = 0; attempt < 7; attempt += 1) {
      await vi.advanceTimersByTimeAsync(30_000 * 2 ** attempt);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(binding.nativeRegisters).toHaveLength(8);
    const ninth = holdRegister(binding);
    await vi.advanceTimersByTimeAsync(30_000 * 2 ** 7);
    await ninth.started;
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);

    ninth.release();
    await vi.waitFor(() =>
      expect(retryEpisode(input)).toMatchObject({
        attempts: 8,
        reported: true,
      }),
    );
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(9);
    expect(input.registers).toEqual([]);
  });

  it("charges a non-final answer once when native wakes while its register is in flight", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const register = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await register.started;
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);

    register.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(retryEpisode(input)).toMatchObject({
      attempts: 1,
      terminal: false,
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("charges the first two native retries at 30 s then 60 s when a wake is in flight with each unconfirmed answer", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const first = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await first.started;
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);
    first.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(retryEpisode(input)).toMatchObject({ attempts: 1 });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.nativeRegisters).toHaveLength(1);

    const second = holdRegister(binding);
    await vi.advanceTimersByTimeAsync(1);
    await second.started;
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);
    second.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(retryEpisode(input)).toMatchObject({ attempts: 2 });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(3);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("absorbs an idle native wake into a pending preference send when no retry episode exists", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    await input.push.setMutedSeverities("user-a", ["done"]);

    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("sends a credential change immediately and backs off a non-final answer when a wake arrives during its permission check", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startRegistered(input, "provider-token");
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const permission = holdPermission(input);
    const refreshedBearer = bearer("family-a").replace(
      "signature",
      "signature-refreshed-during-wake",
    );
    input.source.current = credentials(refreshedBearer, "user-a");
    input.source.notifyCurrent();
    await permission.started;
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);

    const credentialSend = holdRegister(binding);
    permission.release();
    await credentialSend.started;
    expect(binding.nativeRegisters).toHaveLength(2);
    expect(binding.nativeRegisters[1].bearer).toBe(refreshedBearer);
    credentialSend.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(retryEpisode(input)).toMatchObject({ attempts: 1 });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(3);
    expect(input.registers).toEqual([]);
  });

  it.each([
    ["a final answer", true],
    ["a non-final answer", false],
  ])(
    "decides a native wake held by the expired-bearer grace by the next recorded answer: %s",
    async (_label, final) => {
      vi.useFakeTimers();
      const binding = new FakeBinding([]);
      const answerOfRefreshedBearer = final
        ? nativeRegisterResult({
            token: "provider-token",
            mutedSeverities: [],
            result: { kind: "unauthorized" },
            confirmed: false,
          })
        : unconfirmedNativeRegister("provider-token");
      binding.nativeRegisterQueue.push(
        nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
        answerOfRefreshedBearer,
        nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
      );
      const expiring = familyBearerExpiringAt(
        "family-a",
        Math.floor(Date.now() / 1000) + 60,
      );
      const input = setup({
        current: credentials(expiring, "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startRegistered(input, "provider-token");
      await vi.advanceTimersByTimeAsync(61_000);

      binding.emitRegistrationRequired();
      await vi.advanceTimersByTimeAsync(0);
      expect(binding.nativeRegisters).toHaveLength(1);
      const refreshedBearer = bearer("family-a").replace(
        "signature",
        "signature-fresh-after-expiry",
      );
      input.source.current = credentials(refreshedBearer, "user-a");
      const refreshedSend = holdRegister(binding);
      input.source.notifyCurrent();
      await refreshedSend.started;
      expect(binding.nativeRegisters).toHaveLength(2);
      expect(binding.nativeRegisters[1].bearer).toBe(refreshedBearer);
      refreshedSend.release();
      await vi.advanceTimersByTimeAsync(0);

      if (final) {
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
        expect(binding.nativeRegisters).toHaveLength(2);
      } else {
        await vi.advanceTimersByTimeAsync(29_999);
        expect(binding.nativeRegisters).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        await vi.advanceTimersByTimeAsync(0);
        expect(binding.nativeRegisters).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
        expect(binding.nativeRegisters).toHaveLength(3);
      }
      expect(input.registers).toEqual([]);
    },
  );

  it.each([
    ["a final answer", true],
    ["a non-final answer", false],
  ])(
    "decides the follow-up of a wake held during a confirmed register by the next recorded answer: %s",
    async (_label, final) => {
      vi.useFakeTimers();
      const binding = new FakeBinding([]);
      binding.nativeRegisterQueue.push(
        nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
        final
          ? nativeRegisterResult({
              token: "provider-token-two",
              mutedSeverities: [],
              result: { kind: "unauthorized" },
              confirmed: false,
            })
          : unconfirmedNativeRegister("provider-token-two"),
        nativeRegisterResult({
          token: "provider-token-two",
          mutedSeverities: [],
        }),
      );
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      const first = holdRegister(binding);
      input.plugin.emitRegistration("provider-token");
      await first.started;
      binding.emitRegistrationRequired();
      await vi.advanceTimersByTimeAsync(0);
      first.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(binding.nativeRegisters).toHaveLength(1);

      const rotated = holdRegister(binding);
      input.plugin.emitRegistration("provider-token-two");
      await rotated.started;
      expect(binding.nativeRegisters).toHaveLength(2);
      rotated.release();
      await vi.advanceTimersByTimeAsync(0);

      if (final) {
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
        expect(binding.nativeRegisters).toHaveLength(2);
      } else {
        await vi.advanceTimersByTimeAsync(29_999);
        expect(binding.nativeRegisters).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        await vi.advanceTimersByTimeAsync(0);
        expect(binding.nativeRegisters).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
        expect(binding.nativeRegisters).toHaveLength(3);
      }
      expect(input.registers).toEqual([]);
    },
  );

  it("still sends a preference edit merged with a held native wake after a direct register is answered unauthorized", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
      nativeRegisterResult({
        token: "provider-token-two",
        mutedSeverities: ["done"],
        result: { kind: "unauthorized" },
        confirmed: false,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const first = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await first.started;
    binding.emitRegistrationRequired();
    await input.push.setMutedSeverities("user-a", ["done"]);
    first.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);

    const rotated = holdRegister(binding);
    input.plugin.emitRegistration("provider-token-two");
    await rotated.started;
    expect(binding.nativeRegisters).toHaveLength(2);
    rotated.release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(998);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.nativeRegisters).toHaveLength(3);
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    expect(binding.nativeRegisters).toHaveLength(3);
    expect(input.registers).toEqual([]);
  });

  it("cancels the pending automatic retry when a repeated same-token registration is refused", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "unauthorized" },
        confirmed: false,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(retryEpisode(input)).toMatchObject({ attempts: 1, terminal: false });

    const repeated = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await repeated.started;
    expect(binding.nativeRegisters).toHaveLength(2);
    repeated.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(retryEpisode(input)).toMatchObject({ terminal: true });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.registers).toEqual([]);
  });

  it("keeps an independent preference edit after that refusal cancels the automatic retry", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "unauthorized" },
        confirmed: false,
      }),
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: ["done"],
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(retryEpisode(input)).toMatchObject({ attempts: 1, terminal: false });

    const repeated = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await repeated.started;
    await input.push.setMutedSeverities("user-a", ["done"]);
    repeated.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(999);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(3));
    expect(binding.nativeRegisterCompletions[2].request).toEqual({
      token: "provider-token",
      mutedSeverities: ["done"],
    });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(binding.nativeRegisters).toHaveLength(3);
    expect(binding.edits).toEqual([
      { incarnation: 7, userId: "user-a", set: ["done"] },
    ]);
    expect(input.registers).toEqual([]);
  });

  it.each([
    [
      "confirmed B",
      "provider-token-two",
      nativeRegisterResult({
        token: "provider-token-two",
        mutedSeverities: [],
      }),
      "registered",
      [1, 2],
      [],
    ],
    [
      "B's HTTP 400 rejection",
      "provider-token-two",
      nativeRegisterResult({
        token: "provider-token-two",
        mutedSeverities: [],
        result: { kind: "rejected" },
        confirmed: false,
      }),
      "failed",
      [1, 2],
      ["rejected"],
    ],
    [
      "C's direct HTTP 400 rejection",
      "provider-token-three",
      nativeRegisterResult({
        token: "provider-token-three",
        mutedSeverities: [],
        result: { kind: "rejected" },
        confirmed: false,
      }),
      "failed",
      [1, 3],
      ["rejected"],
    ],
  ] as const)(
    "does not duplicate a held B wake after %s",
    async (
      _scenario,
      directToken,
      directResult,
      finalState,
      expectedGenerations,
      expectedFailures,
    ) => {
      vi.useFakeTimers();
      const failures = recordPushFailures();
      const binding = new FakeBinding([]);
      binding.nativeRegisterQueue.push(
        nativeRegisterResult({
          token: "provider-token-one",
          mutedSeverities: [],
        }),
        directResult,
      );
      const input = setup({
        current: credentials(bearer("family-a"), "user-a"),
        binding,
        registerResult: OK_WITH_ANSWER,
        removeResult: OK_WITH_ANSWER,
      });
      await startAndWait(input);
      const first = holdRegister(binding);
      input.plugin.emitRegistration("provider-token-one");
      await first.started;
      input.plugin.emitRegistration("provider-token-two");
      await vi.waitFor(() =>
        expect(
          binding.providerTokenCompletions[0] === "provider-token-one" &&
            binding.providerTokenCompletions[1] === "provider-token-two",
        ).toBe(true),
      );
      first.release();
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() =>
        expect(binding.nativeRegisterCompletions).toHaveLength(1),
      );

      const permissionBaseline = input.plugin.permissionChecksCompleted;
      const permission = holdPermission(input);
      await vi.advanceTimersByTimeAsync(999);
      expect(binding.nativeRegisters).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      await permission.started;
      expect(binding.nativeRegisters).toHaveLength(1);

      input.plugin.emitRegistration(directToken);
      await vi.waitFor(() =>
        expect(binding.providerTokenCompletions.length).toBe(3),
      );
      expect(binding.providerTokenCompletions[2] === directToken).toBe(true);
      await vi.waitFor(() => expect(binding.nativeRegisters).toHaveLength(2));
      await vi.waitFor(() =>
        expect(input.push.registrationState()).toBe(finalState),
      );
      expect(await failures()).toEqual(expectedFailures);

      permission.release();
      await vi.waitFor(() =>
        expect(input.plugin.permissionChecksCompleted).toBe(
          permissionBaseline + 1,
        ),
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(0);

      expect(
        binding.nativeRegisters.map(({ incarnation, generation }) => ({
          incarnation,
          generation,
        })),
      ).toEqual(
        expectedGenerations.map((generation) => ({
          incarnation: 7,
          generation,
        })),
      );
      expect(
        binding.nativeRegisters.every(
          (register) => register.bearer === bearer("family-a"),
        ),
      ).toBe(true);
      expect(input.registers).toEqual([]);
      expect(await failures()).toEqual(expectedFailures);
    },
  );

  it("coalesces a repeated A#1 handoff with its terminal HTTP 400", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "rejected" },
        confirmed: false,
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const first = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await first.started;
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions.length).toBe(2),
    );
    expect(
      binding.providerTokenCompletions.every(
        (token) => token === "provider-token",
      ),
    ).toBe(true);
    expect(binding.nativeRegisters).toHaveLength(1);

    first.release();
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("failed"),
    );
    expect(await failures()).toEqual(["rejected"]);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1],
    );
    expect(await failures()).toEqual(["rejected"]);
    expect(input.registers).toEqual([]);
  });

  it("keeps A#3 after a superseded A#1 HTTP 400 answer", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "rejected" },
        confirmed: false,
      }),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const first = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await first.started;

    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions.length).toBe(2),
    );
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions.length).toBe(3),
    );
    expect(
      binding.providerTokenCompletions[0] === "provider-token" &&
        binding.providerTokenCompletions[1] === "provider-token-two" &&
        binding.providerTokenCompletions[2] === "provider-token",
    ).toBe(true);
    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1],
    );

    first.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await failures()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() =>
      expect(binding.nativeRegisterCompletions).toHaveLength(2),
    );
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1, 3],
    );
    expect(binding.nativeRegisterCompletions[1].confirmed).toBe(true);
    expect(await failures()).toEqual([]);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1, 3],
    );
    expect(await failures()).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("lets B recover while an obsolete duplicate A provider handoff is held", async () => {
    vi.useFakeTimers();
    const failures = recordPushFailures();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "rejected" },
        confirmed: false,
      }),
      nativeRegisterResult({
        token: "provider-token-two",
        mutedSeverities: [],
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const first = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await first.started;

    const obsoleteA = deferred<{ readonly generation: number }>();
    binding.providerTokenGates.set("provider-token", obsoleteA.promise);
    input.plugin.emitRegistration("provider-token");
    await vi.waitFor(() => expect(binding.providerTokens.length).toBe(2));

    first.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisterCompletions).toHaveLength(1);
    expect(await failures()).toEqual([]);

    input.plugin.emitRegistration("provider-token-two");
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions.length).toBe(2),
    );
    expect(binding.providerTokenCompletions[1] === "provider-token-two").toBe(
      true,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() =>
      expect(input.push.registrationState()).toBe("registered"),
    );
    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1, 2],
    );

    obsoleteA.resolve({ generation: 1 });
    await vi.waitFor(() =>
      expect(binding.providerTokenCompletions.length).toBe(3),
    );
    expect(binding.providerTokenCompletions[2] === "provider-token").toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters.map(({ generation }) => generation)).toEqual(
      [1, 2],
    );
    expect(input.push.registrationState()).toBe("registered");
    expect(await failures()).toEqual([]);
    expect(input.registers).toEqual([]);
  });

  it("sends the follow-up of a wake held during a confirmed register exactly one second after it settles", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const first = holdRegister(binding);
    input.plugin.emitRegistration("provider-token");
    await first.started;
    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);
    first.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("still sends a preference edit one second after it is made while a native retry backoff is pending", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: ["done"],
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);

    await input.push.setMutedSeverities("user-a", ["done"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("does not cut a pending native retry backoff when native asks for a registration", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);

    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.nativeRegisters).toHaveLength(2);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("does not send a native wake after a terminal answer until the credential changes", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: [],
        result: { kind: "unauthorized" },
        confirmed: false,
      }),
      nativeRegisterResult({ token: "provider-token", mutedSeverities: [] }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    expect(input.push.registrationState()).toBe("failed");

    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    expect(binding.nativeRegisters).toHaveLength(1);

    const refreshedBearer = bearer("family-a").replace(
      "signature",
      "signature-refreshed-after-terminal",
    );
    input.source.current = credentials(refreshedBearer, "user-a");
    input.source.notifyCurrent();
    await vi.advanceTimersByTimeAsync(0);

    expect(binding.nativeRegisters).toEqual([
      { incarnation: 7, generation: 1, bearer: bearer("family-a") },
      { incarnation: 7, generation: 1, bearer: refreshedBearer, probe: true },
    ]);
    expect(input.push.registrationState()).toBe("registered");
  });

  it("does not send a native wake once the native retry budget is spent", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      binding.nativeRegisterQueue.push(
        unconfirmedNativeRegister("provider-token"),
      );
    }
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    input.plugin.emitRegistration("provider-token");
    await vi.advanceTimersByTimeAsync(0);
    await expectBoundedBackoff(() => binding.nativeRegisters.length, 1);
    expect(binding.nativeRegisters).toHaveLength(9);

    binding.emitRegistrationRequired();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(binding.nativeRegisters).toHaveLength(9);
    expect(input.registers).toEqual([]);
  });

  it("does not postpone a pending preference send when the native register in flight goes unconfirmed", async () => {
    vi.useFakeTimers();
    const binding = new FakeBinding([]);
    binding.nativeRegisterQueue.push(
      unconfirmedNativeRegister("provider-token"),
      unconfirmedNativeRegister("provider-token"),
      nativeRegisterResult({
        token: "provider-token",
        mutedSeverities: ["done"],
      }),
    );
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    const registerGate = deferred<void>();
    const registerStarted = deferred<void>();
    binding.registerGate = registerGate.promise;
    binding.registerStarted = () => registerStarted.resolve(undefined);
    input.plugin.emitRegistration("provider-token");
    await registerStarted.promise;
    await input.push.setMutedSeverities("user-a", ["done"]);

    binding.registerGate = null;
    registerGate.resolve(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(binding.nativeRegisters).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(binding.nativeRegisters).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(binding.nativeRegisters).toHaveLength(3);
    expect(input.push.registrationState()).toBe("registered");
    expect(input.registers).toEqual([]);
  });

  it("keeps a legacy register parked on startup settlement behind a sign-out remove when the same login returns", async () => {
    const binding = new FakeBinding([]);
    binding.mode = "legacy-dev";
    const sameLogin = credentials("opaque-bearer", "user-a");
    const input = setup({
      current: sameLogin,
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    const announcement = deferred<void>();
    const announcementStarted = deferred<void>();
    input.source.holdAnnouncement(announcement.promise, () =>
      announcementStarted.resolve(undefined),
    );
    input.push.start(input.source, NO_RESUME);
    await announcementStarted.promise;
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(1),
    );
    input.plugin.emitRegistration("provider-token");
    const remove = holdRemove(input);

    await input.source.signOut();
    await input.source.signIn(sameLogin);
    await vi.waitFor(() =>
      expect(input.plugin.permissionChecksCompleted).toBe(2),
    );
    expect(input.registers).toEqual([]);
    expect(input.removes).toEqual([]);

    announcement.resolve(undefined);
    await remove.started;
    expect(input.registers).toEqual([]);
    remove.resolve(OK_WITH_ANSWER);
    await vi.waitFor(() => expect(input.networkLog).toHaveLength(4));

    expect(input.networkLog).toEqual([
      "remove:start:opaque-bearer:provider-token",
      "remove:end:opaque-bearer:provider-token:ok",
      "register:start:opaque-bearer:provider-token",
      "register:end:opaque-bearer:provider-token:ok",
    ]);
    expect(input.registers).toHaveLength(1);
    expect(binding.nativeRegisters).toEqual([]);
  });

  it("does not cache a preference edit refused by the native store", async () => {
    const binding = new FakeBinding([]);
    const input = setup({
      current: credentials(bearer("family-a"), "user-a"),
      binding,
      registerResult: OK_WITH_ANSWER,
      removeResult: OK_WITH_ANSWER,
    });
    await startAndWait(input);
    binding.rejectNextEdit = true;

    await expect(
      input.push.setMutedSeverities("user-a", ["done"]),
    ).rejects.toThrow("This phone couldn't save the setting. Try again.");

    expect(binding.edits).toEqual([]);
    expect(
      window.localStorage.getItem("traycer.push.mutedSeverities:user-a"),
    ).toBeNull();
    expect(input.registers).toEqual([]);
  });
});
