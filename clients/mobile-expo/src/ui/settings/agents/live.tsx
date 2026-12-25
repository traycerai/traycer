import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  QueryClientProvider,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { use, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import {
  ConfigurationSourceContext,
  useConfigurationSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { HostRuntimeContext, type HostRpcRegistry } from "@/lib/host";
import {
  StreamRuntimeContext,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";

interface Surroundings {
  readonly queries: QueryClient;
  readonly source: ConfigurationSource;
  readonly host: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly stream: StreamRuntimeBinding | null;
  readonly runner: IRunnerHost | null;
}

function useSurroundings(): Surroundings {
  const queries = useQueryClient();
  const source = useConfigurationSource();
  const host = use(HostRuntimeContext);
  const stream = use(StreamRuntimeContext);
  const runner = use(RunnerHostContext);
  return useMemo(
    () => ({ queries, source, host, stream, runner }),
    [queries, source, host, stream, runner],
  );
}

interface Held<T> {
  readonly value: T;
  readonly around: Surroundings;
}
export type Live<T> = StoreApi<Held<T>>;

/**
 * This page's value and contexts, kept current for the pages and sheets it
 * opens: those are drawn beside it, never under it.
 */
export function useLive<T>(value: T): Live<T> {
  const around = useSurroundings();
  const [live] = useState(() =>
    createStore<Held<T>>(() => ({ value, around })),
  );
  useLayoutEffect(() => {
    const held = live.getState();
    if (held.value !== value || held.around !== around)
      live.setState({ value, around });
  }, [live, value, around]);
  return live;
}

export function LiveScope<T>({
  live,
  children,
}: {
  live: Live<T>;
  children: (value: T) => ReactNode;
}) {
  const { value, around } = useStore(live);
  return (
    <RunnerHostContext.Provider value={around.runner}>
      <QueryClientProvider client={around.queries}>
        <HostRuntimeContext.Provider value={around.host}>
          <StreamRuntimeContext.Provider value={around.stream}>
            <ConfigurationSourceContext.Provider value={around.source}>
              {children(value)}
            </ConfigurationSourceContext.Provider>
          </StreamRuntimeContext.Provider>
        </HostRuntimeContext.Provider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}
