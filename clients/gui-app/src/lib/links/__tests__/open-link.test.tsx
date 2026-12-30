import "../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  BrowserOpenedTab,
  BrowserSessionInfo,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  epicScope,
  fakePrepareOpenTab,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { LinkTargetContext } from "@/lib/links/link-target-context";
import { setMobileApp } from "@/lib/mobile-app";
import {
  useOpenLink,
  useOpenLinkIn,
  type LinkClickEvent,
} from "@/lib/links/open-link";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isBrowserSessionTileRef } from "@/stores/epics/canvas/types";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";

const EPIC_ID = "epic-links";
const VIEW_TAB_ID = "view-tab-links";
const HOST_ID = "host-links";
const DOCS_URL = "https://example.test/docs";
const LOOPBACK_URL = "http://localhost:8428/";

interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

const toastError = vi.hoisted(() =>
  vi.fn<
    (message: string, options: { action?: ToastAction } | undefined) => void
  >(),
);
const toastWarning = vi.hoisted(() =>
  vi.fn<
    (
      message: string,
      options: { description?: string; action?: ToastAction } | undefined,
    ) => void
  >(),
);
const toastNotice = vi.hoisted(() => vi.fn<(message: string) => void>());

const harness = vi.hoisted<{
  sessions: BrowserSessionsState | null;
  /** The chosen open host's inventory; null when no pin or local host picks one. */
  openSessions: BrowserSessionsState | null;
  bridged: string[];
  intents: TileOpenIntent[];
  /** Tab ids with an Electron control binding (headless tabs have none). */
  boundTabIds: string[];
  navigated: string[];
  /** The directory's rows by host id; the binding answers `findById` from it. */
  entries: Map<string, HostDirectoryEntry>;
  /** This machine's own host; null where there is none (the phone, the web). */
  localHostId: string | null;
}>(() => ({
  sessions: null,
  openSessions: null,
  bridged: [],
  intents: [],
  boundTabIds: [],
  navigated: [],
  entries: new Map(),
  localHostId: null,
}));

vi.mock("sonner", () => ({
  toast: Object.assign(toastNotice, {
    error: toastError,
    warning: toastWarning,
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    directory: {
      findById: (hostId: string) => harness.entries.get(hostId) ?? null,
    },
  }),
}));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => harness.localHostId,
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-context", () => ({
  useMaybeBrowserSessionsSnapshot: () => ({
    get current() {
      return harness.sessions;
    },
  }),
  useMaybeBrowserOpenSessionsSnapshot: () => ({
    current: harness.openSessions,
  }),
}));
vi.mock("@/lib/links/open-external-link", () => ({
  useOpenExternalLink: () => ({
    isPending: false,
    mutateAsync: (url: string) => {
      harness.bridged.push(url);
      return Promise.resolve();
    },
  }),
}));
vi.mock("@/lib/browser-view/sessions/electron-tab-directory", () => ({
  electronTabBinding: (_hostId: string, _sessionId: string, tabId: string) =>
    harness.boundTabIds.includes(tabId)
      ? {
          control: (frame: { kind: string; url: string }) => {
            harness.navigated.push(frame.url);
            return Promise.resolve();
          },
        }
      : null,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      harness.intents.push(intent);
      return openTileWithNavigation(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance: "user",
      });
    },
  }),
}));

function browserTilesInTab(viewTabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) return [];
  return Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
    tile === undefined || tile.type !== "browser-session" ? [] : [tile],
  );
}

function activeSessionsFor(hostId: string): BrowserSessionsState | null {
  if (harness.openSessions?.hostId === hostId) return harness.openSessions;
  if (harness.sessions?.hostId === hostId) return harness.sessions;
  return null;
}

function tab(overrides: Partial<BrowserTabInfo>): BrowserTabInfo {
  return {
    tabId: "tab-1",
    url: DOCS_URL,
    originTier: "external",
    status: "ready",
    title: null,
    viewed: false,
    drivenBy: [],
    boundWindowId: null,
    nativePlacement: null,
    ...overrides,
    agentDriven: overrides.agentDriven ?? false,
  };
}

function session(tabs: readonly BrowserTabInfo[]): BrowserSessionInfo {
  return {
    openedBy: "agent",
    sessionId: "session-1",
    scope: epicScope(EPIC_ID),
    hostId: HOST_ID,
    profile: "primary",
    lastActivityAt: 0,
    runtime: { kind: "headless", revision: 1 },
    tabs: [...tabs],
  };
}

const openTab = vi.fn<BrowserSessionsState["openTab"]>(() =>
  Promise.resolve({
    sessionId: "session-opened",
    tabId: "tab-opened",
    handoffToken: null,
  }),
);

function liveSessions(
  items: readonly BrowserSessionInfo[],
): BrowserSessionsState {
  const prepareForHost = (hostId: string) =>
    fakePrepareOpenTab({
      hostId: () => hostId,
      scope: epicScope(EPIC_ID),
      openTab: (sessionId, url) =>
        (activeSessionsFor(hostId)?.openTab ?? openTab)(sessionId, url),
    });
  return {
    hostId: HOST_ID,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: (tabId, url, desktopWindowId, presentation) =>
      fakePrepareOpenTab({
        hostId: () => harness.sessions?.hostId ?? HOST_ID,
        scope: epicScope(EPIC_ID),
        openTab: async (_sessionId, requestedUrl) => {
          const current = harness.sessions;
          if (current === null) throw new Error("no sessions");
          const outcome = await current.openTabOnWindow(
            null,
            tabId,
            requestedUrl,
            desktopWindowId,
          );
          if (!outcome.ok) throw new Error(outcome.reason);
          return outcome;
        },
      })(url, presentation),
    connectionGeneration: 0,
    viewports: {},
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: () => undefined,
    items,
    errorMessage: null,
    retry: () => undefined,
    openTab,
    prepareOpenTab: (url, presentation) =>
      prepareForHost(harness.sessions?.hostId ?? HOST_ID)(url, presentation),
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.reject(new Error("not used")),
    moveTab: () => Promise.reject(new Error("not used")),
  };
}

const OPEN_HOST_ID = "host-open";
const openTabOnOpenHost = vi.fn<BrowserSessionsState["openTab"]>(() =>
  Promise.resolve({
    sessionId: "session-on-open-host",
    tabId: "tab-on-open-host",
    handoffToken: null,
  }),
);

function openHostSessions(
  tabs: readonly BrowserTabInfo[],
): BrowserSessionsState {
  return {
    ...liveSessions([{ ...session(tabs), hostId: OPEN_HOST_ID }]),
    hostId: OPEN_HOST_ID,
    openTab: openTabOnOpenHost,
    prepareOpenTab: fakePrepareOpenTab({
      hostId: () => OPEN_HOST_ID,
      scope: epicScope(EPIC_ID),
      openTab: (sessionId, url) =>
        (activeSessionsFor(OPEN_HOST_ID)?.openTab ?? openTabOnOpenHost)(
          sessionId,
          url,
        ),
    }),
  };
}

function click(overrides: Partial<LinkClickEvent>): LinkClickEvent {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    button: 0,
    ...overrides,
  };
}

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <LinkTargetContext value={{ epicId: EPIC_ID, viewTabId: VIEW_TAB_ID }}>
      {props.children}
    </LinkTargetContext>
  );
}

function renderOpenLink() {
  return renderHook(() => useOpenLink(), { wrapper }).result;
}

function openViewTab(): void {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Links" },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
    canvasByTabId: {},
  });
}

beforeEach(() => {
  harness.sessions = liveSessions([]);
  harness.openSessions = null;
  harness.bridged = [];
  harness.intents = [];
  harness.boundTabIds = [];
  harness.navigated = [];
  harness.entries = new Map();
  harness.localHostId = null;
  openViewTab();
  useSettingsStore.setState({
    tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
    linkOpen: {
      default: "in-app",
      markdown: "in-app",
      terminal: "in-app",
      github: "in-app",
      image: "in-app",
    },
    browserDevOrigins: [],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setMobileApp(false);
});

describe("useOpenLink in the installed mobile app", () => {
  beforeEach(() => {
    setMobileApp(true);
  });

  // The setting is hidden there, but a value persisted before the build was
  // installed (or synced from a desktop) may still say "in-app".
  it("opens the link in the phone's browser, alt-click included", () => {
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);
    void openLink(DOCS_URL, "markdown", click({ altKey: true }));
    void openLink(DOCS_URL, "service", null);

    expect(harness.bridged).toEqual([DOCS_URL, DOCS_URL, DOCS_URL]);
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.intents).toEqual([]);
  });

  it("offers no in-app destination and lands an explicit in-app request outside", () => {
    const { result } = renderHook(() => useOpenLinkIn(), { wrapper });

    expect(result.current.canOpenInApp).toBe(false);
    result.current.openLinkIn(DOCS_URL, "in-app");

    expect(harness.bridged).toEqual([DOCS_URL]);
    expect(openTab).not.toHaveBeenCalled();
  });

  // The phone's own browser can never reach the chat's computer, so not even
  // an "external" value synced from a desktop sends it there.
  it.each(["in-app", "external"] as const)(
    "opens a loopback link on the chat's computer with the hidden setting at %s",
    async (mode) => {
      useSettingsStore.setState({
        linkOpen: {
          default: "per-kind",
          markdown: mode,
          terminal: "in-app",
          github: "in-app",
          image: "in-app",
        },
      });
      const { current: openLink } = renderOpenLink();

      void openLink(LOOPBACK_URL, "markdown", null);

      await waitFor(() => expect(harness.intents).toHaveLength(1));
      expect(openTab).toHaveBeenCalledWith(null, LOOPBACK_URL);
      expect(harness.intents[0].node).toMatchObject({ hostId: HOST_ID });
      expect(harness.bridged).toEqual([]);
    },
  );
});

describe("useOpenLink", () => {
  it("uses the explicit link setting and the Markdown per-kind value for service links", async () => {
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "service", null);

    expect(harness.bridged).toEqual([DOCS_URL]);
    expect(openTab).not.toHaveBeenCalled();
    harness.bridged = [];
    useSettingsStore.getState().setLinkOpen({ default: "in-app" });
    void openLink(DOCS_URL, "service", null);

    await waitFor(() => expect(openTab).toHaveBeenCalledWith(null, DOCS_URL));
    expect(harness.bridged).toEqual([]);

    useSettingsStore.getState().setLinkOpen({
      default: "per-kind",
      markdown: "external",
    });
    void openLink(DOCS_URL, "service", null);

    expect(harness.bridged).toEqual([DOCS_URL]);
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(harness.intents).toHaveLength(1);
  });

  it("opens a configured in-app link as a browser tile", async () => {
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTab).toHaveBeenCalledWith(null, DOCS_URL);
    const intent = harness.intents[0];
    expect(isBrowserSessionTileRef(intent.node)).toBe(true);
    expect(intent).toMatchObject({
      target: { tabId: VIEW_TAB_ID },
      gesture: "single",
      dedupe: true,
      placement: null,
    });
    expect(harness.bridged).toEqual([]);
  });

  it("opens an in-app link on the accepted remote desktop window and places the tab it returned", async () => {
    const openTabOnWindow = vi.fn<BrowserSessionsState["openTabOnWindow"]>(() =>
      Promise.resolve({
        ok: true,
        placement: "placed",
        sessionId: "session-window",
        tabId: "tab-window",
        handoffToken: null,
      }),
    );
    harness.sessions = {
      ...liveSessions([]),
      remoteDesktopAcceptance: {
        desktopWindowId: "win-1",
        accepted: true,
        refusalReason: null,
      },
      openTabOnWindow,
    };
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);

    expect(harness.intents).toHaveLength(1);
    expect(harness.intents[0].node).toMatchObject({
      type: "browser-session",
      hostId: HOST_ID,
      sessionId: null,
      tabId: null,
    });
    await waitFor(() =>
      expect(browserTilesInTab(VIEW_TAB_ID)).toMatchObject([
        {
          type: "browser-session",
          sessionId: "session-window",
          tabId: "tab-window",
        },
      ]),
    );
    expect(openTabOnWindow).toHaveBeenCalledWith(null, null, DOCS_URL, "win-1");
    expect(openTab).not.toHaveBeenCalled();
  });

  it.each(["auth", "docs", "account", "app"] as const)(
    "opens a %s link outside with untouched defaults",
    (kind) => {
      const { current: openLink } = renderOpenLink();

      void openLink(DOCS_URL, kind, null);

      expect(harness.bridged).toEqual([DOCS_URL]);
      expect(openTab).not.toHaveBeenCalled();
      expect(harness.intents).toEqual([]);
    },
  );

  it("sends a non-http(s) link out whatever the kind", () => {
    const { current: openLink } = renderOpenLink();

    void openLink("mailto:someone@example.test", "markdown", null);

    expect(harness.bridged).toEqual(["mailto:someone@example.test"]);
    expect(openTab).not.toHaveBeenCalled();
  });

  it.each([
    ["Command", click({ metaKey: true })],
    ["Control", click({ ctrlKey: true })],
  ])("%s-click forces external", (_name, event) => {
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", event);

    expect(harness.bridged).toEqual([DOCS_URL]);
    expect(openTab).not.toHaveBeenCalled();
  });

  it("inverts the configured mode on alt-click, both ways", async () => {
    useSettingsStore.setState({
      linkOpen: {
        default: "per-kind",
        markdown: "external",
        terminal: "in-app",
        github: "in-app",
        image: "in-app",
      },
    });
    const { current: openLink } = renderOpenLink();

    // Configured external + alt -> in-app.
    void openLink(DOCS_URL, "markdown", click({ altKey: true }));
    await waitFor(() => expect(openTab).toHaveBeenCalledWith(null, DOCS_URL));
    expect(harness.bridged).toEqual([]);

    // Configured in-app + alt -> external.
    void openLink(
      "https://example.test/terminal",
      "terminal",
      click({ altKey: true }),
    );
    expect(harness.bridged).toEqual(["https://example.test/terminal"]);
    expect(openTab).toHaveBeenCalledTimes(1);
  });

  it("consumes alt at the link layer instead of passing it to placement", async () => {
    useSettingsStore.setState({
      linkOpen: {
        default: "per-kind",
        markdown: "external",
        terminal: "in-app",
        github: "in-app",
        image: "in-app",
      },
    });
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", click({ altKey: true }));

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    // `alt` already inverted external -> in-app (A3); leaking it into the
    // intent would ALSO invert tab<->split in the resolver.
    expect(harness.intents[0].modifiers).toEqual({
      shift: false,
      alt: false,
      middle: false,
    });
  });

  it("opens externally on a surface with no link target at all (A5a)", () => {
    const { result } = renderHook(() => useOpenLink());

    void result.current(DOCS_URL, "markdown", null);

    expect(harness.bridged).toEqual([DOCS_URL]);
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.intents).toEqual([]);
    // Nothing was attempted, so nothing failed: this is not the A5 toast.
    expect(toastError).not.toHaveBeenCalled();
  });

  it("focuses a tab already showing the same page instead of opening one", async () => {
    harness.sessions = liveSessions([
      session([tab({ tabId: "tab-open", url: "https://example.test/docs/" })]),
    ]);
    const { current: openLink } = renderOpenLink();

    // Trailing slash is not a different page (B4).
    void openLink("https://example.test/docs", "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.intents[0].node).toMatchObject({
      type: "browser-session",
      hostId: HOST_ID,
      sessionId: "session-1",
      tabId: "tab-open",
    });
  });

  it("refuses a private GitHub return before same-page reuse and opens an ordinary GitHub query", async () => {
    const callbackUrl =
      "https://traycer.ai/github#github_return=synthetic-value";
    harness.boundTabIds = ["tab-return"];
    harness.sessions = liveSessions([
      session([
        tab({ tabId: "tab-return", url: "https://traycer.ai/github#section" }),
      ]),
    ]);
    const { current: openLink } = renderOpenLink();

    void openLink(callbackUrl, "markdown", null);

    expect(toastNotice).toHaveBeenCalledWith(
      "Return to the app and try again.",
    );
    expect(harness.intents).toEqual([]);
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.bridged).toEqual([]);

    void openLink("https://traycer.ai/github?tab=home", "markdown", null);

    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(harness.intents).toHaveLength(1);
    expect(harness.bridged).toEqual([]);
  });

  it("moves a bound tab to the clicked fragment instead of opening one", async () => {
    harness.sessions = liveSessions([
      session([tab({ tabId: "tab-open", url: "https://example.test/docs/" })]),
    ]);
    harness.boundTabIds = ["tab-open"];
    const { current: openLink } = renderOpenLink();

    void openLink("https://example.test/docs#section", "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.navigated).toEqual(["https://example.test/docs#section"]);
  });

  it("opens a fresh tab when a tab it cannot move is on another fragment", async () => {
    // Headless: no Electron binding, so reusing it would leave the user on the
    // anchor they came from.
    harness.sessions = liveSessions([
      session([
        tab({ tabId: "tab-open", url: "https://example.test/docs#intro" }),
      ]),
    ]);
    const { current: openLink } = renderOpenLink();

    void openLink("https://example.test/docs#section", "markdown", null);

    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        null,
        "https://example.test/docs#section",
      ),
    );
    expect(harness.navigated).toEqual([]);
  });

  function startPendingOpen(placement: string, url: string) {
    if (placement === "pip") {
      useSettingsStore.setState({
        tilePlacement: {
          ...DEFAULT_TILE_PLACEMENT_SETTINGS,
          default: "per-category",
          browser: "pip",
        },
      });
    }
    const pending = Promise.withResolvers<BrowserOpenedTab>();
    openTab.mockReturnValueOnce(pending.promise);
    const { current: openLink } = renderOpenLink();
    const visit = (target: string) => {
      void openLink(target, "markdown", null);
    };
    visit(url);
    const resolve = () =>
      pending.resolve({
        sessionId: "session-1",
        tabId: "tab-joined",
        handoffToken: null,
      });
    return { visit, resolve };
  }

  it.each(["tile", "pip"])(
    "navigates one pending %s tab to the last clicked section without downgrading HTTPS",
    async (placement) => {
      const { visit, resolve } = startPendingOpen(placement, DOCS_URL + "#a");
      visit(DOCS_URL + "#b");
      visit("http://example.test/docs#c");
      visit("http://example.test/docs#c");
      expect(openTab).toHaveBeenCalledTimes(1);
      harness.boundTabIds = ["tab-joined"];
      resolve();
      await waitFor(() => expect(harness.navigated).toEqual([DOCS_URL + "#c"]));
      if (placement === "tile") {
        expect(browserTilesInTab(VIEW_TAB_ID)).toMatchObject([
          { tabId: "tab-joined" },
        ]);
      } else {
        expect(harness.intents.at(-1)?.node).toMatchObject({
          tabId: "tab-joined",
        });
      }
    },
  );

  it.each(["tile", "pip"])(
    "rejoins the pending %s open after revisiting a live unbound tab",
    async (placement) => {
      harness.sessions = liveSessions([
        session([tab({ tabId: "tab-open", url: DOCS_URL + "#a" })]),
      ]);
      const { visit, resolve } = startPendingOpen(placement, DOCS_URL + "#b");
      visit(DOCS_URL + "#a");
      expect(harness.intents.at(-1)?.node).toMatchObject({ tabId: "tab-open" });
      visit(DOCS_URL + "#b");
      resolve();
      if (placement === "pip") {
        await waitFor(() => expect(harness.intents).toHaveLength(3));
      }
      expect(openTab.mock.calls).toEqual([[null, DOCS_URL + "#b"]]);
    },
  );

  it("keeps an HTTPS upgrade through a later insecure join", async () => {
    const { visit, resolve } = startPendingOpen(
      "tile",
      "http://example.test/docs#a",
    );
    visit(DOCS_URL + "#b");
    visit("http://example.test/docs#c");
    harness.boundTabIds = ["tab-joined"];
    resolve();
    await waitFor(() => expect(harness.navigated).toEqual([DOCS_URL + "#c"]));
    expect(openTab).toHaveBeenCalledTimes(1);
  });

  it("keeps a live PiP click ahead of an earlier pending section", async () => {
    const { visit, resolve } = startPendingOpen("pip", DOCS_URL + "#a");
    visit(DOCS_URL + "#b");
    harness.boundTabIds = ["tab-joined"];
    harness.sessions = liveSessions([
      session([tab({ tabId: "tab-joined", url: DOCS_URL + "#a" })]),
    ]);
    visit("http://example.test/docs#c");
    expect(harness.navigated).toEqual([DOCS_URL + "#c"]);
    resolve();
    await waitFor(() => expect(harness.intents).toHaveLength(3));
    expect(harness.navigated).toEqual([DOCS_URL + "#c"]);
    expect(openTab).toHaveBeenCalledTimes(1);
  });

  it("leaves an already navigated PiP tab on its new page", async () => {
    const { visit, resolve } = startPendingOpen("pip", DOCS_URL + "#a");
    visit(DOCS_URL + "#b");
    harness.boundTabIds = ["tab-joined"];
    harness.sessions = liveSessions([
      session([
        tab({ tabId: "tab-joined", url: "https://example.test/other" }),
      ]),
    ]);
    resolve();
    await waitFor(() => expect(harness.intents).toHaveLength(2));
    expect(harness.navigated).toEqual([]);
  });

  it("keeps one pending headless tab when the joined section has no navigation binding", async () => {
    const { visit, resolve } = startPendingOpen("tile", DOCS_URL + "#a");
    visit(DOCS_URL + "#b");
    resolve();
    await waitFor(() =>
      expect(browserTilesInTab(VIEW_TAB_ID)).toMatchObject([
        { tabId: "tab-joined" },
      ]),
    );
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(harness.navigated).toEqual([]);
  });

  it("joins an openTab already in flight for the same page", async () => {
    const pending: {
      settle: (tab: BrowserOpenedTab) => void;
    } = { settle: () => undefined };
    openTab.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pending.settle = resolve;
        }),
    );
    const { current: openLink } = renderOpenLink();

    // Both clicks land before the first `openTab` settles, so neither can see
    // the other's tab in the snapshot. The first commits a pending tile
    // synchronously; the second focuses that pending tile instead of opening a
    // second host tab or a second canvas tile.
    void openLink(DOCS_URL, "markdown", null);
    const pendingTiles = browserTilesInTab(VIEW_TAB_ID);
    expect(pendingTiles).toMatchObject([
      { hostId: HOST_ID, sessionId: null, tabId: null },
    ]);
    const pendingInstanceId = pendingTiles[0]?.instanceId;

    void openLink(DOCS_URL, "markdown", null);

    expect(openTab).toHaveBeenCalledTimes(1);
    expect(browserTilesInTab(VIEW_TAB_ID)).toHaveLength(1);
    expect(harness.intents).toHaveLength(2);
    expect(harness.intents[1]?.node.id).toBe(harness.intents[0]?.node.id);
    pending.settle({
      sessionId: "session-1",
      tabId: "tab-joined",
      handoffToken: null,
    });

    await waitFor(() =>
      expect(browserTilesInTab(VIEW_TAB_ID)).toMatchObject([
        {
          instanceId: pendingInstanceId,
          sessionId: "session-1",
          tabId: "tab-joined",
        },
      ]),
    );
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(harness.intents).toHaveLength(2);
  });

  it("middle-click skips the match and opens a fresh background tab", async () => {
    harness.sessions = liveSessions([session([tab({ tabId: "tab-open" })])]);
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", click({ button: 1 }));

    await waitFor(() => expect(openTab).toHaveBeenCalledWith(null, DOCS_URL));
    expect(harness.intents[0].modifiers).toEqual({
      shift: false,
      alt: false,
      middle: true,
    });
  });

  it("records dev-server origins from terminal links only", () => {
    const { current: openLink } = renderOpenLink();

    void openLink("http://localhost:5173/ready", "terminal", null);
    void openLink("http://localhost:5173/again", "terminal", null);
    void openLink("http://localhost:5174/docs", "markdown", null);

    expect(useSettingsStore.getState().browserDevOrigins).toEqual([
      "http://localhost:5173",
    ]);
  });

  it("falls back to the epic when the view tab is already closed or closes mid-open in PiP (R8)", async () => {
    useSettingsStore.setState((state) => ({
      tilePlacement: {
        ...state.tilePlacement,
        default: "per-category",
        browser: "pip",
      },
    }));
    const settles: Array<(tab: BrowserOpenedTab) => void> = [];
    openTab.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settles.push(resolve);
        }),
    );
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);
    await waitFor(() => expect(settles).toHaveLength(1));
    // The header tab goes away while the host is still opening the PiP tab.
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
    });
    settles[0]({
      sessionId: "session-opened",
      tabId: "tab-opened",
      handoffToken: null,
    });

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(harness.intents[0].target).toEqual({ epicId: EPIC_ID });
  });

  it("removes the pending tile and offers the OS browser on a refusal instead of taking it", async () => {
    const rejectHolder: { reject: (error: Error) => void } = {
      reject: () => undefined,
    };
    openTab.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectHolder.reject = reject;
        }),
    );
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);
    expect(browserTilesInTab(VIEW_TAB_ID)).toMatchObject([
      { hostId: HOST_ID, sessionId: null, tabId: null },
    ]);
    rejectHolder.reject(new Error("no runtime"));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(browserTilesInTab(VIEW_TAB_ID)).toEqual([]);
    expect(harness.bridged).toEqual([]);
    const [message, options] = toastError.mock.calls[0];
    expect(message).toBe("no runtime");
    expect(options?.action?.label).toBe("Open in browser");
    // The user's own click is the only thing that may send the link outside.
    options?.action?.onClick();
    expect(harness.bridged).toEqual([DOCS_URL]);
  });

  it("offers the OS browser when no browser session is live", () => {
    harness.sessions = null;
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);

    expect(toastError).toHaveBeenCalled();
    expect(harness.bridged).toEqual([]);
    expect(harness.intents).toEqual([]);
  });
});

describe("a link clicked while browser sessions are not live", () => {
  it.each(["connecting", "failed"] as const)(
    "asks for a computer, keeping the Open in browser action, when Traycer cloud's sessions are %s",
    (lifecycle) => {
      harness.sessions = {
        ...liveSessions([]),
        hostId: POOL_HOST_ID,
        lifecycle,
      };
      const { current: openLink } = renderOpenLink();

      void openLink(DOCS_URL, "markdown", null);

      const [message, options] = toastError.mock.calls[0];
      expect(message).toBe(
        "Connect a computer to open links in Traycer's browser.",
      );
      expect(options?.action?.label).toBe("Open in browser");
      options?.action?.onClick();
      expect(harness.bridged).toEqual([DOCS_URL]);
    },
  );

  it("still says the browsers are not connected on a computer's own sessions", () => {
    harness.sessions = { ...liveSessions([]), lifecycle: "failed" };
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);

    expect(toastError.mock.calls[0][0]).toBe(
      "Browsers aren't connected on this host yet.",
    );
  });
});

function hostItem(kind: "personal" | "sandbox"): HostListItem {
  return {
    hostId: HOST_ID,
    displayName: HOST_ID,
    platform: "linux",
    kind,
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    ...(kind === "sandbox"
      ? {
          sandboxState: "awake" as const,
          sandboxFrozen: false,
          profile: "agent" as const,
        }
      : {}),
  };
}

function remoteEntry(kind: "personal" | "sandbox"): HostDirectoryEntry {
  return hostListItemToDirectoryEntry(
    hostItem(kind),
    "wss://relay.example.test",
  );
}

describe("useOpenLink on a remote host", () => {
  const CREDENTIALED = "https://alice:token@example.test/docs";

  it("navigates a sandbox tab already showing that page on another fragment", () => {
    harness.entries.set(HOST_ID, remoteEntry("sandbox"));
    harness.sessions = liveSessions([
      session([
        tab({
          tabId: "tab-open",
          url: "https://alice:token@example.test/docs/",
        }),
      ]),
    ]);
    harness.boundTabIds = ["tab-open"];
    const { current: openLink } = renderOpenLink();

    void openLink(
      "https://alice:token@example.test/docs#section",
      "markdown",
      null,
    );

    expect(harness.navigated).toHaveLength(1);
    expect(harness.intents).toHaveLength(1);
    expect(openTab).not.toHaveBeenCalled();
  });

  it("opens a URL carrying a sign-in on a sandbox host", async () => {
    harness.entries.set(HOST_ID, remoteEntry("sandbox"));
    const { current: openLink } = renderOpenLink();

    void openLink(CREDENTIALED, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTab).toHaveBeenCalledWith(null, CREDENTIALED);
  });

  it("passes the same credentialed URL through on a personal host", async () => {
    harness.entries.set(HOST_ID, remoteEntry("personal"));
    const { current: openLink } = renderOpenLink();

    void openLink(CREDENTIALED, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTab).toHaveBeenCalledWith(null, CREDENTIALED);
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("passes it through when the directory has no row for the host", async () => {
    const { current: openLink } = renderOpenLink();

    void openLink(CREDENTIALED, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(toastWarning).not.toHaveBeenCalled();
  });
});

describe("useOpenLink on the open host", () => {
  const SAME_PAGE = tab({ tabId: "tab-same", url: DOCS_URL });

  it("opens the tile on the open host, through that host's openTab", async () => {
    harness.openSessions = openHostSessions([]);
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTabOnOpenHost).toHaveBeenCalledWith(null, DOCS_URL);
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.intents[0].node).toMatchObject({
      type: "browser-session",
      hostId: OPEN_HOST_ID,
    });
  });

  it("does not focus a tab showing the page on the tile's own host", async () => {
    harness.sessions = liveSessions([session([SAME_PAGE])]);
    harness.openSessions = openHostSessions([]);
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTabOnOpenHost).toHaveBeenCalledWith(null, DOCS_URL);
    expect(harness.intents[0].node).toMatchObject({ hostId: OPEN_HOST_ID });
  });

  it("focuses a tab showing the page on the open host", async () => {
    harness.openSessions = openHostSessions([SAME_PAGE]);
    const { current: openLink } = renderOpenLink();

    void openLink(DOCS_URL, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTabOnOpenHost).not.toHaveBeenCalled();
    expect(harness.intents[0].node).toMatchObject({
      hostId: OPEN_HOST_ID,
      tabId: "tab-same",
    });
  });

  it("opens the sign-in URL on the sandbox selected for the browser", async () => {
    harness.entries.set(HOST_ID, remoteEntry("personal"));
    harness.entries.set(
      OPEN_HOST_ID,
      hostListItemToDirectoryEntry(
        { ...hostItem("sandbox"), hostId: OPEN_HOST_ID },
        "wss://relay.example.test",
      ),
    );
    harness.openSessions = openHostSessions([]);
    const { current: openLink } = renderOpenLink();

    void openLink("https://alice:token@example.test/docs", "markdown", null);

    expect(openTabOnOpenHost).toHaveBeenCalledWith(
      null,
      "https://alice:token@example.test/docs",
    );
    expect(openTab).not.toHaveBeenCalled();
    await waitFor(() => expect(harness.intents).toHaveLength(1));
  });
});

describe("useOpenLink on a loopback address", () => {
  // `harness.sessions` is the computer the chat runs on, the tile's host;
  // `harness.openSessions` is where every other link opens: this machine's
  // own host, or the Browsers panel's pin.
  beforeEach(() => {
    harness.openSessions = openHostSessions([]);
    harness.localHostId = OPEN_HOST_ID;
  });

  /** The chat runs on this machine, with no pin elsewhere. */
  function chatOnThisComputer(): void {
    harness.localHostId = HOST_ID;
    harness.openSessions = harness.sessions;
  }

  it.each([
    LOOPBACK_URL,
    "http://127.0.0.1:8428/preview?q=1",
    "http://[::1]:8428/",
    "https://app.localhost/",
    "http://0.0.0.0:8000/",
    "http://[::]:8000/",
  ])(
    "opens %s on the chat's computer, not where other links open",
    async (url) => {
      const { current: openLink } = renderOpenLink();

      void openLink(url, "markdown", null);

      await waitFor(() => expect(harness.intents).toHaveLength(1));
      expect(openTab).toHaveBeenCalledWith(null, url);
      expect(openTabOnOpenHost).not.toHaveBeenCalled();
      expect(harness.intents[0].node).toMatchObject({
        type: "browser-session",
        hostId: HOST_ID,
      });
    },
  );

  it("opens a real tab when the chat's computer draws its tabs on this desktop", async () => {
    const openTabOnWindow = vi.fn<BrowserSessionsState["openTabOnWindow"]>(() =>
      Promise.resolve({
        ok: true,
        placement: "placed",
        sessionId: "session-native",
        tabId: "tab-native",
        handoffToken: null,
      }),
    );
    harness.sessions = {
      ...liveSessions([]),
      remoteDesktopAcceptance: {
        desktopWindowId: "window-1",
        accepted: true,
        refusalReason: null,
      },
      openTabOnWindow,
    };
    const { current: openLink } = renderOpenLink();

    void openLink(LOOPBACK_URL, "markdown", null);

    expect(harness.intents).toHaveLength(1);
    expect(harness.intents[0].node).toMatchObject({
      hostId: HOST_ID,
      sessionId: null,
      tabId: null,
    });
    await waitFor(() =>
      expect(browserTilesInTab(VIEW_TAB_ID)).toMatchObject([
        {
          hostId: HOST_ID,
          sessionId: "session-native",
          tabId: "tab-native",
        },
      ]),
    );
    expect(openTabOnWindow).toHaveBeenCalledWith(
      null,
      null,
      LOOPBACK_URL,
      "window-1",
    );
    expect(openTab).not.toHaveBeenCalled();
  });

  it("opens a loopback link from a chat on this computer in this computer's browser", async () => {
    chatOnThisComputer();
    const { current: openLink } = renderOpenLink();

    void openLink(LOOPBACK_URL, "markdown", null);

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab).toHaveBeenCalledWith(null, LOOPBACK_URL);
    expect(harness.intents[0].node).toMatchObject({ hostId: HOST_ID });
    expect(harness.bridged).toEqual([]);
  });

  it.each(["http://localhost.example.test:8428/", "http://192.168.1.20:8428/"])(
    "opens %s, which only looks like a dev server, where other links open",
    async (url) => {
      const { current: openLink } = renderOpenLink();

      void openLink(url, "markdown", null);

      await waitFor(() => expect(harness.intents).toHaveLength(1));
      expect(openTabOnOpenHost).toHaveBeenCalledWith(null, url);
      expect(openTab).not.toHaveBeenCalled();
      expect(harness.intents[0].node).toMatchObject({ hostId: OPEN_HOST_ID });
    },
  );

  // This machine's browser would load its own port, so no gesture or setting
  // sends a loopback link from another computer there.
  it.each([
    ["Command-click", click({ metaKey: true }), "in-app"],
    ["Control-click", click({ ctrlKey: true }), "in-app"],
    ["Alt-click", click({ altKey: true }), "in-app"],
    ["the external setting", null, "external"],
  ] as const)(
    "opens a loopback link from another computer there on %s",
    async (_name, event, mode) => {
      useSettingsStore.setState({
        linkOpen: {
          default: "per-kind",
          markdown: mode,
          terminal: "in-app",
          github: "in-app",
          image: "in-app",
        },
      });
      const { current: openLink } = renderOpenLink();

      void openLink(LOOPBACK_URL, "markdown", event);

      await waitFor(() => expect(harness.intents).toHaveLength(1));
      expect(openTab).toHaveBeenCalledWith(null, LOOPBACK_URL);
      expect(harness.intents[0].node).toMatchObject({ hostId: HOST_ID });
      expect(harness.bridged).toEqual([]);
    },
  );

  it("opens a loopback link from another computer there when asked for the OS browser", async () => {
    const { result } = renderHook(() => useOpenLinkIn(), { wrapper });

    expect(result.current.opensOnlyInApp(LOOPBACK_URL)).toBe(true);
    result.current.openLinkIn(LOOPBACK_URL, "external");

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(harness.intents[0].node).toMatchObject({ hostId: HOST_ID });
    expect(harness.bridged).toEqual([]);
  });

  it("keeps Command-click on a loopback link from a chat on this computer in the OS browser", () => {
    chatOnThisComputer();
    const { current: openLink } = renderOpenLink();

    void openLink(LOOPBACK_URL, "markdown", click({ metaKey: true }));

    expect(harness.bridged).toEqual([LOOPBACK_URL]);
    expect(openTab).not.toHaveBeenCalled();
  });

  it("offers nothing outside when the chat's computer has no browser stream", () => {
    harness.sessions = { ...liveSessions([]), lifecycle: "connecting" };
    const { current: openLink } = renderOpenLink();

    void openLink(LOOPBACK_URL, "markdown", null);

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0][1]).toBeUndefined();
    expect(harness.bridged).toEqual([]);
  });

  it("still offers this machine's browser when the chat runs here and has no stream", () => {
    harness.sessions = { ...liveSessions([]), lifecycle: "connecting" };
    chatOnThisComputer();
    const { current: openLink } = renderOpenLink();

    void openLink(LOOPBACK_URL, "markdown", null);

    const options = toastError.mock.calls[0][1];
    expect(options?.action?.label).toBe("Open in browser");
    options?.action?.onClick();
    expect(harness.bridged).toEqual([LOOPBACK_URL]);
  });
});

describe("useOpenLinkIn", () => {
  const EXTERNAL_ONLY_SETTINGS = {
    default: "external",
    markdown: "external",
    terminal: "external",
    github: "external",
    image: "external",
  } as const;

  it("opens in the OS browser on request, whatever the link-open setting says", () => {
    const { result } = renderHook(() => useOpenLinkIn(), { wrapper });

    result.current.openLinkIn(DOCS_URL, "external");

    expect(harness.bridged).toEqual([DOCS_URL]);
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.intents).toEqual([]);
  });

  it("opens in-app on request even when the link-open setting says external", async () => {
    useSettingsStore.setState({ linkOpen: EXTERNAL_ONLY_SETTINGS });
    const { result } = renderHook(() => useOpenLinkIn(), { wrapper });

    result.current.openLinkIn(DOCS_URL, "in-app");

    await waitFor(() => expect(harness.intents).toHaveLength(1));
    expect(openTab).toHaveBeenCalledWith(null, DOCS_URL);
    expect(harness.intents[0]).toMatchObject({
      target: { tabId: VIEW_TAB_ID },
      modifiers: { shift: false, alt: false, middle: false },
    });
    expect(harness.bridged).toEqual([]);
  });

  it("falls back to the OS browser for an in-app request with no link target", () => {
    const { result } = renderHook(() => useOpenLinkIn());

    result.current.openLinkIn(DOCS_URL, "in-app");

    expect(harness.bridged).toEqual([DOCS_URL]);
    expect(openTab).not.toHaveBeenCalled();
    expect(harness.intents).toEqual([]);
  });

  it("sends a non-http(s) URL to the OS even when asked to open it in-app", () => {
    const { result } = renderHook(() => useOpenLinkIn(), { wrapper });

    result.current.openLinkIn("mailto:someone@example.test", "in-app");

    expect(harness.bridged).toEqual(["mailto:someone@example.test"]);
    expect(openTab).not.toHaveBeenCalled();
  });

  it("reports an in-app destination only where a link target is provided", () => {
    const withTarget = renderHook(() => useOpenLinkIn(), { wrapper });
    const withoutTarget = renderHook(() => useOpenLinkIn());

    expect(withTarget.result.current.canOpenInApp).toBe(true);
    expect(withoutTarget.result.current.canOpenInApp).toBe(false);
  });
});
