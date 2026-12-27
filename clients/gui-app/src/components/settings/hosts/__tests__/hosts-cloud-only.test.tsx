import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import {
  ConfigurationSourceContext,
  useCanEditConfiguration,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { HostsBatchUpdateDialog } from "@/components/settings/hosts/hosts-batch-update-dialog";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
  formatHostsPageSubtitle,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const VIEWER_SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: "team",
  environmentId: "env-team",
  roomId: "room-team",
  providerHandle: null,
  effectiveRole: "viewer",
};

function restoreProperty(
  target: object,
  key: string,
  previous: PropertyDescriptor | undefined,
): void {
  if (previous === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, previous);
}

function installListLayout(): () => void {
  const previousWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetWidth",
  );
  const previousHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement): number {
      return 280;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return this.getAttribute("data-testid") === "hosts-virtual-scroll"
        ? 640
        : 36;
    },
  });
  return () => {
    restoreProperty(HTMLElement.prototype, "offsetWidth", previousWidth);
    restoreProperty(HTMLElement.prototype, "offsetHeight", previousHeight);
  };
}

function EditProbe(): ReactNode {
  const canEdit = useCanEditConfiguration();
  return (
    <span data-testid="configuration-can-edit">{canEdit ? "yes" : "no"}</span>
  );
}

function renderCloud(node: ReactNode): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <HostRuntimeTestProvider>
        <ConfigurationSourceContext.Provider value={VIEWER_SOURCE}>
          {node}
        </ConfigurationSourceContext.Provider>
      </HostRuntimeTestProvider>
    </QueryClientProvider>,
  );
}

function sandboxRecord(): EnvironmentHostRecordV13 {
  return {
    hostId: "host-failed",
    hostLabel: "failed-box",
    hostPlatform: "linux",
    enrolledByUserId: "user-1",
    kind: "sandbox",
    boundAt: 1,
    reachable: false,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    sandboxState: "failed",
    appVersion: "1.0.0",
    latestAvailableVersion: "2.0.0",
  };
}

describe("Cloud-only shell and a team viewer", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders Variables & shells through the pool editor", () => {
    renderCloud(
      <>
        <ShellSettingsPanel />
        <EditProbe />
      </>,
    );
    expect(screen.getByText("Variables & shells")).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Operating system" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("settings-shell-refresh")).toBeNull();
    expect(screen.getByTestId("configuration-can-edit").textContent).toBe("no");
  });

  it("lets a team viewer remove offline sandboxes, and refuses a batch update confirmation that was withdrawn", async () => {
    const listed = sandboxSummaryFixture({
      id: "sbx-failed",
      hostId: "host-failed",
      displayName: "failed-box",
      state: "failed",
      kind: "agent",
      frozen: false,
    });
    const built = buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: [sandboxRecord()],
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: [],
      listedSandboxes: [listed],
      summaryByHostId: new Map(),
    });
    expect(
      formatHostsPageSubtitle({
        isLocalPick: false,
        envName: "traycerai",
        envHosts: built.envHosts,
        canEdit: false,
      }),
    ).toContain(" · View only");
    const presentation = buildHostsListPresentation({
      envName: "traycerai",
      envHosts: built.envHosts,
      stillLocalHosts: [],
      query: "",
      differs: false,
      hostFilter: null,
      hostFilterLabel: null,
      stickHostId: null,
      summaryByHostId: new Map(),
      listSegment: "sandboxes",
      suspendedExpanded: true,
      offlineShown: 20,
      localOfflineShown: false,
    });
    const onOpenRemoveOffline = vi.fn();
    const restoreLayout = installListLayout();
    render(
      <HostsListPane
        presentation={presentation}
        selectedHostId={null}
        query=""
        differs={false}
        listSegment="sandboxes"
        reveal={null}
        onQueryChange={() => undefined}
        onToggleDiffers={() => undefined}
        onClearHostFilter={() => undefined}
        onSelectListSegment={() => undefined}
        onSelectHost={() => undefined}
        onExpandSuspended={() => undefined}
        onShowMoreOffline={() => undefined}
        onShowLocalOffline={() => undefined}
        onFoldGroup={() => undefined}
        onOpenRemoveOffline={onOpenRemoveOffline}
      />,
    );
    const remove = screen.getByTestId("hosts-remove-offline-sandboxes");
    expect(remove instanceof HTMLButtonElement && remove.disabled).toBe(false);
    fireEvent.click(remove);
    expect(onOpenRemoveOffline).toHaveBeenCalledTimes(1);
    cleanup();
    restoreLayout();

    const onConfirm = vi.fn((_targets: readonly HostListRowItem[]) =>
      Promise.resolve(),
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <HostsBatchUpdateDialog
          open
          targets={built.envHosts}
          targetVersion="2.0.0"
          canEdit={false}
          onOpenChange={() => undefined}
          onConfirm={onConfirm}
        />
      </QueryClientProvider>,
    );
    const confirm = screen.getByTestId("hosts-batch-update-confirm");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    await act(() => {
      fireEvent.click(confirm);
      return Promise.resolve();
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
