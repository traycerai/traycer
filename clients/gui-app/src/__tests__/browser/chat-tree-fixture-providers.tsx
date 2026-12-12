import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { LazyMotion, domMax } from "motion/react";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

const emptyDirectoryFetcher: RemoteHostFetcher = () =>
  Promise.resolve({ kind: "hosts", entries: [] });

/** The query client, runner host and host runtime around a tree page's own providers. */
export function FixtureProviders(props: {
  readonly queryClient: QueryClient;
  readonly runnerHost: MockRunnerHost;
  readonly messengerFactory: MessengerFactory<HostRpcRegistry>;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <RunnerHostProvider runnerHost={props.runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={props.messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={emptyDirectoryFetcher}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <LazyMotion features={domMax}>
            <TooltipProvider>{props.children}</TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}
