/**
 * Side-effect import for suites that draw History's filters: what the sidebar
 * reads besides the listed tasks, as plain values a test sets. Import it before
 * the SUT, and call {@link resetHistoryFilterSources} between cases.
 */
import { vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";

const sources = vi.hoisted(() => {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  return {
    view,
    organization: {
      supported: true,
      userId: "user-test",
      readView: () => view,
      subscribeView: () => () => undefined,
      client: {},
      register: () => () => undefined,
      openDialog: () => undefined,
      command: () => Promise.resolve(),
      refresh: () => Promise.resolve(),
    },
    labelNames: [] as string[],
    environments: [] as Array<{
      readonly directoryId: string;
      readonly label: string;
      readonly bucket: "personal" | "team";
    }>,
    directory: [] as HostDirectoryEntry[],
    refetchFacets: vi.fn<() => Promise<void>>(),
  };
});

export const historyFilterSources = sources;

export function resetHistoryFilterSources(): void {
  sources.labelNames = [];
  sources.environments = [];
  sources.directory = [];
  sources.refetchFacets.mockReset();
  sources.refetchFacets.mockResolvedValue(undefined);
}

export function computer(hostId: string, label: string): HostDirectoryEntry {
  return {
    hostId,
    label,
    kind: "local",
    websocketUrl: null,
    version: null,
    transportDialability: "dialable",
  };
}

vi.mock("@/hooks/organization/organization-context", async (load) => {
  const actual =
    await load<typeof import("@/hooks/organization/organization-context")>();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  return {
    ...actual,
    useOrganization: () => sources.organization,
    ...organizationViewHookOverrides(
      () => sources.view,
      actual.taskOrganization,
    ),
  };
});

vi.mock("@/hooks/organization/use-organization-history-facets-query", () => ({
  useOrganizationHistoryFacetsQuery: () => ({
    data: { organizationFacets: { labelNames: sources.labelNames } },
    isPending: false,
    isError: false,
    refetch: sources.refetchFacets,
  }),
}));

// A current host: it lists Tasks and Factories apart and combines every filter.
vi.mock("@/hooks/host/use-host-negotiated-method-version", async (load) => {
  const actual =
    await load<
      typeof import("@/hooks/host/use-host-negotiated-method-version")
    >();
  return {
    ...actual,
    useHostNegotiatedMethodVersion: () => ({ major: 1, minor: 4 }),
  };
});

vi.mock(
  "@/components/layout/tabs/side-strip/use-task-list-environments",
  async (load) => ({
    ...(await load<
      typeof import("@/components/layout/tabs/side-strip/use-task-list-environments")
    >()),
    useTaskListEnvironmentsRead: () => ({
      environments: sources.environments,
      answered: true,
    }),
  }),
);

vi.mock("@/hooks/host/use-host-directory-list-query", async (load) => ({
  ...(await load<
    typeof import("@/hooks/host/use-host-directory-list-query")
  >()),
  useHostDirectoryList: () => ({ data: sources.directory }),
}));
