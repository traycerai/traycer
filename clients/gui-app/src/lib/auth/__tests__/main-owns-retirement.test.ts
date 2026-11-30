import { mkdtempSync, rmSync, watch } from "node:fs";
import { readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import type { TokenRotateResult } from "@traycer-clients/shared/platform/runner-host";
import { authenticatedUserResponseRecordV100 } from "@traycer/protocol/auth/registry";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import type {
  FileTokenStore,
  WatchImpl,
} from "../../../../../desktop/src/electron-main/auth/file-token-store";
import { sandboxHome } from "../../../../../desktop/src/electron-main/__tests__/sandbox-home";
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
import { ACCOUNT_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  DesktopStateTestBridge,
  DesktopStateTestMain,
  freshAccountRecords,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import type {
  DesktopAuthPresentation,
  DesktopAuthSessionRefusalReason,
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
} from "@/lib/windows/types";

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

type WatchListener = (event: string, filename: string | Buffer | null) => void;

interface WatchCapture {
  listener: WatchListener | null;
}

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
  api(): WindowAuthSession;
}

interface WindowAuthSession {
  get(): Promise<DesktopAuthSessionSnapshot>;
  set(
    snapshot: DesktopAuthSessionSnapshot,
  ): Promise<DesktopAuthSessionSetResult | { readonly outcome: "superseded" }>;
  setPresentation(presentation: DesktopAuthPresentation): Promise<void>;
  onChange(handler: (snapshot: DesktopAuthSessionSnapshot) => void): {
    dispose(): void;
  };
  onPresentation(handler: (presentation: DesktopAuthPresentation) => void): {
    dispose(): void;
  };
  onAccountRetired(handler: (accountId: string) => void): {
    dispose(): void;
  };
}

interface OpenedWindow {
  readonly service: AuthService;
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly surface: typeof import("@/stores/host/surface-host-selection-store");
  readonly unmount: () => void;
  hearRetirement(listener: (accountId: string) => void): () => void;
  emitRetirement(accountId: string): void;
}

interface Pair {
  readonly host: MockRunnerHost;
  readonly main: DesktopStateTestMain;
  readonly session: DesktopAuthSession;
  readonly bus: AuthBus;
  readonly first: OpenedWindow;
  readonly second: OpenedWindow;
  readonly file: FileBinding;
  readonly bridges: readonly DesktopStateTestBridge[];
}

interface FileBinding {
  readonly environment: string;
  readonly store: FileTokenStore;
  readonly capture: WatchCapture;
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

function createBus(
  session: DesktopAuthSession,
  onAccountRetired: (handler: (accountId: string) => void) => () => void,
): AuthBus {
  const changeHandlers = new Set<
    (snapshot: DesktopAuthSessionSnapshot) => void
  >();
  const presentationHandlers = new Set<
    (presentation: DesktopAuthPresentation) => void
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
    setPresentation: (presentation) => {
      for (const handler of presentationHandlers) handler(presentation);
      return Promise.resolve();
    },
    onChange: (handler) => {
      changeHandlers.add(handler);
      return { dispose: () => changeHandlers.delete(handler) };
    },
    onPresentation: (handler) => {
      presentationHandlers.add(handler);
      return { dispose: () => presentationHandlers.delete(handler) };
    },
    onAccountRetired: (handler) => ({
      dispose: onAccountRetired(handler),
    }),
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
    api,
  };
}

function recordingWatch(capture: WatchCapture): WatchImpl {
  return (dir, listener) => {
    capture.listener = listener;
    return watch(dir, () => undefined);
  };
}

function pokeCredentials(capture: WatchCapture): void {
  const listener = capture.listener;
  if (listener === null) {
    throw new Error("credentials watcher was not installed");
  }
  listener("rename", "credentials");
}

async function openFileStore(
  environment: string,
  capture: WatchCapture,
): Promise<FileTokenStore> {
  const loaded =
    await import("../../../../../desktop/src/electron-main/auth/file-token-store");
  const store = new loaded.FileTokenStore({
    environment,
    authnBaseUrl: "http://localhost:5005",
    watchImpl: recordingWatch(capture),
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
  host.tokenStore.consumeCredentialRemoval = () =>
    store.consumeCredentialRemoval();
  host.tokenStore.subscribe = (listener) => {
    const stop = store.subscribe((change) => {
      if (gate.open) listener(change);
    });
    return { dispose: stop };
  };
}

async function bindFile(host: MockRunnerHost): Promise<FileBinding> {
  const environment = nextEnvironment();
  const capture: WatchCapture = { listener: null };
  const gate: NotifyGate = { open: true };
  const store = await openFileStore(environment, capture);
  attachFileStore(host, store, gate);
  return { environment, store, capture, gate };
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
    emitRetirement: (accountId) =>
      retirement.emitNamedAccountRetirement(accountId),
  };
}

async function bootPair(
  token: string,
  identity: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  },
  profile: DesktopAuthSessionSnapshot["profile"],
): Promise<Pair> {
  const host = makeHost();
  const file = await bindFile(host);
  await host.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    identity,
  );
  const session = new DesktopAuthSession();
  session.set(signedInSnapshot(token, profile));
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session, (handler) => main.onAccountRetired(handler));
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
    bridges: [main.bridge, secondBridge],
  };
  pairs.push(pair);
  await vi.waitFor(() => {
    expect(session.get().verified).toBe(true);
    expect(windowFace(first).userId).toBe(profile?.userId ?? null);
    expect(windowFace(second).userId).toBe(profile?.userId ?? null);
  });
  return pair;
}

async function bootOnA(): Promise<Pair> {
  return bootPair("account-a-token", ACCOUNT_A, PROFILE_A);
}

async function bootOnB(): Promise<Pair> {
  return bootPair("account-b-token", ACCOUNT_B, PROFILE_B);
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

async function surfaceValue(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<unknown> {
  await main.flush();
  const loaded = await freshAccountRecords(main, accountId);
  return loaded?.records[SURFACE]?.value ?? null;
}

function retireCount(bridges: readonly DesktopStateTestBridge[]): number {
  let count = 0;
  for (const bridge of bridges) count += bridge.retireCalls.length;
  return count;
}

function mismatchRotate(): TokenRotateResult {
  return {
    outcome: "user-mismatch",
    pair: {
      token: "account-b-token",
      refreshToken: "account-b-refresh",
      savedAt: "2026-11-30T00:00:00.000Z",
      user: ACCOUNT_B,
    },
    rejection: null,
    diskPressure: null,
  };
}

async function replaceFileWithB(pair: Pair): Promise<void> {
  pair.file.gate.open = false;
  await pair.file.store.signIn(
    { token: "account-b-token", refreshToken: "account-b-refresh" },
    ACCOUNT_B,
  );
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
    "2. signing out a held A save never commits A over B",
    async () => {
      const pair = await bootOnB();
      pair.bus.holdTokens.add("fresh-a-token");
      await beginSignIn(pair.first, pair.host, "fresh-a-token");
      await waitUntilHeld(pair.bus, pair.first, "fresh-a-token");
      await pair.first.service.signOut();
      pair.bus.releaseHolds();
      await waitInflight(pair.bus);
      expect(pair.session.get().token).toBe("account-b-token");
      expect(browserPrincipal(pair.session)).toBe("user-2");
      expect(trayUserId(pair.session)).toBe("user-2");
      expect(windowFace(pair.first).userId).toBe("user-2");
      expect(windowFace(pair.second).userId).toBe("user-2");
      expect(await credentialsUser(pair.file.environment)).toBe("user-2");
      expect(await accountPresent(pair.main, "user-2")).toBe(true);
      expect(await accountPresent(pair.main, "user-1")).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "3. an old admission write cannot survive the queued retirement of A1",
    async () => {
      const observed = await runQueuedRetirement();
      expect(observed.surface).toBeNull();
      expect(observed.admissionId).toBeGreaterThan(observed.admittedId);
      expect(observed.sessionStatus).toBe("signed-in");
      expect(observed.sessionUserId).toBe("user-1");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "4. an outside delete after a provisional A boot retires A without a window predecessor",
    async () => {
      const pair = await bootProvisionalA();
      await unlink(cliCredentialsPath(pair.file.environment));
      pokeCredentials(pair.file.capture);
      await vi.waitFor(() => {
        expect(windowFace(pair.first).status).toBe("signed-out");
      });
      expect(pair.session.get().status).toBe("signed-out");
      expect(pair.session.get().profile).toBeNull();
      expect(browserPrincipal(pair.session)).toBeNull();
      expect(trayUserId(pair.session)).toBeNull();
      expect(await accountPresent(pair.main, "user-1")).toBe(false);
      expect(await credentialsUser(pair.file.environment)).toBeNull();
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
      expect(web.status).toBe("signed-out");
      expect(web.heard).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "6. adopting B beside retired(B) keeps A's staged intent and drops B by name",
    async () => {
      const pair = await bootOnA();
      const keyA = stage("user-1", "staged-a");
      const keyB = stage("user-2", "staged-b");
      act(() => {
        pair.first.auth.useAuthStore
          .getState()
          .setSignedIn(PROFILE_B, { userId: "user-2", username: "user-2" }, []);
        pair.first.emitRetirement("user-2");
      });
      expect(localStorage.getItem(keyA)).toBe("staged-a");
      expect(localStorage.getItem(keyB)).toBeNull();
      expect(windowFace(pair.second).userId).toBe("user-1");
      expect(await accountPresent(pair.main, "user-1")).toBe(true);
      expect(browserPrincipal(pair.session)).toBe("user-1");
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
      expect(watcher.windowUserId).toBe(rotated.windowUserId);
      expect(watcher.accountA).toBe(rotated.accountA);
      expect(watcher.principal).toBe(rotated.principal);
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
      expect(ended.sentVersions).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "10. a released null read does not wipe A2's pick",
    async () => {
      const pick = await releaseNullReadAfterA2Pick();
      expect(pick).toEqual(surfacePick("a2-pick"));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "11. closing the acting window restores the sibling, and a late end does not clear a newer attempt",
    async () => {
      const faces = await closeMidAttempt();
      expect(faces.afterStart).toBe("signing-in");
      expect(faces.afterClose).toBe("signed-in");
      expect(faces.afterLateEnd).toBe("signing-in");
      expect(faces.staging).toBe("staged-close");
      expect(faces.recordsA).toBe(true);
      expect(faces.retireCalls).toBe(0);
      expect(faces.principal).toBe("user-1");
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
      expect(rotated.principal).toBe("user-2");
      expect(rotated.fileUserId).toBe("user-2");
      expect(rotated.windowStatus).toBe("signed-in");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A1. a pending A2 set still commits after A1 is removed",
    async () => {
      const token = await pendingA2AfterRemoval();
      expect(token).toBe("account-a2-token");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A2. a deleted rotate while the file still holds A retires nothing",
    async () => {
      const kept = await deletedRotateKeepsA();
      expect(kept.recordsA).toBe(true);
      expect(kept.sessionStatus).toBe("signed-in");
      expect(kept.fileUserId).toBe("user-1");
      expect(kept.windowUserId).toBe("user-1");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A2b. a logout and re-entry that the watcher reads as present retires nothing",
    async () => {
      const kept = await coalescedReentryKeepsA();
      expect(kept).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A3. a deleteIfToken undo leaves A's saved picks",
    async () => {
      const surface = await undoLeavesAPicks();
      expect(surface).toEqual(surfacePick("saved-a"));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A3b. a same-session rotation then an explicit sign-out retires A",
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

  it(
    "A4. a held get of A cannot overwrite a newer B",
    async () => {
      const face = await heldReadOfACannotOverwriteB();
      expect(face.userId).toBe("user-2");
      expect(face.status).toBe("signed-in");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A4b. an attempt end restores committed A for a window with no live context",
    async () => {
      const restored = await attemptEndRestoresJoiner();
      expect(restored.userId).toBe("user-1");
      expect(restored.status).toBe("signed-in");
      expect(restored.principal).toBe("user-1");
      expect(restored.recordsA).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );
});

async function heldSetSignOutOfB(): Promise<void> {
  const pair = await bootOnA();
  pair.bus.holdTokens.add("fresh-a-token");
  await beginSignIn(pair.first, pair.host, "fresh-a-token");
  await waitUntilHeld(pair.bus, pair.first, "fresh-a-token");
  await signInAs(pair.second, pair.host, "account-b-token");
  pair.bus.emitInbound(signedInSnapshot("account-b-token", PROFILE_B));
  await vi.waitFor(() => {
    expect(windowFace(pair.first).userId).toBe("user-2");
  });
  pair.bus.releaseHolds();
  await waitInflight(pair.bus);
  await pair.first.service.signOut();
  expect(browserPrincipal(pair.session)).toBeNull();
  expect(pair.session.get().status).toBe("signed-out");
  expect(trayUserId(pair.session)).toBeNull();
  expect(windowFace(pair.first).status).toBe("signed-out");
  expect(windowFace(pair.second).status).toBe("signed-out");
  expect(await accountPresent(pair.main, "user-2")).toBe(false);
  expect(await accountPresent(pair.main, "user-1")).toBe(true);
  expect(await credentialsUser(pair.file.environment)).toBeNull();
}

async function signOutOfAWhileFileHoldsB(): Promise<void> {
  const pair = await bootOnA();
  await replaceFileWithB(pair);
  await pair.first.service.signOut();
  expect(await credentialsUser(pair.file.environment)).toBe("user-2");
  expect(windowFace(pair.first).status).toBe("signed-in");
  expect(windowFace(pair.first).userId).toBe("user-2");
  expect(windowFace(pair.second).userId).toBe("user-2");
  expect(browserPrincipal(pair.session)).toBe("user-2");
  expect(trayUserId(pair.session)).toBe("user-2");
  expect(pair.session.get().token).toBe("account-b-token");
  expect(await accountPresent(pair.main, "user-2")).toBe(true);
  expect(await accountPresent(pair.main, "user-1")).toBe(true);
}

interface LaneObservation {
  readonly surface: unknown;
  readonly admissionId: number;
  readonly admittedId: number;
  readonly sessionStatus: string;
  readonly sessionUserId: string | null;
}

async function runQueuedRetirement(): Promise<LaneObservation> {
  const built = await openHeldLane();
  const blocking = built.bridge.saveConfirmed({
    requestId: "lane-hold",
    id: { key: SURFACE, accountId: "user-1" },
    value: surfacePick("lane-hold"),
    admissionId: built.admissions.current().admissionId,
    baseRevision: built.revision,
  });
  await vi.waitFor(() => {
    expect(built.hold.held).toBe(1);
  });
  const retiring = built.bridge.retireAccount({
    requestId: "retire-a1",
    accountId: "user-1",
    credentialVersion: built.session.get().credentialVersion,
  });
  built.session.set(signedInSnapshot("account-a2-token", PROFILE_A));
  const admittedId = built.admissions.current().admissionId;
  releaseHold(built.hold);
  await blocking;
  await retiring;
  await built.bridge.loadAccount(accountLoad("reload-a2", admittedId));
  // A1's retirement renewed the admission, so this write names the admission
  // from before it. The refusal is the write not landing.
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
  };
}

interface HeldLane {
  readonly directory: string;
  readonly service: DesktopStateService;
  readonly admissions: DesktopStateAdmissions;
  readonly session: DesktopAuthSession;
  readonly bridge: DesktopStateTestBridge;
  readonly second: DesktopStateTestBridge;
  readonly hold: WriteHold;
  readonly revision: number;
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
  bridge.credentialSession = sessionCredential(session);
  second.credentialSession = sessionCredential(session);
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
  await service.flush();
  hold.left = 1;
  return {
    directory,
    service,
    admissions,
    session,
    bridge,
    second,
    hold,
    revision: seeded.record.revision,
  };
}

function sessionCredential(session: DesktopAuthSession): {
  retireCredential(accountId: string, credentialVersion: number): boolean;
  endRemovedToken(accountId: string, token: string): boolean;
  fencePendingToken(token: string): void;
  liveToken(): string | null;
  liveAccount(): string | null;
} {
  return {
    retireCredential: (accountId, credentialVersion) =>
      session.retireCredential(accountId, credentialVersion),
    endRemovedToken: (accountId, token) =>
      session.endRemovedToken(accountId, token),
    fencePendingToken: (token) => {
      session.fencePendingToken(token);
    },
    liveToken: () => session.get().token,
    liveAccount: () => session.get().profile?.userId ?? null,
  };
}

async function bootProvisionalA(): Promise<Pair> {
  const host = makeHost();
  const file = await bindFile(host);
  seedProvisional(host, "user-1");
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  const session = new DesktopAuthSession();
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session, (handler) => main.onAccountRetired(handler));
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
    bridges: [main.bridge, secondBridge],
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
}

async function throwingSignOut(desktop: boolean): Promise<ThrowOutcome> {
  const host = makeHost();
  const file = desktop ? await bindFile(host) : null;
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  const opened = await openThrowingWindow(host, file);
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
  await opened.service.signOut().then(
    () => undefined,
    () => undefined,
  );
  stopThrow();
  stopHear();
  restoreRemove();
  restoreRemove = () => undefined;
  return {
    status: windowFace(opened).status,
    heard: heard.length > 0,
  };
}

async function openThrowingWindow(
  host: MockRunnerHost,
  file: FileBinding | null,
): Promise<OpenedWindow> {
  if (file === null) return openWebWindow(host);
  const session = new DesktopAuthSession();
  session.set(signedInSnapshot("account-a-token", PROFILE_A));
  const main = await DesktopStateTestMain.createWithSession(session);
  await seedDistinct(main, "user-1", "saved-a");
  await seedDistinct(main, "user-2", "saved-b");
  const bus = createBus(session, (handler) => main.onAccountRetired(handler));
  const first = await openWindow(host, main.bridge, bus.api());
  const second = await openWindow(
    host,
    main.openWindow("window-throw"),
    bus.api(),
  );
  pairs.push({
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
    bridges: [main.bridge],
  });
  return first;
}

interface SwitchSnapshot {
  readonly windowStatus: string;
  readonly windowUserId: string | null;
  readonly principal: string | null;
  readonly tray: string | null;
  readonly fileUserId: string | null;
  readonly accountA: boolean;
  readonly accountB: boolean;
  readonly sessionToken: string | null;
}

async function switchByWatcher(): Promise<SwitchSnapshot> {
  const pair = await bootOnA();
  await replaceFileWithB(pair);
  pair.file.gate.open = true;
  pokeCredentials(pair.file.capture);
  await vi.waitFor(() => {
    expect(windowFace(pair.first).userId).toBe("user-2");
  });
  return snapshotOf(pair);
}

async function switchByRotate(): Promise<SwitchSnapshot> {
  const pair = await bootOnA();
  await replaceFileWithB(pair);
  restoreFetch();
  restoreFetch = installRejectingFetch("account-a-token");
  pair.host.tokenStore.rotate = () => Promise.resolve(mismatchRotate());
  await pair.first.service.fetchAuthenticatedUser().then(
    () => undefined,
    () => undefined,
  );
  return snapshotOf(pair);
}

async function snapshotOf(pair: Pair): Promise<SwitchSnapshot> {
  const face = windowFace(pair.first);
  return {
    windowStatus: face.status,
    windowUserId: face.userId,
    principal: browserPrincipal(pair.session),
    tray: trayUserId(pair.session),
    fileUserId: await credentialsUser(pair.file.environment),
    accountA: await accountPresent(pair.main, "user-1"),
    accountB: await accountPresent(pair.main, "user-2"),
    sessionToken: pair.session.get().token,
  };
}

interface OfflineEnd {
  readonly sessionStatus: string;
  readonly profileUserId: string | null;
  readonly recordsA: boolean;
  readonly fileUserId: string | null;
  readonly sentVersions: readonly number[];
}

async function lateWindowSignsOutOfflineA(): Promise<OfflineEnd> {
  restoreFetch();
  restoreFetch = installFetch(() => Promise.reject(new Error("offline")));
  const host = makeHost();
  const file = await bindFile(host);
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
  const bus = createBus(session, (handler) => main.onAccountRetired(handler));
  const sentVersions: number[] = [];
  const secondBridge = main.openWindow("window-2");
  rememberVersions(secondBridge, sentVersions);
  const first = await openWindow(host, main.bridge, bus.api());
  const second = await openWindow(host, secondBridge, bus.api());
  pairs.push({
    host,
    main,
    session,
    bus,
    first,
    second,
    file,
    bridges: [main.bridge, secondBridge],
  });
  await vi.waitFor(() => {
    expect(windowFace(first).userId).toBe("user-1");
    expect(windowFace(second).userId).toBe("user-1");
  });
  first.unmount();
  await second.service.signOut();
  return {
    sessionStatus: session.get().status,
    profileUserId: session.get().profile?.userId ?? null,
    recordsA: await accountPresent(main, "user-1"),
    fileUserId: await credentialsUser(file.environment),
    sentVersions,
  };
}

function rememberVersions(
  bridge: DesktopStateTestBridge,
  sentVersions: number[],
): void {
  const retireAccount = bridge.retireAccount.bind(bridge);
  bridge.retireAccount = (request) => {
    sentVersions.push(request.credentialVersion);
    return retireAccount(request);
  };
}

async function releaseNullReadAfterA2Pick(): Promise<unknown> {
  const pair = await bootOnA();
  const waiting: Array<(value: null) => void> = [];
  let holdReads = false;
  const realGet = pair.host.tokenStore.get.bind(pair.host.tokenStore);
  pair.host.tokenStore.get = () => {
    if (!holdReads) return realGet();
    return new Promise((resolve) => {
      waiting.push(resolve);
    });
  };
  holdReads = true;
  pokeCredentials(pair.file.capture);
  await vi.waitFor(() => {
    expect(waiting.length).toBeGreaterThan(0);
  });
  await pair.first.service.signOut();
  await signInAs(pair.first, pair.host, "account-a2-token");
  act(() => {
    pair.first.surface.useSurfaceHostSelectionStore
      .getState()
      .setSelection("surface", "a2-pick");
  });
  await vi.waitFor(async () => {
    expect(await surfaceValue(pair.main, "user-1")).toEqual(
      surfacePick("a2-pick"),
    );
  });
  const before = retireCount(pair.bridges);
  holdReads = false;
  releaseWaiting(waiting);
  let nullReads = 8;
  const liveGet = pair.host.tokenStore.get.bind(pair.host.tokenStore);
  pair.host.tokenStore.get = () => {
    if (nullReads > 0) {
      nullReads -= 1;
      return Promise.resolve(null);
    }
    return liveGet();
  };
  pokeCredentials(pair.file.capture);
  await vi.waitFor(() => {
    expect(retireCount(pair.bridges)).toBeGreaterThan(before);
  });
  await pair.main.flush();
  return surfaceValue(pair.main, "user-1");
}

function settleFirst<T>(
  releases: ReadonlyArray<(value: T) => void>,
  value: T,
): void {
  for (const release of releases) {
    release(value);
    return;
  }
  throw new Error("held reply was not captured");
}

function firstRelease<T>(
  releases: ReadonlyArray<(value: T) => void>,
): (value: T) => void {
  for (const release of releases) return release;
  throw new Error("credentials read was not held");
}

function releaseWaiting(waiting: Array<(value: null) => void>): void {
  const pending = waiting.splice(0);
  for (const resolve of pending) resolve(null);
}

interface CloseFaces {
  readonly afterStart: string;
  readonly afterClose: string;
  readonly afterLateEnd: string;
  readonly staging: string | null;
  readonly recordsA: boolean;
  readonly retireCalls: number;
  readonly principal: string | null;
}

async function closeMidAttempt(): Promise<CloseFaces> {
  const pair = await bootOnA();
  const stagingKey = stage("user-1", "staged-close");
  const startReleases: Array<(value: null) => void> = [];
  pair.host.deviceFlow.start = () =>
    new Promise((resolve) => {
      startReleases.push(resolve);
    });
  const pending = pair.first.service.signIn();
  void pending.then(
    () => undefined,
    () => undefined,
  );
  await pair.bus.api().setPresentation({ kind: "signing-in" });
  const afterStart = windowFace(pair.second).status;
  pair.first.unmount();
  const afterClose = windowFace(pair.second).status;
  await pair.bus.api().setPresentation({ kind: "attempt-failed" });
  const afterLateEnd = windowFace(pair.second).status;
  settleFirst(startReleases, null);
  return {
    afterStart,
    afterClose,
    afterLateEnd,
    staging: localStorage.getItem(stagingKey),
    recordsA: await accountPresent(pair.main, "user-1"),
    retireCalls: retireCount(pair.bridges),
    principal: browserPrincipal(pair.session),
  };
}

async function pendingA2AfterRemoval(): Promise<string | null> {
  const pair = await bootOnA();
  pair.bus.holdTokens.add("account-a2-token");
  await beginSignIn(pair.first, pair.host, "account-a2-token");
  await waitUntilHeld(pair.bus, pair.first, "account-a2-token");
  await pair.first.service.signOut();
  pair.bus.releaseHolds();
  await waitInflight(pair.bus);
  return pair.session.get().token;
}

function deletedRotate(): TokenRotateResult {
  return {
    outcome: "deleted",
    pair: null,
    rejection: null,
    diskPressure: null,
  };
}

interface KeptFile {
  readonly recordsA: boolean;
  readonly sessionStatus: string;
  readonly fileUserId: string | null;
  readonly windowUserId: string | null;
}

async function deletedRotateKeepsA(): Promise<KeptFile> {
  const pair = await bootOnA();
  restoreFetch();
  restoreFetch = installRejectingFetch("account-a-token");
  pair.host.tokenStore.rotate = () => Promise.resolve(deletedRotate());
  await pair.first.service.fetchAuthenticatedUser().then(
    () => undefined,
    () => undefined,
  );
  return {
    recordsA: await accountPresent(pair.main, "user-1"),
    sessionStatus: pair.session.get().status,
    fileUserId: await credentialsUser(pair.file.environment),
    windowUserId: windowFace(pair.first).userId,
  };
}

async function coalescedReentryKeepsA(): Promise<boolean> {
  const pair = await bootOnA();
  pair.file.gate.open = false;
  await unlink(cliCredentialsPath(pair.file.environment));
  await pair.file.store.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    ACCOUNT_A,
  );
  pair.file.gate.open = true;
  pokeCredentials(pair.file.capture);
  await vi.waitFor(() => {
    expect(windowFace(pair.first).status).toBe("signed-in");
    expect(windowFace(pair.first).userId).toBe("user-1");
  });
  const records = await accountPresent(pair.main, "user-1");
  const fileUser = await credentialsUser(pair.file.environment);
  const sessionToken = pair.session.get().token;
  return records && fileUser === "user-1" && sessionToken === "account-a-token";
}

async function undoLeavesAPicks(): Promise<unknown> {
  const pair = await bootOnA();
  await pair.file.store.deleteIfToken("account-a-token");
  pokeCredentials(pair.file.capture);
  await vi.waitFor(() => {
    expect(windowFace(pair.first).status).toBe("signed-out");
  });
  return surfaceValue(pair.main, "user-1");
}

interface RotationEnd {
  readonly status: string;
  readonly fileUserId: string | null;
  readonly recordsA: boolean;
  readonly windowStatus: string;
  readonly principal: string | null;
}

async function rotatedBearerSignOut(): Promise<RotationEnd> {
  const pair = await bootOnA();
  pair.file.gate.open = false;
  await pair.file.store.signIn(
    { token: "account-a2-token", refreshToken: "account-a2-refresh" },
    ACCOUNT_A,
  );
  pair.file.gate.open = true;
  await pair.first.service.signOut();
  return {
    status: pair.session.get().status,
    fileUserId: await credentialsUser(pair.file.environment),
    recordsA: await accountPresent(pair.main, "user-1"),
    windowStatus: windowFace(pair.first).status,
    principal: browserPrincipal(pair.session),
  };
}

async function heldReadOfACannotOverwriteB(): Promise<WindowFace> {
  const pair = await bootOnA();
  const realGet = pair.host.tokenStore.get.bind(pair.host.tokenStore);
  const captured = await realGet();
  const releases: Array<(value: typeof captured) => void> = [];
  let held = false;
  pair.host.tokenStore.get = () => {
    if (held) return realGet();
    held = true;
    return new Promise((resolve) => {
      releases.push(resolve);
    });
  };
  pokeCredentials(pair.file.capture);
  await vi.waitFor(() => {
    expect(releases.length).toBeGreaterThan(0);
  });
  await signInAs(pair.second, pair.host, "account-b-token");
  await vi.waitFor(() => {
    expect(windowFace(pair.first).userId).toBe("user-2");
  });
  const release = firstRelease(releases);
  const seen = { count: 0 };
  const currentFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    seen.count += 1;
    return currentFetch(input, init);
  };
  release(captured);
  await vi.waitFor(() => {
    expect(seen.count).toBeGreaterThan(0);
  });
  globalThis.fetch = currentFetch;
  return windowFace(pair.first);
}

interface JoinerFace {
  readonly userId: string | null;
  readonly status: string;
  readonly principal: string | null;
  readonly recordsA: boolean;
}

async function attemptEndRestoresJoiner(): Promise<JoinerFace> {
  const pair = await bootOnA();
  act(() => {
    pair.second.auth.useAuthStore.getState().setSignedOutUnclassified();
  });
  await pair.bus.api().setPresentation({ kind: "signing-in" });
  await pair.bus.api().setPresentation({ kind: "attempt-failed" });
  return {
    userId: windowFace(pair.second).userId,
    status: windowFace(pair.second).status,
    principal: browserPrincipal(pair.session),
    recordsA: await accountPresent(pair.main, "user-1"),
  };
}
