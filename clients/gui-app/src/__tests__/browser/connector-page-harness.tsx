import { useEffect, useState, type ReactNode } from "react";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { Dialog as DialogPrimitive } from "radix-ui";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";

const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory(),
});

/** The real Settings modal, with its Close and Escape paths wired for a fixture. */
export function ConnectorSettingsDialogFixture(): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <SystemTabModalSurface
        active={{ kind: "settings", section: "mcp-servers" }}
        editingTheme={false}
        onPromote={null}
        onClose={() => setOpen(false)}
      />
    </DialogPrimitive.Root>
  );
}

/** A real Connectors page, once its runner is signed in. */
export function ConnectorPageHarness(props: {
  readonly queryClient: QueryClient;
  readonly runner: IRunnerHost;
  readonly signedIn: Promise<unknown>;
  readonly messengerFactory: MessengerFactory<HostRpcRegistry>;
  readonly source: ConfigurationSource;
  /** What the app mounts beside the page. */
  readonly beside: ReactNode;
  readonly page: ReactNode;
}): ReactNode {
  const { signedIn } = props;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    void signedIn.then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, [signedIn]);
  if (!ready) return null;
  return (
    <QueryClientProvider client={props.queryClient}>
      <RunnerHostProvider runnerHost={props.runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={props.messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <RouterContextProvider router={router}>
            <ThemeProvider>
              <TooltipProvider>
                {props.beside}
                <ConfigurationSourceContext value={props.source}>
                  {/* Scrolls as the settings' own pane does. */}
                  <main className="relative h-dvh overflow-x-hidden overflow-y-auto bg-background text-foreground">
                    {props.page}
                  </main>
                </ConfigurationSourceContext>
              </TooltipProvider>
            </ThemeProvider>
          </RouterContextProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}
