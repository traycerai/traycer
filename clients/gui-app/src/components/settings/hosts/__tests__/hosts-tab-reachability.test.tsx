import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { Suspense, use, useRef, type ReactNode, type RefObject } from "react";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  hostOverviewTabForIntent,
  type HostOverviewTab,
} from "@/components/settings/panels/host-overview.definitions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { HostOverviewTabs } from "@/components/settings/panels/host-overview-tabs";
import {
  NO_HOST_OVERVIEW_TAB_BADGES,
  SettingsRetiredHostTabContext,
  useHostsPageTabSelection,
  type HostOverviewTabBodies,
} from "@/components/settings/panels/host-overview-tab-state";
import {
  HostOverviewHeaderActions,
  HostOverviewNameAction,
} from "@/components/settings/panels/host-overview-status-card";

function body(
  tab: HostOverviewTab,
  omitted: ReadonlySet<HostOverviewTab>,
): ReactNode {
  return omitted.has(tab) ? null : <span>{tab}</span>;
}

function bodies(omitted: readonly HostOverviewTab[]): HostOverviewTabBodies {
  const omittedSet = new Set<HostOverviewTab>(omitted);
  return {
    overview: body("overview", omittedSet),
    updates: body("updates", omittedSet),
    providers: body("providers", omittedSet),
    variables: body("variables", omittedSet),
    worktrees: body("worktrees", omittedSet),
    ports: body("ports", omittedSet),
    simulators: body("simulators", omittedSet),
    data: body("data", omittedSet),
    diagnostics: body("diagnostics", omittedSet),
  };
}

function triggerTestIds(): string[] {
  return [
    ...document.querySelectorAll("button[data-testid^='host-overview-tab-']"),
  ].flatMap((node) => {
    const testId = node.getAttribute("data-testid");
    return testId === null ? [] : [testId];
  });
}

function NameAction(): ReactNode {
  const buttonRef: RefObject<HTMLButtonElement | null> = useRef(null);
  return (
    <HostOverviewNameAction
      hostName="Studio"
      pendingWrite={false}
      locked={false}
      degrade={null}
      loaded
      failed={false}
      retrying={false}
      onRetry={() => undefined}
      onEdit={() => undefined}
      buttonRef={buttonRef}
    />
  );
}

function SuspendedHostTab(props: { readonly ready: Promise<void> }): ReactNode {
  const selection = useHostsPageTabSelection(hostScopeFixture({}));
  use(props.ready);
  return <span>{selection.tab}</span>;
}

describe("Host overview tabs and header", () => {
  afterEach(() => {
    cleanup();
    useHostsPageStore.getState().reset();
    vi.useRealTimers();
  });

  it("keeps provider focus until a suspended Hosts tab selection commits", async () => {
    const ready = Promise.withResolvers<void>();
    useHostsPageStore.setState({ tab: "providers", focusKey: "cliPath" });
    const content = (
      <SettingsRetiredHostTabContext value="worktrees">
        <Suspense fallback="Opening">
          <SuspendedHostTab ready={ready.promise} />
        </Suspense>
      </SettingsRetiredHostTabContext>
    );
    await act(() => Promise.resolve(render(content)));

    expect(screen.getByText("Opening")).toBeTruthy();
    expect(useHostsPageStore.getState()).toMatchObject({
      tab: "providers",
      focusKey: "cliPath",
    });
    await act(async () => {
      ready.resolve();
      await ready.promise;
    });
    expect(await screen.findByText("worktrees")).toBeTruthy();
    expect(useHostsPageStore.getState()).toMatchObject({
      tab: "worktrees",
      focusKey: null,
    });
  });

  it("keeps seven machine tabs whether or not the host has overrides", () => {
    const onSelectTab = vi.fn();
    const view = render(
      <HostOverviewTabs
        tab="overview"
        onSelectTab={onSelectTab}
        isMobile={false}
        badges={NO_HOST_OVERVIEW_TAB_BADGES}
        bodies={bodies([])}
      />,
    );
    expect(triggerTestIds()).toEqual([
      "host-overview-tab-overview",
      "host-overview-tab-updates",
      "host-overview-tab-worktrees",
      "host-overview-tab-ports",
      "host-overview-tab-simulators",
      "host-overview-tab-data",
      "host-overview-tab-diagnostics",
    ]);
    expect(hostOverviewTabForIntent("secrets")).toBe("overview");
    expect(hostOverviewTabForIntent("costs")).toBe("overview");
    expect(hostOverviewTabForIntent("status")).toBe("updates");
    expect(hostOverviewTabForIntent("updates")).toBe("updates");
    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-costs")).toBeNull();

    view.rerender(
      <HostOverviewTabs
        tab="overview"
        onSelectTab={onSelectTab}
        isMobile={false}
        badges={NO_HOST_OVERVIEW_TAB_BADGES}
        bodies={bodies(["providers", "variables"])}
      />,
    );
    expect(screen.queryByTestId("host-overview-tab-providers")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-variables")).toBeNull();
    expect(triggerTestIds()).toEqual([
      "host-overview-tab-overview",
      "host-overview-tab-updates",
      "host-overview-tab-worktrees",
      "host-overview-tab-ports",
      "host-overview-tab-simulators",
      "host-overview-tab-data",
      "host-overview-tab-diagnostics",
    ]);
  });

  it("keeps Rename, Doctor, Copy ID, and Restart on the header", async () => {
    render(
      <>
        <NameAction />
        <HostOverviewHeaderActions
          hostName="Studio"
          primaryAction={null}
          menuItems={<DropdownMenuItem>Stop</DropdownMenuItem>}
          destructiveMenuItems={
            <DropdownMenuItem variant="destructive">
              Destroy sandbox…
            </DropdownMenuItem>
          }
          restartDegrade={null}
          doctorDegrade={null}
          restartPending={false}
          anyPending={false}
          onResetName={null}
          resetNameDegrade={null}
          onRestart={() => undefined}
          onOpenDoctor={() => undefined}
          onCopyHostId={() => undefined}
        />
      </>,
    );
    const rename = screen.getByTestId("host-overview-edit-name");
    expect(rename.getAttribute("aria-label")).toBe("Edit name");
    vi.useFakeTimers();
    const user = userEvent.setup({ delay: null });
    const tab = user.tab();
    // Testing Library finishes the interaction on a zero-delay timer.
    await vi.advanceTimersByTimeAsync(1);
    await tab;
    expect(document.activeElement).toBe(rename);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Rename Studio");
    vi.useRealTimers();

    const menu = screen.getByTestId("host-overview-menu");
    fireEvent.pointerDown(menu);
    fireEvent.click(menu);
    expect(screen.getByTestId("host-overview-restart").textContent).toContain(
      "Restart host",
    );
    expect(
      screen.getByTestId("host-overview-run-doctor").textContent,
    ).toContain("Run diagnostics");
    expect(
      screen.getByTestId("host-overview-copy-host-id").textContent,
    ).toContain("Copy host ID");
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "Stop",
      "Run diagnostics",
      "Copy host ID",
      "Restart host",
      "Destroy sandbox…",
    ]);
  });
});
