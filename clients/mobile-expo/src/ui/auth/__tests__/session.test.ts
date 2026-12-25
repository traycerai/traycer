import { beforeEach, expect, it, vi } from "vitest";
import { createLocks } from "../../../native/locks";
import {
  ACCOUNT,
  fakeService,
  fakeServiceFor,
  TOKENS,
  tokensFor,
} from "./fake-service";

const phone = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  saved: new Map<string, string>(),
  subscribe: new Set<
    (subscribe: (listener: () => void) => () => void) => void
  >(),
}));

vi.mock("../../../native/diagnostics/record", () => ({
  recordStep: () => undefined,
  recordFailure: () => undefined,
}));
vi.mock("expo-secure-store", async () =>
  (await import("./keychain")).secureStore(phone.keychain),
);
// `useSession` is the only way to hear the view change, and nothing renders here.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: <T>(
    subscribe: (listener: () => void) => () => void,
    read: () => T,
  ) => {
    for (const take of phone.subscribe) take(subscribe);
    return read();
  },
}));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Linking: {
    addEventListener: () => ({ remove: () => undefined }),
    getInitialURL: async () => null,
  },
  Platform: { OS: "ios", isPad: false, constants: {} },
}));
vi.mock("expo-web-browser", () => ({ dismissAuthSession: () => undefined }));
vi.mock("expo-network", () => ({
  NetworkStateType: { NONE: "NONE", UNKNOWN: "UNKNOWN" },
  getNetworkStateAsync: async () => ({ isConnected: true, type: "WIFI" }),
  addNetworkStateListener: () => ({ remove: () => undefined }),
}));
vi.mock("expo-file-system", () => ({
  Paths: { bundle: "" },
  File: class {
    readonly exists = false;
  },
}));
vi.mock("expo-notifications", () => ({
  IosAuthorizationStatus: { PROVISIONAL: 3, EPHEMERAL: 4 },
  getPermissionsAsync: async () => ({ granted: false, status: "denied" }),
  addPushTokenListener: () => ({ remove: () => undefined }),
  addNotificationResponseReceivedListener: () => ({ remove: () => undefined }),
  getLastNotificationResponse: () => null,
  getPresentedNotificationsAsync: async () => [],
  setBadgeCountAsync: async () => true,
}));
vi.mock("expo-application", () => ({}));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-sharing", () => ({}));

// Each launch loads the whole sign-in stack again, which outlasts the default
// on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  phone.keychain.clear();
  phone.saved.clear();
  const localStorage = {
    getItem: (key: string) => phone.saved.get(key) ?? null,
    setItem: (key: string, value: string) => phone.saved.set(key, value),
    removeItem: (key: string) => phone.saved.delete(key),
    key: (index: number) => [...phone.saved.keys()][index] ?? null,
    get length() {
      return phone.saved.size;
    },
  };
  vi.stubGlobal("localStorage", localStorage);
  // The shared code's browser globals, which Node lacks.
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("addEventListener", () => undefined);
  vi.stubGlobal("removeEventListener", () => undefined);
  vi.stubGlobal("navigator", { locks: createLocks() });
  vi.stubGlobal("fetch", fakeService(false));
});

/** A fresh app launch over whatever the phone already holds. */
async function launch() {
  vi.resetModules();
  const session = await import("../session");
  const views: string[] = [];
  const waiting = new Set<() => void>();
  const take = (subscribe: (listener: () => void) => () => void) => {
    subscribe(() => {
      views.push(session.currentSession().kind);
      for (const check of waiting) check();
    });
  };
  phone.subscribe.add(take);
  session.useSession();
  phone.subscribe.delete(take);
  return {
    ...session,
    views,
    /** Resolves as the view becomes `kind`, before anything else runs. */
    becomes: (kind: string, seen: () => void) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (session.currentSession().kind !== kind) return;
          waiting.delete(check);
          seen();
          resolve();
        };
        waiting.add(check);
      }),
  };
}

async function signIn() {
  const app = await launch();
  const started = app.becomes("signed-out", () => undefined);
  app.startSession();
  await started;
  const signedIn = app.becomes("signed-in", () => undefined);
  await app.runnerHost.tokenStore.signIn(TOKENS, ACCOUNT);
  await signedIn;
  const view = app.currentSession();
  if (view.kind !== "signed-in") throw new Error("Not signed in.");
  return { app, signedIn: view.signedIn };
}

const holdsTokens = () =>
  [...phone.keychain.values()].some((item) =>
    item.includes(TOKENS.refreshToken),
  );

it("ends the sign-in on sign-out before deleting its credentials", async () => {
  const { app, signedIn } = await signIn();
  const { onAccountLeft } = await import("../account-scope");
  let left = 0;
  onAccountLeft(() => left++);
  let storedAtAbort = false;
  signedIn.signal.addEventListener("abort", () => {
    storedAtAbort = holdsTokens();
  });

  expect(await app.signOut()).toBe(true);

  expect(storedAtAbort).toBe(true);
  expect(holdsTokens()).toBe(false);
  expect(() => signedIn.credentials.getBearerToken()).toThrow();
  expect(left).toBe(1);
});

it("keeps the account of a restored session that is refused", async () => {
  await signIn();
  vi.stubGlobal("fetch", fakeService(true));
  const app = await launch();
  const { onAccountLeft } = await import("../account-scope");
  let left = 0;
  onAccountLeft(() => left++);

  const refused = app.becomes("signed-out", () => undefined);
  app.startSession();
  await refused;

  // Signed in from what was stored first, so there is an account to lose.
  expect(app.views).toEqual(["signed-in", "signed-out"]);
  expect(holdsTokens()).toBe(true);
  expect(left).toBe(0);
});

it("names the saved stores for the account before showing it, and deletes them on sign-out", async () => {
  const app = await launch();
  const { useHistorySearchStore } =
    await import("@/stores/home/history-search-store");
  const { useComposerRunSettingsStore } =
    await import("@/stores/composer/composer-run-settings-store");
  const { useAppLocalNotificationsStore } =
    await import("@/stores/notifications/app-local-notifications-store");
  const stores = [
    useHistorySearchStore,
    useComposerRunSettingsStore,
    useAppLocalNotificationsStore,
  ];
  const names = () =>
    stores.map((store) => store.persist.getOptions().name ?? "");
  const started = app.becomes("signed-out", () => undefined);
  app.startSession();
  await started;

  let shown: string[] = [];
  const signedIn = app.becomes("signed-in", () => {
    shown = names();
  });
  await app.runnerHost.tokenStore.signIn(TOKENS, ACCOUNT);
  await signedIn;

  expect(shown).toEqual(names());
  for (const name of shown) expect(name).toContain(ACCOUNT.id);
  useHistorySearchStore.setState({});
  useComposerRunSettingsStore.setState({});
  useAppLocalNotificationsStore.getState().activateIdentity(ACCOUNT.id);
  for (const name of shown) expect(phone.saved.has(name)).toBe(true);

  await app.signOut();
  expect(
    [...phone.saved.keys()].filter((key) => key.includes(ACCOUNT.id)),
  ).toEqual([]);
});
it("retires in full a stored sign-in that never opened in this run", async () => {
  const stored = await launch();
  await stored.runnerHost.tokenStore.signIn(tokensFor(ACCOUNT.id, 1), ACCOUNT);
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Network request failed");
  });
  const app = await launch();
  const { onAccountLeft, onAccountRetired } = await import("../account-scope");
  const { appLocalNotificationsKey } = await import("@/lib/persist");
  const { recordAppLocalDisplayReceipt } =
    await import("@/lib/notifications/app-local-display-receipts");
  const { recordAppLocalCompletionReceipt } =
    await import("@/lib/notifications/app-local-completion-receipts");
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const { useAppLocalNotificationsStore } =
    await import("@/stores/notifications/app-local-notifications-store");
  let left = 0;
  onAccountLeft(() => left++);
  const retired: string[] = [];
  onAccountRetired((userId) => retired.push(userId));
  const savedForAccount = () =>
    [...phone.saved.keys()].filter((key) => key.includes(ACCOUNT.id));

  const refused = app.becomes("signed-out", () => undefined);
  app.startSession();
  await refused;
  // `enterAccount` never ran: the notices are not yet named for the account.
  expect(useAppLocalNotificationsStore.persist.getOptions().name).not.toContain(
    ACCOUNT.id,
  );
  localStorage.setItem(
    appLocalNotificationsKey(ACCOUNT.id),
    JSON.stringify({ state: {}, version: 0 }),
  );
  recordAppLocalDisplayReceipt({
    userId: ACCOUNT.id,
    notificationId: "notification-example",
    updatedAt: 1,
  });
  recordAppLocalCompletionReceipt({
    userId: ACCOUNT.id,
    originHostId: "computer-example",
    id: "completion-example",
    occurrenceKey: "occurrence-example",
    observedAt: 1,
  });
  expect(savedForAccount()).toHaveLength(3);

  expect(await app.authService.signOut()).toBe(true);

  expect(left).toBe(1);
  expect(retired).toEqual([ACCOUNT.id]);
  expect(savedForAccount()).toEqual([]);

  // Another change of the store, so the session follows it again.
  useAuthStore.getState().setCloudVerdictLoss("unreachable");
  expect(left).toBe(1);
  expect(retired).toEqual([ACCOUNT.id]);
});

const HOST_ANSWER = ["host", "computer-example", "answer"];

it("drops the cached answers on sign-out", async () => {
  const { app } = await signIn();
  const { queryClient } = await import("@/lib/query-client");
  queryClient.setQueryData(HOST_ANSWER, "the first person's");

  await app.signOut();

  expect(queryClient.getQueryData(HOST_ANSWER)).toBeUndefined();
});

it("drops the cached answers when another person signs in after a sign-in expired", async () => {
  const { app, signedIn } = await signIn();
  const { queryClient } = await import("@/lib/query-client");
  const { onAccountRetired } = await import("../account-scope");
  const retired: string[] = [];
  onAccountRetired((userId) => retired.push(userId));
  queryClient.setQueryData(HOST_ANSWER, "the first person's");

  vi.stubGlobal("fetch", fakeService(true));
  const expired = app.becomes("signed-out", () => undefined);
  await signedIn.revalidator.revalidateForReconnect();
  await expired;
  // No sign-out: the sign-in only expired, so the first person was not retired.
  expect(retired).toEqual([]);

  const other = { ...ACCOUNT, id: "other-user-example" };
  vi.stubGlobal("fetch", fakeServiceFor(other, false));
  const next = app.becomes("signed-in", () => undefined);
  await app.runnerHost.tokenStore.signIn(
    tokensFor(other.id, 4_000_000_000),
    other,
  );
  await next;

  expect(queryClient.getQueryData(HOST_ANSWER)).toBeUndefined();
});
