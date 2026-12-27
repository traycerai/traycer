import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserSessionReference } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  BrowserSessionInfo,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { HostReachability } from "@/hooks/agent/use-host-reachability";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";

const HOST_ID = "host-1";
const EPIC_ID = "epic-1";

const mocks = vi.hoisted(() => ({
  openTile: vi.fn<(intent: TileOpenIntent) => void>(),
  sessionsState: null as BrowserSessionsState | null,
  reachability: null as HostReachability | null,
  ownerKind: "team" as "team" | "user" | null,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === HOST_ID
      ? { owner: mocks.ownerKind === null ? null : { kind: mocks.ownerKind } }
      : null,
}));

// The row reads its container through the session handle (an Epic here);
// the open action shows only inside an Epic session, so the suite is in one.
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => ({ epicId: EPIC_ID }),
  useOpenEpicHandle: () => ({ epicId: EPIC_ID }),
}));
vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => EPIC_ID,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => mocks.reachability,
}));

vi.mock("@/components/epic-canvas/renderers/use-browser-sessions", () => ({
  useBrowserSessionsForHost: () => mocks.sessionsState,
}));

import { BrowserSessionRow } from "@/components/chat/segments/browser-session-row";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";

function tab(
  overrides: Partial<BrowserTabInfo> & { tabId: string },
): BrowserTabInfo {
  return {
    url: "https://example.com/checkout",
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

function sessionInfo(
  overrides: Partial<BrowserSessionInfo> & {
    sessionId: string;
    tabs: BrowserTabInfo[];
  },
): BrowserSessionInfo {
  return {
    openedBy: "agent",
    scope: { kind: "epic", epicId: EPIC_ID },
    hostId: HOST_ID,
    profile: "primary",
    lastActivityAt: 0,
    runtime: { kind: "headless", revision: 0 },
    ...overrides,
  };
}

function sessionsState(
  overrides: Partial<BrowserSessionsState>,
): BrowserSessionsState {
  return {
    viewports: {},
    setViewport: async () => {},
    reportViewport: () => {},
    hostId: HOST_ID,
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
    connectionGeneration: 1,
    items: [],
    errorMessage: null,
    retry: () => {},
    openTab: () => Promise.reject(new Error("unused in this suite")),
    prepareOpenTab: () => {
      throw new Error("unused in this suite");
    },
    closeTab: async () => {},
    attachTab: async () => {},
    moveTab: async () => {},
    ...overrides,
  };
}

function reachability(overrides: Partial<HostReachability>): HostReachability {
  return {
    status: "reachable",
    hostLabel: "My Machine",
    unavailability: null,
    basis: "directory",
    hostKind: "local",
    ...overrides,
  };
}

function reference(
  overrides: Partial<BrowserSessionReference>,
): BrowserSessionReference {
  return {
    hostId: HOST_ID,
    sessionId: "sess-a",
    tabId: "tab-original",
    profile: "primary",
    ...overrides,
  };
}

function firstOpenIntent(): TileOpenIntent {
  const call = mocks.openTile.mock.calls.at(0);
  if (call === undefined) throw new Error("expected an openTile call");
  return call[0];
}

/**
 * The native `disabled` property, not `toBeDisabled()`: jest-dom's matchers
 * are not wired into this suite,
 * so the matcher would be undefined rather than failing informatively.
 */
function isDisabled(element: HTMLElement): boolean {
  return element instanceof HTMLButtonElement && element.disabled;
}

describe("<BrowserSessionRow />", () => {
  afterEach(() => {
    cleanup();
    mocks.ownerKind = "team";
    vi.clearAllMocks();
  });

  it("uses only the viewer's live title and follows a new reference in place", () => {
    const items = [
      sessionInfo({
        sessionId: "sess-a",
        tabs: [
          tab({ tabId: "tab-original", title: "Trail search" }),
          tab({ tabId: "map", title: "Lake Alder trail map" }),
        ],
      }),
    ];
    mocks.reachability = reachability({});
    mocks.sessionsState = sessionsState({ items, inventoryReady: false });
    const row = (tabId: string) => (
      <BrowserSessionRow
        session={reference({ tabId, title: "Private saved title" })}
        findUnitId="find-1"
      />
    );
    const { rerender } = render(row("tab-original"));
    const button = screen.getByRole("button", { name: "Open browser" });
    expect(isDisabled(button)).toBe(true);
    expect(screen.queryByText(/Private saved title|Trail search/)).toBeNull();
    mocks.sessionsState = sessionsState({ items });
    rerender(row("tab-original"));
    expect(screen.getByText("Browser · Trail search")).toBeTruthy();
    expect(screen.getByText("Primary · My Machine")).toBeTruthy();
    rerender(row("map"));
    expect(screen.getByText("Browser · Lake Alder trail map")).toBeTruthy();
    expect(screen.queryByText(/Trail search/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open browser" }));
    expect(firstOpenIntent().node).toMatchObject({ tabId: "map" });
  });

  it.each(["pointer", "keyboard", "closed"])(
    "never redirects a held press to another tab (%s)",
    (kind) => {
      const original = tab({ tabId: "tab-original", title: "Trail search" });
      const map = tab({ tabId: "map", title: "Lake Alder trail map" });
      const inventory = (tabs: BrowserTabInfo[]) =>
        sessionsState({ items: [sessionInfo({ sessionId: "sess-a", tabs })] });
      mocks.reachability = reachability({});
      mocks.sessionsState = inventory([original, map]);
      const row = (tabId: string) => (
        <BrowserSessionRow session={reference({ tabId })} findUnitId="find-1" />
      );
      const { rerender } = render(row("tab-original"));
      const button = screen.getByRole("button", { name: "Open browser" });
      if (kind === "keyboard") fireEvent.keyDown(button, { key: " " });
      else fireEvent.pointerDown(button, { button: 0, isPrimary: true });
      if (kind === "closed") mocks.sessionsState = inventory([map]);
      rerender(row("map"));
      if (kind === "keyboard") fireEvent.keyUp(button, { key: " " });
      else fireEvent.pointerUp(button);
      fireEvent.click(button, { detail: kind === "keyboard" ? 0 : 1 });
      if (kind === "closed") expect(mocks.openTile).not.toHaveBeenCalled();
      else
        expect(firstOpenIntent().node).toMatchObject({ tabId: "tab-original" });
    },
  );

  it("opens the exact bound host/session/tab ids when the original tab is live", () => {
    mocks.sessionsState = sessionsState({
      items: [
        sessionInfo({
          sessionId: "sess-a",
          tabs: [tab({ tabId: "tab-original", title: "Checkout" })],
        }),
      ],
    });
    mocks.reachability = reachability({});

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    const button = screen.getByRole("button", { name: /open browser/i });
    expect(isDisabled(button)).toBe(false);
    fireEvent.click(button);

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    const intent = firstOpenIntent();
    expect(intent.node).toMatchObject({
      hostId: HOST_ID,
      sessionId: "sess-a",
      tabId: "tab-original",
    });
    expect(intent.target).toEqual({ epicId: EPIC_ID });
    expect(screen.queryByText(/last page closed/i)).toBeNull();
  });

  it("falls back to a surviving tab and marks the last page closed", () => {
    mocks.sessionsState = sessionsState({
      items: [
        sessionInfo({
          sessionId: "sess-a",
          tabs: [tab({ tabId: "tab-survivor", title: "Dashboard" })],
        }),
      ],
    });
    mocks.reachability = reachability({});

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    expect(screen.getByText("Browser · Dashboard")).toBeTruthy();
    expect(screen.getByText(/Last page closed/)).toBeTruthy();
    const button = screen.getByRole("button", { name: /open browser/i });
    expect(isDisabled(button)).toBe(false);
    fireEvent.click(button);

    expect(firstOpenIntent().node).toMatchObject({
      tabId: "tab-survivor",
    });
  });

  it("keeps only the page and computer when the team inventory omits the session", () => {
    mocks.sessionsState = sessionsState({
      items: [
        sessionInfo({ sessionId: "other", tabs: [tab({ tabId: "other" })] }),
      ],
    });
    mocks.reachability = reachability({});

    render(
      <BrowserSessionRow
        session={reference({ title: "Checkout" })}
        findUnitId="find-1"
      />,
    );

    expect(screen.getByText(/Checkout/)).not.toBeNull();
    expect(screen.getByText("My Machine")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("waits for ownership before showing a missing personal session as closed", () => {
    mocks.sessionsState = sessionsState({});
    mocks.reachability = reachability({});
    mocks.ownerKind = null;
    const row = () => (
      <BrowserSessionRow session={reference({})} findUnitId="find-1" />
    );
    const { rerender } = render(row());
    expect(screen.getByText("My Machine")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    mocks.ownerKind = "user";
    rerender(row());
    expect(screen.getByText(/· Closed/)).not.toBeNull();
    expect(
      isDisabled(screen.getByRole("button", { name: /open browser/i })),
    ).toBe(true);
  });

  it("disables the row and shows Closed when every tab of the session is gone", () => {
    mocks.sessionsState = sessionsState({
      items: [sessionInfo({ sessionId: "sess-a", tabs: [] })],
    });
    mocks.reachability = reachability({});

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    expect(screen.getByText(/· Closed/)).not.toBeNull();
    expect(
      isDisabled(screen.getByRole("button", { name: /open browser/i })),
    ).toBe(true);
  });

  it("shows Closing… instead of Closed while a tab is still tearing down", () => {
    mocks.sessionsState = sessionsState({
      items: [
        sessionInfo({
          sessionId: "sess-a",
          tabs: [tab({ tabId: "tab-original", status: "closing" })],
        }),
      ],
    });
    mocks.reachability = reachability({});

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    expect(screen.getByText(/Closing…/)).not.toBeNull();
    expect(
      isDisabled(screen.getByRole("button", { name: /open browser/i })),
    ).toBe(true);
  });

  it("disables the row as Browser unavailable for a stale/offline inventory, never Closed", () => {
    mocks.sessionsState = sessionsState({
      lifecycle: "closed",
      inventoryReady: false,
      items: [],
    });
    mocks.reachability = reachability({});

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    expect(screen.getByText(/Browser unavailable/)).not.toBeNull();
    expect(screen.queryByText(/· Closed/)).toBeNull();
    expect(
      isDisabled(screen.getByRole("button", { name: /open browser/i })),
    ).toBe(true);
  });

  it("keeps the two generic lines while waiting for inventory", () => {
    mocks.sessionsState = sessionsState({
      lifecycle: "connecting",
      inventoryReady: false,
      items: [],
    });
    mocks.reachability = reachability({ status: "reachable" });

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    expect(screen.queryByText(/Loading browser…/)).toBeNull();
    expect(screen.getByText("Browser")).toBeTruthy();
    expect(screen.getByText("Primary · My Machine")).toBeTruthy();
    expect(
      isDisabled(screen.getByRole("button", { name: /open browser/i })),
    ).toBe(true);
  });

  it("reports Browser unavailable ahead of loading when the host itself is unreachable (cold offline)", () => {
    mocks.sessionsState = sessionsState({
      lifecycle: "connecting",
      inventoryReady: false,
      items: [],
    });
    mocks.reachability = reachability({ status: "unreachable" });

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    expect(screen.getByText(/Browser unavailable/)).not.toBeNull();
    expect(screen.queryByText(/Loading browser…/)).toBeNull();
    expect(
      isDisabled(screen.getByRole("button", { name: /open browser/i })),
    ).toBe(true);
  });

  it("does not use a ready inventory while the host is unreachable", () => {
    mocks.sessionsState = sessionsState({
      items: [
        sessionInfo({
          sessionId: "sess-a",
          tabs: [tab({ tabId: "tab-original", title: "Checkout" })],
        }),
      ],
    });
    mocks.reachability = reachability({ status: "unreachable" });

    render(<BrowserSessionRow session={reference({})} findUnitId="find-1" />);

    expect(screen.getByText(/Browser unavailable/)).not.toBeNull();
    expect(
      isDisabled(screen.getByRole("button", { name: /open browser/i })),
    ).toBe(true);
  });
});

describe("dragging Open browser", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  /** The row in a chat tab of the task, under the root's drag sensors. */
  function renderInTab() {
    const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
    render(
      <DragSurface onDrag={onDrag}>
        <EpicViewTabContext value="view-tab">
          <BrowserSessionRow session={reference({})} findUnitId="find-1" />
        </EpicViewTabContext>
      </DragSurface>,
    );
    return {
      onDrag,
      button: screen.getByRole("button", { name: /open browser/i }),
    };
  }

  it("starts a drag on the pressed tab even when a bot retargets before movement", () => {
    mocks.sessionsState = sessionsState({
      items: [
        sessionInfo({
          sessionId: "sess-a",
          tabs: [tab({ tabId: "tab-original" }), tab({ tabId: "next" })],
        }),
      ],
    });
    mocks.reachability = reachability({});
    const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
    const row = (tabId: string) => (
      <DragSurface onDrag={onDrag}>
        <EpicViewTabContext value="view-tab">
          <BrowserSessionRow
            session={reference({ tabId })}
            findUnitId="find-1"
          />
        </EpicViewTabContext>
      </DragSurface>
    );
    const { rerender } = render(row("tab-original"));
    const button = screen.getByRole("button", { name: "Open browser" });
    const press = {
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      clientX: 0,
      clientY: 0,
    };
    fireEvent.pointerDown(button, press);
    fireEvent.mouseDown(button, press);
    rerender(row("next"));
    fireEvent.pointerMove(document, { ...press, clientY: 100 });
    fireEvent.pointerUp(document, { ...press, clientY: 100 });
    expect(onDrag.mock.calls).toMatchObject([
      [{ tile: { tabId: "tab-original" } }],
    ]);
  });

  it.each([
    { tabShown: "the original tab", tabId: "tab-original" },
    {
      tabShown: "the tab a click falls back to once the original closed",
      tabId: "tab-survivor",
    },
  ])("carries $tabShown, as the click opens it", ({ tabId }) => {
    mocks.sessionsState = sessionsState({
      items: [sessionInfo({ sessionId: "sess-a", tabs: [tab({ tabId })] })],
    });
    mocks.reachability = reachability({});
    const { onDrag, button } = renderInTab();

    dragWithMouse(button, document.body);

    const carried = { hostId: HOST_ID, sessionId: "sess-a", tabId };
    expect(onDrag.mock.calls).toMatchObject([
      [
        {
          kind: "browser-tile",
          epicId: EPIC_ID,
          viewTabId: "view-tab",
          tile: carried,
        },
      ],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(firstOpenIntent().node).toMatchObject(carried);
  });

  it.each([
    {
      row: "every tab of the session is gone",
      items: [sessionInfo({ sessionId: "sess-a", tabs: [] })],
      status: "reachable" as const,
    },
    {
      row: "its computer is unreachable",
      items: [
        sessionInfo({
          sessionId: "sess-a",
          tabs: [tab({ tabId: "tab-original" })],
        }),
      ],
      status: "unreachable" as const,
    },
  ])("offers no drag once $row", ({ items, status }) => {
    mocks.sessionsState = sessionsState({ items });
    mocks.reachability = reachability({ status });
    const { onDrag, button } = renderInTab();

    dragWithMouse(button, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(button.classList).not.toContain("cursor-grab");
  });
});
