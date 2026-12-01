import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  AccountCredentialDeletion,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";
import { authenticatedUserResponseRecordV100 } from "@traycer/protocol/auth/registry";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import type {
  FileTokenStore,
  WatchImpl,
} from "../../../../../desktop/src/electron-main/auth/file-token-store";
import { sandboxHome } from "../../../../../desktop/src/electron-main/__tests__/sandbox-home";
import { registerDesktopStateIpc } from "../../../../../desktop/src/electron-main/ipc/desktop-state-ipc";
import type { DesktopStateIpcBridge } from "../../../../../desktop/src/electron-main/ipc/desktop-state-ipc";
import { registerAuthTokenStoreIpc } from "../../../../../desktop/src/electron-main/ipc/auth-token-store-ipc";
import { DesktopStateAdmissions } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
  type DesktopStateFs,
  type DesktopStateLogger,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import type { AuthService } from "@/lib/auth/auth-service";
import { worktreeIntentStagingKey } from "@/lib/persist";
import {
  ACCOUNT_PREFERENCE_KEYS,
  EMAIL_BUCKETED_ACCOUNT_KEYS,
} from "@/lib/persist/routed-preference-keys";
import {
  DesktopStateTestBridge,
  DesktopStateTestMain,
  freshAccountRecords,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import type {
  DesktopAccountRetirement,
  DesktopAuthSessionRefusalReason,
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
} from "@/lib/windows/types";
import type { DesktopAuthProjection } from "@/lib/windows/types";

vi.mock("electron", () => ({
  app: {
    getPath: (): string => join(tmpdir(), "traycer-main-owns-retirement"),
    isPackaged: false,
    getName: (): string => "Traycer",
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info" },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    log: vi.fn(),
  },
}));

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
const SURFACE = "traycer-gui-app:surface-host-selection";
const SNAPSHOT_KEY = "traycer.auth.provisionalSession.v1";
const TEST_TIMEOUT_MS = 30_000;

const ACCOUNT_A = {
  id: "user-1",
  email: "user-1@example.com",
  name: "user-1 display",
};

const ACCOUNT_B = {
  id: "user-2",
  email: "user-2@example.com",
  name: "user-2 display",
};

const ACCOUNT_C = {
  id: "user-3",
  email: "user-3@example.com",
  name: "user-3 display",
};

const PROFILE_A = {
  userId: "user-1",
  userName: "user-1 display",
  email: "user-1@example.com",
};

const PROFILE_B = {
  userId: "user-2",
  userName: "user-2 display",
  email: "user-2@example.com",
};

const quietLogger: DesktopStateLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

interface NotifyGate {
  open: boolean;
}

interface WriteHold {
  left: number;
  held: number;
  release: (() => void) | null;
}

interface HeldVerify {
  readonly token: string;
  readonly userId: string;
  resolve(reason: DesktopAuthSessionRefusalReason | null): void;
}

interface AuthBus {
  readonly sets: DesktopAuthSessionSnapshot[];
  holdTokens: Set<string>;
  heldCount(): number;
  inflight(): number;
  releaseHolds(): void;
  emitInbound(snapshot: DesktopAuthSessionSnapshot): void;
  emitAccountRetired(retirement: DesktopAccountRetirement): void;
  api(): WindowAuthSession;
}

interface WindowAuthSession {
  get(): Promise<DesktopAuthProjection>;
  set(
    snapshot: DesktopAuthSessionSnapshot,
  ): Promise<DesktopAuthSessionSetResult | { readonly outcome: "superseded" }>;
  onChange(handler: (snapshot: DesktopAuthSessionSnapshot) => void): {
    dispose(): void;
  };
  onAccountRetired(handler: (retirement: DesktopAccountRetirement) => void): {
    dispose(): void;
  };
}

interface OpenedWindow {
  readonly service: AuthService;
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly surface: typeof import("@/stores/host/surface-host-selection-store");
  readonly unmount: () => void;
  hearRetirement(listener: (accountId: string) => void): () => void;
}

interface Pair {
  readonly host: MockRunnerHost;
  readonly main: DesktopStateTestMain;
  readonly session: DesktopAuthSession;
  readonly bus: AuthBus;
  readonly first: OpenedWindow;
  readonly second: OpenedWindow;
  readonly file: FileBinding;
}

interface FileBinding {
  readonly environment: string;
  readonly store: FileTokenStore;
  readonly gate: NotifyGate;
}

interface WindowFace {
  readonly status: string;
  readonly userId: string | null;
}

let homeDir = "";
let envSeq = 0;
const pairs: Pair[] = [];
const stores: FileTokenStore[] = [];
const directories: string[] = [];
let restoreFetch: () => void = () => undefined;
let restoreRemove: () => void = () => undefined;

function nextEnvironment(): string {
  envSeq += 1;
  return `fixup7-${String(envSeq)}`;
}

function makeHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function installFetch(
  handler: (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
  ) => Promise<Response>,
): () => void {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = previous;
  };
}

function profileResponse(userId: string): Response {
  return new Response(JSON.stringify(userPayload(userId)), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "x-traycer-user-record-version": "2.0",
    },
  });
}

function userPayload(userId: string): {
  readonly user: {
    readonly id: string;
    readonly name: string;
    readonly providerId: string;
    readonly providerHandle: string;
    readonly providerType: string;
    readonly email: string;
    readonly avatarUrl: null;
    readonly activatedAt: null;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly lastSeenAt: null;
    readonly privacyMode: boolean;
    readonly isLearningEnabled: boolean;
  };
  readonly userSubscription: {
    readonly id: string;
    readonly userID: string;
    readonly orgID: null;
    readonly teamID: null;
    readonly customerId: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly subscriptionExpiry: null;
    readonly trialEndsAt: null;
    readonly subscriptionStatus: string;
    readonly hasPaymentMethod: boolean;
    readonly isInTrial: boolean;
    readonly rechargeRateSeconds: number;
  };
  readonly teamSubscriptions: readonly [];
  readonly payAsYouGoUsage: { readonly allowPayAsYouGo: boolean };
} {
  return {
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
  };
}

function authorizationOf(init: RequestInit | undefined): string | null {
  const headers = init?.headers;
  if (headers === undefined) return null;
  if (headers instanceof Headers) return headers.get("Authorization");
  if (Array.isArray(headers)) {
    const found = headers.find((entry) => entry[0] === "Authorization");
    return found === undefined ? null : found[1];
  }
  const value = headers.Authorization;
  return typeof value === "string" ? value : null;
}

function userIdForAuthorization(authorization: string | null): string {
  if (authorization === "Bearer account-b-token") return "user-2";
  return "user-1";
}

function installProfileFetch(): () => void {
  return installFetch((_input, init) =>
    Promise.resolve(
      profileResponse(userIdForAuthorization(authorizationOf(init))),
    ),
  );
}

function installRejectingFetch(token: string): () => void {
  return installFetch((input, init) => {
    const authorization = authorizationOf(init);
    if (
      requestUrl(input) === VALIDATION_URL &&
      authorization === `Bearer ${token}`
    ) {
      return Promise.resolve(new Response("no", { status: 401 }));
    }
    return Promise.resolve(
      profileResponse(userIdForAuthorization(authorization)),
    );
  });
}

function signedInSnapshot(
  token: string,
  profile: DesktopAuthSessionSnapshot["profile"],
): DesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token,
    profile,
    credentialVersion: 0,
  };
}

function refusalFor(
  token: string,
  userId: string,
  holds: HeldVerify[],
  holdTokens: Set<string>,
): Promise<DesktopAuthSessionRefusalReason | null> {
  return new Promise((resolve) => {
    if (!holdTokens.has(token)) {
      resolve(null);
      return;
    }
    holds.push({ token, userId, resolve });
  });
}

async function acceptCredentialSet(
  session: DesktopAuthSession,
  snapshot: DesktopAuthSessionSnapshot,
  holds: HeldVerify[],
  holdTokens: Set<string>,
): Promise<DesktopAuthSessionSetResult | { readonly outcome: "superseded" }> {
  const token = snapshot.token;
  const profile = snapshot.profile;
  if (token === null || profile === null) {
    return { outcome: "accepted", credentialVersion: 0 };
  }
  const generation = session.beginCredentialSet(snapshot);
  const reason = await refusalFor(token, profile.userId, holds, holdTokens);
  if (reason !== null) {
    session.discardCredentialSet(generation);
    return { outcome: "refused", reason };
  }
  if (!session.setVerified(snapshot, generation)) {
    return { outcome: "superseded" };
  }
  return {
    outcome: "accepted",
    credentialVersion: session.get().credentialVersion,
  };
}

function createBus(session: DesktopAuthSession): AuthBus {
  const changeHandlers = new Set<
    (snapshot: DesktopAuthSessionSnapshot) => void
  >();
  const accountRetiredHandlers = new Set<
    (retirement: DesktopAccountRetirement) => void
  >();
  const holds: HeldVerify[] = [];
  const sets: DesktopAuthSessionSnapshot[] = [];
  const holdTokens = new Set<string>();
  let pendingSets = 0;
  session.on("change", (snapshot) => {
    for (const handler of changeHandlers) handler(snapshot);
  });
  const api = (): WindowAuthSession => ({
    get: () => Promise.resolve(session.get()),
    set: (snapshot) => {
      sets.push(snapshot);
      pendingSets += 1;
      return acceptCredentialSet(session, snapshot, holds, holdTokens).finally(
        () => {
          pendingSets -= 1;
        },
      );
    },
    onChange: (handler) => {
      changeHandlers.add(handler);
      return { dispose: () => changeHandlers.delete(handler) };
    },
    onAccountRetired: (handler) => {
      accountRetiredHandlers.add(handler);
      return { dispose: () => accountRetiredHandlers.delete(handler) };
    },
  });
  return {
    sets,
    holdTokens,
    heldCount: () => holds.length,
    inflight: () => pendingSets,
    releaseHolds: () => {
      const pending = holds.splice(0);
      for (const hold of pending) hold.resolve(null);
    },
    emitInbound: (snapshot) => {
      for (const handler of changeHandlers) handler(snapshot);
    },
    emitAccountRetired: (retirement) => {
      for (const handler of accountRetiredHandlers) handler(retirement);
    },
    api,
  };
}

function recordingWatch(): WatchImpl {
  return (dir) => watch(dir, () => undefined);
}

async function openFileStore(
  environment: string,
  realWatcher: boolean,
): Promise<FileTokenStore> {
  const loaded =
    await import("../../../../../desktop/src/electron-main/auth/file-token-store");
  const store = new loaded.FileTokenStore({
    environment,
    authnBaseUrl: "http://localhost:5005",
    watchImpl: realWatcher ? undefined : recordingWatch(),
  });
  stores.push(store);
  return store;
}

function attachFileStore(
  host: MockRunnerHost,
  store: FileTokenStore,
  gate: NotifyGate,
): void {
  host.tokenStore.get = () => store.get();
  host.tokenStore.getSignInStorageLow = () =>
    Promise.resolve(store.getSignInStorageLow());
  host.tokenStore.signIn = (tokens, identity) => store.signIn(tokens, identity);
  host.tokenStore.rotate = (expected) => store.rotate(expected);
  host.tokenStore.delete = () => store.delete();
  host.tokenStore.deleteIfToken = (expectedToken) =>
    store.deleteIfToken(expectedToken);
  host.tokenStore.deleteIfAccount = (accountId) =>
    store.deleteIfAccount(accountId);
  host.tokenStore.cancelPendingSignIn = (accountId, pendingToken) =>
    store.cancelPendingSignIn(accountId, pendingToken);
  Object.assign(host.tokenStore, { retiresAccountsInMain: true });
  host.tokenStore.subscribe = (listener) => {
    const stop = store.subscribe((change) => {
      if (gate.open) listener(change);
    });
    return { dispose: stop };
  };
}

async function bindFile(
  host: MockRunnerHost,
  realWatcher: boolean,
): Promise<FileBinding> {
  const environment = nextEnvironment();
  const gate: NotifyGate = { open: true };
  const store = await openFileStore(environment, realWatcher);
  attachFileStore(host, store, gate);
  return { environment, store, gate };
}

function nextCredentialChange(store: FileTokenStore): Promise<void> {
  return nextCredentialStoreChange(store).then(() => undefined);
}

function nextCredentialStoreChange(
  store: FileTokenStore,
): Promise<TokenStoreChange> {
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    unsubscribe = store.subscribe((change) => {
      unsubscribe();
      resolve(change);
    });
  });
}

async function removeOutside(pair: Pair): Promise<void> {
  const changed = nextCredentialChange(pair.file.store);
  await unlink(cliCredentialsPath(pair.file.environment));
  await changed;
  await vi.waitFor(() => {
    expect(pair.session.get().status).toBe("signed-out");
  });
}

function windowFace(window: OpenedWindow): WindowFace {
  const state = window.auth.useAuthStore.getState();
  return {
    status: state.status,
    userId: state.profile?.userId ?? null,
  };
}

function browserPrincipal(session: DesktopAuthSession): string | null {
  const current = session.get();
  if (!current.verified || current.token === null) return null;
  return current.profile?.userId ?? null;
}

function trayUserId(session: DesktopAuthSession): string | null {
  const current = session.get();
  if (current.status !== "signed-in") return null;
  return current.profile?.userId ?? null;
}

function objectField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return null;
  if (!Object.hasOwn(value, key)) return null;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor === undefined ? null : descriptor.value;
}

function authSnapshot(value: unknown): DesktopAuthSessionSnapshot | null {
  const status = objectField(value, "status");
  const token = objectField(value, "token");
  const profile = objectField(value, "profile");
  const credentialVersion = objectField(value, "credentialVersion");
  if (
    (status !== "signed-out" &&
      status !== "signing-in" &&
      status !== "signed-in" &&
      status !== "unverified") ||
    (token !== null && typeof token !== "string") ||
    typeof credentialVersion !== "number"
  ) {
    return null;
  }
  if (profile === null) {
    return { status, token, profile, credentialVersion };
  }
  const userId = objectField(profile, "userId");
  const userName = objectField(profile, "userName");
  const email = objectField(profile, "email");
  if (
    typeof userId !== "string" ||
    typeof userName !== "string" ||
    typeof email !== "string"
  ) {
    return null;
  }
  return {
    status,
    token,
    profile: { userId, userName, email },
    credentialVersion,
  };
}

async function credentialsUser(environment: string): Promise<string | null> {
  try {
    const text = await readFile(cliCredentialsPath(environment), "utf8");
    const id = objectField(objectField(JSON.parse(text), "user"), "id");
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}

async function seedDistinct(
  main: DesktopStateTestMain,
  accountId: string,
  label: string,
): Promise<void> {
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    if (key === SURFACE) {
      await main.writeRecord(accountId, key, {
        version: 1,
        state: { selections: { surface: label } },
      });
    } else {
      await main.writeRecord(accountId, key, {
        version: 1,
        state: { label, key },
      });
    }
  }
}

async function openWindow(
  host: MockRunnerHost,
  preferenceBridge: DesktopStateTestBridge,
  authSession: WindowAuthSession,
): Promise<OpenedWindow> {
  vi.resetModules();
  const slot: { service: AuthService | null } = { service: null };
  vi.doMock("@/lib/host", () => ({
    useAuthService: () => {
      if (slot.service === null) throw new Error("auth service is not ready");
      return slot.service;
    },
  }));
  vi.doMock("@/providers/windows-bridge-context", () => ({
    useWindowsBridge: () => ({ authSession }),
  }));
  return mountWindow(host, preferenceBridge, slot, true);
}

async function openWebWindow(host: MockRunnerHost): Promise<OpenedWindow> {
  vi.resetModules();
  const slot: { service: AuthService | null } = { service: null };
  vi.doMock("@/lib/host", () => ({
    useAuthService: () => {
      if (slot.service === null) throw new Error("auth service is not ready");
      return slot.service;
    },
  }));
  return mountWindow(host, null, slot, false);
}

async function mountWindow(
  host: MockRunnerHost,
  preferenceBridge: DesktopStateTestBridge | null,
  slot: { service: AuthService | null },
  desktop: boolean,
): Promise<OpenedWindow> {
  const authModule = await import("@/lib/auth/auth-service");
  const auth = await import("@/stores/auth/auth-store");
  const storage = await import("@/lib/persist/preference-storage");
  const edge = await import("@/providers/account-preference-edge");
  const surface = await import("@/stores/host/surface-host-selection-store");
  const retirement = await import("@/lib/persist/named-account-retirement");
  const stagingBridge =
    await import("@/providers/worktree-intent-staging-persist-lifecycle-bridge");
  const windows = await import("@/providers/windows-bridge-auth-session");
  const service = new authModule.AuthService({ runnerHost: host });
  slot.service = service;
  await service.start();
  if (desktop && preferenceBridge !== null) {
    await storage.openDesktopPreferences(preferenceBridge);
  }
  const stopEdge = edge.startAccountPreferenceEdge({
    onLaterEdge: () => undefined,
  });
  const child = createElement(
    stagingBridge.WorktreeIntentStagingPersistLifecycleBridge,
    {
      children: createElement("div"),
    },
  );
  let view: { unmount(): void } | null = null;
  act(() => {
    view = render(
      desktop
        ? createElement(windows.WindowsBridgeAuthSessionBridge, {
            children: child,
          })
        : child,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return {
    service,
    auth,
    surface,
    unmount: () => {
      stopEdge();
      view?.unmount();
      service.dispose();
    },
    hearRetirement: (listener) =>
      retirement.subscribeNamedAccountRetirement(listener),
  };
}

async function bootPair(
  token: string | null,
  identity: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  } | null,
  profile: DesktopAuthSessionSnapshot["profile"],
  realWatcher: boolean,
): Promise<Pair> {
  if ((token === null) !== (identity === null)) {
    throw new Error("a boot credential needs both its token and identity");
  }
  const host = makeHost();
  const file = await bindFile(host, realWatcher);
  if (token !== null && identity !== null) {
    await host.tokenStore.signIn(
      { token, refreshToken: `${token}-refresh` },
      identity,
    );
  }
  const session = new DesktopAuthSession();
  if (token !== null) session.set(signedInSnapshot(token, profile));
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session);
  const authSession = bus.api();
  const secondBridge = main.openWindow("window-2");
  const first = await openWindow(host, main.bridge, authSession);
  const second = await openWindow(host, secondBridge, authSession);
  const pair: Pair = {
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
  };
  pairs.push(pair);
  await vi.waitFor(() => {
    expect(session.get().status).toBe(
      token === null ? "signed-out" : "signed-in",
    );
    expect(windowFace(first).userId).toBe(profile?.userId ?? null);
    expect(windowFace(second).userId).toBe(profile?.userId ?? null);
  });
  return pair;
}

async function bootOnA(): Promise<Pair> {
  return bootPair("account-a-token", ACCOUNT_A, PROFILE_A, false);
}

async function bootOnB(): Promise<Pair> {
  return bootPair("account-b-token", ACCOUNT_B, PROFILE_B, false);
}

async function waitUntilHeld(
  bus: AuthBus,
  window: OpenedWindow,
  token: string,
): Promise<void> {
  await vi.waitFor(() => {
    expect(bus.heldCount()).toBeGreaterThan(0);
    expect(window.service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

async function waitInflight(bus: AuthBus): Promise<void> {
  await vi.waitFor(() => {
    expect(bus.inflight()).toBe(0);
  });
}

async function beginSignIn(
  window: OpenedWindow,
  host: MockRunnerHost,
  token: string,
): Promise<void> {
  await window.service.signIn();
  host.deviceFlow.emitResult({
    kind: "authorized",
    token,
    refreshToken: `${token}-refresh`,
  });
}

async function signInAs(
  window: OpenedWindow,
  host: MockRunnerHost,
  token: string,
): Promise<void> {
  await beginSignIn(window, host, token);
  await vi.waitFor(() => {
    expect(window.service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

function stage(accountId: string, label: string): string {
  const key = worktreeIntentStagingKey(accountId);
  localStorage.setItem(key, label);
  return key;
}

function surfacePick(label: string): {
  readonly version: number;
  readonly state: { readonly selections: { readonly surface: string } };
} {
  return { version: 1, state: { selections: { surface: label } } };
}

async function accountPresent(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<boolean> {
  await main.flush();
  const loaded = await freshAccountRecords(main, accountId);
  if (loaded === null) return false;
  for (const key of ACCOUNT_PREFERENCE_KEYS) {
    if ((loaded.records[key]?.value ?? null) === null) return false;
  }
  return true;
}

async function replaceFileWithB(
  pair: Pair,
  suppressChange: boolean,
): Promise<void> {
  pair.file.gate.open = !suppressChange;
  await pair.file.store.signIn(
    { token: "account-b-token", refreshToken: "account-b-refresh" },
    ACCOUNT_B,
  );
  pair.file.gate.open = true;
}

function throwOnRemove(key: string): () => void {
  const storage = globalThis.localStorage;
  const original = storage.removeItem.bind(storage);
  Object.defineProperty(storage, "removeItem", {
    configurable: true,
    value: (item: string): void => {
      if (item === key) throw new Error("removeItem failed");
      original(item);
    },
  });
  return () => {
    Object.defineProperty(storage, "removeItem", {
      configurable: true,
      value: original,
    });
  };
}

function seedProvisional(host: MockRunnerHost, userId: string): void {
  const user = authenticatedUserResponseRecordV100.schema.parse(
    userPayload(userId),
  );
  host.secureStorageEntries.set(
    SNAPSHOT_KEY,
    JSON.stringify({
      schemaVersion: authenticatedUserResponseRecordV100.schemaVersion,
      userId,
      user,
    }),
  );
}

function holdingFs(hold: WriteHold): DesktopStateFs {
  return {
    mkdir: (path) => nodeDesktopStateFs.mkdir(path),
    readdir: (path) => nodeDesktopStateFs.readdir(path),
    readFile: (path) => nodeDesktopStateFs.readFile(path),
    rename: (from, to) => nodeDesktopStateFs.rename(from, to),
    syncDirectory: (path) => nodeDesktopStateFs.syncDirectory(path),
    unlink: (path) => nodeDesktopStateFs.unlink(path),
    writeFile: (path, data) => heldWrite(hold, path, data),
  };
}

async function heldWrite(
  hold: WriteHold,
  path: string,
  data: string,
): Promise<void> {
  if (hold.left > 0) {
    hold.left -= 1;
    hold.held += 1;
    await new Promise<void>((resolve) => {
      hold.release = resolve;
    });
    hold.held -= 1;
  }
  await nodeDesktopStateFs.writeFile(path, data);
}

function releaseHold(hold: WriteHold): void {
  const release = hold.release;
  if (release === null) throw new Error("desktop-state write was not held");
  hold.release = null;
  release();
}

async function readDirectorySurface(
  directory: string,
  accountId: string,
): Promise<unknown> {
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock: systemDesktopStateClock,
    logger: quietLogger,
  });
  await service.load();
  const loaded = await service.loadAccount({
    requestId: "fresh-lane-read",
    accountId,
    importReport: { kind: "complete", values: {} },
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  });
  const value = loaded?.records[SURFACE]?.value ?? null;
  await service.flush();
  return value;
}

describe("main owns retirement", () => {
  beforeAll(() => {
    homeDir = mkdtempSync(join(tmpdir(), "traycer-fixup7-home-"));
    sandboxHome(homeDir);
  });

  beforeEach(() => {
    restoreFetch = installProfileFetch();
  });

  afterEach(async () => {
    cleanup();
    restoreRemove();
    restoreRemove = () => undefined;
    while (pairs.length > 0) {
      const pair = pairs.pop();
      if (pair === undefined) continue;
      pair.first.unmount();
      pair.second.unmount();
      await pair.main.close();
    }
    while (stores.length > 0) {
      const store = stores.pop();
      store?.dispose();
    }
    while (directories.length > 0) {
      const directory = directories.pop();
      if (directory !== undefined) {
        await rm(directory, { recursive: true, force: true });
      }
    }
    localStorage.clear();
    restoreFetch();
    vi.doUnmock("@/lib/host");
    vi.doUnmock("@/providers/windows-bridge-context");
    vi.resetModules();
  });

  afterAll(() => {
    if (homeDir.length > 0) rmSync(homeDir, { recursive: true, force: true });
  });

  it(
    "1. a held A set then a sign-out of B retires B, and a sign-out of A leaves B's file",
    async () => {
      await heldSetSignOutOfB();
      await signOutOfAWhileFileHoldsB();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "1b. main retires A after the last renderer closes before delete reply",
    async () => {
      const pair = await bootOnA();
      const dispose = registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = registerAuthTokenStoreInvokes(pair);
      const deleteA = pair.host.tokenStore.deleteIfAccount.bind(
        pair.host.tokenStore,
      );
      const deleteReply = Promise.withResolvers<void>();
      const deleteCommitted =
        Promise.withResolvers<AccountCredentialDeletion>();
      pair.host.tokenStore.deleteIfAccount = async (accountId) => {
        const result = await deleteA(accountId);
        deleteCommitted.resolve(result);
        await deleteReply.promise;
        return result;
      };
      let signOut: Promise<boolean> | null = null;
      try {
        pair.file.gate.open = false;
        pair.second.unmount();
        const pendingSignOut = pair.first.service.signOut();
        signOut = pendingSignOut;
        await expect(deleteCommitted.promise).resolves.toEqual({
          kind: "deleted",
          accountId: "user-1",
          token: "account-a-token",
        });
        pair.first.unmount();

        await vi.waitFor(async () => {
          expect(pair.session.get().status).toBe("signed-out");
          expect(browserPrincipal(pair.session)).toBeNull();
          expect(trayUserId(pair.session)).toBeNull();
          expect(await credentialsUser(pair.file.environment)).toBeNull();
          expect(await accountPresent(pair.main, "user-1")).toBe(false);
        });
        expect(await accountPresent(pair.main, "user-2")).toBe(true);
        deleteReply.resolve();
        await expect(pendingSignOut).resolves.toBe(false);
      } finally {
        deleteReply.resolve();
        if (signOut !== null) await signOut.catch(() => false);
        disposeAuthInvoke();
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "1c. an empty-file rotate after B was observed leaves A's records intact",
    async () => {
      const pair = await bootPair(
        "account-a-token",
        ACCOUNT_A,
        PROFILE_A,
        true,
      );
      const dispose = registerDesktopStateRemovalIpc(pair);
      const stagedA = stage("user-1", "staged-a");
      pair.file.gate.open = false;
      try {
        const observedB = nextCredentialChange(pair.file.store);
        await pair.file.store.signIn(
          { token: "account-b-token", refreshToken: "account-b-refresh" },
          ACCOUNT_B,
        );
        await observedB;
        expect(await credentialsUser(pair.file.environment)).toBe("user-2");
        expect(windowFace(pair.first).userId).toBe("user-1");

        const observedRemoval = nextCredentialChange(pair.file.store);
        await unlink(cliCredentialsPath(pair.file.environment));
        await observedRemoval;
        await vi.waitFor(async () => {
          expect(await accountPresent(pair.main, "user-2")).toBe(false);
        });

        restoreFetch();
        restoreFetch = installRejectingFetch("account-a-token");
        const rotateCompleted = Promise.withResolvers<string>();
        const rotate = pair.host.tokenStore.rotate.bind(pair.host.tokenStore);
        pair.host.tokenStore.rotate = async (expected) => {
          const result = await rotate(expected);
          if (expected.token === "account-a-token") {
            rotateCompleted.resolve(result.outcome);
          }
          return result;
        };
        await pair.first.service.fetchAuthenticatedUser().catch(() => null);
        await expect(rotateCompleted.promise).resolves.toBe("deleted");
        await pair.main.flush();

        expect(await accountPresent(pair.main, "user-1")).toBe(true);
        expect(
          await readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(surfacePick("saved-a"));
        expect(localStorage.getItem(stagedA)).toBe("staged-a");
        expect(pair.session.get().token).toBe("account-a-token");
        expect(browserPrincipal(pair.session)).toBe("user-1");
        expect(trayUserId(pair.session)).toBe("user-1");
        expect(windowFace(pair.first).userId).toBe("user-1");
        expect(windowFace(pair.second).userId).toBe("user-1");
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "preservation. deleteIfToken undo leaves A records and staging intact",
    async () => {
      const pair = await bootPair(
        "account-a-token",
        ACCOUNT_A,
        PROFILE_A,
        true,
      );
      const dispose = registerDesktopStateRemovalIpc(pair);
      const stagedA = stage("user-1", "staged-a");
      const savedA2 = nextCredentialStoreChange(pair.file.store);
      const saveLanded = Promise.withResolvers<void>();
      const releaseSave = Promise.withResolvers<void>();
      const undoCompleted = Promise.withResolvers<"deleted" | "kept">();
      const signIn = pair.host.tokenStore.signIn.bind(pair.host.tokenStore);
      const deleteIfToken = pair.host.tokenStore.deleteIfToken.bind(
        pair.host.tokenStore,
      );
      pair.host.tokenStore.signIn = async (tokens, identity) => {
        const result = await signIn(tokens, identity);
        if (tokens.token === "superseded-a2-token") {
          saveLanded.resolve();
          await releaseSave.promise;
        }
        return result;
      };
      pair.host.tokenStore.deleteIfToken = async (token) => {
        const result = await deleteIfToken(token);
        if (token === "superseded-a2-token") undoCompleted.resolve(result);
        return result;
      };
      try {
        await beginSignIn(pair.first, pair.host, "superseded-a2-token");
        await saveLanded.promise;
        await expect(savedA2).resolves.toMatchObject({
          present: true,
          userId: "user-1",
        });
        pair.host.deviceFlow.nextAuthorization = null;
        await pair.first.service.signIn();
        const absentA2 = nextCredentialStoreChange(pair.file.store);

        releaseSave.resolve();
        await expect(undoCompleted.promise).resolves.toBe("deleted");
        await expect(absentA2).resolves.toMatchObject({ present: false });
        await pair.main.flush();

        expect(await accountPresent(pair.main, "user-1")).toBe(true);
        expect(
          await readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(surfacePick("saved-a"));
        expect(localStorage.getItem(stagedA)).toBe("staged-a");
        expect(await credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        releaseSave.resolve();
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "preservation. a coalesced CLI logout and A re-entry do not retire A",
    async () => {
      const pair = await bootPair(
        "account-a-token",
        ACCOUNT_A,
        PROFILE_A,
        true,
      );
      const dispose = registerDesktopStateRemovalIpc(pair);
      const stagedA = stage("user-1", "staged-a");
      try {
        const saved = await pair.file.store.get();
        if (saved === null) throw new Error("A credentials were not saved");
        const changed = nextCredentialStoreChange(pair.file.store);
        const credentialPath = cliCredentialsPath(pair.file.environment);
        unlinkSync(credentialPath);
        writeFileSync(
          credentialPath,
          JSON.stringify({
            ...saved,
            token: "account-a2-token",
            refreshToken: "account-a2-refresh",
            savedAt: new Date().toISOString(),
          }),
          { encoding: "utf8" },
        );
        await expect(changed).resolves.toMatchObject({
          present: true,
          userId: "user-1",
        });
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe("account-a2-token");
          expect(windowFace(pair.first).userId).toBe("user-1");
          expect(windowFace(pair.second).userId).toBe("user-1");
        });
        await pair.main.flush();

        expect(await accountPresent(pair.main, "user-1")).toBe(true);
        expect(
          await readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(surfacePick("saved-a"));
        expect(localStorage.getItem(stagedA)).toBe("staged-a");
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "2. removing held A at the store fences it while committed B stays live",
    async () => {
      const pair = await bootOnB();
      const dispose = registerDesktopStateRemovalIpc(pair);
      try {
        pair.bus.holdTokens.add("fresh-a-token");
        await beginSignIn(pair.first, pair.host, "fresh-a-token");
        await waitUntilHeld(pair.bus, pair.first, "fresh-a-token");
        await pair.file.store.deleteIfAccount("user-1");
        pair.bus.releaseHolds();
        await waitInflight(pair.bus);
        expect(pair.session.get().token).toBe("account-b-token");
        expect(browserPrincipal(pair.session)).toBe("user-2");
        expect(trayUserId(pair.session)).toBe("user-2");
        expect(windowFace(pair.first).userId).toBe("user-2");
        expect(windowFace(pair.second).userId).toBe("user-2");
        expect(await credentialsUser(pair.file.environment)).toBeNull();
        expect(await accountPresent(pair.main, "user-2")).toBe(true);
        expect(await accountPresent(pair.main, "user-1")).toBe(false);
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "2b. removing A1 while B verification is pending preserves B",
    async () => {
      const built = await openHeldLane();
      try {
        const blocking = built.bridge.saveConfirmed({
          requestId: "hold-before-pending-b",
          id: { key: SURFACE, accountId: "user-1" },
          value: surfacePick("held-a1-write"),
          admissionId: built.admissions.current().admissionId,
          baseRevision: built.revision,
        });
        await vi.waitFor(() => {
          expect(built.hold.held).toBe(1);
        });
        await built.file.store.deleteIfAccount("user-1");
        await built.file.store.signIn(
          { token: "account-b-token", refreshToken: "account-b-refresh" },
          ACCOUNT_B,
        );
        built.bus.holdTokens.add("account-b-token");
        const pendingB = built.bus
          .api()
          .set(signedInSnapshot("account-b-token", PROFILE_B));
        await vi.waitFor(() => {
          expect(built.bus.heldCount()).toBeGreaterThan(0);
        });
        releaseHold(built.hold);
        await blocking;
        await built.service.flush();
        built.bus.releaseHolds();
        const result = await pendingB;
        await built.service.flush();

        expect(result).toMatchObject({ outcome: "accepted" });
        expect(built.session.get().token).toBe("account-b-token");
        expect(built.session.get().profile?.userId).toBe("user-2");
        expect(await credentialsUser(built.file.environment)).toBe("user-2");
        expect(
          await readDirectorySurface(built.directory, "user-1"),
        ).toBeNull();
        expect(await readDirectorySurface(built.directory, "user-2")).toEqual(
          surfacePick("saved-b"),
        );
      } finally {
        built.disposeRemovalIpc();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "3. sign-out removes a pending first device credential",
    async () => {
      const pair = await bootPair(null, null, null, false);
      const dispose = registerDesktopStateRemovalIpc(pair);
      pair.bus.holdTokens.add("first-a-token");
      try {
        await beginSignIn(pair.first, pair.host, "first-a-token");
        await waitUntilHeld(pair.bus, pair.first, "first-a-token");
        expect(pair.session.get().status).toBe("signed-out");
        expect(await credentialsUser(pair.file.environment)).toBe("user-1");

        expect(await pair.first.service.signOut()).toBe(true);
        expect(await credentialsUser(pair.file.environment)).toBeNull();
        pair.bus.releaseHolds();
        await waitInflight(pair.bus);

        expect(pair.session.get().status).toBe("signed-out");
        expect(pair.session.get().token).toBeNull();
        expect(windowFace(pair.first).status).toBe("signed-out");
        expect(windowFace(pair.second).status).toBe("signed-out");
        expect(await accountPresent(pair.main, "user-1")).toBe(false);
        expect(
          localStorage.getItem(worktreeIntentStagingKey("user-1")),
        ).toBeNull();
      } finally {
        pair.bus.releaseHolds();
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "3b. cancelling a pending B sign-in does not restore displaced A over C",
    async () => {
      const pair = await bootOnA();
      const disposeAuthInvoke = registerAuthTokenStoreInvokes(pair);
      pair.bus.holdTokens.add("account-b-token");
      try {
        await beginSignIn(pair.first, pair.host, "account-b-token");
        await waitUntilHeld(pair.bus, pair.first, "account-b-token");
        await pair.file.store.signIn(
          { token: "account-c-token", refreshToken: "account-c-refresh" },
          ACCOUNT_C,
        );

        await pair.first.service.signOut();
        pair.bus.releaseHolds();
        await waitInflight(pair.bus);
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-c-token",
          refreshToken: "account-c-refresh",
          user: ACCOUNT_C,
        });
        expect(pair.session.get().token).toBe("account-c-token");
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "3c. signing out pending A1 removes the current same-account A2 pair",
    async () => {
      const pair = await bootOnA();
      const dispose = registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = registerAuthTokenStoreInvokes(pair);
      pair.file.gate.open = false;
      pair.bus.holdTokens.add("account-a1-token");
      try {
        await beginSignIn(pair.first, pair.host, "account-a1-token");
        await waitUntilHeld(pair.bus, pair.first, "account-a1-token");
        expect(await credentialsUser(pair.file.environment)).toBe("user-1");

        await pair.file.store.signIn(
          { token: "account-a2-token", refreshToken: "account-a2-refresh" },
          ACCOUNT_A,
        );
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
          user: ACCOUNT_A,
        });

        await expect(pair.first.service.signOut()).resolves.toBe(true);
        expect(await credentialsUser(pair.file.environment)).toBeNull();
        pair.bus.releaseHolds();
        await waitInflight(pair.bus);
        await vi.waitFor(async () => {
          expect(pair.session.get().status).toBe("signed-out");
          expect(windowFace(pair.first).status).toBe("signed-out");
          expect(await accountPresent(pair.main, "user-1")).toBe(false);
        });
        expect(pair.session.get().token).toBeNull();
        expect(await pair.file.store.get()).toBeNull();
        expect(await accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "3d. cancelling B restores the latest displaced A refresh pair",
    async () => {
      const pair = await bootOnA();
      const dispose = registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = registerAuthTokenStoreInvokes(pair);
      pair.file.gate.open = false;
      pair.bus.holdTokens.add("account-b-token");
      try {
        await pair.file.store.signIn(
          { token: "account-a2-token", refreshToken: "account-a2-refresh" },
          ACCOUNT_A,
        );
        await beginSignIn(pair.first, pair.host, "account-b-token");
        await waitUntilHeld(pair.bus, pair.first, "account-b-token");

        await pair.first.service.signOut();
        pair.bus.releaseHolds();
        await waitInflight(pair.bus);

        expect(await pair.file.store.get()).toMatchObject({
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
          user: ACCOUNT_A,
        });
        expect(await credentialsUser(pair.file.environment)).toBe("user-1");
        expect(pair.session.get().token).not.toBe("account-a-token");
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "3. a queued A1 removal renews committed A2 and rejects the old admission",
    async () => {
      const observed = await runQueuedRetirement();
      expect(observed.surface).toBeNull();
      expect(observed.reloadedSurface).toBeNull();
      expect(observed.admissionId).toBeGreaterThan(observed.admittedId);
      expect(observed.sessionStatus).toBe("signed-in");
      expect(observed.sessionUserId).toBe("user-1");
      expect(observed.sessionToken).toBe("account-a2-token");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "4. an outside delete after a provisional A boot retires A without a window predecessor",
    async () => {
      const pair = await bootProvisionalA();
      const dispose = registerDesktopStateRemovalIpc(pair);
      try {
        const changed = nextCredentialChange(pair.file.store);
        await unlink(cliCredentialsPath(pair.file.environment));
        await changed;
        await vi.waitFor(() => {
          expect(windowFace(pair.first).status).toBe("signed-out");
        });
        expect(pair.session.get().status).toBe("signed-out");
        expect(pair.session.get().profile).toBeNull();
        expect(browserPrincipal(pair.session)).toBeNull();
        expect(trayUserId(pair.session)).toBeNull();
        expect(await accountPresent(pair.main, "user-1")).toBe(false);
        expect(await credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "4b. malformed credentials are unavailable, then an outside removal retires A",
    async () => {
      const pair = await bootPair(
        "account-a-token",
        ACCOUNT_A,
        PROFILE_A,
        true,
      );
      const dispose = registerDesktopStateRemovalIpc(pair);
      try {
        pair.file.gate.open = false;
        const malformedRead = nextCredentialChange(pair.file.store);
        await writeFile(cliCredentialsPath(pair.file.environment), "{", "utf8");
        await malformedRead;
        expect(pair.session.get().status).toBe("signed-in");
        expect(pair.session.get().profile?.userId).toBe("user-1");
        expect(await accountPresent(pair.main, "user-1")).toBe(true);

        await pair.file.store.signIn(
          { token: "repaired-a-token", refreshToken: "repaired-a-refresh" },
          ACCOUNT_A,
        );
        const missingRead = nextCredentialChange(pair.file.store);
        await unlink(cliCredentialsPath(pair.file.environment));
        await missingRead;
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });
        expect(pair.session.get().profile).toBeNull();
        expect(browserPrincipal(pair.session)).toBeNull();
        expect(trayUserId(pair.session)).toBeNull();
        expect(await accountPresent(pair.main, "user-1")).toBe(false);
        expect(await credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "4c. a quarantined A credential is unavailable but does not retire A",
    async () => {
      const pair = await bootPair(
        "account-a-token",
        ACCOUNT_A,
        PROFILE_A,
        true,
      );
      const dispose = registerDesktopStateRemovalIpc(pair);
      try {
        const credentialPath = cliCredentialsPath(pair.file.environment);
        const bytes = await readFile(credentialPath, "utf8");
        await writeFile(
          `${credentialPath}.quarantine.json`,
          JSON.stringify({
            tokenDigests: [
              createHash("sha256")
                .update("account-a-token", "utf8")
                .digest("hex"),
            ],
          }),
          "utf8",
        );
        const observed = nextCredentialChange(pair.file.store);
        await writeFile(credentialPath, bytes, "utf8");
        await observed;

        await expect(pair.file.store.get()).rejects.toThrow(
          "credentials file is unavailable",
        );
        await pair.main.flush();
        expect(await credentialsUser(pair.file.environment)).toBe("user-1");
        expect(pair.session.get().status).toBe("signed-in");
        expect(pair.session.get().token).toBe("account-a-token");
        expect(browserPrincipal(pair.session)).toBe("user-1");
        expect(await accountPresent(pair.main, "user-1")).toBe(true);
        expect(await accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "5. a late B validation cannot replace C after the file adopts C",
    async () => {
      const observed = await lateBValidationCannotReplaceC();
      expect(observed.fileUserId).toBe("user-3");
      expect(observed.sessionToken).toBe("account-c-token");
      expect(observed.firstUserId).toBe("user-3");
      expect(observed.secondUserId).toBe("user-3");
      expect(observed.principal).toBe("user-3");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "5c. a rotate-first B reconciliation cannot replace C",
    async () => {
      const observed = await rotateFirstBValidationCannotReplaceC();
      expect(observed.fileUserId).toBe("user-3");
      expect(observed.sessionToken).toBe("account-c-token");
      expect(observed.firstUserId).toBe("user-3");
      expect(observed.secondUserId).toBe("user-3");
      expect(observed.principal).toBe("user-3");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "5b. a failed B validation keeps A signed in and retries the stored B pair",
    async () => {
      const observed = await failedBValidationRetriesFromStore();
      expect(observed.firstUserId).toBe("user-2");
      expect(observed.secondUserId).toBe("user-2");
      expect(observed.sessionToken).toBe("account-b-token");
      expect(observed.fileUserId).toBe("user-2");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "6. a late window adopts main's committed session after its local read fails",
    async () => {
      const pair = await lateJoinerReadsMainSessionAfterEio();
      expect(windowFace(pair.first)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
      expect(windowFace(pair.second)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
      expect(pair.session.get().token).toBe("account-a-token");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "6b. a held main get cannot replace a newer auth-session change",
    async () => {
      const pair = await lateHeldBridgeGetCannotOverwriteNewerSession();
      expect(windowFace(pair.first)).toEqual({
        status: "signed-in",
        userId: "user-2",
      });
      expect(windowFace(pair.second)).toEqual({
        status: "signed-in",
        userId: "user-2",
      });
      expect(pair.session.get().token).toBe("account-b-token");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "4c. each outside removal retires the current A or B session",
    async () => {
      for (const next of [
        { token: "account-a2-token", accountId: "user-1" },
        { token: "account-b-token", accountId: "user-2" },
      ]) {
        const pair = await bootPair(
          "account-a-token",
          ACCOUNT_A,
          PROFILE_A,
          true,
        );
        const dispose = registerDesktopStateRemovalIpc(pair);
        pair.file.gate.open = false;
        try {
          await removeOutside(pair);
          await signInAs(pair.first, pair.host, next.token);
          await vi.waitFor(async () => {
            expect(await credentialsUser(pair.file.environment)).toBe(
              next.accountId,
            );
          });
          stage(next.accountId, "staged-before-outside-delete");
          await removeOutside(pair);

          expect(pair.session.get().status).toBe("signed-out");
          expect(browserPrincipal(pair.session)).toBeNull();
          expect(await credentialsUser(pair.file.environment)).toBeNull();
          expect(await accountPresent(pair.main, "user-1")).toBe(false);
          expect(await accountPresent(pair.main, "user-2")).toBe(
            next.accountId === "user-1",
          );
          expect(
            localStorage.getItem(worktreeIntentStagingKey(next.accountId)),
          ).toBeNull();
        } finally {
          dispose();
        }
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "5. a throwing removeItem cannot keep sign-out from publishing",
    async () => {
      const desktop = await throwingSignOut(true);
      const web = await throwingSignOut(false);
      expect(desktop.status).toBe("signed-out");
      expect(desktop.heard).toBe(true);
      expect(desktop.credentialPresent).toBe(false);
      expect(web.status).toBe("signed-out");
      expect(web.heard).toBe(true);
      expect(web.credentialPresent).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "6. retiring B after a file-backed switch clears B's bucket and keeps A's",
    async () => {
      const pair = await bootOnA();
      const keyA = stage("user-1", "staged-a");
      const keyB = stage("user-2", "staged-b");
      const dispose = registerDesktopStateRemovalIpc(pair);
      try {
        await beginSignIn(pair.second, pair.host, "account-b-token");
        await vi.waitFor(async () => {
          expect(await credentialsUser(pair.file.environment)).toBe("user-2");
        });
        await pair.file.store.deleteIfAccount("user-2");
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });

        expect(localStorage.getItem(keyA)).toBe("staged-a");
        expect(localStorage.getItem(keyB)).toBeNull();
        expect(await accountPresent(pair.main, "user-1")).toBe(true);
        expect(await accountPresent(pair.main, "user-2")).toBe(false);
        expect(browserPrincipal(pair.session)).toBeNull();
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "6b. deleting unadmitted B clears all five B records and leaves A live",
    async () => {
      const pair = await bootOnA();
      const keyA = stage("user-1", "staged-a");
      const keyB = stage("user-2", "staged-b");
      const legacyEmailStaging = stage(ACCOUNT_B.email, "legacy-b-staging");
      const legacyEmailB = `${EMAIL_BUCKETED_ACCOUNT_KEYS[0]}:${ACCOUNT_B.email}`;
      localStorage.setItem(legacyEmailB, "legacy-b-settings");
      const dispose = registerDesktopStateRemovalIpc(pair);
      pair.file.gate.open = false;
      try {
        await pair.file.store.signIn(
          { token: "account-b-token", refreshToken: "account-b-refresh" },
          ACCOUNT_B,
        );
        await pair.file.store.deleteIfAccount("user-2");
        await pair.main.flush();

        expect(pair.session.get().profile?.userId).toBe("user-1");
        expect(browserPrincipal(pair.session)).toBe("user-1");
        expect(windowFace(pair.first).userId).toBe("user-1");
        expect(windowFace(pair.second).userId).toBe("user-1");
        expect(localStorage.getItem(keyA)).toBe("staged-a");
        expect(localStorage.getItem(legacyEmailStaging)).toBeNull();
        expect(localStorage.getItem(legacyEmailB)).toBeNull();
        expect(localStorage.getItem(keyB)).toBeNull();
        expect(await accountPresent(pair.main, "user-1")).toBe(true);
        expect(await accountPresent(pair.main, "user-2")).toBe(false);
        expect(await credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "7. a user-mismatch rotate during a CLI switch keeps A and adopts B",
    async () => {
      const watcher = await switchByWatcher();
      const rotated = await switchByRotate();
      expect(rotated.windowStatus).toBe("signed-in");
      expect(rotated.windowUserId).toBe("user-2");
      expect(rotated.principal).toBe("user-2");
      expect(rotated.tray).toBe("user-2");
      expect(rotated.fileUserId).toBe("user-2");
      expect(rotated.accountA).toBe(true);
      expect(rotated.stagingA).toBe("staged-a");
      expect(watcher.windowUserId).toBe(rotated.windowUserId);
      expect(watcher.accountA).toBe(rotated.accountA);
      expect(watcher.principal).toBe(rotated.principal);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "7b. a later A-to-B-to-A switch keeps staging written after A was retired",
    async () => {
      const pair = await bootOnA();
      const keyA = stage("user-1", "old-a-staging");
      const dispose = registerDesktopStateRemovalIpc(pair);
      try {
        await pair.file.store.deleteIfAccount("user-1");
        await vi.waitFor(async () => {
          expect(pair.session.get().status).toBe("signed-out");
          expect(windowFace(pair.first).status).toBe("signed-out");
          expect(windowFace(pair.second).status).toBe("signed-out");
          expect(await accountPresent(pair.main, "user-1")).toBe(false);
          expect(localStorage.getItem(keyA)).toBeNull();
        });
        await signInAs(pair.first, pair.host, "account-a2-token");
        stage("user-1", "new-a-staging");
        await signInAs(pair.second, pair.host, "account-b-token");
        await signInAs(pair.first, pair.host, "account-a3-token");

        expect(await accountPresent(pair.main, "user-1")).toBe(false);
        expect(localStorage.getItem(keyA)).toBe("new-a-staging");
        expect(windowFace(pair.first).userId).toBe("user-1");
        expect(windowFace(pair.second).userId).toBe("user-1");
      } finally {
        dispose();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "9. the late window's sign-out ends the offline A session",
    async () => {
      const ended = await lateWindowSignsOutOfflineA();
      expect(ended.sessionStatus).toBe("signed-out");
      expect(ended.profileUserId).toBeNull();
      expect(ended.recordsA).toBe(false);
      expect(ended.fileUserId).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "12. a CLI switch has one outcome whether the watcher or the rotate is noticed first",
    async () => {
      const watcher = await switchByWatcher();
      const rotated = await switchByRotate();
      expect(rotated).toEqual(watcher);
      expect(rotated.accountA).toBe(true);
      expect(rotated.stagingA).toBe("staged-a");
      expect(rotated.principal).toBe("user-2");
      expect(rotated.fileUserId).toBe("user-2");
      expect(rotated.windowStatus).toBe("signed-in");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A1. a pending A2 survives A1's real removal and writes under the renewed admission",
    async () => {
      const observed = await pendingA2AfterRemoval();
      expect(observed.sessionToken).toBe("account-a2-token");
      expect(observed.firstUserId).toBe("user-1");
      expect(observed.secondUserId).toBe("user-1");
      expect(observed.admissionId).toBeGreaterThan(
        observed.previousAdmissionId,
      );
      expect(observed.surfaceA2).toEqual(surfacePick("fresh-a2-pick"));
      expect(observed.surfaceB).toEqual(surfacePick("saved-b"));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A3b. an A credential replacement then explicit sign-out retires A through main",
    async () => {
      const ended = await rotatedBearerSignOut();
      expect(ended.status).toBe("signed-out");
      expect(ended.fileUserId).toBeNull();
      expect(ended.recordsA).toBe(false);
      expect(ended.windowStatus).toBe("signed-out");
      expect(ended.principal).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});

async function heldSetSignOutOfB(): Promise<void> {
  const pair = await bootOnA();
  const dispose = registerDesktopStateRemovalIpc(pair);
  try {
    pair.bus.holdTokens.add("fresh-a-token");
    await beginSignIn(pair.first, pair.host, "fresh-a-token");
    await waitUntilHeld(pair.bus, pair.first, "fresh-a-token");
    await signInAs(pair.second, pair.host, "account-b-token");
    await vi.waitFor(() => {
      expect(pair.session.get().token).toBe("account-b-token");
      expect(windowFace(pair.first).userId).toBe("user-2");
    });
    pair.bus.releaseHolds();
    await waitInflight(pair.bus);
    await pair.first.service.signOut();
    await vi.waitFor(async () => {
      expect(pair.session.get().status).toBe("signed-out");
      expect(await accountPresent(pair.main, "user-2")).toBe(false);
    });
    expect(browserPrincipal(pair.session)).toBeNull();
    expect(trayUserId(pair.session)).toBeNull();
    expect(windowFace(pair.first).status).toBe("signed-out");
    expect(windowFace(pair.second).status).toBe("signed-out");
    expect(await accountPresent(pair.main, "user-1")).toBe(true);
    expect(await credentialsUser(pair.file.environment)).toBeNull();
  } finally {
    pair.bus.releaseHolds();
    dispose();
  }
}

async function signOutOfAWhileFileHoldsB(): Promise<void> {
  const pair = await bootOnA();
  const dispose = registerDesktopStateRemovalIpc(pair);
  try {
    await replaceFileWithB(pair, true);
    await pair.first.service.signOut();
    await vi.waitFor(() => {
      expect(pair.session.get().token).toBe("account-b-token");
      expect(windowFace(pair.second).userId).toBe("user-2");
    });
    expect(await credentialsUser(pair.file.environment)).toBe("user-2");
    expect(windowFace(pair.first).status).toBe("signed-in");
    expect(windowFace(pair.first).userId).toBe("user-2");
    expect(windowFace(pair.second).userId).toBe("user-2");
    expect(browserPrincipal(pair.session)).toBe("user-2");
    expect(trayUserId(pair.session)).toBe("user-2");
    expect(pair.session.get().token).toBe("account-b-token");
    expect(await accountPresent(pair.main, "user-2")).toBe(true);
    expect(await accountPresent(pair.main, "user-1")).toBe(true);
  } finally {
    dispose();
  }
}

function registerDesktopStateRemovalIpc(pair: Pair): () => void {
  return registerDesktopStateRemovalIpcFor({
    session: pair.session,
    fileStore: pair.file.store,
    service: pair.main.service,
    admissions: pair.main.admissions,
    bus: pair.bus,
    onAccountRetired: (retirement) => pair.bus.emitAccountRetired(retirement),
  });
}

interface DesktopStateRemovalRegistration {
  readonly session: DesktopAuthSession;
  readonly fileStore: FileTokenStore;
  readonly service: DesktopStateService;
  readonly admissions: DesktopStateAdmissions;
  readonly bus: AuthBus | null;
  onAccountRetired(retirement: DesktopAccountRetirement): void;
}

function registerDesktopStateRemovalIpcFor(
  args: DesktopStateRemovalRegistration,
): () => void {
  const disposeFns: Array<() => void> = [];
  const invokeHandlers = new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >();
  const registry = {
    getRecordByWebContentsId: () => null,
    getRecordById: () => null,
    on: () => undefined,
    off: () => undefined,
  };
  const bridge: DesktopStateIpcBridge & {
    readonly authTokenStore: FileTokenStore;
  } = {
    authTokenStore: args.fileStore,
    authSession: args.session,
    windowRegistry: registry,
    disposeFns,
    handleInvoke: (channel, handler) => {
      invokeHandlers.set(channel, handler);
    },
    fanOut: (channel, payload) => {
      if (channel === RunnerHostEvent.authAccountRetired) {
        if (
          payload === null ||
          typeof payload !== "object" ||
          Array.isArray(payload)
        ) {
          return;
        }
        const accountId = objectField(payload, "accountId");
        const legacyEmail = objectField(payload, "legacyEmail");
        if (
          typeof accountId !== "string" ||
          (legacyEmail !== null && typeof legacyEmail !== "string")
        ) {
          return;
        }
        args.onAccountRetired({ accountId, legacyEmail });
        return;
      }
      if (channel === RunnerHostEvent.authSessionChange) {
        const snapshot = authSnapshot(payload);
        if (snapshot !== null) args.bus?.emitInbound(snapshot);
      }
    },
    safeSendToWindow: () => false,
  };
  if (args.bus !== null) {
    const onSessionChange = (snapshot: DesktopAuthSessionSnapshot): void => {
      args.bus?.emitInbound(snapshot);
    };
    args.session.on("change", onSessionChange);
    disposeFns.push(() => args.session.off("change", onSessionChange));
  }
  registerDesktopStateIpc(bridge, args.service, args.admissions);
  return () => {
    while (disposeFns.length > 0) {
      const disposeFn = disposeFns.pop();
      disposeFn?.();
    }
  };
}

function registerAuthTokenStoreInvokes(pair: Pair): () => void {
  const handlers = new Map<
    string,
    (event: unknown, ...args: unknown[]) => unknown
  >();
  registerAuthTokenStoreIpc({
    authSession: pair.session,
    authTokenStore: pair.file.store,
    handleInvoke: (channel, handler) => handlers.set(channel, handler),
  });
  const invoke = async (
    channel: string,
    ...args: unknown[]
  ): Promise<AccountCredentialDeletion> => {
    const handler = handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`auth-token-store handler missing for ${channel}`);
    }
    // These registered handlers ignore the event and validate their payloads.
    const result = await handler(null, ...args);
    return accountCredentialDeletion(result);
  };
  const deleteIfAccount = pair.host.tokenStore.deleteIfAccount.bind(
    pair.host.tokenStore,
  );
  const cancelPendingSignIn = pair.host.tokenStore.cancelPendingSignIn?.bind(
    pair.host.tokenStore,
  );
  pair.host.tokenStore.deleteIfAccount = (accountId) =>
    invoke(RunnerHostInvoke.authTokenStoreDeleteIfAccount, accountId);
  pair.host.tokenStore.cancelPendingSignIn = (accountId, pendingToken) =>
    invoke(
      RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
      accountId,
      pendingToken,
    );
  return () => {
    pair.host.tokenStore.deleteIfAccount = deleteIfAccount;
    pair.host.tokenStore.cancelPendingSignIn = cancelPendingSignIn;
  };
}

function accountCredentialDeletion(value: unknown): AccountCredentialDeletion {
  const kind = objectField(value, "kind");
  if (kind === "absent") return { kind };
  if (kind === "deleted") {
    const accountId = objectField(value, "accountId");
    const token = objectField(value, "token");
    if (typeof accountId === "string" && typeof token === "string") {
      return { kind, accountId, token };
    }
  }
  if (kind === "kept") {
    const credentials = objectField(value, "credentials");
    const user = objectField(credentials, "user");
    const token = objectField(credentials, "token");
    const refreshToken = objectField(credentials, "refreshToken");
    const savedAt = objectField(credentials, "savedAt");
    const id = objectField(user, "id");
    const email = objectField(user, "email");
    const name = objectField(user, "name");
    if (
      typeof token === "string" &&
      typeof refreshToken === "string" &&
      typeof savedAt === "string" &&
      typeof id === "string" &&
      typeof email === "string" &&
      typeof name === "string"
    ) {
      return {
        kind,
        credentials: {
          token,
          refreshToken,
          savedAt,
          user: { id, email, name },
        },
      };
    }
  }
  throw new Error(
    "auth-token-store invoke returned an invalid deletion result",
  );
}

interface LaneObservation {
  readonly surface: unknown;
  readonly admissionId: number;
  readonly admittedId: number;
  readonly sessionStatus: string;
  readonly sessionUserId: string | null;
  readonly sessionToken: string | null;
  readonly reloadedSurface: unknown;
}

async function runQueuedRetirement(): Promise<LaneObservation> {
  const built = await openHeldLane();
  try {
    const oldAdmissionId = built.admissions.current().admissionId;
    const blocking = built.bridge.saveConfirmed({
      requestId: "lane-hold",
      id: { key: SURFACE, accountId: "user-1" },
      value: surfacePick("lane-hold"),
      admissionId: oldAdmissionId,
      baseRevision: built.revision,
    });
    await vi.waitFor(() => {
      expect(built.hold.held).toBe(1);
    });
    await built.file.store.deleteIfAccount("user-1");
    built.session.set(signedInSnapshot("account-a2-token", PROFILE_A));
    const admittedId = built.admissions.current().admissionId;
    releaseHold(built.hold);
    await blocking;
    await built.service.flush();
    const a2Load = await built.bridge.loadAccount(
      accountLoad("reload-a2", built.admissions.current().admissionId),
    );
    const reloadedSurface =
      a2Load.kind === "loaded"
        ? (a2Load.records[SURFACE]?.value ?? null)
        : a2Load.admission.accountId;
    await built.bridge
      .setItem({
        requestId: "old-admission",
        id: { key: SURFACE, accountId: "user-1" },
        value: surfacePick("old-admission"),
        admissionId: admittedId,
      })
      .then(
        () => undefined,
        (error: unknown) => {
          if (
            error instanceof Error &&
            error.message === "window cannot write this admission"
          ) {
            return;
          }
          throw error;
        },
      );
    await built.service.flush();
    return {
      surface: await readDirectorySurface(built.directory, "user-1"),
      admissionId: built.admissions.current().admissionId,
      admittedId,
      sessionStatus: built.session.get().status,
      sessionUserId: built.session.get().profile?.userId ?? null,
      sessionToken: built.session.get().token,
      reloadedSurface,
    };
  } finally {
    built.disposeRemovalIpc();
  }
}

interface HeldLane {
  readonly directory: string;
  readonly host: MockRunnerHost;
  readonly file: FileBinding;
  readonly service: DesktopStateService;
  readonly admissions: DesktopStateAdmissions;
  readonly session: DesktopAuthSession;
  readonly bridge: DesktopStateTestBridge;
  readonly second: DesktopStateTestBridge;
  readonly bus: AuthBus;
  readonly hold: WriteHold;
  readonly revision: number;
  readonly disposeRemovalIpc: () => void;
}

function accountLoad(
  requestId: string,
  admissionId: number,
): {
  readonly requestId: string;
  readonly admissionId: number;
  readonly accountId: string;
  readonly importReport: {
    readonly kind: "complete";
    readonly values: Readonly<Record<string, never>>;
  };
  readonly emailImport: null;
} {
  const values: Readonly<Record<string, never>> = {};
  return {
    requestId,
    admissionId,
    accountId: "user-1",
    importReport: { kind: "complete", values },
    emailImport: null,
  };
}

async function openHeldLane(): Promise<HeldLane> {
  const directory = mkdtempSync(join(tmpdir(), "traycer-fixup7-lane-"));
  directories.push(directory);
  const host = makeHost();
  const file = await bindFile(host, false);
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  const session = new DesktopAuthSession();
  session.set(signedInSnapshot("account-a-token", PROFILE_A));
  const admissions = new DesktopStateAdmissions(session);
  const hold: WriteHold = { left: 0, held: 0, release: null };
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: holdingFs(hold),
    clock: systemDesktopStateClock,
    logger: quietLogger,
  });
  await service.load();
  const bridge = new DesktopStateTestBridge(
    service,
    admissions,
    "window-1",
    true,
  );
  const second = new DesktopStateTestBridge(
    service,
    admissions,
    "window-2",
    true,
  );
  const bus = createBus(session);
  service.onChange((change) => {
    if (change.kind === "cleared") admissions.renew();
    bridge.receive(change);
    second.receive(change);
  });
  await bridge.loadAccount(
    accountLoad("bind-a1", admissions.current().admissionId),
  );
  await second.loadAccount(
    accountLoad("bind-a1-b", admissions.current().admissionId),
  );
  const seeded = await bridge.setItem({
    requestId: "seed-surface",
    id: { key: SURFACE, accountId: "user-1" },
    value: surfacePick("seed-a"),
    admissionId: admissions.current().admissionId,
  });
  await service.setItem({
    requestId: "seed-b-surface",
    id: { key: SURFACE, accountId: "user-2" },
    value: surfacePick("saved-b"),
  });
  await service.flush();
  hold.left = 1;
  const disposeRemovalIpc = registerDesktopStateRemovalIpcFor({
    session,
    fileStore: file.store,
    service,
    admissions,
    bus,
    onAccountRetired: (retirement) => bus.emitAccountRetired(retirement),
  });
  return {
    directory,
    host,
    file,
    service,
    admissions,
    session,
    bridge,
    second,
    bus,
    hold,
    revision: seeded.record.revision,
    disposeRemovalIpc,
  };
}

async function bootProvisionalA(): Promise<Pair> {
  const host = makeHost();
  const file = await bindFile(host, true);
  seedProvisional(host, "user-1");
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  const session = new DesktopAuthSession();
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session);
  const authSession = bus.api();
  const secondBridge = main.openWindow("window-2");
  const first = await openWindow(host, main.bridge, authSession);
  const second = await openWindow(host, secondBridge, authSession);
  const pair: Pair = {
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
  };
  pairs.push(pair);
  await vi.waitFor(() => {
    expect(windowFace(first).status).toBe("signed-in");
    expect(windowFace(first).userId).toBe("user-1");
    expect(session.get().profile?.userId).toBe("user-1");
  });
  return pair;
}

interface ThrowOutcome {
  readonly status: string;
  readonly heard: boolean;
  readonly credentialPresent: boolean;
}

async function throwingSignOut(desktop: boolean): Promise<ThrowOutcome> {
  const host = makeHost();
  const file = desktop ? await bindFile(host, false) : null;
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  const desktopPair: { value: Pair | null } = { value: null };
  let disposeMainRemoval = (): void => undefined;
  const opened = await openThrowingWindow(host, file, (pair) => {
    desktopPair.value = pair;
    disposeMainRemoval = registerDesktopStateRemovalIpc(pair);
  });
  const heard: string[] = [];
  // The mounted staging subscriber is already registered. This one throws
  // from the same fan-out, ahead of the listener that must still run.
  const stopThrow = opened.hearRetirement(() => {
    throw new Error("retirement subscriber failed");
  });
  const stopHear = opened.hearRetirement((accountId) => {
    heard.push(accountId);
  });
  restoreRemove = throwOnRemove(worktreeIntentStagingKey("user-1"));
  try {
    await opened.service.signOut().then(
      () => undefined,
      () => undefined,
    );
    const pair = desktopPair.value;
    if (pair !== null) {
      await vi.waitFor(async () => {
        expect(pair.session.get().status).toBe("signed-out");
        expect(await accountPresent(pair.main, "user-1")).toBe(false);
        expect(await credentialsUser(pair.file.environment)).toBeNull();
      });
    }
  } finally {
    stopThrow();
    stopHear();
    restoreRemove();
    restoreRemove = () => undefined;
    disposeMainRemoval();
  }
  return {
    status: windowFace(opened).status,
    heard: heard.length > 0,
    credentialPresent: (await host.tokenStore.get()) !== null,
  };
}

async function openThrowingWindow(
  host: MockRunnerHost,
  file: FileBinding | null,
  onPair: ((pair: Pair) => void) | undefined,
): Promise<OpenedWindow> {
  if (file === null) return openWebWindow(host);
  const session = new DesktopAuthSession();
  session.set(signedInSnapshot("account-a-token", PROFILE_A));
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session);
  const first = await openWindow(host, main.bridge, bus.api());
  const second = await openWindow(
    host,
    main.openWindow("window-throw"),
    bus.api(),
  );
  const pair: Pair = {
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
  };
  pairs.push(pair);
  onPair?.(pair);
  return first;
}

interface SwitchSnapshot {
  readonly windowStatus: string;
  readonly windowUserId: string | null;
  readonly firstUserId: string | null;
  readonly secondUserId: string | null;
  readonly principal: string | null;
  readonly tray: string | null;
  readonly fileUserId: string | null;
  readonly accountA: boolean;
  readonly accountB: boolean;
  readonly sessionToken: string | null;
  readonly stagingA: string | null;
}

async function switchByWatcher(): Promise<SwitchSnapshot> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, true);
  const dispose = registerDesktopStateRemovalIpc(pair);
  stage("user-1", "staged-a");
  try {
    await replaceFileWithB(pair, false);
    await vi.waitFor(() => {
      expect(windowFace(pair.first).userId).toBe("user-2");
    });
    return await snapshotOf(pair);
  } finally {
    dispose();
  }
}

async function switchByRotate(): Promise<SwitchSnapshot> {
  const pair = await bootOnA();
  const dispose = registerDesktopStateRemovalIpc(pair);
  stage("user-1", "staged-a");
  try {
    await replaceFileWithB(pair, true);
    restoreFetch();
    restoreFetch = installRejectingFetch("account-a-token");
    await pair.first.service.fetchAuthenticatedUser().then(
      () => undefined,
      () => undefined,
    );
    return await snapshotOf(pair);
  } finally {
    dispose();
  }
}

interface LateValidationOutcome {
  readonly fileUserId: string | null;
  readonly sessionToken: string | null;
  readonly firstUserId: string | null;
  readonly secondUserId: string | null;
  readonly principal: string | null;
}

async function lateBValidationCannotReplaceC(): Promise<LateValidationOutcome> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, true);
  restoreFetch();

  let heldBValidations = 0;
  const heldBResponse = Promise.withResolvers<Response>();
  restoreFetch = installFetch((_input, init) => {
    const authorization = authorizationOf(init);
    if (authorization === "Bearer account-b-token") {
      heldBValidations += 1;
      if (heldBValidations === 1) return heldBResponse.promise;
      return Promise.resolve(profileResponse("user-2"));
    }
    if (authorization === "Bearer account-c-token") {
      return Promise.resolve(profileResponse("user-3"));
    }
    return Promise.resolve(
      profileResponse(userIdForAuthorization(authorization)),
    );
  });

  await pair.file.store.signIn(
    { token: "account-b-token", refreshToken: "account-b-refresh" },
    ACCOUNT_B,
  );
  await vi.waitFor(() => {
    expect(heldBValidations).toBeGreaterThan(0);
  });

  await pair.file.store.signIn(
    { token: "account-c-token", refreshToken: "account-c-refresh" },
    ACCOUNT_C,
  );
  await vi.waitFor(() => {
    expect(pair.session.get().token).toBe("account-c-token");
    expect(windowFace(pair.first).userId).toBe("user-3");
    expect(windowFace(pair.second).userId).toBe("user-3");
  });

  heldBResponse.resolve(profileResponse("user-2"));
  await Promise.all([
    pair.first.service.revalidateCurrentContextAfterInvalidation(),
    pair.second.service.revalidateCurrentContextAfterInvalidation(),
  ]);

  return {
    fileUserId: await credentialsUser(pair.file.environment),
    sessionToken: pair.session.get().token,
    firstUserId: windowFace(pair.first).userId,
    secondUserId: windowFace(pair.second).userId,
    principal: browserPrincipal(pair.session),
  };
}

async function rotateFirstBValidationCannotReplaceC(): Promise<LateValidationOutcome> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, true);
  pair.file.gate.open = false;
  restoreFetch();

  let heldBValidations = 0;
  const heldBResponse = Promise.withResolvers<Response>();
  restoreFetch = installFetch((_input, init) => {
    const authorization = authorizationOf(init);
    if (authorization === "Bearer account-a-token") {
      return Promise.resolve(new Response("expired", { status: 401 }));
    }
    if (authorization === "Bearer account-b-token") {
      heldBValidations += 1;
      if (heldBValidations === 1) return heldBResponse.promise;
      return Promise.resolve(profileResponse("user-2"));
    }
    if (authorization === "Bearer account-c-token") {
      return Promise.resolve(profileResponse("user-3"));
    }
    return Promise.resolve(
      profileResponse(userIdForAuthorization(authorization)),
    );
  });

  await pair.file.store.signIn(
    { token: "account-b-token", refreshToken: "account-b-refresh" },
    ACCOUNT_B,
  );
  const staleBRequest = pair.first.service
    .fetchAuthenticatedUser()
    .catch(() => null);
  await vi.waitFor(() => {
    expect(heldBValidations).toBe(1);
  });

  await pair.file.store.signIn(
    { token: "account-c-token", refreshToken: "account-c-refresh" },
    ACCOUNT_C,
  );
  await pair.second.service.fetchAuthenticatedUser().catch(() => null);
  await vi.waitFor(() => {
    expect(pair.session.get().token).toBe("account-c-token");
    expect(windowFace(pair.first).userId).toBe("user-3");
    expect(windowFace(pair.second).userId).toBe("user-3");
  });

  heldBResponse.resolve(profileResponse("user-2"));
  await staleBRequest;
  await vi.waitFor(() => {
    expect(pair.session.get().token).toBe("account-c-token");
    expect(windowFace(pair.first).userId).toBe("user-3");
    expect(windowFace(pair.second).userId).toBe("user-3");
  });

  return {
    fileUserId: await credentialsUser(pair.file.environment),
    sessionToken: pair.session.get().token,
    firstUserId: windowFace(pair.first).userId,
    secondUserId: windowFace(pair.second).userId,
    principal: browserPrincipal(pair.session),
  };
}

async function failedBValidationRetriesFromStore(): Promise<SwitchSnapshot> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, true);
  pair.file.gate.open = false;
  const validate = pair.host.validateAuthTokenIdentity.bind(pair.host);
  let bValidations = 0;
  const retryValidation = Promise.withResolvers<AuthIdentityValidationResult>();
  pair.host.validateAuthTokenIdentity = async (token) => {
    if (token !== "account-b-token") return validate(token);
    bValidations += 1;
    if (bValidations === 1) return { kind: "network-error" };
    if (bValidations === 2) return retryValidation.promise;
    return validate(token);
  };

  await pair.file.store.signIn(
    { token: "account-b-token", refreshToken: "account-b-refresh" },
    ACCOUNT_B,
  );
  const signOut = pair.first.service.signOut();
  await vi.waitFor(() => {
    expect(bValidations).toBe(1);
  });
  await expect(signOut).resolves.toBe(false);
  expect(windowFace(pair.first)).toEqual({
    status: "signed-in",
    userId: "user-1",
  });
  expect(windowFace(pair.second)).toEqual({
    status: "signed-in",
    userId: "user-1",
  });
  expect(pair.session.get().token).toBe("account-a-token");

  await vi.waitFor(() => {
    expect(bValidations).toBe(2);
  });
  const baseUser = createAuthenticatedUserFixture(undefined);
  retryValidation.resolve({
    kind: "valid",
    user: {
      ...baseUser,
      user: {
        ...baseUser.user,
        id: "user-2",
        name: "user-2 display",
        email: "user-2@example.com",
      },
      userSubscription: {
        ...baseUser.userSubscription,
        userID: "user-2",
      },
    },
  });
  await vi.waitFor(() => {
    expect(windowFace(pair.first).userId).toBe("user-2");
    expect(windowFace(pair.second).userId).toBe("user-2");
  });

  return snapshotOf(pair);
}

async function lateJoinerReadsMainSessionAfterEio(): Promise<Pair> {
  const host = makeHost();
  const file = await bindFile(host, true);
  const eio = new Error("credentials file is temporarily unavailable");
  Object.assign(eio, { code: "EIO" });
  host.tokenStore.get = () => Promise.reject(eio);

  const session = new DesktopAuthSession();
  const initial = signedInSnapshot("account-a-token", PROFILE_A);
  const generation = session.beginCredentialSet(initial);
  if (!session.setVerified(initial, generation)) {
    throw new Error("main did not accept its committed session fixture");
  }

  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session);
  const first = await openWindow(host, main.bridge, bus.api());
  const second = await openWindow(host, main.openWindow("window-2"), bus.api());
  const pair: Pair = {
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
  };
  pairs.push(pair);
  await vi.waitFor(() => {
    expect(windowFace(first).userId).toBe("user-1");
    expect(windowFace(second).userId).toBe("user-1");
  });
  return pair;
}

async function lateHeldBridgeGetCannotOverwriteNewerSession(): Promise<Pair> {
  const host = makeHost();
  const file = await bindFile(host, true);
  const eio = new Error("credentials file is temporarily unavailable");
  Object.assign(eio, { code: "EIO" });
  host.tokenStore.get = () => Promise.reject(eio);

  const session = new DesktopAuthSession();
  const initial = signedInSnapshot("account-a-token", PROFILE_A);
  const initialGeneration = session.beginCredentialSet(initial);
  if (!session.setVerified(initial, initialGeneration)) {
    throw new Error("main did not accept its committed session fixture");
  }

  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session);
  const firstAuth = bus.api();
  let getCalls = 0;
  const staleGet = Promise.withResolvers<DesktopAuthProjection>();
  firstAuth.get = () => {
    getCalls += 1;
    return staleGet.promise;
  };
  const first = await openWindow(host, main.bridge, firstAuth);
  expect(getCalls).toBe(1);
  const second = await openWindow(host, main.openWindow("window-2"), bus.api());
  const pair: Pair = {
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
  };
  pairs.push(pair);

  const newer = signedInSnapshot("account-b-token", PROFILE_B);
  const newerGeneration = session.beginCredentialSet(newer);
  if (!session.setVerified(newer, newerGeneration)) {
    throw new Error("main did not accept the newer session fixture");
  }
  await vi.waitFor(() => {
    expect(windowFace(first).userId).toBe("user-2");
    expect(windowFace(second).userId).toBe("user-2");
  });

  const staleProjectionConsumed = Promise.withResolvers<void>();
  const staleProjection: DesktopAuthProjection = {
    ...initial,
    established: true,
    get attempt() {
      staleProjectionConsumed.resolve();
      return null;
    },
  };
  staleGet.resolve(staleProjection);
  await staleProjectionConsumed.promise;

  return pair;
}

async function snapshotOf(pair: Pair): Promise<SwitchSnapshot> {
  const face = windowFace(pair.first);
  return {
    windowStatus: face.status,
    windowUserId: face.userId,
    firstUserId: windowFace(pair.first).userId,
    secondUserId: windowFace(pair.second).userId,
    principal: browserPrincipal(pair.session),
    tray: trayUserId(pair.session),
    fileUserId: await credentialsUser(pair.file.environment),
    accountA: await accountPresent(pair.main, "user-1"),
    accountB: await accountPresent(pair.main, "user-2"),
    sessionToken: pair.session.get().token,
    stagingA: localStorage.getItem(worktreeIntentStagingKey("user-1")),
  };
}

interface OfflineEnd {
  readonly sessionStatus: string;
  readonly profileUserId: string | null;
  readonly recordsA: boolean;
  readonly fileUserId: string | null;
}

async function lateWindowSignsOutOfflineA(): Promise<OfflineEnd> {
  restoreFetch();
  restoreFetch = installFetch(() => Promise.reject(new Error("offline")));
  const host = makeHost();
  const file = await bindFile(host, false);
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  const session = new DesktopAuthSession();
  const generation = session.beginSet();
  session.setLocal(
    {
      status: "unverified",
      token: "account-a-token",
      profile: PROFILE_A,
      credentialVersion: 0,
    },
    generation,
  );
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session);
  const secondBridge = main.openWindow("window-2");
  const first = await openWindow(host, main.bridge, bus.api());
  const second = await openWindow(host, secondBridge, bus.api());
  const pair: Pair = {
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
  };
  pairs.push(pair);
  const dispose = registerDesktopStateRemovalIpc(pair);
  try {
    await vi.waitFor(() => {
      expect(windowFace(first).userId).toBe("user-1");
      expect(windowFace(second).userId).toBe("user-1");
    });
    first.unmount();
    await second.service.signOut();
    await vi.waitFor(async () => {
      expect(session.get().status).toBe("signed-out");
      expect(await accountPresent(main, "user-1")).toBe(false);
    });
    return {
      sessionStatus: session.get().status,
      profileUserId: session.get().profile?.userId ?? null,
      recordsA: await accountPresent(main, "user-1"),
      fileUserId: await credentialsUser(file.environment),
    };
  } finally {
    dispose();
  }
}

interface PendingA2RemovalOutcome {
  readonly sessionToken: string | null;
  readonly firstUserId: string | null;
  readonly secondUserId: string | null;
  readonly admissionId: number;
  readonly previousAdmissionId: number;
  readonly surfaceA2: unknown;
  readonly surfaceB: unknown;
}

async function pendingA2AfterRemoval(): Promise<PendingA2RemovalOutcome> {
  const built = await openHeldLane();
  built.hold.left = 0;
  const first = await openWindow(built.host, built.bridge, built.bus.api());
  const second = await openWindow(built.host, built.second, built.bus.api());
  const previousAdmissionId = built.admissions.current().admissionId;
  built.bus.holdTokens.add("account-a2-token");
  built.hold.left = 1;
  const blocking = built.bridge.saveConfirmed({
    requestId: "hold-before-pending-a2",
    id: { key: SURFACE, accountId: "user-1" },
    value: surfacePick("old-a1-write"),
    admissionId: previousAdmissionId,
    baseRevision: built.revision,
  });
  try {
    await vi.waitFor(() => {
      expect(built.hold.held).toBe(1);
    });
    await built.file.store.deleteIfAccount("user-1");
    await beginSignIn(first, built.host, "account-a2-token");
    await waitUntilHeld(built.bus, first, "account-a2-token");

    releaseHold(built.hold);
    await blocking;
    await built.service.flush();
    await vi.waitFor(async () => {
      expect(await readDirectorySurface(built.directory, "user-1")).toBeNull();
    });

    built.bus.releaseHolds();
    await waitInflight(built.bus);
    await vi.waitFor(() => {
      expect(built.session.get().token).toBe("account-a2-token");
      expect(windowFace(first).userId).toBe("user-1");
      expect(windowFace(second).userId).toBe("user-1");
    });
    act(() => {
      first.surface.useSurfaceHostSelectionStore
        .getState()
        .setSelection("surface", "fresh-a2-pick");
    });
    await vi.waitFor(async () => {
      expect(await readDirectorySurface(built.directory, "user-1")).toEqual(
        surfacePick("fresh-a2-pick"),
      );
    });

    return {
      sessionToken: built.session.get().token,
      firstUserId: windowFace(first).userId,
      secondUserId: windowFace(second).userId,
      admissionId: built.admissions.current().admissionId,
      previousAdmissionId,
      surfaceA2: await readDirectorySurface(built.directory, "user-1"),
      surfaceB: await readDirectorySurface(built.directory, "user-2"),
    };
  } finally {
    if (built.hold.release !== null) releaseHold(built.hold);
    built.bus.releaseHolds();
    first.unmount();
    second.unmount();
    built.disposeRemovalIpc();
  }
}

interface RotationEnd {
  readonly status: string;
  readonly fileUserId: string | null;
  readonly recordsA: boolean;
  readonly windowStatus: string;
  readonly principal: string | null;
}

async function rotatedBearerSignOut(): Promise<RotationEnd> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, true);
  const dispose = registerDesktopStateRemovalIpc(pair);
  await pair.file.store.signIn(
    { token: "account-a2-token", refreshToken: "account-a2-refresh" },
    ACCOUNT_A,
  );
  try {
    await vi.waitFor(() => {
      expect(pair.session.get().token).toBe("account-a2-token");
    });
    await pair.first.service.signOut();
    await vi.waitFor(async () => {
      expect(await credentialsUser(pair.file.environment)).toBeNull();
      expect(await accountPresent(pair.main, "user-1")).toBe(false);
      expect(windowFace(pair.first).status).toBe("signed-out");
    });
    return {
      status: pair.session.get().status,
      fileUserId: await credentialsUser(pair.file.environment),
      recordsA: await accountPresent(pair.main, "user-1"),
      windowStatus: windowFace(pair.first).status,
      principal: browserPrincipal(pair.session),
    };
  } finally {
    dispose();
  }
}
