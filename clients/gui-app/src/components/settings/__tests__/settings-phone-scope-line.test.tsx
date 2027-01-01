import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  creditsAuth,
  makeCreditsQueryClient,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import { ACME } from "@/components/settings/panels/__tests__/credits-environment-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";

interface ScopeReads {
  environment: EnvironmentPick;
  hostName: string;
  hostKind: "personal" | "sandbox" | null;
  hostMissing: boolean;
  hostLabel: string;
  vanishedName: string | null;
  shownFromRow: boolean;
  /** The environment list is the real read, over the sign-in fixture. */
  realList: boolean;
}

const reads = vi.hoisted((): ScopeReads => ({
  environment: { kind: "personal" },
  hostName: "tgill-mbp",
  hostKind: "personal",
  hostMissing: false,
  hostLabel: "No host",
  vanishedName: null,
  shownFromRow: false,
  realList: false,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const { creditsAuth } =
    await import("@/components/settings/panels/__tests__/credits-auth-fixture");
  return {
    ...actual,
    useHostBinding: () =>
      reads.realList ? { auth: creditsAuth } : actual.useHostBinding(),
  };
});

vi.mock("@/components/settings/use-settings-anchor-reveal", () => ({
  useSettingsAnchorReveal: () => undefined,
}));

vi.mock("@/components/settings/personal/personal-page-frame", async () => {
  const React = await import("react");
  return {
    PersonalPageFrame: (props: { readonly children: React.ReactNode }) =>
      React.createElement(React.Fragment, null, props.children),
    PersonalPageHeaderStatus: () => null,
  };
});

// Every section mounts the pick's upkeep, which reads the window's host scope
// and the account's queries; it has its own cases (`local-move-page.test.tsx`)
// and this file holds the pick fixed.
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostScope: () => ({
      ...hostScopeFixture({
        host: reads.hostMissing
          ? null
          : hostScopeOptionFixture({
              hostId: "host-a",
              name: reads.hostName,
              kind: reads.hostKind,
            }),
        hostLabel: reads.hostLabel,
        vanishedSelection:
          reads.vanishedName === null
            ? null
            : { name: reads.vanishedName, forget: () => undefined },
      }),
      shownFromRow: reads.shownFromRow,
    }),
  };
});

vi.mock("@/stores/settings/settings-environment-pick-store", () => ({
  useEnvironmentPick: () => reads.environment,
}));

vi.mock("@/hooks/environment/use-environment-list-query", async (original) => {
  const actual =
    await original<
      typeof import("@/hooks/environment/use-environment-list-query")
    >();
  const { useQuery } = await import("@tanstack/react-query");
  // `realList` is set before the first render and held for the whole case.
  const useStandInList = (enabled: boolean | "at-once") =>
    useQuery({
      queryKey: ["phone-scope-environment-list"],
      queryFn: () =>
        Promise.resolve({
          environments: [
            {
              environmentId: "team-1",
              ownerKind: "organization",
              label: "Acme",
            },
          ],
        }),
      enabled: enabled !== false,
      initialData: {
        environments: [
          {
            environmentId: "team-1",
            ownerKind: "organization",
            label: "Acme",
          },
        ],
      },
    });
  return {
    useEnvironmentListQuery: (enabled: boolean | "at-once") => {
      const useList = reads.realList
        ? actual.useEnvironmentListQuery
        : useStandInList;
      return useList(enabled);
    },
  };
});

vi.mock("@/components/settings/panels/diagnostics-settings-panel", async () => {
  const React = await import("react");
  const { SettingsPanelShell } =
    await import("@/components/settings/settings-panel-shell");
  return {
    DiagnosticsSettingsPanel: () =>
      React.createElement(SettingsPanelShell, {
        title: "Diagnostics",
        children: null,
      }),
  };
});

vi.mock("@/components/settings/panels/appearance-settings-panel", async () => {
  const React = await import("react");
  const { SettingsPanelShell } =
    await import("@/components/settings/settings-panel-shell");
  return {
    AppearanceSettingsPanel: () =>
      React.createElement(SettingsPanelShell, {
        title: "Appearance",
        children: null,
      }),
  };
});

vi.mock("@/components/settings/hosts/hosts-page", async () => {
  const React = await import("react");
  const { SettingsPanelShell } =
    await import("@/components/settings/settings-panel-shell");
  return {
    HostsPage: () =>
      React.createElement(SettingsPanelShell, {
        title: "Hosts",
        children: null,
      }),
  };
});

vi.mock("@/components/settings/panels/worktrees-settings-panel", async () => {
  const React = await import("react");
  const { SettingsPanelShell } =
    await import("@/components/settings/settings-panel-shell");
  return {
    WorktreesSettingsPanel: () =>
      React.createElement(SettingsPanelShell, {
        title: "Worktrees",
        children: null,
      }),
  };
});

vi.mock("@/components/settings/panels/providers-settings-panel", async () => {
  const React = await import("react");
  const { SettingsPanelShell } =
    await import("@/components/settings/settings-panel-shell");
  const Panel = () =>
    React.createElement(SettingsPanelShell, {
      title: "Providers",
      children: null,
    });
  return {
    ProvidersSettingsPanel: Panel,
    SkillsSettingsPanel: Panel,
  };
});

vi.mock("@/components/settings/environment/environment-mcp-servers", () => ({
  McpServersSettingsPanel: (): null => null,
}));

import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";

const originalMatchMedia = window.matchMedia.bind(window);
const originalInnerWidth = window.innerWidth;

function renderSection(
  section: "diagnostics" | "providers" | "appearance" | "host" | "worktrees",
) {
  const queryClient = new QueryClient();
  return renderSectionWithQueryClient(section, queryClient);
}

function renderSectionWithQueryClient(
  section: "diagnostics" | "providers" | "appearance" | "host" | "worktrees",
  queryClient: QueryClient,
) {
  return render(<SettingsPanelForSection section={section} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function scopeLine(): HTMLElement {
  return screen.getByTestId("settings-phone-scope-line");
}

beforeEach(() => {
  reads.environment = { kind: "personal" };
  reads.hostName = "tgill-mbp";
  reads.hostKind = "personal";
  reads.hostMissing = false;
  reads.hostLabel = "No host";
  reads.vanishedName = null;
  reads.shownFromRow = false;
  reads.realList = false;
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1024,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches:
        query === "(width < 768px)" ? false : originalMatchMedia(query).matches,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
  setPhoneLayoutOnly(true);
});

afterEach(() => {
  cleanup();
  setPhoneLayoutOnly(false);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  });
});

describe("SettingsPanelForSection phone scope line", () => {
  it("shows the host scope beneath the Hosts title when a remembered Diagnostics page opens it, in phone layout at tablet width", () => {
    renderSection("diagnostics");

    const title = screen.getByRole("heading", { name: "Hosts" });
    const line = scopeLine();
    expect(line.textContent).toBe("Personal › tgill-mbp · Computer");
    expect(
      title.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(window.innerWidth).toBe(1024);
    expect(window.matchMedia("(width < 768px)").matches).toBe(false);
  });

  it("shows a host from its row without an environment prefix", () => {
    reads.shownFromRow = true;
    renderSection("host");

    expect(scopeLine().textContent).toBe("tgill-mbp · Computer");
  });

  it("keeps the account environment query observed while the host line drops its prefix", async () => {
    reads.environment = { kind: "team", environmentId: "team-1" };
    const queryClient = new QueryClient();
    const view = renderSectionWithQueryClient("host", queryClient);
    const environmentList = () =>
      queryClient.getQueryCache().find({
        queryKey: ["phone-scope-environment-list"],
      });

    await waitFor(() => expect(environmentList()?.getObserversCount()).toBe(1));
    expect(scopeLine().textContent).toBe("Acme › tgill-mbp · Computer");

    reads.shownFromRow = true;
    view.rerender(<SettingsPanelForSection section="host" />);

    expect(scopeLine().textContent).toBe("tgill-mbp · Computer");
    expect(environmentList()?.getObserversCount()).toBe(1);
  });

  it("says Unavailable for a picked team the list answered without", async () => {
    reads.environment = { kind: "team", environmentId: "team-gone" };
    renderSection("host");

    await waitFor(() =>
      expect(scopeLine().textContent).toBe(
        "Unavailable › tgill-mbp · Computer",
      ),
    );
  });

  it.each([
    {
      list: "could not be read",
      answer: () => Promise.resolve({ kind: "unavailable" as const }),
      line: /^Unavailable › tgill-mbp · Computer$/,
    },
    {
      list: "is still loading",
      answer: () => Promise.withResolvers<{ kind: "unavailable" }>().promise,
      // The spinner draws braille frames.
      line: /^[\u2800-\u28ff]+ › tgill-mbp · Computer$/,
    },
  ])(
    "names a picked team while the environment list $list",
    async ({ answer, line }) => {
      reads.realList = true;
      reads.environment = { kind: "team", environmentId: ACME.environmentId };
      creditsAuth.listEnvironments.mockReset();
      creditsAuth.listEnvironments.mockImplementation(answer);
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "u1", userName: "Ada", email: "ada@example.com" },
          { userId: "u1", username: "ada" },
          [],
        );
      const queryClient = makeCreditsQueryClient();
      renderSectionWithQueryClient("host", queryClient);

      await waitFor(() =>
        expect(creditsAuth.listEnvironments).toHaveBeenCalled(),
      );
      await waitFor(() => expect(scopeLine().textContent).toMatch(line));
    },
  );

  it("shows the environment and host on Hosts and Worktrees in phone layout", () => {
    const localPick: EnvironmentPick = {
      kind: "local",
      hostId: "host-local",
      hostName: "tgill-popos",
    };
    const teamPick: EnvironmentPick = { kind: "team", environmentId: "team-1" };
    const cases = [
      [teamPick, 1024, "Acme › tgill-mbp · Computer"],
      [teamPick, 390, "Acme › tgill-mbp · Computer"],
      [localPick, 1024, "tgill-popos › tgill-popos · Computer"],
      [localPick, 390, "tgill-popos › tgill-popos · Computer"],
    ] as const;
    for (const [environment, width, expected] of cases) {
      cleanup();
      reads.environment = environment;
      reads.hostName =
        environment.kind === "local" ? environment.hostName : "tgill-mbp";
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: width,
      });
      renderSection("host");
      expect(screen.getByRole("heading", { name: "Hosts" })).not.toBeNull();
      expect(scopeLine().textContent).toBe(expected);
    }

    cleanup();
    reads.environment = teamPick;
    reads.hostName = "tgill-mbp";
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 390,
    });
    renderSection("worktrees");
    expect(screen.getByRole("heading", { name: "Worktrees" })).not.toBeNull();
    expect(scopeLine().textContent).toBe("Acme › tgill-mbp · Computer");
  });

  it("shows a picked team name alone on an environment section", () => {
    reads.environment = { kind: "team", environmentId: "team-1" };
    renderSection("providers");

    expect(scopeLine().textContent).toBe("Acme");
  });

  it("shows a local computer name alone on an environment section", () => {
    reads.environment = {
      kind: "local",
      hostId: "host-local",
      hostName: "tgill-popos",
    };
    renderSection("providers");

    expect(scopeLine().textContent).toBe("tgill-popos");
  });

  it("uses the no-host label or vanished selection without inventing a kind", () => {
    reads.hostMissing = true;
    const view = renderSection("diagnostics");

    expect(scopeLine().textContent).toBe("Personal › No host");

    reads.vanishedName = "old-host";
    view.rerender(<SettingsPanelForSection section="diagnostics" />);
    expect(scopeLine().textContent).toBe(
      "Personal › old-host is no longer here.",
    );
  });

  it("omits the line from application settings and desktop layout", () => {
    renderSection("appearance");
    expect(screen.queryByTestId("settings-phone-scope-line")).toBeNull();

    cleanup();
    setPhoneLayoutOnly(false);
    renderSection("diagnostics");
    expect(screen.queryByTestId("settings-phone-scope-line")).toBeNull();

    cleanup();
    renderSection("host");
    expect(screen.getByRole("heading", { name: "Hosts" })).not.toBeNull();
    expect(screen.queryByTestId("settings-phone-scope-line")).toBeNull();
  });
});
