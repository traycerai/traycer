import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  isBrowserCanvasHydrated,
  subscribeBrowserCanvasHydration,
} from "@/lib/tab-sync/browser-canvas-hydration";
import { resolveDesktopWindowsBridge } from "@/lib/windows/desktop-capabilities";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  getCompletedHydrationRequest,
  installMissingDesktopWindowsBridge,
  openDesktopWindowsBridge,
  preparedFor,
  subscribeWindowsBridgeHydration,
  takePrepared,
  type RestoredChatFacts,
  type WindowsBridgeHydrationRequest,
} from "@/providers/windows-bridge";
import {
  WindowsBridgeContext,
  type RestoredWindowChat,
  type WindowsBridgeContextValue,
} from "@/providers/windows-bridge-context";

interface WindowsBridgeProviderProps {
  readonly children: ReactNode;
}

/**
 * Resolves the desktop windows bridge from the runner host and wires the
 * per-window projection (open epic tabs, landing drafts, ownership) to it.
 *
 * Auth-session cross-window projection used to live here too, but it has
 * moved into `WindowsBridgeAuthSessionBridge` - that component lives inside
 * `HostRuntimeProvider` where it can talk to `AuthService` directly
 * (`onSessionSnapshotChange` / `ingestProjectedSessionSnapshot`) instead of
 * reading and writing a raw bearer through `useAuthStore`. Host / runtime
 * consumers must NOT read the bearer here; the live runtime auth authority
 * is the `RequestContext` produced by `AuthService.getRequestContextProvider()`.
 */
export function WindowsBridgeProvider(
  props: WindowsBridgeProviderProps,
): ReactNode {
  const runnerHost = useRunnerHost();
  const bridge = useMemo(
    () => resolveDesktopWindowsBridge(runnerHost),
    [runnerHost],
  );
  const hydrationRequest = useMemo<WindowsBridgeHydrationRequest | null>(() => {
    if (bridge === null) return null;
    return preparedFor(bridge)?.request ?? { bridge };
  }, [bridge]);
  const completedRequest = useSyncExternalStore(
    subscribeWindowsBridgeHydration,
    getCompletedHydrationRequest,
    getCompletedHydrationRequest,
  );
  const browserHydrated = useSyncExternalStore(
    subscribeBrowserCanvasHydration,
    isBrowserCanvasHydrated,
    isBrowserCanvasHydrated,
  );
  const hasHydrated =
    hydrationRequest === null
      ? browserHydrated
      : completedRequest === hydrationRequest;
  const [learned, setLearned] = useState<{
    readonly request: WindowsBridgeHydrationRequest;
    readonly facts: RestoredChatFacts;
  } | null>(() => {
    const prepared = bridge === null ? null : preparedFor(bridge);
    return prepared === null || prepared.facts === null
      ? null
      : { request: prepared.request, facts: prepared.facts };
  });

  useLayoutEffect(() => {
    if (bridge === null) return installMissingDesktopWindowsBridge();
    if (hydrationRequest === null) return;
    const learn = (facts: RestoredChatFacts): void => {
      setLearned((last) =>
        last?.facts === facts ? last : { request: hydrationRequest, facts },
      );
    };
    return (
      takePrepared(hydrationRequest, learn) ??
      openDesktopWindowsBridge({
        request: hydrationRequest,
        runnerHost,
        readLocalHostId: () => runnerHost.getLastKnownLocalHostId(),
        learn,
      })
    );
  }, [bridge, hydrationRequest, runnerHost]);

  const restoredChat = useMemo<RestoredWindowChat | null>(() => {
    if (!hasHydrated || learned?.request !== hydrationRequest) return null;
    const { tile, localHostId } = learned.facts;
    return tile === null || localHostId === null ? null : { tile, localHostId };
  }, [hasHydrated, hydrationRequest, learned]);
  const value = useMemo<WindowsBridgeContextValue>(
    () => ({ bridge, hasHydrated, restoredChat }),
    [bridge, hasHydrated, restoredChat],
  );
  return (
    <WindowsBridgeContext.Provider value={value}>
      {props.children}
    </WindowsBridgeContext.Provider>
  );
}
