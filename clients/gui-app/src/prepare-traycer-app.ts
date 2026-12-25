import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { prepareHostRuntime, type HostRpcRegistry } from "@/lib/host";
import { hostRemovalStateQueryOptions } from "@/hooks/runner/use-runner-host-removal-state-query";
import { queryClient } from "@/lib/query-client";
import { readDesktopWindowId } from "@/lib/windows/desktop-window-id";
import { prepareAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { localHostIdQueryOptions } from "@/providers/host-runtime-provider";
import { prepareWindowsBridge } from "@/providers/windows-bridge";
import { createAppRouter, type AppRouter } from "@/router";

interface PreparedRouter {
  readonly router: AppRouter;
  readonly initialRoute: string | null;
  readonly windowId: string | null;
}

/** The router whose first page loads before the first drawing. */
let preparedRouter: PreparedRouter | null = null;

/** The prepared router if it is this window's, or a new one. */
export function routerFor(
  initialRoute: string | null,
  windowId: string | null,
): AppRouter {
  return preparedRouter !== null &&
    preparedRouter.initialRoute === initialRoute &&
    preparedRouter.windowId === windowId
    ? preparedRouter.router
    : createAppRouter(initialRoute, windowId);
}

/**
 * Puts in place what main has already answered, before the first drawing: who
 * is signed in, whether this computer's host was removed, that account's
 * settings, this window's tabs. `tabs` resolves
 * once all of it is; `loadPage` then loads the page in front; `draw` ends the
 * preparing, and the app's own providers go on from wherever it stands.
 */
export function prepareTraycerApp(input: {
  readonly runnerHost: IRunnerHost;
  readonly registry: HostRpcRegistry;
  readonly initialRoute: string | null;
}): {
  readonly tabs: Promise<void>;
  readonly loadPage: () => Promise<void>;
  readonly draw: () => void;
} {
  const { runnerHost, registry, initialRoute } = input;
  const drawing = { begun: false };
  const tabs = (async () => {
    const { hostManagement } = runnerHost;
    await Promise.all([
      prepareHostRuntime({
        runnerHost,
        registry,
        remoteFetcher: null,
        queryClient,
      }),
      hostManagement === null
        ? undefined
        : queryClient.prefetchQuery(
            hostRemovalStateQueryOptions(hostManagement, true),
          ),
    ]);
    performance.mark("startup:runtime-ready");
    if (drawing.begun) return;
    prepareAccountPreferenceEdge();
    await prepareWindowsBridge(runnerHost, () =>
      queryClient.ensureQueryData(localHostIdQueryOptions(runnerHost)),
    );
    performance.mark("startup:tabs-ready");
  })();
  return {
    tabs,
    loadPage: async () => {
      const windowId = readDesktopWindowId(runnerHost);
      const router = createAppRouter(initialRoute, windowId);
      preparedRouter = { router, initialRoute, windowId };
      await router.load();
      performance.mark("startup:route-ready");
    },
    draw: () => {
      drawing.begun = true;
    },
  };
}
