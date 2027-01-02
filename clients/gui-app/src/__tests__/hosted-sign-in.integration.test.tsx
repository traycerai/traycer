/**
 * The website on its own address, driven through the real router, auth service,
 * auth store and `WebTokenStore`. Only authn (`fetch`), Web Locks and the act
 * of leaving the page are doubled.
 */
import "fake-indexeddb/auto";
import { useEffect, type ReactNode } from "react";
import type { AuthService } from "@/lib/auth/auth-service";
import { writeProvisionalSessionSnapshot } from "@/lib/auth/provisional-session-snapshot";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { clear, createStore, keys, set } from "idb-keyval";
import { createIndexedDbViewReplicaBackend } from "@traycer-clients/shared/view-replica/indexeddb-backend";
import {
  viewReplicaKey,
  type ViewReplicaIdentity,
} from "@traycer-clients/shared/view-replica/identity";
import { APP_DATA_PERSON_KEY } from "@traycer-clients/shared/auth/web-session/app-data-person";
import { webConnectorAttemptsKey } from "@traycer-clients/shared/auth/web-session/connector-attempts";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { blockSiteStorage } from "@traycer-clients/shared/test-fixtures/blocked-site-storage";
import { fakeSession } from "@traycer-clients/shared/test-fixtures/fake-remote-session";
import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { WebTokenStore } from "@traycer-clients/shared/auth/web-session/web-token-store";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useAuthService,
  type HostRpcRegistry,
} from "@/lib/host";
import { browserTabId } from "@/lib/browser-tab-identity";
import { setWebApp } from "@/lib/mobile-app";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  epicCanvasWindowKey,
  landingDraftKey,
  tabsWindowKey,
} from "@/lib/persist/keys";
import { requireSignedIn } from "@/lib/router-auth";
import {
  VIEW_REPLICA_DB_NAME,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";
import { AppDataPersonMount } from "@/providers/app-data-person-mount";
import { EpicCanvasPersistLifecycleBridge } from "@/providers/epic-canvas-persist-lifecycle-bridge";
import { ViewReplicaLifecycleMount } from "@/providers/view-replica-lifecycle-mount";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { RootSurface } from "@/routes/root-route-components";
import { bindAuthInvalidation, type AppRouterContext } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  transcriptImageDbName,
  writeTranscriptImageBytes,
} from "@/lib/attachments/transcript-image-bytes-store";
import {
  activeChatPartCache,
  clearChatPartCache,
  type ChatPartCacheStorage,
} from "@/lib/chats/cloud-chat-part-cache";
import { useVerifiedProfileCacheStore } from "@/stores/auth/verified-profile-cache-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import {
  appLocalNotificationCompletionReceiptPrefix,
  appLocalNotificationDisplayReceiptPrefix,
  appLocalNotificationsKey,
  landingTerminalsKey,
  readingPositionKeyPrefix,
  settingsEnvironmentPickKey,
} from "@/lib/persist";
import { ACCOUNT_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  CANVAS_BROWSER_DB_NAME,
  drainCanvasBrowserStorage,
  readOpenWindowRows,
} from "@/stores/epics/canvas/canvas-browser-storage";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  createChatDraft,
  readChatDraft,
  readReleasedChatDrafts,
  sweepClosedChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

const left = vi.hoisted(() => vi.fn());
vi.mock("@/lib/windows/browser-unload-protection", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/windows/browser-unload-protection")
  >()),
  leavePageOnPurpose: left,
}));
vi.mock("@/components/layout/bridges/quit-intercept-bridge", () => ({
  QuitInterceptBridge: () => null,
}));

const AUTHN = "http://localhost:5005";
const KEY = "traycer-web-session";
const ADDRESS = "/task/a/b?x=1#h";
const SIGN_IN = "/login?redirectTo=%2Ftask%2Fa%2Fb%3Fx%3D1%23h";
const SLOW = { timeout: 15_000 };
const USER = createAuthenticatedUserFixture(undefined);

type Authn = (url: string) => Promise<Response>;

const unreachable: Authn = () => Promise.reject(new TypeError("unreachable"));

const reachable: Authn = (url) =>
  Promise.resolve(
    new Response(
      JSON.stringify(url.includes("/hosts") ? { hosts: [] } : USER),
      {
        headers: {
          "content-type": "application/json",
          "x-traycer-user-record-version": "1.0",
        },
      },
    ),
  );

const refusing: Authn = () =>
  Promise.resolve(
    Response.json({ statusCode: 401, error: "Unauthorized" }, { status: 401 }),
  );

function fillSlot(token: string | null, v: number): void {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      v,
      session:
        token === null
          ? null
          : {
              token,
              refreshToken: `${token}-refresh`,
              savedAt: "2026-01-01T00:00:00.000Z",
              user: {
                id: USER.user.id,
                email: USER.user.email,
                name: USER.user.name,
              },
              rotationCode: null,
            },
    }),
  );
}

/**
 * A browser hands the next tab the lock before that tab has the holder's write:
 * the reads here keep answering what was stored for a moment after the write
 * that stores `token` (measured in Chromium, up to 11 ms), while a write made
 * here still lands on top of it. Resolves once the reads have caught up.
 */
function readsTrailTheWriteOf(token: string): Promise<void> {
  const read = localStorage.getItem.bind(localStorage);
  const write = localStorage.setItem.bind(localStorage);
  const caughtUp = Promise.withResolvers<void>();
  const written = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((key, value) => {
      const before = read(key);
      write(key, value);
      if (key !== KEY || !value.includes(`"token":"${token}"`)) return;
      written.mockRestore();
      const trailing = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation((name) => (name === KEY ? before : read(name)));
      setTimeout(() => {
        trailing.mockRestore();
        caughtUp.resolve();
      }, 11);
    });
  return caughtUp.promise;
}

function writtenByAnotherTab(token: string | null): void {
  fillSlot(token, 1);
  window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
}

let authn = unreachable;
let locks: FakeWebLocks;
/** The app's own persistence bridges, for a test that needs them mounted. */
let bridges: ReactNode = null;
/** A profile an earlier run of the app saved, there before this one starts. */
let savedProfile = false;
const teardowns: Array<() => void> = [];

function open(store: WebTokenStore) {
  const host = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: AUTHN,
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  Object.defineProperty(host, "tokenStore", { value: store });
  // The mock storage has it on return.
  if (savedProfile) {
    void writeProvisionalSessionSnapshot(host.secureStorage, USER);
  }
  window.history.replaceState(null, "", ADDRESS);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const rootRoute = createRootRouteWithContext<AppRouterContext>()({
    component: function Root(): ReactNode {
      const { admitted, refusal } = useShellLocalPlaneAdmission();
      return admitted ? (
        <Outlet />
      ) : (
        <RootSurface
          showOnboarding={false}
          whatsNew="none"
          isStandalone
          admissionRefusal={refusal}
        />
      );
    },
  });
  const epicRoute = createRoute({
    path: "/task/$a/$b",
    getParentRoute: () => rootRoute,
    beforeLoad: ({ context }) => {
      requireSignedIn(context);
    },
    component: () => <div data-testid="opened">opened</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/task/a/b"] }),
    context: {
      queryClient,
      getAuthSnapshot: () => useAuthStore.getState(),
      getHostClient: () => null,
    },
  });
  teardowns.push(bindAuthInvalidation(router), () => queryClient.clear());
  render(
    <RunnerHostProvider runnerHost={host}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={({ registry }) =>
            new MockHostMessenger<HostRpcRegistry>({
              registry,
              requestId: () => "request",
              handlers: {},
            })
          }
          invalidator={null}
          requestId={null}
          remoteFetcher={null}
          fallback={null}
        >
          <AppDataPersonMount />
          {bridges}
          <RouterProvider router={router} />
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  return router;
}

beforeEach(() => {
  left.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  useAuthStore.setState(useAuthStore.getInitialState());
  // As the website starts: it is the web app, with its own sign-in page.
  setWebApp(true);
  setHostedSignIn(true);
  vi.stubGlobal("fetch", (input: unknown) => authn(String(input)));
  locks = installFakeWebLocks();
  teardowns.push(locks.restore);
});

afterEach(() => {
  cleanup();
  for (const teardown of teardowns.splice(0)) teardown();
  setHostedSignIn(false);
  setWebApp(false);
  vi.unstubAllGlobals();
});

describe("a signed-out person on the website", () => {
  it("is sent to sign in, with the whole address to come back to", async () => {
    authn = unreachable;
    open(new WebTokenStore(AUTHN));

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
  });

  it("is sent to sign in when the stored sign-in is refused at start", async () => {
    authn = refusing;
    fillSlot("token-1", 1);
    open(new WebTokenStore(AUTHN));

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
  });

  it("offers the way back in when a sign-in from another tab cannot open the app", async () => {
    authn = unreachable;
    open(new WebTokenStore(AUTHN));
    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();

    writtenByAnotherTab("token-2");

    await screen.findByRole("button", { name: "Sign in again" }, SLOW);
    expect(screen.queryByTestId("hosted-sign-in-leaving")).toBeNull();
  });

  it("stays when another tab signs in while the page is leaving", async () => {
    authn = reachable;
    const store = new WebTokenStore(AUTHN);
    const read = store.get.bind(store);
    let reads = 0;
    // The second read is the one made on the way out.
    vi.spyOn(store, "get").mockImplementation(async () => {
      reads += 1;
      if (reads === 2) writtenByAnotherTab("token-2");
      return read();
    });
    open(store);

    await screen.findByTestId("opened", undefined, SLOW);
    expect(left).not.toHaveBeenCalled();
  });
});

describe("a stored sign-in that cannot be checked", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("waits on the address, opens it when authn answers, and leaves on a sign-out elsewhere", async () => {
    authn = unreachable;
    fillSlot("token-1", 1);
    const router = open(new WebTokenStore(AUTHN));

    await screen.findByText(
      "Can't reach Traycer. Trying again.",
      undefined,
      SLOW,
    );
    expect(left).not.toHaveBeenCalled();

    authn = reachable;
    await screen.findByTestId("opened", undefined, SLOW);
    expect(router.state.location.pathname).toBe("/task/a/b");

    writtenByAnotherTab(null);
    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
  }, 45_000);

  it("asks for another account when the original account is unavailable", async () => {
    authn = unreachable;
    fillSlot("token-1", 1);
    open(new WebTokenStore(AUTHN));
    await screen.findByRole("button", { name: "Try again" }, SLOW);

    act(() =>
      useAuthStore.getState().setCloudVerdictLoss("account-unavailable"),
    );
    expect(screen.getByText(/sign in with another account/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
  }, 45_000);

  it("keeps the sign-in when cancelled and retries on the same task", async () => {
    bridges = <AuthProbe />;
    onTestFinished(() => {
      bridges = null;
    });
    authn = unreachable;
    fillSlot("token-1", 1);
    const store = new WebTokenStore(AUTHN);
    const deletion = vi.spyOn(store, "delete");
    const router = open(store);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }, SLOW),
    );
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("open tabs"));
    const retry = vi.spyOn(mountedAuth(), "retrySessionRecovery");
    authn = reachable;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledWith("manual");
    await screen.findByTestId("opened", undefined, SLOW);
    expect(router.state.location.pathname).toBe("/task/a/b");
    expect(deletion).not.toHaveBeenCalled();
    expect(left).not.toHaveBeenCalled();
  }, 45_000);

  it("is emptied only after confirming 'Sign in again'", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    authn = unreachable;
    fillSlot("token-1", 1);
    open(new WebTokenStore(AUTHN));

    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }, SLOW),
    );

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
    await expect(new WebTokenStore(AUTHN).get()).resolves.toBeNull();
  }, 45_000);

  it("asks for site data in a browser that blocks it, with no 'Sign in again'", async () => {
    authn = reachable;
    onTestFinished(blockSiteStorage());
    open(new WebTokenStore(AUTHN));

    await screen.findByText(/Allow site data for this site/, undefined, SLOW);
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(left).not.toHaveBeenCalled();
  }, 45_000);

  it.each([
    {
      write: "a renewal",
      start: (other: WebTokenStore) =>
        other.rotate({ userId: USER.user.id, token: "token-1" }),
    },
    {
      write: "a new sign-in",
      start: (other: WebTokenStore) =>
        other.signIn(
          { token: "token-2", refreshToken: "token-2-refresh" },
          {
            id: "user-other",
            email: "other@example.invalid",
            name: "Other",
          },
        ),
    },
  ])(
    "keeps $write another tab is saving when 'Sign in again' is pressed",
    async ({ start }) => {
      authn = unreachable;
      fillSlot("token-1", 1);
      const store = new WebTokenStore(AUTHN);
      const deletion = vi.spyOn(store, "delete");
      open(store);
      const button = await screen.findByRole(
        "button",
        { name: "Sign in again" },
        SLOW,
      );

      // The other tab holds the lock; the renewal waits for this answer.
      let answer: (response: Response) => void = () => undefined;
      const answered = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      authn = (url) =>
        url.endsWith("/auth/refresh") ? answered : unreachable(url);
      const caughtUp = readsTrailTheWriteOf("token-2");
      const saving = start(new WebTokenStore(AUTHN));
      vi.spyOn(window, "confirm").mockReturnValue(true);
      fireEvent.click(button);
      await vi.waitFor(() => expect(deletion).toHaveBeenCalled(), SLOW);
      answer(
        new Response(
          JSON.stringify({
            token: "token-2",
            refreshToken: "token-2-refresh",
          }),
          { headers: { "content-type": "application/json" } },
        ),
      );
      await saving;
      await deletion.mock.results[0].value;
      await caughtUp;

      await expect(new WebTokenStore(AUTHN).get()).resolves.toMatchObject({
        token: "token-2",
      });
      expect(left).not.toHaveBeenCalled();
    },
    45_000,
  );

  it("says Traycer was updated when a newer build wrote it, and stays", async () => {
    authn = unreachable;
    fillSlot("token-1", 9);
    // This tab already had its one reload for that version.
    sessionStorage.setItem("traycer-web-session-reloaded-for", "9");
    open(new WebTokenStore(AUTHN));

    await screen.findByText(
      "Traycer was updated. Close this tab and open it again.",
      undefined,
      SLOW,
    );
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(left).not.toHaveBeenCalled();
  }, 45_000);
});

describe("signing out on the website", () => {
  const rows = createStore(CANVAS_BROWSER_DB_NAME, "canvases");
  const EARLIER = "user-earlier";

  async function seedRows(userId: string): Promise<void> {
    for (const window of ["w1", "w2"]) {
      await set(epicCanvasWindowKey(userId, window), "{}", rows);
      await set(tabsWindowKey(userId, window), "{}", rows);
    }
  }

  async function rowsOf(userId: string): Promise<number> {
    const all = await keys(rows);
    return all.filter(
      (key) => typeof key === "string" && key.includes(`${userId}:`),
    ).length;
  }

  beforeEach(async () => {
    await clear(rows);
    await seedRows(USER.user.id);
    await seedRows(EARLIER);
    authn = unreachable;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function storedNames(userId: string): string[] {
    return [
      `traycer.web.shown-alerts.${userId}`,
      landingTerminalsKey(userId),
      appLocalNotificationsKey(userId),
      `${appLocalNotificationDisplayReceiptPrefix(userId)}:one`,
      `${appLocalNotificationCompletionReceiptPrefix(userId)}:one`,
      `${ACCOUNT_PREFERENCE_KEYS[0]}:${userId}`,
      `${readingPositionKeyPrefix(userId)}one`,
      settingsEnvironmentPickKey(userId, "one-tab"),
    ];
  }

  it("removes the noted person's data before the page leaves", async () => {
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);
    const connectorAttempts = (userId: string) =>
      webConnectorAttemptsKey(userId, "family-1");
    onTestFinished(() => sessionStorage.clear());
    for (const userId of [EARLIER, USER.user.id]) {
      sessionStorage.setItem(connectorAttempts(userId), "[]");
      for (const name of storedNames(userId)) localStorage.setItem(name, "1");
      useVerifiedProfileCacheStore
        .getState()
        .remember(userId, { avatarUrl: null, displayName: userId });
    }
    useOnePlanMoveStore.setState({
      keptLocalByAccount: {
        [EARLIER]: ["host-1"],
        [USER.user.id]: ["host-1"],
      },
    });
    const draft = await createChatDraft(
      {
        userId: EARLIER,
        epicId: "epic-1",
        hostId: "host-1",
        thread: null,
        fork: null,
        anchorTitle: null,
        anchorText: null,
        startMessage: null,
      },
      { type: "paragraph", content: [{ type: "text", text: "unsent" }] },
    );
    const evict = vi.spyOn(viewReplicaStore, "evict");
    open(new WebTokenStore(AUTHN));

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);

    expect(evict.mock.invocationCallOrder[0]).toBeLessThan(
      left.mock.invocationCallOrder[0],
    );
    expect(await rowsOf(EARLIER)).toBe(0);
    expect(await rowsOf(USER.user.id)).toBe(4);
    expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBeNull();
    const stillStored = (userId: string) =>
      storedNames(userId).filter((name) => localStorage.getItem(name) !== null);
    expect(stillStored(EARLIER)).toEqual([]);
    expect(stillStored(USER.user.id)).toEqual(storedNames(USER.user.id));
    // Nobody is signed in: this tab keeps no connect attempt, noted or not.
    expect(sessionStorage.getItem(connectorAttempts(EARLIER))).toBeNull();
    expect(sessionStorage.getItem(connectorAttempts(USER.user.id))).toBeNull();
    expect(
      Object.keys(useVerifiedProfileCacheStore.getState().profilesByUserId),
    ).toEqual([USER.user.id]);
    expect(
      Object.keys(useOnePlanMoveStore.getState().keptLocalByAccount),
    ).toEqual([USER.user.id]);
    expect(await readChatDraft(EARLIER, draft.id)).toBeDefined();
  });

  /** jsdom has no Cache API: one that keeps what it is given. */
  function memoryCaches(): ChatPartCacheStorage {
    const stores = new Map<string, Map<string, ArrayBuffer>>();
    return {
      open: (name) => {
        const entries = stores.get(name) ?? new Map<string, ArrayBuffer>();
        stores.set(name, entries);
        return Promise.resolve({
          match: (request) => {
            const body = entries.get(request);
            return Promise.resolve(
              body === undefined ? undefined : new Response(body),
            );
          },
          put: async (request, response) => {
            entries.set(request, await response.arrayBuffer());
          },
        });
      },
      delete: (name) => Promise.resolve(stores.delete(name)),
      keys: () => Promise.resolve([...stores.keys()]),
    };
  }

  it("removes the noted person's chat pictures and the cached chat text", async () => {
    vi.stubGlobal("caches", memoryCaches());
    await clearChatPartCache(undefined);
    const signedOut = useAuthStore.getState().contextMetadata;
    for (const userId of [EARLIER, USER.user.id]) {
      useAuthStore.setState({ contextMetadata: { userId, username: userId } });
      await writeTranscriptImageBytes("picture", {
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "image/png",
      });
    }
    useAuthStore.setState({ contextMetadata: signedOut });
    await activeChatPartCache().put("part", new Uint8Array([4, 5]));
    const databases = async () =>
      (await indexedDB.databases()).map((database) => database.name);
    expect(await databases()).toContain(transcriptImageDbName(EARLIER));
    expect(await activeChatPartCache().get("part")).not.toBeNull();
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);

    open(new WebTokenStore(AUTHN));

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
    expect(await databases()).not.toContain(transcriptImageDbName(EARLIER));
    expect(await databases()).toContain(transcriptImageDbName(USER.user.id));
    expect(await activeChatPartCache().get("part")).toBeNull();
  });

  it("removes nothing when there is no note", async () => {
    const evict = vi.spyOn(viewReplicaStore, "evict");
    open(new WebTokenStore(AUTHN));

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);

    expect(evict).not.toHaveBeenCalled();
    expect(await rowsOf(EARLIER)).toBe(4);
  });

  it("removes the earlier person's data when somebody else is signed in", async () => {
    authn = reachable;
    fillSlot("token-1", 1);
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);
    open(new WebTokenStore(AUTHN));

    await vi.waitFor(
      () =>
        expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(USER.user.id),
      SLOW,
    );
    expect(await rowsOf(EARLIER)).toBe(0);
    expect(await rowsOf(USER.user.id)).toBe(4);
  });

  it("notes nobody on a copy that has no sign-in page", async () => {
    setHostedSignIn(false);
    authn = reachable;
    fillSlot("token-1", 1);
    open(new WebTokenStore(AUTHN));

    await screen.findByTestId("opened", undefined, SLOW);

    expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBeNull();
  });

  it("leaves after a second, keeping the note, when a clear never answers", async () => {
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);
    vi.spyOn(viewReplicaStore, "evict").mockReturnValue(
      new Promise(() => undefined),
    );
    open(new WebTokenStore(AUTHN));

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);

    expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(EARLIER);
  });

  it("stays, and keeps the note, when the person signs in again meanwhile", async () => {
    authn = reachable;
    localStorage.setItem(APP_DATA_PERSON_KEY, USER.user.id);
    const clearing = Promise.withResolvers<void>();
    const evict = vi
      .spyOn(viewReplicaStore, "evict")
      .mockReturnValue(clearing.promise);
    open(new WebTokenStore(AUTHN));
    await vi.waitFor(() => expect(evict).toHaveBeenCalled(), SLOW);

    writtenByAnotherTab("token-2");
    clearing.resolve();

    await screen.findByTestId("opened", undefined, SLOW);
    expect(left).not.toHaveBeenCalled();
    expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(USER.user.id);
  });

  // A browser slows timers, frames and drawing in a hidden tab: letting go of
  // computers may wait for none of them.
  it("closes a held and a dialling connection from a hidden tab with stopped timers", async () => {
    authn = reachable;
    fillSlot("token-1", 1);
    open(new WebTokenStore(AUTHN));
    await screen.findByTestId("opened", undefined, SLOW);
    onTestFinished(() => {
      vi.useRealTimers();
      retireAllRemoteSessions();
    });
    const closed = [true, false].map((ready) => {
      const hostId = ready ? "host-held" : "host-dialling";
      const session = fakeSession();
      session.ready = ready;
      const done = Promise.withResolvers<void>();
      session.close = () => done.resolve();
      acquireRemoteSession(
        {
          hostId,
          userId: USER.user.id,
          hostPublicKey: staticKeyHex(hostId),
          hostPqPublicKey: null,
          relayAttachUrl: `wss://relay.test/${hostId}`,
          authRecovery: "revalidate",
          authEpoch: "lease-1",
          openAuth: "session-grant-or-sign-in",
          localGeneration: "",
          context: null,
        },
        { proactiveWakeEligible: true },
        () => session,
      );
      return done.promise;
    });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.useFakeTimers({
      toFake: ["setTimeout", "setInterval", "requestAnimationFrame"],
    });

    writtenByAnotherTab(null);

    await Promise.all(closed);
  });
});

describe("unsent text across a sign-out and back", () => {
  const USER_ID = USER.user.id;

  function words(text: string) {
    return { type: "paragraph", content: [{ type: "text", text }] };
  }

  async function newChat(text: string) {
    return createChatDraft(
      {
        userId: USER_ID,
        epicId: "epic-1",
        hostId: "host-1",
        thread: null,
        fork: null,
        anchorTitle: null,
        anchorText: null,
        startMessage: null,
      },
      words(text),
    );
  }

  beforeEach(() => {
    bridges = (
      <>
        <ViewReplicaLifecycleMount />
        <EpicCanvasPersistLifecycleBridge>
          {null}
        </EpicCanvasPersistLifecycleBridge>
      </>
    );
  });

  afterEach(() => {
    bridges = null;
  });

  it("keeps both drafts, and removes the tabs, cached page and alerts", async () => {
    const rows = createStore(CANVAS_BROWSER_DB_NAME, "canvases");
    const rowKeys = async () =>
      (await keys(rows)).filter(
        (key) => typeof key === "string" && key.includes(`${USER_ID}:`),
      );
    const cache = createIndexedDbViewReplicaBackend(
      () => indexedDB,
      VIEW_REPLICA_DB_NAME,
    );
    const identity: ViewReplicaIdentity = {
      accountId: USER_ID,
      service: "epic.listTasks",
      servingTier: "host-1",
      requestScope: "all",
      sourceEpoch: null,
      canonicalVersion: "1.0",
    };
    const alerts = `traycer.web.shown-alerts.${USER_ID}`;
    const startPageKey = landingDraftRowKey(
      landingDraftKey(USER_ID),
      "start-page",
      false,
    );

    authn = reachable;
    fillSlot("token-1", 1);
    open(new WebTokenStore(AUTHN));
    await vi.waitFor(
      () => expect(readOpenWindowRows()?.saving).toBe(true),
      SLOW,
    );
    const tab = browserTabId();

    useLandingDraftStore.getState().createDraftWithId("start-page", null);
    useLandingDraftStore
      .getState()
      .setDraftContent(
        "start-page",
        { type: "doc", content: [words("start page words")] },
        null,
      );
    const chat = await newChat("new chat words");
    useEpicCanvasStore.setState({
      tabsById: {
        "tab-1": { tabId: "tab-1", epicId: "epic-1", name: "A task" },
      },
      canvasByTabId: {
        "tab-1": {
          root: {
            kind: "pane",
            id: "pane-1",
            tabInstanceIds: ["tile-1"],
            activeTabId: "tile-1",
            previewTabId: null,
            activationHistory: ["tile-1"],
          },
          activePaneId: "pane-1",
          tilesByInstanceId: {
            "tile-1": {
              type: "chat-draft",
              id: chat.id,
              instanceId: "tile-1",
              name: "New chat",
              hostId: "host-1",
            },
          },
          sizesByGroupId: {},
        },
      },
      openTabOrder: ["tab-1"],
      activeTabId: "tab-1",
    });
    await cache.write(
      [
        {
          version: 1,
          key: viewReplicaKey(identity),
          identity,
          shell: null,
          rows: [],
          withdrawnScopes: [],
          savedAt: 1,
          sourceGeneration: null,
        },
      ],
      [],
      null,
    );
    localStorage.setItem(alerts, "[]");
    await vi.waitFor(async () => {
      expect(await rowKeys()).not.toHaveLength(0);
      expect(localStorage.getItem(startPageKey)).toContain("start page words");
    }, SLOW);

    // Signed out.
    writtenByAnotherTab(null);
    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);

    expect(localStorage.getItem(startPageKey)).toContain("start page words");
    expect(JSON.stringify(await readChatDraft(USER_ID, chat.id))).toContain(
      "new chat words",
    );
    await vi.waitFor(async () => {
      expect(await rowKeys()).toHaveLength(0);
      expect((await cache.load(USER_ID)).records).toHaveLength(0);
    }, SLOW);
    expect(localStorage.getItem(alerts)).toBeNull();

    // A new chat of a tab with no saved layout: the first load releases it.
    const unshown = await newChat("nobody shows this");
    writtenByAnotherTab("token-2");
    await vi.waitFor(
      async () =>
        expect(
          (await readReleasedChatDrafts(USER_ID, "epic-1")).map(({ id }) => id),
        ).toContain(unshown.id),
      SLOW,
    );
    await vi.waitFor(
      () => expect(readOpenWindowRows()?.saving).toBe(true),
      SLOW,
    );
    // Takes the steps of the clean-up the load began, so that one is done.
    await sweepClosedChatDrafts(USER_ID, new Set());

    expect(browserTabId()).toBe(tab);
    expect(localStorage.getItem(startPageKey)).toContain("start page words");
    expect(JSON.stringify(await readChatDraft(USER_ID, chat.id))).toContain(
      "new chat words",
    );
  }, 60_000);
});

let auth: AuthService | null = null;
function AuthProbe(): ReactNode {
  const service = useAuthService();
  useEffect(() => {
    auth = service;
    return () => {
      auth = null;
    };
  }, [service]);
  return null;
}

function mountedAuth(): AuthService {
  if (auth === null) throw new Error("AuthProbe is not mounted.");
  return auth;
}

describe.each([true, false])(
  "a tab that started from the saved profile, hosted %s",
  (hosted) => {
    beforeEach(() => {
      savedProfile = true;
      bridges = (
        <>
          <AuthProbe />
          <EpicCanvasPersistLifecycleBridge>
            {null}
          </EpicCanvasPersistLifecycleBridge>
        </>
      );
    });

    afterEach(() => {
      savedProfile = false;
      bridges = null;
      vi.useRealTimers();
      vi.restoreAllMocks();
      retireAllRemoteSessions();
    });

    it("ends its session, its connection and its saved tabs when another tab signs out", async () => {
      const rows = createStore(CANVAS_BROWSER_DB_NAME, "canvases");
      const rowKeys = async () =>
        (await keys(rows)).filter((key) =>
          JSON.stringify(key).includes(USER.user.id),
        );
      setHostedSignIn(hosted);
      authn = reachable;
      fillSlot("token-1", 1);
      open(new WebTokenStore(AUTHN));
      await screen.findByTestId("opened", undefined, SLOW);
      await vi.waitFor(
        () => expect(readOpenWindowRows()?.saving).toBe(true),
        SLOW,
      );
      const closed = Promise.withResolvers<void>();
      const session = fakeSession();
      session.ready = true;
      session.close = () => closed.resolve();
      acquireRemoteSession(
        {
          hostId: "host-held",
          userId: USER.user.id,
          hostPublicKey: staticKeyHex("host-held"),
          hostPqPublicKey: null,
          relayAttachUrl: "wss://relay.test/host-held",
          authRecovery: "revalidate",
          authEpoch: "lease-1",
          openAuth: "session-grant-or-sign-in",
          localGeneration: "",
          context: null,
        },
        { proactiveWakeEligible: true },
        () => session,
      );
      // A save waiting here when the other tab signs out.
      useEpicCanvasStore.setState({
        tabsById: {
          "tab-1": { tabId: "tab-1", epicId: "epic-1", name: "A task" },
        },
        openTabOrder: ["tab-1"],
        activeTabId: "tab-1",
      });
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      vi.useFakeTimers({
        toFake: ["setTimeout", "setInterval", "requestAnimationFrame"],
      });
      const service = mountedAuth();
      expect(service.getRequestContextProvider().current()).not.toBeNull();

      await new WebTokenStore(AUTHN).deleteIfAccount(USER.user.id, undefined);

      await closed.promise;
      expect(useAuthStore.getState().status).toBe("signed-out");
      // What every new connection to a computer is opened with.
      expect(service.getRequestContextProvider().current()).toBeNull();
      await drainCanvasBrowserStorage();
      expect(readOpenWindowRows()).toBeNull();
      expect(await rowKeys()).toEqual([]);
    }, 30_000);
  },
);

/** The sign-in server's answer with this status and body. */
function answering(status: number, body: object): Authn {
  return () => Promise.resolve(new Response(JSON.stringify(body), { status }));
}

/** An access token of one sign-in that ends this many seconds from now. */
function tokenEndingIn(seconds: number): string {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return unsignedJwt({ exp, familyId: "family-a" });
}

describe("a confirmed sign-out", () => {
  beforeEach(() => {
    bridges = <AuthProbe />;
  });

  afterEach(() => {
    bridges = null;
  });

  /** Opens the app; a refresh waits for `answer`, a sign-out is counted. */
  async function openWithHeldRefresh(token: string) {
    const reached = Promise.withResolvers<void>();
    const held = Promise.withResolvers<Response>();
    const revoked: string[] = [];
    authn = (url) => {
      if (url.includes("/auth/sign-out")) {
        revoked.push(url);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (!url.includes("/auth/refresh")) return reachable(url);
      reached.resolve();
      return held.promise;
    };
    fillSlot(token, 1);
    open(new WebTokenStore(AUTHN));
    await screen.findByTestId("opened", undefined, SLOW);
    await vi.waitFor(
      () =>
        expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(USER.user.id),
      SLOW,
    );
    return {
      reached: reached.promise,
      revoked,
      answer: () =>
        held.resolve(
          Response.json({
            token: tokenEndingIn(9_001),
            refreshToken: "refresh-2",
          }),
        ),
    };
  }

  it("ends the sign-in that another tab is renewing, and tells the server once", async () => {
    const token = tokenEndingIn(9_000);
    const { reached, revoked, answer } = await openWithHeldRefresh(token);
    const renewal = new WebTokenStore(AUTHN).rotate({
      userId: USER.user.id,
      token,
    });
    await reached;

    const signOut = mountedAuth().prepareSignOut()();
    answer();

    expect(await signOut).toBe(true);
    expect((await renewal).outcome).toBe("applied");
    expect(await new WebTokenStore(AUTHN).get()).toBeNull();
    expect(revoked).toHaveLength(1);
    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
  }, 40_000);

  it("ends the tab that was renewing when another tab signs out", async () => {
    const token = tokenEndingIn(20);
    const { reached, answer } = await openWithHeldRefresh(token);
    const service = mountedAuth();
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    await reached;

    // The other tab waits for the lock, and a browser grants it only once this
    // page has taken what its own renewal returned.
    const grant = locks.holdGrants();
    const signOut = new WebTokenStore(AUTHN).deleteIfAccount(
      USER.user.id,
      token,
    );
    answer();
    await vi.waitFor(
      () => expect(service.getCurrentSessionSnapshot().token).not.toBe(token),
      SLOW,
    );
    grant();

    expect((await signOut).kind).toBe("deleted");
    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
    // What every new connection to a computer is opened with.
    expect(service.getRequestContextProvider().current()).toBeNull();
    expect(await new WebTokenStore(AUTHN).get()).toBeNull();
  }, 40_000);

  it("ends the sign-in offline", async () => {
    await openWithHeldRefresh(tokenEndingIn(9_000));
    authn = unreachable;

    expect(await mountedAuth().prepareSignOut()()).toBe(true);

    expect(await new WebTokenStore(AUTHN).get()).toBeNull();
    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
  }, 40_000);
});

describe.each(["proactive", "reactive"])("a %s renewal", (road) => {
  beforeEach(() => {
    bridges = <AuthProbe />;
  });

  afterEach(() => {
    bridges = null;
    vi.useRealTimers();
    retireAllRemoteSessions();
  });

  /**
   * Opens the app signed in, holds a connection, and has it renew: before the
   * token ends, or because authn stopped accepting it. Resolves once the
   * store has answered the renewal. A `fake` clock starts after boot, so
   * whatever the app schedules for the answer can be advanced.
   */
  async function renew(answer: Authn, clock: "real" | "fake") {
    const held = Promise.withResolvers<void>();
    let accepted = true;
    authn = (url) => {
      if (url.includes("/auth/refresh")) {
        return held.promise.then(() => answer(url));
      }
      return accepted
        ? reachable(url)
        : answering(401, { statusCode: 401, error: "Unauthorized" })(url);
    };
    fillSlot(tokenEndingIn(road === "reactive" ? 9_000 : 20), 1);
    const store = new WebTokenStore(AUTHN);
    const rotate = vi.spyOn(store, "rotate");
    open(store);
    await screen.findByTestId("opened", undefined, SLOW);
    await vi.waitFor(
      () =>
        expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(USER.user.id),
      SLOW,
    );
    const close = vi.fn();
    const session = fakeSession();
    session.ready = true;
    session.close = close;
    acquireRemoteSession(
      {
        hostId: "host-held",
        userId: USER.user.id,
        hostPublicKey: staticKeyHex("host-held"),
        hostPqPublicKey: null,
        relayAttachUrl: "wss://relay.test/host-held",
        authRecovery: "revalidate",
        authEpoch: "lease-1",
        openAuth: "session-grant-or-sign-in",
        localGeneration: "",
        context: null,
      },
      { proactiveWakeEligible: true },
      () => session,
    );
    if (clock === "fake") {
      vi.useFakeTimers({
        toFake: ["setTimeout", "setInterval", "requestAnimationFrame"],
      });
    }
    let revalidated: Promise<unknown> = Promise.resolve();
    if (road === "reactive") {
      accepted = false;
      revalidated = mountedAuth().revalidateCurrentContext();
    } else {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
    }
    held.resolve();
    await vi.waitFor(() => expect(rotate).toHaveBeenCalled(), SLOW);
    await rotate.mock.results[0].value;
    await revalidated;
    return close;
  }

  it.each([
    [
      "ended on the server",
      401,
      { statusCode: 401, error: "Session revoked", reason: "needs_reauth" },
    ],
    [
      "another browser's",
      401,
      {
        statusCode: 401,
        error: "This sign-in belongs to another browser",
        reason: "needs_reauth",
      },
    ],
    [
      "signed out everywhere",
      401,
      {
        statusCode: 401,
        error: "Unauthorized",
        reason: "needs_reauth",
        revocation_scope: "user_epoch",
      },
    ],
    ["malformed", 400, { statusCode: 400, error: "refreshToken is required" }],
    ["account forbidden", 403, { statusCode: 403, error: "Forbidden" }],
    ["account gone", 404, { statusCode: 404, error: "User not found" }],
  ])(
    "refused as %s ends the session and cleans up",
    async (_name, status, body) => {
      const close = await renew(answering(status, body), "real");

      await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
      expect(close).toHaveBeenCalled();
      expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBeNull();
    },
    40_000,
  );

  it.each([
    ["offline", unreachable],
    ["a 500", answering(500, { statusCode: 500, error: "Server error" })],
    ["a 503", answering(503, { statusCode: 503, error: "Unavailable" })],
    ["a 429", answering(429, { statusCode: 429, error: "Too many requests" })],
    [
      "a wrong clock",
      answering(428, {
        statusCode: 428,
        error: "Precondition required",
        reason: "proof_clock",
      }),
    ],
    ["a gateway's 404", answering(404, {})],
  ])(
    "that failed (%s) keeps the person signed in",
    async (_name, answer) => {
      const close = await renew(answer, "fake");

      // A bounded look: nothing says that the app will not act on the answer.
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(close).not.toHaveBeenCalled();
      expect(left).not.toHaveBeenCalled();
      expect(await new WebTokenStore(AUTHN).get()).not.toBeNull();
    },
    40_000,
  );
});

describe("a full storage", () => {
  beforeEach(() => {
    bridges = <AuthProbe />;
  });

  afterEach(() => {
    bridges = null;
    vi.restoreAllMocks();
  });

  /**
   * Opens the app with a token due for renewal, and refuses the renewal the
   * room it needs in the stored sign-in.
   */
  async function openAndRefuseRenewal() {
    const token = tokenEndingIn(300);
    const page = { refreshes: 0, accepted: true };
    authn = (url) => {
      if (url.includes("/auth/refresh")) {
        page.refreshes += 1;
        page.accepted = true;
        return Promise.resolve(
          Response.json({
            token: tokenEndingIn(9_001),
            refreshToken: "refresh-2",
          }),
        );
      }
      return page.accepted ? reachable(url) : refusing(url);
    };
    fillSlot(token, 1);
    const store = new WebTokenStore(AUTHN);
    const rotate = vi.spyOn(store, "rotate");
    open(store);
    await screen.findByTestId("opened", undefined, SLOW);
    await vi.waitFor(
      () =>
        expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(USER.user.id),
      SLOW,
    );
    const statuses: string[] = [];
    onTestFinished(
      useAuthStore.subscribe((state) => statuses.push(state.status)),
    );
    const writes = new Map(
      [localStorage, sessionStorage].map((storage) => [
        storage,
        storage.setItem.bind(storage),
      ]),
    );
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === KEY && value.length > (this.getItem(key) ?? "").length) {
          throw Object.assign(new Error("full"), {
            name: "QuotaExceededError",
          });
        }
        writes.get(this)?.(key, value);
      });
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(rotate).toHaveBeenCalled(), SLOW);
    await expect(rotate.mock.results[0].value).resolves.toMatchObject({
      outcome: "disk-full",
    });
    return { token, page, statuses, makeRoom: () => full.mockRestore() };
  }

  it("keeps the session of a token it cannot renew, also once that has run out, and renews it when there is room", async () => {
    const { token, page, statuses, makeRoom } = await openAndRefuseRenewal();
    const service = mountedAuth();
    const context = service.getRequestContextProvider().current();
    expect(context).not.toBeNull();

    page.accepted = false;
    expect(await service.revalidateCurrentContext()).toEqual({
      kind: "network-error",
    });

    expect(page.refreshes).toBe(0);
    expect(service.getCurrentSessionSnapshot().token).toBe(token);

    makeRoom();
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(
      () => expect(service.getCurrentSessionSnapshot().token).not.toBe(token),
      SLOW,
    );

    expect(page.refreshes).toBe(1);
    expect(service.getRequestContextProvider().current()).toBe(context);
    expect(statuses).not.toContain("signed-out");
    expect(left).not.toHaveBeenCalled();
  }, 40_000);

  it("signs out between two renewals it refused, and leaves nothing of the person", async () => {
    await openAndRefuseRenewal();

    expect(await mountedAuth().prepareSignOut()()).toBe(true);

    await vi.waitFor(() => expect(left).toHaveBeenCalledWith(SIGN_IN), SLOW);
    expect(await new WebTokenStore(AUTHN).get()).toBeNull();
    const kept = Object.entries({ ...localStorage }).filter((entry) =>
      JSON.stringify(entry).includes(USER.user.id),
    );
    expect(kept).toEqual([]);
  }, 40_000);
});
