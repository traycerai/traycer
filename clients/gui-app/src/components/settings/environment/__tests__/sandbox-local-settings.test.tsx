import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import type { NegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";

interface Reads {
  list: {
    data: { hosts: EnvironmentHostRecordV12[] } | undefined;
    isEnabled: boolean;
    isSuccess: boolean;
  };
  statuses: Map<string, EnvironmentStatusResponseV13 | null>;
  versions: Map<string, NegotiatedMethodVersion>;
}
const reads = vi.hoisted((): { current: Reads | null } => ({ current: null }));
const current = (): Reads => {
  if (reads.current === null) throw new Error("no reads arranged");
  return reads.current;
};
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({
    environmentId: "env-personal",
    resolved: true,
    absent: false,
    retry: () => undefined,
  }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "owner-a",
}));
vi.mock("@/hooks/environment/use-configuration-host-list-query", () => ({
  useConfigurationHostListQuery: () => current().list,
}));
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentStatuses: () => current().statuses,
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => current().versions,
}));

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SandboxLocalSettingsRows } from "@/components/settings/environment/sandbox-local-settings";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

function sandboxHost(hostId: string, name: string): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name,
    kind: "sandbox",
    isLocalMachine: false,
    item: {
      ...sandboxHostListItemFixture(hostId, "awake", false),
      owner: { kind: "user", id: "owner-a" },
    },
    sandbox: {
      state: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId, environmentId: "env-personal" }),
      ownerKind: "user",
      teamOwned: false,
    },
  });
}

function status(
  overrides: Partial<EnvironmentStatusResponseV13>,
): EnvironmentStatusResponseV13 {
  return environmentStatusFixture({
    principal: { kind: "personal" },
    reachability: "connected",
    planes: { records: "local", broker: "local", room: "local" },
    ...overrides,
  });
}

/** Every host in `ids` answers as a connected, Personal sandbox with a Local row. */
function arrange(ids: readonly string[]): Reads {
  return {
    list: {
      data: {
        hosts: ids.map((hostId) => ({
          ...reachableHost,
          hostId,
          kind: "sandbox",
          hasLocalRow: true,
          lastReportedAt: 1,
        })),
      },
      isEnabled: true,
      isSuccess: true,
    },
    statuses: new Map(ids.map((id) => [id, status({})])),
    versions: new Map(ids.map((id) => [id, { major: 1, minor: 1 }])),
  };
}

function ui(hosts: readonly HostScopeOption[]) {
  return (
    <DropdownMenu open>
      <DropdownMenuTrigger>Environment</DropdownMenuTrigger>
      <DropdownMenuContent>
        <SandboxLocalSettingsRows hosts={hosts} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

afterEach(() => {
  cleanup();
  reads.current = null;
});

describe("<SandboxLocalSettingsRows />", () => {
  it.each([
    ["local", { records: "local", broker: "local", room: "local" }],
    ["stopped", { records: "stopped", broker: "stopped", room: "stopped" }],
  ] as const)(
    "names a sandbox with %s planes, as static text",
    (_name, planes) => {
      reads.current = arrange(["sbx-a"]);
      reads.current.statuses.set("sbx-a", status({ planes }));
      render(ui([sandboxHost("sbx-a", "build-box")]));

      const menu = screen.getByRole("menu");
      expect(within(menu).getByText(/build-box/)).toBeTruthy();
      expect(within(menu).getByText(/Local/)).toBeTruthy();
      for (const role of ["button", "radio", "menuitem", "menuitemradio"]) {
        expect(within(menu).queryAllByRole(role)).toHaveLength(0);
      }
    },
  );

  it("follows a host switch, naming only the host now offered", () => {
    reads.current = arrange(["sbx-a", "sbx-b"]);
    const view = render(ui([sandboxHost("sbx-a", "build-box")]));
    expect(screen.getByText(/build-box/)).toBeTruthy();

    view.rerender(ui([sandboxHost("sbx-b", "test-box")]));
    expect(screen.getByText(/test-box/)).toBeTruthy();
    expect(screen.queryByText(/build-box/)).toBeNull();
  });

  it.each([
    [
      "an unknown principal",
      (r: Reads) => r.statuses.set("sbx-a", status({ principal: null })),
    ],
    [
      "a status below 1.1 without plane support",
      (r: Reads) => r.versions.set("sbx-a", { major: 1, minor: 0 }),
    ],
    [
      "a team principal",
      (r: Reads) =>
        r.statuses.set(
          "sbx-a",
          status({ principal: { kind: "team", teamName: "Shared" } }),
        ),
    ],
    [
      "the legacy moved default",
      (r: Reads) =>
        r.statuses.set(
          "sbx-a",
          status({
            planes: { records: "moved", broker: "moved", room: "moved" },
          }),
        ),
    ],
    [
      "a list row for another host",
      (r: Reads) => {
        r.list.data = {
          hosts: [
            {
              ...reachableHost,
              hostId: "sbx-other",
              kind: "sandbox",
              hasLocalRow: true,
              lastReportedAt: 1,
            },
          ],
        };
      },
    ],
    [
      "an unknown report despite a local status",
      (r: Reads) => {
        r.list.data = {
          hosts: [
            {
              ...reachableHost,
              hostId: "sbx-a",
              kind: "sandbox",
              hasLocalRow: null,
              lastReportedAt: 1,
            },
          ],
        };
      },
    ],
    [
      "a disabled host list with retained data",
      (r: Reads) => {
        r.list.isEnabled = false;
      },
    ],
  ] satisfies ReadonlyArray<readonly [string, (reads: Reads) => unknown]>)(
    "names nothing for %s",
    (_name, refuse) => {
      reads.current = arrange(["sbx-a"]);
      refuse(reads.current);
      render(ui([sandboxHost("sbx-a", "build-box")]));

      expect(screen.queryByText(/build-box/)).toBeNull();
    },
  );
});
