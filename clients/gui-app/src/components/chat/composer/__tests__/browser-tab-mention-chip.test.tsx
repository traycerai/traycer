import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { ComposerMentionDecorator } from "@/components/chat/composer/nodes/composer-mention-decorator";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { iconForSuggestion } from "@/lib/composer/mentions/mention-entry-display";
import type { BrowserTabMentionAttachment } from "@/lib/composer/types";
import {
  sessionInfo as buildSessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const TILE_HOST_ID = "host-remote";
const CANVAS_HOST_ID = "host-canvas";

/**
 * Two coordinators, one per host, exactly as an epic with a remote-host chat
 * tile now holds (`renderTile`'s `BrowserSessionsHostBoundary` plus the
 * canvas's ambient provider).
 */
const registryHarness = vi.hoisted(() => ({
  sessions: [] as BrowserSessionInfo[],
}));

vi.mock(
  "@/lib/browser-view/sessions/browser-sessions-coordinator",
  async () => {
    // Dynamic import: the factory is hoisted above the static imports, so
    // the fixture binding is not initialized yet when this runs.
    const { browserSessionsCoordinatorMockFactory } =
      await import("./browser-sessions-coordinator-mock-fixture");
    return browserSessionsCoordinatorMockFactory(
      () => registryHarness.sessions,
    );
  },
);

function sessionInfo(seed: {
  readonly sessionId: string;
  readonly hostId: string;
  readonly tabId: string;
  readonly title: string;
  readonly url: string;
}): BrowserSessionInfo {
  return buildSessionInfo({
    sessionId: seed.sessionId,
    hostId: seed.hostId,
    profile: "isolated",
    lastActivityAt: 0,
    tabs: [
      tabInfo({
        tabId: seed.tabId,
        url: seed.url,
        title: seed.title,
      }),
    ],
  });
}

function mention(seed: {
  readonly sessionId: string;
  readonly tabId: string;
}): BrowserTabMentionAttachment {
  return {
    kind: "mention",
    contextType: "browser-tab",
    path: seed.tabId,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: "captured label",
    description: "",
    tabId: seed.tabId,
    sessionId: seed.sessionId,
    url: "https://captured.test/",
  };
}

/**
 * The AMBIENT context a remote-host chat tile sees: the TILE host's stream
 * only. It is the negative control - it knows `session-tile` and has never
 * heard of `session-canvas`, so a chip that resolved the canvas tab from its
 * surroundings could not render below it.
 */
function tileHostSessionsState(): BrowserSessionsState {
  return {
    hostId: TILE_HOST_ID,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 0,
    viewports: {},
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: () => undefined,
    items: [
      sessionInfo({
        sessionId: "session-tile",
        hostId: TILE_HOST_ID,
        tabId: "tab-tile",
        title: "Tile host page",
        url: "https://tile.test/",
      }),
    ],
    errorMessage: null,
    retry: vi.fn(),
    openTab: vi.fn(() => Promise.reject(new Error("not used"))),
    prepareOpenTab: vi.fn(() => {
      throw new Error("not used");
    }),
    closeTab: vi.fn(() => Promise.resolve()),
    attachTab: vi.fn(() => Promise.reject(new Error("not used"))),
    moveTab: vi.fn(() => Promise.reject(new Error("not used"))),
  };
}

describe("browser-tab mention chip inside a remote-host chat tile", () => {
  beforeEach(() => {
    registryHarness.sessions = [
      sessionInfo({
        sessionId: "session-tile",
        hostId: TILE_HOST_ID,
        tabId: "tab-tile",
        title: "Tile host page",
        url: "https://tile.test/",
      }),
      sessionInfo({
        sessionId: "session-canvas",
        hostId: CANVAS_HOST_ID,
        tabId: "tab-canvas",
        title: "Canvas host page",
        url: "https://canvas.test/",
      }),
    ];
  });

  afterEach(cleanup);

  it("resolves tabs on the tile's host and on another host alike", () => {
    render(
      <BrowserSessionsContext.Provider value={tileHostSessionsState()}>
        <ComposerMentionDecorator
          density="regular"
          clipboardTwin={null}
          openable={false}
          mention={mention({ sessionId: "session-tile", tabId: "tab-tile" })}
        />
        <ComposerMentionDecorator
          density="regular"
          clipboardTwin={null}
          openable={false}
          mention={mention({
            sessionId: "session-canvas",
            tabId: "tab-canvas",
          })}
        />
      </BrowserSessionsContext.Provider>,
    );

    expect(screen.getByText("Tile host page")).toBeTruthy();
    // The one the ambient (tile-host) context above cannot answer: it resolves
    // only because the chip reads every coordinator, not its surroundings.
    // Mutation: pointing the chip at `useBrowserSessionsContext()` instead of
    // `browserSessionAcrossCoordinators` - without this provider that swap
    // would still pass, since an empty context answers nothing either way.
    expect(screen.getByText("Canvas host page")).toBeTruthy();
    expect(screen.queryByText("captured label")).toBeNull();
    // Neither live tab's site may be asked for an icon by the viewer.
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelectorAll(".lucide-earth")).toHaveLength(2);
  });

  it("draws a local icon for another host's tab in the mention list", () => {
    render(
      iconForSuggestion({
        kind: "browser-tab",
        id: "browser-tab:session-canvas:tab-canvas",
        tabId: "tab-canvas",
        sessionId: "session-canvas",
        label: "Canvas host page",
        url: "https://canvas.test/",
        hostId: CANVAS_HOST_ID,
        hostLabel: null,
        coordinatorKey: CANVAS_HOST_ID,
        contextOnly: true,
        coLocated: false,
        lastActivityAt: 0,
        dormant: false,
      }),
    );

    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector(".lucide-earth")).not.toBeNull();
  });

  it("falls back to the captured label when no coordinator knows the tab", () => {
    registryHarness.sessions = [];

    render(
      <ComposerMentionDecorator
        density="regular"
        clipboardTwin={null}
        openable={false}
        mention={mention({ sessionId: "session-canvas", tabId: "tab-canvas" })}
      />,
    );

    expect(screen.getByText("captured label")).toBeTruthy();
  });
});
