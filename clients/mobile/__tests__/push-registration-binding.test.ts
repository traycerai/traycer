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

  async checkPermissions(): Promise<{
    readonly receive: CapacitorPushPermissionState;
  }> {
    this.permissionChecks += 1;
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
  rejectBoot = false;
  transitionFailuresRemaining = 0;
  nextIncarnation = 7;
  transitionGate: Promise<void> | null = null;
  transitionStarted: () => void = () => undefined;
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
    if (this.transitionGate !== null) {
      this.transitionStarted();
      await this.transitionGate;
    }
    if (this.transitionFailuresRemaining > 0) {
      this.transitionFailuresRemaining -= 1;
      throw new Error("transition failed");
    }
    return {
      applied: true,
      incarnation: options.present ? this.nextIncarnation++ : null,
    };
  }

  async providerToken(options: {
    readonly token: string;
  }): Promise<{ readonly generation: number }> {
    this.providerTokens.push(options.token);
    return { generation: this.providerTokens.length };
  }

  async mutedSet(options: {
    readonly userId: string;
  }): Promise<{ readonly set: readonly string[] | null }> {
    void options;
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
    this.edits.push(options);
  }

  async stampRegister(options: {
    readonly incarnation: number;
    readonly generation: number;
  }): Promise<{ readonly request: StampedRegister | null }> {
    this.stampCalls.push(options);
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
    return this.ackQueue.shift() ?? { reopen: false, incarnation: null };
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
    this.emitCommit(this.current);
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

interface Setup {
  readonly push: MobilePushRegistration;
  readonly binding: FakeBinding;
  readonly plugin: FakeNotifications;
  readonly source: FakeTokenSource;
  readonly events: string[];
  readonly registers: RegisterCall[];
  readonly removes: RemoveCall[];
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
  const push = new MobilePushRegistration({
    plugin,
    authnBaseUrl: AUTHN,
    platform: "ios",
    environment: "sandbox",
    binding: input.binding,
    registerToken: async (_origin, bearerToken, body) => {
      registers.push({ bearer: bearerToken, body });
      return input.registerResult;
    },
    removeToken: async (_origin, bearerToken, token, binding) => {
      removes.push({ bearer: bearerToken, token, binding });
      return input.removeResult;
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
  };
}

async function startAndWait(input: Setup): Promise<void> {
  input.push.start(input.source, NO_RESUME);
  await vi.waitFor(() => expect(input.binding.transitions).toHaveLength(1));
  await vi.waitFor(() => expect(input.plugin.registerCalls).toBe(1));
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
        token: "native-token-a",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "login-b-request",
        token: "native-token-b",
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
        token: "native-provider-token",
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
        token: "native-provider-token",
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
        token: "native-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "second",
        token: "native-token",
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
        token: "native-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "reopened-request",
        token: "native-token",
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
        token: "native-token",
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

  it("retries a failed transition before sending a stamped register", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const binding = new FakeBinding([]);
    binding.transitionFailuresRemaining = 1;
    binding.stampQueue.push(
      stampedRegister({
        requestId: "retried-register",
        token: "native-token",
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
        token: "native-token",
        set: [],
        binding: ENVELOPE,
      }),
      stampedRegister({
        requestId: "family-b-register",
        token: "native-token",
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
      { token: "native-token", set: [] },
      { token: "native-token", set: [] },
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
