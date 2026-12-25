import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { BrowserCatalogRecord } from "@traycer/protocol/host/browser/catalog-contracts";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import {
  BrowsersPanelActions,
  BrowsersPanelAdd,
} from "@/components/epic-canvas/sidebar/epic-browser-sidebar";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BrowserCatalogModel } from "@/hooks/browser/use-browser-catalog-inventory";
import type {
  BrowserSessionsSession,
  BrowserSessionsSessionArgs,
} from "@/lib/browser-view/sessions/browser-sessions-session";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const HOST_ID = "host-test";
const EPIC_ID = "epic-1";

const harness = vi.hoisted(() => ({
  callbacks: [] as BrowserSessionsSessionArgs["callbacks"][],
  headerDraws: 0,
  pickerDraws: 0,
  catalog: null as BrowserCatalogModel | null,
  hosts: [] as HostScopeOption[],
}));

vi.mock("@/lib/browser-view/sessions/browser-sessions-session", () => ({
  openBrowserSessionsSession: (
    args: BrowserSessionsSessionArgs,
  ): BrowserSessionsSession => {
    harness.callbacks.push(args.callbacks);
    return {
      send: () => undefined,
      close: () => undefined,
      askMainAgain: () => undefined,
    };
  },
}));
// The header asks this once per draw and nothing else here does, so its calls
// are the header's draws, whatever started them.
vi.mock("@/stores/epics/panel-header-search-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/epics/panel-header-search-store")
    >();
  return {
    ...actual,
    usePanelHeaderSearchOpen: (
      ...args: Parameters<typeof actual.usePanelHeaderSearchOpen>
    ) => {
      harness.headerDraws += 1;
      return actual.usePanelHeaderSearchOpen(...args);
    },
  };
});
// The same for the picker.
vi.mock("@/hooks/browser/use-browser-catalog-actions", () => ({
  useBrowserCatalogActions: () => {
    harness.pickerDraws += 1;
    return {
      closeTab: () => Promise.resolve(),
      withOwner: () => Promise.reject(new Error("not used")),
      canDialOwner: () => true,
    };
  },
}));
vi.mock("@/hooks/browser/use-browser-catalog-inventory", () => ({
  useBrowserCatalogInventory: () => harness.catalog,
}));
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-test",
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => ({
    hostId: "host-test",
    getRequestContextUserId: () => null,
  }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: () => "user-test",
}));
vi.mock("@/lib/host/transport-key", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/transport-key")>()),
  remoteAwareOwnerIdentityKey: () => "owner-key",
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  hostStreamTransportKeyFor: () => "stream-key",
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => {
  const openTransport = () => {
    throw new Error("transport is not opened in this test");
  };
  return { useDurableStreamTransportFactory: () => openTransport };
});
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "host-test",
}));
vi.mock("@/providers/use-runner-host", () => {
  const runnerHost = { browserView: null };
  return {
    useRunnerHost: () => runnerHost,
    useRunnerHostOrNull: () => runnerHost,
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({
    hosts: harness.hosts,
    readHosts: () => harness.hosts,
    isLoading: false,
    listsResolved: true,
    listsFailed: false,
    retryLists: () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-surface-host-pin", () => ({
  useTabSurfaceKey: (kind: string, tabId: string) => `${kind}:${tabId}`,
  useSurfaceHostPin: () => ({
    selection: null,
    honoredSelection: null,
    resolvedHostId: "host-test",
    followingHostId: "host-test",
    setSelection: () => undefined,
  }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));

function hostOption(
  hostId: string,
  state: "online" | "removed",
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    health: {
      state,
      label: state,
      detail: null,
      tone: state === "online" ? "live" : "idle",
    },
  });
}

function catalog(
  records: readonly BrowserCatalogRecord[],
): BrowserCatalogModel {
  return {
    status: "ready",
    scope: "cloud",
    records,
    refetch: () => undefined,
  };
}

function record(hostId: string): BrowserCatalogRecord {
  return {
    epicId: EPIC_ID,
    hostId,
    sessionId: `catalog-${hostId}`,
    inventoryRevision: 1,
    lastActivityAt: 1,
    tabs: [{ tabId: "catalog-tab", title: "Docs", url: "https://docs.test" }],
  };
}

function session(overrides: Partial<BrowserSessionInfo>): BrowserSessionInfo {
  return sessionInfo({
    sessionId: "live-session",
    hostId: HOST_ID,
    tabs: [tabInfo({ tabId: "live-tab", url: "https://app.test" })],
    ...overrides,
  });
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function tree(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <BrowserSessionsProvider epicId={EPIC_ID}>
          <BrowsersPanelAdd epicId={EPIC_ID} tabId="view-tab-1" />
          <BrowsersPanelActions epicId={EPIC_ID} tabId="view-tab-1" />
        </BrowserSessionsProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** Takes the canvas host's stream live with `sessions` as its inventory. */
function goLive(sessions: BrowserSessionInfo[]): void {
  act(() => {
    for (const callbacks of harness.callbacks) {
      callbacks.onStatus({
        lifecycle: "live",
        errorMessage: null,
        continuity: null,
        remoteDesktopPlacementPending: false,
        supportsReopenTabHere: false,
      });
      callbacks.onFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        sessions,
      });
    }
  });
}

function update(next: BrowserSessionInfo): void {
  act(() => {
    for (const callbacks of harness.callbacks) {
      callbacks.onFrame({
        kind: "sessionUpdated",
        hasBinaryPayload: false,
        session: next,
      });
    }
  });
}

function searchButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Search browsers" });
}

describe("the Browsers header and picker", () => {
  beforeEach(() => {
    harness.callbacks = [];
    harness.headerDraws = 0;
    harness.pickerDraws = 0;
    harness.catalog = catalog([]);
    harness.hosts = [hostOption(HOST_ID, "online")];
  });
  afterEach(cleanup);

  it.each([
    ["its last activity", session({ lastActivityAt: 5 })],
    [
      "who drives a tab",
      session({
        tabs: [
          tabInfo({
            tabId: "live-tab",
            url: "https://app.test",
            drivenBy: [
              { chatId: "chat-1", agentRunId: "run-1", requestId: "req-1" },
            ],
          }),
        ],
      }),
    ],
  ])("draws neither again when a session changes only %s", (_what, next) => {
    render(tree());
    goLive([session({})]);
    expect(searchButton()).not.toBeNull();
    const header = harness.headerDraws;
    const picker = harness.pickerDraws;

    update(next);

    expect(harness.headerDraws).toBe(header);
    expect(harness.pickerDraws).toBe(picker);
  });

  it("shows Search from the first open tab until the last one closes", () => {
    // The catalogue still lists a tab of this computer, whose live inventory
    // replaces it.
    harness.catalog = catalog([record(HOST_ID)]);
    render(tree());
    goLive([]);
    expect(searchButton()).toBeNull();

    update(session({}));
    expect(searchButton()).not.toBeNull();

    update(session({ tabs: [] }));
    expect(searchButton()).toBeNull();
  });

  it("shows Search for a tab only the catalogue knows, and not for a removed computer's", () => {
    harness.hosts = [
      hostOption(HOST_ID, "online"),
      hostOption("host-gone", "removed"),
      hostOption("host-away", "online"),
    ];
    harness.catalog = catalog([record("host-gone")]);
    const rendered = render(tree());
    goLive([]);
    expect(searchButton()).toBeNull();

    harness.catalog = catalog([record("host-gone"), record("host-away")]);
    rendered.rerender(tree());

    expect(searchButton()).not.toBeNull();
  });
});
