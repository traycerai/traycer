import type { ReactNode } from "react";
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
import { AppColumnFrame } from "@/components/layout/app-column-frame";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { MobileTaskListDrawer } from "@/components/layout/shell/mobile-task-list-drawer";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import type { ThemePreset } from "@/lib/theme-presets";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The phone's task list beside the desktop's ground, for the one claim only a
 * real cascade answers: what colour each surface paints under a theme.
 *
 * The real `MobileTaskListDrawer`, open, whose inner panel is the phone's list
 * surface; the real `AppColumnFrame`, whose ground the desktop list shows
 * through; and a task area in the production `task-ground-scope`, as a task's
 * mount carries it. `__mobileTaskListGroundProbe.setTheme` switches the mode
 * and palette through the real settings store and theme applier.
 */
declare global {
  interface Window {
    __mobileTaskListGroundProbe?: {
      readonly setTheme: (mode: "light" | "dark", preset: ThemePreset) => void;
      readonly closeDrawer: () => void;
    };
  }
}

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const WINDOWS_BRIDGE = { bridge: null, hasHydrated: true } as const;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `mobile-task-list-ground-${String(++requestCounter)}`,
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

window.__mobileTaskListGroundProbe = {
  setTheme: (mode, preset) => {
    useSettingsStore.getState().setTheme(mode);
    useSettingsStore.getState().setThemePreset(preset);
  },
  closeDrawer: () => {
    useMobileNavStore.getState().setOpen(false);
  },
};

useMobileNavStore.getState().setOpen(true);

export function Fixture(): ReactNode {
  return (
    <RootDndProvider>
      <AppColumnFrame
        placement="top"
        titleBand="header"
        columnRef={() => undefined}
        header={null}
        strip={null}
        banners={null}
        surface={
          // Inset, so a picture shows the column's ground around the task.
          <div className="size-full p-6">
            <div
              data-testid="fixture-task-area"
              className="task-ground-scope canvas-token-scope size-full rounded-lg bg-canvas"
            />
          </div>
        }
        mainTail={null}
        tail={null}
      />
      <MobileTaskListDrawer />
    </RootDndProvider>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-fixture-runtime-fallback />}
          >
            <LazyMotion features={domAnimation}>
              <TooltipProvider>
                <WindowsBridgeContext.Provider value={WINDOWS_BRIDGE}>
                  <Fixture />
                </WindowsBridgeContext.Provider>
              </TooltipProvider>
            </LazyMotion>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
