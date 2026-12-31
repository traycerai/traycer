import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { AgentBrowserPip } from "@/components/epic-canvas/pip/agent-browser-pip";
import {
  completePipConversion,
  convertBrowserTabToPip,
  getPipSnapshot,
  pipStore,
} from "@/lib/browser-view/pip/pip-store";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const openTile = vi.hoisted(() => vi.fn());

vi.mock("@/providers/use-open-epic-handle", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/providers/use-open-epic-handle")
  >()),
  useMaybeOpenEpicHandle: () => ({}),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicChatRecords: () => [],
}));

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-canvas",
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-context",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/renderers/browser-sessions-context")
    >()),
    useBrowserSessionsContext: () => ({ items: [] }),
  }),
);

vi.mock("@/lib/browser-view/pip/use-pip-epic-sessions", () => ({
  useRemotePipSessions: () => [
    sessionInfo({
      sessionId: "session-remote",
      hostId: "host-remote",
      tabs: [
        tabInfo({
          tabId: "tab-remote",
          url: "https://remote.test/page",
          title: "Remote page",
        }),
      ],
    }),
  ],
}));

vi.mock("@/lib/browser-view/pip/pip-frame-capture", () => ({
  usePipOwnedFrame: () => null,
}));

vi.mock("@/lib/browser-view/pip/pip-video-plane", () => ({
  usePipSharedVideoStream: () => null,
}));

// The streamed page picture is not under test; only the window's own chrome is.
vi.mock("@/components/epic-canvas/pip/pip-preview-surface", () => ({
  PipPreviewSurface: () => null,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile }),
}));

describe("<AgentBrowserPip /> for a tab on another host", () => {
  afterEach(() => {
    cleanup();
    pipStore.setState({ snapshotByEpicId: {} });
    useEpicCanvasStore.setState({ pipGeometryByEpicId: {} });
    openTile.mockReset();
  });

  function floatRemoteTab(): void {
    convertBrowserTabToPip({
      epicId: "epic-1",
      hostId: "host-remote",
      sessionId: "session-remote",
      tabId: "tab-remote",
      origin: "manual",
      onReady: () => undefined,
      onError: () => undefined,
    });
    const pending = getPipSnapshot("epic-1").pendingTarget;
    if (pending === null) throw new Error("expected a pending PiP target");
    completePipConversion("epic-1", pending.selectionId);
  }

  it("goes with its task and comes back with it", () => {
    floatRemoteTab();
    const pip = <AgentBrowserPip epicId="epic-1" viewTabId="view-tab-1" />;
    const pane = (shown: boolean): ReactNode => (
      <PaneVisibilityContext value={shown}>{pip}</PaneVisibilityContext>
    );
    const { rerender } = render(pane(true));
    expect(screen.queryByTestId("agent-browser-pip")).not.toBeNull();

    rerender(pane(false));
    expect(screen.queryByTestId("agent-browser-pip")).toBeNull();

    rerender(pane(true));
    expect(screen.queryByTestId("agent-browser-pip")).not.toBeNull();
  });

  it("draws a local icon, requests no site image, and still restores the tab", () => {
    floatRemoteTab();

    render(<AgentBrowserPip epicId="epic-1" viewTabId="view-tab-1" />);

    const pip = screen.getByTestId("agent-browser-pip");
    expect(screen.getByText("Remote page")).toBeTruthy();
    expect(pip.querySelector("img")).toBeNull();
    expect(pip.querySelector(".lucide-earth")).not.toBeNull();

    fireEvent.click(screen.getByTestId("agent-browser-pip-open"));

    const restoredNode: unknown = expect.objectContaining({
      type: "browser-session",
      hostId: "host-remote",
      sessionId: "session-remote",
      tabId: "tab-remote",
    });
    expect(openTile).toHaveBeenCalledWith(
      expect.objectContaining({ node: restoredNode }),
      "user",
    );
  });

  it.each(["header", "resize"])(
    "restores on the first preview press after dragging the %s handle",
    (handle) => {
      floatRemoteTab();
      render(<AgentBrowserPip epicId="epic-1" viewTabId="view-tab-1" />);

      const header = screen.getByRole("toolbar", {
        name: "Browser picture in picture",
      });
      const target =
        handle === "header"
          ? header
          : screen.getByRole("button", { name: "Resize picture in picture" });
      fireEvent.pointerDown(target, {
        button: 0,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
      });
      fireEvent.pointerMove(target, {
        pointerId: 1,
        clientX: 30,
        clientY: 10,
      });
      fireEvent.pointerUp(target, {
        pointerId: 1,
        clientX: 30,
        clientY: 10,
      });

      expect(
        useEpicCanvasStore.getState().pipGeometryByEpicId["epic-1"],
      ).toBeDefined();
      expect(openTile).not.toHaveBeenCalled();
      const preview = screen
        .getAllByRole("button", { name: "Restore browser tile" })
        .find((button) => !header.contains(button));
      if (preview === undefined) throw new Error("Missing preview button");
      fireEvent.click(preview);

      expect(openTile).toHaveBeenCalledTimes(1);
    },
  );
});
