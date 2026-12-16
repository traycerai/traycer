import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { AppErrorScreen } from "@/components/errors/app-error-screen";
import { HostRuntimeBootFallback } from "@/components/host/host-runtime-boot-fallback";
import { DefaultHostReadyGate } from "@/components/layout/host-readiness-controller";
import { HostReadinessControllerContext } from "@/components/layout/host-readiness-controller-context";
import { WindowReloadProvider } from "@/components/layout/bridges/window-reload-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";

const noop = (): void => undefined;
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
let requestNumber = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `scroll-screens-${String(++requestNumber)}`,
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "2.0.0",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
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
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
    },
  });

const presentation = {
  targetKind: "local" as const,
  localBootIntent: true,
  localHostState: "unavailable" as const,
  stage: "loading" as const,
  progress: null,
  lastProgress: null,
  provisioningError: new Error("Host startup failed"),
  ensureFailure: null,
  provisioning: false,
  removed: false,
  hostBusy: false,
  canManageHost: true,
  retryProvisioning: noop,
  forceProvisioning: noop,
  reinstall: noop,
  configureShell: noop,
  refreshDirectory: noop,
  openSettings: noop,
  compatibility: {
    status: "compatible" as const,
    degraded: false,
    unreachable: false,
    hostStatus: null,
  },
};

useAuthStore.getState().setSignedIn(
  {
    userId: "fixture-account",
    userName: "Fixture Account",
    email: "fixture@example.invalid",
    avatarUrl: null,
  },
  { userId: "fixture-account", username: "fixture" },
  [],
);

function Gate(): ReactElement {
  return (
    <HostReadinessControllerContext.Provider
      value={{
        readinessFor: () => ({ kind: "provisioning-error" }),
        defaultHostPresentation: presentation,
        hasBeenDefaultHostReady: false,
        startPageAwaitingHost: false,
      }}
    >
      <DefaultHostReadyGate>
        <div>Ready</div>
      </DefaultHostReadyGate>
    </HostReadinessControllerContext.Provider>
  );
}

function Face(): ReactElement {
  const face = new URLSearchParams(location.search).get("face");
  if (face === "gate") return <Gate />;
  if (face === "error") {
    return (
      <WindowReloadProvider>
        <AppErrorScreen
          error={new Error("Renderer failed")}
          capture={null}
          onRefresh={noop}
          onReturnHome={noop}
        />
      </WindowReloadProvider>
    );
  }
  return (
    <HostRuntimeBootFallback
      onConfigureShell={noop}
      onOpenSettings={noop}
      onMenuOpenSettings={noop}
    />
  );
}

export function ScrollScreensFixture(): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <LazyMotion features={domAnimation}>
            <TooltipProvider>
              <WindowsBridgeContext.Provider
                value={{ bridge: null, hasHydrated: true }}
              >
                <Face />
              </WindowsBridgeContext.Provider>
            </TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

function mountScrollScreens(): void {
  const root = document.querySelector("#root");
  if (!(root instanceof HTMLElement)) throw new Error("fixture root missing");
  const rootRoute = createRootRoute({ component: ScrollScreensFixture });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  createRoot(root).render(<RouterProvider router={router} />);
}

mountScrollScreens();
