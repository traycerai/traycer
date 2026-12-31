import { registerLocalAuthSessionRestore } from "../../../../../desktop/src/electron-main/ipc/local-auth-session";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  DesktopLocalAuthSessionExpected,
  DesktopLocalAuthSessionRestoreResult,
} from "@/lib/windows/types";
import type { IpcMainInvokeEvent } from "electron";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  AccountCredentialDeletion,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";
import { authenticatedUserResponseRecordV100 } from "@traycer/protocol/auth/registry";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { inspectCredentialsFile } from "@traycer/protocol/config/credentials";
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
import { registerAuthSessionIpc } from "../../../../../desktop/src/electron-main/ipc/auth-session-ipc";
import {
  registerDeviceFlowIpc,
  type DeviceFlowInvokeEvent,
} from "../../../../../desktop/src/electron-main/ipc/device-flow-ipc";
import {
  createSigningKey,
  jwksResponse,
  type BearerSigningKey,
  userBearerClaims,
} from "../../../../../desktop/src/electron-main/auth/__tests__/jws-fixture";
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
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { worktreeIntentStagingKey } from "@/lib/persist";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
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
  DesktopAuthPresentation,
  DesktopAuthSessionRefusalReason,
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
} from "@/lib/windows/types";
import type { DesktopAuthProjection } from "@/lib/windows/types";

export {
  createHash,
  EventEmitter,
  mkdtempSync,
  rmSync,
  unlinkSync,
  watch,
  writeFileSync,
  readFile,
  rm,
  unlink,
  writeFile,
  tmpdir,
  join,
  act,
  cleanup,
  render,
  createElement,
  MockRunnerHost,
  createAuthenticatedUserFixture,
  authenticatedUserResponseRecordV100,
  cliCredentialsPath,
  RunnerHostEvent,
  RunnerHostInvoke,
  DesktopAuthSession,
  sandboxHome,
  registerDesktopStateIpc,
  registerAuthTokenStoreIpc,
  registerAuthSessionIpc,
  registerDeviceFlowIpc,
  createSigningKey,
  jwksResponse,
  userBearerClaims,
  DesktopStateAdmissions,
  DESKTOP_STATE_ROUTES,
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
  worktreeIntentStagingKey,
  ACCOUNT_PREFERENCE_KEYS,
  EMAIL_BUCKETED_ACCOUNT_KEYS,
  DesktopStateTestBridge,
  DesktopStateTestMain,
  freshAccountRecords,
};

export type {
  IpcMainInvokeEvent,
  AuthIdentityValidationResult,
  AccountCredentialDeletion,
  TokenStoreChange,
  FileTokenStore,
  WatchImpl,
  DesktopStateIpcBridge,
  BearerSigningKey,
  DesktopStateFs,
  DesktopStateLogger,
  AuthService,
  WorktreeStagingKey,
  DesktopAccountRetirement,
  DesktopAuthPresentation,
  DesktopAuthSessionRefusalReason,
  DesktopAuthSessionSetResult,
  DesktopAuthSessionSnapshot,
  DesktopAuthProjection,
  DeviceFlowInvokeEvent,
};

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

vi.mock("@sentry/electron/main", () => ({
  addBreadcrumb: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  init: vi.fn(),
}));

export const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
export const SURFACE = "traycer-gui-app:surface-host-selection";
export const STAGING = "traycer-gui-app:worktree-intent-staging";
export const SNAPSHOT_KEY = "traycer.auth.provisionalSession.v1";
export const TEST_TIMEOUT_MS = 30_000;

export const ACCOUNT_A = {
  id: "user-1",
  email: "user-1@example.com",
  name: "user-1 display",
};

export const ACCOUNT_B = {
  id: "user-2",
  email: "user-2@example.com",
  name: "user-2 display",
};

export const ACCOUNT_C = {
  id: "user-3",
  email: "user-3@example.com",
  name: "user-3 display",
};

export const PROFILE_A = {
  userId: "user-1",
  userName: "user-1 display",
  email: "user-1@example.com",
};

export const PROFILE_B = {
  userId: "user-2",
  userName: "user-2 display",
  email: "user-2@example.com",
};

export const quietLogger: DesktopStateLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface NotifyGate {
  open: boolean;
  acceptNotice: ((change: TokenStoreChange) => boolean) | null;
}

export interface WriteHold {
  left: number;
  held: number;
  release: (() => void) | null;
}

export interface HeldVerify {
  readonly token: string;
  readonly userId: string;
  resolve(reason: DesktopAuthSessionRefusalReason | null): void;
}

export interface AuthBus {
  readonly sets: DesktopAuthSessionSnapshot[];
  holdTokens: Set<string>;
  heldCount(): number;
  inflight(): number;
  readonly verificationEvents: EventEmitter;
  releaseHolds(): void;
  emitInbound(snapshot: DesktopAuthSessionSnapshot): void;
  emitAccountRetired(retirement: DesktopAccountRetirement): void;
  useMainTransport(
    get: () => Promise<DesktopAuthProjection>,
    set: (
      snapshot: DesktopAuthSessionSnapshot,
    ) => Promise<
      DesktopAuthSessionSetResult | { readonly outcome: "superseded" }
    >,
  ): void;
  publishProjection(projection: DesktopAuthProjection): void;
  publishPresentation(presentation: DesktopAuthPresentation): void;
  api(): WindowAuthSession;
}

export interface WindowAuthSession {
  get(): Promise<DesktopAuthProjection>;
  restoreLocal?(
    input: DesktopLocalAuthSessionExpected,
  ): Promise<DesktopLocalAuthSessionRestoreResult>;
  set(
    snapshot: DesktopAuthSessionSnapshot,
  ): Promise<DesktopAuthSessionSetResult | { readonly outcome: "superseded" }>;
  onChange(handler: (snapshot: DesktopAuthProjection) => void): {
    dispose(): void;
  };
  onPresentation?(handler: (presentation: DesktopAuthPresentation) => void): {
    dispose(): void;
  };
  onAccountRetired(handler: (retirement: DesktopAccountRetirement) => void): {
    dispose(): void;
  };
}

export interface OpenedWindow {
  readonly service: AuthService;
  readonly auth: typeof import("@/stores/auth/auth-store");
  readonly surface: typeof import("@/stores/host/surface-host-selection-store");
  readonly staging: typeof import("@/stores/worktree/worktree-intent-staging-store");
  readonly unmount: () => void;
}

export interface Pair {
  readonly host: MockRunnerHost;
  readonly main: DesktopStateTestMain;
  readonly session: DesktopAuthSession;
  readonly bus: AuthBus;
  readonly first: OpenedWindow;
  readonly second: OpenedWindow;
  readonly file: FileBinding;
}

export interface FileBinding {
  readonly environment: string;
  readonly store: FileTokenStore;
  readonly gate: NotifyGate;
}

export interface WindowFace {
  readonly status: string;
  readonly userId: string | null;
}

export let homeDir = "";
export let envSeq = 0;
export const pairs: Pair[] = [];
export const stores: FileTokenStore[] = [];
export const directories: string[] = [];
const retirementCleanups: Array<() => void | Promise<void>> = [];
let restoreFetch: () => void = () => undefined;
let restoreRemove: () => void = () => undefined;
export const mutableHarness = {
  get restoreFetch(): () => void {
    return restoreFetch;
  },
  set restoreFetch(value: () => void) {
    restoreFetch = value;
  },
};

export function nextEnvironment(): string {
  envSeq += 1;
  return `fixup7-${String(envSeq)}`;
}

export function makeHost(): MockRunnerHost {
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

export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export function installFetch(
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

export function profileResponse(userId: string): Response {
  return new Response(JSON.stringify(userPayload(userId)), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "x-traycer-user-record-version": "2.0",
    },
  });
}

export function userPayload(userId: string): {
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

export function authorizationOf(init: RequestInit | undefined): string | null {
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

export function userIdForAuthorization(authorization: string | null): string {
  if (authorization === "Bearer account-b-token") return "user-2";
  return "user-1";
}

export function installProfileFetch(): () => void {
  return installFetch((_input, init) =>
    Promise.resolve(
      profileResponse(userIdForAuthorization(authorizationOf(init))),
    ),
  );
}

export function installDeviceFlowFetch(): () => void {
  return installFetch((input) => {
    const url = requestUrl(input);
    if (url.endsWith("/api/v3/auth/device/authorize")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            device_code: "round-six-device-code",
            user_code: "ROUND-SIX",
            verification_uri: "https://traycer.test/device",
            verification_uri_complete:
              "https://traycer.test/device?code=ROUND-SIX",
            expires_in: 600,
            interval: 60,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.endsWith("/api/v3/auth/device/token")) {
      return Promise.resolve(new Response("{}", { status: 428 }));
    }
    return Promise.resolve(profileResponse("user-1"));
  });
}

export function installMainBearerFetch(
  signingKey: BearerSigningKey,
): () => void {
  return installFetch((input, init) => {
    if (requestUrl(input) === "http://localhost:5005/api/jwks") {
      return Promise.resolve(jwksResponse([signingKey.publicJwk]));
    }
    return Promise.resolve(
      profileResponse(userIdForAuthorization(authorizationOf(init))),
    );
  });
}

export function installRejectingFetch(token: string): () => void {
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

export function signedInSnapshot(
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

export function refusalFor(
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

export async function acceptCredentialSet(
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

export function createBus(session: DesktopAuthSession): AuthBus {
  const changeHandlers = new Set<(snapshot: DesktopAuthProjection) => void>();
  const presentationHandlers = new Set<
    (presentation: DesktopAuthPresentation) => void
  >();
  const accountRetiredHandlers = new Set<
    (retirement: DesktopAccountRetirement) => void
  >();
  const holds: HeldVerify[] = [];
  const sets: DesktopAuthSessionSnapshot[] = [];
  const holdTokens = new Set<string>();
  let pendingSets = 0;
  const verificationEvents = new EventEmitter();
  let listenToMainSession = true;
  let mainGet: (() => Promise<DesktopAuthProjection>) | null = null;
  let mainSet:
    | ((
        snapshot: DesktopAuthSessionSnapshot,
      ) => Promise<
        DesktopAuthSessionSetResult | { readonly outcome: "superseded" }
      >)
    | null = null;
  session.on("change", () => {
    if (!listenToMainSession) return;
    const projection = session.getProjection();
    for (const handler of changeHandlers) handler(projection);
  });
  const api = (): WindowAuthSession => ({
    get: () => mainGet?.() ?? Promise.resolve(session.getProjection()),
    set: (snapshot) => {
      sets.push(snapshot);
      pendingSets += 1;
      const pending =
        mainSet?.(snapshot) ??
        acceptCredentialSet(session, snapshot, holds, holdTokens);
      if (holds.length > 0) verificationEvents.emit("held");
      return pending.finally(() => {
        pendingSets -= 1;
        if (pendingSets === 0) verificationEvents.emit("idle");
      });
    },
    onChange: (handler) => {
      changeHandlers.add(handler);
      return { dispose: () => changeHandlers.delete(handler) };
    },
    onPresentation: (handler) => {
      presentationHandlers.add(handler);
      return { dispose: () => presentationHandlers.delete(handler) };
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
    verificationEvents,
    releaseHolds: () => {
      const pending = holds.splice(0);
      for (const hold of pending) hold.resolve(null);
    },
    emitInbound: (snapshot) => {
      for (const handler of changeHandlers) {
        handler({
          ...session.getProjection(),
          ...snapshot,
        });
      }
    },
    emitAccountRetired: (retirement) => {
      for (const handler of accountRetiredHandlers) handler(retirement);
    },
    useMainTransport: (get, set) => {
      listenToMainSession = false;
      mainGet = get;
      mainSet = set;
    },
    publishProjection: (projection) => {
      for (const handler of changeHandlers) handler(projection);
    },
    publishPresentation: (presentation) => {
      for (const handler of presentationHandlers) handler(presentation);
    },
    api,
  };
}

export function recordingWatch(): WatchImpl {
  return (dir) => watch(dir, () => undefined);
}

export async function openFileStore(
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

export function attachFileStore(
  host: MockRunnerHost,
  store: FileTokenStore,
  gate: NotifyGate,
): void {
  host.tokenStore.get = () => store.get();
  host.tokenStore.getSignInStorageLow = () =>
    Promise.resolve(store.getSignInStorageLow());
  host.tokenStore.signIn = (tokens, identity) => store.signIn(tokens, identity);
  host.tokenStore.rotate = (expected) => store.rotate(expected);
  host.tokenStore.delete = (expectedToken) => store.delete(expectedToken);
  host.tokenStore.deleteIfToken = (expectedToken) =>
    store.deleteIfToken(expectedToken);
  host.tokenStore.deleteIfAccount = (accountId, expectedToken) =>
    store.deleteIfAccount(accountId, expectedToken);
  host.tokenStore.cancelPendingSignIn = (accountId, pendingToken) =>
    store.cancelPendingSignIn(accountId, pendingToken);
  Object.assign(host.tokenStore, { retiresAccountsInMain: true });
  host.tokenStore.subscribe = (listener) => {
    const stop = store.subscribe((change) => {
      if (gate.open && gate.acceptNotice?.(change) !== false) listener(change);
    });
    return { dispose: stop };
  };
}

export async function bindFile(
  host: MockRunnerHost,
  realWatcher: boolean,
): Promise<FileBinding> {
  const environment = nextEnvironment();
  const gate: NotifyGate = { open: true, acceptNotice: null };
  const store = await openFileStore(environment, realWatcher);
  attachFileStore(host, store, gate);
  return { environment, store, gate };
}

export function nextCredentialChange(store: FileTokenStore): Promise<void> {
  return nextCredentialStoreChange(store).then(() => undefined);
}

export function nextCredentialStoreChange(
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

export async function removeOutside(pair: Pair): Promise<void> {
  const changed = nextCredentialChange(pair.file.store);
  await unlink(cliCredentialsPath(pair.file.environment));
  await changed;
  await vi.waitFor(() => {
    expect(pair.session.get().status).toBe("signed-out");
  });
}

export function windowFace(window: OpenedWindow): WindowFace {
  const state = window.auth.useAuthStore.getState();
  return {
    status: state.status,
    userId: state.profile?.userId ?? null,
  };
}

export function browserPrincipal(session: DesktopAuthSession): string | null {
  const current = session.get();
  if (!current.verified || current.token === null) return null;
  return current.profile?.userId ?? null;
}

export function trayUserId(session: DesktopAuthSession): string | null {
  const current = session.get();
  if (current.status !== "signed-in") return null;
  return current.profile?.userId ?? null;
}

export function objectField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return null;
  if (!Object.hasOwn(value, key)) return null;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor === undefined ? null : descriptor.value;
}

function hasField(value: unknown, key: string): boolean {
  return (
    typeof value === "object" && value !== null && Object.hasOwn(value, key)
  );
}

export function authSnapshot(
  value: unknown,
): DesktopAuthSessionSnapshot | null {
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
  const identity = { userId, userName, email };
  if (!hasField(profile, "provisionalAvatar")) {
    return { status, token, profile: identity, credentialVersion };
  }
  return {
    status,
    token,
    profile: {
      ...identity,
      provisionalAvatar: provisionalAvatarOf(
        objectField(profile, "provisionalAvatar"),
      ),
    },
    credentialVersion,
  };
}

function provisionalAvatarOf(
  cached: unknown,
): { userName: string; avatarUrl: string | null } | null | undefined {
  if (cached === null) return null;
  const userName = objectField(cached, "userName");
  const avatarUrl = objectField(cached, "avatarUrl");
  if (typeof userName !== "string") return undefined;
  if (avatarUrl !== null && typeof avatarUrl !== "string") return undefined;
  return { userName, avatarUrl };
}

function attemptField(
  value: unknown,
): { attempt: DesktopAuthProjection["attempt"] } | Record<string, never> {
  const attempt = objectField(value, "attempt");
  if (attempt === null)
    return hasField(value, "attempt") ? { attempt: null } : {};
  const attemptOwner = objectField(attempt, "ownerWindowId");
  const attemptId = objectField(attempt, "attemptId");
  if (typeof attemptId !== "string") return {};
  if (attemptOwner !== null && typeof attemptOwner !== "string") return {};
  return { attempt: { ownerWindowId: attemptOwner, attemptId } };
}

/**
 * The projection exactly as the IPC payload carried it: a field the payload
 * dropped stays dropped, so a test cannot pass on main's live session.
 */
export function authProjection(value: unknown): DesktopAuthProjection | null {
  const snapshot = authSnapshot(value);
  if (snapshot === null) return null;
  const verified = objectField(value, "verified");
  const established = objectField(value, "established");
  const end = objectField(value, "credentialEnd");
  const endAccountId = objectField(end, "accountId");
  const endToken = objectField(end, "token");
  const endCommitted = objectField(end, "committedToken");
  const endRetired = objectField(end, "retired");
  return {
    ...snapshot,
    ...(typeof verified === "boolean" ? { verified } : {}),
    ...(typeof established === "boolean" ? { established } : {}),
    ...attemptField(value),
    ...(typeof endAccountId === "string" &&
    typeof endToken === "string" &&
    (endCommitted === null || typeof endCommitted === "string") &&
    typeof endRetired === "boolean"
      ? {
          credentialEnd: {
            accountId: endAccountId,
            token: endToken,
            committedToken: endCommitted,
            retired: endRetired,
          },
        }
      : {}),
  };
}

/** Null only when the file is absent; a malformed file fails the test. */
export async function credentialsUser(
  environment: string,
): Promise<string | null> {
  const file = await inspectCredentialsFile(cliCredentialsPath(environment));
  if (file.kind === "present") return file.credentials.user.id;
  if (file.kind === "absent") return null;
  throw new Error("existing credentials file is malformed");
}

export async function seedDistinct(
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

export async function openWindow(
  host: MockRunnerHost,
  preferenceBridge: DesktopStateTestBridge,
  authSession: WindowAuthSession,
): Promise<OpenedWindow> {
  vi.resetModules();
  const slot: {
    service: AuthService | null;
    directory: HostDirectoryService | null;
  } = { service: null, directory: null };
  vi.doMock("@/lib/host", () => ({
    useAuthService: () => {
      if (slot.service === null) throw new Error("auth service is not ready");
      return slot.service;
    },
    useHostDirectory: () => {
      if (slot.directory === null)
        throw new Error("host directory is not ready");
      return slot.directory;
    },
  }));
  const windowsBridge = { authSession };
  vi.doMock("@/providers/windows-bridge-context", () => ({
    useWindowsBridge: () => windowsBridge,
  }));
  return mountWindow(host, preferenceBridge, slot, authSession);
}

export async function openWebWindow(
  host: MockRunnerHost,
): Promise<OpenedWindow> {
  vi.resetModules();
  const slot: {
    service: AuthService | null;
    directory: HostDirectoryService | null;
  } = { service: null, directory: null };
  vi.doMock("@/lib/host", () => ({
    useAuthService: () => {
      if (slot.service === null) throw new Error("auth service is not ready");
      return slot.service;
    },
    useHostDirectory: () => {
      if (slot.directory === null)
        throw new Error("host directory is not ready");
      return slot.directory;
    },
  }));
  return mountWindow(host, null, slot, null);
}

export async function mountWindow(
  host: MockRunnerHost,
  preferenceBridge: DesktopStateTestBridge | null,
  slot: { service: AuthService | null; directory: HostDirectoryService | null },
  mainSession: WindowAuthSession | null,
): Promise<OpenedWindow> {
  const desktop = mainSession !== null;
  const authModule = await import("@/lib/auth/auth-service");
  const auth = await import("@/stores/auth/auth-store");
  const storage = await import("@/lib/persist/preference-storage");
  const edge = await import("@/providers/account-preference-edge");
  const surface = await import("@/stores/host/surface-host-selection-store");
  const staging =
    await import("@/stores/worktree/worktree-intent-staging-store");
  const windows = await import("@/providers/windows-bridge-auth-session");
  const { QueryClient, QueryClientProvider } =
    await import("@tanstack/react-query");
  const { createAuthBoundHostDirectory } =
    await import("@/lib/host/auth-bound-host-directory");
  const service = new authModule.AuthService({ runnerHost: host });
  slot.service = service;
  const directory = createAuthBoundHostDirectory({
    auth: service,
    runnerHost: host,
    remoteFetcher: null,
    localHostIdSeeder: () => Promise.resolve(null),
    onRegistryPollTick: null,
  });
  slot.directory = directory;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await service.startWithMainSession(
    mainSession === null ? null : () => mainSession.get(),
  );
  if (desktop && preferenceBridge !== null) {
    await storage.openDesktopPreferences(preferenceBridge);
  }
  const stopEdge = edge.startAccountPreferenceEdge({
    onLaterEdge: () => undefined,
  });
  const child = createElement("div");
  let view: { unmount(): void } | null = null;
  act(() => {
    view = render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        desktop
          ? createElement(windows.WindowsBridgeAuthSessionBridge, {
              children: child,
            })
          : child,
      ),
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  let unmounted = false;
  return {
    service,
    auth,
    surface,
    staging,
    unmount: () => {
      if (unmounted) return;
      unmounted = true;
      stopEdge();
      view?.unmount();
      directory.dispose();
      queryClient.clear();
      service.dispose();
    },
  };
}

export async function bootPair(
  token: string | null,
  identity: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  } | null,
  profile: DesktopAuthSessionSnapshot["profile"],
  options: {
    realWatcher: boolean;
    gateOpen?: boolean;
    serviceFs?: DesktopStateFs;
  },
): Promise<Pair> {
  if ((token === null) !== (identity === null)) {
    throw new Error("a boot credential needs both its token and identity");
  }
  const host = makeHost();
  const file = await bindFile(host, options.realWatcher);
  file.gate.open = false;
  if (token !== null && identity !== null) {
    const bootObserved = options.realWatcher
      ? nextCredentialChange(file.store)
      : null;
    await host.tokenStore.signIn(
      { token, refreshToken: `${token}-refresh` },
      identity,
    );
    await bootObserved;
  }
  const session = new DesktopAuthSession();
  if (token !== null) session.set(signedInSnapshot(token, profile));
  const main = await DesktopStateTestMain.createWithSessionAndFs(
    session,
    options.serviceFs ?? nodeDesktopStateFs,
  );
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
  file.gate.open = options.gateOpen ?? true;
  return pair;
}

export async function bootOnA(): Promise<Pair> {
  return bootPair("account-a-token", ACCOUNT_A, PROFILE_A, {
    realWatcher: false,
  });
}

export async function bootOnB(): Promise<Pair> {
  return bootPair("account-b-token", ACCOUNT_B, PROFILE_B, {
    realWatcher: false,
  });
}

export async function waitUntilHeld(
  bus: AuthBus,
  window: OpenedWindow,
  token: string,
): Promise<void> {
  await vi.waitFor(() => {
    expect(bus.heldCount()).toBeGreaterThan(0);
    expect(window.service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

export async function waitInflight(bus: AuthBus): Promise<void> {
  if (bus.inflight() === 0) return;
  await once(bus.verificationEvents, "idle");
}

export async function beginSignIn(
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

export async function signInAs(
  window: OpenedWindow,
  host: MockRunnerHost,
  token: string,
): Promise<void> {
  await beginSignIn(window, host, token);
  await vi.waitFor(() => {
    expect(window.service.getCurrentSessionSnapshot().token).toBe(token);
  });
}

export function stage(accountId: string, label: string): string {
  const key = worktreeIntentStagingKey(accountId);
  localStorage.setItem(key, label);
  return key;
}

export const MOUNTED_STAGING_SLOT = {
  surface: "landing",
  hostId: "round-six-host",
  draftId: "account-retirement",
} as const satisfies WorktreeStagingKey;

export function stageMounted(
  window: OpenedWindow,
  workspacePath: string,
): void {
  window.staging.useWorktreeIntentStagingStore
    .getState()
    .stageEntry(MOUNTED_STAGING_SLOT, {
      kind: "local",
      workspacePath,
      repoIdentifier: null,
      isPrimary: true,
    });
}

export function mountedStaging(window: OpenedWindow): unknown {
  return window.staging.readStagedWorktreeIntent(MOUNTED_STAGING_SLOT);
}

/** The staging record a fresh main process reads for the account, as text. */
export async function stagedOnDisk(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<string> {
  await main.flush();
  return stagedInDirectory(main.directory, accountId);
}

export function surfacePick(label: string): {
  readonly version: number;
  readonly state: { readonly selections: { readonly surface: string } };
} {
  return { version: 1, state: { selections: { surface: label } } };
}

/** The preference routes of the account that hold a record on disk. */
export async function presentRoutes(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<ReadonlyArray<string>> {
  await main.flush();
  const loaded = await freshAccountRecords(main, accountId);
  return ACCOUNT_PREFERENCE_KEYS.filter(
    (key) => (loaded?.records[key]?.value ?? null) !== null,
  );
}

/** True only when every preference route of the account holds a record. */
export async function accountPresent(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<boolean> {
  return (
    (await presentRoutes(main, accountId)).length ===
    ACCOUNT_PREFERENCE_KEYS.length
  );
}

/** True only when no preference route of the account holds a record. */
export async function accountAbsent(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<boolean> {
  return (await presentRoutes(main, accountId)).length === 0;
}

export async function replaceFileWithB(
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

export function throwOnRemove(key: string): () => void {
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

export function seedProvisional(host: MockRunnerHost, userId: string): void {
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

export function holdingFs(hold: WriteHold): DesktopStateFs {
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

export async function heldWrite(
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

export function releaseHold(hold: WriteHold): void {
  const release = hold.release;
  if (release === null) throw new Error("desktop-state write was not held");
  hold.release = null;
  release();
}

export function readDirectorySurface(
  directory: string,
  accountId: string,
): Promise<unknown> {
  return readDirectoryRecord(directory, accountId, SURFACE);
}

export async function stagedInDirectory(
  directory: string,
  accountId: string,
): Promise<string> {
  return JSON.stringify(
    await readDirectoryRecord(directory, accountId, STAGING),
  );
}

async function readDirectoryRecord(
  directory: string,
  accountId: string,
  key: string,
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
  const value = loaded?.records[key]?.value ?? null;
  await service.flush();
  return value;
}

export function setupMainRetirementSuite(): void {
  beforeAll(() => {
    homeDir = mkdtempSync(join(tmpdir(), "traycer-fixup7-home-"));
    sandboxHome(homeDir);
  });

  beforeEach(() => {
    restoreFetch = installProfileFetch();
  });

  afterEach(async () => {
    for (const dispose of retirementCleanups.splice(0).reverse())
      await dispose();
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
}

export async function heldSetSignOutOfB(): Promise<void> {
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
      expect(await accountAbsent(pair.main, "user-2")).toBe(true);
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

export async function signOutOfAWhileFileHoldsB(): Promise<void> {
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

export function registerDesktopStateRemovalIpc(pair: Pair): () => void {
  return registerDesktopStateRemovalIpcFor({
    session: pair.session,
    fileStore: pair.file.store,
    service: pair.main.service,
    admissions: pair.main.admissions,
    bus: pair.bus,
    onAccountRetired: (retirement) => pair.bus.emitAccountRetired(retirement),
  });
}

export interface DesktopStateRemovalRegistration {
  readonly session: DesktopAuthSession;
  readonly fileStore: FileTokenStore;
  readonly service: DesktopStateService;
  readonly admissions: DesktopStateAdmissions;
  readonly bus: AuthBus | null;
  readonly captureInvoke?: (
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
  ) => void;
  onAccountRetired(retirement: DesktopAccountRetirement): void;
}

function accountRetirementEvent(
  payload: unknown,
): DesktopAccountRetirement | null {
  const accountId = objectField(payload, "accountId");
  const legacyEmail = objectField(payload, "legacyEmail");
  return typeof accountId === "string" &&
    (legacyEmail === null || typeof legacyEmail === "string")
    ? { accountId, legacyEmail }
    : null;
}

export function registerDesktopStateRemovalIpcFor(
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
    handleSync: () => undefined,
    fanOut: (channel, payload) => {
      if (channel === RunnerHostEvent.authAccountRetired) {
        const retirement = accountRetirementEvent(payload);
        if (retirement !== null) args.onAccountRetired(retirement);
        return;
      }
      if (channel === RunnerHostEvent.authSessionChange) {
        const projection = authProjection(payload);
        if (projection !== null) args.bus?.publishProjection(projection);
      }
    },
    safeSendToWindow: () => false,
  };
  registerDesktopStateIpc(bridge, args.service, args.admissions, null);
  args.captureInvoke?.((channel, ...payload) =>
    Promise.resolve().then(() => {
      const handler = invokeHandlers.get(channel);
      if (handler === undefined) {
        throw new Error(`desktop-state handler missing for ${channel}`);
      }
      return handler({ sender: { id: 1 } } as IpcMainInvokeEvent, ...payload);
    }),
  );
  return () => {
    while (disposeFns.length > 0) {
      const disposeFn = disposeFns.pop();
      disposeFn?.();
    }
  };
}

export function registerAuthTokenStoreInvokes(pair: Pair): () => void {
  const disposeFns: Array<() => void> = [];
  const handlers = new Map<
    string,
    (event: unknown, ...args: unknown[]) => unknown
  >();
  registerAuthTokenStoreIpc({
    authSession: pair.session,
    authTokenStore: pair.file.store,
    disposeFns,
    fanOut: (channel, payload) => {
      if (channel !== RunnerHostEvent.authSessionChange) return;
      const projection = authProjection(payload);
      if (projection !== null) pair.bus.publishProjection(projection);
    },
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
  pair.host.tokenStore.deleteIfAccount = (accountId, expectedToken) =>
    invoke(
      RunnerHostInvoke.authTokenStoreDeleteIfAccount,
      accountId,
      expectedToken,
    );
  pair.host.tokenStore.cancelPendingSignIn = (accountId, pendingToken) =>
    invoke(
      RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
      accountId,
      pendingToken,
    );
  return () => {
    while (disposeFns.length > 0) {
      const disposeFn = disposeFns.pop();
      disposeFn?.();
    }
    pair.host.tokenStore.deleteIfAccount = deleteIfAccount;
    pair.host.tokenStore.cancelPendingSignIn = cancelPendingSignIn;
  };
}

export interface MainAuthIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  restoreLocal(
    expected: DesktopLocalAuthSessionExpected,
  ): Promise<DesktopLocalAuthSessionRestoreResult>;
  destroyOwner(): void;
  dispose(): void;
}

export function registerMainAuthIpc(
  pair: Pair,
  withDeviceFlow: boolean,
): MainAuthIpc {
  const disposeFns: Array<() => void> = [];
  const handlers = new Map<
    string,
    (event: DeviceFlowInvokeEvent, ...args: unknown[]) => unknown
  >();
  const bridge = {
    options: { authnBaseUrl: "http://localhost:5005" },
    authSession: pair.session,
    authTokenStore: pair.file.store,
    disposeFns,
    handleInvoke(
      channel: string,
      handler: (event: DeviceFlowInvokeEvent, ...args: unknown[]) => unknown,
    ): void {
      handlers.set(channel, handler);
    },
    fanOut(channel: string, payload: unknown): void {
      if (channel === RunnerHostEvent.authSessionChange) {
        const projection = authProjection(payload);
        if (projection !== null) pair.bus.publishProjection(projection);
        return;
      }
      if (channel === RunnerHostEvent.authPresentation) {
        const presentation = authPresentation(payload);
        if (presentation !== null) pair.bus.publishPresentation(presentation);
        return;
      }
      if (channel === RunnerHostEvent.authAccountRetired) {
        const retirement = accountRetirementEvent(payload);
        if (retirement !== null) pair.bus.emitAccountRetired(retirement);
      }
    },
    resolveSenderWindowId: () => "window-1",
    safeSendToWindow: () => false,
  };
  registerAuthSessionIpc(bridge, () => undefined);
  registerAuthTokenStoreIpc(bridge);
  if (withDeviceFlow) registerDeviceFlowIpc(bridge);
  registerLocalAuthSessionRestore(bridge);

  pair.bus.useMainTransport(
    async () => {
      const projection = authProjection(
        await invoke(RunnerHostInvoke.authSessionGet),
      );
      if (projection === null) {
        throw new Error("authSessionGet returned an invalid projection");
      }
      return projection;
    },
    async (snapshot) =>
      authSessionSetResult(
        await invoke(RunnerHostInvoke.authSessionSet, snapshot),
      ),
  );

  const previousDeleteIfAccount = pair.host.tokenStore.deleteIfAccount.bind(
    pair.host.tokenStore,
  );
  const previousCancelPendingSignIn =
    pair.host.tokenStore.cancelPendingSignIn?.bind(pair.host.tokenStore);
  pair.host.tokenStore.deleteIfAccount = async (accountId, expectedToken) =>
    accountCredentialDeletion(
      await invoke(
        RunnerHostInvoke.authTokenStoreDeleteIfAccount,
        accountId,
        expectedToken,
      ),
    );
  pair.host.tokenStore.cancelPendingSignIn = async (accountId, pendingToken) =>
    accountCredentialDeletion(
      await invoke(
        RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
        accountId,
        pendingToken,
      ),
    );

  const sender = Object.assign(new EventEmitter(), {
    id: 101,
    isDestroyed: () => destroyed,
  });
  let destroyed = false;
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> =>
    Promise.resolve().then(() => {
      const handler = handlers.get(channel);
      if (handler === undefined) {
        throw new Error(`main auth IPC handler missing for ${channel}`);
      }
      return handler({ sender }, ...args);
    });
  const dispose = (): void => {
    while (disposeFns.length > 0) {
      const disposeFn = disposeFns.pop();
      disposeFn?.();
    }
    pair.host.tokenStore.deleteIfAccount = previousDeleteIfAccount;
    pair.host.tokenStore.cancelPendingSignIn = previousCancelPendingSignIn;
  };
  return {
    invoke,
    dispose,
    destroyOwner: () => {
      destroyed = true;
      sender.emit("destroyed");
    },
    restoreLocal: async (expected) => {
      const result = await invoke(
        RunnerHostInvoke.authSessionRestoreLocal,
        expected,
      );
      if (
        result === "restored" ||
        result === "superseded" ||
        result === "unavailable"
      ) {
        return result;
      }
      throw new Error("invalid local auth restore result");
    },
  };
}

export function mainInvokeEvent(): DeviceFlowInvokeEvent {
  const sender = Object.assign(new EventEmitter(), {
    id: 101,
    isDestroyed: () => false,
  });
  return { sender };
}

export function authPresentation(
  value: unknown,
): DesktopAuthPresentation | null {
  const kind = objectField(value, "kind");
  const ownerWindowId = objectField(value, "ownerWindowId");
  const attemptId = objectField(value, "attemptId");
  if (
    (kind !== "signing-in" && kind !== "idle") ||
    (ownerWindowId !== null && typeof ownerWindowId !== "string") ||
    typeof attemptId !== "string"
  ) {
    return null;
  }
  return { kind, ownerWindowId, attemptId };
}

export function authSessionSetResult(
  value: unknown,
): DesktopAuthSessionSetResult | { readonly outcome: "superseded" } {
  const outcome = objectField(value, "outcome");
  if (outcome === "superseded") return { outcome };
  if (outcome === "accepted") {
    const credentialVersion = objectField(value, "credentialVersion");
    if (typeof credentialVersion === "number") {
      return { outcome, credentialVersion };
    }
  }
  const reason = objectField(value, "reason");
  if (
    outcome === "refused" &&
    typeof reason === "string" &&
    [
      "malformed-token",
      "unsupported-algorithm",
      "unknown-signing-key",
      "key-source-unavailable",
      "bad-signature",
      "expired",
      "issuer-mismatch",
      "audience-mismatch",
      "subject-mismatch",
    ].includes(reason)
  ) {
    return { outcome, reason: reason as DesktopAuthSessionRefusalReason };
  }
  throw new Error("authSessionSet returned an invalid result");
}

export function accountCredentialDeletion(
  value: unknown,
): AccountCredentialDeletion {
  const kind = objectField(value, "kind");
  if (kind === "absent") return { kind };
  if (kind === "deleted") {
    const accountId = objectField(value, "accountId");
    const token = objectField(value, "token");
    const refreshToken = objectField(value, "refreshToken");
    if (
      typeof accountId === "string" &&
      typeof token === "string" &&
      typeof refreshToken === "string"
    ) {
      return { kind, accountId, token, refreshToken };
    }
  }
  if (kind === "kept") {
    const credentials = objectField(value, "credentials");
    if (credentials === null) return { kind, credentials };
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
      const blockedByPendingSignIn = objectField(
        value,
        "blockedByPendingSignIn",
      );
      return {
        kind,
        ...(blockedByPendingSignIn === true ? { blockedByPendingSignIn } : {}),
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

export interface LaneObservation {
  readonly surface: unknown;
  readonly admissionId: number;
  readonly admittedId: number;
  readonly sessionStatus: string;
  readonly sessionUserId: string | null;
  readonly sessionToken: string | null;
  readonly reloadedSurface: unknown;
}

export async function runQueuedRetirement(): Promise<LaneObservation> {
  const built = await openHeldLane();
  let blocking: Promise<unknown> | null = null;
  try {
    const oldAdmissionId = built.admissions.current().admissionId;
    blocking = built.bridge.setItem({
      requestId: "lane-hold",
      id: { key: SURFACE, accountId: "user-1" },
      value: surfacePick("lane-hold"),
      admissionId: oldAdmissionId,
    });
    void blocking.catch(() => undefined);
    await vi.waitFor(() => {
      expect(built.hold.held).toBe(1);
    });
    await built.file.store.deleteIfAccount("user-1", undefined);
    built.session.set(signedInSnapshot("account-a2-token", PROFILE_A));
    releaseHold(built.hold);
    await blocking;
    await built.service.flush();
    const a2Load = await built.bridge.loadAccount(
      accountLoad("reload-a2", built.admissions.current().admissionId),
    );
    if (a2Load.kind !== "loaded") {
      throw new Error("the reload of account A did not read its records");
    }
    const reloadedSurface = a2Load.records[SURFACE]?.value ?? null;
    await expect(
      built.bridge.setItem({
        requestId: "old-admission",
        id: { key: SURFACE, accountId: "user-1" },
        value: surfacePick("old-admission"),
        admissionId: oldAdmissionId,
      }),
    ).rejects.toThrow("window cannot write this admission");
    await built.service.flush();
    return {
      surface: await readDirectorySurface(built.directory, "user-1"),
      admissionId: built.admissions.current().admissionId,
      admittedId: oldAdmissionId,
      sessionStatus: built.session.get().status,
      sessionUserId: built.session.get().profile?.userId ?? null,
      sessionToken: built.session.get().token,
      reloadedSurface,
    };
  } finally {
    built.hold.left = 0;
    if (built.hold.release !== null) releaseHold(built.hold);
    try {
      await Promise.allSettled([blocking]);
      await built.service.flush();
    } finally {
      built.disposeRemovalIpc();
    }
  }
}

export interface HeldLane {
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
  readonly firstHeldWrite: Promise<void>;
  readonly revision: number;
  readonly disposeRemovalIpc: () => void;
}

export function accountLoad(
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

export async function openHeldLane(): Promise<HeldLane> {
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
  const firstHeldWrite = Promise.withResolvers<void>();
  const fs = holdingFs(hold);
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: {
      ...fs,
      writeFile(path, data) {
        const writing = fs.writeFile(path, data);
        if (hold.held > 0) firstHeldWrite.resolve();
        return writing;
      },
    },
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
    if (change.kind === "cleared") admissions.renew(change.revision);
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
    firstHeldWrite: firstHeldWrite.promise,
    revision: seeded.record.revision,
    disposeRemovalIpc,
  };
}

export async function bootProvisionalA(): Promise<Pair> {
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

export interface ThrowOutcome {
  readonly status: string;
  readonly credentialPresent: boolean;
}

export async function throwingSignOut(desktop: boolean): Promise<ThrowOutcome> {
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
        expect(await accountAbsent(pair.main, "user-1")).toBe(true);
        expect(await credentialsUser(pair.file.environment)).toBeNull();
      });
    }
    return {
      status: windowFace(opened).status,
      credentialPresent: (await host.tokenStore.get()) !== null,
    };
  } finally {
    restoreRemove();
    restoreRemove = () => undefined;
    disposeMainRemoval();
    if (desktopPair.value === null) opened.unmount();
  }
}

export async function openThrowingWindow(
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

export interface SwitchSnapshot {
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

export async function switchByWatcher(): Promise<SwitchSnapshot> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, {
    realWatcher: true,
  });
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

export async function switchByRotate(): Promise<SwitchSnapshot> {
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

export interface LateValidationOutcome {
  readonly fileUserId: string | null;
  readonly sessionToken: string | null;
  readonly firstUserId: string | null;
  readonly secondUserId: string | null;
  readonly principal: string | null;
}

export async function lateBValidationCannotReplaceC(): Promise<LateValidationOutcome> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, {
    realWatcher: true,
  });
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

export async function rotateFirstBValidationCannotReplaceC(): Promise<LateValidationOutcome> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, {
    realWatcher: true,
    gateOpen: false,
  });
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

export async function failedBValidationRetriesFromStore(): Promise<SwitchSnapshot> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, {
    realWatcher: true,
    gateOpen: false,
  });
  const validate = pair.host.validateAuthTokenIdentity.bind(pair.host);
  let bValidations = 0;
  const secondValidationStarted = Promise.withResolvers<void>();
  const retryValidation = Promise.withResolvers<AuthIdentityValidationResult>();
  pair.host.validateAuthTokenIdentity = async (token, signal) => {
    if (token !== "account-b-token") return validate(token, signal);
    bValidations += 1;
    if (bValidations === 1) return { kind: "network-error" };
    if (bValidations === 2) {
      secondValidationStarted.resolve();
      return retryValidation.promise;
    }
    return validate(token, signal);
  };

  await pair.file.store.signIn(
    { token: "account-b-token", refreshToken: "account-b-refresh" },
    ACCOUNT_B,
  );
  // The retry is the application's own timer: the case advances a fake clock
  // past its delay instead of waiting on the wall clock.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const signOut = pair.first.service.signOut();
    await expect(signOut).resolves.toBe(false);
    expect(bValidations).toBe(1);
    expect(windowFace(pair.first)).toEqual({
      status: "signed-in",
      userId: "user-1",
    });
    expect(windowFace(pair.second)).toEqual({
      status: "signed-in",
      userId: "user-1",
    });
    expect(pair.session.get().token).toBe("account-a-token");

    // The stored pair is retried after the session recovery delay.
    await vi.advanceTimersByTimeAsync(1_000);
    await secondValidationStarted.promise;
    expect(bValidations).toBe(2);
    const baseUser = createAuthenticatedUserFixture(undefined);
    vi.useRealTimers();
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

    return await snapshotOf(pair);
  } finally {
    retryValidation.resolve({ kind: "network-error" });
    vi.useRealTimers();
  }
}

export async function lateJoinerReadsMainSessionAfterEio(): Promise<Pair> {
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

export async function lateHeldBridgeGetCannotOverwriteNewerSession(): Promise<Pair> {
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
  // Startup and the bridge each read main; both reads are held.
  expect(getCalls).toBe(2);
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

export async function snapshotOf(pair: Pair): Promise<SwitchSnapshot> {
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

export interface OfflineEnd {
  readonly sessionStatus: string;
  readonly profileUserId: string | null;
  readonly recordsA: boolean;
  readonly fileUserId: string | null;
}

export async function lateWindowSignsOutOfflineA(): Promise<OfflineEnd> {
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
      expect(await accountAbsent(main, "user-1")).toBe(true);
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

export interface PendingA2RemovalOutcome {
  readonly sessionToken: string | null;
  readonly firstUserId: string | null;
  readonly secondUserId: string | null;
  readonly admissionId: number;
  readonly previousAdmissionId: number;
  readonly surfaceA2: unknown;
  readonly surfaceB: unknown;
}

export async function pendingA2AfterRemoval(): Promise<PendingA2RemovalOutcome> {
  const built = await openHeldLane();
  retirementCleanups.push(async () => {
    built.bus.verificationEvents.removeAllListeners();
    if (built.hold.release !== null) releaseHold(built.hold);
    built.bus.releaseHolds();
    built.disposeRemovalIpc();
    // A write released earlier may still be on disk: drain the lane before
    // the scratch directory is removed.
    await built.service.flush();
  });
  built.hold.left = 0;
  const first = await openWindow(built.host, built.bridge, built.bus.api());
  retirementCleanups.push(first.unmount);
  const second = await openWindow(built.host, built.second, built.bus.api());
  retirementCleanups.push(second.unmount);
  const previousAdmissionId = built.admissions.current().admissionId;
  built.bus.holdTokens.add("account-a2-token");
  built.hold.left = 1;
  const blocking = built.bridge.setItem({
    requestId: "hold-before-pending-a2",
    id: { key: SURFACE, accountId: "user-1" },
    value: surfacePick("old-a1-write"),
    admissionId: previousAdmissionId,
  });
  const retirement = Promise.withResolvers<void>();
  const retirementNotice = built.bus.api().onAccountRetired((notice) => {
    if ("accountId" in notice && notice.accountId === "user-1")
      retirement.resolve();
  });
  retirementCleanups.push(() => retirementNotice.dispose());
  await built.firstHeldWrite;
  expect(built.hold.held).toBe(1);

  const verificationHeld = once(built.bus.verificationEvents, "held");
  await built.file.store.deleteIfAccount("user-1", undefined);
  await beginSignIn(first, built.host, "account-a2-token");
  await verificationHeld;
  expect(built.bus.heldCount()).toBeGreaterThan(0);
  expect(first.service.getCurrentSessionSnapshot().token).toBe(
    "account-a2-token",
  );

  releaseHold(built.hold);
  await blocking;
  await retirement.promise;
  await built.service.flush();
  expect(await readDirectorySurface(built.directory, "user-1")).toBeNull();

  const windowsAdopted = Promise.withResolvers<void>();
  const checkAdoption = (): void => {
    if (
      built.session.get().token === "account-a2-token" &&
      first.service.getCurrentSessionSnapshot().token === "account-a2-token" &&
      second.service.getCurrentSessionSnapshot().token === "account-a2-token" &&
      windowFace(first).userId === "user-1" &&
      windowFace(second).userId === "user-1"
    ) {
      windowsAdopted.resolve();
    }
  };
  const firstSession = first.service.onSessionSnapshotChange(checkAdoption);
  const secondSession = second.service.onSessionSnapshotChange(checkAdoption);
  retirementCleanups.push(() => {
    firstSession.dispose();
    secondSession.dispose();
  });
  const verificationIdle = once(built.bus.verificationEvents, "idle");
  built.bus.releaseHolds();
  await verificationIdle;
  expect(built.bus.inflight()).toBe(0);
  checkAdoption();
  await windowsAdopted.promise;
  expect(built.session.get().token).toBe("account-a2-token");
  expect(first.service.getCurrentSessionSnapshot().token).toBe(
    "account-a2-token",
  );
  expect(second.service.getCurrentSessionSnapshot().token).toBe(
    "account-a2-token",
  );
  expect(windowFace(first).userId).toBe("user-1");
  expect(windowFace(second).userId).toBe("user-1");

  const pickWritten = Promise.withResolvers<void>();
  const setItem = built.bridge.setItem.bind(built.bridge);
  const observeWrite = vi
    .spyOn(built.bridge, "setItem")
    .mockImplementation((request) => {
      const answer = setItem(request);
      if (request.id.key === SURFACE && request.id.accountId === "user-1") {
        void answer.then(() => pickWritten.resolve(), pickWritten.reject);
      }
      return answer;
    });
  const teardown = { begun: false };
  retirementCleanups.push(() => {
    teardown.begun = true;
    observeWrite.mockRestore();
  });
  act(() => {
    first.surface.useSurfaceHostSelectionStore
      .getState()
      .setSelection("surface", "fresh-a2-pick");
  });
  await pickWritten.promise;
  // A case that ended while this waited must not flush or read a removed
  // directory: stop here, as nothing observes this call any more.
  if (teardown.begun) return new Promise<never>(() => undefined);
  await built.service.flush();
  expect(await readDirectorySurface(built.directory, "user-1")).toEqual(
    surfacePick("fresh-a2-pick"),
  );

  return {
    sessionToken: built.session.get().token,
    firstUserId: windowFace(first).userId,
    secondUserId: windowFace(second).userId,
    admissionId: built.admissions.current().admissionId,
    previousAdmissionId,
    surfaceA2: await readDirectorySurface(built.directory, "user-1"),
    surfaceB: await readDirectorySurface(built.directory, "user-2"),
  };
}

export interface RotationEnd {
  readonly status: string;
  readonly fileUserId: string | null;
  readonly recordsA: boolean;
  readonly windowStatus: string;
  readonly principal: string | null;
}

export async function rotatedBearerSignOut(): Promise<RotationEnd> {
  const pair = await bootPair("account-a-token", ACCOUNT_A, PROFILE_A, {
    realWatcher: true,
  });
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
      expect(await accountAbsent(pair.main, "user-1")).toBe(true);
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
