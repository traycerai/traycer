import "../../../../../../__tests__/test-browser-apis";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentConfigurationItem,
  EnvironmentPlan,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import { jsonEnvironmentAnswer } from "../../../../../../__tests__/create-fake-runner-host";
import {
  admitCurrentUserToTeamWindow,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import {
  askedKinds,
  COMPUTER_PAGE_KINDS,
  itemReadsCloud,
  managedAccount,
  rowsOfEveryKind,
} from "@/components/settings/environment/__tests__/every-kind-items-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
});

type ComputerTab = "providers" | "variables";

/** A computer's two tabs, one at a time, as its page draws them. */
function ComputerTabs({ first }: { readonly first: ComputerTab }) {
  const [tab, setTab] = useState<ComputerTab>(first);
  return (
    <>
      <button type="button" onClick={() => setTab("variables")}>
        Show the variables tab
      </button>
      {tab === "providers" ? (
        <HostProvidersTab
          layout="list"
          environmentId="env-a"
          hostId="host-a"
          canEdit
          providerId={null}
          segment={null}
          focusKey={null}
          onSelect={() => undefined}
        />
      ) : (
        <HostVariablesTab
          environmentId="env-a"
          hostId="host-a"
          canEdit
          focusKey={null}
        />
      )}
    </>
  );
}

/**
 * An offline computer's page, signed in, with the app's own freshness window.
 * With `widened`, its read is handed every row, as a read of every kind is.
 */
async function openOfflineComputer(input: {
  readonly rows: readonly EnvironmentConfigurationItem[];
  readonly plans: readonly EnvironmentPlan[];
  readonly widened: boolean;
  readonly first: ComputerTab;
}) {
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => [...input.rows]),
    "environment.plans.list": () => ({ plans: [...input.plans] }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  const defaults = harness.queryClient.getDefaultOptions();
  harness.queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, staleTime: 60_000 },
  });
  harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
    jsonEnvironmentAnswer({
      hosts: [
        {
          hostId: "host-a",
          hostName: "Offline Mac",
          hostPlatform: "darwin",
          enrolledByUserId: "u-1",
          hostKind: "personal",
          boundAt: 1,
          reportedAt: 1,
          online: false,
          purgePending: false,
          hasLocalRow: false,
          items: [],
        },
      ],
    }),
  );
  harness.cloudResponses.set("GET /api/v3/environments/env-a/mcp-servers", () =>
    jsonEnvironmentAnswer({ servers: [] }),
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/model-provider-keys",
    () => jsonEnvironmentAnswer({ modelProviderKeys: [] }),
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  const service = itemReadsCloud(
    harness.auth.environmentCloud(),
    input.widened ? input.rows : null,
  );
  harness.auth.environmentCloud = () => service.cloud;
  const view = render(<ComputerTabs first={input.first} />, {
    wrapper: harness.Wrapper,
  });
  /** Until the page has drawn what it read. */
  const drawn = async (): Promise<void> => {
    await waitFor(() => {
      expect(service.reads().length).toBeGreaterThan(0);
      expect(harness.queryClient.isFetching()).toBe(0);
      expect(
        view.container.querySelector("[data-settings-loading]"),
      ).toBeNull();
      expect(
        view.container.querySelector('[aria-label="Loading variables"]'),
      ).toBeNull();
    });
  };
  return { harness, service, view, drawn };
}

describe("a computer's page reading its own kinds", () => {
  it.each([
    {
      plan: "its plan expired",
      plans: [
        {
          profileId: "grok-plan",
          harness: "grok",
          status: "expired" as const,
          linkedBy: { name: "Ada", you: false },
        },
      ],
    },
    { plan: "no plan at all", plans: [] },
  ])(
    "lists Grok for its account alone, $plan, on an offline computer",
    async ({ plans }) => {
      const page = await openOfflineComputer({
        rows: [managedAccount("grok")],
        plans,
        widened: false,
        first: "providers",
      });

      await page.drawn();

      const rail = screen.getByRole("navigation", { name: "Providers" });
      expect(within(rail).getByRole("button", { name: "Grok" })).toBeTruthy();
    },
  );

  it.each(["providers", "variables"] as const)(
    "draws on the %s tab what a read of every kind draws",
    async (first) => {
      const rows = [...rowsOfEveryKind(), managedAccount("grok")];
      const open = (widened: boolean) =>
        openOfflineComputer({ rows, plans: [], widened, first });
      const own = await open(false);
      await own.drawn();
      const ownPage = own.view.container.textContent;
      cleanup();
      resetTeamPageHarness();

      const every = await open(true);
      await every.drawn();

      expect(ownPage).not.toBe("");
      expect(every.view.container.textContent).toBe(ownPage);
    },
  );

  it("moves from Providers to Variables without reading or waiting again", async () => {
    const page = await openOfflineComputer({
      rows: rowsOfEveryKind(),
      plans: [],
      widened: false,
      first: "providers",
    });
    await page.drawn();

    fireEvent.click(
      screen.getByRole("button", { name: "Show the variables tab" }),
    );

    expect(
      page.view.container.querySelector("[data-settings-loading]"),
    ).toBeNull();
    expect(screen.getByDisplayValue("8080")).toBeTruthy();
    await page.drawn();
    expect(askedKinds(page.service.reads())).toEqual(
      [...COMPUTER_PAGE_KINDS].sort(),
    );
  });
});
