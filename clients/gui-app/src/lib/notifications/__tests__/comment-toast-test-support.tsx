/**
 * The pop-ups' place in `traycer-app.tsx`: `<Toaster />` beside the host
 * runtime, not inside it. The runtime is the real provider, signed in through
 * the real auth service, with the messenger answering titles as the pool.
 */
import { vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HostRuntimeProvider } from "@/lib/host";
import {
  getHostBindingSnapshot,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";
import { PoolRunnerHost } from "@/lib/host/test-support/pool-serving-runtime-world";
import { createAppQueryClient } from "@/lib/query-client";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { installAuthValidationFetch } from "../../../../__tests__/test-browser-apis";

/** What the pool answers, for every artifact asked about. */
export const poolTitle = vi.fn<() => string | Promise<string>>();

// One identity across renders: a new one rebuilds the runtime.
function noRemoteHosts() {
  return Promise.resolve({ kind: "hosts" as const, entries: [] });
}

export interface ToastApp {
  /** Mounts the runtime beside the pop-ups and resolves once it is published. */
  readonly startRuntime: () => Promise<void>;
  readonly titleCalls: () => MockHostMessenger<HostRpcRegistry>["calls"];
  readonly dispose: () => void;
}

/** The pop-ups of a signed-in person's window, its runtime not yet there. */
export async function mountToastApp(): Promise<ToastApp> {
  const runnerHost = new PoolRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  await runnerHost.tokenStore.signIn(
    { token: "token", refreshToken: "refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  const restoreValidation = installAuthValidationFetch();
  const queryClient = createAppQueryClient();
  let requestSeq = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `toast-${++requestSeq}`,
    handlers: {
      "epic.getArtifactTitles": async ({ artifacts }) => {
        const title = await poolTitle();
        return {
          titles: artifacts.map((artifact) => ({ ...artifact, title })),
        };
      },
    },
  });
  const messengerFactory = () => messenger;
  const app = (withRuntime: boolean) => (
    <RunnerHostContext.Provider value={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          {withRuntime ? (
            <HostRuntimeProvider
              registry={hostRpcRegistry}
              messengerFactory={messengerFactory}
              invalidator={null}
              requestId={null}
              remoteFetcher={noRemoteHosts}
              fallback={null}
            >
              {null}
            </HostRuntimeProvider>
          ) : null}
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
  const view = render(app(false));
  return {
    startRuntime: async () => {
      const published = Promise.withResolvers<void>();
      const stop = subscribeHostBindingSnapshot(() => {
        if (getHostBindingSnapshot() !== null) published.resolve();
      });
      // Its startup effect runs as this `act` ends, so the wait is a second one.
      act(() => view.rerender(app(true)));
      await act(() => published.promise);
      stop();
    },
    titleCalls: () =>
      messenger.calls.filter(
        (call) => call.method === "epic.getArtifactTitles",
      ),
    dispose: () => {
      cleanup();
      queryClient.clear();
      restoreValidation();
    },
  };
}
