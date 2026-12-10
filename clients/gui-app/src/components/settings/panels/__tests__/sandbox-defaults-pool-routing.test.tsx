import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  EnvironmentMembersResponseV12,
  EnvironmentDescriptorV11,
} from "@traycer/protocol/host/environment/contracts";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import {
  configurationItem,
  hostIdsOf,
  mountTeamPageOnPoolBuild,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SandboxDefaultsSection } from "@/components/settings/panels/sandbox-defaults-section";
import {
  autoSizingAlternateRegion,
  autoSizingCatalogue,
  autoSizingCatalogueWithRegions,
  autoSizingScalarNoRatesCatalogue,
} from "@/lib/sandboxes/__tests__/sandbox-auto-sizing-fixture";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: catalogueInUse }),
}));

// The tier plan is frozen per process from the build; this file's build has a pool.
beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  catalogueInUse = CATALOGUE;
});

const CATALOGUE: SandboxCatalogue = {
  providers: [
    {
      provider: "firecracker",
      os: ["linux"],
      shape: {
        cpuMin: 1,
        cpuMax: 16,
        cpuStep: 1,
        memoryPerCpuMinMb: 1024,
        memoryPerCpuMaxMb: 8192,
        memoryMinMb: 1024,
        memoryMaxMb: 65536,
        memoryStepMb: 512,
        diskMinMb: 10240,
        diskMaxMb: 102400,
        diskDefaultMb: 20480,
      },
      suspendFidelity: "memory",
      stoppedStorage: "snapshot",
      wakeClass: "resume",
      shapes: [
        { cpus: 2, memoryMb: 4096, diskMb: 20_480, default: true },
        { cpus: 4, memoryMb: 8192, diskMb: 40_960, default: false },
      ],
      dockerInGuest: true,
      creatable: true,
      notCreatableReason: null,
      regions: [
        {
          id: "us-east",
          label: "US East",
          fromPriceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
          pricing: null,
        },
      ],
    },
  ],
};

let catalogueInUse: SandboxCatalogue = CATALOGUE;

const TEAM_ENVIRONMENT: EnvironmentDescriptorV11 = {
  environmentId: "env-acme",
  ownerKind: "organization",
  ownerId: "team-1",
  roomId: "room-acme",
  label: "Acme",
  effectiveRole: "viewer",
  kind: "team",
  hostCount: 1,
  providerHandle: "handle-acme",
};

const SANDBOX_DEFAULTS_ITEM = configurationItem({
  kind: "sandbox_defaults",
  key: "sandbox",
  value: {
    os: "linux",
    cpus: 4,
    memoryMb: 8192,
    diskMb: 40_960,
    idleMinutes: 45,
    restingMinutes: null,
  },
});

const MEMBERS = [
  { userId: "u-1", displayName: "Ada", effectiveRole: "admin" as const },
  { userId: "u-2", displayName: "Bo", effectiveRole: "editor" as const },
  { userId: "u-3", displayName: "Cy", effectiveRole: "viewer" as const },
].map((member) => ({
  ...member,
  email: null,
  avatarUrl: null,
  linkedPlan: false,
  inviteState: "accepted" as const,
  invitedAddress: null,
}));

const MEMBERS_RESPONSE: EnvironmentMembersResponseV12 = {
  members: MEMBERS,
  nextCursor: null,
  legacyRoleNoticeSeenAt: null,
  legacyMembers: [],
};

function mountDefaultsEditor(diskMb: number): void {
  const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
    "environment.list": () => ({
      environments: [{ ...TEAM_ENVIRONMENT, effectiveRole: "editor" }],
    }),
    "environment.configuration.items": () => ({
      items: [
        configurationItem({
          kind: "sandbox_defaults",
          key: "sandbox",
          value: {
            os: "linux",
            cpus: 2,
            memoryMb: 4_096,
            diskMb,
            idleMinutes: 30,
            restingMinutes: null,
          },
        }),
      ],
    }),
    "environment.members": () => MEMBERS_RESPONSE,
  });
  render(
    <SandboxDefaultsSection
      configuration={{
        kind: "team",
        teamId: "team-1",
        teamName: "Acme",
        environmentId: "env-acme",
      }}
    />,
    { wrapper: harness.Wrapper },
  );
}

function mountViewer(
  readItems: () => { readonly items: EnvironmentConfigurationItem[] },
  readMembers: () =>
    | EnvironmentMembersResponseV12
    | Promise<EnvironmentMembersResponseV12>,
): TeamPageHarness {
  const harness = mountTeamPageOnPoolBuild(poolSource("viewer"), {
    "environment.list": () => ({ environments: [TEAM_ENVIRONMENT] }),
    "environment.configuration.items": readItems,
    "environment.members": readMembers,
  });
  render(
    <SandboxDefaultsSection
      configuration={{
        kind: "team",
        teamId: "team-1",
        teamName: "Acme",
        environmentId: "env-acme",
      }}
    />,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

describe("<SandboxDefaultsSection /> on a build with a server pool", () => {
  it("opens legacy 2/4 defaults on the growing rung and saves its 50 GB disk", async () => {
    catalogueInUse = autoSizingCatalogue();
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      "environment.list": () => ({
        environments: [{ ...TEAM_ENVIRONMENT, effectiveRole: "editor" }],
      }),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "sandbox_defaults",
            key: "sandbox",
            revision: 6,
            value: {
              os: "linux",
              cpus: 2,
              memoryMb: 4_096,
              diskMb: 20_480,
              idleMinutes: 30,
              restingMinutes: null,
            },
          }),
        ],
      }),
      "environment.members": () => MEMBERS_RESPONSE,
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 7,
      }),
    });
    render(
      <SandboxDefaultsSection
        configuration={{
          kind: "team",
          teamId: "team-1",
          teamName: "Acme",
          environmentId: "env-acme",
        }}
      />,
      { wrapper: harness.Wrapper },
    );

    await screen.findByTestId("sandboxes-defaults-form");
    const shape = screen.getByRole("combobox", { name: "Shape" });
    expect(shape.textContent).toContain(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB",
    );
    const idle = screen.getByTestId("sandboxes-defaults-idle-input");
    expect(idle).toHaveProperty("value", "30");
    fireEvent.change(idle, { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Save defaults" }));

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-acme",
          kind: "sandbox_defaults",
          key: "sandbox",
          os: null,
          value: {
            os: "linux",
            cpus: 2,
            memoryMb: 4_096,
            diskMb: 51_200,
            idleMinutes: 45,
            restingMinutes: null,
          },
          revision: 6,
          from: null,
        },
      ]);
    });
  });

  it("lists growing Linux starts with their ranges in the Defaults shape picker", async () => {
    catalogueInUse = autoSizingCatalogue();
    mountDefaultsEditor(51_200);

    await screen.findByTestId("sandboxes-defaults-form");
    const shape = screen.getByRole("combobox", { name: "Shape" });
    expect(shape.textContent).toContain(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44/h",
    );
    fireEvent.click(shape);
    expect(
      screen.getByRole("option", {
        name: /Linux · 4 vCPU · 8 GB, grows to 16 vCPU · 64 GB · \$0\.26–\$1\.44\/h/,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("option", { name: /1 vCPU · 1 GB/ })).toBeNull();
  });

  it("lists growing Linux starts with the first region's varied rates", async () => {
    const [provider] = autoSizingCatalogue().providers;
    const [east] = provider.regions;
    catalogueInUse = autoSizingCatalogueWithRegions([
      autoSizingAlternateRegion(),
      east,
    ]);
    mountDefaultsEditor(51_200);

    await screen.findByTestId("sandboxes-defaults-form");
    expect(
      screen.getByRole("combobox", { name: "Shape" }).textContent,
    ).toContain(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.15–$1.61/h",
    );
  });

  it("uses a scalar exact quote without unit rates or an offer in the Defaults picker", async () => {
    catalogueInUse = autoSizingScalarNoRatesCatalogue();
    mountDefaultsEditor(51_200);

    await screen.findByTestId("sandboxes-defaults-form");
    const shape = screen.getByRole("combobox", { name: "Shape" });
    const listedText =
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14/h · Suspend keeps the disk; processes restart on resume";
    expect(shape.textContent).toBe(listedText);
    fireEvent.click(shape);
    expect(screen.getByRole("option", { name: listedText }).textContent).toBe(
      listedText,
    );
  });

  it("keeps fixed-shape prices as a lower bound in the Defaults picker", async () => {
    catalogueInUse = CATALOGUE;
    mountDefaultsEditor(20_480);

    await screen.findByTestId("sandboxes-defaults-form");
    const shape = screen.getByRole("combobox", { name: "Shape" });
    expect(shape.textContent).toContain("$0.12/h");
    fireEvent.click(shape);
    expect(
      screen.getByRole("option", {
        name: /Linux · 4 vCPU · 8 GB/,
      }).textContent,
    ).toContain("from $0.12/h");
  });

  it("shows the item's values from authn without asking a host", async () => {
    const harness = mountViewer(
      () => ({ items: [SANDBOX_DEFAULTS_ITEM] }),
      () => MEMBERS_RESPONSE,
    );

    await waitFor(() => {
      expect(screen.getByTestId("sandboxes-defaults-shape").textContent).toBe(
        "Shape · Linux · 4 vCPU · 8 GB · from $0.12/h · Suspend keeps memory",
      );
      expect(screen.getByTestId("sandboxes-defaults-idle").textContent).toBe(
        "Idle · 45 minutes",
      );
      expect(screen.getByTestId("sandboxes-defaults-resting").textContent).toBe(
        "Destruction · kept until you destroy it",
      );
    });
    expect(screen.queryByTestId("sandboxes-defaults-form")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save defaults" })).toBeNull();
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
    const itemReads = harness.paramsOf("environment.configuration.items");
    expect(itemReads.length).toBeGreaterThan(0);
    for (const params of itemReads) {
      expect(params).toEqual({ environmentId: "env-acme" });
    }
    expect(hostIdsOf(harness, "environment.configuration.items")).toHaveLength(
      0,
    );
  });

  it("shows the editor roster read from authn and the Members link", async () => {
    const harness = mountViewer(
      () => ({ items: [SANDBOX_DEFAULTS_ITEM] }),
      () => MEMBERS_RESPONSE,
    );

    expect(
      await screen.findByText("Ada, Bo can change defaults."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Members" })).toBeTruthy();
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "GET" &&
          new URL(request.url).pathname ===
            "/api/v3/environments/env-acme/members",
      ),
    ).toBe(true);
    expect(hostIdsOf(harness, "environment.members")).toHaveLength(0);
  });

  it("hides the sandbox defaults form when the cached Editor role read fails", async () => {
    let roleReadFails = false;
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      "environment.list": () => {
        if (roleReadFails) throw new Error("Could not read environment list");
        return {
          environments: [{ ...TEAM_ENVIRONMENT, effectiveRole: "editor" }],
        };
      },
      "environment.configuration.items": () => ({
        items: [SANDBOX_DEFAULTS_ITEM],
      }),
      "environment.members": () => MEMBERS_RESPONSE,
    });
    render(
      <SandboxDefaultsSection
        configuration={{
          kind: "team",
          teamId: "team-1",
          teamName: "Acme",
          environmentId: "env-acme",
        }}
      />,
      { wrapper: harness.Wrapper },
    );

    expect(await screen.findByTestId("sandboxes-defaults-form")).toBeTruthy();
    const listQuery = harness.queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes("environment.list"));
    if (listQuery === undefined)
      throw new Error("environment list was not read");
    roleReadFails = true;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: listQuery.queryKey,
      });
    });

    await waitFor(() => expect(listQuery.state.status).toBe("error"));
    expect(screen.queryByTestId("sandboxes-defaults-form")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save defaults" })).toBeNull();
  });

  it("shows roster loading until the members read answers", async () => {
    let finish: (value: EnvironmentMembersResponseV12) => void = () =>
      undefined;
    const response = new Promise<EnvironmentMembersResponseV12>((resolve) => {
      finish = resolve;
    });
    // The list reads the roster's first page for the viewer's role and the page reads
    // it only after: the first read answers the list, the held one is the page's.
    let reads = 0;
    mountViewer(
      () => ({ items: [SANDBOX_DEFAULTS_ITEM] }),
      () => {
        reads += 1;
        return reads === 1 ? MEMBERS_RESPONSE : response;
      },
    );
    expect(await screen.findByText("Loading editors and admins…")).toBeTruthy();
    await act(async () => {
      finish(MEMBERS_RESPONSE);
      await response;
    });
    expect(
      await screen.findByText("Ada, Bo can change defaults."),
    ).toBeTruthy();
  });

  it("reports a failed membership read and retries without showing stale names", async () => {
    let failing = true;
    mountViewer(
      () => ({ items: [SANDBOX_DEFAULTS_ITEM] }),
      () => {
        if (failing) throw new Error("Could not read members");
        return MEMBERS_RESPONSE;
      },
    );
    expect(
      await screen.findByText("Couldn't read who can change defaults."),
    ).toBeTruthy();
    expect(screen.queryByText(/Ada|Bo/u)).toBeNull();
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry members" }));
    expect(
      await screen.findByText("Ada, Bo can change defaults."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save defaults" })).toBeNull();
  });

  it("says the defaults could not be read, with Retry and none of the value rows", async () => {
    mountViewer(
      () => {
        throw new Error("the host could not read the item");
      },
      () => MEMBERS_RESPONSE,
    );

    expect(
      await screen.findByText("Couldn't read these defaults."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByTestId("sandboxes-defaults-summary")).toBeNull();
  });
});
