import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  environmentListUpgradeV10ToV11,
  type EnvironmentDescriptorV11,
  type EnvironmentListResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import {
  mountTeamPage,
  poolSource,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { usePickedTeamLabel } from "@/components/settings/environment/team-pick-label";
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";

vi.mock("@/lib/host", async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    useHostClient: () => requireTeamHostClient(),
  };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));

const personal: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "user-me",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

function team(
  id: string,
  label: string,
  effectiveRole: EnvironmentDescriptorV11["effectiveRole"],
): EnvironmentDescriptorV11 {
  return {
    environmentId: `env-${id}`,
    ownerKind: "organization",
    ownerId: `team-${id}`,
    roomId: `room-${id}`,
    label,
    effectiveRole,
    kind: "team",
    hostCount: 2,
    providerHandle: `handle-${id}`,
  };
}

/** What a host that only speaks `environment.list@1.0` answers, upgraded. */
function legacyTeamList(id: string, label: string): EnvironmentListResponseV11 {
  return environmentListUpgradeV10ToV11.upgradeResponse({
    environments: [
      {
        environmentId: `env-${id}`,
        ownerKind: "organization",
        ownerId: `team-${id}`,
        roomId: `room-${id}`,
        label,
      },
    ],
  });
}

type ListHandler = () => Promise<EnvironmentListResponseV11>;

function mountClient(list: ListHandler): {
  readonly Wrapper: (p: { readonly children: ReactNode }) => ReactNode;
  readonly queryClient: TeamPageHarness["queryClient"];
} {
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => list(),
  });
  // The harness would learn the teams only from the list's answer, too late for the
  // read that joins each row to its team.
  useAuthStore.setState({
    shareableTeams: ["a", "admin", "editor", "viewer"].map((id) => ({
      teamId: `team-${id}`,
      slug: `handle-${id}`,
      avatarUrl: null,
    })),
  });
  return {
    Wrapper: harness.Wrapper,
    queryClient: harness.queryClient,
  };
}

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useAuthStore.setState({ status: "signed-out", shareableTeams: [] });
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

describe("usePickedTeamLabel", () => {
  function Label(props: { readonly id: string }): ReactNode {
    return (
      <span data-testid="label">{usePickedTeamLabel(props.id) ?? "none"}</span>
    );
  }

  it("names a team by its label, the user-owned row Personal, and an unknown id nothing", async () => {
    const { Wrapper } = mountClient(() =>
      Promise.resolve({ environments: [personal, team("a", "Acme", "admin")] }),
    );
    render(
      <>
        <Label id="env-a" />
        <Label id="env-personal" />
        <Label id="env-gone" />
      </>,
      { wrapper: Wrapper },
    );
    const labels = (): string[] =>
      screen.getAllByTestId("label").map((el) => el.textContent);
    await waitFor(() => {
      expect(labels()).toEqual(["Acme", "Personal", "none"]);
    });
  });
});

describe("ConfigurationSourceBoundary", () => {
  function Probe(): ReactNode {
    const source = useConfigurationSource();
    return (
      <p data-testid="probe">
        {source.kind === "host"
          ? "host"
          : `${source.environmentId}|${source.roomId}|${String(source.providerHandle)}|${source.effectiveRole}|${source.configuration}`}
      </p>
    );
  }

  it("mounts no child while the team descriptor is loading", () => {
    const { Wrapper } = mountClient(() => new Promise<never>(() => undefined));
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: Wrapper },
    );
    expect(screen.queryByTestId("probe")).toBeNull();
  });

  it("mounts no child for a team the list does not contain", async () => {
    const { Wrapper } = mountClient(() =>
      Promise.resolve({ environments: [personal] }),
    );
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-gone" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: Wrapper },
    );
    expect(
      await screen.findByText("These settings are no longer available."),
    ).toBeTruthy();
    expect(screen.queryByTestId("probe")).toBeNull();
  });

  it("offers Retry when the list fails, and mounts no child", async () => {
    const { Wrapper } = mountClient(() => Promise.reject(new Error("down")));
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: Wrapper },
    );
    expect(
      await screen.findByText("Couldn't read these settings."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByTestId("probe")).toBeNull();
  });

  it("says the settings could not be read, not that a writer can only see them, when a re-read fails", async () => {
    const failed = { current: false };
    const { Wrapper, queryClient } = mountClient(() =>
      failed.current
        ? Promise.reject(new Error("Environment list unavailable"))
        : Promise.resolve({
            environments: [personal, team("a", "Acme", "editor")],
          }),
    );
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: Wrapper },
    );
    expect((await screen.findByTestId("probe")).textContent).toBe(
      "env-a|room-a|handle-a|editor|team",
    );

    failed.current = true;
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      });
    });

    expect(
      await screen.findByText("Couldn't read these settings."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.queryByText("You can see Acme's settings but not change them."),
    ).toBeNull();
    // Writes stay fenced while the role cannot be read.
    expect(screen.getByTestId("probe").textContent).toBe(
      "env-a|room-a|handle-a|null|team",
    );
  });

  it.each(["admin", "editor"] as const)(
    "gives the child the pool context for a resolved team (role %s)",
    async (role) => {
      const { Wrapper } = mountClient(() =>
        Promise.resolve({ environments: [personal, team("a", "Acme", role)] }),
      );
      render(
        <ConfigurationSourceBoundary
          section={null}
          target={{ kind: "team", environmentId: "env-a" }}
        >
          <Probe />
        </ConfigurationSourceBoundary>,
        { wrapper: Wrapper },
      );
      expect((await screen.findByTestId("probe")).textContent).toBe(
        `env-a|room-a|handle-a|${role}|team`,
      );
    },
  );

  it("gives a Viewer's team the viewer role", async () => {
    const { Wrapper } = mountClient(() =>
      Promise.resolve({
        environments: [personal, team("a", "Acme", "viewer")],
      }),
    );
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: Wrapper },
    );
    expect((await screen.findByTestId("probe")).textContent).toBe(
      "env-a|room-a|handle-a|viewer|team",
    );
    expect(
      screen.getByText("You can see Acme's settings but not change them."),
    ).toBeTruthy();
  });

  it("gives an @1.0 host's team the viewer role", async () => {
    const { Wrapper } = mountClient(() =>
      Promise.resolve(legacyTeamList("a", "Acme")),
    );
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: Wrapper },
    );
    expect((await screen.findByTestId("probe")).textContent).toBe(
      "env-a|room-a|null|viewer|team",
    );
  });

  it("resolves Personal to the user-owned row, as Personal's own configuration", async () => {
    const { Wrapper } = mountClient(() =>
      Promise.resolve({ environments: [team("a", "Acme", "admin"), personal] }),
    );
    render(
      <ConfigurationSourceBoundary target={{ kind: "personal" }} section={null}>
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: Wrapper },
    );
    const text = (await screen.findByTestId("probe")).textContent;
    expect(text).toContain(`${personal.environmentId}|`);
    expect(text).toContain("|owner|personal");
  });
});
