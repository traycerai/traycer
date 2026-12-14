import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  GitDiffPanelActions,
  GitDiffPanelRefreshProvider,
  GitDiffPanelInlineActions,
} from "../git-diff-panel-actions";
import { useGitPanelStore } from "@/stores/epics/git-panel-store";
import { usePublishGitDiffRefresh } from "../git-diff-panel-refresh";
import { TooltipProvider } from "@/components/ui/tooltip";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";

function wrapper({ children }: { readonly children: ReactNode }) {
  return <TooltipProvider delayDuration={0}>{children}</TooltipProvider>;
}

function ActivePanel(props: { readonly trigger: () => void }) {
  usePublishGitDiffRefresh({ trigger: props.trigger, refreshing: false });
  return null;
}

beforeEach(() => {
  cleanup();
  useGitPanelStore.setState({ stateByEpicId: {} });
  usePanelHeaderMenuStore.setState({ openBySurfaceKey: {} });
});

function openMoreMenu(): void {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "More Git Diff actions" }),
    { button: 0 },
  );
}

describe("<GitDiffPanelActions />", () => {
  it("renders layout toggle and refresh in the stable overflow menu", () => {
    render(
      <GitDiffPanelActions epicId="epic-1" tabId="tab-1" mode="normal" />,
      { wrapper },
    );

    openMoreMenu();
    expect(
      screen.getByRole("menuitem", { name: "Switch to tree view" }),
    ).toBeDefined();
    const refresh = screen.getByRole("menuitem", { name: "Refresh" });
    expect(refresh.querySelector(".lucide-refresh-cw")).not.toBeNull();
  });

  it("toggles list layout from the header action", () => {
    render(
      <GitDiffPanelActions epicId="epic-1" tabId="tab-1" mode="normal" />,
      { wrapper },
    );

    openMoreMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Switch to tree view" }),
    );

    expect(useGitPanelStore.getState().stateByEpicId["epic-1"].listLayout).toBe(
      "tree",
    );
  });

  it("explains the stable overflow trigger in a keyboard-accessible tooltip", async () => {
    render(
      <GitDiffPanelActions epicId="epic-1" tabId="tab-1" mode="normal" />,
      { wrapper },
    );

    const trigger = screen.getByRole("button", {
      name: "More Git Diff actions",
    });
    fireEvent.focus(trigger);

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "More Git Diff actions",
    );
  });

  it("disconnects Refresh when the panel body unmounts, even with a saved root", () => {
    useGitPanelStore.getState().setSelectedRepo("epic-1", {
      hostId: "host-1",
      rootRunningDir: "/repo",
      repoRoot: "/repo",
    });
    const trigger = vi.fn();
    const section = (expanded: boolean) => (
      <GitDiffPanelRefreshProvider>
        <GitDiffPanelActions epicId="epic-1" tabId="tab-1" mode="normal" />
        {expanded ? <ActivePanel trigger={trigger} /> : null}
      </GitDiffPanelRefreshProvider>
    );
    const view = render(section(true), { wrapper });
    openMoreMenu();
    const refresh = screen.getByRole("menuitem", { name: "Refresh" });
    expect(refresh.hasAttribute("data-disabled")).toBe(false);
    view.rerender(section(false));
    expect(refresh.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(refresh);
    expect(trigger).not.toHaveBeenCalled();
  });
});

describe("<GitDiffPanelInlineActions />", () => {
  it("offers the same menu the sidebar header does", () => {
    render(<GitDiffPanelInlineActions epicId="epic-1" />, { wrapper });

    openMoreMenu();

    expect(
      screen.getByRole("menuitem", { name: "Switch to tree view" }),
    ).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Refresh" })).toBeDefined();
  });

  it("drives the same layout mutation as the sidebar header", () => {
    render(<GitDiffPanelInlineActions epicId="epic-1" />, { wrapper });

    openMoreMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Switch to tree view" }),
    );

    expect(useGitPanelStore.getState().stateByEpicId["epic-1"].listLayout).toBe(
      "tree",
    );
  });

  it("disables Refresh when no repository is displayed", () => {
    render(<GitDiffPanelInlineActions epicId="epic-1" />, { wrapper });
    openMoreMenu();
    expect(
      screen
        .getByRole("menuitem", { name: "Refresh" })
        .hasAttribute("data-disabled"),
    ).toBe(true);
  });

  it("keeps its open state local to the trigger", () => {
    render(<GitDiffPanelInlineActions epicId="epic-1" />, { wrapper });

    openMoreMenu();

    // No sidebar section to reopen behind it, so the panel-header menu store
    // stays untouched - it is the sidebar's collapse-survival mechanism.
    expect(usePanelHeaderMenuStore.getState().openBySurfaceKey).toEqual({});
  });
});
