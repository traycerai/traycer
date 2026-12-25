import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { useBrowserViewport } from "../use-browser-viewport";

const app = vi.hoisted(() => ({ windowId: null as string | null }));

vi.mock("@/lib/windows/desktop-window-id", () => ({
  useDesktopWindowId: () => app.windowId,
}));

const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();

const session = sessionInfo({
  hostId: "host-1",
  openedBy: "user",
  runtime: { kind: "headless", revision: 1 },
  tabs: [tabInfo({ url: "http://localhost:3000", status: "ready" })],
});

const sessions: BrowserSessionsState = {
  hostId: "host-1",
  lifecycle: "live",
  inventoryReady: true,
  canMaterializeElectron: true,
  remoteDesktopAcceptance: null,
  remoteDesktopPlacementPending: false,
  reopenTabHere: null,
  openTabOnWindow: () => Promise.reject(new Error("not used")),
  prepareOpenTabOnWindow: () => {
    throw new Error("not used");
  },
  connectionGeneration: 1,
  items: [session],
  viewports: {
    "tab-1": {
      sessionId: session.sessionId,
      tabId: "tab-1",
      intent: { mode: "fit" },
      applied: { width: 402, height: 691, dpr: 3 },
      revision: 1,
      source: "user",
      fitOwnerId: null,
      touch: true,
    },
  },
  errorMessage: null,
  retry: vi.fn(),
  openTab: vi.fn(),
  prepareOpenTab: vi.fn(),
  closeTab: vi.fn(),
  attachTab: vi.fn(),
  moveTab: vi.fn(),
  setViewport: vi.fn(),
  reportViewport,
};

function Tile(props: { readonly native: boolean }) {
  const { areaRef } = useBrowserViewport({
    hostId: "host-1",
    sessionId: session.sessionId,
    tabId: "tab-1",
    instanceId: "instance-1",
    registrationId: null,
    visible: true,
    disabled: false,
    pageZoom: 1,
    native: props.native,
  });
  return <div ref={areaRef} />;
}

const actingSessions: BrowserSessionsState = {
  ...sessions,
  items: [
    {
      ...session,
      tabs: session.tabs.map((tab) => ({ ...tab, agentDriven: true })),
    },
  ],
};

function tile(input: {
  readonly native: boolean;
  readonly focused: boolean;
  readonly sessions: BrowserSessionsState;
}) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <BrowserSessionsContext.Provider value={input.sessions}>
        <PaneSurfaceActivityContext.Provider
          value={{ visible: true, focused: input.focused }}
        >
          <Tile native={input.native} />
        </PaneSurfaceActivityContext.Provider>
      </BrowserSessionsContext.Provider>
    </QueryClientProvider>
  );
}

function claims(): readonly boolean[] {
  return reportViewport.mock.calls.map(([report]) => report.claim);
}

beforeEach(() => {
  app.windowId = "window-1";
  reportViewport.mockClear();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(422);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(666);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// The first press in this file's window ends its unused state for good, so the
// one test that presses comes last.
it("sizes a native tab restored on the desktop to its pane at once", () => {
  render(tile({ native: true, focused: true, sessions }));

  expect(claims()).toContain(true);
});

it("sizes the page to a phone or web client's pane as it opens", () => {
  app.windowId = null;
  render(tile({ native: false, focused: true, sessions }));

  expect(claims()).toContain(true);
});

it("claims nothing for a streamed pane opened during an agent's step in an unused desktop window, nor when the step ends", () => {
  const opened = { native: false, focused: true };
  const view = render(tile({ ...opened, sessions: actingSessions }));
  expect(claims()).not.toContain(true);

  view.rerender(tile({ ...opened, sessions }));

  expect(claims()).not.toContain(true);
});

it("leaves a streamed page's size alone in a restored desktop layout until a person acts", () => {
  const view = render(tile({ native: false, focused: true, sessions }));
  expect(claims()).toEqual([false]);

  act(() => {
    window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(claims()).toEqual([false]);

  view.rerender(tile({ native: false, focused: false, sessions }));
  view.rerender(tile({ native: false, focused: true, sessions }));
  expect(claims()).toContain(true);
});
