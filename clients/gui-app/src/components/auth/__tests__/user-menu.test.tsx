/// <reference types="vitest/jsdom" />
import { SignOutConfirmDialog } from "@/components/auth/sign-out-confirm-dialog";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import { UserMenu } from "@/components/auth/user-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
} from "@/lib/host";
import { setMobileApp } from "@/lib/mobile-app";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";

function buildHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function makeMessengerFactory(): (args: {
  registry: HostRpcRegistry;
}) => IHostMessenger<HostRpcRegistry> {
  return (args) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => "req-1",
      handlers: {
        "host.status": () =>
          Promise.resolve({
            ready: true,
            hostVersion: "1.2.3",
            protocolVersion: { major: 1, minor: 0 },
            busy: false,
            busySessionCount: 0,
            updateProgress: null,
            busyBreakdown: null,
            // `null` = this fixture's host did not report the durable attempt,
            // which is exactly what host.status@1.2-and-older peers send.
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
            recordsHub: false,
          }),
      },
    });
}

function installFetch(): () => void {
  const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (): Promise<Response> =>
      Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  };
}

function mountMenu(
  host: MockRunnerHost,
  children: ReactNode,
): {
  cleanupClient: () => void;
} {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // Tiny memory router so modal action hooks and any other router-dependent
  // hooks the menu pulls in transitively have a valid TanStack context to read
  // from.
  const rootRoute = createRootRoute({
    component: () => (
      <RunnerHostProvider runnerHost={host}>
        <QueryClientProvider client={queryClient}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={makeMessengerFactory()}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="runtime-fallback">…</div>}
          >
            <TooltipProvider>{children}</TooltipProvider>
          </HostRuntimeProvider>
        </QueryClientProvider>
      </RunnerHostProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  return {
    cleanupClient: () => {
      queryClient.clear();
    },
  };
}

describe("<UserMenu />", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "test-user",
        userName: "Ada Lovelace",
        email: "ada@example.com",
      },
      { userId: "test-user", username: "Ada Lovelace" },
      [],
    );
    restoreFetch = installFetch();
    useTitleBarDragStore.setState({ suppressors: new Set() });
    useDesktopDialogStore.getState().close();
  });

  afterEach(() => {
    cleanup();
    setMobileApp(false);
    useAuthStore.getState().setSignedOut();
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    useTitleBarDragStore.setState({ suppressors: new Set() });
    useDesktopDialogStore.getState().close();
    restoreFetch();
  });

  it("opens via the avatar trigger and renders the identity block", async () => {
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />,
    );

    const trigger = await screen.findByTestId("user-menu-trigger");
    fireEvent.click(trigger);

    const identity = await screen.findByTestId("user-menu-identity");
    expect(identity.textContent).toContain("Ada Lovelace");
    expect(identity.textContent).toContain("ada@example.com");
    result.cleanupClient();
  });

  it.each([
    { app: "desktop", mobile: false, labels: 1 },
    { app: "mobile app", mobile: true, labels: 0 },
  ])(
    "names the person over the focused trigger on the $app: $labels",
    async ({ mobile, labels }) => {
      setMobileApp(mobile);
      const result = mountMenu(
        buildHost(),
        <UserMenu
          userName="Ada Lovelace"
          email="ada@example.com"
          avatarUrl={null}
          showAppSettings={false}
          triggerTooltip={null}
          trigger={null}
        />,
      );

      fireEvent.focus(await screen.findByTestId("user-menu-trigger"));

      expect(screen.queryAllByRole("tooltip")).toHaveLength(labels);
      result.cleanupClient();
    },
  );

  // Drafts stays visible even without showAppSettings.
  it("opens the Drafts dialog and closes the menu", async () => {
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />,
    );

    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Drafts" }));

    expect(useDesktopDialogStore.getState().activeDialog).toBe("drafts");
    await waitFor(() => {
      expect(screen.queryByTestId("user-menu-content")).toBeNull();
    });
    result.cleanupClient();
  });

  it("withholds Manage subscription in the installed mobile app, keeping settings and sign-out", async () => {
    // App Store review guideline 3.1.1: the installed app must not link out to
    // a subscription that cannot be bought through Apple. The other two
    // actions are unaffected by that rule and must stay.
    setMobileApp(true);
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings
        triggerTooltip={null}
        trigger={null}
      />,
    );

    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    await screen.findByTestId("user-menu-identity");

    expect(screen.queryByTestId("user-menu-manage-subscription")).toBeNull();
    expect(screen.getByTestId("user-menu-app-settings")).toBeTruthy();
    expect(screen.getByTestId("user-menu-sign-out")).toBeTruthy();
    result.cleanupClient();
  });

  it.each(BUYING_CASES)(
    "shows Manage subscription on $name only outside an installed app",
    async (buyingCase) => {
      enterBuyingCase(buyingCase);
      onTestFinished(leaveBuyingCase);
      const result = mountMenu(
        buildHost(),
        <UserMenu
          userName="Ada Lovelace"
          email="ada@example.com"
          avatarUrl={null}
          showAppSettings={false}
          triggerTooltip={null}
          trigger={null}
        />,
      );

      fireEvent.click(await screen.findByTestId("user-menu-trigger"));
      await screen.findByTestId("user-menu-identity");

      expect(
        screen.queryByTestId("user-menu-manage-subscription") === null,
      ).toBe(buyingCase.platform !== null);
      result.cleanupClient();
    },
  );

  it("offers Manage subscription outside the installed mobile app", async () => {
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />,
    );

    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    await screen.findByTestId("user-menu-identity");

    expect(screen.getByTestId("user-menu-manage-subscription")).toBeTruthy();
    result.cleanupClient();
  });

  it("offers the website on the web app's own address, and nowhere else", async () => {
    const menu = (
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />
    );
    const elsewhere = mountMenu(buildHost(), menu);
    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    await screen.findByTestId("user-menu-sign-out");
    expect(screen.queryByTestId("user-menu-website")).toBeNull();
    elsewhere.cleanupClient();
    cleanup();

    const before = window.location.href;
    jsdom.reconfigure({ url: "https://app.traycer.ai/" });
    onTestFinished(() => jsdom.reconfigure({ url: before }));
    const host = buildHost();
    const result = mountMenu(host, menu);
    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Traycer website" }),
    );

    await waitFor(() => {
      expect(host.openedExternalLinks).toEqual([
        "https://traycer.ai/?from=app",
      ]);
    });
    result.cleanupClient();
  });

  it("opens the personal Billing page from Manage subscription", async () => {
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />,
    );

    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    fireEvent.click(await screen.findByTestId("user-menu-manage-subscription"));

    // The platform origin's root is the marketing homepage, so the item names
    // the Billing page on the shell's configured origin.
    await waitFor(() => {
      expect(host.openedExternalLinks).toEqual([
        "https://auth.traycer.invalid/billing",
      ]);
    });
    result.cleanupClient();
  });

  it("opens the selected team's Billing page from Manage subscription", async () => {
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />,
    );

    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    // Set once mounted: this harness's auth bootstrap settles on signed-out,
    // which clears the projected teams it finds at mount.
    act(() => {
      useAuthStore.setState({
        shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
      });
    });
    fireEvent.click(await screen.findByTestId("user-menu-manage-subscription"));

    await waitFor(() => {
      expect(host.openedExternalLinks).toEqual([
        "https://auth.traycer.invalid/team/acme/billing",
      ]);
    });
    result.cleanupClient();
  });

  it("shows the current Settings shortcut beside the menu item", async () => {
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings
        triggerTooltip={null}
        trigger={null}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Open user menu" }),
    );

    expect(
      (await screen.findByRole("menuitem", { name: /App settings/ }))
        .textContent,
    ).toContain(formatChordForDisplay("mod+,"));
    result.cleanupClient();
  });

  it("calls AuthService.signOut() once the Sign out confirm is accepted", async () => {
    const host = buildHost();
    await host.tokenStore.signIn(
      { token: "token", refreshToken: "token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    const result = mountMenu(
      host,
      <>
        <UserMenu
          userName="Ada Lovelace"
          email="ada@example.com"
          avatarUrl={null}
          showAppSettings={false}
          triggerTooltip={null}
          trigger={null}
        />
        <SignOutConfirmDialog />
      </>,
    );

    const trigger = await screen.findByTestId("user-menu-trigger");
    fireEvent.click(trigger);
    const signOut = await screen.findByTestId("user-menu-sign-out");
    fireEvent.click(signOut);

    // Selecting the item only asks - signing out is not undoable from the UI.
    expect(await host.tokenStore.get()).not.toBeNull();
    fireEvent.click(await screen.findByTestId("confirm-action"));

    // The cleared token store, not `useAuthStore.status`: this harness's auth
    // bootstrap lands on "signed-out" at mount regardless, so asserting the
    // status alone would pass whether or not sign-out ran.
    await waitFor(async () => {
      expect(await host.tokenStore.get()).toBeNull();
    });
    result.cleanupClient();
  });

  it("leaves the session alone when the Sign out confirm is cancelled", async () => {
    const host = buildHost();
    await host.tokenStore.signIn(
      { token: "token", refreshToken: "token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    const result = mountMenu(
      host,
      <>
        <UserMenu
          userName="Ada Lovelace"
          email="ada@example.com"
          avatarUrl={null}
          showAppSettings={false}
          triggerTooltip={null}
          trigger={null}
        />
        <SignOutConfirmDialog />
      </>,
    );

    fireEvent.click(await screen.findByTestId("user-menu-trigger"));
    fireEvent.click(await screen.findByTestId("user-menu-sign-out"));
    fireEvent.click(await screen.findByTestId("confirm-cancel"));

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    // The session survives - the token the accept case clears is still there.
    expect(await host.tokenStore.get()).not.toBeNull();
    result.cleanupClient();
  });

  it("renders the avatar image when an avatarUrl is provided", async () => {
    const originalImage: unknown = (globalThis as { Image?: unknown }).Image;
    // Radix resolves "loaded" from `image.complete && image.naturalWidth > 0`
    // (and a "load" event); jsdom's Image never satisfies either, so stub a
    // synchronously-complete image.
    class ImmediateImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener(
        type: string,
        listener: (event: { currentTarget: ImmediateImage }) => void,
      ): void {
        // Radix's `handleLoad` reads `event.currentTarget` (react-avatar >= 1.2)
        // to resolve the loaded image, so the synthetic event must carry it.
        if (type === "load") listener({ currentTarget: this });
      }
      removeEventListener(): void {}
    }
    Object.defineProperty(globalThis, "Image", {
      configurable: true,
      writable: true,
      value: ImmediateImage,
    });

    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl="https://example.com/ada.png"
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />,
    );

    try {
      const trigger = await screen.findByTestId("user-menu-trigger");
      const image = await waitFor(() => {
        const el = trigger.querySelector(
          'img[src="https://example.com/ada.png"]',
        );
        if (el === null) throw new Error("avatar image not rendered yet");
        return el;
      });
      expect(image).not.toBeNull();
    } finally {
      result.cleanupClient();
      Object.defineProperty(globalThis, "Image", {
        configurable: true,
        writable: true,
        value: originalImage,
      });
    }
  });

  it("draws initials from the email when the account has no name", async () => {
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName=""
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={null}
      />,
    );

    const trigger = await screen.findByTestId("user-menu-trigger");

    expect(within(trigger).getByTestId("person-avatar").textContent).toBe("AD");
    result.cleanupClient();
  });

  // The strip foot's account row passes its own trigger element; the menu
  // must open it through Radix's own pointerdown handling rather than an
  // onClick this component wires itself (jsdom has no PointerEvent capture,
  // so a plain click on a trigger with no onClick of its own would not open
  // it if Radix's mechanism were bypassed).
  it("opens a custom trigger through Radix's own pointerdown handling", async () => {
    const host = buildHost();
    const result = mountMenu(
      host,
      <UserMenu
        userName="Ada Lovelace"
        email="ada@example.com"
        avatarUrl={null}
        showAppSettings={false}
        triggerTooltip={null}
        trigger={
          <button type="button" data-testid="custom-trigger">
            Custom
          </button>
        }
      />,
    );

    const trigger = await screen.findByTestId("custom-trigger");
    expect(screen.queryByTestId("user-menu-content")).toBeNull();
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    expect(await screen.findByTestId("user-menu-content")).toBeTruthy();

    result.cleanupClient();
  });
});
