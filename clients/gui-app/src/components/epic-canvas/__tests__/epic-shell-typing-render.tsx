import { render, type RenderResult } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { SessionSurface, type SurfaceRig } from "./epic-shell-typing-surface";

const noop = (): void => undefined;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger({
    registry,
    requestId: () => "synthetic-request",
    handlers: {},
  });
const router: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: noop,
  navigateSettings: noop,
  navigateToEpic: noop,
  navigateToEpicTab: noop,
  navigateToEpicList: noop,
  navigateSettingsSection: noop,
  navigateToTabIntent: noop,
  goBack: noop,
  goForward: noop,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

/**
 * The real shell under the controller's snapshot, inside the host providers it
 * needs. `remoteHosts` is what the host directory lists, which names them.
 */
export function renderSessionSurface(
  rig: SurfaceRig,
  remoteHosts: readonly RemoteHostDirectoryEntry[],
): RenderResult {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  return render(
    <TestRouterProvider>
      <QueryClientProvider client={client}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [...remoteHosts] })
            }
            fallback={null}
          >
            <TooltipProvider>
              <CommandPaletteRouterContext.Provider value={router}>
                <SessionSurface rig={rig} />
              </CommandPaletteRouterContext.Provider>
            </TooltipProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>,
  );
}
