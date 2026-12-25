import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { use, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ComputerClient } from "../../../../client";
import { connectionOf } from "../../../../live/sample/host/connection";
import {
  HostRuntimeContext,
  HostRuntimeProvider,
  HostStreamProvider,
  useHostBinding,
} from "@/lib/host";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { queryClient } from "@/lib/query-client";
import { ProvidersChangedStreamMount } from "@/providers/providers-changed-stream-mount";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { runnerHost, useSession } from "../../../auth/session";
import { useSettings } from "../../frame";
import {
  openSampleSettings,
  sampleComputers,
  sampleMessenger,
  sampleQueries,
} from "../sample";
import { sampleShell } from "../sample/shell";
import { ConnectorReturns } from "../signin";
import { SettingsLinks } from "./links";
import { PickSync, useAppFocus } from "./pick";
import { publishRuntime, useRuntime, useRuntimeWanted } from "./published";
import { ReferenceTheme } from "./theme";

/**
 * Runs the reference app's own data layer - its host clients and query cache -
 * for native pages. Mount it once, above them. It starts when the first page
 * asks for it and runs until Settings closes.
 */
export function ReferenceRuntime() {
  const session = useSession();
  const { computer } = useSettings();
  const wanted = useRuntimeWanted();
  const [started, setStarted] = useState(false);
  if (wanted && !started) setStarted(true);
  if (!started) return null;
  if (computer.simulated !== undefined)
    return <RunningSample computer={computer} />;
  if (session.kind !== "signed-in") return null;
  return <Running key={session.signedIn.userId} />;
}

function Running() {
  useAppFocus();
  return (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={null}
          invalidator={null}
          requestId={null}
          remoteFetcher={null}
          fallback={null}
        >
          <HostStreamProvider>
            <ProvidersChangedStreamMount />
            <PickSync />
            <ConnectorReturns />
            <SettingsLinks />
            <Publish queries={queryClient} />
          </HostStreamProvider>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>
  );
}

/** The same data layer over the sample's computers and account. */
function RunningSample({ computer }: { computer: ComputerClient }) {
  const [open, setOpen] = useState(false);
  // The runtime makes its sign-in service as it mounts, so the sample's has to
  // be in place before that.
  useEffect(() => {
    const close = openSampleSettings();
    setOpen(true);
    return () => {
      setOpen(false);
      close();
    };
  }, []);
  const messenger = useMemo(() => () => sampleMessenger(computer), [computer]);
  if (!open) return null;
  return (
    <RunnerHostProvider runnerHost={sampleShell}>
      <QueryClientProvider client={sampleQueries}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messenger}
          invalidator={null}
          requestId={null}
          remoteFetcher={sampleComputers}
          fallback={null}
        >
          <PickSync />
          <SettingsLinks />
          <Publish queries={sampleQueries} />
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>
  );
}

function Publish({ queries }: { queries: QueryClient }) {
  const binding = useHostBinding();
  const stream = use(StreamRuntimeContext);
  useEffect(
    () =>
      binding === null
        ? undefined
        : publishRuntime({ binding, stream, queries }),
    [binding, stream, queries],
  );
  return null;
}

/**
 * Gives `children` the reference app's contexts, on the computer the app works
 * through. Every page and sheet draws its body inside one, because a pushed
 * page is not a descendant of the page that pushed it.
 */
export function ReferenceScope({
  pending,
  children,
}: {
  /** Drawn until the runtime answers. */
  pending: ReactNode;
  children: ReactNode;
}) {
  const published = useRuntime();
  const { computer } = useSettings();
  const sampled = computer.simulated !== undefined;
  // One sign-in's pages never draw over the other's reads.
  const runtime =
    published !== null && (published.queries === sampleQueries) === sampled
      ? published
      : null;
  const hostId = connectionOf(computer)?.hostId ?? null;
  const binding = useMemo(
    () =>
      runtime === null || hostId === null
        ? null
        : {
            ...runtime.binding,
            hostId,
            hostClient:
              runtime.binding.hostClient.createRequesterForHostId(hostId),
          },
    [runtime, hostId],
  );
  if (runtime === null || binding === null) return pending;
  return (
    <RunnerHostContext.Provider value={sampled ? sampleShell : runnerHost}>
      <QueryClientProvider client={runtime.queries}>
        <HostRuntimeContext.Provider value={binding}>
          <StreamRuntimeContext.Provider value={runtime.stream}>
            <ReferenceTheme>{children}</ReferenceTheme>
          </StreamRuntimeContext.Provider>
        </HostRuntimeContext.Provider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}
