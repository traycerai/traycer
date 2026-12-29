import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { WorkerPoolManager } from "@pierre/diffs/worker";
import {
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { DiffWorkerPoolProvider } from "@/components/diff-worker-pool-provider";
import { useFencedCatalog } from "@/components/settings/move/one-plan/use-fenced-catalog";
import {
  BotConnectorSettingsClientContext,
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  acquireDiffWorkerPool,
  getDiffWorkerPool,
} from "@/lib/diff/diff-worker-pool-demand";
import {
  bindAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";
import { useTerminalTheme } from "@/lib/terminal-theme";
import { useTerminalThemeHint } from "@/lib/terminal-theme-hint";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { getActiveSyntaxTheme } from "@/lib/themes/syntax-theme";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { DraftNewRoute } from "@/routes/draft-new-route-components";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { observeDesktopLandingRoute } from "@/stores/tabs/desktop-tabs-persistence";
import { createPageQueryClient } from "./page-query-client";

const accountId = "reader";
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: accountId, username: accountId },
});
const client = createPageQueryClient();

function unexpectedWrite(): never {
  throw new Error("This window only reads the saved route");
}

async function startWindow() {
  await openDesktopPreferences({
    noticeFrom: 0,
    currentClearRevision: () => 0,
    admission: () => Promise.resolve({ accountId, admissionId: 1 }),
    open: ({ requestId }) =>
      Promise.resolve({
        requestId,
        revision: 1,
        records: {},
        localStorageKeys: [],
        retiredKeys: [],
      }),
    loadAccount: ({ requestId, admissionId }) =>
      Promise.resolve({
        kind: "loaded",
        requestId,
        accountId,
        admissionId,
        revision: 1,
        records: {},
        retiredKeys: [],
        retiredEmailKeys: [],
      }),
    onAdmission: () => ({ dispose: () => undefined }),
    onChange: () => ({ dispose: () => undefined }),
    setItem: unexpectedWrite,
    removeItem: unexpectedWrite,
    saveConfirmed: unexpectedWrite,
    setClearTime: unexpectedWrite,
    markSeen: unexpectedWrite,
    setPins: unexpectedWrite,
    clear: unexpectedWrite,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: DraftNewRoute }),
  });
  return (
    <>
      <button
        onClick={() => bindAccountPreferences({ accountId, legacyEmail: null })}
      >
        Install preferences
      </button>
      <button
        onClick={() =>
          observeDesktopLandingRoute({
            landingRoutePending: true,
            landingAdmissionId: 1,
            activeLandingDraftId: null,
            landingDrafts: [],
            epicTabs: [],
            activeTabId: null,
            canvasByTabId: {},
          })
        }
      >
        Hold saved route
      </button>
      <section>
        <RouterProvider router={router} />
      </section>
    </>
  );
}

function session() {
  let current: BotConnectorSignIn | null = {
    identity: accountId,
    session: 1,
    credential: 1,
  };
  const listeners = new Set<() => void>();
  const connection: BotConnectorSettingsClient = {
    signIn: () => current && { ...current },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => Promise.resolve({ kind: "unauthorized" }),
  };
  return {
    connection,
    publish(next: BotConnectorSignIn | null) {
      current = next;
      for (const wake of listeners) wake();
    },
  };
}

export function Viewer() {
  const viewer = useBotConnectorViewer();
  const live = liveSignIn(viewer.client, viewer.signIn);
  return (
    <output>
      {live ? [live.session, live.credential].join("/") : "signed out"}
    </output>
  );
}

export function Settings() {
  const [source, setSource] = useState(session);
  return (
    <BotConnectorSettingsClientContext value={source.connection}>
      <Viewer />
      <button
        onClick={() => {
          source.publish(null);
          source.publish({ identity: accountId, session: 2, credential: 1 });
        }}
      >
        Sign back in
      </button>
      <button
        onClick={() =>
          source.publish({ identity: accountId, session: 2, credential: 2 })
        }
      >
        Refresh
      </button>
      <button
        onClick={() =>
          source.publish({ identity: "other", session: 2, credential: 3 })
        }
      >
        Change account
      </button>
      <button onClick={() => setSource(session())}>Replace client</button>
    </BotConnectorSettingsClientContext>
  );
}

const failure = location.search === "?error";
const queryKey = ["catalog", failure];
const sameData = { environments: [] };
client.setQueryData(queryKey, sameData);
const hash = client.defaultQueryOptions({ queryKey }).queryHash;
const fence = new Map([[hash, { dataCount: 1, errorCount: 0 }]]);
let requests = 0;

function readCatalog(): Promise<typeof sameData> {
  requests++;
  if (failure) return Promise.reject(new Error("offline"));
  // Hold a duplicate to expose a refetch loop without hammering the page.
  return requests === 1
    ? Promise.resolve(sameData)
    : Promise.withResolvers<typeof sameData>().promise;
}

export function Catalog() {
  const list = useQuery(
    queryOptions({
      queryKey,
      staleTime: Infinity,
      queryFn: () => readCatalog(),
    }),
  );
  const state = useFencedCatalog(true, fence, hash, list);
  return (
    <>
      <output>{state}</output>
      <button
        onClick={() =>
          client.getQueryCache().get(hash)?.setState({ fetchStatus: "idle" })
        }
      >
        Finish old read
      </button>
    </>
  );
}

function draftTheme(color: string, background: string) {
  useThemeLibraryStore.getState().setDraft({
    id: "local",
    version: 1,
    name: "Local",
    appearance: "dark",
    base: DEFAULT_THEME_PRESET,
    colors: { "term-foreground": color, "term-background": background },
    syntax: { colors: { "editor.foreground": color }, tokenColors: [] },
  });
}

export function TerminalColors() {
  const palette = useTerminalTheme();
  const hint = useTerminalThemeHint();
  return (
    <>
      <output
        aria-label="xterm"
        style={{
          color: palette.foreground,
          backgroundColor: palette.background,
        }}
      >
        Terminal
      </output>
      <output
        aria-label="creation hint"
        style={{ color: hint.foreground, backgroundColor: hint.background }}
      >
        Startup
      </output>
    </>
  );
}

let initialPool: WorkerPoolManager | undefined;
let seed: unknown;
export function Diffs() {
  return (
    <ResolvedThemeContext
      value={{ resolvedTheme: "dark", themePreset: DEFAULT_THEME_PRESET }}
    >
      <TerminalColors />
      <DiffWorkerPoolProvider>
        <button onClick={() => draftTheme("#abcdef", "#123456")}>
          Change palette
        </button>
        <button
          onClick={() => {
            window.addEventListener("pagehide", acquireDiffWorkerPool(), {
              once: true,
            });
            initialPool = getDiffWorkerPool();
            seed = initialPool?.getDiffRenderOptions().theme;
          }}
        >
          Open diff
        </button>
        <button onClick={() => useThemeLibraryStore.getState().cancelDraft()}>
          Cancel theme
        </button>
      </DiffWorkerPoolProvider>
    </ResolvedThemeContext>
  );
}

declare global {
  interface Window {
    __compiledReaders: {
      requests: () => number;
      theme: () => {
        seed: unknown;
        expected: string;
        current: unknown;
        original: boolean;
      };
    };
  }
}
window.__compiledReaders = {
  requests: () => requests,
  theme: () => ({
    seed,
    expected: getActiveSyntaxTheme()?.name ?? "pierre-dark",
    current: getDiffWorkerPool()?.getDiffRenderOptions().theme,
    original: initialPool !== undefined && initialPool === getDiffWorkerPool(),
  }),
};

async function demo() {
  switch (location.search) {
    case "?route":
      return startWindow();
    case "?pending":
    case "?paused":
      client
        .getQueryCache()
        .get(hash)
        ?.setState({
          fetchStatus: location.search === "?paused" ? "paused" : "fetching",
        });
      return <Catalog />;
    case "?catalog":
    case "?error":
      return <Catalog />;
    case "?settings":
      return <Settings />;
    default:
      draftTheme("#123456", "#112233");
      return <Diffs />;
  }
}
const container = document.getElementById("root");
if (!container) throw new Error("missing root");
const root = createRoot(container);
void demo().then((view) =>
  root.render(
    <QueryClientProvider client={client}>{view}</QueryClientProvider>,
  ),
);
