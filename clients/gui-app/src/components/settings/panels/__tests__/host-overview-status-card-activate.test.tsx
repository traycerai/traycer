import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { TEAM_HOST_ACTIVATE_REASON } from "@/components/settings/host-scope/host-option-model";
import { HostOverviewHeaderActions } from "@/components/settings/panels/host-overview-status-card";

/**
 * The window binding on the Overview's header cluster is offered only for a
 * row a picker would offer (`hostOptionCanActivate`). The panel passes
 * `onMakeActive: null` for the rest; the cluster then draws no Activate,
 * inline. A row this window already runs on shows Active.
 */

function renderActions(args: {
  readonly isActive: boolean;
  readonly onMakeActive: (() => void) | null;
  readonly teamOwned: boolean;
}): void {
  render(
    <HostOverviewHeaderActions
      hostName="Build box"
      primaryAction={null}
      restartDegrade={null}
      doctorDegrade={null}
      restartPending={false}
      anyPending={false}
      isActive={args.isActive}
      connectable
      teamOwned={args.teamOwned}
      onResetName={null}
      resetNameDegrade={null}
      onRestart={() => undefined}
      onOpenDoctor={() => undefined}
      onMakeActive={args.onMakeActive}
      activateBusy={false}
      onCopyHostId={() => undefined}
    />,
  );
}

async function openMenu(): Promise<void> {
  fireEvent.pointerDown(await screen.findByTestId("host-overview-menu"), {
    button: 0,
  });
  await screen.findByTestId("host-overview-restart");
}

afterEach(cleanup);

describe("HostOverviewHeaderActions Activate gate", () => {
  it("draws the inline Activate when the row can be activated, and it calls through", () => {
    const onMakeActive = vi.fn();
    renderActions({
      isActive: false,
      onMakeActive,
      teamOwned: false,
    });

    fireEvent.click(screen.getByTestId("host-make-active"));

    expect(onMakeActive).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("host-active-in-window")).toBeNull();
  });

  it("draws no inline Activate for a management-only row", () => {
    renderActions({
      isActive: false,
      onMakeActive: null,
      teamOwned: false,
    });

    expect(screen.queryByTestId("host-make-active")).toBeNull();
    expect(screen.queryByTestId("host-active-in-window")).toBeNull();
  });

  it("shows Active in the row when the window is already on it, and More has no Active item", async () => {
    renderActions({
      isActive: true,
      onMakeActive: null,
      teamOwned: false,
    });

    const badge = screen.getByTestId("host-active-in-window");
    expect(badge.textContent).toBe("Active");
    expect(badge.getAttribute("data-slot")).toBe("badge");
    expect(badge.closest("[role='menu']")).toBeNull();
    expect(screen.queryByTestId("host-make-active")).toBeNull();
    expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();

    await openMenu();
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByText("Active")).toBeNull();
    expect(within(menu).queryByTestId("host-active-in-window")).toBeNull();
    expect(within(menu).getByTestId("host-overview-restart")).not.toBeNull();
  });

  it("a team host's inline Activate is disabled and says team hosts can't be made active", () => {
    const onMakeActive = vi.fn();
    renderActions({
      isActive: false,
      onMakeActive,
      teamOwned: true,
    });

    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Activate",
    });
    expect(button.disabled).toBe(true);
    const trigger = button.parentElement;
    if (trigger === null)
      throw new Error("expected a tooltip trigger around the button");
    fireEvent.focus(trigger);
    expect(screen.getByRole("tooltip").textContent).toBe(
      "A team's machine can't be the app's default.",
    );
    expect(TEAM_HOST_ACTIVATE_REASON).toBe(
      "A team's machine can't be the app's default.",
    );

    fireEvent.click(button);
    expect(onMakeActive).not.toHaveBeenCalled();
  });
});
