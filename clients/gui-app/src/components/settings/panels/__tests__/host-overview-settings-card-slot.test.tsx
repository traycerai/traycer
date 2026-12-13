import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { HostOverviewSettingsCardSlot } from "@/components/settings/panels/host-overview-settings-card";
import { NO_RECEIPT } from "@/components/settings/panels/__tests__/ownership-receipt-fixture";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";

const reads = vi.hoisted(() => ({
  status: {
    data: null as EnvironmentStatusResponseV11 | null,
    supported: true,
    isError: false,
  },
  binding: {
    kind: "binding" as const,
    query: {
      data: null as EnvironmentHostBinding | null,
      isError: false,
    },
  },
  bindingOwnSettings: false,
  bindingSupport: true as boolean | null,
  sandboxList: null as {
    data: unknown;
    isEnabled: boolean;
    isSuccess: boolean;
  } | null,
}));

vi.mock("@/hooks/environment/use-environment-reads", () => ({
  useEnvironmentStatusRead: () => reads.status,
}));
vi.mock("@/hooks/environment/use-environment-host-read-query", () => ({
  useEnvironmentHostReadQuery: () =>
    reads.bindingOwnSettings ? { kind: "own_settings" } : reads.binding,
}));
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => false,
}));
// A sandbox's Local report is proven by the viewer's own Personal host list.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return { ...actual, useCloudChatViewerId: () => "owner-a" };
});
vi.mock(
  "@/hooks/environment/use-addressed-environment",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-addressed-environment")
      >();
    return {
      ...actual,
      usePersonalEnvironment: () => ({
        environmentId: "env-personal",
        resolved: true,
        absent: false,
        retry: () => undefined,
      }),
    };
  },
);
vi.mock("@/hooks/environment/use-configuration-host-list-query", () => ({
  useConfigurationHostListQuery: () => reads.sandboxList,
}));
vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-negotiated-method-version")
    >()),
    useHostNegotiatedMethodVersions: (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, { major: 1, minor: 1 }])),
  }),
);
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => reads.bindingSupport,
  useHostMethodSchemaVersion: () => null,
}));

const BINDING: EnvironmentHostBinding = {
  hostId: "host-a",
  environment: {
    environmentId: "personal",
    ownerKind: "user",
    ownerId: "user-a",
    roomId: "room-a",
    label: "Personal",
  },
  explicit: false,
  enrolledByUserId: null,
  canUnbind: false,
};

const { client } = buildEnvironmentClient({ hostId: "host-a", handlers: {} });

function mount(usable: boolean, hostId: string | null): void {
  mountWatching(usable, hostId, () => undefined);
}

/** The slot mounted with an `onReturn`; the answer re-renders it with a new `usable`. */
function mountWatching(
  usable: boolean,
  hostId: string | null,
  onReturn: () => void,
): (usable: boolean) => void {
  const queryClient = new QueryClient();
  const slot = (isUsable: boolean): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <HostOverviewSettingsCardSlot
        client={client}
        hostId={hostId}
        hostName="A computer"
        usable={isUsable}
        owner={null}
        isLocalMachine={false}
        receipt={NO_RECEIPT}
        onReturn={onReturn}
        shownFromRow={false}
      />
    </QueryClientProvider>
  );
  const view = render(slot(usable));
  return (next) => view.rerender(slot(next));
}

beforeEach(() => {
  reads.status = { data: null, supported: true, isError: false };
  reads.binding = { kind: "binding", query: { data: null, isError: false } };
  reads.bindingOwnSettings = false;
  reads.bindingSupport = true;
  reads.sandboxList = null;
});

afterEach(() => {
  cleanup();
  useSettingsEnvironmentPickStore.setState(
    useSettingsEnvironmentPickStore.getInitialState(),
  );
});

describe("<HostOverviewSettingsCardSlot />", () => {
  it.each([
    [
      "an unsupported status method",
      () => {
        reads.status.supported = false;
      },
    ],
    [
      "a failed status read",
      () => {
        reads.status.isError = true;
      },
    ],
    [
      "an unsupported binding method",
      () => {
        reads.bindingSupport = false;
      },
    ],
    [
      "a failed binding read",
      () => {
        reads.binding.query.isError = true;
      },
    ],
  ] as const)("hides the row for %s", (_name, configure) => {
    configure();
    mount(true, "host-a");
    expect(screen.queryByRole("status", { name: "Reading" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Environment" })).toBeNull();
    expect(screen.queryByText("Personal")).toBeNull();
    expect(screen.queryByText("Runs the team's settings.")).toBeNull();
  });

  it("hides the row when the host is unusable or unnamed", () => {
    mount(false, "host-a");
    expect(screen.queryByRole("status", { name: "Reading" })).toBeNull();
    expect(screen.queryByText("Personal")).toBeNull();
    cleanup();
    mount(true, null);
    expect(screen.queryByRole("status", { name: "Reading" })).toBeNull();
    expect(screen.queryByText("Runs the team's settings.")).toBeNull();
  });

  it("renders nothing for an unusable host instead of guessing Personal or a team", () => {
    mount(false, "host-a");

    expect(screen.queryByRole("combobox", { name: "Environment" })).toBeNull();
    expect(screen.queryByText("Personal")).toBeNull();
    expect(screen.queryByText("Runs Personal")).toBeNull();
    expect(screen.queryByText("Runs the team's settings.")).toBeNull();
  });

  it("calls onReturn when the card shows again after the host was away, not when it first shows", () => {
    reads.status.data = environmentStatusFixture({});
    reads.binding.query.data = BINDING;
    const onReturn = vi.fn<() => void>();

    const setUsable = mountWatching(true, "host-a", onReturn);
    expect(screen.getByText("Personal")).toBeTruthy();
    expect(onReturn).not.toHaveBeenCalled();

    setUsable(false);
    expect(screen.queryByText("Personal")).toBeNull();
    expect(onReturn).not.toHaveBeenCalled();

    setUsable(true);
    expect(screen.getByText("Personal")).toBeTruthy();
    expect(onReturn).toHaveBeenCalledOnce();
  });

  it("calls onReturn when the card shows again after a failed read", () => {
    reads.status.data = environmentStatusFixture({});
    reads.binding.query.data = BINDING;
    const onReturn = vi.fn<() => void>();
    const setUsable = mountWatching(true, "host-a", onReturn);

    reads.status.isError = true;
    setUsable(true);
    expect(screen.queryByText("Personal")).toBeNull();
    expect(onReturn).not.toHaveBeenCalled();

    reads.status.isError = false;
    setUsable(true);
    expect(screen.getByText("Personal")).toBeTruthy();
    expect(onReturn).toHaveBeenCalledOnce();
  });

  it("keeps a skeleton while either supported read is pending", () => {
    mount(true, "host-a");
    expect(screen.getByRole("status", { name: "Reading" })).toBeTruthy();
    cleanup();
    reads.status.data = environmentStatusFixture({});
    mount(true, "host-a");
    expect(screen.getByRole("status", { name: "Reading" })).toBeTruthy();
    cleanup();
    reads.binding.query.data = BINDING;
    reads.status.data = null;
    mount(true, "host-a");
    expect(screen.getByRole("status", { name: "Reading" })).toBeTruthy();
  });

  it("renders a Local computer's settings row without a binding read", () => {
    reads.status.data = environmentStatusFixture({
      principal: null,
      planes: { records: "local", broker: "local", room: "local" },
    });

    mount(true, "host-a");

    expect(
      screen.getByText("Runs its own settings, not in Personal yet"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "Environment" }));
    expect(screen.getByText("Personal")).toBeTruthy();
  });

  it("renders a Local row when status is supported and host binding is unsupported", () => {
    reads.status.data = environmentStatusFixture({
      principal: null,
      planes: { records: "local", broker: "local", room: "local" },
    });
    reads.bindingOwnSettings = true;
    reads.bindingSupport = false;

    mount(true, "host-a");

    expect(
      screen.getByText("Runs its own settings, not in Personal yet"),
    ).toBeTruthy();
  });

  it("keeps the row's skeleton while binding support is unknown", () => {
    reads.status.data = environmentStatusFixture({});
    reads.bindingSupport = null;

    mount(true, "host-a");

    expect(screen.getByRole("status", { name: "Reading" })).toBeTruthy();
  });

  it("does not start an environment follow for a host shown from its row", () => {
    const actsBeforeMount = useSettingsEnvironmentPickStore.getState().acts;
    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <HostOverviewSettingsCardSlot
          client={client}
          hostId="host-a"
          hostName="Host A"
          usable={false}
          owner={null}
          isLocalMachine={false}
          receipt={NO_RECEIPT}
          onReturn={() => undefined}
          shownFromRow
        />
      </QueryClientProvider>,
    );

    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(
      actsBeforeMount,
    );
  });

  describe("for a sandbox host", () => {
    const sandboxHost = (
      hostId: string,
      owner: "user" | "team",
    ): HostScopeOption =>
      hostScopeOptionFixture({
        hostId,
        kind: "sandbox",
        isLocalMachine: false,
        item: {
          ...sandboxHostListItemFixture(hostId, "awake", false),
          owner:
            owner === "user"
              ? { kind: "user", id: "owner-a" }
              : { kind: "team", id: "team-a", name: "Acme" },
        },
        sandbox: {
          state: "awake",
          frozen: false,
          summary: sandboxSummaryFixture({
            hostId,
            environmentId: "env-personal",
          }),
          ownerKind: owner,
          teamOwned: owner === "team",
        },
      });
    const slot = (host: HostScopeOption): ReactNode => (
      <QueryClientProvider client={new QueryClient()}>
        <HostOverviewSettingsCardSlot
          sandboxHost={host}
          client={client}
          hostId="host-a"
          hostName="A sandbox"
          usable
          owner={null}
          isLocalMachine={false}
          receipt={NO_RECEIPT}
          onReturn={() => undefined}
          shownFromRow={false}
        />
      </QueryClientProvider>
    );

    beforeEach(() => {
      useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
      reads.bindingOwnSettings = true;
      reads.status.data = environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "local", broker: "local", room: "local" },
      });
      reads.sandboxList = {
        data: {
          hosts: [
            {
              ...reachableHost,
              hostId: "host-a",
              kind: "sandbox",
              hasLocalRow: true,
              lastReportedAt: 1,
            },
          ],
        },
        isEnabled: true,
        isSuccess: true,
      };
    });

    it("names an authorized Personal sandbox's local plane as a fixed Local source, with no way to act on it", () => {
      render(slot(sandboxHost("host-a", "user")));

      const source = screen.getByRole("combobox", { name: "Environment" });
      expect(source.hasAttribute("disabled")).toBe(true);
      expect(source.textContent).toContain("Local");
      expect(screen.getByText("Uses its own settings")).toBeTruthy();
      expect(screen.queryAllByRole("button")).toHaveLength(0);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "personal",
      });
    });

    it("hides Local when the retained status meets another host or a team-owned sandbox", () => {
      const view = render(slot(sandboxHost("host-a", "user")));
      expect(screen.getByText("Uses its own settings")).toBeTruthy();

      view.rerender(slot(sandboxHost("host-b", "user")));
      expect(screen.queryByText("Uses its own settings")).toBeNull();
      view.rerender(slot(sandboxHost("host-a", "team")));
      expect(screen.queryByText("Uses its own settings")).toBeNull();
      expect(
        screen.queryByRole("combobox", { name: "Environment" }),
      ).toBeNull();
    });
  });
});
