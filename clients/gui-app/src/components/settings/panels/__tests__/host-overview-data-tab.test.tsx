const hostQueryHooks = vi.hoisted(() => ({
  queryCalls: [] as Array<{
    readonly client: unknown;
    readonly method: string;
  }>,
  mutationCalls: [] as Array<{
    readonly client: unknown;
    readonly method: string;
  }>,
  mutate: vi.fn(),
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: {
    readonly client: unknown;
    readonly method: string;
  }) => {
    hostQueryHooks.queryCalls.push(args);
    return {
      data: { bytes: 1_363_149 },
      isError: false,
      isPending: false,
    };
  },
  useHostMutation: (args: {
    readonly client: unknown;
    readonly method: string;
  }) => {
    hostQueryHooks.mutationCalls.push(args);
    return { isPending: false, mutate: hostQueryHooks.mutate };
  },
}));

vi.mock("@/components/settings/panels/host-import-migration-section", () => ({
  HostImportMigrationSection: () => (
    <div data-testid="import-migration-section">
      Import &amp; migration section
    </div>
  ),
}));

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { HostOverviewDataTab } from "@/components/settings/panels/host-overview-data-tab";
import type { HostOverviewDataTabProps } from "@/components/settings/panels/host-overview-data-tab";
import type { HostRpcRegistry } from "@/lib/host";

const CLIENT: HostClient<HostRpcRegistry> = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-host-overview-data-tab-test",
    handlers: {},
  }),
});

function dataTab(props: Partial<HostOverviewDataTabProps>) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const dataTabProps: HostOverviewDataTabProps = {
    client: CLIENT,
    hostId: "host-b",
    hostName: "Office Linux",
    connecting: false,
    usable: true,
    ...props,
  };
  return (
    <QueryClientProvider client={queryClient}>
      <HostOverviewDataTab {...dataTabProps} />
    </QueryClientProvider>
  );
}

function isVisible(element: HTMLElement): boolean {
  return element.closest("[hidden]") === null;
}

function expectRetainedGroupsConcealed(fallback: HTMLElement): void {
  expect(isVisible(fallback)).toBe(true);
  expect(isVisible(screen.getByTestId("host-file-edit-snapshots"))).toBe(false);
  expect(screen.queryByTestId("import-migration-section")).toBeNull();
}

function expectFallbackReadsDisabled(): void {
  expect(
    hostQueryHooks.queryCalls.some(
      ({ client, method }) =>
        client === null && method === "snapshots.getLocalStorageSize",
    ),
  ).toBe(true);
}

beforeEach(() => {
  hostQueryHooks.queryCalls.length = 0;
  hostQueryHooks.mutationCalls.length = 0;
  hostQueryHooks.mutate.mockClear();
});

afterEach(cleanup);

describe("Host Overview · Data", () => {
  it("shows snapshots as an unlabeled single-row group and clears after confirmation", () => {
    render(dataTab({}));

    expect(screen.getByText("Import & migration section")).not.toBeNull();
    const snapshots = screen.getByTestId("host-file-edit-snapshots");
    expect(within(snapshots).queryByRole("heading")).toBeNull();
    expect(within(snapshots).getByText("File edit snapshots")).not.toBeNull();
    expect(
      screen.getByTestId("settings-local-snapshots-size").textContent,
    ).toBe("1.3 MB");
    expect(
      screen.getByRole("button", { name: "Clear snapshots…" }),
    ).not.toBeNull();
    expect(hostQueryHooks.queryCalls).toContainEqual(
      expect.objectContaining({
        client: CLIENT,
        method: "snapshots.getLocalStorageSize",
      }),
    );
    expect(
      hostQueryHooks.mutationCalls.map(({ client, method }) => ({
        client,
        method,
      })),
    ).toEqual([{ client: CLIENT, method: "snapshots.clearLocalSnapshots" }]);

    fireEvent.click(screen.getByRole("button", { name: "Clear snapshots…" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText("Clear file edit snapshots on Office Linux?"),
    ).not.toBeNull();
    expect(
      within(dialog).getByText(
        "This removes saved file copies and cached long plans on Office Linux. You won’t be able to undo edits using those copies. Conversation history and checkpoint records stay visible.",
      ),
    ).toBeTruthy();
    expect(hostQueryHooks.mutate).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Clear snapshots" }),
    );
    expect(hostQueryHooks.mutate).toHaveBeenCalledOnce();
    expect(hostQueryHooks.mutate).toHaveBeenCalledWith({});
  });

  it("shows the host-specific connection line while concealing data groups", () => {
    render(
      dataTab({
        client: null,
        connecting: false,
        usable: false,
      }),
    );

    expect(
      screen.getByText(
        "These live on Office Linux's disk, so they need a connection to it.",
      ),
    ).not.toBeNull();
    expectRetainedGroupsConcealed(
      screen.getByText(
        "These live on Office Linux's disk, so they need a connection to it.",
      ),
    );
    expectFallbackReadsDisabled();
    expect(hostQueryHooks.mutate).not.toHaveBeenCalled();
  });

  it("shows the connecting shape while concealing data groups", () => {
    render(
      dataTab({
        client: null,
        connecting: true,
        usable: false,
      }),
    );

    const connecting = screen.getByTestId("host-scope-connecting");
    expect(connecting.textContent).toContain("Connecting to Office Linux…");
    expectRetainedGroupsConcealed(connecting);
    expectFallbackReadsDisabled();
    expect(hostQueryHooks.mutate).not.toHaveBeenCalled();
  });

  it("closes an armed confirmation when the Data tab moves to another host", () => {
    const { rerender } = render(dataTab({}));
    fireEvent.click(screen.getByRole("button", { name: "Clear snapshots…" }));
    expect(screen.getByRole("dialog")).not.toBeNull();

    rerender(
      dataTab({
        hostId: "host-c",
        hostName: "Build box",
      }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hostQueryHooks.mutate).not.toHaveBeenCalled();
  });
});
