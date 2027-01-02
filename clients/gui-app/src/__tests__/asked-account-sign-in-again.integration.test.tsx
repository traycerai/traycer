/**
 * A Settings address that names an account or a tab, opened on the website with a
 * saved sign-in that the server then refuses. The real router, route bridge, auth
 * service, auth store and `WebTokenStore` on the browser's own address; only
 * authn (`fetch`), Web Locks and the act of leaving the page are doubled.
 * Only what the person still wants goes back into the address. The app is a
 * placeholder, except where a case draws the real Sandboxes page.
 */
import "fake-indexeddb/auto";
import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebTokenStore } from "@traycer-clients/shared/auth/web-session/web-token-store";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";
import { writeProvisionalSessionSnapshot } from "@/lib/auth/provisional-session-snapshot";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@/lib/host";
import { setWebApp } from "@/lib/mobile-app";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
} from "@/lib/tab-navigation";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SettingsShell } from "@/lib/tab-navigation/__tests__/settings-address-test-shell";
import { RootSurface } from "@/routes/root-route-components";
import { bindAuthInvalidation, type AppRouterContext } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";

const left = vi.hoisted(() => vi.fn());
vi.mock("@/lib/windows/browser-unload-protection", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/windows/browser-unload-protection")
  >()),
  leavePageOnPurpose: left,
}));

// The page's source frame reads computers and the cloud configuration, which
// have their own suites; it takes no part of the address.
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: ReactNode }) =>
    props.children,
  PersonalPageHeaderStatus: () => null,
}));

const AUTHN = "http://localhost:5005";
const TEAM = "abcdef11-1111-4111-8111-111111111111";
const USER = createAuthenticatedUserFixture(undefined);
const SLOW = { timeout: 10_000 };

let locks: FakeWebLocks;
let answer: (response: Response) => void = () => undefined;

const refused = () =>
  Response.json({ statusCode: 401, error: "Unauthorized" }, { status: 401 });

const accepted = () =>
  Response.json(USER, {
    headers: { "x-traycer-user-record-version": "1.0" },
  });

/** The app with nothing in it: no page takes the address's `#` part. */
const NO_PAGE = <TabNavigationRouteBridge />;

/** The app with the real Settings panel, drawing Sandboxes for its address. */
const SANDBOXES_PAGE = (
  <SettingsShell
    draws={new Set(["sandboxes"])}
    pages={{ "/settings/sandboxes": "sandboxes" }}
    onModal={() => undefined}
  />
);

function open(address: string, app: ReactNode) {
  const host = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: AUTHN,
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  Object.defineProperty(host, "tokenStore", {
    value: new WebTokenStore(AUTHN),
  });
  void writeProvisionalSessionSnapshot(host.secureStorage, USER);
  window.history.replaceState(null, "", address);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const rootRoute = createRootRouteWithContext<AppRouterContext>()({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: function Root(): ReactNode {
      const { admitted, refusal } = useShellLocalPlaneAdmission();
      return admitted ? (
        <>
          {app}
          <p>The app</p>
        </>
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
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        path: "/settings/$section",
        getParentRoute: () => rootRoute,
      }),
    ]),
    context: {
      queryClient,
      getAuthSnapshot: () => useAuthStore.getState(),
      getHostClient: () => null,
    },
  });
  const unbind = bindAuthInvalidation(router);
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
          <RouterProvider router={router} />
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  return { router, unbind };
}

beforeEach(() => {
  left.mockClear();
  useSettingsScopeStore.getState().reset();
  localStorage.clear();
  sessionStorage.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  __resetTabNavigationControllerForTesting();
  __resetTabNavigationHydrationForTesting();
  setWebApp(true);
  setHostedSignIn(true);
  locks = installFakeWebLocks();
  localStorage.setItem(
    "traycer-web-session",
    JSON.stringify({
      v: 1,
      session: {
        token: "token-1",
        refreshToken: "token-1-refresh",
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
  const held = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  vi.stubGlobal("fetch", () => held.then((response) => response.clone()));
});

afterEach(() => {
  cleanup();
  locks.restore();
  restoreWindowWidth();
  setHostedSignIn(false);
  setWebApp(false);
  vi.unstubAllGlobals();
});

/** Opens `address`, and waits for the app to take the account out of it. */
async function openAndTake(address: string, app: ReactNode) {
  const opened = open(address, app);
  await screen.findByText("The app", undefined, SLOW);
  await vi.waitFor(
    () =>
      expect(opened.router.state.location.search).not.toHaveProperty("account"),
    SLOW,
  );
  return opened;
}

async function serverAnswers(response: Response): Promise<void> {
  await act(async () => {
    answer(response);
    await Promise.resolve();
  });
}

async function expectLeftFor(address: string): Promise<void> {
  await vi.waitFor(() => expect(left).toHaveBeenCalled(), SLOW);
  expect(left).toHaveBeenCalledWith(
    `/login?redirectTo=${encodeURIComponent(address)}`,
  );
}

describe("a Settings address whose saved sign-in is refused after the app opened", () => {
  it.each([
    [PHONE_WIDTH, `/settings/credits?account=${TEAM}`],
    [PHONE_WIDTH, `/settings/mcp-servers?account=${TEAM}#github`],
    [DESKTOP_WIDTH, `/settings/credits?account=${TEAM}`],
    [PHONE_WIDTH, `/settings/sandboxes?account=${TEAM}#network`],
    [PHONE_WIDTH, "/settings/usage?account=personal"],
  ])("is come back to with its account (%i, %s)", async (width, address) => {
    setWindowWidth(width);
    const { unbind } = await openAndTake(address, NO_PAGE);

    await serverAnswers(refused());

    await expectLeftFor(address);
    unbind();
  });

  it.each([
    "/settings/sandboxes?account=personal#network",
    "/settings/sandboxes#network",
  ])(
    "is come back to with the tab its page had already opened (%s)",
    async (address) => {
      setWindowWidth(PHONE_WIDTH);
      const { router, unbind } = await openAndTake(address, SANDBOXES_PAGE);
      expect(
        await screen.findByRole(
          "tab",
          { name: "Network", selected: true },
          SLOW,
        ),
      ).toBeTruthy();
      expect(router.state.location.hash).toBe("");

      await serverAnswers(refused());

      await expectLeftFor(address);
      unbind();
    },
  );

  it.each([
    [`/settings/credits?account=${TEAM}`, "/settings/credits"],
    [`/settings/sandboxes?account=${TEAM}#network`, "/settings/sandboxes"],
  ])(
    "is come back to without %s's account after a later pick",
    async (address, bare) => {
      setWindowWidth(PHONE_WIDTH);
      const { unbind } = await openAndTake(address, NO_PAGE);
      act(() => {
        useSettingsEnvironmentPickStore.getState().startFollow();
      });

      await serverAnswers(refused());

      await expectLeftFor(bare);
      unbind();
    },
  );

  it.each([
    [`/settings/credits?account=${TEAM}`, "/settings/credits"],
    [`/settings/sandboxes?account=${TEAM}#network`, "/settings/sandboxes"],
  ])(
    "leaves %s's account behind on a sign-out in another tab",
    async (address, bare) => {
      setWindowWidth(PHONE_WIDTH);
      const { unbind } = await openAndTake(address, NO_PAGE);
      await serverAnswers(accepted());
      await vi.waitFor(
        () => expect(useAuthStore.getState().status).toBe("signed-in"),
        SLOW,
      );

      localStorage.setItem(
        "traycer-web-session",
        JSON.stringify({ v: 1, session: null }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", { key: "traycer-web-session" }),
      );

      await expectLeftFor(bare);
      unbind();
    },
  );

  it("stays, still asked for the account, when a renewed sign-in is accepted", async () => {
    setWindowWidth(PHONE_WIDTH);
    let userReads = 0;
    let refreshes = 0;
    vi.stubGlobal("fetch", (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/auth/refresh")) {
        refreshes += 1;
        return Promise.resolve(
          Response.json({ token: "token-2", refreshToken: "token-2-refresh" }),
        );
      }
      if (!url.endsWith("/user"))
        return Promise.resolve(Response.json({ hosts: [] }));
      userReads += 1;
      return userReads === 1
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(accepted());
    });
    const { router, unbind } = await openAndTake(
      `/settings/credits?account=${TEAM}`,
      NO_PAGE,
    );

    await serverAnswers(refused());

    await vi.waitFor(() => {
      expect(refreshes).toBe(1);
      expect(userReads).toBeGreaterThan(1);
      expect(useAuthStore.getState().status).toBe("signed-in");
    }, SLOW);
    await screen.findByText("The app", undefined, SLOW);
    expect(left).not.toHaveBeenCalled();
    expect(useSettingsScopeStore.getState().credits?.payer).toEqual({
      type: "TEAM",
      teamId: TEAM,
    });
    expect(router.state.location.pathname).toBe("/settings/credits");
    expect(router.state.location.search).not.toHaveProperty("account");
    unbind();
  });
});
